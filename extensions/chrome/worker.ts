import { Drive, DriveError, scope } from '../../packages/sync-core/drive';
import { samples, seal } from '../../packages/sync-core/probe';
import { answerDrive } from './exchange';
import { authorizeBrave } from './brave';

declare const __MNEMO_BRAVE_CLIENT_ID__: string;
type Message = { mode: 'manual' | 'drive'; code: string; packet: string };
type Result = { error: string } | { sample: string; reply?: string };
declare const chrome: {
  runtime: {
    id: string;
    getURL(path: string): string;
    getManifest(): { oauth2?: { scopes: string[] } };
    onMessage: { addListener(listener: (message: Message, sender: { id?: string; url?: string },
      respond: (result: Result) => void) => boolean): void };
  };
  action: { onClicked: { addListener(handler: () => void): void } };
  tabs: { create(options: { url: string }): Promise<unknown> };
  identity: Parameters<typeof authorizeBrave>[0] & {
    getAuthToken(options: { interactive: boolean }): Promise<{ token?: string; grantedScopes?: string[] }>;
    removeCachedAuthToken(options: { token: string }): Promise<void>;
  };
  storage: { local: Parameters<typeof answerDrive>[2] };
};

const url = chrome.runtime.getURL('lab.html');
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
chrome.action.onClicked.addListener(() => { void chrome.tabs.create({ url }); });

async function run({ mode, code, packet }: Message): Promise<Result> {
  if (mode === 'manual') return { sample: samples.phone, reply: seal(code, random, packet) };
  if (mode === 'drive' && __MNEMO_BRAVE_CLIENT_ID__) {
    const token = await authorizeBrave(chrome.identity, chrome.runtime.id, __MNEMO_BRAVE_CLIENT_ID__);
    await answerDrive(new Drive(token), code, chrome.storage.local, random);
    return { sample: samples.phone };
  }
  const scopes = chrome.runtime.getManifest().oauth2?.scopes;
  if (mode !== 'drive' || scopes?.length !== 1 || scopes[0] !== scope) throw Error('Drive is unavailable in this build.');
  const auth = await chrome.identity.getAuthToken({ interactive: true }).catch(() => {
    throw Error('Google authorization failed. Check Chrome sign-in, test access and registration.');
  });
  const token = auth.token;
  if (!token || (auth.grantedScopes && !auth.grantedScopes.includes(scope))) throw Error('Drive app data permission missing.');
  try {
    await answerDrive(new Drive(token), code, chrome.storage.local, random);
    return { sample: samples.phone };
  } catch (error) {
    if (error instanceof DriveError && error.status === 401) await chrome.identity.removeCachedAuthToken({ token });
    throw error;
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== url) return false;
  run(message).then(respond, error => respond({ error: error instanceof Error ? error.message : 'Test failed. Retry.' }));
  return true;
});
