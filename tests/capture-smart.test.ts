import { expect, it } from 'vitest';
import { capture, pageLink, recentCopy } from '@/extensions/capture/notebook';
import { Replica, type Checkpoint } from '@/packages/sync-core/replica';
import { randomId } from '@/packages/sync-core/batch';
import { randomBytes } from '@noble/ciphers/utils.js';

const now = Date.UTC(2026, 5, 1, 8);
function save(note: string, more = {}) {
  const [thread, entry] = capture({ parent: '', title: '', url: '', note, ...more }, now).edits as any[];
  return { ...thread.record.data, blocks: entry.record.data.blocks };
}

it('names a note from what it says, not its first characters', () => {
  expect(save('I need to buy a birthday gift for Rumi. She likes tea and old maps.').title).toBe('Buy a birthday gift for Rumi');
  expect(save('Thesis: compare the Dhaka stations before the review').title).toBe('Thesis');
  expect(save('মিটিং এর প্রেজেন্টেশন বানাতে হবে')).toMatchObject({ category: 'work' });
  // A name someone typed, or the page's own, always wins.
  expect(save('I need to buy a gift', { title: 'Mine' }).title).toBe('Mine');
  expect(save('I need to buy a gift', { category: 'ideas' }).category).toBe('ideas');
});

it('turns written lists into checklists and keeps the rest', () => {
  const list = save('Groceries\n- milk\n- [x] eggs\n- bread');
  expect(list).toMatchObject({ title: 'Groceries', category: 'shopping' });
  expect(list.blocks[0]).toMatchObject({ kind: 'text', markdown: 'Groceries' });
  expect(list.blocks[1].items.map((i: any) => [i.text, i.checked])).toEqual([['milk', false], ['eggs', true], ['bread', false]]);
});

it('leaves bullets inside pasted text where they were', () => {
  const pasted = '## Plan\nTwo ideas:\n- first\n- second\nThen decide.';
  expect(save(pasted).blocks).toEqual([expect.objectContaining({ kind: 'text', markdown: pasted })]);
  const after = 'Intro\n- first\n- second\n\nOutro';
  expect(save(after).blocks[0].markdown).toBe(after);
});

it('saves a pasted address as a link and keeps unsafe ones as words', () => {
  expect(save('https://example.org/a')).toMatchObject({ title: 'example.org', blocks: [{ kind: 'link', url: 'https://example.org/a' }] });
  expect(save('Read https://example.org/a tonight').blocks.map((b: any) => b.kind)).toEqual(['text', 'link']);
  const odd = save('javascript:alert(1) is not a link');
  expect(odd.blocks).toHaveLength(1);
  expect(odd.blocks[0]).toMatchObject({ kind: 'text', markdown: 'javascript:alert(1) is not a link' });
});

it('never loses a time, because only the phone can remind', () => {
  const timed = save('Call amma tomorrow at 7:30pm');
  expect(timed.nextStep).toBeUndefined();
  expect(timed.blocks[0].markdown).toBe('Call amma tomorrow at 7:30pm');
});

it('still recognizes the same note saved twice', async () => {
  let state: Checkpoint | undefined;
  const book = await Replica.open({ id: randomId(), epoch: 1, key: randomBytes(32) }, randomId(),
    { async read() { return state; }, async replace(_, next) { state = next; } });
  const input = { parent: '', title: '', url: '', note: 'I need to email Sam. #work\n- one\n- two' };
  const first = capture(input, now);
  await book.save(first.edits);
  expect(recentCopy(book, capture(input, now + 1000).edits, now + 1000)).toBe(first.id);
  const other = capture({ ...input, note: input.note + '\n- three' }, now + 1000);
  expect(recentCopy(book, other.edits, now + 1000)).toBeUndefined();
});

it('keeps the part of an address that says which page it is', () => {
  for (const same of ['https://www.youtube.com/watch?v=abc&t=42', 'https://news.ycombinator.com/item?id=1',
    'https://shop.test/list?page=2&q=red%20shoes', 'https://app.test/#/notes/7', 'https://example.org/a']) expect(pageLink(same)).toBe(same);
});

it('drops trackers, sign-in secrets and positions from a saved page', () => {
  expect(pageLink('https://a.test/p?utm_source=x&id=1&fbclid=2&gclid=3#part')).toBe('https://a.test/p?id=1');
  expect(pageLink('https://a.test/p?access_token=x&session_id=y&sig=z')).toBe('https://a.test/p');
  expect(pageLink('https://a.test/back?code=x&state=y')).toBe('https://a.test/back');
  expect(pageLink('https://a.test/course?code=CSE101')).toBe('https://a.test/course?code=CSE101');
  expect(pageLink('https://a.test/#access_token=secret')).toBe('https://a.test/');
  expect(pageLink('https://a.test/#/back?token=secret')).toBe('https://a.test/');
  expect(() => pageLink('https://me:secret@a.test/')).toThrow();
});
