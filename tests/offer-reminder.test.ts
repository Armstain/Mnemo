import { beforeEach, it, expect, vi } from 'vitest';
import { offerReminder } from '@/lib/offer-reminder';
import { confirmAction } from '@/utils/confirm';
import { emitReminderSet } from '@/lib/filing';
import type { MnemoItem } from '@/types/mnemo';

vi.mock('@/utils/confirm', () => ({ confirmAction: vi.fn() }));
vi.mock('@/lib/filing', () => ({ emitReminderSet: vi.fn() }));
beforeEach(() => vi.clearAllMocks());

const dueDate = Date.now() + 86400000;
it.each(['completed', 'archived'] as const)('asks before adding a reminder to a %s thread', (status) => {
  const thread = { id: 't', title: 'Study', status } as MnemoItem;
  const store = { updateItem: vi.fn(), getThread: () => thread };
  offerReminder(thread, { dueDate }, store, {});
  expect(confirmAction).toHaveBeenCalledOnce();
  expect(store.updateItem).not.toHaveBeenCalled();
  expect(emitReminderSet).not.toHaveBeenCalled();
  vi.mocked(confirmAction).mock.calls[0][0].onConfirm();
  expect(store.updateItem).toHaveBeenCalledWith('t', { status: 'active', completedAt: undefined, dueDate });
  expect(emitReminderSet).toHaveBeenCalledOnce();
});

it('keeps an existing open thread open without prompting', () => {
  const thread = { id: 't', status: 'active' } as MnemoItem;
  const store = { updateItem: vi.fn(), getThread: () => thread };
  offerReminder(thread, { dueDate }, store, {});
  expect(confirmAction).not.toHaveBeenCalled();
  expect(store.updateItem).toHaveBeenCalledWith('t', { dueDate });
});
