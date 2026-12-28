import { assemble, difference, fields, recordKey } from './fields';
import type { NotebookRecord } from './notebook';
import type { View } from './replay';
import type { Edit, Replica } from './replica';

export type Choice = { id: string; label: string; detail: string };
export type Review = { title: string; reason: string; choices: Choice[] };

function describe(value: unknown): string {
  if (value === null) return 'Removed';
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value && 'markdown' in value) return String(value.markdown);
  return JSON.stringify(value);
}
function title(record: NotebookRecord) {
  return record.entity === 'thread' ? record.data.title :
    record.data.blocks.map(b => b.kind === 'text' ? b.markdown : b.kind === 'link' ? b.url : b.kind).join(' · ');
}

export function reviews(view: View): Review[] {
  const list: Review[] = [];
  for (const conflict of view.conflicts) {
    const record = view.records.find(r => recordKey(r) === conflict.key)!;
    const [field] = JSON.parse(conflict.field);
    list.push({ title: title(record), reason: 'Different edits to ' + (field === 'block' ? 'a paragraph' : field),
      choices: conflict.alternatives.map((a, index) => ({
        id: JSON.stringify([conflict.key, conflict.field, a.op, conflict.alternatives.map(v => v.op)]),
        label: 'Keep version ' + (index + 1), detail: describe(a.value),
      })) });
  }
  for (const { op, copy } of view.recovered) {
    if (view.records.some(r => r.data.id === 'copy-' + op) || view.deleted.includes(copy.entity + '/copy-' + op)) continue;
    list.push({ title: 'Recovered change', reason: 'Edited on another device during deletion',
      choices: [{ id: 'copy-' + op, label: 'Restore as a new copy', detail: title(copy) }] });
  }
  for (const id of view.reviewClosed) {
    const item = view.records.find(r => r.entity === 'thread' && r.data.id === id)!;
    list.push({ title: title(item), reason: 'A new step arrived after closing',
      choices: [{ id: 'reopen-' + id, label: 'Reopen thread', detail: 'Keep the new step. No reminder will be scheduled.' }] });
  }
  return list;
}

export async function choose(replica: Replica, choice: string) {
  const view = replica.view();
  if (!reviews(view).some(r => r.choices.some(c => c.id === choice))) throw Error('Review changed. Refresh first.');
  const now = Date.now();
  const edits: Edit[] = [];
  if (choice.startsWith('copy-')) {
    const { copy } = view.recovered.find(r => 'copy-' + r.op === choice)!;
    const fresh = { id: choice, createdAt: now, updatedAt: now };
    if (copy.entity === 'thread') {
      edits.push({ kind: 'put', record: { ...copy, data: { ...copy.data, ...fresh } } });
    } else {
      const parent = view.records.find(r => r.entity === 'thread' && r.data.id === copy.data.threadId);
      const threadId = parent?.data.id ?? 'thread-' + choice;
      if (!parent) edits.push({ kind: 'put', record: { version: 1, entity: 'thread', data: {
        ...fresh, id: threadId, title: 'Recovered note', category: 'general', tags: [], status: 'active',
      } } });
      edits.push({ kind: 'put', record: { ...copy, data: { ...copy.data, ...fresh, threadId } } });
    }
  } else if (choice.startsWith('reopen-')) {
    const item = view.records.find(r => r.entity === 'thread' && 'reopen-' + r.data.id === choice);
    if (item?.entity !== 'thread') throw Error('Missing thread');
    edits.push({ kind: 'put', record: { ...item, data: {
      ...item.data, status: 'active', updatedAt: now, completedAt: undefined,
    } } });
  } else {
    const [key, field, op, versions] = JSON.parse(choice);
    const record = view.records.find(r => recordKey(r) === key)!;
    const conflict = view.conflicts.find(c => c.key === key && c.field === field)!;
    const selected = conflict.alternatives.find(a => a.op === op)!;
    const values = fields(record);
    if (selected.value === null) values.delete(field);
    else values.set(field, selected.value);
    const next = assemble(record.entity, record.data.id, now, values);
    // Never let a field selection implicitly modify another independent edit.
    if (difference(record, next).some(f => f !== field)) throw Error('This structural change needs manual review.');
    if (selected.value !== null && !fields(next).has(field)) throw Error('Missing parent block');
    edits.push({ kind: 'put', record: next, resolves: [{ field, versions }] });
  }
  await replica.save(edits, now, view.vector);
}
