import {
  processAudioDump,
  processVoiceDump,
  AiOffError,
  type ProcessedCapture,
} from '@/lib/gemini';
import { aiEnabled, setAiProblem } from '@/lib/ai-mode';
import { onApiKeyChanged } from '@/lib/api-key';
import { aiErrorText, classifyAiError, isNoConnection } from '@/lib/ai-error';
import { readJson, writeJson } from '@/lib/storage';
import { polishLater } from '@/lib/local-polish';
import { titleInSaidWords } from '@/lib/local-prompt';
import { logError } from '@/lib/errors';
import { noteVoice, wordCount } from '@/lib/voice-log';
import { begin, gist, noteTopic, took, trace } from '@/lib/trace';
import {
  embedText,
  embeddableText,
  toBlob,
  embeddingModel,
  EMBEDDING_DIMS,
} from '@/lib/embeddings';
import { getVectors, upsertEmbedding } from '@/lib/db';
import { offerReminder } from '@/lib/offer-reminder';
import { isOpenStatus, CATEGORIES, type Block, type Category, type ChecklistItem, type Entry, type Filing, type MnemoItem, type PlaceReminder } from '@/types/mnemo';
import type { CaptureOptions, CaptureStore, NewThread } from '@/types/store';
import { armedPlace, mayAutoFile, replacesPlaceReminder, samePlaceReminder, withReminders } from '@/lib/reminder-ownership';
import { buildBlocks } from '@/lib/threads';
import { cleanSearchTerms } from '@/lib/search-terms';
import { summarizeMeasures, trackedMetrics, verifyMeasures } from '@/lib/measures';
import { MAX_TAGS, understand, type KnownMetric } from '@/lib/understand';
import { asKind, ideaCategory } from '@/lib/kind';
import { getPlaces, loadPlaces } from '@/lib/place-store';
import { readPlaceReminder } from '@/lib/places';
import { imageBase64, imagesOf } from '@/lib/images';
import { fetchLinkPreview, type LinkPreview, type PageContext } from '@/lib/link-preview';
import { languageOf } from '@/lib/language';
import { getPreferences, setPreferences } from '@/lib/preferences';
import { DEFAULT_LEADS } from '@/lib/leads';
import { deleteAudio, joinAudio, loadAudio, presentAudio, splitAudio } from '@/lib/voice-audio';
import { phoneVoiceOn, phoneVoiceReady, writeOutOnPhone } from '@/lib/phone-voice';
import { PhoneVoiceError } from '@/lib/phone-voice-error';
import { hasGroq, transcribeAudio } from '@/lib/groq';
import { structuring } from '@/lib/structuring';
import {
  ATTACH_CONFIDENCE,
  decideFiling,
  emitFiling,
  emitReminderSet,
  gatherCandidates,
  keywordMatch,
  similarityTo,
  type FilingDecision,
} from '@/lib/filing';

function asCategory(value: unknown): Category | undefined {
  return (CATEGORIES as readonly unknown[]).includes(value) ? (value as Category) : undefined;
}

/** Best-effort: a failure must never throw out of `structurePendingEntry` or leave the entry `pending`. */
async function embedAndStore(item: {
  id: string;
  title: string;
  content: string;
  nextStep?: string;
  whereLeftOff?: string;
  tags?: string[];
  category: Category;
}): Promise<void> {
  try {
    const vector = await embedText(embeddableText(item), 'RETRIEVAL_DOCUMENT');
    await upsertEmbedding({
      itemId: item.id,
      vector: toBlob(vector),
      model: await embeddingModel(),
      dims: EMBEDDING_DIMS,
    });
  } catch {
    // PendingProcessor's backfill sweep retries.
  }
}

void loadPlaces();

export interface NoteInput {
  draft?: CaptureOptions['draft'];
  text: string;
  category: Category;
  threadId?: string;
  filing?: Filing;
  checklistItems?: ChecklistItem[];
  leftOff?: string;
  nextStep?: string;
  dueDate?: number;
  images?: Block[];
  links?: string[];
  title?: string;
  /** A title explicitly entered in Write, distinct from a link preview. */
  customTitle?: string;
  audio?: string[];
  place?: Pick<PlaceReminder, 'placeId' | 'on' | 'repeat' | 'days'>;
  store: CaptureStore;
}

function knownMetrics(store: CaptureStore, threadId?: string): KnownMetric[] {
  if (!threadId) return [];
  const entries = store.snapshot().entries.filter((e) => e.threadId === threadId);
  return summarizeMeasures(entries).map((m) => ({ metric: m.metric, unit: m.unit }));
}

/** Everything a reminder set by a note can change on its thread, so Undo puts back exactly what was there. */
export type ReminderState = Pick<MnemoItem, 'dueDate' | 'repeat' | 'laterSteps' | 'leads' | 'inCalendar'>;

export function reminderState(t?: Partial<MnemoItem>): ReminderState {
  return { dueDate: t?.dueDate, repeat: t?.repeat, laterSteps: t?.laterSteps, leads: t?.leads, inCalendar: t?.inCalendar };
}

/** Heads-ups and the calendar for an appointment heard in a note, as chosen in Settings → Reminders. */
export function appointmentExtras(appointment: boolean | undefined): Pick<MnemoItem, 'leads' | 'inCalendar'> {
  if (!appointment) return {};
  const prefs = getPreferences();
  const leads = prefs.appointmentLeads ?? DEFAULT_LEADS;
  return { ...(leads.length > 0 ? { leads } : {}), ...(prefs.appointmentsToCalendar ? { inCalendar: true } : {}) };
}

function mergeTags(have: string[], add: string[]): string[] {
  return [...new Set([...have, ...add])].slice(0, MAX_TAGS);
}

/** Said on a voice note whose recording couldn't be read, instead of leaving it blank. */
export const LOST_RECORDING = "This voice note's recording couldn't be read, so nothing was written out. Sorry: please say it again.";

/** Said on a waiting recording that turned out to have no speech in it. */
export const NOTHING_HEARD = 'Nothing was heard in this recording.';

