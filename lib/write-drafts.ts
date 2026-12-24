import type { PlacePick } from '@/components/PlaceChoice';
import type { ImageBlock } from '@/lib/images';
import type { Category, ChecklistItem } from '@/types/mnemo';
import { readDraft, writeDraft } from '@/lib/db';

export interface WriteDraft {
  text: string;
  title: string;
  checklistItems: ChecklistItem[];
  pendingItem: string;
  photos: ImageBlock[];
  category: Category;
  nextStep: string;
  whereLeftOff: string;
  dueDate?: number;
  place?: PlacePick;
  focusId?: string;
  separate: boolean;
}

export function hasDraft(d: WriteDraft) {
  return !!(d.title.trim() || d.text.trim() || d.checklistItems.length || d.pendingItem.trim() ||
    d.photos.length || d.nextStep.trim() || d.whereLeftOff.trim() || d.dueDate || d.place);
}

// Serialize writes and close/reopen reads. A slow autosave must never
// resurrect a draft after Save, Discard, or a newer edit.
let pending = Promise.resolve();

export function storeDraft(key: string, draft: WriteDraft | null) {
  const next = pending.then(() => writeDraft(key, draft && hasDraft(draft) ? JSON.stringify(draft) : null));
  pending = next.catch(() => {});
  return next;
}

export async function loadDraft(key: string): Promise<WriteDraft | null> {
  await pending;
  const raw = await readDraft(key);
  return raw ? JSON.parse(raw) : null;
}
