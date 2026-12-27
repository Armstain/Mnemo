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

// Draft and notebook access share the same SQLite queue, including
// immediate reopen and draft consumption in the capture transaction.
export function storeDraft(key: string, draft: WriteDraft | null) {
  return writeDraft(key, draft && hasDraft(draft) ? JSON.stringify(draft) : null);
}

export async function loadDraft(key: string): Promise<WriteDraft | null> {
  const raw = await readDraft(key);
  return raw ? JSON.parse(raw) : null;
}
