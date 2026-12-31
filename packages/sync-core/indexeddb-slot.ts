import { MAX_HISTORY_PACKETS } from './limits';
import type { StorageSlot, Stored } from './checkpoint';

type Head = Stored & { layout?: 'indexed' };
type Append = { start: number; bodies: Uint8Array[]; fresh?: boolean };
type Edit = { expected: number; next: Head; append?: Append };

export interface IndexedSlot extends StorageSlot {
  close(): void;
  snapshot(): Promise<{ head?: Head; bodies: Uint8Array[] }>;
  append(expected: number, next: Stored, append: Append): Promise<void>;
}

export async function indexedDBSlot(name: string): Promise<IndexedSlot> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('mnemo-sync-pilot', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('journals');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.onversionchange = () => db.close();

  function transaction(edit?: Edit, snapshot = false) {
    return new Promise<{ head?: Head; bodies: Uint8Array[] }>((resolve, reject) => {
      const tx = db.transaction('journals', edit ? 'readwrite' : 'readonly', { durability: 'strict' });
      const store = tx.objectStore('journals');
      const request = store.get(name);
      // Composite keys sort separately from the original profile and journal
      // string keys. Read the index and its immutable bodies in one snapshot.
      const rows = snapshot ? store.getAll(IDBKeyRange.bound([name, 0], [name, MAX_HISTORY_PACKETS]), MAX_HISTORY_PACKETS + 1) : undefined;
      let failure: unknown;
      request.onsuccess = () => {
        if (!edit) return;
        try {
          if ((request.result?.revision ?? 0) !== edit.expected) throw Error('Stale journal writer');
          if (edit.append) {
            const { start, bodies, fresh } = edit.append;
            // A rewrite drops the old bodies in the transaction that adds the new ones.
            if (fresh) store.delete(IDBKeyRange.bound([name, 0], [name, MAX_HISTORY_PACKETS]));
            for (let i = 0; i < bodies.length; i++) store.add(bodies[i], [name, start + i]);
          }
          store.put(edit.next, name);
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
      tx.onabort = () => reject(failure ?? tx.error ?? Error('Journal transaction aborted'));
      tx.oncomplete = () => resolve({ head: request.result, bodies: rows?.result ?? [] });
    });
  }

  return {
    async load() { return (await transaction()).head; },
    async swap(expected, next) { await transaction({ expected, next }); },
    snapshot: () => transaction(undefined, true),
    async append(expected, next, append) {
      await transaction({ expected, next: { ...next, layout: 'indexed' }, append });
    },
    close: () => db.close(),
  };
}
