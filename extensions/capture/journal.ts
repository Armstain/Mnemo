import type { Vault } from '../../packages/sync-core/batch';
import type { IndexedSlot } from '../../packages/sync-core/indexeddb-slot';
import { packetJournal } from '../../packages/sync-core/packet-journal';

export { portableCheckpoint } from '../../packages/sync-core/packet-journal';
export function captureJournal(slot: IndexedSlot, vault: Vault, device: string) {
  return packetJournal(slot, vault, device, 'capture');
}
