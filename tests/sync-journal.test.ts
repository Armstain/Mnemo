import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { encryptedJournal } from '@/packages/sync-core/checkpoint';
import { FakeProvider, MemoryJournal } from '@/packages/sync-core/fake-provider';
import { Replica, type Edit } from '@/packages/sync-core/replica';
import { sqliteSlot } from '@/packages/sync-core/sqlite-slot';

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
    const { build } = await import('vite');
    const dir = temporary();
    const outDir = join(dir, 'bundle');
    await build({ configFile: false, publicDir: false, logLevel: 'silent', build: {
      outDir, target: 'chrome120', lib: { entry: 'tests/fixtures/sync-browser.ts',
        formats: ['iife'], name: 'MnemoTest', fileName: () => 'sync.js' },
    } });
    const phone = await connect(dir);
    const server = new FakeProvider(scope);
    const a = await phone.open();
    await a.save([seed]);
    await a.sync(server);
    phone.close();
    const result = JSON.parse(execFileSync('python3', ['tests/fixtures/sync-browser.py', join(outDir, 'sync.js')], {
      encoding: 'utf8', timeout: 60000, input: JSON.stringify({
        vault: { ...vault, key: [...vault.key] }, packets: server.packets().map(p => ({ id: p.id, bytes: [...p.bytes] })),
      }),
    }));
    expect(result.packets).toHaveLength(1);
    const { id, bytes } = result.packets[0];
    server.deliver({ id, bytes: Uint8Array.from(bytes) });
    const reopened = await (await connect(dir)).open();
    await reopened.sync(server);
    expect(reopened.view()).toEqual(result.view);
    expect(reopened.view().records).toHaveLength(2);
    expect(reopened.view().records[0].data).toMatchObject({ blocks: [{ markdown: 'বই পড়ি' }] });
    expect(reopened.view().records[1].data).toMatchObject({ nextStep: 'Read chapter two' });
    expect(reopened.pending).toBe(0);
  }, 75000);
}
