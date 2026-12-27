import type { StorageSlot, Stored } from './checkpoint';

export async function indexedDBSlot(name: string): Promise<StorageSlot & { close(): void }> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('mnemo-sync-pilot', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('journals');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.onversionchange = () => db.close();

  function transaction(edit?: { expected: number; next: Stored }): Promise<Stored | undefined> {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('journals', edit ? 'readwrite' : 'readonly', { durability: 'strict' });
      const store = tx.objectStore('journals');
      const request = store.get(name);
      let stale = false;
      request.onsuccess = () => {
        if (!edit) return;
        if ((request.result?.revision ?? 0) !== edit.expected) {
          stale = true;
          tx.abort();
        } else store.put(edit.next, name);
      };
      tx.onabort = () => reject(stale ? Error('Stale journal writer') : tx.error);
      tx.oncomplete = () => resolve(request.result);
    });
  }

  return {
    load: () => transaction(),
    async swap(expected, next) { await transaction({ expected, next }); },
    close: () => db.close(),
  };
}
