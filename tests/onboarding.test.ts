import { createElement, act, useEffect } from 'react';
import { create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { resumeOrder } from '@/lib/when';

// Run the real schema, migrations, transaction and reload against SQLite.
const db = new DatabaseSync(':memory:');
let failRead = false;
vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: async () => ({
    execAsync: async (sql: string) => db.exec(sql),
    getFirstAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).get(...args),
    getAllAsync: async (sql: string, ...args: SQLInputValue[]) => {
      if (failRead && sql === 'SELECT * FROM entries') throw Error('Read failed');
      return db.prepare(sql).all(...args);
    },
    runAsync: async (sql: string, ...args: SQLInputValue[]) => db.prepare(sql).run(...args),
    withTransactionAsync: async (work: () => Promise<void>) => {
      db.exec('BEGIN');
      try {
        await work();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  }),
}));

const secure = new Map<string, string>();
const replace = vi.fn();
const schedule = vi.fn();
const cloud = vi.fn();
const recognition = {
  isRecognitionAvailable: () => true,
  supportsOnDeviceRecognition: vi.fn(() => true),
  requestPermissionsAsync: vi.fn(async () => ({ granted: false })),
  start: vi.fn(), abort: vi.fn(),
};
const events = new Map<string, (event: unknown) => void>();
vi.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: recognition,
  useSpeechRecognitionEvent: (name: string, handler: (event: unknown) => void) => events.set(name, handler),
}));
vi.mock('expo-audio', () => ({ RecordingPresets: {}, useAudioRecorder: () => ({}) }));
vi.mock('expo-router', () => ({ router: { replace } }));
vi.mock('expo-clipboard', () => ({ getStringAsync: async () => '' }));
vi.mock('expo-web-browser', () => ({}));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('expo-file-system', () => ({ Directory: class {}, File: class {}, Paths: {} }));
vi.mock('@/lib/storage', () => ({
  storage: { get: async () => null, set: vi.fn(async () => {}) },
  secureStorage: { get: async (k: string) => secure.get(k), set: async (k: string, v: string) => secure.set(k, v) },
  readJson: async () => null, writeJson: async () => {},
}));
vi.mock('@/lib/reminders', () => ({ REMINDER_FIELDS: ['nextStep'], syncReminderForItem: schedule, cancelReminder: vi.fn() }));
vi.mock('@/lib/voice-audio', () => ({ deleteAudio: vi.fn(), joinAudio: () => undefined }));
vi.mock('@/lib/gemini', () => ({ processVoiceDump: cloud, processAudioDump: cloud }));
vi.mock('@/lib/api-key', () => ({ onApiKeyChanged: vi.fn(), validateApiKey: cloud, saveApiKey: cloud }));
vi.mock('@/lib/ai-mode', () => ({ aiEnabled: () => false }));
vi.mock('@/lib/embeddings', () => ({ embedText: cloud }));
vi.mock('@/lib/images', () => ({}));
vi.mock('@/lib/link-preview', () => ({ fetchLinkPreview: cloud }));
vi.mock('@/lib/groq', () => ({}));
vi.mock('@/lib/phone-voice', () => ({ phoneVoiceReady: () => false, writeOutOnPhone: cloud }));
vi.mock('@/lib/place-store', () => ({ loadPlaces: async () => [] }));
vi.mock('@/lib/haptics', () => ({ haptic: { warning: vi.fn(), press: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/voice-log', () => ({ noteVoice: vi.fn(), seconds: String }));
vi.mock('@/lib/trace', () => ({ trace: vi.fn(), gist: String }));
const platform = vi.hoisted(() => ({ OS: 'android', Version: 34 }));
vi.mock('react-native', () => ({
  Modal: 'Modal', Text: 'Text', View: 'View', ScrollView: 'ScrollView', KeyboardAvoidingView: 'KeyboardAvoidingView', Pressable: 'Pressable',
  Platform: platform, useWindowDimensions: () => ({ width: 360, height: 700 }),
  AppState: { addEventListener: () => ({ remove: vi.fn() }) },
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock('moti', () => ({ MotiView: 'View' }));
vi.mock('@/components/ui/Text', () => ({ Text: 'Text' }));
vi.mock('@/components/ui/TextInput', () => ({ TextInput: 'Input' }));
vi.mock('@/components/ui/Button', () => ({ Button: 'Button', IconButton: 'IconButton' }));
vi.mock('@/components/ui/Icon', () => ({ Icon: 'Icon' }));
vi.mock('@/components/ui/Card', () => ({ Card: 'Card' }));
vi.mock('@/components/ui/RecordButton', () => ({ RecordButton: 'RecordButton' }));
vi.mock('@/components/ui/ThreadRing', () => ({ OpenRing: 'Ring' }));
vi.mock('@/hooks/use-keyboard-inset', () => ({ useKeyboardInset: () => ({ inset: 0, open: false }) }));
vi.mock('@/hooks/use-theme', () => ({ useThemeColors: () => ({}) }));
vi.mock('@/hooks/use-enter', () => ({ useEnter: () => ({ rise: vi.fn(), fade: vi.fn() }) }));
vi.mock('@/hooks/use-accessibility-motion', () => ({ useReduceMotion: () => true }));
vi.mock('@/utils/motion', () => ({ REDUCED: {} }));
vi.mock('@/utils/web', () => ({ noFocusRing: {} }));

const { default: Onboarding } = await import('@/app/onboarding');
const { MnemoStoreProvider, useMnemoStore } = await import('@/hooks/use-mnemo-store');
const { StepEditor } = await import('@/components/thread/StepEditor');
const { ResumeStep } = await import('@/components/ui/ResumeStep');
const { isOnboarded } = await import('@/lib/onboarding');
const { initDb, deleteAllItems, countItems, getAllEntries, getAllItems } = await import('@/lib/db');
const { getPreferences } = await import('@/lib/preferences');

let tree: ReactTestRenderer;
function Home() {
  const store = useMnemoStore();
  const item = resumeOrder(store.items)[0];
  return item ? createElement(ResumeStep, { item, note: item.content }) : null;
}
function Thread() {
  const store = useMnemoStore();
  const thread = resumeOrder(store.items)[0];
  return thread ? createElement(StepEditor, { thread }) : null;
}
async function mount(screen: typeof Home | typeof Thread | typeof Onboarding) {
  await act(async () => {
    tree = create(createElement(MnemoStoreProvider, null, createElement(screen)));
  });
}
const input = (accessibilityLabel = 'Your first thought') => tree.root.findByProps({ accessibilityLabel });
async function tap(label: string) {
  const button = tree.root.find((node) => !!node.props.onPress &&
    [node.props.children, node.props.label, node.props.accessibilityLabel, typeof node.children[0] === 'object' && node.children[0].props.children].includes(label));
  expect(button.props.disabled).toBeFalsy();
  await act(async () => { await button.props.onPress(); });
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  failRead = false;
  platform.Version = 34;
  secure.clear();
  vi.clearAllMocks();
  await initDb();
  await deleteAllItems();
  await mount(Onboarding);
  await tap('Record or type a note');
});
afterEach(async () => {
  await act(async () => tree.unmount());
  vi.unstubAllGlobals();
});

it('types a mixed note without a key, retries a failed write, skips setup and reloads the saved thread', async () => {
  const note = 'Send the নীল project draft tomorrow at 5 pm';
  const prefs = getPreferences();
  await tap('Type');
  await act(async () => input().props.onChangeText(note));
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON entries BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  await tap('Save note');
  db.exec('DROP TRIGGER fail');
  expect(input().props.value).toBe(note);
  expect(await countItems()).toBe(0);
  expect(await isOnboarded()).toBe(false);
  await tap('Save note');
  expect(tree.root.findByProps({ selectable: true }).props.children).toBe(note);
  expect(schedule).not.toHaveBeenCalled();
  expect(await isOnboarded()).toBe(true);
  await tap('Set up AI');
  await tap('Not now');
  expect(cloud).not.toHaveBeenCalled();
  expect(getPreferences()).toBe(prefs);
  expect(replace).toHaveBeenCalledWith('/(tabs)');
  await act(async () => tree.unmount());
  await mount(Home);
  const items = await getAllItems();
  expect(items).toHaveLength(1);
  const reopened = tree.root.findByType(ResumeStep).props.item;
  expect(reopened.id).toBe(items[0].id);
  expect(reopened.dueDate).toBeTruthy();
  expect(schedule).toHaveBeenCalledWith(expect.objectContaining({ id: reopened.id }));
  const [entry] = await getAllEntries();
  expect(entry).toMatchObject({ threadId: reopened.id, transcript: note, source: 'text' });
  expect(entry.pending).toBeFalsy();
});

it('falls back to typing on permission denial, then adds and edits the missing next step', async () => {
  await tap('Record');
  expect(recognition.requestPermissionsAsync).toHaveBeenCalledOnce();
  expect(recognition.start).not.toHaveBeenCalled();
  expect(JSON.stringify(tree.toJSON())).toContain('Microphone access denied');
  await act(async () => input().props.onChangeText('The sky was purple.'));
  await tap('Save note');
  await tap('See my thread');
  expect(await isOnboarded()).toBe(true);
  await act(async () => tree.unmount());
  await mount(Home);
  expect(tree.root.findAll((node) => !!node.props.onPress)).toHaveLength(0);
  await act(async () => tree.unmount());
  await mount(Thread);
  await tap('Add next step');
  await act(async () => input('Next step').props.onChangeText('Paint it'));
  await tap('Save step');
  await tap('Edit next step');
  await act(async () => input('Next step').props.onChangeText('Discard me'));
  await tap('Cancel');
  expect((await getAllItems())[0].nextStep).toBe('Paint it');
  await tap('Edit next step');
  expect(input('Next step').props.value).toBe('Paint it');
  await act(async () => input('Next step').props.onChangeText('Sketch it'));
  await tap('Save step');
  expect((await getAllItems())[0]).toMatchObject({ nextStep: 'Sketch it', pinned: { nextStep: true } });
  await act(async () => tree.unmount());
  await mount(Home);
  expect(JSON.stringify(tree.toJSON())).toContain('Sketch it');
  expect(tree.root.findAll((node) => !!node.props.onPress || !!node.props.onChangeText)).toHaveLength(0);
});

it('does not ask for permission when on-device recognition is unsupported', async () => {
  recognition.supportsOnDeviceRecognition.mockReturnValueOnce(false);
  await tap('Record');
  expect(recognition.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(input().props.value).toBe('');
});

it('keeps partial words in the editor when device speech fails', async () => {
  recognition.requestPermissionsAsync.mockResolvedValueOnce({ granted: true });
  await tap('Record');
  expect(recognition.start).toHaveBeenCalledWith(expect.objectContaining({ requiresOnDeviceRecognition: true }));
  await act(async () => events.get('result')!({ results: [{ transcript: 'A draft' }] }));
  await act(async () => events.get('error')!({ error: 'network' }));
  expect(input().props.value).toBe('A draft');
});

it('avoids the general Android recognizer on API 32 even when the support probe returns true', async () => {
  platform.Version = 32;
  await tap('Record');
  expect(recognition.requestPermissionsAsync).not.toHaveBeenCalled();
  expect(input().props.value).toBe('');
});

it('keeps the editor draft and skips reminders until commit, then recovers from a failed launch read', async () => {
  const { writeDraft, readDraft } = await import('@/lib/db');
  const { saveNote } = await import('@/lib/capture');
  const observed = vi.fn<(store: ReturnType<typeof useMnemoStore>) => void>();
  const current = () => observed.mock.lastCall![0];
  function Grab() {
    const store = useMnemoStore();
    useEffect(() => { observed(store); }, [store]);
    return null;
  }
  await act(async () => tree.unmount());
  await mount(Grab);
  const text = 'Review the বই';
  const draft = { destination: '', payload: JSON.stringify({ text }) };
  await writeDraft('', draft.payload);
  const save = () => saveNote('text', { text, draft, store: current(), category: 'general', dueDate: Date.now() + 3600000 });
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON entries BEGIN SELECT RAISE(ABORT, 'full'); END");
  try {
    await expect(save()).rejects.toThrow('full');
  } finally {
    db.exec('DROP TRIGGER fail');
  }
  expect(current().snapshot()).toMatchObject({ items: [], entries: [] });
  expect(schedule).not.toHaveBeenCalled();
  expect(await readDraft('')).toBe(draft.payload);
  await act(async () => { await save(); });
  expect(await readDraft('')).toBeNull();
  expect(schedule).toHaveBeenCalledOnce();
  const [original] = current().snapshot().items;
  await act(async () => tree.unmount());
  failRead = true;
  await mount(Grab);
  expect(tree.root.findAllByType(Grab)).toHaveLength(0);
  failRead = false;
  await tap('Try again');
  expect(current().isLoaded).toBe(true);
  expect(current().snapshot().items).toEqual([expect.objectContaining({ id: original.id })]);
  expect(current().snapshot().entries).toEqual([expect.objectContaining({ transcript: text })]);
});

it('recovers the same Undo token after a restart, then edits, moves and completes the restored note', async () => {
  const observed = vi.fn<(store: ReturnType<typeof useMnemoStore>) => void>();
  const current = () => observed.mock.lastCall![0];
  function Grab() {
    const store = useMnemoStore();
    useEffect(() => { observed(store); }, [store]);
    return null;
  }
  await act(async () => tree.unmount());
  await mount(Grab);
  const save = (title: string) => current().saveLocalThread(
    { title, tags: [], category: 'study', status: 'active', kind: 'task' },
    { source: 'text', blocks: [{ kind: 'text', markdown: title }], nextStep: 'Open the book' },
  );
  await act(async () => { await save('Study বাংলা'); });
  const [entry] = current().snapshot().entries;
  const identity = entry.blocks[0].blockId;
  expect(identity).toBeTruthy();
  await act(async () => { await current().deleteItem(entry.threadId, entry.id); });
  const pending = current().pendingDelete!;
  expect(pending.whole).toBe(1);
  await act(async () => tree.unmount());
  await mount(Grab);
  expect(current().snapshot().items).toEqual([]);
  expect(current().pendingDelete).toEqual(pending);
  await act(async () => { expect(await current().undoDelete(pending.token)).toBe(true); });
  expect(current().snapshot().entries[0].blocks[0].blockId).toBe(identity);
  await act(async () => {
    current().updateEntry(entry.id, { blocks: [{ kind: 'text', markdown: 'Study বাংলা again' }] });
    await save('Reading');
  });
  const destination = current().snapshot().items.find(item => item.title === 'Reading')!;
  await act(async () => {
    expect(current().fileEntry(entry.id, destination.id, { by: 'user' }).moved).toBe(true);
    current().saveThreadEdit(destination.id, 'Read chapter two');
    current().completeItem(destination.id);
    await countItems();
  });
  await act(async () => tree.unmount());
  await mount(Grab);
  expect(current().snapshot().items).toMatchObject([{ id: destination.id, status: 'completed' }]);
  expect(current().snapshot().entries.find(e => e.id === entry.id)).toMatchObject({
    threadId: destination.id, blocks: [{ blockId: identity, markdown: 'Study বাংলা again' }],
  });
});
