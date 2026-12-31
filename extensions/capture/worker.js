import { DriveSession } from '../../packages/sync-core/drive-provider';
import { pageLink, unlock } from './notebook';
import { connect, driveReady, verifiedGrant } from './platform';
import { api, cacheGrant, changes, remembered } from './trust';

const periodic = 'mnemo-pull';
const retry = 'mnemo-retry';
const menus = [
  ['page', 'Save page to Mnemo'],
  ['link', 'Save link to Mnemo'],
  ['selection', 'Save selection to Mnemo'],
];
export function clipInput(info, tab) {
  const link = info.menuItemId === 'link';
  const address = link ? info.linkUrl : info.pageUrl;
  if (!address || !/^https?:/i.test(address)) throw Error();
  const url = pageLink(address);
  const note = info.menuItemId === 'selection' ? info.selectionText?.trim() : '';
  if (info.menuItemId === 'selection' && (!note || note.length > 8192)) throw Error();
  return { title: link ? new URL(url).hostname : (tab.title || '').slice(0, 160), url, note, parent: '' };
}

export function background() {
  const { runtime, alarms, storage, action, contextMenus } = api;
  const clips = new Map();
  let active, scheduled;
  let again = false;

  const badge = text => action.setBadgeText({ text });
  async function report(state) {
    await storage.session.set({ state });
    changes.postMessage(state);
    await badge(state === 'synced' ? '' : state === 'local' ? '✓' : state === 'waiting' ? '…' : '!');
  }
  async function schedule() {
    const access = await remembered();
    if (driveReady && access?.mode === 'paired') {
      if (!await alarms.get(periodic)) await alarms.create(periodic, { periodInMinutes: 30 });
      return true;
    }
    if (alarms) await Promise.all([alarms.clear(periodic), alarms.clear(retry)]);
    return false;
  }
  async function exchange(allowRetry) {
    const access = await remembered();
    if (!driveReady || access?.mode !== 'paired') return;
    const current = async () => (await remembered())?.id === access.id;
    let book, session;
    try {
      if (globalThis.navigator?.onLine === false) throw Error();
      const { drive } = await storage.session.get('drive');
      const cached = drive?.id === access.id && drive.until > Date.now();
      session = cached ? new DriveSession(drive.token) : await connect(true);
      if (!await current()) return;
      active = session;
      book = await unlock(access.mode, access.key);
      if (!await current()) return;
      await book.sync(session);
      if (!await current()) return;
      await cacheGrant(access.id, verifiedGrant(session));
      await alarms.clear(retry);
      await report('synced');
    } catch (error) {
      if (!await current()) return;
      // Silent authorization may fail when cookies expire. Never open a
      // consent dialog from a startup, alarm or context-menu event.
      const denied = session && /Drive access is unavailable|original Google account|different Google account/i.test(error.message);
      if (denied) await storage.session.remove('drive');
      const offline = globalThis.navigator?.onLine === false;
      await report(denied || (!session && !offline) ? 'reconnect' : 'waiting');
      if (allowRetry && !denied && (session || offline) && !await alarms.get(retry)) {
        const seconds = Number(error.message?.match(/Retry in (\d+) seconds/)?.[1]);
        const delayInMinutes = Math.max(Math.ceil((seconds || 0) / 60), 2);
        if (delayInMinutes < 30) await alarms.create(retry, { delayInMinutes });
      }
    } finally {
      session?.close();
      active = undefined;
      book?.close();
    }
  }
  // Fold simultaneous wakeups together. A save during an in-flight request
  // gets another pass with a newly opened journal and fresh revision.
  function sync(allowRetry = true) {
    if (scheduled) { again = true; return scheduled; }
    scheduled = (async () => {
      do { again = false; await exchange(allowRetry); } while (again);
    })().finally(() => { scheduled = undefined; });
    return scheduled;
  }
  async function start() {
    if (await schedule()) await sync();
  }
  async function menu(info, tab) {
    if (tab?.incognito || !menus.some(([id]) => id === info.menuItemId)) return;
    const input = clipInput(info, tab);
    const access = await remembered();
    if (!access) {
      // Deliver directly to an extension page. The URL holds only a short-
      // lived random handle. No selections or URLs enter browser storage.
      const id = crypto.randomUUID();
      clips.set(id, input);
      setTimeout(() => clips.delete(id), 25000);
      await api.tabs.create({ url: runtime.getURL('index.html') + '#clip-' + id });
      return;
    }
    const book = await unlock(access.mode, access.key);
    try {
      if ((await remembered())?.id !== access.id) throw Error();
      const result = await book.save(input);
      if (result.duplicate && (await remembered())?.id === access.id) {
        await storage.session.set({ repeatSave: access.id });
        if (!book.paired || !book.pending) {
          const { state } = await storage.session.get('state');
          if (state !== 'reconnect' && state !== 'waiting') await badge('✓');
          return;
        }
      } else if (!result.duplicate) await storage.session.remove('repeatSave');
    } finally { book.close(); }
    if ((await remembered())?.id !== access.id) return;
    if (driveReady && access.mode === 'paired') {
      await report('waiting');
      await sync();
    } else await report('local');
  }
  async function handle(message) {
    if (message.type === 'clip') {
      const input = clips.get(message.id);
      clips.delete(message.id);
      return input ?? null;
    }
    if (message.type === 'forget') {
      active?.close();
      again = false;
      await storage.session.remove(['drive', 'state', 'repeatSave']);
      await schedule();
      await badge('');
      return;
    }
    if (message.type === 'enabled') return start();
    if (message.type === 'save') return sync();
    if (message.type === 'verified' && await remembered()) return report('synced');
    if (message.type === 'seen') return badge('');
  }
  runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== runtime.id || sender.url?.split(/[?#]/)[0] !== runtime.getURL('index.html') || sender.tab?.incognito) return;
    handle(message).then(value => respond(value ?? true), () => respond(false));
    return true;
  });
  runtime.onInstalled.addListener(() => {
    // The callback API also works on Chromium versions before menu promises.
    globalThis.chrome.contextMenus.removeAll(() => {
      for (const [id, title] of menus) contextMenus.create({ id, title, contexts: [id],
        documentUrlPatterns: ['https://*/*', 'http://*/*'] });
    });
    void start();
  });
  runtime.onStartup.addListener(start);
  alarms?.onAlarm.addListener(alarm => {
    if (alarm.name === periodic || alarm.name === retry) void sync(alarm.name !== retry);
  });
  // One press saves the page, with the passage people selected on it.
  async function press(tab) {
    tab ??= (await api.tabs.query({ active: true, currentWindow: true }))[0];
    let selectionText = '';
    try {
      const [{ result }] = await api.scripting.executeScript({ target: { tabId: tab.id },
        func: () => (window.getSelection()?.toString() || '').trim().slice(0, 8192) });
      selectionText = result ?? '';
    } catch { /* Some pages cannot be read. Their address still can. */ }
    await menu({ menuItemId: selectionText ? 'selection' : 'page', pageUrl: tab.url, selectionText }, tab);
  }
  api.commands?.onCommand.addListener((command, tab) => {
    if (command === 'save-page') void press(tab).catch(() => report('clip-error'));
  });
  contextMenus.onClicked.addListener((info, tab) => {
    void menu(info, tab).catch(() => report('clip-error'));
  });
}
