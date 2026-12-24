import { isOpenStatus, type MnemoItem } from '@/types/mnemo';
import type { CaptureStore } from '@/types/store';
import type { ReminderState } from '@/lib/capture';
import { emitReminderSet } from '@/lib/filing';
import { confirmAction } from '@/utils/confirm';
import { formatReminder } from '@/lib/when';

/** The entry has been saved. Declining must not attach a dormant reminder to it. */
export function offerReminder(
  thread: MnemoItem,
  updates: Partial<MnemoItem>,
  store: Pick<CaptureStore, 'getThread' | 'updateItem'>,
  before: ReminderState,
) {
  if (!Object.keys(updates).length) return;
  const apply = (reopen: boolean) => {
    const current = store.getThread(thread.id);
    if (!current || current.status !== thread.status) return;
    store.updateItem(thread.id, reopen ? { ...updates, status: 'active', completedAt: undefined } : updates);
    if (updates.dueDate) emitReminderSet({ threadId: thread.id, at: updates.dueDate, before });
  };
  if (isOpenStatus(thread.status)) return apply(false);
  const when = updates.dueDate ? ' for ' + formatReminder(updates.dueDate) : '';
  confirmAction({
    title: 'Reopen this thread?',
    message: `“${thread.title}” is ${thread.status === 'archived' ? 'archived' : 'done'}. Reopen it to set a reminder${when}. Your note is kept either way.`,
    confirmLabel: 'Reopen and set reminder',
    cancelLabel: 'Save without reminder',
    onConfirm: () => apply(true),
  });
}
