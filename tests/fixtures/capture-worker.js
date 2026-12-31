// Loaded only in a disposable copy of the installed extension. No actual
// Google sessions or network requests are used by this worker.
(() => {
  const { identity, contextMenus, alarms, storage } = globalThis.chrome;
  const menuListener = contextMenus.onClicked.addListener.bind(contextMenus.onClicked);
  contextMenus.onClicked.addListener = fn => { self.pressMenu = fn; menuListener(fn); };
  const alarmListener = alarms.onAlarm.addListener.bind(alarms.onAlarm);
  alarms.onAlarm.addListener = fn => { self.wakeAlarm = fn; alarmListener(fn); };
  self.pickers = 0;
  self.silent = 0;
  identity.launchWebAuthFlow = async ({ url, interactive }) => {
    const p = new URL(url).searchParams;
    if (interactive || p.get('prompt') !== 'none') { self.pickers++; throw Error(); }
    self.silent++;
    if (self.deny) throw Error();
    return identity.getRedirectURL() + '#' + new URLSearchParams({
      state: p.get('state'), token_type: 'Bearer', scope: p.get('scope'), access_token: 'synthetic-worker',
    });
  };
  self.fetch = async (url, options) => {
    if (self.drop > 0) { self.drop--; throw new TypeError('Connection lost'); }
    const { files, account } = await storage.local.get(['files', 'account']);
    const { pathname: path, searchParams: params } = new URL(url);
    const token = new Headers(options.headers).get('Authorization');
    if (!files || !['Bearer synthetic-worker', 'Bearer synthetic-grant'].includes(token)) throw Error();
    const metadata = f => ({ id: f.id, name: f.name, size: String(f.body.length) });
    const json = data => new Response(JSON.stringify(data));
    if (path === '/drive/v3/about') return json({ user: { permissionId: self.wrong ? 'wrong' : account } });
    if (path === '/drive/v3/changes/startPageToken') return json({ startPageToken: String(files.length) });
    if (path === '/drive/v3/changes') return json({
      changes: files.slice(Number(params.get('pageToken'))).map(f => ({ fileId: f.id, file: metadata(f) })),
      newStartPageToken: String(files.length),
    });
    if (path === '/drive/v3/files') {
      const q = params.get('q');
      const name = q.split("'")[1];
      return json({ files: files.filter(f => q.includes('contains') ? f.name.startsWith(name) : f.name === name).map(metadata) });
    }
    if (path === '/upload/drive/v3/files') {
      const parts = options.body.split('--mnemo_pilot_boundary');
      const meta = JSON.parse(parts[1].split('\r\n\r\n')[1]);
      const id = 'background' + files.length;
      files.push({ name: meta.name, id, body: parts[2].split('\r\n\r\n')[1].trim() });
      await storage.local.set({ files });
      return json({ id });
    }
    const file = files.find(f => path === '/drive/v3/files/' + f.id);
    if (!file) throw Error();
    return new Response(file.body);
  };
})();