function readWords(words: string, extra: { known?: KnownMetric[]; now?: number } = {}) {
  return understand(words, { ...extra, monthFirst: monthFirst(), currency: localCurrency() });
}

function prepareNote(source: Entry['source'], params: NoteInput, localOnly: boolean) {
  const { category, store } = params;
  const words = params.text.trim();
  const images = params.images ?? [];
  const recorded = params.audio ?? [];
  // A recording the phone still has to write out waits like a note for Gemini does, offline too.
  const ai =
    !localOnly &&
    ((aiEnabled() && (words.length > 0 || images.length > 0 || recorded.length > 0 || (params.links?.length ?? 0) > 0)) ||
      (recorded.length > 0 && phoneVoiceOn()));
  const audio = ai ? recorded : [];
  const reading = readWords(words, { known: knownMetrics(store, params.threadId) });

  // With AI on the text stays as said, so an edit made meanwhile is detected against it.
  const later = params.dueDate ? [] : reading.later;
  const checklist = [...(params.checklistItems ?? []), ...(ai ? [] : reading.checklist)];
  const blocks: Block[] = [
    ...buildBlocks({ text: ai ? words : reading.text }),
    ...images,
    ...buildBlocks({ checklistItems: checklist }),
    ...(reading.measures.length > 0 ? [{ kind: 'measures' as const, items: reading.measures }] : []),
    ...buildBlocks({ links: [...new Set([...(params.links ?? []), ...reading.links])] }),
  ];
  const entryInput = {
    source,
    transcript: words || undefined,
    blocks,
    leftOff: params.leftOff?.trim() || (ai ? undefined : reading.leftOff),
    nextStep: params.nextStep?.trim() || (ai && later.length === 0 ? undefined : reading.nextStep),
    pending: ai,
    pendingRawText: ai ? words : undefined,
    pendingAudioUri: joinAudio(audio),
  };
  const placeHit = getPreferences().places ? (params.place ?? readPlaceReminder(words, getPlaces())) : undefined;
  // "every day when I get home": the place repeats it, not a daily time at a guessed hour too.
  const placeRepeats = !!placeHit?.repeat && !!reading.repeat;
  const due = params.dueDate ?? (placeRepeats ? undefined : reading.due);
  const place = placeHit ? { ...placeHit, step: params.nextStep?.trim() || reading.nextStep, setAt: Date.now() } : undefined;
  // A thread holds one place reminder. A note bringing a different one (added to the thread, or
  // a focus capture) starts its own thread, so both ring: nothing is overwritten or dropped.
  const into = params.threadId ? store.getThread(params.threadId) : undefined;
  const threadId = place && into && replacesPlaceReminder(into, place) ? undefined : params.threadId;

  const newThread = (): NewThread => {
    const fallback =
      checklist.length > 0 ? 'Checklist' : images.length > 0 ? 'Photo' : source === 'voice' ? 'Voice note' : 'Quick note';
    return {
      title: (params.customTitle?.trim() || reading.title || params.title?.trim() || fallback).slice(0, 80),
      ...(params.customTitle?.trim() ? { pinned: { title: true } } : {}),
      category:
        category === 'general' && !ai
          ? reading.category ?? (words || !params.title ? undefined : readWords(params.title).category) ?? 'general'
          : category,
      // Replaced by Gemini's in resolvePendingEntry.
      kind: reading.kind,
      tags: reading.tags,
      status: 'active',
      dueDate: due,
      laterSteps: later.length > 0 ? later : undefined,
      repeat: params.dueDate || placeRepeats ? undefined : reading.repeat,
      ...(due && !params.dueDate && !placeRepeats ? appointmentExtras(reading.appointment) : {}),
      place,
      pending: ai,
    };
  };
  return { newThread, entryInput, threadId, words, images, recorded, ai, reading, later, placeRepeats, due, place };
}

/** Same local reading as a regular note, without queuing AI or fetching previews. */
export function prepareFirstNote(source: 'voice' | 'text', text: string, store: CaptureStore) {
  if (!text.trim()) throw new Error('Empty note');
  const { newThread, entryInput } = prepareNote(source, { text, store, category: 'general' }, true);
  return { thread: newThread(), entry: entryInput };
}

export async function saveNote(source: Entry['source'], params: NoteInput) {
  const { store } = params;
  const { newThread, entryInput, threadId, words, images, recorded, ai, reading, later, placeRepeats, due, place } =
    prepareNote(source, params, false);
  let announce: (() => void) | undefined;
  const amend = (thread: MnemoItem) => {
    const changes: Partial<MnemoItem> = {};
    if (reading.tags.some(t => !thread.tags.includes(t))) changes.tags = mergeTags(thread.tags, reading.tags);
    const updates: Partial<MnemoItem> = due
      ? withReminders(thread, {
          due,
          step: reading.nextStep,
          later,
          repeat: params.dueDate ? thread.repeat : placeRepeats ? undefined : reading.repeat,
          force: !!params.dueDate || !isOpenStatus(thread.status),
        })
      : {};
    if (updates.dueDate === due && !params.dueDate && !placeRepeats) Object.assign(updates, appointmentExtras(reading.appointment));
    if (place) updates.place = place;
    const before = reminderState(thread);
    // A closed thread still requires the user's consent before reopening.
    if (!isOpenStatus(thread.status)) {
      announce = () => offerReminder(thread, updates, store, before);
      return changes;
    }
    const at = updates.dueDate;
    if (at) announce = () => emitReminderSet({ threadId: thread.id, at, before });
    return { ...changes, ...updates };
  };
  const { thread, entry } = await store.saveCapture(
    threadId ?? newThread(),
    threadId ? { ...entryInput, filing: params.filing ?? { by: 'user' } } : entryInput,
    { amend, draft: params.draft, scheduleReminders: true },
  );
  const saved = { threadId: thread.id, entry };
  // A failed follow-up must never make the editor ask for a second insert.
  try {
    if (!ai) deleteAudio(recorded);
    if (!store.getThread(thread.id)) return saved;
    if (threadId) announce?.();
    else {
      if (due) emitReminderSet({ threadId: saved.threadId, at: due, before: reminderState() });
      if (!ai) suggestByKeywords(saved, words, store);
    }
    trace(
      noteTopic(saved.entry.id),
      `saved ${source}${words ? ` ${gist(words)}` : ''}${recorded.length ? ` · ${recorded.length} recording${recorded.length === 1 ? '' : 's'}` : ''}${images.length ? ` · ${images.length} photo${images.length === 1 ? '' : 's'}` : ''}` +
        ` → ${threadId ? `added to t:${saved.threadId.slice(-4)}` : `new thread t:${saved.threadId.slice(-4)}`}` +
        `${due ? ' · time reminder' : ''}${place ? ` · place reminder (${place.on})` : ''} · ${!ai ? 'read on the phone, done' : recorded.length > 0 && phoneVoiceOn() ? 'queued to write out on the phone' : 'queued for Gemini'}`,
      'ok',
    );
    if (ai) resolvePendingEntry(saved.entry, store);
    else polishLater(saved.entry.id, store);
    enrichLinks(saved.entry.id, store);
  } catch (error) {
    logError('after capture', error);
  }
  return saved;
}

