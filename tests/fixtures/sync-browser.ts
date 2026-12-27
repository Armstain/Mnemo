import { encryptedJournal } from '../../packages/sync-core/checkpoint';
import { FakeProvider } from '../../packages/sync-core/fake-provider';
import { indexedDBSlot } from '../../packages/sync-core/indexeddb-slot';
import { Replica } from '../../packages/sync-core/replica';

interface Input {
  vault: { id: string; epoch: number; key: number[] };
  packets: { id: string; bytes: number[] }[];
  restart: boolean;
}

export async function exchange(input: Input) {
  const vault = { ...input.vault, key: Uint8Array.from(input.vault.key) };
  const server = new FakeProvider({ id: vault.id, epoch: vault.epoch });
  for (const p of input.packets) server.deliver({ id: p.id, bytes: Uint8Array.from(p.bytes) });
  const slot = await indexedDBSlot('slot');
  try {
    const replica = await Replica.open(vault, 'browser', encryptedJournal(slot, vault, 'browser'));
    if (input.restart) {
      if (replica.pending !== 1) throw Error('Missing pending save after browser restart');
      await replica.sync(server);
      if (replica.pending) throw Error('Unconfirmed changes');
      return { packets: server.attempts.map(p => ({ id: p.id, bytes: [...p.bytes] })), view: replica.view() };
    }
    await replica.sync(server);
    const thread = replica.view().records[0];
    if (thread.entity !== 'thread' || thread.data.title !== 'Private reading list') throw Error('Missing seed');
    server.offline = true;
    thread.data.nextStep = 'Read chapter two';
    await replica.save([{ kind: 'put', record: thread }, { kind: 'put', record: {
      entity: 'entry', version: 1, data: { id: 'browser-quote', threadId: thread.data.id,
        source: 'share', createdAt: 2, updatedAt: 2, blocks: [{ id: 'quote', kind: 'text', markdown: 'বই পড়ি' }] },
    } }]);
    const stored = (await slot.load())!;
    if (new TextDecoder().decode(stored.bytes).includes('Read chapter two')) throw Error('Plaintext in IndexedDB');
    if (replica.pending !== 1 || server.attempts.length) throw Error('Unexpected offline queue');
  } finally { slot.close(); }
}
