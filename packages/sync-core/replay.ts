import { last, sees, type Batch, type Operation } from './batch';
import { assemble, compare, fields, path, same } from './fields';
import type { NotebookRecord } from './notebook';

type Put = Extract<Operation, { kind: 'put' }>;
type Revision = { batch: Batch; change: Put; value: unknown };
type History = {
  entity: NotebookRecord['entity'];
  id: string;
  edits: { batch: Batch; change: Put }[];
  writes: Map<string, Revision[]>;
  deletes: Batch[];
  cells: Map<string, Revision[]>;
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
function schedule(batches: Batch[]) {
  const owners = new Map<string, Batch>();
  const operations = new Set<string>();
  for (const batch of batches) {
    batch.changes.forEach(({ op }, i) => {
      const slot = batch.author + '/' + (batch.first + i);
      if (owners.has(slot) || operations.has(op)) throw Error('Duplicate sequence or operation identity');
      owners.set(slot, batch);
      operations.add(op);
    });
  }
  const remaining = new Set([...batches].sort((a,b) => compare(a.id, b.id)));
  const ready: Batch[] = [];
  const vector = new Map<string, number>();
  let advanced;
  do {
    advanced = false;
    for (const batch of remaining) {
      if (!batch.seen.every(([author, n]) => (vector.get(author) ?? 0) >= n)) continue;
      const context = new Map(batch.seen);
      for (const [author, n] of batch.seen) {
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

// Keep the frontier of concurrent writes to each field. A resolution must
// name exactly the alternatives the writer observed. A third, unseen edit survives.
function write(history: History, batch: Batch, change: Put) {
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

function materialize(history: History, key: string, conflicts: Conflict[]) {
  const cells = new Map<string, unknown>();
  for (const [field, versions] of history.cells) {
    cells.set(field, versions[0].value);
    if (hasConflict(versions)) conflicts.push({
      key, field, alternatives: versions.map(({batch, change, value}) =>
        ({ op: change.op, author: batch.author, value, copy: change.record })),
    });
  }
  // Time is display metadata only. It never selects a field winner.
  const updatedAt = history.edits.reduce((n, e) => Math.max(n, e.change.record.data.updatedAt), 0);
  return assemble(history.entity, history.id, updatedAt, cells);
}

/** Replay one authenticated, deduplicated journal. No pruning in the pilot. */
export function replay(batches: Batch[]): View {
  const { ready, vector, waiting } = schedule(batches);
  const histories = new Map<string, History>();
  for (const batch of ready) {
    for (const change of batch.changes) {
      const entity = change.kind === 'put' ? change.record.entity : change.entity;
      const id = change.kind === 'put' ? change.record.data.id : change.id;
      const key = entity + '/' + id;
      const history: History = histories.get(key) ?? { entity, id, edits: [], deletes: [], writes: new Map(), cells: new Map() };
      histories.set(key, history);
      if (change.kind === 'delete') history.deletes.push(batch);
      else write(history, batch, change);
    }
  }

  const deleted: string[] = [];
  const conflicts: Conflict[] = [];
  const records: NotebookRecord[] = [];
  const recovered = new Map<string, NotebookRecord>();
  const reviewClosed = new Set<string>();
  for (const [key, history] of [...histories].sort(([a],[b]) => compare(a,b))) {
    if (history.deletes.length) deleted.push(key);
    if (!history.edits.length) continue;
    const local: Conflict[] = [];
    const record = materialize(history, key, local);
    const parent = record.entity === 'entry' ? histories.get('thread/' + record.data.threadId) : undefined;
    const deletes = [...history.deletes, ...(parent?.deletes ?? [])];
    if (deletes.length || (record.entity === 'entry' && !parent)) {
      // A tombstone is final for its ID. Preserve unseen edits and orphaned
      // appends as explicit recovery copies, never as live reminder-bearing notes.
      for (const { batch, change } of history.edits) {
        if (!deletes.some(d => sees(d, batch))) recovered.set(change.op, change.record);
      }
      continue;
    }
    records.push(record);
    conflicts.push(...local);
    const owner = parent ?? history;
    const closing = owner.cells.get(path('status'))?.filter(v => v.value === 'completed' || v.value === 'archived') ?? [];
    const steps = history.cells.get(path('nextStep')) ?? [];
    if (steps.some(step => step.value && closing.some(close => concurrent(step.batch, close.batch)))) {
      reviewClosed.add(owner.id);
    }
  }
  conflicts.sort((a,b) => compare(a.key,b.key) || compare(a.field,b.field));
  return {
    records, deleted, conflicts, vector, waiting, reviewClosed: [...reviewClosed].sort(compare),
    recovered: [...recovered].sort(([a],[b]) => compare(a,b)).map(([op, copy]) => ({op, copy})),
  };
}
