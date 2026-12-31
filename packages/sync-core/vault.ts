import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import * as z from 'zod/mini';
import { randomId, type Random, type Vault } from './batch';

const envelope = z.strictObject({
  version: z.literal(1), id: z.string().check(z.regex(/^[a-f0-9]{32}$/)), epoch: z.literal(1),
  wrapped: z.string().check(z.regex(/^[a-f0-9]{144}$/)),
});
export type Envelope = z.infer<typeof envelope>;
export function parseEnvelope(raw: string) {
  try { return envelope.parse(JSON.parse(raw)); }
  catch { throw Error('Invalid vault header'); }
}

export function normalizeCode(value: string) {
  return value.toLowerCase().replace(/[\s-]/g, '');
}

// The recovery secret has 128 random bits. This is not a password KDF.
function wrapper(code: string, account: string, id: string, nonce: Uint8Array) {
  const clean = normalizeCode(code);
  if (!/^[a-f0-9]{32}$/.test(clean) || !account) throw Error('Invalid recovery code');
  const context = utf8ToBytes(JSON.stringify(['mnemo/drive/recovery', 1, account, id, 1]));
  const key = hkdf(sha256, hexToBytes(clean), undefined, context, 32);
  return xchacha20poly1305(key, nonce, context);
}

export function createVault(account: string, random: Random) {
  const id = randomId(random);
  const code = randomId(random);
  const key = random(32);
  const nonce = random(24);
  const wrapped = bytesToHex(nonce) + bytesToHex(wrapper(code, account, id, nonce).encrypt(key));
  const header: Envelope = { version: 1, epoch: 1, id, wrapped };
  return { code, header, vault: { id, epoch: 1, key } };
}

export function recoverVault(header: Envelope, account: string, code: string): Vault {
  try {
    const { id, epoch, wrapped } = envelope.parse(header);
    const bytes = hexToBytes(wrapped);
    const key = wrapper(code, account, id, bytes.slice(0,24)).decrypt(bytes.slice(24));
    return { id, epoch, key };
  } catch {
    throw Error('Recovery failed');
  }
}
