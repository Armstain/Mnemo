import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entry, MnemoItem } from '@/types/mnemo';

// Phone voice on: a recording the phone couldn't write out is kept and tried again on the phone.
// It must never reach Gemini or Whisper as sound, however often it fails.

const t = vi.hoisted(() => ({
  ai: true,
  on: true,
  ready: true,
  phoneFails: false,
  heard: 'buy milk tomorrow',
  geminiFails: false,
  audioSent: 0,
  textSent: [] as string[],
  deleted: [] as string[],
  present: true,
}));

vi.mock('@react-native-async-storage/async-storage', () => ({ default: { getItem: async () => null, setItem: async () => {} } }));
vi.mock('expo-secure-store', () => ({}));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }));
vi.mock('@/lib/db', () => ({ getVectors: async () => new Map(), upsertEmbedding: async () => {} }));
vi.mock('@/lib/embeddings', () => ({ embedText: async () => new Float32Array(), embeddingModel: async () => 'm', embeddableText: () => '', toBlob: () => new Uint8Array() }));
vi.mock('@/lib/images', () => ({ imageBase64: async () => '', imagesOf: () => [] }));
vi.mock('@/lib/link-preview', () => ({ fetchLinkPreview: async () => null }));
vi.mock('@/lib/local-polish', () => ({ polishLater: () => {} }));
vi.mock('@/lib/voice-audio', () => ({
  deleteAudio: (uris: string[] | string | undefined) => void t.deleted.push(...(typeof uris === 'string' ? uris.split('\n') : uris ?? [])),
  joinAudio: (uris: string[]) => (uris.length ? uris.join('\n') : undefined),
  splitAudio: (uri?: string) => (uri ? uri.split('\n') : []),
  presentAudio: (uris: string[]) => (t.present ? uris : []),
  loadAudio: async (uris: string[]) => (t.present ? uris.map(() => ({ data: 'AAAA', mimeType: 'audio/m4a' })) : []),
}));
vi.mock('@/lib/phone-voice', () => ({
  phoneVoiceOn: () => t.on,
  phoneVoiceReady: () => t.on && t.ready,
  writeOutOnPhone: async () => {
    if (t.phoneFails) throw new Error('503 decoder UNAVAILABLE');
    return { text: t.heard };
  },
}));
vi.mock('@/lib/groq', () => ({ hasGroq: () => true, transcribeAudio: async () => ((t.audioSent += 1), 'whisper') }));
vi.mock('@/lib/errors', () => ({ logError: () => {} }));
vi.mock('@/lib/ai-mode', () => ({ aiEnabled: () => t.ai, setAiProblem: () => {} }));
vi.mock('@/lib/preferences', () => ({ getPreferences: () => ({ places: false, speechLang: 'en-US' }), setPreferences: () => {} }));
vi.mock('@/lib/place-store', () => ({ getPlaces: () => [], loadPlaces: async () => [] }));
vi.mock('@/lib/gemini', () => ({
  AiOffError: class AiOffError extends Error {},
  processAudioDump: async () => ((t.audioSent += 1), {}),
  processVoiceDump: async (text: string) => {
    t.textSent.push(text);
    if (t.geminiFails) throw new Error('503 UNAVAILABLE');
    return { title: 'Milk', notes: text, links: [], tags: [], summary: { leftOff: '', nextSteps: [], resources: [] } };
  },
}));

const { NOTHING_HEARD, LOST_RECORDING, resolvePendingEntry, retryEntryNow, retryWaitingNow, saveNote, waitingProblem } = await import('@/lib/capture');
const { retryProblemText } = await import('@/lib/ai-error');

const REC = 'file:///rec/1.m4a';
function setup(entry: Partial<Entry> = {}) {
  const at = Date.now();
  const state = {
    items: [{ id: 'V', title: 'Voice note', type: 'note', content: '', links: [], tags: [], category: 'general', status: 'active', pending: true, createdAt: at, updatedAt: at } as MnemoItem],
    entries: [{ id: 'v1', threadId: 'V', createdAt: at, updatedAt: at, source: 'voice', blocks: [], filing: { by: 'new' }, pending: true, pendingAudioUri: REC, ...entry } as Entry],
  };
  const store = {
    snapshot: () => state,
    getThread: (id: string) => state.items.find((i) => i.id === id),
    getFocusThreadId: () => null,
    updateEntry: (id: string, u: object) => (state.entries = state.entries.map((e) => (e.id === id ? { ...e, ...u } : e))),
    updateItem: (id: string, u: object) => (state.items = state.items.map((i) => (i.id === id ? { ...i, ...u } : i))),
    saveCapture: async (threadId: string, e: object) => {
      const made = { id: 'new', threadId, createdAt: at, updatedAt: at, ...e } as Entry;
      state.entries = [...state.entries, made];
      return { thread: state.items.find((i) => i.id === threadId)!, entry: made };
    },
  };
  return { state, store: store as never, note: () => state.entries.find((e) => e.id === 'v1')! };
}
const textOf = (e: Entry) => e.blocks.flatMap((b) => (b.kind === 'text' ? [b.markdown] : [])).join();

