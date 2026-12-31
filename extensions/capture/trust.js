import { configured } from './notebook';

// IndexedDB structured-clones a non-extractable CryptoKey, never a password.
// This grants the entire browser profile access until the user locks it.
export const api = globalThis.browser?.storage?.session ? globalThis.browser : globalThis.chrome;
export const available = !!(api?.runtime?.id && api.storage?.session && !api.extension?.inIncognitoContext);
export const changes = available ? new BroadcastChannel('mnemo-browser-v1') : null;

export const trust = value => access(store => value === undefined ? store.get(1) : value ? store.put(value, 1) : store.delete(1),
  value !== undefined);

// A notebook started without a passphrase has only this key. Create it once,
// even if two windows start together, and never replace it: losing it would
// lose the notes. It counts as an open notebook once `ready` is written.
export async function ownKey() {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const made = { mode: 'local', own: true, id: crypto.randomUUID(), key };
  await access(store => { store.get(2).onsuccess = ({ target }) => { if (!target.result) store.put(made, 2); }; }, true);
  return access(store => store.get(2));
}
export const ownReady = own => access(store => store.put({ ...own, ready: true }, 2), true);
export const dropOwn = () => access(store => store.delete(2), true);

/** What opens without asking: a remembered notebook, or one with no passphrase. */
export async function remembered() {
  const saved = await trust();
  if (saved) return saved;
  const own = await access(store => store.get(2));
  // Once a phone is paired, a right-click must not quietly pick the other notebook.
  return own?.ready && !await configured('paired') ? own : undefined;
}

function access(work, write = false) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('mnemo-browser-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('access');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('access', write ? 'readwrite' : 'readonly');
      const action = work(tx.objectStore('access'));
      tx.oncomplete = () => resolve(action?.result);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  });
}

// Session storage is in memory, restricted to extension contexts. It is
// cleared by browser restart. Never write Google credentials to local storage.
export async function cacheGrant(id, grant) {
  if (grant && (await trust())?.id === id) {
    await api.storage.session.set({ drive: { ...grant, id } });
  }
}
export const wake = type => api.runtime.sendMessage({ type }).catch(() => {});
