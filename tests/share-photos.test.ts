import { expect, it, vi } from 'vitest';
import { copySharedPhotos } from '@/lib/shared';

it('retries only unreadable shared photos, preserving order and successful copies', async () => {
  const photos = [{ uri: 'a' }, { uri: 'b' }];
  const keep = vi.fn(async (src: string) => ({ kind: 'image' as const, width: 1, height: 1, src }));
  keep.mockRejectedValueOnce(new Error('unreadable'));
  const first = await copySharedPhotos(photos, [], keep);
  expect(first[0]).toBeUndefined();
  expect(first[1]?.src).toBe('b');
  const retry = await copySharedPhotos(photos, first, keep);
  expect(retry.map((copy) => copy?.src)).toEqual(['a', 'b']);
  expect(keep.mock.calls).toEqual([['a'], ['b'], ['a']]);
});
