import { packetJournal } from '@/packages/sync-core/packet-journal';
import { browserBundle } from './fixtures/browser-roundtrip';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { encryptedJournal } from '@/packages/sync-core/checkpoint';
import { FakeProvider, MemoryJournal } from '@/packages/sync-core/fake-provider';
import { Replica, type Edit } from '@/packages/sync-core/replica';
import { phoneSlot, sqliteSlot } from '@/packages/sync-core/sqlite-slot';

const scope = { id: 'lab', epoch: 1 };
const vault = { ...scope, key: crypto.getRandomValues(new Uint8Array(32)) };
const seed: Edit = { kind: 'put', record: { version: 1, entity: 'thread', data: {
  id: 'private-thread', title: 'Private reading list', category: 'study', status: 'active',
  tags: [], createdAt: 1, updatedAt: 1,
} } };
const directories: string[] = [];
const connections = new Set<DatabaseSync>();
afterEach(() => {
  for (const db of connections) db.close();
  connections.clear();
  for (const dir of directories.splice(0)) rmSync(dir, { force: true, recursive: true });
});

function temporary() {
  const dir = mkdtempSync(join(tmpdir(), 'mnemo-test-'));
  directories.push(dir);
  return dir;
}

async function connect(dir: string) {
  const db = new DatabaseSync(join(dir, 'pilot.sqlite'));
  connections.add(db);
  const slot = await sqliteSlot({
    execAsync: async sql => db.exec(sql),
    getFirstAsync: async <T>(sql: string, ...args: string[]) =>
      (db.prepare(sql).get(...args) as T | undefined) ?? null,
    runAsync: async (sql, ...args) => ({ changes: Number(db.prepare(sql).run(...args).changes) }),
  }, 'slot');
  const journal = encryptedJournal(slot, vault, 'phone');
  return {
    slot, journal, open: () => Replica.open(vault, 'phone', journal),
    close: () => { db.close(); connections.delete(db); },
  };
}

it('recovers an offline SQLite save after reopening and rejects a second stale writer', async () => {
  const dir = temporary();
  const first = await connect(dir);
  const a = await first.open();
  const other = await (await connect(dir)).open();
  await a.save([seed]);
  await expect(other.save([seed])).rejects.toThrow('Stale journal');
  const bytes = Buffer.from((await first.slot.load())!.bytes);
  for (const marker of ['Private reading list', 'private-thread', (await first.journal.read())!.pending[0]]) {
    expect(bytes.includes(marker)).toBe(false);
  }
  first.close();
  const reopened = await (await connect(dir)).open();
  expect(reopened.view()).toEqual(a.view());
  expect(reopened.pending).toBe(1);
  await reopened.sync(new FakeProvider(scope));
  expect((await (await connect(dir)).open()).pending).toBe(0);
});

it('refuses a damaged journal or different vault, device, epoch or revision without resetting storage', async () => {
  const { slot, open } = await connect(temporary());
  await (await open()).save([seed]);
  const stored = (await slot.load())!;
  for (const [v, device] of [[vault, 'other'], [{ ...vault, epoch: 2 }, 'phone'],
    [{ ...vault, id: 'different' }, 'phone'], [{ ...vault, key: new Uint8Array(32) }, 'phone']] as const) {
    await expect(encryptedJournal(slot, v, device).read()).rejects.toThrow('unlock');
  }
  expect(await slot.load()).toEqual(stored);
  await slot.swap(stored.revision, { ...stored, revision: stored.revision + 1 });
  await expect(open()).rejects.toThrow('unlock');
  stored.bytes[27] ^= 1;
  await slot.swap(stored.revision + 1, stored);
  await expect(open()).rejects.toThrow('unlock');
  expect(await slot.load()).toEqual(stored);
});

