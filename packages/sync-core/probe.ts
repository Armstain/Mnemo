import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, equalBytes, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';

// Disposable fixtures only. There is deliberately no input for a user note.
export const samples = { phone: 'Study · বই পড়ি', chrome: 'Received · পেয়েছি' } as const;
type Side = keyof typeof samples;
export type Random = (length: number) => Uint8Array;
const prefix = 'mnemo-probe-v1';
const aad = utf8ToBytes(prefix);

export function pairingCode(random: Random) {
  return bytesToHex(random(16));
}

function material(code: string, purpose: string) {
  const clean = code.replace(/[ -]/g, '').toLowerCase();
  if (!/^[a-f0-9]{32}$/.test(clean)) throw new Error('Enter the 32-character test code shown on the phone.');
  return hkdf(sha256, hexToBytes(clean), aad, utf8ToBytes(purpose), 32);
}

export function fileName(code: string, side: Side) {
  return prefix + '-' + bytesToHex(material(code, 'lookup/' + side).slice(0, 16));
}

// Bind the reply to the exact challenge, including its nonce. A previously
// recorded reply cannot confirm a different exchange, even with the same code.
function cipher(code: string, nonce: Uint8Array, challenge?: string) {
  const purpose = challenge === undefined ? 'phone' : 'chrome/' + bytesToHex(sha256(utf8ToBytes(challenge)));
  return xchacha20poly1305(material(code, purpose), nonce, aad);
}

export function seal(code: string, random: Random, challenge?: string) {
  if (challenge !== undefined) verify(code, challenge);
  const nonce = random(24);
  const body = utf8ToBytes(challenge === undefined ? samples.phone : samples.chrome);
  return bytesToHex(nonce) + bytesToHex(cipher(code, nonce, challenge).encrypt(body));
}

export function verify(code: string, packet: string, challenge?: string) {
  const expected = utf8ToBytes(challenge === undefined ? samples.phone : samples.chrome);
  try {
    if (packet.length !== (24 + expected.length + 16) * 2 || !/^[a-f0-9]+$/.test(packet)) throw Error();
    const bytes = hexToBytes(packet);
    const decoded = cipher(code, bytes.slice(0, 24), challenge).decrypt(bytes.slice(24));
    if (!equalBytes(decoded, expected)) throw Error();
  } catch {
    throw new Error('Test message did not authenticate. Check the code and test run.');
  }
}
