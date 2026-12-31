import { MAX_RECORDS } from './limits';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, concatBytes, randomBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { z } from 'zod';
import { encodeRecord, notebookSchema } from './notebook';

// A batch is one atomic user action on one replica. Only its random ID and
// opaque bytes go to storage. Neither the provider nor clocks order edits.
const opaque = z.string().regex(/^[0-9a-f]{32}$/);
const counter = z.number().int().safe().nonnegative();
const device = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const field = z.string().min(1).max(4096);
const put = z.object({
  kind: z.literal('put'), op: opaque, record: notebookSchema,
  fields: z.array(field).min(1).max(32768),
  resolves: z.array(z.object({ field, versions: z.array(opaque).min(2).max(64) }).strict()).max(4096),
}).strict();
const remove = z.object({
  kind: z.literal('delete'), op: opaque, entity: z.enum(['thread', 'entry']),
  id: z.string().min(1).max(256),
}).strict();
const schema = z.object({
  version: z.literal(1), id: opaque, author: device, first: counter.positive(), time: counter,
  seen: z.array(z.tuple([device, counter.positive()])).max(64),
  changes: z.array(z.discriminatedUnion('kind', [put, remove])).min(1).max(MAX_RECORDS),
}).strict();
export type Batch = z.infer<typeof schema>;
export type Operation = Batch['changes'][number];
export type Vault = { id: string; epoch: number; key: Uint8Array };
export type Packet = { id: string; bytes: Uint8Array };
export type Random = (size: number) => Uint8Array;
export const MAX_PACKET = 2 * 1024 * 1024;

export const randomId = (random: Random = randomBytes) => bytesToHex(random(16));
export const last = (batch: Batch) => batch.first + batch.changes.length - 1;
export const sees = (batch: Batch, other: Batch) =>
  batch.seen.some(([author, seq]) => author === other.author && seq >= last(other));

function validate(value: unknown) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw Error('Unsupported or malformed sync transaction');
  const batch = parsed.data;
  const vector = new Map(batch.seen);
  if (vector.size !== batch.seen.length || (vector.get(batch.author) ?? 0) !== batch.first - 1 ||
      !Number.isSafeInteger(last(batch))) throw Error('Invalid sync sequence');
  const entities = new Set<string>();
  for (const change of batch.changes) {
    if (change.kind === 'put') {
      encodeRecord(change.record);
      if (new Set(change.fields).size !== change.fields.length) throw Error('Repeated field');
    }
    const key = change.kind === 'put' ? change.record.entity + '/' + change.record.data.id : change.entity + '/' + change.id;
    if (entities.has(key)) throw Error('Repeated record in transaction');
    entities.add(key);
  }
  return batch;
}

function cipher(vault: Vault, id: string, nonce: Uint8Array) {
  if (!vault.id || vault.id.length > 256 || vault.key.length !== 32 ||
      !Number.isSafeInteger(vault.epoch) || vault.epoch < 1 || !opaque.safeParse(id).success) {
    throw Error('Invalid sync vault or packet ID');
  }
  const context = utf8ToBytes(JSON.stringify(['mnemo/sync/batch', 1, vault.id, vault.epoch, id]));
  const key = hkdf(sha256, vault.key, undefined, context, 32);
  return xchacha20poly1305(key, nonce, context);
}

export function sealBatch(vault: Vault, input: Batch, random: Random = randomBytes): Packet {
  const batch = validate(input);
  const data = utf8ToBytes(JSON.stringify(batch));
  if (data.length + 40 > MAX_PACKET) throw Error('Sync transaction too large');
  const nonce = random(24);
  const bytes = concatBytes(nonce, cipher(vault, batch.id, nonce).encrypt(data));
  return { id: batch.id, bytes };
}

export function openBatch(vault: Vault, packet: Packet): Batch {
  const { bytes, id } = packet;
  if (bytes.length < 40 || bytes.length > MAX_PACKET) throw Error('Invalid sync packet size');
  let data: Uint8Array;
  try {
    data = cipher(vault, id, bytes.subarray(0, 24)).decrypt(bytes.subarray(24));
  } catch {
    throw Error('Sync packet did not authenticate');
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    throw Error('Invalid sync content');
  }
  const batch = validate(value);
  if (batch.id !== id) throw Error('Mismatched transaction ID');
  return batch;
}