it('persists a held transaction and cursor together, then applies the missing prefix exactly once', async () => {
  const sender = await Replica.open(vault, 'browser', new MemoryJournal());
  await sender.save([seed]);
  await sender.save([{ kind: 'delete', entity: 'thread', id: 'private-thread' }]);
  const origin = new FakeProvider(scope);
  await sender.sync(origin);
  const [first, second] = origin.packets();
  const network = new FakeProvider(scope);
  network.deliver(second);
  const dir = temporary();
  const before = await connect(dir);
  await (await before.open()).sync(network);
  before.close();
  const after = await connect(dir);
  expect((await after.journal.read())!.cursor).toBe('1/1');
  const phone = await after.open();
  expect(phone.view().waiting).toEqual([second.id]);
  network.deliver(first, second);
  await phone.sync(network);
  expect(phone.view()).toEqual(sender.view());
  expect(network.attempts).toHaveLength(0);
});

if (process.env.CHROMIUM) {
  it('exchanges encrypted edits between SQLite and IndexedDB across process restarts', async () => {
    const browser = await browserBundle();
    const dir = temporary();
    const phone = await connect(dir);
    const server = new FakeProvider(scope);
    const a = await phone.open();
    await a.save([seed]);
    await a.sync(server);
    phone.close();
    const result = browser({
      vault: { ...vault, key: [...vault.key] }, packets: server.packets().map(p => ({ id: p.id, bytes: [...p.bytes] })),
    });
    expect(result.packets).toHaveLength(1);
    server.deliver(...result.packets);
    const reopened = await (await connect(dir)).open();
    await reopened.sync(server);
    expect(reopened.view()).toEqual(result.view);
    expect(reopened.view().records).toHaveLength(2);
    expect(reopened.view().records[0].data).toMatchObject({ blocks: [{ markdown: 'বই পড়ি' }] });
    expect(reopened.view().records[1].data).toMatchObject({ nextStep: 'Read chapter two' });
    expect(reopened.pending).toBe(0);
  }, 75000);
}

it('migrates the old phone journal on first successful append and preserves the original after interruption', async () => {
  const dir = temporary();
  const original = await connect(dir);
  await (await original.open()).save([seed]);
  const initial = await original.slot.load();
  original.close();
  const db = new DatabaseSync(join(dir, 'pilot.sqlite'));
  connections.add(db);
  const slot = await phoneSlot({
    execAsync: async sql => db.exec(sql),
    getFirstAsync: async <T>(sql: string, ...args: string[]) =>
      (db.prepare(sql).get(...args) as T | undefined) ?? null,
    getAllAsync: async <T>(sql: string, ...args: string[]) => db.prepare(sql).all(...args) as T[],
    runAsync: async (sql, ...args) => ({ changes: Number(db.prepare(sql).run(...args).changes) }),
  }, 'slot');
  const open = () => Replica.open(vault, 'phone', packetJournal(slot, vault, 'phone', 'phone'));
  const migrated = await open();
  expect(migrated.pending).toBe(1);
  expect(await slot.load()).toEqual(initial);
  db.exec("CREATE TRIGGER fault BEFORE INSERT ON sync_packet_parts WHEN NEW.packet=1 BEGIN SELECT RAISE(ABORT, 'interrupted'); END");
  const edit: Edit = { kind: 'delete', entity: 'thread', id: 'private-thread' };
  await expect(migrated.save([edit])).rejects.toThrow('interrupted');
  expect(await slot.load()).toEqual(initial);
  expect((await slot.snapshot()).bodies).toHaveLength(0);
  db.exec('DROP TRIGGER fault');
  const stale = await open();
  await migrated.save([edit]);
  await expect(stale.save([edit])).rejects.toThrow('Stale journal');
  const index = await slot.snapshot();
  expect(index.bodies).toHaveLength(2);
  for (const body of index.bodies) expect(Buffer.from(body).includes('private-thread')).toBe(false);
  expect((await open()).pending).toBe(2);
  await expect(encryptedJournal(slot, vault, 'phone').read()).rejects.toThrow('unlock');
  db.exec('DELETE FROM sync_packet_parts WHERE packet=0');
  await expect(open()).rejects.toThrow();
});
