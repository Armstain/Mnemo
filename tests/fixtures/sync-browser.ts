import { captureJournal } from '../../extensions/capture/journal';
import { FakeProvider } from '../../packages/sync-core/fake-provider';
import { indexedDBSlot } from '../../packages/sync-core/indexeddb-slot';
import { Replica } from '../../packages/sync-core/replica';

import { recoverVault, type Envelope } from '../../packages/sync-core/vault';

export type BrowserInput = (
  | { vault: { id: string; epoch: number; key: number[] } }
  | { header: Envelope; account: string; code: string }
) & {
  packets: { id: string; bytes: number[] }[];
};

export async function exchange(input: BrowserInput & { restart: boolean }) {
  const vault = 'vault' in input ? { ...input.vault, key: Uint8Array.from(input.vault.key) }
    : recoverVault(input.header, input.account, input.code);
  const server = new FakeProvider({ id: vault.id, epoch: vault.epoch });
  for (const p of input.packets) server.deliver({ id: p.id, bytes: Uint8Array.from(p.bytes) });
  const slot = await indexedDBSlot('slot');
  try {
    const replica = await Replica.open(vault, 'browser', captureJournal(slot, vault, 'browser'));
    if (input.restart) {
      if (replica.pending !== 1) throw Error('Missing pending save after browser restart');
      await replica.sync(server);
      if (replica.pending) throw Error('Unconfirmed changes');
      return { packets: server.attempts.map(p => ({ id: p.id, bytes: [...p.bytes] })), view: replica.view() };
    }
    await replica.sync(server);
    const thread = replica.view().records.find(r => r.entity === 'thread');
    if (thread?.entity !== 'thread' || thread.data.title !== 'Private reading list') throw Error('Missing seed');
    server.offline = true;
    thread.data.nextStep = 'Read chapter two';
    await replica.save([{ kind: 'put', record: thread }, { kind: 'put', record: {
      entity: 'entry', version: 1, data: { id: 'browser-quote', threadId: thread.data.id,
        source: 'share', createdAt: 2, updatedAt: 2, blocks: [{ id: 'quote', kind: 'text', markdown: 'বই পড়ি' }] },
    } }]);
    const { head, bodies } = await slot.snapshot();
    if (head?.layout !== 'indexed' || bodies.length !== 2) throw Error('Missing encrypted rows');
    for (const data of [head.bytes, ...bodies]) {
      const text = new TextDecoder().decode(data);
      if (['Read chapter two', 'বই পড়ি', 'Private reading list'].some(value => text.includes(value))) {
        throw Error('Plaintext in IndexedDB');
      }
    }
    if (replica.pending !== 1 || server.attempts.length) throw Error('Unexpected offline queue');
  } finally { slot.close(); }
}
