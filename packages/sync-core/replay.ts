import { last, sees, type Batch, type Operation } from './batch';
import { assemble, compare, fields, path, same } from './fields';
import type { Baseline } from './baseline';
import type { NotebookRecord } from './notebook';

type Put = Extract<Operation, { kind: 'put' }>;
type Revision = { batch: Batch; change: Put; value: unknown };
type Tip = { op: string; batch: Batch; copy: NotebookRecord };
type History = {
  entity: NotebookRecord['entity'];
  id: string;
  edits: { batch: Batch; change: Put }[];
  writes: Map<string, Revision[]>;
  deletes: Batch[];
  cells: Map<string, Revision[]>;
  folded?: { record: NotebookRecord; tips: Tip[]; hiddenIn?: string };
};
export interface Conflict {
  key: string;
  field: string;
  alternatives: { op: string; author: string; value: unknown; copy: NotebookRecord }[];
}
export interface View {
  records: NotebookRecord[];
  conflicts: Conflict[];
  deleted: string[];
  recovered: { op: string; copy: NotebookRecord }[];
  reviewClosed: string[];
  waiting: string[];
  vector: [string, number][];
}

// A vector is only valid at transaction boundaries. A later counter cannot
// satisfy a missing predecessor or claim to have seen half of a transaction.
export function schedule(batches: Batch[], base?: Baseline) {
  const owners = new Map<string, Batch>();
  const operations = new Set<string>();
  const floor = new Map(base?.writers.map(([author, n]) => [author, n]));
  for (const batch of batches) {
    // Everything up to the baseline is already in it, under another packet.
    if (batch.first <= (floor.get(batch.author) ?? 0)) throw Error('Duplicate sequence or operation identity');
    batch.changes.forEach(({ op }, i) => {
      const slot = batch.author + '/' + (batch.first + i);
      if (owners.has(slot) || operations.has(op)) throw Error('Duplicate sequence or operation identity');
      owners.set(slot, batch);
      operations.add(op);
    });
  }
  const remaining = new Set([...batches].sort((a,b) => compare(a.id, b.id)));
  const ready: Batch[] = [];
  const vector = new Map(floor);
  let advanced;
  do {
    advanced = false;
    for (const batch of remaining) {
      if (!batch.seen.every(([author, n]) => (vector.get(author) ?? 0) >= n)) continue;
      const context = new Map(batch.seen);
      for (const [author, n] of batch.seen) {
        if (n <= (floor.get(author) ?? 0)) continue;
        const dependency = owners.get(author + '/' + n);
        if (!dependency || last(dependency) !== n ||
            dependency.seen.some(([a, count]) => (context.get(a) ?? 0) < count)) {
          throw Error('Invalid causal history');
        }
      }
      remaining.delete(batch);
      ready.push(batch);
      vector.set(batch.author, last(batch));
      advanced = true;
    }
  } while (advanced);
  return { ready, vector: [...vector].sort(([a],[b]) => compare(a,b)), waiting: [...remaining].map(b => b.id) };
}

function concurrent(a: Batch, b: Batch) {
  return a !== b && !sees(a, b) && !sees(b, a);
}

function hasConflict(versions: Revision[]) {
  return versions.some(v => !same(v.value, versions[0].value));
}

// Stand-ins for writes that are now part of a baseline. A baseline is causally
// closed, so none of them has seen a batch outside it, and the writer's counter
// is all a later batch needs to say whether it has seen them.
function standIn({ ops, writers }: Baseline, index: number) {
  const [, writer, first] = ops[index];
  return { version: 1, id: '', author: writers[writer][0], first, time: 0, seen: [], changes: [{}] } as unknown as Batch;
}

