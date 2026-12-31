import { CATEGORIES, type Category } from '../../types/mnemo';
import { PilotError } from '../../packages/sync-core/drive-provider';
import type { NotebookRecord } from '../../packages/sync-core/notebook';
import type { Replica, Edit } from '../../packages/sync-core/replica';

type Entry = Extract<NotebookRecord, { entity: 'entry' }>;
type Thread = Extract<NotebookRecord, { entity: 'thread' }>;
type View = ReturnType<Replica['view']>;
const gone = () => new PilotError('This was changed or removed. Open the thread again.');

function thread(view: View, id: string): Thread {
  const record = view.records.find(r => r.entity === 'thread' && r.data.id === id);
  if (record?.entity !== 'thread') throw gone();
  return record;
}
function entry(view: View, id: string): Entry {
  const record = view.records.find(r => r.entity === 'entry' && r.data.id === id);
  if (record?.entity !== 'entry') throw gone();
  return record;
}
// Two devices edited this. Changing it here would hide one of the versions.
function settled(view: View, record: NotebookRecord) {
  const key = record.entity + '/' + record.data.id;
  if (view.conflicts.some(c => c.key === key)) throw new PilotError('This has changes to review first. Open sync to choose.');
}

type Plan = { title: string; category: Category; nextStep: string };
const moved = () => new PilotError('This changed on another device while you were editing. Copy your text, then cancel to see it.');
/** `was` is what the form opened with. Returns no edits when nothing differs. */
export function editThread(view: View, id: string, was: Plan, input: Plan, now: number): Edit[] {
  const record = thread(view, id);
  const data = record.data;
  if (was.title !== data.title || was.category !== data.category || was.nextStep !== (data.nextStep ?? '')) throw moved();
  const title = input.title.trim();
  const nextStep = input.nextStep.trim();
  if (!title) throw new PilotError('Give this thread a title.');
  if (!CATEGORIES.includes(input.category)) throw new PilotError('Choose a category.');
  // Threads from the phone can already be longer. Only new text is limited.
  if ((title !== data.title && title.length > 160) || (nextStep !== data.nextStep && nextStep.length > 400)) {
    throw new PilotError('Shorten the title or next step.');
  }
  const renamed = title !== data.title;
  const stepped = nextStep !== (data.nextStep ?? '');
  if (!renamed && !stepped && input.category === data.category) return [];
  settled(view, record);
  data.title = title;
  data.category = input.category;
  if (stepped) {
    if (nextStep) data.nextStep = nextStep;
    else delete data.nextStep;
  }
  // What a person typed is theirs. The phone must not rename it later.
  if (renamed || (stepped && nextStep)) {
    data.pinned = { ...data.pinned, ...(renamed ? { title: true } : {}), ...(stepped && nextStep ? { nextStep: true } : {}) };
  }
  data.updatedAt = now;
  return [{ kind: 'put', record }];
}

/** Each text block's words before and after. Links, photos and lists stay. */
export type Texts = Record<string, { from: string; to: string }>;
export function editEntry(view: View, id: string, texts: Texts, now: number): Edit[] {
  const record = entry(view, id);
  if (Object.entries(texts).some(([key, { from }]) =>
    !record.data.blocks.some(b => b.kind === 'text' && b.id === key && b.markdown === from))) throw moved();
  let changed = false;
  const blocks = record.data.blocks.flatMap(block => {
    if (block.kind !== 'text' || !Object.hasOwn(texts, block.id)) return [block];
    const markdown = texts[block.id].to.trim();
    if (markdown === block.markdown.trim()) return [block];
    if (markdown.length > Math.max(8192, block.markdown.length)) throw new PilotError('Shorten your note.');
    changed = true;
    return markdown ? [{ ...block, markdown }] : [];
  });
  if (!changed) return [];
  if (!blocks.length) throw new PilotError('This note would be empty. Delete it instead.');
  settled(view, record);
  record.data.blocks = blocks;
  record.data.updatedAt = now;
  return [{ kind: 'put', record }];
}

export function tick(view: View, id: string, block: string, item: string, checked: boolean, now: number): Edit[] {
  const record = entry(view, id);
  const list = record.data.blocks.find(b => b.id === block);
  const row = list?.kind === 'checklist' ? list.items.find(i => i.id === item) : undefined;
  if (!row) throw gone();
  if (row.checked === checked) return [];
  settled(view, record);
  row.checked = checked;
  record.data.updatedAt = now;
  return [{ kind: 'put', record }];
}

export function removeEntry(view: View, id: string): Edit[] {
  entry(view, id);
  return [{ kind: 'delete', entity: 'entry', id }];
}

/** Notes go with their thread, in the same step, exactly as on the phone. */
export function removeThread(view: View, id: string): Edit[] {
  thread(view, id);
  return [
    ...view.records.filter(r => r.entity === 'entry' && r.data.threadId === id)
      .map(r => ({ kind: 'delete' as const, entity: 'entry' as const, id: r.data.id })),
    { kind: 'delete', entity: 'thread', id },
  ];
}
