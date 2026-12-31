import { bytesToHex, hexToBytes, randomBytes } from '@noble/ciphers/utils.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

export type Draft = { parent: string; category: string; title: string; note: string; url: string;
  edit?: { thread: string; entry: string; texts: Record<string, { from: string; to: string }> } };

// A closed popup must not lose a note, and a locked notebook must not reveal
// one. Drafts live beside the notebook, sealed under its non-extractable key.
export function draftStore(key: CryptoKey, name: string) {
  const slot = 'mnemo-draft-v1/' + name;
  const aad = new TextEncoder().encode('mnemo/capture/draft/v1/' + name);
  let ready: { secret: Uint8Array; wrapped: string[] } | undefined;

  return {
    // A popup can close before any asynchronous work finishes, including
    // queued IndexedDB transactions. Seal and hand over each change within
    // its own input event instead.
    keep(draft?: Draft) {
      if (!ready) return;
      try {
        if (!draft) return localStorage.removeItem(slot);
        const nonce = randomBytes(24);
        const data = xchacha20poly1305(ready.secret, nonce, aad).encrypt(new TextEncoder().encode(JSON.stringify(draft)));
        localStorage.setItem(slot, [...ready.wrapped, bytesToHex(nonce), bytesToHex(data)].join('.'));
      } catch { /* The text stays on screen. */ }
    },
    async load(): Promise<Draft | undefined> {
      const secret = randomBytes(32);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const wrapped = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, new Uint8Array(secret));
      ready = { secret, wrapped: [bytesToHex(iv), bytesToHex(new Uint8Array(wrapped))] };
      try {
        const stored = localStorage.getItem(slot);
        if (!stored) return;
        const [iv, wrapped, nonce, data] = stored.split('.').map(part => new Uint8Array(hexToBytes(part)));
        const old = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, wrapped));
        try { return JSON.parse(new TextDecoder().decode(xchacha20poly1305(old, nonce, aad).decrypt(data))); }
        finally { old.fill(0); }
      } catch { /* A draft from a replaced notebook cannot be opened. */ }
    },
    close() {
      ready?.secret.fill(0);
      ready = undefined;
    },
  };
}