function restore(base: Baseline) {
  const histories = new Map<string, History>();
  const stand = base.ops.map((_, i) => ({ op: base.ops[i][0], batch: standIn(base, i) }));
  const blank = (entity: NotebookRecord['entity'], id: string): History =>
    ({ entity, id, edits: [], deletes: [], writes: new Map(), cells: new Map() });
  for (const { r: record, o, x = [], t = [[o, null] as [number, null]], hidden } of base.records) {
    const history: History = { ...blank(record.entity, record.data.id), folded: { record,
      tips: t.map(([index, copy]) => ({ ...stand[index], copy: (copy as NotebookRecord | null) ?? record })),
      hiddenIn: hidden && record.entity === 'entry' ? record.data.threadId : undefined } };
    const revision = (index: number, value: unknown): Revision => {
      const { op, batch } = stand[index];
      return { batch, change: { kind: 'put', op, record, fields: [], resolves: [] }, value };
    };
    const own = fields(record);
    for (const [field, value] of own) history.cells.set(field, [revision(o, value)]);
    for (const [field, versions] of x) {
      if (versions.length) history.cells.set(field, versions.map(v => revision(v[0], v.length > 1 ? v[1] : own.get(field) ?? null)));
      else history.cells.delete(field);
    }
    for (const [field, versions] of history.cells) history.writes.set(field, versions.slice());
    histories.set(record.entity + '/' + record.data.id, history);
  }
  // No batch outside a baseline was seen by a deletion inside it.
  const gone = { version: 1, id: '', author: '', first: 1, time: 0, seen: [], changes: [{}] } as unknown as Batch;
  for (const key of base.deleted) {
    const cut = key.indexOf('/');
    histories.set(key, { ...blank(key.slice(0, cut) as NotebookRecord['entity'], key.slice(cut + 1)), deletes: [gone] });
  }
  return histories;
}

/** The newest versions of a record. Each one contains what its writer had seen,
 * so an older version is worth offering only if no newer one includes it. */
export function tips({ edits, folded }: History): Tip[] {
  const all = [...folded?.tips ?? [], ...edits.map(({ batch, change }) => ({ op: change.op, batch, copy: change.record }))];
  return all.filter(tip => !edits.some(later => later.batch !== tip.batch && sees(later.batch, tip.batch)));
}

// Keep the frontier of concurrent writes to each field. A resolution must
// name exactly the alternatives the writer observed. A third, unseen edit survives.
// `late` writers had not seen the whole baseline. What they saw instead is gone,
// so their claims cannot be rechecked. Merging needs only the frontier.
function write(history: History, batch: Batch, change: Put, late: boolean) {
  const values = fields(change.record);
  const resolutions = new Map(change.resolves.map(r => [r.field, r.versions]));
  if (resolutions.size !== change.resolves.length || change.resolves.some(r => !change.fields.includes(r.field))) {
    throw Error('Invalid conflict resolution');
  }
  for (const key of change.fields) {
    const current = history.cells.get(key) ?? [];
    // Concurrent resolutions can already have replaced some alternatives
    // in current. Validate against the frontier visible to this writer.
    const writes = history.writes.get(key) ?? [];
    if (!late) {
      const complete = current.every(v => sees(batch, v.batch));
      const observed: Revision[] = complete ? current : [];
      for (let i = complete ? -1 : writes.length - 1; i >= 0; i--) {
        const v = writes[i];
        if (sees(batch, v.batch) && !observed.some(o => sees(o.batch, v.batch))) observed.push(v);
      }
      if (!values.has(key) && !observed.length) throw Error('Unknown sync field');
      const resolved = resolutions.get(key);
      if (resolved) {
        if (!hasConflict(observed) || !same([...resolved].sort(compare), observed.map(v => v.change.op).sort(compare))) {
          throw Error('Stale conflict resolution');
        }
      } else if (hasConflict(observed)) {
        throw Error('Explicit conflict resolution required');
      }
    }
    const next = current.filter(v => !sees(batch, v.batch));
    const revision = { batch, change, value: values.get(key) ?? null };
    writes.push(revision);
    history.writes.set(key, writes);
    next.push(revision);
    // Deletion hides a removed block. Keep concurrent content as a review copy.
    next.sort((a,b) => Number(a.value !== null) - Number(b.value !== null) || compare(a.change.op, b.change.op));
    history.cells.set(key, next);
  }
  history.edits.push({ batch, change });
}

export function materialize(history: History, key: string, conflicts: Conflict[]) {
  const cells = new Map<string, unknown>();
  for (const [field, versions] of history.cells) {
    cells.set(field, versions[0].value);
    if (hasConflict(versions)) conflicts.push({
      key, field, alternatives: versions.map(({batch, change, value}) =>
        ({ op: change.op, author: batch.author, value, copy: change.record })),
    });
  }
  // Time is display metadata only. It never selects a field winner.
  const updatedAt = history.edits.reduce((n, e) => Math.max(n, e.change.record.data.updatedAt),
    history.folded?.record.data.updatedAt ?? 0);
  return assemble(history.entity, history.id, updatedAt, cells);
}

