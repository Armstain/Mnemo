import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import { drawsAsMarkdown, MARKDOWN_LIMIT, noteMarkdown } from '@/lib/markdown';

const types = (text: string) => noteMarkdown.parse(text, {}).flatMap(t => [t.type, ...(t.children ?? []).map(c => c.type)]);

it('never loads an image named in a note, and keeps it reachable as a link', () => {
  for (const text of ['![pixel](https://example.com/a.png)', '![x][ref]\n\n[ref]: https://example.com/a.png', '[![x](https://example.com/a.png)](https://example.com)']) {
    expect(types(text)).not.toContain('image');
    expect(types(text)).toContain('link_open');
  }
  expect(types('<img src="https://example.com/a.png">')).not.toContain('html_block');
  expect(types('[tap](javascript:alert(1))')).not.toContain('link_open');
});

it('still reads the formatting notes use', () => {
  expect(types('# Plan\n\n- **buy** _milk_\n- `code`\n\n> said')).toEqual(expect.arrayContaining(
    ['heading_open', 'bullet_list_open', 'strong_open', 'em_open', 'code_inline', 'blockquote_open']));
  expect(noteMarkdown.renderInline('"বই" -- done')).toBe('“বই” – done');
});

it('reads the largest synced block of hostile text without freezing', () => {
  for (const part of ['"a" ', `"a' `, "a' ", '[a](', '[a]: b\n', '![[]()', '[', '<']) {
    const start = performance.now();
    noteMarkdown.parse(part.repeat(256 * 1024 / part.length), {});
    // Milliseconds when linear. The unpatched parser needed more than twelve seconds.
    expect(performance.now() - start, part).toBeLessThan(4000);
  }
  const depth = noteMarkdown.parse('>'.repeat(5000) + 'a', {}).reduce((max, t) => Math.max(max, t.level), 0);
  expect(depth).toBeLessThanOrEqual(20);
});

it('draws only text a phone can lay out, with the one patched parser', () => {
  expect(drawsAsMarkdown('a'.repeat(MARKDOWN_LIMIT))).toBe(true);
  expect(drawsAsMarkdown('a'.repeat(MARKDOWN_LIMIT + 1))).toBe(false);
  // The display component must not bring back its own older copy.
  const own = createRequire(createRequire(import.meta.url).resolve('react-native-markdown-display/package.json'));
  const { version } = JSON.parse(readFileSync(own.resolve('markdown-it/package.json').toString(), 'utf8'));
  expect(own.resolve('markdown-it')).toBe(createRequire(import.meta.url).resolve('markdown-it'));
  expect(version.split('.').map(Number)[0]).toBeGreaterThanOrEqual(14);
});
