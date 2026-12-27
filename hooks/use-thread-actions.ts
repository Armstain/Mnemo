import { confirmAction } from '@/utils/confirm';
import { useCallback } from 'react';

import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { useUndoToast } from '@/hooks/use-undo-toast';
import { DAY_MS } from '@/utils/time';
import { STILL_ON_IT_DAYS } from '@/lib/review';
import type { MnemoItem } from '@/types/mnemo';

export function useDeleteThread() {
  const { deleteItem, getEntries } = useMnemoStore();
  const { showToast } = useUndoToast();
  return useCallback(
    (item: Pick<MnemoItem, 'id' | 'title'>, onDeleted?: () => void) => {
      const count = getEntries(item.id).length;
      const remove = async () => {
        try {
          await deleteItem(item.id);
        } catch {
          showToast({ message: 'Couldn’t delete this thread. Please try again.' });
          return;
        }
        onDeleted?.();
      };
      if (count <= 1) return remove();
      confirmAction({
        title: 'Delete thread?',
        message: `All ${count} entries in "${item.title}" will be deleted.`,
        confirmLabel: 'Delete',
        onConfirm: remove,
      });
    },
    [deleteItem, getEntries, showToast],
  );
}

export function useQuietActions(): {
  stillOnIt: (item: MnemoItem) => void;
  pause: (item: MnemoItem) => void;
} {
  const { updateItem, restoreItem } = useMnemoStore();
  const { showUndoToast } = useUndoToast();
  return {
    stillOnIt: (item) => {
      updateItem(item.id, { quietUntil: Date.now() + STILL_ON_IT_DAYS * DAY_MS }, { touch: false });
      showUndoToast(`Won't ask about it for a month`, () => restoreItem(item));
    },
    pause: (item) => {
      updateItem(item.id, { status: 'paused' });
      showUndoToast(`Paused ${item.title}`, () => restoreItem(item));
    },
  };
}