export type Trace = ReturnType<typeof trace>;
export function trace(batches: Batch[], base?: Baseline) {
  const { ready, vector, waiting } = schedule(batches, base);
  const histories = base ? restore(base) : new Map<string, History>();
  const floor = base?.writers ?? [];
  for (const batch of ready) {
    const seen = new Map(batch.seen);
    const late = floor.some(([author, n]) => (seen.get(author) ?? 0) < n);
    for (const change of batch.changes) {
      const entity = change.kind === 'put' ? change.record.entity : change.entity;
      const id = change.kind === 'put' ? change.record.data.id : change.id;
      const key = entity + '/' + id;
      const history: History = histories.get(key) ?? { entity, id, edits: [], deletes: [], writes: new Map(), cells: new Map() };
      histories.set(key, history);
      if (change.kind === 'delete') history.deletes.push(batch);
      else write(history, batch, change, late);
    }
  }
  return { ready, vector, waiting, histories, base };
}

// Steps written without seeing that the thread had been closed.
export function apart({ histories, base }: Trace, record: NotebookRecord) {
  const history = histories.get(record.entity + '/' + record.data.id)!;
  const owner = record.entity === 'entry' ? histories.get('thread/' + record.data.threadId) ?? history : history;
  const closing = owner.cells.get(path('status'))?.filter(v => v.value === 'completed' || v.value === 'archived') ?? [];
  const steps = (history.cells.get(path('nextStep')) ?? []).filter(v => v.value);
  // Neither side of a folded pair can say what it saw. The baseline does.
  return { owner: owner.id, pairs: steps.flatMap(step => closing.filter(close =>
    !step.batch.id && !close.batch.id
      ? base!.apart.some(([a, b]) => base!.ops[a][0] === step.change.op && base!.ops[b][0] === close.change.op)
      : concurrent(step.batch, close.batch)).map(close => [step.change.op, close.change.op] as const)) };
}

/** Replay one authenticated, deduplicated journal on top of its baseline. */
export function replay(batches: Batch[], base?: Baseline): View { return project(trace(batches, base)); }

export function project(traced: Trace): View {
  const { histories, vector, waiting, base } = traced;
  const deleted: string[] = [];
  const conflicts: Conflict[] = [];
  const records: NotebookRecord[] = [];
  const recovered = new Map<string, NotebookRecord>();
  const reviewClosed = new Set<string>();
  for (const [index, copy] of base?.recovered ?? []) {
    // A deletion or a newer version may arrive later that had seen this one.
    const deletes = [copy.entity + '/' + copy.data.id, copy.entity === 'entry' ? 'thread/' + copy.data.threadId : '']
      .flatMap(key => histories.get(key)?.deletes ?? []);
    const edits = histories.get(copy.entity + '/' + copy.data.id)?.edits.map(e => e.batch) ?? [];
    if (![...deletes, ...edits].some(b => sees(b, standIn(base!, index)))) recovered.set(base!.ops[index][0], copy);
  }
  for (const [key, history] of [...histories].sort(([a],[b]) => compare(a,b))) {
    if (history.deletes.length) deleted.push(key);
    if (!history.edits.length && !history.folded) continue;
    // A deleted note's own fields are not kept, but a late edit repeats them.
    const latest = history.edits.at(-1)?.change.record;
    const owner = history.entity === 'entry'
      ? history.cells.get(path('threadId'))?.[0].value ?? (latest?.entity === 'entry' ? latest.data.threadId : undefined) : undefined;
    const parent = owner ? histories.get('thread/' + owner) : undefined;
    const deletes = [...history.deletes, ...(parent?.deletes ?? [])];
    if (deletes.length || (history.entity === 'entry' && !parent)) {
      // A tombstone is final for its ID. Preserve unseen edits and orphaned
      // appends as explicit recovery copies, never as live reminder-bearing notes.
      // The baseline already lists what it hides and still has to offer.
      const listed = !!owner && history.folded?.hiddenIn === owner;
      for (const { op, batch, copy } of tips(history)) {
        if (!(listed && !batch.id) && !deletes.some(d => sees(d, batch))) recovered.set(op, copy);
      }
      continue;
    }
    const local: Conflict[] = [];
    const record = materialize(history, key, local);
    records.push(record);
    conflicts.push(...local);
    const late = apart(traced, record);
    if (late.pairs.length) reviewClosed.add(late.owner);
  }
  conflicts.sort((a,b) => compare(a.key,b.key) || compare(a.field,b.field));
  return {
    records, deleted, conflicts, vector, waiting, reviewClosed: [...reviewClosed].sort(compare),
    // Once restored, a copy is a note of its own, wherever it ends up.
    recovered: [...recovered].filter(([op, copy]) => !histories.has(copy.entity + '/copy-' + op)).sort(([a],[b]) => compare(a,b)).map(([op, copy]) => ({op, copy})),
  };
}
