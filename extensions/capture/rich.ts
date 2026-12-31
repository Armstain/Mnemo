import { MARKDOWN_LIMIT } from '../../lib/markdown-limit';

export type Span = { text: string; bold?: true; italic?: true; strike?: true; code?: true; href?: string };
export type Block = { kind: 'text' | 'heading' | 'item' | 'quote' | 'code' | 'rule'; spans: Span[]; mark?: string; depth?: number };
type Style = Omit<Span, 'text'>;

// The formatting Mnemo writes, as plain data. Note text is untrusted, so the
// page builds its own elements from this and never parses HTML. Every
// alternative stops at its own delimiter, which keeps matching linear.
const inline = new RegExp([
  /\\([\\`*_{}[\]()#+.!~>-])/,
  /`([^`\n]+)`/,
  /\[([^[\]\n]+)\]\((https?:\/\/[^\s()<>]+)\)/,
  /(https?:\/\/[^\s<>]+)/,
  /\*\*((?:[^*]|\*(?!\*))+)\*\*/,
  /__([^_]+)__/,
  /~~([^~]+)~~/,
  /\*([^\s*](?:[^*]*[^\s*])?)\*/,
  /(?<![\p{L}\p{N}_])_([^\s_](?:[^_]*[^\s_])?)_(?![\p{L}\p{N}_])/u,
].map(part => part.source).join('|'), 'gu');

function spans(text: string, style: Style = {}, depth = 0): Span[] {
  const out: Span[] = [];
  const add = (value: string, extra: Style = {}) => { if (value) out.push({ text: value, ...style, ...extra }); };
  let from = 0;
  for (const match of text.matchAll(inline)) {
    const [whole, escaped, code, label, target, bare, bold, bold2, strike, italic, italic2] = match;
    add(text.slice(from, match.index));
    from = match.index + whole.length;
    const nest = (value: string, extra: Style) => {
      if (depth < 3) out.push(...spans(value, { ...style, ...extra }, depth + 1));
      else add(value, extra);
    };
    if (escaped) add(escaped);
    else if (code) add(code, { code: true });
    else if (label) nest(label, { href: target });
    else if (bare) {
      // A sentence can end right after its link.
      let end = bare.length;
      while (end && '.,;:!?)]}\'"*_~'.includes(bare[end - 1])) end--;
      add(bare.slice(0, end), style.href ? {} : { href: bare.slice(0, end) });
      add(bare.slice(end));
    } else if (bold ?? bold2) nest((bold ?? bold2)!, { bold: true });
    else if (strike) nest(strike, { strike: true });
    else nest((italic ?? italic2)!, { italic: true });
  }
  add(text.slice(from));
  return out;
}

export function blocks(text: string): Block[] {
  if (text.length > MARKDOWN_LIMIT) return [{ kind: 'text', spans: [{ text }] }];
  const out: Block[] = [];
  let lines: string[] = [];
  let fence: string[] | undefined;
  const flush = () => {
    const value = lines.join('\n').trim();
    if (value) out.push({ kind: 'text', spans: spans(value) });
    lines = [];
  };
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) {
      flush();
      if (fence) out.push({ kind: 'code', spans: [{ text: fence.join('\n') }] });
      fence = fence ? undefined : [];
      continue;
    }
    if (fence) { fence.push(line); continue; }
    const heading = /^#{1,6} +(.+)$/.exec(line);
    const item = /^( {0,12})(?:[-*+•]|(\d{1,4})[.)]) +(?:\[([ xX])\] +)?(.*)$/.exec(line);
    const quote = /^> ?(.*)$/.exec(line);
    if (/^(?:-{3,}|\*{3,}|_{3,}) *$/.test(line)) { flush(); out.push({ kind: 'rule', spans: [] }); }
    else if (heading) { flush(); out.push({ kind: 'heading', spans: spans(heading[1]) }); }
    else if (item) {
      flush();
      const [, space, number, box, body] = item;
      out.push({ kind: 'item', depth: Math.min(space.length >> 1, 3),
        mark: box ? box === ' ' ? '○' : '✓' : number ? number + '.' : '•', spans: spans(body) });
    } else if (quote) { flush(); out.push({ kind: 'quote', spans: spans(quote[1]) }); }
    else if (!line.trim()) flush();
    else lines.push(line);
  }
  flush();
  if (fence?.length) out.push({ kind: 'code', spans: [{ text: fence.join('\n') }] });
  return out;
}
