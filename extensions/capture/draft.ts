import { randomBytes } from '@noble/ciphers/utils.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

export type Draft = { parent: string; category: string; title: string; note: string; url: string };
type Row = { wrapped: { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }; nonce: Uint8Array; data: Uint8Array };

// A closed popup must not lose a note, and a locked notebook must not reveal
// one. Drafts live beside the notebook, sealed under its non-extractable key.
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
  const aad = context(name);
  let ready: { db: IDBDatabase; secret: Uint8Array; wrapped: Row['wrapped'] } | undefined;
  let last: Promise<void> = Promise.resolve();

  // WebCrypto is asynchronous, and a popup can close before it answers. Wrap
  // a fresh key once while opening. Each change is then sealed, written and
  // committed within its own input event.
  async function prepare() {
    const db = await open();
    const secret = randomBytes(32);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, new Uint8Array(secret));
    ready = { db, secret, wrapped: { iv, data } };
    return db;
  }
  return {
    keep(draft?: Draft) {
      if (!ready) return;
      const { db, secret, wrapped } = ready;
      try {
        const tx = db.transaction('drafts', 'readwrite');
        last = new Promise(resolve => { tx.oncomplete = tx.onabort = () => resolve(); });
        const store = tx.objectStore('drafts');
        if (draft) {
          const nonce = randomBytes(24);
          const data = xchacha20poly1305(secret, nonce, aad).encrypt(new TextEncoder().encode(JSON.stringify(draft)));
          store.put({ wrapped, nonce, data } satisfies Row, name);
        } else store.delete(name);
        // Without this, a closing page can abort the write it just queued.
        tx.commit();
      } catch { /* The text stays on screen. */ }
    },
    settled: () => last,
    async load(): Promise<Draft | undefined> {
      try {
        const store = (await prepare()).transaction('drafts').objectStore('drafts');
        const row = await new Promise<Row | undefined>((resolve, reject) => {
          const request = store.get(name);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        if (!row) return;
        const secret = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.wrapped.iv, additionalData: aad },
          key, row.wrapped.data));
        try { return JSON.parse(new TextDecoder().decode(xchacha20poly1305(secret, row.nonce, aad).decrypt(row.data))); }
        finally { secret.fill(0); }
      } catch { /* A draft from a replaced notebook cannot be opened. */ }
    },
    close() {
      ready?.secret.fill(0);
      ready?.db.close();
      ready = undefined;
    },
  };
}
