// IndexedDB structured-clones a non-extractable CryptoKey, never a password.
// This grants the entire browser profile access until the user locks it.
export const api = globalThis.browser?.storage?.session ? globalThis.browser : globalThis.chrome;
export const available = !!(api?.runtime?.id && api.storage?.session && !api.extension?.inIncognitoContext);
export const changes = available ? new BroadcastChannel('mnemo-browser-v1') : null;

export function trust(value) {
  const write = value !== undefined;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('mnemo-browser-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('access');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('access', write ? 'readwrite' : 'readonly');
      const store = tx.objectStore('access');
      const action = !write ? store.get(1) : value ? store.put(value, 1) : store.delete(1);
      tx.oncomplete = () => resolve(action.result);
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