const previewed = new Set<string>();
const previews = new Map<string, Promise<LinkPreview | null>>();

function previewOf(url: string): Promise<LinkPreview | null> {
  let preview = previews.get(url);
  if (!preview) {
    preview = fetchLinkPreview(url);
    previews.set(url, preview);
    // Failed reads (no signal) are evicted so they retry.
    preview.then((p) => p || previews.delete(url));
  }
  return preview;
}

export function rememberPreview(url: string, preview: LinkPreview): void {
  previews.set(url, Promise.resolve(preview));
}

async function pagesOf(entry: Pick<Entry, 'blocks'>): Promise<PageContext[]> {
  const urls = [...new Set(entry.blocks.flatMap((b) => (b.kind === 'link' ? [b.url] : [])))].slice(0, 3);
  const read = await Promise.all(urls.map(async (url) => ({ url, preview: await previewOf(url) })));
  return read.flatMap((r) => (r.preview ? [{ url: r.url, ...r.preview }] : []));
}

/** Fire-and-forget; each link is tried once. */
async function enrichLinks(entryId: string, store: CaptureStore): Promise<void> {
  const entry = store.snapshot().entries.find((e) => e.id === entryId);
  if (!entry) return;
  const todo = entry.blocks.flatMap((b) => (b.kind === 'link' && !b.title && !previewed.has(b.url) ? [b.url] : []));
  for (const url of todo) {
    previewed.add(url);
    const preview = await previewOf(url);
    if (!preview) continue;
    // Entry may have changed while the page loaded.
    const now = store.snapshot().entries.find((e) => e.id === entryId);
    if (!now) return;
    store.updateEntry(entryId, {
      blocks: now.blocks.map((b) =>
        b.kind === 'link' && b.url === url && !b.title
          ? { ...b, title: preview.title, site: preview.site, description: preview.description, imageUrl: preview.imageUrl }
          : b,
      ),
    });
  }
}

function suggestByKeywords(saved: { threadId: string; entry: Entry }, text: string, store: CaptureStore) {
  const match = keywordMatch({ text, threads: store.snapshot().items, excludeId: saved.threadId });
  if (!match) return;
  store.updateEntry(saved.entry.id, {
    filing: { by: 'suggested', threadId: match.threadId, confidence: match.confidence },
  });
  emitFiling({
    type: 'suggested',
    entryId: saved.entry.id,
    threadId: saved.threadId,
    toThreadId: match.threadId,
    toTitle: match.title,
    reason: match.reason,
  });
}

const REGION_CURRENCY: Record<string, string> = { BD: 'BDT', IN: 'INR', US: 'USD', GB: 'GBP', IE: 'EUR', DE: 'EUR', FR: 'EUR', ES: 'EUR', IT: 'EUR', NL: 'EUR', PT: 'EUR', BE: 'EUR', AT: 'EUR', FI: 'EUR', GR: 'EUR' };
function localCurrency(): string | undefined {
  try {
    const { locale, timeZone } = Intl.DateTimeFormat().resolvedOptions();
    if (timeZone === 'Asia/Dhaka') return 'BDT';
    const region = locale.split('-').find((p) => /^[A-Z]{2}$/.test(p));
    return region ? REGION_CURRENCY[region] : undefined;
  } catch {
    return undefined;
  }
}

