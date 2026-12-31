// Version 1 is an allowlisted projection for a future encrypted payload.
// Never upload raw SQLite rows, backups or the output of this module directly.
import * as z from 'zod/mini';
import type { Block, Entry, MnemoItem } from '../../types/mnemo';

const id = z.string().check(z.minLength(1)).check(z.maxLength(256));
const time = z.int().check(z.nonnegative());
const text = z.string().check(z.maxLength(256 * 1024));
const number = z.number();
const flag = z.optional(z.boolean());
const base = { id, createdAt: time, updatedAt: time };
const thread = z.strictObject({
  ...base, title: text, category: z.enum(['general', 'work', 'personal', 'study', 'shopping', 'health', 'ideas', 'errands']),
  kind: z.optional(z.enum(['task', 'idea', 'project'])),
  tags: z.array(text).check(z.maxLength(256)), status: z.enum(['active', 'paused', 'completed', 'archived']),
  starred: flag, completedAt: z.optional(time), nextStep: z.optional(text), whereLeftOff: z.optional(text),
  pinned: z.optional(z.strictObject({ title: flag, kind: flag, nextStep: flag, whereLeftOff: flag })),
});

function webUrl(value: string) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}
export const isPrivateLink = (url: string) => !webUrl(url);
const unique = (rows: { id: string }[]) => new Set(rows.map(row => row.id)).size === rows.length;
const block = z.discriminatedUnion('kind', [
  z.strictObject({ id, kind: z.literal('text'), markdown: text }),
  z.strictObject({ id, kind: z.literal('link'), url: text.check(z.refine(webUrl)), title: z.optional(text) }),
  z.strictObject({ id, kind: z.literal('checklist'), items: z.array(z.strictObject({
    id, text, checked: z.boolean(),
  })).check(z.maxLength(4096)).check(z.refine(unique)) }),
  z.strictObject({ id, kind: z.literal('measures'), items: z.array(z.strictObject({
    metric: text, value: number, unit: z.optional(text), label: z.optional(text), group: z.optional(text),
    rollup: z.enum(['sum', 'latest', 'average', 'compare']),
  })).check(z.maxLength(4096)) }),
  z.strictObject({ id, kind: z.literal('chart'), chart: z.enum(['bar', 'line']), title: text, unit: z.optional(text),
    points: z.array(z.strictObject({ label: text, value: number })).check(z.maxLength(4096)) }),
  z.strictObject({ id, kind: z.literal('local'), reason: z.enum(['photo', 'link']) }),
]);
const entry = z.strictObject({
  ...base, threadId: id, source: z.enum(['text', 'share', 'voice']), nextStep: z.optional(text),
  leftOff: z.optional(text), stepDone: flag, blocks: z.array(block).check(z.maxLength(4096)).check(z.refine(unique)),
});
export const notebookSchema = z.discriminatedUnion('entity', [
  z.strictObject({ version: z.literal(1), entity: z.literal('thread'), data: thread }),
  z.strictObject({ version: z.literal(1), entity: z.literal('entry'), data: entry }),
]);
export type NotebookRecord = z.infer<typeof notebookSchema>;
export const MAX_RECORD_BYTES = 512 * 1024;

function validated(value: unknown): NotebookRecord {
  const result = notebookSchema.safeParse(value);
  // A future format must be retained intact for a newer reader. Never
  // silently strip fields, apply a partial record, or log validation input.
  if (!result.success) throw Error('Unsupported or invalid notebook record');
  return result.data;
}

export function projectThread(item: MnemoItem): NotebookRecord {
  const { id, createdAt, updatedAt, title, category, tags, kind, status, starred, completedAt,
    nextStep, whereLeftOff, pinned } = item;
  return validated({ version: 1, entity: 'thread', data: {
    id, createdAt, updatedAt, title, category, tags, kind, status, starred, completedAt, nextStep, whereLeftOff,
    pinned: pinned && { title: pinned.title, kind: pinned.kind, nextStep: pinned.nextStep, whereLeftOff: pinned.whereLeftOff },
  } });
}

export function attachmentLabel(reason: 'photo' | 'link') {
  return (reason === 'photo' ? 'Photo' : 'Private link') + ' on the original device';
}

function projectBlock(b: Block): z.infer<typeof block> {
  const { blockId: id, kind } = b;
  if (!id) throw Error('Missing persisted block identity');
  switch (kind) {
    case 'image': return { id, kind: 'local', reason: 'photo' };
    case 'text':
      if (b.missingAttachment && b.markdown === attachmentLabel(b.missingAttachment)) {
        return { id, kind: 'local', reason: b.missingAttachment };
      }
      return { id, kind, markdown: b.markdown };
    case 'link': return webUrl(b.url) ? { id, kind, url: b.url, title: b.title } : { id, kind: 'local', reason: 'link' };
    case 'checklist': return { id, kind, items: b.items.map(({ id, text, checked }) => ({ id, text, checked })) };
    case 'chart': return { id, kind, chart: b.chart, title: b.title, unit: b.unit,
      points: b.points.map(({ label, value }) => ({ label, value })) };
    case 'measures': return { id, kind, items: b.items.map(({ metric, value, unit, label, group, rollup }) =>
      ({ metric, value, unit, label, group, rollup })) };
    default: throw Error('Unsupported notebook block');
  }
}

export function projectEntry(item: Entry): NotebookRecord {
  const { id, threadId, createdAt, updatedAt, source, nextStep, leftOff, stepDone, blocks } = item;
  return validated({ version: 1, entity: 'entry', data: {
    id, threadId, createdAt, updatedAt, source, nextStep, leftOff, stepDone, blocks: blocks.map(projectBlock),
  } });
}

export function encodeRecord(record: NotebookRecord): Uint8Array {
  const bytes = new TextEncoder().encode(JSON.stringify(validated(record)));
  if (bytes.length > MAX_RECORD_BYTES) throw Error('Notebook record too large');
  return bytes;
}

export function decodeRecord(bytes: Uint8Array): NotebookRecord {
  if (bytes.length > MAX_RECORD_BYTES) throw Error('Notebook record too large');
  try {
    return validated(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } catch {
    throw Error('Unsupported or invalid notebook record');
  }
}
