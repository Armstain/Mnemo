export type Draft = { parent: string; category: string; title: string; note: string; url: string };

// A closed popup must not lose a note, and a locked notebook must not reveal
// one. Drafts live beside the notebook, sealed with its non-extractable key.
const context = (name: string) => new TextEncoder().encode('mnemo/capture/draft/v1/' + name);

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('mnemo-drafts-v1', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('drafts');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function draftStore(key: CryptoKey, name: string) {
  let db: Promise<IDBDatabase> | undefined;
  let next: { draft?: Draft } | undefined;
  let writing: Promise<void> | undefined;

  async function request(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest) {
    db ??= open();
    const tx = (await db).transaction('drafts', mode);
    const result = action(tx.objectStore('drafts'));
    return new Promise<any>((resolve, reject) => {
      tx.oncomplete = () => resolve(result.result);
      tx.onabort = () => reject(tx.error);
    });
  }
  async function write(draft?: Draft) {
    if (!draft) return void await request('readwrite', store => store.delete(name));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context(name) }, key,
      new TextEncoder().encode(JSON.stringify(draft)));
    await request('readwrite', store => store.put({ iv, data }, name));
  }
  // Start on every change instead of after a pause: a popup gets no chance to
  // finish later. Changes made during a write collapse into the newest one.
  async function drain() {
    while (next) {
      const { draft } = next;
      next = undefined;
      try { await write(draft); } catch { /* The text stays on screen. */ }
    }
  }
  return {
    keep(draft?: Draft) {
      next = { draft };
      writing ??= drain().finally(() => { writing = undefined; });
    },
    settled: () => writing ?? Promise.resolve(),
    async load(): Promise<Draft | undefined> {
      try {
        const stored = await request('readonly', store => store.get(name));
        if (!stored) return;
        const raw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: stored.iv, additionalData: context(name) }, key, stored.data);
        return JSON.parse(new TextDecoder().decode(raw));
      } catch { /* A draft from a replaced notebook cannot be opened. */ }
    },
  };
}