beforeEach(() => {
  Object.assign(t, { ai: true, on: true, ready: true, phoneFails: false, heard: 'buy milk tomorrow', geminiFails: false, audioSent: 0, textSent: [], deleted: [], present: true });
  retryWaitingNow();
});

describe('a recording the phone could not write out', () => {
  it('is kept and retried on the phone, never sent as sound, even after many failures', async () => {
    t.phoneFails = true;
    const { store, note } = setup();
    const clock = vi.spyOn(Date, 'now');
    const start = Date.now();
    try {
      for (let i = 0; i < 6; i++) {
        clock.mockReturnValue(start + i * 60 * 60_000);
        // Never holds up the other waiting notes.
        expect(await resolvePendingEntry(note(), store)).toBe(false);
      }
    } finally {
      clock.mockRestore();
    }
    expect(note()).toMatchObject({ pending: true, pendingAudioUri: REC });
    expect(waitingProblem('v1')).toEqual({ tries: 6, text: "the phone couldn't write it out" });
    expect([t.audioSent, t.textSent, t.deleted]).toEqual([0, [], []]);
  });

  it('once written out, only its words go to Gemini and the recording is deleted', async () => {
    const { state, store, note } = setup();
    await resolvePendingEntry(note(), store);
    expect(t.audioSent).toBe(0);
    expect(t.textSent).toEqual(['buy milk tomorrow']);
    expect(note()).toMatchObject({ pending: false, transcript: 'buy milk tomorrow' });
    expect(t.deleted).toContain(REC);
    expect(state.items[0]).toMatchObject({ title: 'Milk', pending: false });
    expect(state.items[0].dueDate).toBeGreaterThan(Date.now());
  });

  it('Gemini failing afterwards leaves the words waiting, not the recording', async () => {
    t.geminiFails = true;
    const { store, note } = setup();
    await resolvePendingEntry(note(), store);
    expect(note()).toMatchObject({ pending: true, pendingRawText: 'buy milk tomorrow', pendingAudioUri: undefined });
    expect(t.audioSent).toBe(0);
  });

  it('waits for the speech pack without backing off, and Retry says so', async () => {
    t.ready = false;
    const { store, note } = setup();
    await resolvePendingEntry(note(), store);
    const error = await retryEntryNow(note(), store).catch((e: unknown) => e);
    expect(retryProblemText(error).message).toMatch(/speech pack/);
    await resolvePendingEntry(note(), store);
    t.ready = true;
    await resolvePendingEntry(note(), store);
    expect(note().pending).toBe(false);
    expect(t.audioSent).toBe(0);
  });

  it('keeps the words it was added to', async () => {
    const { store, note } = setup({ blocks: [{ kind: 'text', markdown: 'Shopping:' }], pendingRawText: 'Shopping:' });
    await resolvePendingEntry(note(), store);
    expect(t.textSent).toEqual(['Shopping: buy milk tomorrow']);
  });

  it('with no speech in it, or gone, says so on the note', async () => {
    t.heard = '';
    const silent = setup();
    await resolvePendingEntry(silent.note(), silent.store);
    expect(textOf(silent.note())).toBe(NOTHING_HEARD);
    expect(silent.state.items[0].pending).toBe(false);
    t.present = false;
    const gone = setup();
    await resolvePendingEntry(gone.note(), gone.store);
    expect(textOf(gone.note())).toBe(LOST_RECORDING);
    expect(gone.note().pending).toBe(false);
  });

  it('turned off again, Gemini gets recordings as before', async () => {
    t.on = false;
    const { store, note } = setup();
    await resolvePendingEntry(note(), store);
    expect(t.audioSent).toBe(1);
  });
});

describe('offline', () => {
  it('a saved recording waits instead of being deleted, then the phone finishes the note', async () => {
    t.ai = false;
    t.phoneFails = true;
    const { state, store } = setup({ pending: false, pendingAudioUri: undefined });
    await saveNote('voice', { text: '', audio: [REC], category: 'general', threadId: 'V', store });
    const made = () => state.entries.find((e) => e.id === 'new')!;
    await vi.waitFor(() => expect(waitingProblem('new') ?? made().pending).toBeTruthy());
    expect(made()).toMatchObject({ pending: true, pendingAudioUri: REC });
    expect(t.deleted).toEqual([]);
    t.phoneFails = false;
    await vi.waitFor(async () => {
      retryWaitingNow();
      await resolvePendingEntry(made(), store);
      expect(made().pending).toBe(false);
    });
    expect(textOf(made())).toBe('buy milk tomorrow');
    expect(state.items[0].pending).toBe(false);
    expect([t.audioSent, t.textSent]).toEqual([0, []]);
  });
});
