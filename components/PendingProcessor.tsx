import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import Constants from 'expo-constants';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { finishOnDevice, releaseThread, resolvePendingEntry, retryWaitingNow } from '@/lib/capture';
import { trace } from '@/lib/trace';
import { polishWaiting } from '@/lib/local-polish';
import { runInPool } from '@/lib/send-queue';
import { deleteUnusedAudio } from '@/lib/voice-audio';
import { getPreferences, setPreferences, usePreferences } from '@/lib/preferences';
import { confirmAction } from '@/utils/confirm';
import { onApiKeyChanged } from '@/lib/api-key';
import { aiEnabled, appReady } from '@/lib/ai-mode';
import { phoneVoiceOn } from '@/lib/phone-voice';
import { embedBatch, embeddableText, embeddingModel, meaningSearchOn, toBlob, EMBEDDING_DIMS } from '@/lib/embeddings';
import { getChunkVectors, getEmbeddedItemIds, pruneChunkEmbeddings, upsertChunkEmbeddings, upsertEmbedding } from '@/lib/db';
import { chunkEntries } from '@/lib/retrieve';
import type { Entry, MnemoItem } from '@/types/mnemo';

// One request per batch, bounded so a single call can't grow unbounded as
// the library does. Non-critical background maintenance — if a batch fails
// (offline, rate-limited), the remaining items are simply picked up on the
// next launch, so there's no need to retry within the same sweep.
const BACKFILL_BATCH_SIZE = 20;
// Stay conservative even if the production signing check blocks the sync UI.
const syncBuild = Constants.expoConfig?.extra?.mnemoDrivePilot === true ||
  !!Constants.expoConfig?.extra?.mnemoProductionSync;

/** Made before Gemini was turned on, and not agreed to be sent since. */
function earlier(item: MnemoItem): boolean {
  const before = getPreferences().earlierNotesBefore;
  return before !== undefined && item.createdAt < before;
}

async function unembeddedOf(items: MnemoItem[]): Promise<MnemoItem[]> {
  const embeddedIds = await getEmbeddedItemIds(await embeddingModel());
  // Only structured (non-pending) items have stable enough content to
  // embed — a pending item's text is about to be rewritten once its own
  // structuring finishes, which will embed it then.
  return items.filter((item) => !item.pending && !embeddedIds.has(item.id));
}

/**
 * Once after Gemini is turned on: notes written before stay on the phone
 * (keyword search only) unless the person says to make them searchable by
 * meaning, which sends their text to Google. Not asked when there are none.
 */
async function askAboutEarlierNotes(items: MnemoItem[], onYes: () => void): Promise<void> {
  const prefs = getPreferences();
  if (prefs.earlierNotesBefore === undefined || prefs.earlierNotesAsked) return;
  const count = (await unembeddedOf(items)).filter(earlier).length;
  if (count === 0) {
    setPreferences({ earlierNotesAsked: true });
    return;
  }
  confirmAction({
    title: 'Your earlier notes',
    message:
      `${count} ${count === 1 ? 'thread was' : 'threads were'} written before Smart mode was on, and stayed on this phone. ` +
      'Make them searchable by meaning too? Their text is sent to Google to do it. Either way, they keep their titles and stay where they are.',
    confirmLabel: 'Make searchable',
    cancelLabel: 'Keep on phone',
    onConfirm: () => {
      setPreferences({ earlierNotesAsked: true, earlierNotesBefore: undefined });
      onYes();
    },
    onCancel: () => setPreferences({ earlierNotesAsked: true }),
  });
}

async function backfillEmbeddings(items: MnemoItem[]): Promise<void> {
  try {
    const model = await embeddingModel();
    const unembedded = (await unembeddedOf(items)).filter((item) => !earlier(item));

    for (let i = 0; i < unembedded.length; i += BACKFILL_BATCH_SIZE) {
      const batch = unembedded.slice(i, i + BACKFILL_BATCH_SIZE);
      try {
        const vectors = await embedBatch(batch.map((item) => embeddableText(item)));
        await Promise.all(
          batch.map((item, idx) => {
            const vector = vectors[idx];
            if (!vector || vector.length === 0) return undefined;
            return upsertEmbedding({
              itemId: item.id,
              vector: toBlob(vector),
              model,
              dims: EMBEDDING_DIMS,
            });
          }),
        );
      } catch {
        // Stop this sweep — offline or rate-limited. Retried next launch.
        break;
      }
    }
  } catch {
    // Background maintenance only — never let it surface to the user.
  }
}

// A long-used library has thousands of passages; a sweep embeds this many
// batches and leaves the rest for the next time the app is opened.
const PASSAGE_BATCHES_PER_SWEEP = 10;
let embeddingPassages = false;

/**
 * Embeds the passages of notes that have no vector yet (new notes, edited
 * ones, and the whole library the first time), so a question can be
 * matched to the part of a thread that answers it. A passage's vector is
 * kept by its text, so a note said twice costs nothing the second time.
 */
