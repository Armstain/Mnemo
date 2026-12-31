// A baseline is the sealed sum of older changes, so that a device can stop
// carrying each of them. It holds the current notes, who last wrote each field,
// what was deleted, and which changes it stands for. Devices make their own and
// may load each other's. It never replaces the originals on Drive: a device with
// a different baseline, or none, still merges from those to the same notebook.
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import * as z from 'zod/mini';
import { MAX_PACKET, cipher, last, randomId, type Batch, type Packet, type Random, type Vault } from './batch';
import { fields, recordKey, same } from './fields';
import { FOLD_PACKETS, MAX_DRIVE_FILES, MAX_HISTORY_BYTES, MAX_RECORDS, fitsHistory } from './limits';
import { notebookSchema, type NotebookRecord } from './notebook';
import { apart, materialize, project, replay, schedule, tips, trace, type View } from './replay';
import { reviews } from './review';

const id = z.string().check(z.regex(/^[0-9a-f]{32}$/));
const index = z.int().check(z.nonnegative());
const schema = z.strictObject({
  version: z.literal(1), id,
  // Device, its last change in here, and when that was.
  writers: z.array(z.tuple([z.string().check(z.regex(/^[a-zA-Z0-9_-]{1,96}$/)), z.int().check(z.positive()), index])).check(z.maxLength(64)),
  ops: z.array(z.tuple([id, index, z.int().check(z.positive())])),
  // A note, the change that wrote it, and the fields where that is not the
  // whole story: written later, removed, or still open to a choice. A version
  // without a value is the one shown in the note, so text is kept once. A hidden
  // one was left in a deleted thread. Moving it out elsewhere brings it back.
  // `t` names its newest versions when they are not simply `o`.
  records: z.array(z.strictObject({ r: notebookSchema, o: index,
    x: z.optional(z.array(z.tuple([z.string(), z.array(z.union([z.tuple([index]), z.tuple([index, z.unknown()])]))]))),
    t: z.optional(z.array(z.tuple([index, z.nullable(notebookSchema)])).check(z.minLength(1))),
    hidden: z.optional(z.literal(true)) })).check(z.maxLength(MAX_RECORDS * 2)),
  apart: z.array(z.tuple([index, index])),
  deleted: z.array(z.string().check(z.regex(/^(thread|entry)\/./)).check(z.maxLength(264))),
  recovered: z.array(z.tuple([index, notebookSchema])),
});
export type Baseline = z.infer<typeof schema> & { covered: Uint8Array };

// Eight bytes of each random packet ID say which files need no download.
const short = 8;
export interface Folded { readonly size: number; has(id: string): boolean }
export const nothing: Folded = { size: 0, has: () => false };
export function covers({ covered }: Baseline): Folded {
  const ids = new Set<string>();
  for (let i = 0; i < covered.length; i += short) ids.add(bytesToHex(covered.subarray(i, i + short)));
  return { size: ids.size, has: id => ids.has(id.slice(0, short * 2)) };
}

function seal(vault: Vault, body: z.infer<typeof schema>, covered: Uint8Array, random: Random): Packet {
  const text = utf8ToBytes(JSON.stringify(schema.parse(body)));
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, text.length);
  if (text.length + covered.length + 44 > MAX_PACKET) throw Error('Baseline too large');
  const nonce = random(24);
  return { id: body.id, bytes: concatBytes(nonce, cipher(vault, body.id, nonce, 'baseline').encrypt(concatBytes(size, text, covered))) };
}

export function openBaseline(vault: Vault, { id, bytes }: Packet): Baseline {
  if (bytes.length < 44 || bytes.length > MAX_PACKET) throw Error('Invalid baseline size');
  const data = cipher(vault, id, bytes.subarray(0, 24), 'baseline').decrypt(bytes.subarray(24));
  const end = 4 + new DataView(data.buffer, data.byteOffset, 4).getUint32(0);
  const covered = data.subarray(end);
  if (end > data.length || covered.length % short || covered.length / short > MAX_DRIVE_FILES) throw Error('Invalid baseline');
  const body = schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(4, end))));
  const known = (n: number) => n < body.ops.length;
  if (body.id !== id || new Set(body.writers.map(([author]) => author)).size !== body.writers.length ||
      body.ops.some(([, writer, n]) => writer >= body.writers.length || n > body.writers[writer][1]) ||
      body.records.some(({ o, x = [], t = [] }) => !known(o) || t.some(([n]) => !known(n)) || x.some(([, versions]) => versions.some(([n]) => !known(n)))) ||
      body.apart.some(pair => !pair.every(known)) || body.recovered.some(([n]) => !known(n))) throw Error('Invalid baseline');
  return { ...body, covered };
}

/** `next` stands for everything `prior` does. */
export function includes(next: Baseline, prior?: Baseline) {
  const reach = new Map(next.writers.map(([author, n]) => [author, n]));
  return !prior || prior.writers.every(([author, n]) => (reach.get(author) ?? 0) >= n);
}

