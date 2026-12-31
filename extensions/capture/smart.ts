// The phone's own offline reader (lib/understand.ts): rules, not a model.
// Nothing leaves the browser. It names a note, files it and finds its lists
// the same way in both places, in English, Bangla and Banglish.
import { understand } from '../../lib/understand';

const american = () => globalThis.navigator?.language === 'en-US';

export function smart(note: string, now = Date.now()) {
  const read = understand(note, { now, monthFirst: american() });
  const rest = read.text.split('\n').filter(line => line.trim());
  // Only a list, with or without its heading, becomes a checklist. Bullets
  // inside pasted text stay exactly where the author put them.
  const listed = read.text === note.trim() || rest.length < 2 && note.trim().startsWith(rest[0]?.trim() ?? '');
  return {
    title: read.title,
    category: read.category,
    tags: read.tags,
    // What is left once "- milk" lines have become a checklist.
    text: listed ? read.text.trim() : note.trim(),
    items: (listed ? read.checklist : []).map(({ text, checked }) => ({ text, checked })),
    links: read.links,
    // A step with a time belongs to a reminder, and only the phone has those.
    // The words, time included, stay in the note.
    nextStep: read.due === undefined ? read.nextStep : undefined,
  };
}

/** What a note would be called if saved now. */
export const smartTitle = (note: string) => note.trim() ? smart(note).title : '';
