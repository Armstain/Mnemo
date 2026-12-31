import { fitsHistory, MAX_HISTORY_PACKETS } from './limits';
import { equalBytes } from '@noble/ciphers/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import type { Packet, Vault, Random } from './batch';
import { encryptedJournal, type Stored } from './checkpoint';
import type { IndexedSlot } from './indexeddb-slot';
import type { Checkpoint, Journal } from './replica';

// Body rows contain only the existing sealed sync packets. The encrypted
// index authenticates the order, IDs, digests, pending queue and cursor.
// A distinct device context prevents an older reader mistaking the index
// for a complete notebook. Export still writes the portable v1 checkpoint.
export function packetJournal(slot: IndexedSlot, vault: Vault, device: string,
  prefix: 'capture' | 'phone', random?: Random): Journal & { rewrite: Journal['replace'] } {
  const indexDevice = prefix + '/index/v2/' + device;
  let persisted: Packet[] = [];
  let digests: Packet[] = [];
  let revision = 0;
  let base: string | undefined;
  async function write(expected: number, next: Checkpoint, keep: number) {
    const added = next.packets.slice(keep);
    const index = digests.slice(0, keep).concat(added.map(p => ({ id: p.id, bytes: sha256(p.bytes) })));
    const journal = encryptedJournal({
      async load() { throw Error('Write-only index'); },
      swap: (prior, head) => slot.append(prior, head, {
        start: keep, bodies: added.map(p => p.bytes), ...(keep || !persisted.length ? {} : { fresh: true }),
      }),
    }, vault, indexDevice, random);
    await journal.replace(expected, { ...next, device: indexDevice, packets: index });
    revision = next.revision;
    persisted = next.packets;
    base = next.base;
    digests = index;
  }
  return {
    async read() {
      const { head, bodies } = await slot.snapshot();
      if (!head) return;
      const indexed = head.layout === 'indexed';
      const journal = encryptedJournal({
        async load() { return head; },
        async swap() { throw Error('Read-only snapshot'); },
      }, vault, indexed ? indexDevice : device);
      const data = await journal.read();
      if (!data || data.device !== (indexed ? indexDevice : device) ||
          data.packets.length > MAX_HISTORY_PACKETS || bodies.length !== (indexed ? data.packets.length : 0)) {
        throw Error('Incomplete packet history');
      }
      const packets = indexed ? data.packets.map(({ id, bytes }, i) => {
        const body = bodies[i];
        if (!(body instanceof Uint8Array) || !equalBytes(sha256(body), bytes)) throw Error('Damaged packet history');
        return { id, bytes: body };
      }) : data.packets;
      if (!fitsHistory(packets)) throw Error('Oversized packet history');
      revision = data.revision;
      base = data.base;
      persisted = indexed ? packets : [];
      digests = indexed ? data.packets : [];
      return { ...data, packets, device };
    },
    async replace(expected, next) {
      // A new baseline stands for the packets it leaves out.
      if (next.base && next.base !== base && next.packets.some(p => p.id === next.base)) return this.rewrite(expected, next);
      if (expected !== revision || next.device !== device || !fitsHistory(next.packets) ||
          next.packets.length < persisted.length || persisted.some((packet, i) => {
            const other = next.packets[i];
            // A fresh phone transaction has independently reopened the index.
            return packet !== other && (packet.id !== other.id || !equalBytes(packet.bytes, other.bytes));
          })) {
        throw Error('Expected an append-only packet journal');
      }
      // The first edit of a v1 notebook migrates its entire history in this
      // transaction. Future commits write only new bodies and the small index.
      await write(expected, next, persisted.length);
    },
    // Swaps the whole history for a shorter one, all or nothing. Without a
    // baseline this is only for a notebook with no other device: peers still
    // need the operations dropped here.
    async rewrite(expected, next) {
      if (expected !== revision || next.device !== device || !next.packets.length || !fitsHistory(next.packets)) {
        throw Error('Invalid journal rewrite');
      }
      await write(expected, next, 0);
    },
  };
}

export async function portableCheckpoint(vault: Vault, current: Checkpoint): Promise<Stored> {
  let stored: Stored | undefined;
  const journal = encryptedJournal({
    async load() { return undefined; },
    async swap(_, next) { stored = next; },
  }, vault, current.device);
  await journal.replace(current.revision - 1, current);
  if (!stored) throw Error('Missing export');
  return stored;
}
