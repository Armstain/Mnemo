import MarkdownIt from 'markdown-it';

// Note text can come from a web page, another app or a paired browser. Decrypting
// it proves who sent it, not that it is harmless, so it is parsed as untrusted:
// - an image in it stays a link, because loading it would tell its server that
//   the note was opened, when, and from which address;
// - deep nesting stops at a depth a phone can lay out;
// - very long text is shown as written (see `drawsAsMarkdown`).
// HTML stays off. The parser version is pinned in package.json: before 14.3.3, 256 KB
// of quotes or brackets, which one synced block may hold, froze it for many seconds.
export const noteMarkdown = new MarkdownIt({ typographer: true }).disable('image');
// Read by the parser on every block; missing from the published option types.
Object.assign(noteMarkdown.options, { maxNesting: 20 });

/** Every bold word or link is its own view, so longer text than this is shown plain. */
export const MARKDOWN_LIMIT = 32 * 1024;

export function drawsAsMarkdown(text: string): boolean {
  return text.length <= MARKDOWN_LIMIT;
}
