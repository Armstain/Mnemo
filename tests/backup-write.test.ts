import { expect, it, vi } from 'vitest';
import type { Directory } from 'expo-file-system';
import { writeVerifiedBackup } from '@/lib/auto-backup';

vi.mock('expo-file-system', () => ({}));
vi.mock('expo-crypto', () => ({}));
vi.mock('@/lib/errors', () => ({}));
vi.mock('@/lib/images', () => ({}));
vi.mock('@/lib/storage', () => ({ readJson: async () => null }));

it('requires a byte-for-byte readback before accepting a backup file', async () => {
  const file = { write: vi.fn(), text: vi.fn().mockResolvedValue('sealed'), delete: vi.fn() };
  const folder = { createFile: vi.fn(() => file) } as unknown as Directory;
  await writeVerifiedBackup(folder, 'notes.mnemo', 'sealed');
  expect(file.write).toHaveBeenCalledWith('sealed');
  expect(file.text).toHaveBeenCalledOnce();
  expect(file.delete).not.toHaveBeenCalled();
  file.text.mockResolvedValue('sea');
  await expect(writeVerifiedBackup(folder, 'other.mnemo', 'sealed')).rejects.toThrow('completely');
  expect(file.delete).toHaveBeenCalledOnce();
});
