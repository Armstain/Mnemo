// Offline fallback for browsers without a registered identity callback.
// Only opaque routing metadata and authenticated, already-sealed packets
// cross the file picker. No recovery code, bearer token or raw key.
import { MAX_HISTORY_PACKETS } from './limits';
import { hmac } from '@noble/hashes/hmac.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, equalBytes, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { z } from 'zod';
import type { Packet, Vault } from './batch';
import { parseEnvelope, recoverVault, type Envelope } from './vault';
import { PilotError } from './drive-provider';

export type Connection = { account: string; header: Envelope };
export const transferLimit = 1600000;
const payload = z.object({
  version: z.literal(1), from: z.enum(['phone', 'browser']),
  account: z.string().regex(/^[a-zA-Z0-9_-]{1,256}$/),
  header: z.string().max(1024),
  packets: z.array(z.object({
    id: z.string().regex(/^[a-f0-9]{32}$/), data: z.string().min(80).regex(/^[a-f0-9]+$/),
  }).strict()).max(MAX_HISTORY_PACKETS),
}).strict();
type Payload = z.infer<typeof payload>;
const error = () => new PilotError('Check the exchange file, its direction and the original recovery code.');
function sign(vault: Vault, body: Payload) {
  const key = hkdf(sha256, vault.key, undefined, utf8ToBytes('mnemo/exchange/v1'), 32);
  return hmac(sha256, key, utf8ToBytes(JSON.stringify(body)));
}
export function exportTransfer(from: Payload['from'], connection: Connection, vault: Vault, packets: Packet[]) {
  const body = payload.parse({ version: 1, from, account: connection.account, header: JSON.stringify(connection.header),
    packets: packets.map(p => ({ id: p.id, data: bytesToHex(p.bytes) })) });
  const result = JSON.stringify({ body, mac: bytesToHex(sign(vault, body)) });
  if (result.length > transferLimit) throw new PilotError('Exchange file exceeds the lab limit.');
  return result;
}

export function readTransfer(raw: string, from: Payload['from'], access: string | { connection: Connection; vault: Vault }) {
  try {
    if (raw.length > transferLimit) throw error();
    const { body, mac } = z.object({ body: payload, mac: z.string().length(64) }).strict().parse(JSON.parse(raw));
    const header = parseEnvelope(body.header);
    const connection = { header, account: body.account };
    if (body.from !== from || new Set(body.packets.map(p => p.id)).size !== body.packets.length) throw error();
    const vault = typeof access === 'string' ? recoverVault(header, body.account, access) : access.vault;
    if (typeof access !== 'string' && (access.connection.account !== body.account ||
        access.connection.header.wrapped !== header.wrapped)) throw error();
    if (vault.id !== header.id || vault.epoch !== header.epoch || !equalBytes(sign(vault, body), hexToBytes(mac))) throw error();
    return { vault, connection, packets: body.packets.map(p => ({ id: p.id, bytes: hexToBytes(p.data) })) };
  } catch { throw error(); }
}