/** 3/4 is March 4 on phones set to US English, 3 April elsewhere. */
function monthFirst(): boolean {
  try {
    return /^en-US$/i.test(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    return false;
  }
}

/** For a pending note whose AI won't come (switched offline). */
export function finishOnDevice(entry: Entry, store: CaptureStore): void {
  deleteAudio(entry.pendingAudioUri);
  const words = (entry.pendingRawText ?? textOf(entry)).trim();
  const reading = readWords(words, { known: knownMetrics(store, entry.threadId) });
  const hasMeasures = entry.blocks.some((b) => b.kind === 'measures');
  const links = entry.blocks.flatMap((b) => (b.kind === 'link' ? [b.url] : []));
  const newLinks = reading.links.filter((l) => !links.includes(l));
  store.updateEntry(entry.id, {
    blocks: [
      ...entry.blocks,
      ...(!hasMeasures && reading.measures.length > 0 ? [{ kind: 'measures' as const, items: reading.measures }] : []),
      ...buildBlocks({ links: newLinks }),
    ],
    leftOff: entry.leftOff || reading.leftOff,
    nextStep: entry.nextStep || reading.nextStep,
    pending: false,
    pendingRawText: undefined,
    pendingAudioUri: undefined,
  });
  const thread = store.getThread(entry.threadId);
  if (thread?.pending) {
    store.updateItem(thread.id, {
      title: thread.pinned?.title ? thread.title : reading.title || thread.title,
      category: thread.category === 'general' ? ideaCategory(reading.category, reading.kind) ?? 'general' : thread.category,
      kind: thread.kind ?? reading.kind,
      pending: false,
    });
  }
}

type PendingEntry = Pick<
  Entry,
  'id' | 'threadId' | 'blocks' | 'leftOff' | 'nextStep' | 'transcript' | 'pendingAudioUri' | 'pendingRawText'
>;

/** Throws on failure: for callers with their own error feedback (manual Retry). Background callers use `resolvePendingEntry`. */
async function structurePendingEntry(
  entry: PendingEntry,
  store: CaptureStore,
): Promise<void> {
  // A manual Retry during a background run would process (and bill) the note twice.
  if (structuring.has(entry.id)) return;
  structuring.add(entry.id);
  try {
    if (!entry.pendingAudioUri || !phoneVoiceOn()) return await structure(entry, store);
    const written = await writeOutWaiting(entry, store);
    if (!written) return;
    // Offline, or its recording is gone and only typed words are left: the phone reads it.
    if (!aiEnabled() && (written.said || written.entry.pendingRawText)) {
      finishOnDevice(written.entry, store);
      releaseThread(store, written.entry.threadId);
      polishLater(entry.id, store);
      return;
    }
    await structure(written.entry, store, written.said);
  } finally {
    structuring.delete(entry.id);
  }
}

/** The last reason each voice note couldn't be written out, so the log says it once. */
const lastVoiceFailure = new Map<string, string>();

/**
 * A thread shows "Being read…" while it's pending. A note finished on a path that never got as
 * far as naming the thread left it that way for good: clear it once none of its notes waits.
 */
export function releaseThread(store: Pick<CaptureStore, 'snapshot' | 'getThread' | 'updateItem'>, threadId: string): boolean {
  const thread = store.getThread(threadId);
  if (!thread?.pending) return false;
  if (store.snapshot().entries.some((e) => e.threadId === threadId && e.pending)) return false;
  store.updateItem(threadId, { pending: false });
  return true;
}

/**
 * Phone voice is on and a recording waits (it failed when Done was tapped, or the speech pack wasn't here
 * yet): writes it out on the phone, and the note carries on as text. Throws PhoneVoiceError when it can't,
 * with the recording kept; it is never sent to Gemini or Whisper instead. Null when there's nothing more to do.
 */
async function writeOutWaiting(entry: PendingEntry, store: CaptureStore): Promise<{ entry: Entry; said?: string } | null> {
  const live = store.snapshot().entries.find((e) => e.id === entry.id);
  if (!live) {
    deleteAudio(entry.pendingAudioUri);
    return null;
  }
  const recordings = splitAudio(live.pendingAudioUri);
  const present = presentAudio(recordings);
  // Gone: structure() says so on the note.
  if (present.length === 0) return { entry: live };
  if (!phoneVoiceReady()) throw new PhoneVoiceError("the speech pack isn't on the phone yet", true);
  if (present.length < recordings.length) void noteVoice(`write-out: ${recordings.length - present.length} of ${recordings.length} clips missing`);
  const heard: string[] = [];
  try {
    for (const uri of present) heard.push((await writeOutOnPhone(uri)).text);
  } catch (e) {
    const why = String((e as Error)?.message ?? e).slice(0, 120);
    if (lastVoiceFailure.get(entry.id) !== why) {
      lastVoiceFailure.set(entry.id, why);
      void noteVoice(`the phone couldn't write it out: ${why}; kept to retry on the phone`);
    }
    throw new PhoneVoiceError(why);
  }
  const said = heard.filter(Boolean).join(' ');
  void noteVoice(`written out on the phone, from the waiting recording: ${wordCount(said)} words`);
  const now = store.snapshot().entries.find((e) => e.id === entry.id);
  if (!now) {
    deleteAudio(recordings);
    return null;
  }
  // Words already on the note (a draft it was added to, or typed while it waited) stay, first.
  const typed = textOf(now);
  const text = [typed, said].filter(Boolean).join(' ');
  store.updateEntry(entry.id, {
    blocks: [...buildBlocks({ text: text || NOTHING_HEARD }), ...now.blocks.filter((b) => b.kind !== 'text')],
    transcript: text || undefined,
    pendingRawText: text || undefined,
    pendingAudioUri: undefined,
    ...(text ? {} : { pending: false }),
  });
  deleteAudio(recordings);
  if (!text) {
    releaseThread(store, now.threadId);
    return null;
  }
  if (said) await nameFromWords(store, now.threadId, said, now.createdAt);
  const updated = store.snapshot().entries.find((e) => e.id === entry.id);
  return updated ? { entry: updated, said: said || undefined } : null;
}

/** For a voice note written out after it was saved: titles the thread and sets a spoken reminder. `at`: when it was said. */
async function nameFromWords(store: CaptureStore, threadId: string, words: string, at?: number): Promise<void> {
  const places = await loadPlaces();
  const thread = store.getThread(threadId);
  if (!thread) return;
  const reading = readWords(words, { now: at });
  const updates: Partial<MnemoItem> = {};
  if (thread.pending && !thread.pinned?.title && reading.title) store.updateItem(threadId, { title: reading.title.slice(0, 80) });
  const place = readPlaceReminder(words, places);
  const placeRepeats = !!reading.repeat && !!place?.repeat;
  if (place && getPreferences().places && !armedPlace(thread)) updates.place = { ...place, step: reading.nextStep, setAt: Date.now() };
  if (reading.due && !placeRepeats && reading.due > Date.now() && !(thread.dueDate && thread.dueDate > Date.now())) {
    updates.dueDate = reading.due;
    updates.repeat = reading.repeat;
    Object.assign(updates, appointmentExtras(reading.appointment));
  }
  offerReminder(thread, updates, store, reminderState(thread));
}
/** Busy tries (about a minute and a half with back-off) before Whisper writes a voice note out instead. */
const WHISPER_AFTER_BUSY_TRIES = 3;
/** More photos would be slow and costly. */
const MAX_PHOTOS_TO_AI = 3;

export function isStructuring(entryId: string): boolean {
  return structuring.has(entryId);
}

function textOf(e: Pick<Entry, 'blocks'>): string {
  const block = e.blocks.find((b) => b.kind === 'text');
  return block && block.kind === 'text' ? block.markdown.trim() : '';
}

/** `heardOnPhone`: the words of a recording the phone just wrote out (writeOutWaiting). */
async function structure(entry: PendingEntry, store: CaptureStore, heardOnPhone?: string): Promise<void> {
  const snap = store.snapshot();
  const live = snap.entries.find((e) => e.id === entry.id);
  if (!live) return deleteAudio(entry.pendingAudioUri);
  // Thread deleted or in its undo window: don't bring it back.
  if (!store.getThread(live.threadId)) return;
  const filedBy = live.filing.by;
  const named = filedBy === 'new' && !!store.getThread(live.threadId)?.pinned?.title;
  const matching = (filedBy === 'new' && !named) || filedBy === 'focus';
  const candidates = matching
    ? gatherCandidates({
        threads: snap.items,
        entries: snap.entries,
        // A new capture's placeholder thread isn't a candidate; the focus thread is.
        excludeId: filedBy === 'new' ? live.threadId : undefined,
        focusId: store.getFocusThreadId(),
        text: entry.pendingRawText,
      })
    : [];
  const tracks =
    filedBy === 'new' ? [] : trackedMetrics(snap.entries.filter((e) => e.threadId === live.threadId));
  const ctx = candidates.length > 0 || tracks.length > 0 ? { candidates, tracks } : undefined;

  let processed: ProcessedCapture;
  let transcript = entry.transcript;
  const photos = imagesOf([live]);
  const pages = await pagesOf(live);

  // Text as sent: an edit made meanwhile is detected against it.
  let shownText = (entry.pendingRawText ?? '').trim();
  let said = heardOnPhone;
  const recordings = splitAudio(entry.pendingAudioUri);
  const topic = noteTopic(entry.id);
  const sound = recordings.length > 0 ? await loadAudio(recordings) : [];
  if (recordings.length > 0) {
    trace(topic, `read ${sound.length} of ${recordings.length} recording${recordings.length === 1 ? '' : 's'} (${Math.round(sound.reduce((n, a) => n + a.data.length * 0.75, 0) / 1024)} KB)`, sound.length ? 'info' : 'error');
  }
  if (matching) trace(topic, `${candidates.length} candidate thread${candidates.length === 1 ? '' : 's'} sent for filing`);
  // The last gate before a recording leaves the phone.
  if (sound.length > 0 && phoneVoiceOn()) throw new PhoneVoiceError('the recording stays on the phone');
  if (sound.length > 0) {
    const size = `${sound.length} ${sound.length === 1 ? 'clip' : 'clips'}, ${Math.round(sound.reduce((n, a) => n + a.data.length * 0.75, 0) / 1024)} KB`;
    if (sound.length < recordings.length) void noteVoice(`write-out: ${recordings.length - sound.length} of ${recordings.length} clips missing`);
    try {
      processed = await processAudioDump(sound.map((a) => ({ data: a.data, mimeType: a.mimeType })), ctx, pages);
      said = processed.transcript?.trim() || undefined;
      void noteVoice(`written out by Gemini (${size}): ${wordCount(said ?? processed.notes ?? '')} words`);
    } catch (e) {
      if (e instanceof AiOffError) throw e;
      // Whisper's guess becomes the note for good (the recording is deleted after it), and on a
      // short Bangla clip it often guesses English or Hindi. Gemini busy for a moment is worth
      // waiting for: the recording is kept and tried again with back-off, and Whisper steps in
      // only once Gemini has been busy for a few tries, or can't do it at all (quota, key, refusal).
      const tries = (attempts.get(entry.id)?.count ?? 0) + 1;
      const transient = !isNoConnection(e) && ['busy', 'offline'].includes(classifyAiError(e));
      const waitForGemini = !hasGroq() || (transient && tries < WHISPER_AFTER_BUSY_TRIES);
      // Once per reason: a note retried all day would otherwise fill the log with one line.
      const why = String((e as Error)?.message ?? e).slice(0, 100);
      if (lastVoiceFailure.get(entry.id) !== why) {
        lastVoiceFailure.set(entry.id, why);
        void noteVoice(
          `Gemini couldn't write it out (${size}): ${why}` +
            `${waitForGemini ? (hasGroq() ? '; kept to try Gemini again before Whisper' : '; kept to retry') : '; trying Whisper'}`,
        );
      }
      if (waitForGemini) throw e;
      // Fall back to Groq Whisper if a key exists; otherwise retried later with the recording.
      const whisper = hasGroq() ? begin(topic, 'Whisper (Groq) writing it out') : null;
      const words = hasGroq()
        ? await transcribeAudio(sound, { language: getPreferences().speechLang === 'bn-BD' ? 'bn' : undefined }).catch((groqError) => {
            // Surfaces in the Settings problem report.
            logError('groq', groqError);
            whisper?.('error', String((groqError as Error)?.message ?? groqError).slice(0, 100));
            return '';
          })
        : '';
      if (words) whisper?.('ok', `${wordCount(words)} words ${gist(words)}`);
      if (!words) throw e;
      void noteVoice(`written out by Whisper: ${wordCount(words)} words`);
      said = words;
      const nowEntry = store.snapshot().entries.find((x) => x.id === entry.id);
      if (!nowEntry) return deleteAudio(recordings);
      if (!textOf(nowEntry)) {
        store.updateEntry(entry.id, { blocks: [...buildBlocks({ text: words }), ...nowEntry.blocks], transcript: words });
        shownText = words;
      }
      store.updateEntry(entry.id, { pendingRawText: words, pendingAudioUri: undefined });
      deleteAudio(recordings);
      await nameFromWords(store, nowEntry.threadId, words);
      processed = await processVoiceDump(words, ctx, [], pages);
    }
    deleteAudio(recordings);
  } else if (recordings.length > 0 && !entry.pendingRawText) {
    // The recording is gone or unreadable. This used to end the note quietly as an empty one;
    // say so on the note itself, and in the problem report.
    void noteVoice(`LOST: ${recordings.length} ${recordings.length === 1 ? 'recording' : 'recordings'} couldn't be read`);
    logError('voice note', new Error(`recording couldn't be read (${recordings.map((u) => u.split('/').pop()).join(', ')})`));
    const now = store.snapshot().entries.find((x) => x.id === entry.id);
    store.updateEntry(entry.id, {
      pending: false,
      pendingAudioUri: undefined,
      ...(now && !textOf(now) ? { blocks: [...buildBlocks({ text: LOST_RECORDING }), ...now.blocks] } : {}),
    });
    releaseThread(store, entry.threadId);
    return;
  } else if (entry.pendingRawText || photos.length > 0 || pages.length > 0) {
    transcript = transcript ?? (entry.pendingRawText || undefined);
    const images = (await Promise.all(photos.slice(0, MAX_PHOTOS_TO_AI).map(imageBase64))).filter(
      (b): b is string => !!b,
    );
    processed = await processVoiceDump(entry.pendingRawText ?? '', ctx, images, pages);
  } else {
    store.updateEntry(entry.id, { pending: false });
    releaseThread(store, entry.threadId);
    return;
  }
  const saidText = [said, processed.transcript, processed.notes, entry.pendingRawText].filter(Boolean).join(' ');
  const ownTitle = processed.title && saidText ? titleInSaidWords(processed.title, saidText) : processed.title;
  if (ownTitle && ownTitle !== processed.title) {
    trace(topic, `title "${gist(processed.title, 40)}" had words not said; using "${gist(ownTitle, 40)}"`);
    processed = { ...processed, title: ownTitle };
  }
  trace(
    topic,
    `Gemini read it: ${gist(processed.title, 40)}${said ? ` · heard ${gist(said)}` : ''} · ${processed.kind ?? 'note'} · ${processed.suggestedCategory ?? '?'}` +
      `${processed.summary?.nextSteps?.[0] ? ` · next: ${gist(processed.summary.nextSteps[0], 40)}` : ''}` +
      `${processed.measures?.length ? ` · ${processed.measures.length} amounts` : ''}` +
      `${processed.thread ? ` · match: ${processed.thread.match}${processed.thread.confidence !== undefined ? ` ${Math.round(processed.thread.confidence * 100)}%` : ''}` : ''}`,
    'ok',
  );
  // Text Gemini read off a photo is not something the person said.
  transcript = said ?? transcript ?? (photos.length > 0 ? undefined : processed.transcript);
  const spoken = said ? languageOf(said) : null;
  if (spoken && spoken !== getPreferences().speechLang) setPreferences({ speechLang: spoken });

  // Edits made during the AI call win; numbers and links are still extracted from them.
  const now = store.snapshot().entries.find((e) => e.id === entry.id);
  if (!now || !store.getThread(now.threadId)) return;
  const editedMeanwhile = textOf(now) !== shownText;

  // Every number must appear in the person's words (for a photo, in what Gemini read off it).
  const measures = verifyMeasures(
    processed.measures,
    editedMeanwhile
      ? textOf(now)
      : [entry.pendingRawText, said, photos.length > 0 ? processed.transcript : undefined].filter(Boolean).join('\n') ||
          processed.transcript ||
          processed.notes,
  );
  const handMadeChecklists = now.blocks.filter((b) => b.kind === 'checklist');
  const existingLinks = now.blocks.flatMap((b) => (b.kind === 'link' ? [b.url] : []));
  const links = [...new Set([...existingLinks, ...(processed.links ?? [])])];
  // Hand corrections stay; a link preview arriving meanwhile isn't one.
  const rest = (e: Pick<Entry, 'blocks'>) =>
    JSON.stringify(e.blocks.filter((b) => b.kind !== 'text').map((b) => (b.kind === 'link' ? { kind: b.kind, url: b.url } : b)));
  const correctedMeanwhile = rest(now) !== rest(live);
  const text = buildBlocks({ text: editedMeanwhile ? textOf(now) : processed.notes });
  const blocks: Block[] = correctedMeanwhile
    ? [...text, ...now.blocks.filter((b) => b.kind !== 'text')]
    : [
        ...text,
        ...now.blocks.filter((b) => b.kind === 'image'),
        ...handMadeChecklists,
        ...(measures.length > 0 ? [{ kind: 'measures' as const, items: measures }] : []),
        ...buildBlocks({ links }),
      ];
  const leftOff = now.leftOff || (editedMeanwhile ? undefined : processed.summary?.leftOff);
  const nextStep = now.nextStep || (editedMeanwhile ? undefined : processed.summary?.nextSteps?.[0]);

  setTimeout(() => enrichLinks(entry.id, store), 0);
  store.updateEntry(entry.id, {
    transcript,
    blocks,
    leftOff,
    nextStep,
    searchTerms: editedMeanwhile ? now.searchTerms : cleanSearchTerms(processed.searchTerms),
    pending: false,
    pendingAudioUri: undefined,
    pendingRawText: undefined,
  });

  const tags = processed.tags ?? [];
  // "note" comes back as no kind, which is an answer too.
  const aiKind = asKind(processed.kind);
  const aiCategory = ideaCategory(asCategory(processed.suggestedCategory), aiKind);

  // A recording had no words to find a reminder in at save time; the written-out words do.
  const heard =
    said && !editedMeanwhile
      ? readWords(said, { now: now.createdAt })
      : undefined;
  const heardPlace = said && !editedMeanwhile && getPreferences().places ? readPlaceReminder(said, await loadPlaces()) : undefined;
  const remindFromSound = (threadId: string) => {
    let t = store.getThread(threadId);
    if (!t) return;
    const updates: Partial<MnemoItem> = {};
    if (heardPlace && !(armedPlace(t) && samePlaceReminder(armedPlace(t)!, heardPlace))) {
      const shared = store.snapshot().entries.some((e) => e.threadId === threadId && e.id !== entry.id);
      if (shared && replacesPlaceReminder(t, heardPlace)) {
        // Said into a thread that already reminds at another place (the focus thread, one picked
        // to add to): this note becomes its own thread with its own reminder; neither is lost.
        const created = store.moveEntryToNewThread(entry.id, { title: processed.title, category: aiCategory ?? t.category, tags });
        if (!created) return;
        emitFiling({ type: 'released', entryId: entry.id, fromThreadId: t.id, fromTitle: t.title, toThreadId: created.id });
        t = created;
      }
      updates.place = { ...heardPlace, step: nextStep ?? heard?.nextStep, setAt: Date.now() };
    }
    if (!(heardPlace?.repeat && heard?.repeat) && heard?.due && heard.due >= Date.now() &&
      !(t.dueDate && t.dueDate > Date.now())) {
      Object.assign(updates, { dueDate: heard.due, repeat: heard.repeat, ...appointmentExtras(heard.appointment) });
    }
    offerReminder(t, updates, store, reminderState(t));
  };

  let decision: FilingDecision = { action: 'stay' };
  if (matching && processed.thread) {
    let similarity: Map<string, number> | undefined;
    if (
      filedBy === 'new' &&
      processed.thread.match === 'existing' &&
      processed.thread.confidence >= ATTACH_CONFIDENCE
    ) {
      try {
        const vector = await embedText(processed.notes, 'RETRIEVAL_DOCUMENT');
        const ids = new Set(candidates.map((c) => c.id));
        const all = await getVectors(await embeddingModel());
        similarity = similarityTo(vector, new Map([...ids].flatMap((id) => (all.has(id) ? [[id, all.get(id)!] as const] : []))));
      } catch {
        // The model's answer stands alone.
      }
    }
    decision = decideFiling({
      filedBy,
      match: processed.thread,
      candidates,
      similarity,
      // A place or repeating reminder of its own: connected by a suggestion, never merged.
      ownsReminder: !mayAutoFile(store.getThread(now.threadId), heardPlace),
    });
  }

  {
    const to = 'threadId' in decision ? store.getThread(decision.threadId) : undefined;
    trace(
      topic,
      decision.action === 'stay'
        ? 'filing: stays in its own thread'
        : `filing: ${decision.action}${to ? ` → ${gist(to.title, 40)}` : ''}${'confidence' in decision && decision.confidence !== undefined ? ` (${Math.round(decision.confidence * 100)}%)` : ''}${'reason' in decision && decision.reason ? ` · ${decision.reason}` : ''}`,
    );
  }
  if (decision.action === 'attach') {
    const own = store.getThread(now.threadId);
    const before = store.getThread(decision.threadId);
    // Moves the note, and its thread's reminders with it when the thread is left empty (or refuses).
    const filed = store.fileEntry(entry.id, decision.threadId, { by: 'auto', confidence: decision.confidence });
    if (filed.moved) {
      const target = store.getThread(decision.threadId);
      if (!target) return;
      if (filed.carried?.dueDate) emitReminderSet({ threadId: target.id, at: filed.carried.dueDate, before: reminderState(before) });
      if (tags.length > 0) store.updateItem(target.id, { tags: mergeTags(target.tags, tags) });
      remindFromSound(target.id);
      emitFiling({
        type: 'attached',
        entryId: entry.id,
        fromThreadId: now.threadId,
        toThreadId: target.id,
        toTitle: target.title,
        ownTitle: processed.title,
        ownCategory: aiCategory ?? own?.category ?? 'general',
      });
      await embedThread(store, target.id);
      return;
    }
    // It would have cost a reminder: offer it instead, and keep the note where it is.
    decision = { ...decision, action: 'suggest' };
  }

  if (decision.action === 'release') {
    const from = store.getThread(now.threadId);
    const created = store.moveEntryToNewThread(entry.id, {
      title: processed.title,
      category: aiCategory ?? 'general',
      tags,
    });
    if (!created) return;
    store.updateItem(created.id, { kind: aiKind, ...(processed.summary ? { aiSummary: processed.summary } : {}) });
    remindFromSound(created.id);
    emitFiling({
      type: 'released',
      entryId: entry.id,
      fromThreadId: now.threadId,
      fromTitle: from?.title ?? '',
      toThreadId: created.id,
    });
    await embedThread(store, created.id);
    return;
  }

  const thread = store.getThread(now.threadId);
  if (!thread) return;
  if (thread.pending) {
    store.updateItem(thread.id, {
      title: thread.pinned?.title ? thread.title : processed.title,
      tags: mergeTags(thread.tags, tags),
      ...(thread.category === 'general' && aiCategory ? { category: aiCategory } : {}),
      ...(thread.pinned?.kind || processed.kind === undefined ? {} : { kind: aiKind }),
      aiSummary: processed.summary,
      pending: false,
      pendingAudioUri: undefined,
      pendingRawText: undefined,
      status: 'active',
    });
  } else if (tags.length > 0) {
    store.updateItem(thread.id, { tags: mergeTags(thread.tags, tags) });
  }
  remindFromSound(thread.id);

  if (decision.action === 'suggest') {
    const target = store.getThread(decision.threadId);
    if (target) {
      store.updateEntry(entry.id, {
        filing: { by: 'suggested', threadId: target.id, confidence: decision.confidence },
      });
      emitFiling({
        type: 'suggested',
        entryId: entry.id,
        threadId: thread.id,
        toThreadId: target.id,
        toTitle: target.title,
        reason: decision.reason,
      });
    }
  }

  await embedThread(store, thread.id);
}

async function embedThread(store: CaptureStore, threadId: string): Promise<void> {
  const thread = store.getThread(threadId);
  if (!thread) return;
  await embedAndStore(thread);
}

const BACKOFF_MS = [30_000, 60_000, 2 * 60_000, 5 * 60_000, 10 * 60_000, 30 * 60_000];
const attempts = new Map<string, { count: number; nextAt: number; reason: string }>();

// Same content gets the same block, so the sweep skips it. Kept apart from `attempts`
// (which "try everything now" clears) and persisted. Keyed on content: an edit lets it through.

const BLOCKED_KEY = 'mnemo-ai-blocked';
let blocked = new Map<string, string>();
const blockedLoaded: Promise<void> = readJson(BLOCKED_KEY)
  .then((saved) => {
    if (saved && typeof saved === 'object') blocked = new Map(Object.entries(saved).filter((e): e is [string, string] => typeof e[1] === 'string'));
  })
  .catch(() => undefined);

function saveBlocked(): void {
  writeJson(BLOCKED_KEY, Object.fromEntries(blocked)).catch(() => {
    // Retried on the next change.
  });
}

function sentContent(e: Pick<Entry, 'pendingRawText' | 'pendingAudioUri' | 'blocks'>): string {
  return `${(e.pendingRawText ?? textOf(e)).trim()}|${e.pendingAudioUri ?? ''}`;
}

function isBlockedNote(e: Pick<Entry, 'id' | 'pendingRawText' | 'pendingAudioUri' | 'blocks'>): boolean {
  const declined = blocked.get(e.id);
  return declined !== undefined && declined === sentContent(e);
}

function markBlocked(entryId: string, store: CaptureStore): void {
  const now = store.snapshot().entries.find((x) => x.id === entryId);
  if (!now) return;
  blocked.set(entryId, sentContent(now));
  saveBlocked();
}

function clearBlocked(entryId: string): void {
  if (blocked.delete(entryId)) saveBlocked();
}

/**
 * Google's filter misfires on ordinary notes ("remind me when I get to …"). Text the phone can
 * read is finished here, like offline, instead of waiting on a warning; a recording stays blocked
 * for Retry. True when it was finished.
 */
function declined(entryId: string, store: CaptureStore): boolean {
  const now = store.snapshot().entries.find((x) => x.id === entryId);
  if (now && !now.pendingAudioUri && (now.pendingRawText ?? textOf(now)).trim()) {
    clearBlocked(entryId);
    finishOnDevice(now, store);
    return true;
  }
  markBlocked(entryId, store);
  return false;
}

/** Sends now, safety block included. Throws like structurePendingEntry, except for a declined note the phone finished. */
export async function retryEntryNow(entry: PendingEntry, store: CaptureStore): Promise<void> {
  await blockedLoaded;
  clearBlocked(entry.id);
  attempts.delete(entry.id);
  trace(noteTopic(entry.id), 'Retry tapped: sending now');
  try {
    await structurePendingEntry(entry, store);
  } catch (e) {
    if (classifyAiError(e) === 'blocked' && declined(entry.id, store)) return;
    throw e;
  }
}

/** A few words for the note's chip: why it's still waiting. */
const SHORT_PROBLEM: Record<string, string> = {
  busy: 'Gemini is busy',
  offline: 'no connection, or it timed out',
  quota: 'daily limit used up',
  invalid: 'key not accepted',
  truncated: 'answer cut off',
  empty: 'Gemini sent nothing back',
  other: 'Gemini returned an error',
};

/** Never throws; retries with back-off. Resolves true when every other waiting note would fail the same way, so a sweep stops. */
export async function resolvePendingEntry(entry: PendingEntry, store: CaptureStore): Promise<boolean> {
  await blockedLoaded;
  const current = store.snapshot().entries.find((x) => x.id === entry.id) ?? entry;
  // Declined before this version left it waiting; finish it now if the phone can.
  if (isBlockedNote(current)) {
    declined(entry.id, store);
    return false;
  }
  clearBlocked(entry.id);
  const previous = attempts.get(entry.id);
  if (previous && Date.now() < previous.nextAt) return false;
  const topic = noteTopic(entry.id);
  const done = isStructuring(entry.id) ? null : begin(topic, previous ? `processing, try ${previous.count + 1}` : 'processing');
  try {
    await structurePendingEntry(entry, store);
    attempts.delete(entry.id);
    setAiProblem(null);
    done?.('ok', 'done');
    return false;
  } catch (e) {
    if (e instanceof PhoneVoiceError) {
      const count = (previous?.count ?? 0) + 1;
      const wait = e.notReady ? 0 : BACKOFF_MS[Math.min(count, BACKOFF_MS.length) - 1];
      const reason = e.notReady ? 'needs the speech pack' : "the phone couldn't write it out";
      attempts.set(entry.id, { count, nextAt: Date.now() + wait, reason });
      done?.('warn', e.notReady ? 'waits for the speech pack' : `the phone couldn't write it out: ${e.message} · next try in ${took(wait)}`);
      return false;
    }
    if (!(e instanceof AiOffError)) polishLater(entry.id, store);
    const why = String((e as Error)?.message ?? e).replace(/\s+/g, ' ').slice(0, 120);
    if (e instanceof AiOffError) {
      done?.('warn', 'Gemini is off: waits');
      return true;
    }
    // Nothing reached Gemini, so no back-off.
    if (isNoConnection(e)) {
      attempts.delete(entry.id);
      done?.('warn', 'no connection: tried again when back online or in a minute');
      return true;
    }
    const problem = classifyAiError(e);
    if (problem === 'blocked') {
      done?.('warn', 'declined by the safety filter: the phone reads it instead');
      attempts.delete(entry.id);
      logError('ai', e);
      declined(entry.id, store);
      return false;
    }
    const count = (previous?.count ?? 0) + 1;
    const wait = BACKOFF_MS[Math.min(count, BACKOFF_MS.length) - 1];
    attempts.set(entry.id, { count, nextAt: Date.now() + wait, reason: SHORT_PROBLEM[problem] });
    done?.('error', `${SHORT_PROBLEM[problem]}: ${why} · next try in ${took(wait)}`);
    if (problem === 'invalid' || problem === 'quota') setAiProblem(problem, problem === 'quota' ? aiErrorText(e) : null);
    // Only the first failure is logged; retries would repeat it.
    const worthLogging = problem === 'other' || problem === 'truncated' || problem === 'empty';
    if (worthLogging && !previous) logError('ai', e);
    return problem === 'invalid' || problem === 'quota' || problem === 'busy' || problem === 'offline';
  }
}

/** Why a waiting note hasn't been written out yet, after it has failed more than once; null otherwise. */
export function waitingProblem(entryId: string): { tries: number; text: string } | null {
  const a = attempts.get(entryId);
  if (!a || a.count < 2) return null;
  return { tries: a.count, text: a.reason };
}

export function retryWaitingNow(): void {
  attempts.clear();
}

onApiKeyChanged(retryWaitingNow);
