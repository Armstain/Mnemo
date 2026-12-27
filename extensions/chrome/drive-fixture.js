/* global chrome */
// Loaded only by smoke.py into a temporary copy of the extension. Session
// storage stands in for the remote server and survives a worker restart.
Object.defineProperty(chrome.identity, 'launchWebAuthFlow', {
  value: async ({ url }) => {
    const params = new URL(url).searchParams;
    if (params.get('redirect_uri') !== chrome.identity.getRedirectURL()) throw Error('Wrong callback');
    const result = new URLSearchParams({
      state: params.get('state'), scope: params.get('scope'), token_type: 'Bearer', access_token: 'fixture-only',
    });
    return chrome.identity.getRedirectURL() + '#' + result;
  },
});
Object.defineProperty(chrome.identity, 'getAuthToken', {
  value: async () => ({ token: 'fixture-only', grantedScopes: chrome.runtime.getManifest().oauth2.scopes }),
});
const nativeFetch = globalThis.fetch;
globalThis.fetch = async function (input, options) {
  const url = new URL(input);
  const { packet, saved } = await chrome.storage.session.get(['packet', 'saved']);
  if (options.headers.Authorization !== 'Bearer fixture-only' || !packet) throw Error('Missing fixture');
  // Exercise the browser's receiver check without sending any network traffic.
  // An arrow-function mock would hide an unbound WorkerGlobalScope.fetch.
  const read = text => nativeFetch.call(this, 'data:text/plain,' + encodeURIComponent(text));
  const json = value => read(JSON.stringify(value));
  if (url.pathname === '/upload/drive/v3/files') {
    if (saved) throw Error('Duplicate upload');
    const lines = options.body.split('\r\n');
    const { name } = JSON.parse(lines[3]);
    await chrome.storage.session.set({ saved: { name, packet: lines[7] } });
    // Hold the request until the test stops this worker.
    return new Promise(() => {});
  }
  if (url.pathname === '/drive/v3/files') {
    const name = url.searchParams.get('q').split("'")[1];
    const { first } = await chrome.storage.session.get('first');
    if (!first) await chrome.storage.session.set({ first: name });
    if (!first || first === name) return json({ files: [{ id: 'phone', size: String(packet.length) }] });
    return json({ files: saved?.name === name ? [{ id: 'reply', size: String(saved.packet.length) }] : [] });
  }
  if (url.pathname.endsWith('/phone')) return read(packet);
  if (url.pathname.endsWith('/reply')) return read(saved.packet);
  throw Error('Unknown fixture request');
};
