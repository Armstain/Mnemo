import { notebookSchema, type NotebookRecord } from './notebook';

export const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const recordKey = (record: NotebookRecord) => record.entity + '/' + record.data.id;
export const path = (...parts: string[]) => JSON.stringify(parts);
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type Cells = Map<string, unknown>;

// Paths are tuples, never property access expressions. A tag or checklist ID
// may contain punctuation, a slash, or a name such as "__proto__".
export function fields(record: NotebookRecord): Cells {
  const cells: Cells = new Map();
  for (const [key, value] of Object.entries(record.data)) {
    if (value === undefined || ['id', 'updatedAt', 'tags', 'blocks', 'pinned'].includes(key)) continue;
    cells.set(path(key), value);
  }
  if (record.entity === 'thread') {
    for (const tag of record.data.tags) cells.set(path('tag', tag), true);
    for (const [key, value] of Object.entries(record.data.pinned ?? {})) {
      if (value !== undefined) cells.set(path('pinned', key), value);
    }
  } else {
    record.data.blocks.forEach((block, position) => {
      const id = block.id;
      cells.set(path('position', id), position);
      cells.set(path('block', id), block.kind === 'checklist' ? { id, kind: block.kind, items: [] } : block);
      if (block.kind !== 'checklist') return;
      block.items.forEach((item, index) => {
        cells.set(path('row', id, item.id, 'text'), item.text);
        cells.set(path('row', id, item.id, 'checked'), item.checked);
        cells.set(path('row', id, item.id, 'position'), index);
      });
    });
  }
  return cells;
}

export function difference(before: NotebookRecord | undefined, after: NotebookRecord) {
  const prior: Cells = before ? fields(before) : new Map();
  const next = fields(after);
  return [...new Set([...prior.keys(), ...next.keys()])].filter(key => !same(prior.get(key), next.get(key))).sort(compare);
}

type Entry = Extract<NotebookRecord, {entity: 'entry'}>['data'];
type Block = Entry['blocks'][number];

export function assemble(entity: NotebookRecord['entity'], id: string, updatedAt: number, cells: Cells): NotebookRecord {
  const values = new Map<string, unknown>();
  const pins = new Map<string, unknown>();
  const tags: string[] = [];
  const blocks: Block[] = [];
  const rows = new Map<string, string[]>();
  for (const [key, value] of cells) {
    if (value == null) continue;
    const [type, name, rowId, part] = JSON.parse(key) as string[];
    switch (type) {
      case 'tag': tags.push(name); break;
      case 'pinned': pins.set(name, value); break;
      case 'position': break;
      case 'block': blocks.push(value as Block); break;
      case 'row':
        if (part === 'text') rows.set(name, [...(rows.get(name) ?? []), rowId]);
        break;
      default: values.set(type, value);
    }
  }
  const common = { ...Object.fromEntries(values), id, updatedAt };
  const rank = (...parts: string[]) => Number(cells.get(path(...parts)) ?? Number.MAX_SAFE_INTEGER);
  blocks.sort((a,b) => rank('position', a.id) - rank('position', b.id) || compare(a.id, b.id));
  const data = entity === 'thread'
    ? { ...common, tags: tags.sort(compare), ...(pins.size ? { pinned: Object.fromEntries(pins) } : {}) }
    : { ...common, blocks: blocks.map(block => {
      if (block.kind !== 'checklist') return block;
      const order = (row: string) => rank('row', block.id, row, 'position');
      const items = (rows.get(block.id) ?? []).sort((a,b) => order(a) - order(b) || compare(a,b)).map(row => ({
        id: row, text: cells.get(path('row', block.id, row, 'text')),
        checked: cells.get(path('row', block.id, row, 'checked')),
      }));
      return { ...block, items };
    }) };
  const result = notebookSchema.safeParse({ version: 1, entity, data });
  if (!result.success) throw Error('Inconsistent sync fields');
  return result.data;
}
