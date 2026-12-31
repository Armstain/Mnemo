import { DriveSession, PilotError } from '../../packages/sync-core/drive-provider';
import { authorizeBrave } from '../chrome/brave';
import { cleanLink } from './notebook';

declare const __CAPTURE_CLIENT__: string;
declare const __CAPTURE_REDIRECT__: string;
declare const __CAPTURE_BROWSER__: string;
interface Extension {
  runtime: { id: string; getURL(path: string): string };
  tabs: {
    create(input: { url: string }): Promise<unknown>;
    query(input: { active: true; currentWindow: true }): Promise<{ id?: number; url?: string; title?: string }[]>;
  };
  scripting?: {
    executeScript(input: { target: { tabId: number }; func: () => string }): Promise<{result?: string}[]>;
  };
  identity?: Parameters<typeof authorizeBrave>[0];
}
const api = globalThis as typeof globalThis & { browser?: Extension; chrome?: Extension };
const extension = api.browser ?? api.chrome;
export const driveReady = !!(__CAPTURE_CLIENT__ && extension?.identity?.launchWebAuthFlow);
export const canRead = !!extension?.tabs && !!extension?.scripting;

export function openSync(section: 'sync' | 'restore' | 'app' = 'sync') {
  if (!extension) throw Error();
  return extension.tabs.create({ url: extension.runtime.getURL('index.html') + '#' + section });
}

// Tokens are eligible for the extension's memory-only session cache only
// after a successful exchange with the paired vault.
const grants = new WeakMap<DriveSession, { token: string; until: number }>();
export const verifiedGrant = (session: DriveSession) => grants.get(session);

export async function connect(silent = false) {
  const identity = extension?.identity;
  if (!extension || !identity || !driveReady) throw new PilotError('Drive is unavailable in this build.');
  try {
    const token = await authorizeBrave(identity, extension.runtime.id, __CAPTURE_CLIENT__, __CAPTURE_BROWSER__ === 'firefox', silent, __CAPTURE_REDIRECT__);
    const session = new DriveSession(token);
    grants.set(session, { token, until: Date.now() + 45 * 60000 });
    return session;
  } catch {
    throw new PilotError('Sign-in did not finish. Check the browser registration and Google test account.');
  }
}

export async function readPage(withQuote: boolean) {
  if (!extension) throw Error();
  const [tab] = await extension.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || tab.id === undefined || !/^https?:/i.test(tab.url)) {
    throw new PilotError('This page is restricted. Type your note or paste a public link.');
  }
  const url = new URL(cleanLink(tab.url));
  // Default to a preview without tracking parameters or fragments.
  url.search = '';
  url.hash = '';
  let note = '';
  if (withQuote) {
    try {
      const results = await extension.scripting!.executeScript({
        target: { tabId: tab.id },
        func: () => (window.getSelection()?.toString() || '').slice(0, 8193),
      });
      note = results[0]?.result?.trim() ?? '';
    } catch { throw new PilotError('Can’t read this page. Paste your selection instead.'); }
    if (!note) throw new PilotError('Select a passage on the page first.');
    if (note.length > 8192) throw new PilotError('Select a shorter passage, up to 8,192 characters.');
  }
  return { url: url.href, title: (tab.title ?? '').slice(0, 160), note };
}
