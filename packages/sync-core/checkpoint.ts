import { MAX_HISTORY_PACKETS } from './limits';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import * as z from 'zod/mini';
import type { Vault, Random } from './batch';
import type { Checkpoint, Journal } from './replica';

// Small test vaults only. The complete encrypted checkpoint makes cursor,
// pending and held packet updates one conditional write on either platform.
const limit = 16 * 1024 * 1024;
const id = z.string().check(z.regex(/^[a-f0-9]{32}$/));
const schema = z.strictObject({
  version: z.literal(1),
  scope: z.strictObject({ id: z.string().check(z.minLength(1)).check(z.maxLength(256)), epoch: z.int().check(z.positive()) }),
  device: z.string().check(z.minLength(1)).check(z.maxLength(96)), cursor: z.nullable(z.string().check(z.maxLength(4096))),
  revision: z.int().check(z.positive()),
  pending: z.array(id).check(z.maxLength(4096)), relay: z.optional(z.array(id).check(z.maxLength(MAX_HISTORY_PACKETS))),
  base: z.optional(id), unshared: z.optional(z.literal(true)),
  packets: z.array(z.strictObject({ id, bytes: z.string().check(z.regex(/^[a-f0-9]+$/)) })).check(z.maxLength(4096)),
});

export interface Stored {
  revision: number;
  bytes: Uint8Array;
}
export interface StorageSlot {
  load(): Promise<Stored | undefined>;
  swap(expected: number, value: Stored): Promise<void>;
}

export function encryptedJournal(slot: StorageSlot, vault: Vault, device: string, random: Random = randomBytes): Journal {
  if (vault.key.length !== 32) throw Error('Invalid vault key');
  const scope = utf8ToBytes(JSON.stringify(['mnemo/sync/checkpoint', 1, vault.id, vault.epoch, device]));
  const key = hkdf(sha256, vault.key, undefined, scope, 32);
  const cipher = (revision: number, nonce: Uint8Array) =>
    xchacha20poly1305(key, nonce, utf8ToBytes(String(revision)));

  return {
    async read() {
      const stored = await slot.load();
      if (!stored) return;
      try {
        const { bytes, revision } = stored;
        if (bytes.length < 40 || bytes.length > limit) throw Error();
        const data = cipher(revision, bytes.subarray(0,24)).decrypt(bytes.subarray(24));
        const decoded = schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)));
        if (decoded.revision !== revision) throw Error();
        return { ...decoded, packets: decoded.packets.map(p => ({ id: p.id, bytes: hexToBytes(p.bytes) })) };
      } catch {
        throw Error('Unable to unlock sync journal');
      }
    },
    async replace(expected: number, next: Checkpoint) {
      if (next.revision !== expected + 1 || next.device !== device || next.scope.id !== vault.id ||
          next.scope.epoch !== vault.epoch) throw Error('Invalid sync checkpoint');
      if (next.packets.reduce((n, packet) => n + packet.bytes.length * 2, 0) > limit) throw Error('Test journal full');
      const encoded = schema.safeParse({ ...next, packets: next.packets.map(p => ({ id: p.id, bytes: bytesToHex(p.bytes) })) });
      if (!encoded.success) throw Error('Invalid or oversized sync checkpoint');
      const body = utf8ToBytes(JSON.stringify(encoded.data));
      if (body.length + 40 > limit) throw Error('Test journal full');
      const nonce = random(24);
      await slot.swap(expected, { revision: next.revision, bytes: concatBytes(nonce, cipher(next.revision, nonce).encrypt(body)) });
    },
  };
}
