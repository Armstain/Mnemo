import type { Replica } from './replica';
import type { NotebookRecord } from './notebook';

export type Location = 'local' | 'waiting' | 'drive' | 'partial' | 'check';

// Thread status includes every child. An unconfirmed edit means the latest
// version is waiting, even if an older version has reached Drive.
export function locations(replica: Replica, records: NotebookRecord[], paired: boolean) {
  const parents = new Map<string, string>();
  const result = new Map<string, Location>();
  for (const record of records) {
    if (record.entity === 'entry') parents.set(record.data.id, record.data.threadId);
    else result.set(record.data.id, paired ? 'drive' : 'local');
  }
  if (paired) for (const r of records) {
    if (r.entity === 'entry' && r.data.blocks.some(b => b.kind === 'local')) result.set(r.data.threadId, 'partial');
  }
  if (paired) for (const op of replica.pendingChanges()) {
    const id = op.kind === 'put' ? (op.record.entity === 'entry' ? op.record.data.threadId : op.record.data.id) :
      op.entity === 'thread' ? op.id : parents.get(op.id) ?? replica.parentOfEntry(op.id);
    if (id && result.has(id)) result.set(id, 'waiting');
  }
  return result;
}
