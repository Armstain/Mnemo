import { bytesToHex, utf8ToBytes } from '@noble/ciphers/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { PilotError } from './drive-provider';
import type { Envelope } from './vault';

export const linkLifetime = 120000;
function digest(...fields: unknown[]) {
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(fields))));
}

export function accountTag(account: string, nonce: string) {
  return digest('mnemo/browser/account/v1', account, nonce).slice(0, 32);
}

// The QR contains a fresh public modulus (RSA-2048, e=65537) and a random
// challenge. Drive sees neither. Only its opaque lookup ID goes in the name.
export function readLink(raw: string, account: string) {
  const invalid = new PilotError('Scan the QR shown in the Mnemo pairing tab.');
  if (typeof raw !== 'string' || raw.length > 500) throw invalid;
  const parts = /^Mnemo1\.(\d{13})\.([a-f0-9]{32})\.([a-f0-9]{32})\.([\w-]{342})$/.exec(raw);
  if (!parts || parts[0] !== raw) throw invalid;
  const [, time, nonce, tag, modulus] = parts;
  if (accountTag(account, nonce) !== tag) throw new PilotError('Choose the same Google account in the browser as on this phone.');
  const expires = Number(time);
  function check() {
    const remaining = expires - Date.now();
    if (remaining <= 0 || remaining > linkLifetime + 15000) throw new PilotError('QR expired. Check both clocks and show a new QR in Mnemo.');
  }
  check();
  return {
    expires, modulus, check,
    id: digest('mnemo/browser/mailbox/v1', raw).slice(0, 32),
    number: (parseInt(digest('mnemo/browser/display/v1', raw).slice(0, 10), 16) % 1000000).toString().padStart(6, '0'),
    proof: (header: Envelope) => digest('mnemo/browser/approval/v1', raw, account, header.id, header.wrapped),
  };
}