function make(vault: Vault, batches: Batch[], prior: Baseline | undefined, random: Random) {
  const traced = trace(batches, prior);
  const view = project(traced);
  const writers = traced.vector.map(([author, n]): [string, number, number] => [author, n,
    batches.reduce((time, b) => b.author === author ? Math.max(time, b.time) : time,
      prior?.writers.find(w => w[0] === author)?.[2] ?? 0)]);
  const place = new Map(writers.map(([author], i) => [author, i]));
  const ops: [string, number, number][] = [];
  const known = new Map<string, number>();
  const source = new Map(prior?.ops.map(([op, writer, n]) => [op, [prior.writers[writer][0], n] as const]));
  for (const batch of batches) for (const { op } of batch.changes) source.set(op, [batch.author, last(batch)]);
  const note = (op: string) => {
    let i = known.get(op);
    if (i === undefined) {
      const [author, n] = source.get(op)!;
      known.set(op, i = ops.length);
      ops.push([op, place.get(author)!, n]);
    }
    return i;
  };
  const live = new Set(view.records.map(recordKey));
  const deleted: string[] = [];
  const all = view.records.slice();
  for (const [key, history] of traced.histories) {
    if (history.deletes.length) deleted.push(key);
    else if (!live.has(key)) all.push(materialize(history, key, []));
  }
  const pairs: [string, string][] = [];
  const records = all.map(record => {
    const history = traced.histories.get(recordKey(record))!;
    const { cells } = history;
    const own = fields(record);
    const mark = ({ change }: { change: { op: string } }) => note(change.op);
    // Most notes were written once, and need no more than that said.
    const count = new Map<number, number>();
    for (const [first] of cells.values()) { const i = mark(first); count.set(i, (count.get(i) ?? 0) + 1); }
    const [o] = [...count].reduce((a, b) => b[1] > a[1] ? b : a);
    const x: [string, ([number] | [number, unknown])[]][] = [];
    for (const [field, versions] of cells) {
      if (versions.length === 1 && mark(versions[0]) === o && own.has(field) && same(own.get(field), versions[0].value)) continue;
      x.push([field, versions.map(v => own.has(field) && same(own.get(field), v.value) ? [mark(v)] : [mark(v), v.value])]);
    }
    for (const field of own.keys()) if (!cells.has(field)) x.push([field, []]);
    const newest = tips(history);
    const t = newest.map(({ op, copy }): [number, NotebookRecord | null] => [note(op), newest.length > 1 ? copy : null]);
    const hidden = !live.has(recordKey(record));
    if (!hidden) pairs.push(...apart(traced, record).pairs.map(([a, b]): [string, string] => [a, b]));
    return { r: record, o, ...(x.length ? { x } : {}), ...(t.length > 1 || t[0][0] !== o ? { t } : {}), ...(hidden ? { hidden } : {}) };
  });
  const body = { version: 1 as const, id: randomId(random), writers, ops, records, deleted,
    apart: pairs.map(([a, b]): [number, number] => [known.get(a)!, known.get(b)!]),
    recovered: view.recovered.map(({ op, copy }): [number, typeof copy] => [note(op), copy]) };
  const covered = [...new Set(batches.map(b => b.id.slice(0, short * 2)))].map(hexToBytes);
  return seal(vault, body, concatBytes(prior?.covered ?? new Uint8Array(), ...covered), random);
}

// What a person can see or still has to decide.
const visible = (view: View) => ({
  records: view.records, vector: view.vector, waiting: view.waiting, closed: view.reviewClosed,
  conflicts: view.conflicts.map(c => [c.key, c.field, c.alternatives.map(({ op, author, value }) => [op, author, value])]),
  reviews: reviews(view),
});

/** Is it time to fold, or is there no other way to make room? */
export function crowded(packets: readonly Packet[], confirmed: number) {
  const size = packets.reduce((n, p) => n + p.bytes.length, 0);
  return confirmed >= FOLD_PACKETS || confirmed >= 32 && size > MAX_HISTORY_BYTES / 2 || confirmed > 0 && !fitsHistory(packets);
}

/** Fold the changes Drive already has. Returns nothing if it would alter anything. */
export function fold(vault: Vault, batches: Map<string, Batch>, pending: ReadonlySet<string>,
  prior: Baseline | undefined, state: View, random: Random = randomBytes) {
  try {
    // Only changes whose whole past is confirmed too.
    const { ready } = schedule([...batches.values()].filter(b => !pending.has(b.id)), prior);
    if (!ready.length) return;
    const packet = make(vault, ready, prior, random);
    // Read it back the way the next start would before trusting it.
    const base = openBaseline(vault, packet);
    const rest = new Map(batches);
    for (const batch of ready) rest.delete(batch.id);
    const view = replay([...rest.values()], base);
    if (!same(visible(view), visible(state))) return;
    return { packet, base, batches: rest, view };
  } catch { /* Keep the longer history. Nothing depends on folding it now. */ }
}
