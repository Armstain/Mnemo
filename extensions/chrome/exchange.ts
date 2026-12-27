import { Drive } from '../../packages/sync-core/drive';
import { fileName, type Random, seal, verify } from '../../packages/sync-core/probe';

interface Stash {
  get(key: string): Promise<Record<string, unknown>>;
  set(value: Record<string, string>): Promise<void>;
  remove(key: string): Promise<void>;
}

export async function answerDrive(drive: Drive, code: string, storage: Stash, random: Random) {
  const phone = await drive.read(code);
  if (!phone) throw Error('No phone message. Check the code, Google account and project. Nothing was uploaded.');
  const key = fileName(code, 'chrome');
  const draft = (await storage.get(key))[key];
  // Stage ciphertext before starting the upload. A restarted worker can
  // reconcile the original reply without ever saving a code or access token.
  const reply = typeof draft === 'string' ? draft : seal(code, random, phone.packet);
  verify(code, reply, phone.packet);
  await storage.set({ [key]: reply });
  await drive.publish(code, reply, phone.packet);
  await storage.remove(key);
}
