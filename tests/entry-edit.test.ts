import { expect, it } from 'vitest';
import { entryEdit } from '@/lib/entry-edit';
import type { Block } from '@/types/mnemo';

it('saves a pending checklist row alongside edited text without modifying the original', () => {
  const blocks: Block[] = [
    { kind: 'text', markdown: 'before' },
    { kind: 'checklist', items: [{ id: 'one', text: 'First', checked: true }] },
  ];
  const result = entryEdit(blocks, 'after', ' Bring ID card ', '', []);
  expect(result).toMatchObject({ blocks: [
    { kind: 'text', markdown: 'after' },
    { kind: 'checklist', items: [{ text: 'First', checked: true }, { text: 'Bring ID card', checked: false }] },
  ] });
  expect(blocks[0]).toMatchObject({ markdown: 'before' });
  expect(blocks[1]).toMatchObject({ items: [{ text: 'First' }] });
});

it('accepts pending rows on a new list and pending measurements together', () => {
  expect(entryEdit([], '', 'Tape', 'lunch 250 taka', [])).toMatchObject({ blocks: [
    { kind: 'checklist', items: [{ text: 'Tape' }] },
    { kind: 'measures', items: [{ value: 250 }] },
  ] });
});

it('keeps the editor open on invalid amounts and empty entries', () => {
  expect(entryEdit([], 'keep', '', 'not a number', [])).toHaveProperty('error');
  expect(entryEdit([], ' ', '', '', [])).toHaveProperty('error');
});
