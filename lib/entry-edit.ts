import { generateId } from '@/lib/ids';
import { readMeasures, type KnownMetric } from '@/lib/understand';
import type { Block } from '@/types/mnemo';

/** Materialize the text and any still-typed rows together, without mutating the live entry. */
export function entryEdit(original: Block[], text: string, row: string, amount: string, known: KnownMetric[]): { blocks: Block[] } | { error: string } {
  const blocks = original.filter((b): boolean => b.kind !== 'text');
  if (text.trim()) blocks.unshift({ kind: 'text', markdown: text.trim() });
  if (row.trim()) {
    const item = { id: generateId(), text: row.trim(), checked: false };
    const list = blocks.find((b) => b.kind === 'checklist');
    if (list) blocks[blocks.indexOf(list)] = { ...list, items: [...list.items, item] };
    else blocks.push({ kind: 'checklist', items: [item] });
  }
  if (amount.trim()) {
    const values = readMeasures(amount, known);
    if (!values.length) return { error: 'Add a number with a unit or clear the number field.' };
    const measures = blocks.find((b) => b.kind === 'measures');
    if (measures) blocks[blocks.indexOf(measures)] = { ...measures, items: [...measures.items, ...values] };
    else blocks.push({ kind: 'measures', items: values });
  }
  if (!blocks.length) return { error: 'Add something to save this entry, or cancel to keep the original.' };
  return { blocks };
}
