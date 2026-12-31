import { describe, expect, it } from 'vitest';
import { blocks } from '@/extensions/capture/rich';
import { MARKDOWN_LIMIT } from '@/lib/markdown-limit';

const line = (text: string) => blocks(text)[0].spans;

describe('note formatting in the browser extension', () => {
  it('reads the formatting Mnemo writes', () => {
    expect(blocks('## Plan\n**Key claim:** it *works*.\nSecond line\n\n- check table 3\n  - [x] done\n2. next\n> said\n---')).toEqual([
      { kind: 'heading', spans: [{ text: 'Plan' }] },
      { kind: 'text', spans: [{ text: 'Key claim:', bold: true }, { text: ' it ' }, { text: 'works', italic: true }, { text: '.\nSecond line' }] },
      { kind: 'item', mark: '•', depth: 0, spans: [{ text: 'check table 3' }] },
      { kind: 'item', mark: '✓', depth: 1, spans: [{ text: 'done' }] },
      { kind: 'item', mark: '2.', depth: 0, spans: [{ text: 'next' }] },
      { kind: 'quote', spans: [{ text: 'said' }] },
      { kind: 'rule', spans: [] },
    ]);
    expect(line('**bold *and* more**')).toEqual([
      { text: 'bold ', bold: true }, { text: 'and', bold: true, italic: true }, { text: ' more', bold: true }]);
    expect(blocks('```\n**raw**\n```')).toEqual([{ kind: 'code', spans: [{ text: '**raw**' }] }]);
    expect(line('বই **পড়ি**')).toEqual([{ text: 'বই ' }, { text: 'পড়ি', bold: true }]);
  });

  it('leaves ordinary symbols alone', () => {
    for (const text of ['snake_case_name', '2 * 3 * 4', 'a ** b', 'x < y > z', '<b>no</b><img src=x onerror=alert(1)>', '#tag', '-5 degrees']) {
      expect(blocks(text)).toEqual([{ kind: 'text', spans: [{ text }] }]);
    }
    expect(line('not \\*this\\*').map(s => s.text).join('')).toBe('not *this*');
  });

  it('links web addresses only', () => {
    expect(line('[read](https://example.org/a) or https://example.org/b.')).toEqual([
      { text: 'read', href: 'https://example.org/a' }, { text: ' or ' },
      { text: 'https://example.org/b', href: 'https://example.org/b' }, { text: '.' }]);
    for (const text of ['[x](javascript:alert(1))', '[x](data:text/html,hi)', '![x](file:///etc/passwd)']) {
      expect(blocks(text).flatMap(b => b.spans).some(s => s.href)).toBe(false);
    }
  });

  it('stays quick on hostile text and keeps every character of long text', () => {
    const began = performance.now();
    for (const unit of ['*', '**', '**a ', '*a ', '_a ', '__', '[', '[a](', '[a](https://', '`', '~~a', '**a*', 'https://a', '. ', '> ', '- ', '\\', '.*']) {
      blocks(unit.repeat(Math.floor(MARKDOWN_LIMIT / unit.length)));
    }
    blocks('https://a' + '.'.repeat(MARKDOWN_LIMIT - 20));
    blocks('**' + 'a*'.repeat(MARKDOWN_LIMIT / 2 - 10));
    blocks('*a' + ' '.repeat(MARKDOWN_LIMIT - 20) + '*');
    expect(performance.now() - began).toBeLessThan(2000);
    const long = '**a** '.repeat(MARKDOWN_LIMIT);
    expect(blocks(long)).toEqual([{ kind: 'text', spans: [{ text: long }] }]);
  });
});
