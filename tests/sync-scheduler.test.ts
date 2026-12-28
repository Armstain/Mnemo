import { afterEach, expect, it, vi } from 'vitest';
import { scheduler } from '@/lib/sync/scheduler';

afterEach(() => { vi.useRealTimers(); });
it('debounces a burst, backs off offline and stops when the app sleeps', async () => {
  vi.useFakeTimers();
  const job = vi.fn(async () => 'retry');
  const sync = scheduler(job);
  sync.start();
  sync.edit();
  sync.edit();
  await vi.advanceTimersByTimeAsync(2999);
  expect(job).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(30000);
  expect(job).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(job).toHaveBeenCalledTimes(2);
  sync.stop();
  await vi.advanceTimersByTimeAsync(900000);
  expect(job).toHaveBeenCalledTimes(2);
  job.mockResolvedValue('account');
  sync.start();
  await vi.advanceTimersByTimeAsync(900000);
  expect(job).toHaveBeenCalledTimes(3);
});
