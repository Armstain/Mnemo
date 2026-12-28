// Run with node --expose-gc scripts/bench-sync.mjs [note-count]. Synthetic text only.
import { createServer } from 'vite';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
const vite = await createServer({ configFile: false, logLevel: 'silent', resolve: { alias: { '@': resolve('.') } },
  server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true } });
try {
  const load = name => vite.ssrLoadModule('/packages/sync-core/' + name + '.ts');
  const { toRows } = await vite.ssrLoadModule('/lib/sync/projection.ts');
  const { Replica } = await load('replica');
  const { difference } = await load('fields');
  const { sealBatch, randomId } = await load('batch');
  const { FakeProvider, MemoryJournal } = await load('fake-provider');
  const vault = { id: 'bench', epoch: 1, key: new Uint8Array(randomBytes(32)) };
  const records = [];
  const count = Number(process.argv[2] ?? 2500);
  assert(Number.isInteger(count) && count >= 0 && count <= 10000, 'Choose 0–10,000 notes');
  for (let i = 0; i < count; i++) {
    const base = { createdAt: i, updatedAt: i };
    const threadId = 'thread-' + Math.floor(i / 5);
    if (i % 5 === 0) records.push({ version: 1, entity: 'thread', data: { ...base, id: threadId,
      title: 'Reading group ' + i, tags: [], category: 'study', status: 'active' } });
    records.push({ version: 1, entity: 'entry', data: { ...base, threadId, id: 'n-' + i, source: 'text',
      blocks: [{ kind: 'text', id: 'p', markdown: 'বই পড়ি · review chapter ' + i }] } });
  }
  const local = toRows(records, { items: [], entries: [] });
  const packets = [];
  for (let i = 0; i < records.length; i += 100) {
    const changes = records.slice(i, i + 100).map(record => ({ kind: 'put', record,
      fields: difference(undefined, record), resolves: [], op: randomId() }));
    packets.push(sealBatch(vault, { id: randomId(), version: 1, author: 'lab', first: i + 1,
      time: i, seen: i ? [['lab', i]] : [], changes }));
  }
  const drive = new FakeProvider(vault, 128);
  drive.deliver(...packets);
  const storage = new MemoryJournal();
  const replica = await Replica.open(vault, 'reader', storage);
  await replica.sync(drive);
  assert.equal(replica.view().records.length, records.length);
  const noop = { read: async (_,cursor) => ({ packets: [], cursor, more: false }), put: async () => assert.fail() };
  console.log(JSON.stringify({ notes: count, threads: local.items.length, packets: packets.length,
    bytes: packets.reduce((sum,p) => sum + p.bytes.length, 0), node: process.version }));
  for (const [name, work] of [
    ['project', () => assert.equal(toRows(records, local).entries.length, count)],
    ['reopen', async () => assert.equal((await Replica.open(vault, 'reader', storage)).pending, 0)],
    ['idle', async () => replica.sync(noop)],
    ['receipt', async () => {
      const journal = new MemoryJournal();
      const r = await Replica.open(vault, 'new', journal);
      await r.sync(drive);
      const before = r.view().records.length;
      const record = records[0] ?? { version: 1, entity: 'thread', data: { id: 'first',
        createdAt: 0, updatedAt: 0, tags: [], category: 'study', status: 'active' } };
      await r.save([{kind:'put',record:{...record,data:{...record.data,title:'Edited'}}}]);
      const server = new FakeProvider(vault, 128);
      server.deliver(...packets);
      await r.sync(server);
      assert.equal(r.view().records.length, Math.max(1, before));
      assert.equal(r.pending, 0);
    }],
  ]) {
    await work();
    const samples = [];
    for (let n = 0; n < 5; n++) {
      global.gc?.();
      const start = performance.now();
      const cpu = process.cpuUsage();
      const heap = process.memoryUsage().heapUsed;
      await work();
      const usage = process.cpuUsage(cpu);
      samples.push([performance.now()-start, (usage.user+usage.system)/1000, (process.memoryUsage().heapUsed-heap)/1048576]);
    }
    const median = i => Number(samples.map(s => s[i]).sort((a,b) => a-b)[2].toFixed(3));
    console.log(JSON.stringify({ name, wallMs:median(0), cpuMs:median(1), heapDeltaMiB:median(2) }));
  }
} finally { await vite.close(); }
