import { randomId, type Vault } from '../../packages/sync-core/batch';
import { assemble, compare, fields, recordKey, same } from '../../packages/sync-core/fields';
import { MAX_HISTORY_BYTES } from '../../packages/sync-core/limits';
import type { NotebookRecord } from '../../packages/sync-core/notebook';
import { Replica, type Checkpoint, type Edit } from '../../packages/sync-core/replica';

// Every save is kept as its own packet so that devices can merge. A notebook
// with no other device never needs the old ones, and would otherwise fill up
// with edits instead of notes.
export function crowded({ packets }: Checkpoint) {
  const size = packets.reduce((n, p) => n + p.bytes.length, 0);
  // Leave room for the largest single save.
  return packets.length >= 448 || size >= MAX_HISTORY_BYTES - 96 * 1024 || packets.length > 128 && size >= MAX_HISTORY_BYTES * .75;
}

/** The same notebook, with `edits` applied, as the fewest packets. */
export async function compacted(vault: Vault, current: Checkpoint, replica: Replica, edits: Edit[]): Promise<Checkpoint> {
  const view = replica.view();
  if (view.waiting.length || view.conflicts.length || view.recovered.length || current.relay?.length) throw Error('Unsettled history');
  const records = new Map(view.records.map(r => [recordKey(r), r]));
  for (const edit of edits) {
    if (edit.kind === 'put') records.set(recordKey(edit.record), edit.record);
    else if (!records.delete(edit.entity + '/' + edit.id)) throw Error('Missing delete target');
  }
  const order = (r: NotebookRecord) => r.entity === 'thread' ? 0 : 1;
  const all = [...records.values()].map(r => assemble(r.entity, r.data.id, r.data.updatedAt, fields(r))).sort((a, b) => order(a) - order(b));
  let next: Checkpoint | undefined;
  const copy = await Replica.open(vault, current.device, {
    async read() { return undefined; },
    async replace(_, value) { next = value; },
  });
  for (let i = 0; i < all.length; i += 32) {
    await copy.save(all.slice(i, i + 32).map(record => ({ kind: 'put', record })));
  }
  // An emptied notebook still needs one step in its history.
  if (!next) {
    const now = Date.now();
    const id = randomId();
    await copy.save([{ kind: 'put', record: { version: 1, entity: 'thread', data: { id, title: '-', category: 'general',
      tags: [], status: 'active', createdAt: now, updatedAt: now } } }]);
    await copy.save([{ kind: 'delete', entity: 'thread', id }]);
  }
  // Read it back the way a reopened notebook would before trusting it.
  const saved = await Replica.open(vault, current.device, { async read() { return next; }, async replace() { throw Error('Read only'); } });
  const sorted = all.sort((a, b) => compare(recordKey(a), recordKey(b)));
  if (!same(saved.view().records, sorted)) throw Error('Compaction changed a note');
  return { ...next!, revision: current.revision + 1 };
}