async function embedPassages(items: MnemoItem[], entries: Entry[]): Promise<void> {
  if (embeddingPassages) return;
  embeddingPassages = true;
  try {
    const model = await embeddingModel();
    const chunks = chunkEntries(items, entries);
    const have = await getChunkVectors(model);
    await pruneChunkEmbeddings(new Set(chunks.map((c) => c.hash)));
    const allowed = new Set(items.filter((item) => !item.pending && !earlier(item)).map((item) => item.id));
    const missing = new Map<string, string>();
    for (const c of chunks) if (allowed.has(c.threadId) && !have.has(c.hash)) missing.set(c.hash, c.text);
    const todo = [...missing].slice(0, PASSAGE_BATCHES_PER_SWEEP * BACKFILL_BATCH_SIZE);
    for (let i = 0; i < todo.length; i += BACKFILL_BATCH_SIZE) {
      const batch = todo.slice(i, i + BACKFILL_BATCH_SIZE);
      const vectors = await embedBatch(batch.map(([, text]) => text));
      await upsertChunkEmbeddings(
        batch.flatMap(([hash], idx) => {
          const vector = vectors[idx];
          return vector && vector.length > 0 ? [{ hash, vector: toBlob(vector), model, dims: EMBEDDING_DIMS }] : [];
        }),
      );
    }
  } catch {
    // Offline or rate-limited: the next sweep carries on.
  } finally {
    embeddingPassages = false;
  }
}

const SWEEP_EVERY_MS = 60_000;
/**
 * Waiting notes sent at once. Every note walks the model ladder on its
 * own, so sending them all together turned a short queue into a burst of
 * requests: per-minute 429s, and a day's free quota spent on calls that
 * were bound to fail.
 */
const SEND_AT_ONCE = 2;

let sending = false;

type Waiting = Parameters<typeof resolvePendingEntry>;

/** Sends waiting notes a couple at a time; stops at the first problem every note would share. */
async function sendWaiting(pending: Waiting[0][], store: Waiting[1]): Promise<void> {
  if (sending) return;
  sending = true;
  try {
    await runInPool(pending, SEND_AT_ONCE, (entry) => resolvePendingEntry(entry, store));
  } finally {
    sending = false;
  }
}

/**
 * Invisible component mounted at the app root. It:
 * 1. Sends notes still waiting for Gemini, at startup, whenever the app
 *    comes back to the foreground, and every minute while any wait (each
 *    note backs off on its own after a failure; see resolvePendingEntry).
 * 2. Offline, finishes any waiting note with the phone's own reading (its
 *    recording is written out on the phone first, if that's on), and
 *    lets the on-device model (if on) name notes it hadn't got to yet.
 * 3. Backfills embeddings for notes that don't have one yet, and for
 *    their passages, except notes written before Gemini was turned on,
 *    until the person agrees.
 */
export function PendingProcessor() {
  const store = useMnemoStore();
  const { isLoaded } = store;
  const { aiMode, meaningSearch } = usePreferences();
  const storeRef = useRef(store);
  storeRef.current = store;

  useEffect(() => {
    if (!isLoaded) return;
    let cancelled = false;
    let backfilled = false;

    const sweep = () => {
      if (cancelled) return;
      const current = storeRef.current;
      const { entries, items } = current.snapshot();
      const pending = entries.filter((e) => e.pending);
      if (!aiEnabled()) {
        // Nothing will come from Gemini: finish them as the phone reads them.
        // A recording waits: for the phone to write it out if that's on
        // (lib/phone-voice), else for Gemini to be turned back on.
        const phone = phoneVoiceOn();
        const waiting = pending.filter((e) => e.pendingAudioUri && (phone || !e.pendingRawText));
        for (const entry of pending) if (!waiting.includes(entry)) finishOnDevice(entry, current);
        for (const item of items.filter((i) => i.pending && !waiting.some((e) => e.threadId === i.id))) {
          current.updateItem(item.id, { pending: false });
        }
        if (phone && waiting.length > 0) void sendWaiting(waiting, current);
        // Notes the on-device model hadn't named yet when the app last closed.
        if (!syncBuild) void polishWaiting(current);
        return;
      }
      if (pending.length > 0) trace('queue', `${pending.length} note${pending.length === 1 ? '' : 's'} waiting for Gemini`);
      // A thread left "Being read…" with nothing of it waiting any more (lib/capture.ts releaseThread).
      for (const item of items) if (item.pending) releaseThread(current, item.id);
      void sendWaiting(pending, current);
      // A received note must not enter Gemini's automatic backfill.
      if (syncBuild) return;
      if (meaningSearchOn()) void embedPassages(items, entries);
      if (!backfilled && meaningSearchOn()) {
        backfilled = true;
        backfillEmbeddings(items);
        askAboutEarlierNotes(items, () => backfillEmbeddings(storeRef.current.snapshot().items));
      }
    };

    appReady.then(() => {
      // Recordings of notes deleted before they were written out.
      deleteUnusedAudio(storeRef.current.snapshot().entries.filter((e) => e.pending).map((e) => e.pendingAudioUri));
      sweep();
    });
    const timer = setInterval(() => {
      if (storeRef.current.snapshot().entries.some((e) => e.pending)) sweep();
    }, SWEEP_EVERY_MS);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      // Back in the app: try every waiting note now, not after its back-off.
      retryWaitingNow();
      sweep();
    });
    const offKey = onApiKeyChanged(() => setTimeout(sweep, 0));
    return () => {
      cancelled = true;
      offKey();
      clearInterval(timer);
      subscription.remove();
    };
  }, [isLoaded, aiMode, meaningSearch]);

  return null;
}
