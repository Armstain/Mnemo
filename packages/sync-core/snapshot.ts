// A snapshot is a baseline for a NEW vault, never a substitute for a v1
// operation log. Old clients can still write to the source, so keep the log.
import { MAX_HISTORY_BYTES as limit, MAX_RECORDS } from './limits';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { bytesToHex, concatBytes, equalBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import * as z from 'zod/mini';
import { randomId, type Random, type Vault } from './batch';
import { compare, recordKey, same } from './fields';
import { notebookSchema } from './notebook';
import { Replica, type Checkpoint } from './replica';
import { reviews } from './review';

const snapshot = z.strictObject({
  version: z.literal(1),
  source: z.string().check(z.minLength(1)).check(z.maxLength(256)),
  epoch: z.int().check(z.positive()),
  history: z.string().check(z.regex(/^[a-f0-9]{64}$/)),
  vector: z.array(z.tuple([z.string().check(z.minLength(1)).check(z.maxLength(96)), z.int().check(z.positive())])).check(z.maxLength(64)),
  deleted: z.array(z.string().check(z.maxLength(264))).check(z.maxLength(128 * 128)),
  records: z.array(notebookSchema).check(z.maxLength(MAX_RECORDS)),
});

function fingerprint(checkpoint: Checkpoint) {
  if (checkpoint.pending.length || checkpoint.relay?.length) throw Error('Unconfirmed history');
  const ids = checkpoint.packets.map(p => [p.id, bytesToHex(sha256(p.bytes))]);
  ids.sort(([a], [b]) => compare(a, b));
  return bytesToHex(sha256(utf8ToBytes(JSON.stringify(ids))));
}

function cipher(next: Vault, nonce: Uint8Array) {
  const scope = utf8ToBytes(JSON.stringify(['mnemo/sync/snapshot', 1, next.id, next.epoch]));
  return xchacha20poly1305(hkdf(sha256, next.key, undefined, scope, 32), nonce, scope);
}

export async function makeSnapshot(source: Vault, next: Vault, checkpoint: Checkpoint, random: Random) {
  if (source.id === next.id || equalBytes(source.key, next.key)) throw Error('Independent vault required');
  const history = fingerprint(checkpoint);
  const reader = await Replica.open(source, checkpoint.device, {
    async read() { return checkpoint; }, async replace() { throw Error('Read only'); },
  }, random);
  const view = reader.view();
  if (view.waiting.length || reviews(view).length) throw Error('Unresolved sync history');
  // Tombstones stay in this authenticated baseline. Never apply pre-rotation
  // operations to the successor or treat an absent ID as a new remote edit.
  const parsed = snapshot.safeParse({ version: 1, source: source.id, epoch: source.epoch, history,
    records: view.records, vector: view.vector, deleted: view.deleted });
  if (!parsed.success) throw Error('Unsupported snapshot');
  const data = utf8ToBytes(JSON.stringify(parsed.data));
  if (data.length + 40 > limit) throw Error('Snapshot exceeds the lab limit');
  const nonce = random(24);
  return concatBytes(nonce, cipher(next, nonce).encrypt(data));
}

export function readSnapshot(next: Vault, bytes: Uint8Array, source: Checkpoint) {
  if (bytes.length < 40 || bytes.length > limit) throw Error('Invalid snapshot size');
  const plain = cipher(next, bytes.subarray(0, 24)).decrypt(bytes.subarray(24));
  const result = snapshot.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain)));
  if (!result.success) throw Error('Snapshot unreadable');
  const data = result.data;
  if (data.source !== source.scope.id || data.epoch !== source.scope.epoch ||
      data.history !== fingerprint(source)) throw Error('Source changed. Rebuild the snapshot.');
  return data;
}

// Exercise an unrelated writer, normal encrypted v1 packets, and a fresh
// reader. No credentials or journal pointers are published by this rehearsal.
export async function rehearseSnapshot(next: Vault, bytes: Uint8Array, source: Checkpoint, random: Random,
  verifyProjection?: (records: z.infer<typeof snapshot>['records']) => void) {
  const data = readSnapshot(next, bytes, source);
  let state: Checkpoint | undefined;
  const writer = await Replica.open(next, randomId(random), {
    async read() { return state; }, async replace(_, value) { state = value; },
  }, random);
  if (data.records.length) await writer.save(data.records.map(record => ({ kind: 'put', record })));
  const packets = state?.packets ?? [];
  const size = packets.reduce((n, p) => n + p.bytes.length, 0);
  if (size > limit) throw Error('New journal exceeds the lab limit');
  const reader = await Replica.open(next, randomId(random), {
    async read() { return undefined; }, async replace() { /* disposable reader */ },
  }, random);
  await reader.importTransfer(packets, 'phone');
  const view = reader.view();
  const deleted = new Set(data.deleted);
  if (!same(data.records, view.records) || view.waiting.length || reviews(view).length ||
      view.records.some(r => deleted.has(recordKey(r)))) throw Error('Snapshot verification failed');
  verifyProjection?.(view.records);
  return { records: data.records.length, writers: data.vector.length, deleted: deleted.size,
    batches: source.packets.length, bytes: source.packets.reduce((n,p) => n + p.bytes.length, 0),
    nextBatches: packets.length, nextBytes: size };
}
