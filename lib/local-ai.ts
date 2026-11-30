import { Platform } from 'react-native';
import type { LlamaContext } from 'llama.rn';
import {
  jsonIn,
  LOCAL_ANSWER_SCHEMA,
  LOCAL_NOTES_SYSTEM,
  LOCAL_OVERVIEW_SCHEMA,
  LOCAL_SCHEMA,
  LOCAL_SYSTEM,
  localAskPrompt,
  localOrganisePrompt,
  localPrompt,
  localRebriefPrompt,
  readLocalAnswer,
  readLocalAsk,
  readLocalRebrief,
  type LocalReading,
} from '@/lib/local-prompt';
import { localModelPath, localModelReady } from '@/lib/local-model';
import { aiEnabled } from '@/lib/ai-mode';
import { AiOffError, type NoteForQuestion } from '@/lib/gemini';
import { getPreferences } from '@/lib/preferences';
import { begin } from '@/lib/trace';

// The on-device model (llama.cpp through llama.rn): opened when a note needs it, run one note
// at a time, and closed again after a quiet minute so its ~1 GB of memory goes back to the phone.

/** Room for the system prompt, a note cut to LOCAL_MAX_NOTE_CHARS and the answer. */
const CONTEXT_TOKENS = 4096;
const ANSWER_TOKENS = 160;
/** Measured: higher and the 0.8B model starts drifting from the note's own words. */
const TEMPERATURE = 0.1;
const CLOSE_AFTER_MS = 60_000;

let context: Promise<LlamaContext> | null = null;
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let queue: Promise<unknown> = Promise.resolve();

/** True when the on-device model may read notes: turned on, and the model is on the phone. */
export function localAiEnabled(): boolean {
  const prefs = getPreferences();
  return Platform.OS === 'android' && prefs.localModel === true && localModelReady();
}

async function open(): Promise<LlamaContext> {
  if (!context) {
    context = (async () => {
      const { initLlama } = await import('llama.rn');
      return initLlama({ model: localModelPath(), n_ctx: CONTEXT_TOKENS, n_gpu_layers: 0, use_mlock: false });
    })();
    context.catch(() => {
      context = null;
    });
  }
  return context;
}

function scheduleClose(): void {
  if (closeTimer) clearTimeout(closeTimer);
  closeTimer = setTimeout(() => void closeLocalAi(), CLOSE_AFTER_MS);
}

/** Frees the model's memory. Safe to call at any time; the next note opens it again. */
export async function closeLocalAi(): Promise<void> {
  if (closeTimer) clearTimeout(closeTimer);
  closeTimer = null;
  const open = context;
  context = null;
  if (!open) return;
  try {
    await (await open).release();
  } catch {
    // Never opened, or already released.
  }
}

/** One note at a time: the model is single-threaded and a second note would only wait inside it. */
function serial<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

function complete(
  topic: string,
  what: string,
  user: string,
  opts: { system?: string; schema?: object; tokens: number },
): Promise<string> {
  return serial(async () => {
    const done = begin(topic, `on-device model ${what}`);
    try {
      const llama = await open();
      const result = await llama.completion({
        messages: [
          { role: 'system', content: opts.system ?? LOCAL_NOTES_SYSTEM },
          { role: 'user', content: user },
        ],
        ...(opts.schema ? { response_format: { type: 'json_schema' as const, json_schema: { strict: true, schema: opts.schema } } } : {}),
        enable_thinking: false,
        n_predict: opts.tokens,
        temperature: TEMPERATURE,
      });
      const raw = result.content || result.text;
      done('ok', raw.slice(0, 120));
      return raw;
    } catch (e) {
      done('error', String((e as Error)?.message ?? e).slice(0, 120));
      throw e;
    } finally {
      scheduleClose();
    }
  });
}

/** Names, sorts and tags a note on the phone. Null when the model had nothing usable to say; throws if it couldn't run. */
export async function readNoteLocally(note: string, topic: string): Promise<LocalReading | null> {
  const raw = await complete(topic, 'reading it', localPrompt(note), { system: LOCAL_SYSTEM, schema: LOCAL_SCHEMA, tokens: ANSWER_TOKENS });
  return readLocalAnswer(raw, note);
}

export async function askNotesLocally(question: string, notes: NoteForQuestion[]): Promise<{ answer: string; sourceIds: string[] }> {
  const raw = await complete('ask', 'answering', localAskPrompt(question, notes), { schema: LOCAL_ANSWER_SCHEMA, tokens: 240 });
  const read = readLocalAsk(raw, notes.map((n) => n.id));
  if (!read) throw new Error('The on-device model had no answer');
  return read;
}

export async function organiseNotesLocally(title: string, notes: { text: string; at: number }[]): Promise<unknown> {
  const raw = await complete('organise', 'organising', localOrganisePrompt(title, notes), { schema: LOCAL_OVERVIEW_SCHEMA, tokens: 700 });
  return jsonIn(raw);
}

export async function rebriefLocally(input: { title: string; timeAway: string; whereLeftOff?: string; nextSteps?: string[] }): Promise<string> {
  const script = readLocalRebrief(await complete('rebrief', 'writing the brief', localRebriefPrompt(input), { tokens: 160 }));
  if (!script) throw new Error('The on-device model had no brief');
  return script;
}

export const anyAiEnabled = (): boolean => aiEnabled() || localAiEnabled();

export async function eitherAi<T>(cloud: () => Promise<T>, local: () => Promise<T>): Promise<T> {
  let cloudError: unknown;
  if (aiEnabled()) {
    try {
      return await cloud();
    } catch (e) {
      if (!localAiEnabled()) throw e;
      cloudError = e;
    }
  } else if (!localAiEnabled()) {
    throw new AiOffError();
  }
  try {
    return await local();
  } catch (e) {
    throw cloudError ?? e;
  }
}
