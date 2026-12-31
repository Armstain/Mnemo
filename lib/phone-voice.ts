import { requireOptionalNativeModule } from 'expo';
import { Directory, DownloadTask, File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';

import { getPreferences } from '@/lib/preferences';
import { trace } from '@/lib/trace';
import { createValueStore } from '@/lib/value-store';

// Voice notes written out on the phone, by tinyasr (github.com/dkaraush/tinyasr, Apache-2.0: Telegram's
// speech recognizer). Nothing is sent anywhere: not to Gemini, not to the phone's Google recognizer.
// The speech pack is downloaded once, when the person turns this on (Settings → How Mnemo thinks), from
// the same commit the app's library is built from (scripts/build-tinyasr.sh), and kept only if each
// file's size and MD5 are exactly these.
//
// Tested on 80 real Bangla–English clips (OpenSLR SLR104) and 20 English ones (Mini LibriSpeech):
// - the Bangla model writes mixed notes best, English words included (often in Bangla letters);
// - the English model is better for notes wholly in English (5% of words wrong against 12%);
// - the language model told the two apart: every English clip scored 0.76 or more, every mixed one
//   0.60 or less. So English takes over only above ENGLISH_ABOVE.

const COMMIT = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84';
const BASE = `https://raw.githubusercontent.com/dkaraush/tinyasr/${COMMIT}/models`;

type PackPart = 'main' | 'english' | 'vad' | 'lid';

export const PHONE_VOICE_FILES: Record<PackPart, { name: string; gz: string; bytes: number; md5: string; unpacked: number }> = {
  main: { name: 'bn.tzf', gz: 'bn.tzf.gz', bytes: 35_834_382, md5: '2a0d83efbd8e303cc3f0f84f1b2b42df', unpacked: 40_115_488 },
  english: { name: 'en.tzf', gz: 'en-ru-uk.tzf.gz', bytes: 33_400_935, md5: '33957aa4682531e6a8e307143a3111c2', unpacked: 38_257_705 },
  vad: { name: 'vad.onnx', gz: 'silero_vad.onnx.gz', bytes: 1_936_861, md5: 'ddf6cdd2283a6813243d11fa8f48caa4', unpacked: 2_204_103 },
  lid: { name: 'lid.bin', gz: 'tinylid.bin.gz', bytes: 3_878_012, md5: '0db86f5a74a07243bf364a1bb14125b7', unpacked: 4_443_098 },
};
const PARTS = Object.keys(PHONE_VOICE_FILES) as PackPart[];
export const PHONE_VOICE_DOWNLOAD_BYTES = PARTS.reduce((n, p) => n + PHONE_VOICE_FILES[p].bytes, 0);
export const PHONE_VOICE_DISK_BYTES = PARTS.reduce((n, p) => n + PHONE_VOICE_FILES[p].unpacked, 0);
export const ENGLISH_ABOVE = 0.7;

export type PhoneVoiceState =
  | { kind: 'missing' }
  | { kind: 'downloading'; done: number; total: number }
  | { kind: 'checking' }
  | { kind: 'ready' }
  | { kind: 'failed'; message: string };

export interface Written {
  text: string;
  /** 'bn' or 'en': the model that wrote it. */
  language: string;
  /** How sure the language model was of the language it heard. */
  confidence: number;
  seconds: number;
  ms: number;
}

interface NativeVoice {
  isAvailable(): boolean;
  transcribe(audio: string, pack: Record<string, string | number | null>): Promise<Written>;
  gunzip(source: string, target: string): Promise<number>;
  release(): Promise<void>;
}

// Absent on iOS, the web, Expo Go and builds made before the module existed.
const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeVoice>('MnemoVoice') : null;

/** This build can write voice out on the phone (the recognizer was built into it). */
export function phoneVoiceSupported(): boolean {
  try {
    return !!native?.isAvailable();
  } catch {
    return false;
  }
}

const FOLDER = 'voice';
/** Room left over after the pack, so the phone isn't filled to the last byte. */
const SPARE_BYTES = 100 * 1024 * 1024;

const state = createValueStore<PhoneVoiceState>({ kind: 'missing' });
export const usePhoneVoiceState = (): PhoneVoiceState => state.useValue();
export const getPhoneVoiceState = (): PhoneVoiceState => state.get();

// A commit of its own: a later pack never mixes with this one's files.
function folder(): Directory {
  const dir = new Directory(Paths.document, FOLDER, COMMIT.slice(0, 7));
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

const fileOf = (part: PackPart) => new File(folder(), PHONE_VOICE_FILES[part].name);

/** Reads what is on the phone. Only files of the exact unpacked size count; each was checked when it arrived. */
export function refreshPhoneVoice(fresh = false): PhoneVoiceState {
  const current = state.get();
  if (current.kind === 'downloading' || current.kind === 'checking') return current;
  try {
    const all = PARTS.every((p) => {
      const f = fileOf(p);
      return f.exists && f.size === PHONE_VOICE_FILES[p].unpacked;
    });
    const next: PhoneVoiceState = all ? { kind: 'ready' } : { kind: 'missing' };
    if (fresh || current.kind !== 'failed' || next.kind === 'ready') state.set(next);
  } catch {
    state.set({ kind: 'missing' });
  }
  return state.get();
}

/**
 * Voice notes are the phone's to write out: turned on, and built in. From here on a recording is never
 * sent out, whether or not the pack has arrived: it waits, and is tried again on the phone (lib/capture.ts).
 */
export function phoneVoiceOn(): boolean {
  return Platform.OS === 'android' && getPreferences().phoneVoice === true && phoneVoiceSupported();
}

/** It can write one out now: turned on, built in, and the pack is here. */
export function phoneVoiceReady(): boolean {
  return phoneVoiceOn() && refreshPhoneVoice().kind === 'ready';
}

let task: DownloadTask | null = null;
let cancelled = false;

/** Downloads, checks and unpacks the speech pack. Resolves when it is ready or has failed (the state says which). */
export async function downloadPhoneVoice(): Promise<void> {
  if (task || state.get().kind === 'downloading' || state.get().kind === 'checking') return;
  if (refreshPhoneVoice().kind === 'ready') return;
  cancelled = false;
  const total = PHONE_VOICE_DOWNLOAD_BYTES;
  try {
    const biggest = Math.max(...PARTS.map((p) => PHONE_VOICE_FILES[p].bytes));
    if (Paths.availableDiskSpace < PHONE_VOICE_DISK_BYTES + biggest + SPARE_BYTES) {
      state.set({ kind: 'failed', message: `Needs ${Math.ceil((PHONE_VOICE_DISK_BYTES + biggest + SPARE_BYTES) / 1e6)} MB free on the phone.` });
      return;
    }
    if (!native) throw new Error("This version of Mnemo can't write voice out on the phone.");
    trace('voice', 'speech pack download started');
    let before = 0;
    for (const part of PARTS) {
      const spec = PHONE_VOICE_FILES[part];
      const done = fileOf(part);
      if (done.exists && done.size === spec.unpacked) {
        before += spec.bytes;
        continue;
      }
      const gz = new File(folder(), `${spec.gz}.part`);
      if (gz.exists) gz.delete();
      state.set({ kind: 'downloading', done: before, total });
      const offset = before;
      task = new DownloadTask(`${BASE}/${spec.gz}`, gz, {
        onProgress: ({ bytesWritten }) => state.set({ kind: 'downloading', done: offset + bytesWritten, total }),
      });
      const got = await task.downloadAsync();
      task.release();
      task = null;
      if (cancelled) return;
      if (!got) throw new Error('The download stopped.');
      const arrived = new File(folder(), `${spec.gz}.part`);
      if (arrived.size !== spec.bytes) throw new Error(`A file arrived the wrong size (${arrived.size} bytes).`);
      state.set({ kind: 'checking' });
      const { getInfoAsync } = await import('expo-file-system/legacy');
      const info = await getInfoAsync(arrived.uri, { md5: true });
      if (!info.exists || info.md5 !== spec.md5) throw new Error("A file arrived damaged (its checksum didn't match).");
      const size = await native.gunzip(arrived.uri, done.uri);
      arrived.delete();
      if (size !== spec.unpacked) throw new Error(`A file unpacked to the wrong size (${size} bytes).`);
      before += spec.bytes;
    }
    if (cancelled) return;
    // Earlier packs, if any.
    for (const other of new Directory(Paths.document, FOLDER).list()) if (other.name !== COMMIT.slice(0, 7)) other.delete();
    state.set({ kind: 'ready' });
    trace('voice', 'speech pack downloaded and checked', 'ok');
  } catch (e) {
    if (cancelled) return;
    const message = String((e as Error)?.message ?? e).slice(0, 160);
    state.set({ kind: 'failed', message: /network|host|connect|timed? ?out|socket/i.test(message) ? 'No connection: try again on Wi-Fi.' : message });
    trace('voice', `speech pack download failed: ${message}`, 'error');
  } finally {
    task?.release();
    task = null;
    try {
      for (const f of folder().list()) if (f instanceof File && f.name.endsWith('.part')) f.delete();
    } catch {
      // Removed with the folder on the next "Remove".
    }
  }
}

export function cancelPhoneVoiceDownload(): void {
  cancelled = true;
  state.set({ kind: 'missing' });
  task?.cancel();
}

/** Deletes the pack (and any unfinished download). */
export async function removePhoneVoice(): Promise<void> {
  cancelPhoneVoiceDownload();
  try {
    await native?.release();
  } catch {
    // Nothing loaded.
  }
  try {
    new Directory(Paths.document, FOLDER).delete();
  } catch {
    // Already gone.
  }
  state.set({ kind: 'missing' });
}

/** Writes a recording out on the phone. Throws when it can't (no pack, a recording it can't read). */
export async function writeOutOnPhone(audioUri: string): Promise<Written> {
  if (!native) throw new Error('no on-device speech recognition in this build');
  const written = await native.transcribe(audioUri, {
    main: fileOf('main').uri,
    mainLanguage: 'bn',
    english: fileOf('english').uri,
    vad: fileOf('vad').uri,
    lid: fileOf('lid').uri,
    englishAbove: ENGLISH_ABOVE,
  });
  return { ...written, text: tidyWords(written.text) };
}

/** The recognizer's words as one line: single spaces, no space before punctuation. */
export function tidyWords(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.!?;:।])/g, '$1')
    .trim();
}
