import { capture, pairing } from '@/extensions/capture/notebook';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { readLink, accountTag } from '@/packages/sync-core/browser-link';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID, createPublicKey, publicEncrypt } from 'node:crypto';
import { browserBundle } from './fixtures/browser-roundtrip';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DriveSession } from '@/packages/sync-core/drive-provider';
import { confirmed, Replica } from '@/packages/sync-core/replica';
import { MemoryJournal } from '@/packages/sync-core/fake-provider';
import { openBatch } from '@/packages/sync-core/batch';
import { parseEnvelope, recoverVault } from '@/packages/sync-core/vault';
import { hexToBytes } from '@noble/ciphers/utils.js';
import type { Entry, MnemoItem } from '@/types/mnemo';
import * as notebook from '@/lib/db';
import { exportTransfer, readTransfer } from '@/packages/sync-core/transfer';
import { scanBrowser, prepareRotation, automaticSync, pilotLocations, setAutomatic, checkHistory, previewFile, phoneFile, resolvePilot, inspectDrive, syncNow, pilotStatus, pausePilot, disconnectPilot, viewRecoveryCode } from '@/lib/sync/pilot';

const auth = vi.hoisted(() => vi.fn());
const platform = vi.hoisted(() => ({ OS: 'android', Version: 34 }));
const bridge = vi.hoisted(() => ({ scanBrowser: vi.fn(), authorizeQuietly: vi.fn(), sealBrowser: vi.fn() }));
const screenLock = vi.hoisted(() => vi.fn());
vi.mock('react-native', () => ({ Platform: platform }));
vi.mock('expo', () => ({ requireNativeModule: () => ({ confirmScreenLock: screenLock, ...bridge }) }));
vi.mock('expo-local-authentication', () => ({ authenticateAsync: auth }));

let db: DatabaseSync;
const keys = new Map<string, string>();
let locked = false;
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => locked ? null : keys.get(key),
  setItemAsync: async (key: string, value: string) => { keys.set(key, value); },
  deleteItemAsync: async (key: string) => { keys.delete(key); },
}));
vi.mock('expo-crypto', () => ({
  randomUUID: () => randomUUID(), getRandomValues: (input: Uint8Array<ArrayBuffer>) => crypto.getRandomValues(input),
}));
vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: async () => ({
    execAsync: async (sql: string) => db.exec(sql),
    getFirstAsync: async (sql: string, ...args: string[]) => db.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql: string, ...args: string[]) => db.prepare(sql).all(...args),
    runAsync: async (sql: string, ...args: string[]) => db.prepare(sql).run(...args),
  }),
}));

const json = (value: unknown) => new Response(JSON.stringify(value));
function drive() {
  const files: { name: string; id: string; body: string }[] = [];
  const snapshots = new Map<string, Map<string,string>>();
  const options = { lists: 0, feed: 0, paginate: false, failSecond: false, expire: false, invalid: false, checksums: true, reads: 0, account: '12345678', status: 0, reason: '', offline: false, timeout: false, incomplete: false };
  const transport: typeof fetch = async (input, init) => {
    if (options.offline) throw Error('offline');
    if (options.status) return new Response(options.reason
      ? JSON.stringify({ error: { message: 'Private course', errors: [{ reason: options.reason }] } }) : null, { status: options.status, headers: { 'Retry-After': '30' } });
    const url = new URL(String(input));
    expect(url.origin).toBe('https://www.googleapis.com');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer lab');
    const params = url.searchParams;
    if (url.pathname === '/drive/v3/about') return json({ user: { permissionId: options.account } });
    const snapshot = () => {
      const map = new Map(files.map(f => [f.id, f.name + f.body]));
      const id = createHash('sha256').update(JSON.stringify([...map])).digest('hex');
      snapshots.set(id, map);
      return id;
    };
    if (url.pathname === '/drive/v3/changes/startPageToken') return json({ startPageToken: snapshot() });
    if (url.pathname === '/drive/v3/changes') {
      options.feed++;
      expect(params.get('spaces')).toBe('appDataFolder');
      if (options.expire) {
        options.expire = false;
        return new Response(null, { status: 410 });
      }
      if (options.invalid) return json({ changes: [] });
      const token = params.get('pageToken')!;
      const second = token.startsWith('second+');
      if (second && options.failSecond) return new Response(null, { status: 503 });
      const previous = snapshots.get(second ? token.slice(7) : token)!;
      const changes: unknown[] = files.filter(f => previous.get(f.id) !== f.name + f.body)
        .map(f => ({ fileId: f.id, file: { id: f.id, name: f.name, size: String(f.body.length),
          sha256Checksum: createHash('sha256').update(f.body).digest('hex') } }));
      for (const id of previous.keys()) if (!files.some(f => f.id === id)) changes.push({ fileId: id, removed: true });
      if (options.paginate && !second) return json({ changes: changes.slice(0, 1), nextPageToken: 'second+' + token });
      return json({ changes: second ? changes.slice(1) : changes, newStartPageToken: snapshot() });
    }
    if (url.pathname === '/drive/v3/files') {
      expect(params.get('spaces')).toBe('appDataFolder');
      if (!params.get('pageToken')) return json({ files: [], nextPageToken: '2+3' });
      expect(params.get('pageToken')).toBe('2+3');
      const [, op, name] = params.get('q')!.match(/^trashed = false and name (=|contains) '([a-z0-9-]+)'$/)!;
      if (op === 'contains') options.lists++;
      return json({ incompleteSearch: options.incomplete,
        files: files.filter(f => op === '=' ? f.name === name : f.name.startsWith(name))
          .map(f => ({ id: f.id, name: f.name, size: String(f.body.length),
            sha256Checksum: options.checksums ? createHash('sha256').update(f.body).digest('hex') : undefined })) });
    }
    if (url.pathname === '/upload/drive/v3/files') {
      expect(init?.method).toBe('POST');
      expect(params.get('uploadType')).toBe('multipart');
      const boundary = new Headers(init?.headers).get('Content-Type')!.split('boundary=')[1];
      const parts = String(init?.body).split('--' + boundary);
      const meta = JSON.parse(parts[1].split('\r\n\r\n')[1]);
      expect(meta.parents).toEqual(['appDataFolder']);
      const body = parts[2].split('\r\n\r\n')[1].trim();
      const id = 'file_' + files.length;
      files.push({ name: meta.name, id, body });
      if (options.timeout) throw Error('lost reply');
      return json({ id });
    }
    expect(params.get('alt')).toBe('media');
    if (files.find(f => url.pathname === '/drive/v3/files/' + f.id)?.name.startsWith('mnemo-b1-')) options.reads++;
    return new Response(files.find(f => url.pathname === '/drive/v3/files/' + f.id)!.body);
  };
  return { files, options, transport, session: new DriveSession('lab', transport) };
}

let server: ReturnType<typeof drive>;
const thread: MnemoItem = { id: 'thread', title: 'Private course', content: 'বই পড়ি', category: 'study',
  createdAt: 1, updatedAt: 1, status: 'active', links: [], tags: [], type: 'note', dueDate: 999,
  place: { placeId: 'private-place', on: 'arrive', setAt: 1 } };
const note = (id: string): Entry => ({ id, threadId: 'thread', source: 'text', filing: { by: 'user' },
  createdAt: 1, updatedAt: 1, blocks: [{ kind: 'text', blockId: 'p', markdown: 'বই পড়ি' }], transcript: 'private-transcript' });

beforeEach(async () => {
  // A second fresh connection exercises the same SQL schema on each case.
  db = new DatabaseSync(':memory:');
  await notebook.initDb();
  if (!db.prepare("SELECT name FROM sqlite_master WHERE name='items'").get()) {
    db.exec(schema);
  } else {
    schema = (db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'").all()
      .map(row => row.sql).join(';') + ';');
  }
  auth.mockReset();
  keys.clear();
  locked = false;
  server = drive();
  await notebook.commitCapture(note('initial'), thread);
});
let schema: string;
afterEach(() => db.close());

async function setup() {
  const flow = await inspectDrive(server.session);
  const preview = await flow.prepare(flow.code!.slice(-8));
  await preview.confirm();
  return flow.code!;
}

it('rejects replayed, altered, duplicated and cancelled approvals before creating a profile', async () => {
  await setup();
  await syncNow(server.session);
  const pair = await pairing(server.session);
  const active = await pair.request();
  const older = await pair.request();
  const before = readLink(older.raw, server.options.account);
  const link = readLink(active.raw, server.options.account);
  const header = (await server.session.header())!;
  const key = createPublicKey({ key: { kty: 'RSA', n: link.modulus, e: 'AQAB' }, format: 'jwk' });
  const seal = (proof: string) => publicEncrypt({ key, oaepHash: 'sha256' },
    Buffer.from(proof + '0'.repeat(64), 'hex')).toString('hex');
  await server.session.approveBrowser(link.id, header, seal(before.proof(header)));
  await expect(active.poll()).rejects.toThrow('verify this approval');
  const file = server.files.at(-1)!;
  file.body = JSON.stringify({ header: { ...header, wrapped: '1'.repeat(144) }, sealed: seal(link.proof(header)) });
  await expect(active.poll()).rejects.toThrow('verify this approval');
  await server.session.approveBrowser(link.id, header, seal(link.proof(header)));
  await expect(active.poll()).rejects.toThrow('Multiple approvals');
  older.cancel();
  await expect(older.poll()).rejects.toThrow('stopped');
});

it('refuses expired, wrong-account, cancelled, denied and stale browser approvals', async () => {
  await setup();
  await syncNow(server.session);
  const connect = vi.fn(async () => server.session);
  const nonce = 'a'.repeat(32);
  const request = (account: string, delta = 100000) =>
    ['Mnemo1', Date.now() + delta, nonce, accountTag(account, nonce), 'A'.repeat(342)].join('.');
  bridge.scanBrowser.mockResolvedValueOnce(null).mockResolvedValueOnce('https://example.org')
    .mockResolvedValueOnce(request('wrong')).mockResolvedValueOnce(request(server.options.account, -1000))
    .mockResolvedValue(request(server.options.account));
  expect(await scanBrowser(connect)).toBeUndefined();
  await expect(scanBrowser(connect)).rejects.toThrow('QR');
  await expect(scanBrowser(connect)).rejects.toThrow('same Google');
  await expect(scanBrowser(connect)).rejects.toThrow('expired');
  expect(auth).not.toHaveBeenCalled();
  auth.mockResolvedValueOnce({ success: false });
  const first = (await scanBrowser(connect))!;
  await expect(first.approve()).rejects.toThrow('cancelled');
  await expect(first.approve()).rejects.toThrow('fresh QR');
  auth.mockImplementationOnce(async () => {
    await pausePilot(true);
    return { success: true };
  });
  await expect((await scanBrowser(connect))!.approve()).rejects.toThrow('fresh preview');
  expect(connect).not.toHaveBeenCalled();
  expect(bridge.sealBrowser).not.toHaveBeenCalled();
});

it('requires a new device check for each reveal, keeps codes out of status and erases them on disconnect', async () => {
  const code = await setup();
  await syncNow(server.session);
  expect(auth).not.toHaveBeenCalled();
  expect(JSON.stringify(await pilotStatus())).not.toContain(code);
  expect(JSON.stringify(db.prepare('SELECT * FROM pilot_profile').get())).not.toContain(code);
  expect(JSON.stringify(server.files)).not.toContain(code);
  auth.mockResolvedValueOnce({ success: false, error: 'not_enrolled' });
  await expect(viewRecoveryCode()).rejects.toThrow('screen lock');
  auth.mockResolvedValueOnce({ success: false, error: 'user_cancel' });
  await expect(viewRecoveryCode()).rejects.toThrow('hidden');
  auth.mockResolvedValueOnce({ success: true });
  expect(await viewRecoveryCode()).toBe(code);
  expect(auth).toHaveBeenCalledTimes(3);
  expect(auth).toHaveBeenCalledWith(expect.objectContaining({ biometricsSecurityLevel: 'strong', disableDeviceFallback: false }));
  // A disconnect during the OS prompt must invalidate that prompt.
  auth.mockImplementationOnce(async () => {
    await disconnectPilot();
    return { success: true };
  });
  await expect(viewRecoveryCode()).rejects.toThrow('fresh preview');
  expect(keys.size).toBe(0);
  await expect(viewRecoveryCode()).rejects.toThrow('Connect');
});

it('uses the device lock for older Android versions without an unsupported biometric prompt', async () => {
  const code = await setup();
  platform.Version = 29;
  try {
    screenLock.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await expect(viewRecoveryCode()).rejects.toThrow('screen lock');
    expect(await viewRecoveryCode()).toBe(code);
    expect(auth).not.toHaveBeenCalled();
  } finally { platform.Version = 34; }
});

it('keeps a pre-upgrade connection usable when no recovery code was saved', async () => {
  await setup();
  for (const key of keys.keys()) if (key.startsWith('mnemo.recovery.')) keys.delete(key);
  auth.mockResolvedValueOnce({ success: true });
  await expect(viewRecoveryCode()).rejects.toThrow('earlier app');
  await syncNow(server.session);
  expect((await pilotStatus())?.pending).toBe(0);
});

async function separateSetup() {
  const originalCode = await setup();
  await syncNow(server.session);
  await disconnectPilot();
  const originalFiles = structuredClone(server.files);
  const existing = await inspectDrive(server.session);
  expect(existing.code).toBeUndefined();
  const fresh = existing.startFresh!();
  const code = fresh.code!;
  expect(code).not.toBe(originalCode);
  await expect(fresh.prepare('bad')).rejects.toThrow('last eight');
  const preview = await fresh.prepare(code.slice(-8));
  expect(preview).toMatchObject({ entries: 1, threads: 1, outgoing: 2, removed: 0, added: 0 });
  expect(server.files).toEqual(originalFiles);
  expect(keys.size).toBe(0);
  return { originalFiles, originalCode, code, preview };
}

it('starts an independent vault, keeps both codes usable and seeds only the current phone records', async () => {
  const { originalFiles, originalCode, code, preview } = await separateSetup();
  await preview.confirm();
  await syncNow(server.session);
  await notebook.commitCapture(note('new-only'));
  await syncNow(server.session);
  expect(server.files.slice(0, 2)).toEqual(originalFiles);
  expect(server.files[2].name).toMatch(/^mnemo-vault-v1-/);
  expect(JSON.stringify(server.files)).not.toContain(code);
  expect((await peer(originalCode)).replica.view().records).toHaveLength(2);
  expect(await notebook.getAllEntries()).toHaveLength(2);
  await disconnectPilot();
  await notebook.deleteAllItems();
  const reconnect = await inspectDrive(server.session);
  expect((await reconnect.prepare(originalCode)).added).toBe(2);
  const restored = await reconnect.prepare(code.toUpperCase().match(/.{4}/g)!.join(' '));
  expect(restored.added).toBe(3);
  await restored.confirm();
  auth.mockResolvedValueOnce({ success: true });
  expect(await viewRecoveryCode()).toBe(code);
  expect(await notebook.getAllEntries()).toHaveLength(2);
  expect(server.files.slice(0, 2)).toEqual(originalFiles);
});

it('refuses a separate vault on account switch or stale preview and preserves local notes', async () => {
  const { originalFiles, preview } = await separateSetup();
  const id = server.options.account;
  server.options.account = 'other-account';
  await expect(preview.confirm()).rejects.toThrow('Different Google account');
  server.options.account = id;
  await notebook.commitCapture(note('local'));
  await expect(preview.confirm()).rejects.toThrow('fresh preview');
  expect(await notebook.getAllEntries()).toHaveLength(2);
  expect(server.files).toEqual(originalFiles);
  expect(keys.size).toBe(0);
});

it('retries a lost separate vault receipt without duplicate creation or falling back to the original', async () => {
  const { originalFiles, preview } = await separateSetup();
  server.options.timeout = true;
  await expect(preview.confirm()).rejects.toThrow('reach Drive');
  expect(server.files).toHaveLength(3);
  expect(await pilotStatus()).toBeNull();
  expect(keys.size).toBe(0);
  server.options.timeout = false;
  await preview.confirm();
  expect(server.files).toHaveLength(3);
  await syncNow(server.session);
  expect(server.files).toHaveLength(4);
  server.files.splice(2, 1);
  await notebook.commitCapture(note('pending'));
  await expect(syncNow(server.session)).rejects.toThrow('missing');
  expect((await pilotStatus())?.pending).toBe(1);
  expect(server.files.slice(0, 2)).toEqual(originalFiles);
});

it('creates a recovery code when a prefix search also returns an old probe file', async () => {
  const session = new DriveSession('lab', async (input, init) => {
    const url = new URL(String(input));
    expect(init?.method).toBe('GET');
    if (url.pathname.endsWith('/about')) return json({ user: { permissionId: '12345' } });
    expect(url.pathname).toBe('/drive/v3/files');
    const old = { id: 'probe', name: 'mnemo-probe-v1-' + '2'.repeat(32), size: '120' };
    return json({ files: url.searchParams.get('q')!.includes('contains') ? [old] : [] });
  });
  const flow = await inspectDrive(session);
  expect(flow.code).toHaveLength(32);
  expect((await flow.prepare(flow.code!.slice(-8))).entries).toBe(1);
  expect(session.usage.uploads).toBe(0);
  expect(await pilotStatus()).toBeNull();
});

it('previews locally, checks recovery proof, encrypts content and excludes private phone fields', async () => {
  const flow = await inspectDrive(server.session);
  await expect(flow.prepare('bad')).rejects.toThrow('eight');
  const preview = await flow.prepare(flow.code!.slice(-8));
  expect(preview).toMatchObject({ threads: 1, entries: 1, outgoing: 2 });
  expect(server.files).toHaveLength(0);
  expect(await pilotStatus()).toBeNull();
  await preview.confirm();
  expect((await pilotStatus())?.pending).toBe(1);
  await syncNow(server.session);
  expect((await pilotStatus())?.pending).toBe(0);
  expect(server.files).toHaveLength(2);
  const raw = JSON.stringify(server.files);
  for (const marker of ['Private course', 'বই পড়ি', flow.code!, ...keys.values()]) expect(raw).not.toContain(marker);
  const header = parseEnvelope(server.files[0].body);
  expect(() => recoverVault(header, 'other-account', flow.code!)).toThrow('Recovery');
  const vault = recoverVault(header, server.options.account, flow.code!);
  const file = server.files[1];
  const decoded = JSON.stringify(openBatch(vault, { id: file.name.slice(-32), bytes: hexToBytes(file.body) }));
  expect(decoded).toContain('বই পড়ি');
  for (const marker of ['private-transcript', 'private-place', 'dueDate']) expect(decoded).not.toContain(marker);
});

it('keeps staged changes on offline, denied, throttled, wrong-account and lost-receipt attempts', async () => {
  await setup();
  server.options.offline = true;
  await expect(syncNow(server.session)).rejects.toThrow('connection');
  server.options.offline = false;
  for (const status of [401, 403, 429, 503]) {
    server.options.status = status;
    await expect(syncNow(server.session)).rejects.toThrow(status >= 429 ? '30 seconds' : 'Reconnect');
  }
  server.options.status = 0;
  server.options.account = 'wrong';
  await expect(syncNow(server.session)).rejects.toThrow('Different');
  expect(server.files).toHaveLength(1);
  server.options.account = '12345678';
  server.options.timeout = true;
  await expect(syncNow(server.session)).rejects.toThrow('connection');
  expect(server.files).toHaveLength(2);
  expect((await pilotStatus())?.pending).toBe(1);
  await syncNow(server.session);
  expect((await pilotStatus())?.pending).toBe(0);
  expect(server.files).toHaveLength(2);
});

it('preserves local saves during pause, locked keys and failed journal writes, then rescans', async () => {
  await setup();
  await syncNow(server.session);
  await pausePilot(true);
  await notebook.commitCapture(note('offline'));
  expect(await pilotStatus()).toMatchObject({ pending: 1, paused: true });
  await expect(syncNow(server.session)).rejects.toThrow('Resume');
  await pausePilot(false);
  locked = true;
  await notebook.commitCapture(note('locked'));
  expect(await pilotStatus()).toMatchObject({ dirty: true, locked: true });
  locked = false;
  await syncNow(server.session);
  db.exec("CREATE TRIGGER full BEFORE UPDATE ON sync_journals BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  await notebook.commitCapture(note('storage'));
  expect((await pilotStatus())?.dirty).toBe(true);
  await expect(syncNow(server.session)).rejects.toThrow('disk full');
  expect(await notebook.getAllEntries()).toHaveLength(4);
  db.exec('DROP TRIGGER full');
  await syncNow(server.session);
  expect(await pilotStatus()).toMatchObject({ dirty: false, pending: 0 });
});

it('disconnects locally, recovers a fresh notebook and imports no reminder, place or duplicate', async () => {
  const code = await setup();
  await syncNow(server.session);
  await disconnectPilot();
  expect(keys.size).toBe(0);
  expect(await notebook.getAllEntries()).toHaveLength(1);
  await notebook.deleteAllItems();
  const next = await inspectDrive(server.session);
  await expect(next.prepare('0'.repeat(32))).rejects.toThrow('recovery');
  expect(await notebook.getAllItems()).toEqual([]);
  const preview = await next.prepare(code.toUpperCase().match(/.{4}/g)!.join(' '));
  expect(preview).toMatchObject({ added: 2, outgoing: 0 });
  await preview.confirm();
  await syncNow(server.session);
  const [item] = await notebook.getAllItems();
  expect(item.content).toBe('বই পড়ি');
  expect(item.dueDate).toBeUndefined();
  expect(item.place).toBeUndefined();
  expect(await notebook.getAllEntries()).toHaveLength(1);
  expect(server.files).toHaveLength(2);
});

it('refuses missing, damaged or incomplete remote history before uploading new changes', async () => {
  await setup();
  await syncNow(server.session);
  await notebook.commitCapture(note('later'));
  server.options.incomplete = true;
  await expect(syncNow(server.session)).rejects.toThrow('Incomplete');
  server.options.incomplete = false;
  const removed = server.files.pop()!;
  await expect(syncNow(server.session)).rejects.toThrow('history');
  server.files.push({ ...removed });
  server.files[1].body = (removed.body[0] === '0' ? '1' : '0') + removed.body.slice(1);
  await expect(syncNow(server.session)).rejects.toThrow('history');
  server.files.shift();
  await expect(syncNow(server.session)).rejects.toThrow('missing');
  expect((await pilotStatus())?.pending).toBe(1);
  expect(await notebook.getAllEntries()).toHaveLength(2);
});

it('rejects stale setup and waits for durable Undo before syncing a deletion', async () => {
  const flow = await inspectDrive(server.session);
  const preview = await flow.prepare(flow.code!.slice(-8));
  await notebook.commitCapture(note('later'));
  await expect(preview.confirm()).rejects.toThrow('preview');
  expect(keys.size).toBe(0);
  expect(server.files).toHaveLength(0);
  await setup();
  await syncNow(server.session);
  const { pending } = await notebook.stageDelete('thread');
  await expect(syncNow(server.session)).rejects.toThrow('Undo');
  await notebook.restoreDelete(pending.token);
  await syncNow(server.session);
  expect((await pilotStatus())?.pending).toBe(0);
  await notebook.stageDelete('thread');
  await notebook.expireDeletes(Date.now() + 10000);
  expect((await pilotStatus())?.pending).toBe(1);
  await syncNow(server.session);
  expect(await notebook.getAllItems()).toEqual([]);
});

async function peer(code: string) {
  const header = parseEnvelope(server.files[0].body);
  const vault = recoverVault(header, server.options.account, code);
  const journal = new MemoryJournal();
  const replica = await Replica.open(vault, 'peer', journal);
  const provider = server.session.provider(server.options.account, header, []);
  await replica.sync(provider);
  return { replica, provider, journal, vault, header };
}

it('previews incoming edits, rejects a stale review and preserves phone-only metadata without echo', async () => {
  const code = await setup();
  await syncNow(server.session);
  const { replica, provider } = await peer(code);
  const thread = replica.view().records.find(r => r.entity === 'thread')!;
  thread.data.title = 'New remote title';
  await replica.save([{ kind: 'put', record: thread }]);
  await replica.sync(provider);
  const stale = await syncNow(server.session);
  expect(stale.changed).toBe(1);
  expect((await notebook.getAllItems())[0].title).toBe('Private course');
  await notebook.commitCapture(note('saved-during-review'));
  await expect(stale.apply!()).rejects.toThrow('preview');
  const next = await syncNow(server.session);
  await next.apply!();
  const [updated] = await notebook.getAllItems();
  expect(updated).toMatchObject({ title: 'New remote title', dueDate: 999, place: { placeId: 'private-place' } });
  expect(await notebook.getAllEntries()).toHaveLength(2);
  const count = server.files.length;
  await syncNow(server.session);
  expect(server.files).toHaveLength(count);
  expect((await pilotStatus())?.pending).toBe(0);
});

it('rolls back an interrupted import and its acknowledgment together', async () => {
  const code = await setup();
  await syncNow(server.session);
  const { replica, provider } = await peer(code);
  await replica.save([{ kind: 'delete', entity: 'thread', id: 'thread' }]);
  await replica.sync(provider);
  const incoming = await syncNow(server.session);
  expect(incoming.removed).toBe(2);
  db.exec("CREATE TRIGGER fail BEFORE DELETE ON items BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  await expect(incoming.apply!()).rejects.toThrow('disk full');
  expect(await notebook.getAllEntries()).toHaveLength(1);
  expect(await notebook.getAllItems()).toHaveLength(1);
  db.exec('DROP TRIGGER fail');
  const retry = await syncNow(server.session);
  expect(retry.removed).toBe(2);
  await retry.apply!();
  expect(await notebook.getAllEntries()).toHaveLength(0);
  expect(await notebook.getAllItems()).toHaveLength(0);
});

if (process.env.CHROMIUM) {
  it('unlocks the phone envelope in a new browser profile and imports the offline reply once', async () => {
    await notebook.updatePartialItem('thread', { title: 'Private reading list' });
    const code = await setup();
    await syncNow(server.session);
    const header = parseEnvelope(server.files[0].body);
    const account = server.options.account;
    const provider = server.session.provider(account, header, []);
    const { packets } = await provider.read(header, null);
    const browser = await browserBundle();
    const reply = browser({ account, code, header, packets: packets.map(p => ({ id: p.id, bytes: [...p.bytes] })) });
    expect(reply.packets).toHaveLength(1);
    await provider.put(header, reply.packets[0]);
    const incoming = await syncNow(server.session);
    expect(incoming).toMatchObject({ added: 1, changed: 1, removed: 0 });
    await incoming.apply!();
    await syncNow(server.session);
    expect((await notebook.getAllItems())[0].nextStep).toBe('Read chapter two');
    const notes = await notebook.getAllEntries();
    expect(notes.filter(n => n.id === 'browser-quote')).toMatchObject([{ blocks: [{ markdown: 'বই পড়ি' }] }]);
    expect(server.files).toHaveLength(3);
  }, 75000);
}

it('fails a real SQLite full-disk write without losing the prior note, draft or queue', async () => {
  await setup();
  await syncNow(server.session);
  await notebook.writeDraft('thread', 'Unsaved local draft');
  const previous = await notebook.getAllEntries();
  const before = await pilotStatus();
  db.exec('PRAGMA max_page_count=1');
  const item = note('too-large-for-this-disk');
  item.blocks = [{ kind: 'text', blockId: 'long', markdown: 'x'.repeat(200000) }];
  await expect(notebook.commitCapture(item)).rejects.toThrow(/full/i);
  db.exec('PRAGMA max_page_count=1000000');
  expect(await notebook.getAllEntries()).toEqual(previous);
  expect(await notebook.readDraft('thread')).toBe('Unsaved local draft');
  expect(await pilotStatus()).toEqual(before);
  await notebook.commitCapture(note('after-space-freed'));
  expect((await pilotStatus())?.pending).toBe(1);
  await syncNow(server.session);
  expect((await pilotStatus())?.pending).toBe(0);
});

it('re-pairs differing notebooks with a conflict and never silently chooses the newer clock', async () => {
  const code = await setup();
  await syncNow(server.session);
  await disconnectPilot();
  await notebook.updatePartialItem('thread', { title: 'Offline version', updatedAt: 9000000000000 });
  const recovery = await inspectDrive(server.session);
  const preview = await recovery.prepare(code);
  expect(preview.reviews).toBe(1);
  expect((await notebook.getAllItems())[0].title).toBe('Offline version');
  await preview.confirm();
  await syncNow(server.session);
  const { replica } = await peer(code);
  const [conflict] = replica.view().conflicts;
  expect(conflict.alternatives.map(a => a.value).sort()).toEqual(['Offline version', 'Private course']);
  const status = await pilotStatus();
  expect(status?.review).toBe(1);
  const id = status!.choices[0].choices.find(c => c.detail === 'Offline version')!.id;
  await resolvePilot(id);
  await expect(resolvePilot(id)).rejects.toThrow('Review changed');
  await syncNow(server.session);
  const remote = (await peer(code)).replica.view();
  expect(remote.conflicts).toEqual([]);
  expect(remote.records).toContainEqual(expect.objectContaining({ data: expect.objectContaining({ title: 'Offline version' }) }));
});

it('syncs text beside private attachments, protects local originals and restores placeholders', async () => {
  const image = note('photo');
  image.blocks.push({ blockId: 'local', kind: 'image', file: 'local.jpg', width: 30, height: 50, caption: 'hidden caption' },
    { blockId: 'secret', kind: 'link', url: 'file:///private.pdf', title: 'hidden title' });
  await notebook.commitCapture(image);
  const flow = await inspectDrive(server.session);
  const code = flow.code!;
  const summary = await flow.prepare(code.slice(-8));
  expect(summary.attachments).toBe(2);
  await summary.confirm();
  await syncNow(server.session);
  expect((await pilotLocations())?.get('thread')).toBe('partial');
  const { replica, provider } = await peer(code);
  const remote = replica.view().records.find(r => r.entity === 'entry' && r.data.id === 'photo')!;
  expect(JSON.stringify(remote)).not.toMatch(/local.jpg|private.pdf|hidden caption|hidden title|private-transcript/);
  expect(remote).toMatchObject({ data: { blocks: [{ markdown: 'বই পড়ি' },
    { kind: 'local', reason: 'photo' }, { kind: 'local', reason: 'link' }] } });
  remote.data.nextStep = 'Read later';
  await replica.save([{ kind: 'put', record: remote }]);
  await replica.sync(provider);
  await (await syncNow(server.session)).apply!();
  expect((await notebook.getAllEntries()).find(e => e.id === image.id)?.blocks).toEqual(image.blocks);
  await disconnectPilot();
  await notebook.deleteAllItems();
  const recovery = await inspectDrive(server.session);
  const restored = await recovery.prepare(code);
  expect(restored.outgoing).toBe(0);
  await restored.confirm();
  expect((await notebook.getAllEntries()).find(e => e.id === image.id)?.blocks.slice(1)).toMatchObject([
    { kind: 'text', missingAttachment: 'photo' }, { kind: 'text', missingAttachment: 'link' },
  ]);
  const count = server.files.length;
  await syncNow(server.session);
  expect(server.files).toHaveLength(count);
  await disconnectPilot();
  server.files.shift();
  await expect(inspectDrive(server.session)).rejects.toThrow('missing');
  expect(keys.size).toBe(0);
});

it('stops before applying a remote deletion of a phone-only photo', async () => {
  const code = await setup();
  const entry = note('local-photo');
  entry.blocks.push({ blockId: 'image', kind: 'image', file: 'private.jpg', width: 5, height: 5 });
  await notebook.commitCapture(entry);
  await syncNow(server.session);
  const { replica, provider } = await peer(code);
  await replica.save([{ kind: 'delete', entity: 'entry', id: entry.id }]);
  await replica.sync(provider);
  await expect(syncNow(server.session)).rejects.toThrow('phone-only photo');
  expect((await notebook.getAllEntries()).find(e => e.id === entry.id)?.blocks).toEqual(entry.blocks);
});

// A voice note can wait a long time for the phone's speech pack or for Gemini.
const waitingNote = (id: string, threadId: string): Entry => ({ ...note(id), threadId, source: 'voice', filing: { by: 'new' },
  blocks: [{ kind: 'text', blockId: 'p', markdown: 'half-read words' }], pending: true, pendingRawText: 'half-read words', pendingAudioUri: 'file:///recordings/1.m4a' });
const untitled: MnemoItem = { ...thread, id: 'voice', title: 'Voice note', content: '', pending: true, dueDate: undefined, place: undefined };

it('syncs around notes still being written out, then sends each once it is finished', async () => {
  const code = await setup();
  await syncNow(server.session);
  await notebook.commitCapture(waitingNote('own', 'voice'), untitled);
  await notebook.commitCapture(waitingNote('added', 'thread'));
  await notebook.commitCapture(note('typed'));
  expect(await pilotStatus()).toMatchObject({ dirty: false, pending: 1 });
  expect((await pilotLocations())?.get('voice')).toBe('waiting');
  expect((await syncNow(server.session)).held).toBe(2);
  expect((await pilotLocations())?.get('thread')).toBe('waiting');
  const { replica, provider } = await peer(code);
  expect(replica.view().records.map(r => r.data.id).sort()).toEqual(['initial', 'thread', 'typed']);
  expect(JSON.stringify(replica.view())).not.toContain('half-read');

  // Incoming changes arrive while both recordings wait, and leave them alone.
  const before = await notebook.getAllEntries();
  const record = replica.view().records.find(r => r.entity === 'thread')!;
  record.data.category = 'work';
  await replica.save([{ kind: 'put', record }]);
  await replica.sync(provider);
  expect(await automaticSync(silent)).toBe('imported');
  const waiting = (rows: Entry[]) => rows.filter(e => e.pending).sort((a, b) => a.id < b.id ? -1 : 1);
  expect(waiting(await notebook.getAllEntries())).toEqual(waiting(before));
  expect((await notebook.getAllItems()).find(i => i.id === 'voice')).toMatchObject({ pending: true, title: 'Voice note' });
  expect((await notebook.getAllItems()).find(i => i.id === 'thread')).toMatchObject({ category: 'work', content: expect.stringContaining('half-read') });
  const count = server.files.length;
  expect(await automaticSync(silent)).toBe('current');
  expect(server.files).toHaveLength(count);

  const done = (id: string, threadId: string): Entry => ({ ...waitingNote(id, threadId), blocks: [{ kind: 'text', blockId: 'p', markdown: 'finished ' + id }],
    pending: false, pendingRawText: undefined, pendingAudioUri: undefined });
  // The note finishes before its thread is named. Neither leaves until both are done.
  await notebook.commitEdits([{ kind: 'entry', entry: done('own', 'voice') }]);
  expect((await syncNow(server.session)).held).toBe(2);
  await notebook.commitEdits([{ kind: 'patch', id: 'voice', fields: { title: 'Named', pending: false } }, { kind: 'entry', entry: done('added', 'thread') }]);
  expect((await syncNow(server.session)).held).toBe(0);
  await replica.sync(provider);
  const texts = replica.view().records.flatMap(r => r.entity === 'entry' ? r.data.blocks.flatMap(b => b.kind === 'text' ? [b.markdown] : []) : []);
  expect(texts.filter(t => t.startsWith('finished')).sort()).toEqual(['finished added', 'finished own']);
  expect(replica.view().records.find(r => r.data.id === 'voice')).toMatchObject({ data: { title: 'Named' } });
  expect(await pilotStatus()).toMatchObject({ pending: 0, dirty: false });
});

it('never deletes a synced note that is waiting again, or a waiting note whose thread was removed elsewhere', async () => {
  const code = await setup();
  await syncNow(server.session);
  await notebook.commitEdits([{ kind: 'entry', entry: waitingNote('initial', 'thread') }]);
  await expect(syncNow(server.session)).rejects.toThrow('pending notes');
  await notebook.commitEdits([{ kind: 'entry', entry: note('initial') }]);
  await notebook.commitCapture(waitingNote('added', 'thread'));
  await syncNow(server.session);
  const { replica, provider } = await peer(code);
  expect(replica.view().records).toHaveLength(2);
  await replica.save([{ kind: 'delete', entity: 'entry', id: 'initial' }, { kind: 'delete', entity: 'thread', id: 'thread' }]);
  await replica.sync(provider);
  await expect(syncNow(server.session)).rejects.toThrow('still being written out');
  expect((await notebook.getAllEntries()).find(e => e.id === 'added')).toMatchObject({ pending: true, pendingAudioUri: 'file:///recordings/1.m4a' });
});

it('skips unchanged packet bodies in browser sync and checks fallback, tampering and missing history', async () => {
  await setup();
  await syncNow(server.session);
  const header = parseEnvelope(server.files[0].body);
  const provider = server.session.provider(server.options.account, header, [], true);
  server.options.reads = 0;
  expect((await provider.read(header, null)).packets).toHaveLength(1);
  expect(server.options.reads).toBe(1);
  expect((await provider.read(header, null)).packets).toEqual([]);
  expect(server.options.reads).toBe(1);
  server.options.checksums = false;
  expect((await provider.read(header, null)).packets).toEqual([]);
  expect(server.options.reads).toBe(2);
  server.options.checksums = true;
  server.files[1].body = (server.files[1].body[0] === '0' ? '1' : '0') + server.files[1].body.slice(1);
  await expect(provider.read(header, null)).rejects.toThrow('history');
  server.files.pop();
  await expect(provider.read(header, null)).rejects.toThrow('history');
});

if (process.env.CAPTURE_LAB === '1') {
  it('pairs the built capture UI by scanning the rendered QR and reopens after forgetting', async () => {
    const code = await setup();
    await syncNow(server.session);
    const client = spawn('python3', ['tests/fixtures/capture-link.py'], { stdio: ['pipe', 'pipe', 'inherit'] });
    const output = createInterface({ input: client.stdout })[Symbol.asyncIterator]();
    const exited = once(client, 'exit');
    const send = (payload: unknown) => client.stdin.write(JSON.stringify(payload) + '\n');
    try {
      send({ account: server.options.account, files: server.files, code });
      const raw = (await output.next()).value;
      if (!raw) throw Error('No QR decoded');
      const request = readLink(raw, server.options.account);
      bridge.scanBrowser.mockResolvedValueOnce(raw);
      bridge.authorizeQuietly.mockResolvedValueOnce(null);
      bridge.sealBrowser.mockImplementationOnce(async (n: string, hex: string) => {
        const key = createPublicKey({ key: { kty: 'RSA', n, e: 'AQAB' }, format: 'jwk' });
        return publicEncrypt({ key, oaepHash: 'sha256' }, Buffer.from(hex, 'hex')).toString('hex');
      });
      auth.mockResolvedValueOnce({ success: true });
      const approval = (await scanBrowser(async () => new DriveSession('lab', server.transport)))!;
      expect(approval.number).toBe(request.number);
      await approval.approve();
      const files = JSON.stringify(server.files);
      expect(files).not.toContain(raw);
      expect(files).not.toContain(code);
      expect(files).not.toContain(bridge.sealBrowser.mock.calls.at(-1)![1].slice(-64));
      send({ number: approval.number, files: server.files });
      expect((await exited)[0]).toBe(0);
    } finally { client.kill(); }
  }, 90000);

  it('pairs the built capture UI for quick note and link saves across popup closes', async () => {
    const code = await setup();
    await syncNow(server.session);
    const files = JSON.parse(execFileSync('python3', ['tests/fixtures/capture-pair.py'], {
      encoding: 'utf8', timeout: 150000,
      input: JSON.stringify({ account: server.options.account, code, files: server.files, quick: true }),
    }));
    expect(JSON.stringify(files)).not.toContain('Quick note');
    expect(JSON.stringify(files)).not.toContain('example.org');
    server.files.push(...files.slice(server.files.length));
    const incoming = await syncNow(server.session);
    expect(incoming.added).toBe(2);
    await incoming.apply!();
    expect((await syncNow(server.session)).apply).toBeUndefined();
    const entries = await notebook.getAllEntries();
    expect(entries).toHaveLength(3);
    expect(entries.flatMap(n => n.blocks)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'text', markdown: 'Quick note · বই পড়ি' }),
      expect.objectContaining({ kind: 'link', url: 'https://example.org/article' }),
    ]));
  }, 160000);

  it('pairs the built capture UI and restores an offline append after phone deletion exactly once', async () => {
    const code = await setup();
    await syncNow(server.session);
    const files = server.files.slice();
    await notebook.stageDelete('thread');
    await expect(syncNow(server.session)).rejects.toThrow('Undo');
    await notebook.expireDeletes(Date.now() + 10000);
    await syncNow(server.session);
    const deleted = server.files.slice(files.length);
    const result = JSON.parse(execFileSync('python3', ['tests/fixtures/capture-pair.py'], {
      encoding: 'utf8', timeout: 180000,
      input: JSON.stringify({ account: server.options.account, code, files, deleted }),
    }));
    expect(result.slice(0, server.files.length)).toEqual(server.files);
    const uploads = result.slice(server.files.length);
    expect(uploads).toHaveLength(2);
    server.files.push(...uploads);
    const incoming = await syncNow(server.session);
    expect(incoming).toMatchObject({ added: 2, removed: 0, reviews: 0 });
    expect(await notebook.getAllItems()).toEqual([]);
    await incoming.apply!();
    expect((await syncNow(server.session)).apply).toBeUndefined();
    expect(server.files).toHaveLength(result.length);
    expect(await pilotStatus()).toMatchObject({ pending: 0, review: 0 });
    const items = await notebook.getAllItems();
    expect(items).toHaveLength(1);
    expect(items[0].id).not.toBe('thread');
    expect(items[0].title).toBe('Recovered note');
    expect(items[0].dueDate).toBeUndefined();
    expect(items[0].place).toBeUndefined();
    expect(await notebook.getAllEntries()).toMatchObject([{ threadId: items[0].id,
      blocks: [{ kind: 'text', markdown: 'Offline during deletion · বই পড়ি।' }] }]);
  }, 190000);

  it('pairs the built capture UI, restarts offline and returns one quote to the phone', async () => {
    const { code, preview, originalFiles } = await separateSetup();
    await preview.confirm();
    await syncNow(server.session);
    const files = JSON.parse(execFileSync('python3', ['tests/fixtures/capture-pair.py'], {
      encoding: 'utf8', timeout: 180000,
      input: JSON.stringify({ account: server.options.account, code, files: server.files }),
    }));
    expect(files).toHaveLength(5);
    expect(files.slice(0, 2)).toEqual(originalFiles);
    server.files.push(files[4]);
    const incoming = await syncNow(server.session);
    expect(incoming.added).toBe(1);
    await incoming.apply!();
    await syncNow(server.session);
    const notes = await notebook.getAllEntries();
    expect(notes).toHaveLength(2);
    expect(notes.find(n => n.id !== 'initial')?.blocks).toMatchObject([
      { kind: 'text', markdown: 'Browser thought' },
      { kind: 'link', url: 'https://example.org/article' },
    ]);
  }, 190000);
}

it('persists the feed cursor, avoids idle scans and rescans once on expiry', async () => {
  const code = await setup();
  await syncNow(server.session);
  const { options } = server;
  options.lists = options.feed = options.reads = 0;
  const rev = () => db.prepare('SELECT revision FROM sync_journals').get()?.revision;
  const before = rev();
  await syncNow(server.session);
  expect(options).toMatchObject({ lists: 0, reads: 0, feed: 1 });
  expect(rev()).toBe(before);
  options.expire = true;
  await syncNow(server.session);
  expect(options).toMatchObject({ lists: 1, reads: 0, feed: 3 });
  const refreshed = rev();
  const { replica, provider } = await peer(code);
  const thread = replica.view().records.find(r => r.entity === 'thread')!;
  thread.data.title = 'Changed remotely';
  await replica.save([{ kind: 'put', record: thread }]);
  await replica.sync(provider);
  options.lists = options.reads = 0;
  options.invalid = true;
  await expect(syncNow(server.session)).rejects.toThrow('cursor');
  expect(rev()).toBe(refreshed);
  options.invalid = false;
  const next = await syncNow(server.session);
  expect(options).toMatchObject({ lists: 0, reads: 1 });
  expect((await notebook.getAllItems())[0].title).toBe('Private course');
  await next.apply!();
  expect((await notebook.getAllItems())[0].title).toBe('Changed remotely');
});

it('relays an authenticated offline exchange once, with explicit preview and Drive receipt', async () => {
  const code = await setup();
  await expect(phoneFile()).rejects.toThrow();
  await syncNow(server.session);
  const raw = await phoneFile();
  expect(raw).not.toContain('Private course');
  expect(raw).not.toContain(code);
  expect(() => readTransfer(raw, 'phone', 'wrong')).toThrow();
  await expect(previewFile(raw)).rejects.toThrow();
  const { vault, connection, packets } = readTransfer(raw, 'phone', code);
  const journal = new MemoryJournal();
  const browser = await Replica.open(vault, 'reader', journal);
  await browser.importTransfer(packets, 'phone');
  const thread = browser.view().records.find(r => r.entity === 'thread')!;
  thread.data.title = 'Offline relay';
  await browser.save([{ kind: 'put', record: thread }]);
  const state = (await journal.read())!;
  const response = exportTransfer('browser', connection, vault, state.packets.filter(p => state.pending.includes(p.id)));
  const bad = JSON.parse(response);
  bad.body.packets = [];
  await expect(previewFile(JSON.stringify(bad))).rejects.toThrow();
  await expect(previewFile(response.replace(connection.account, '99999'))).rejects.toThrow();
  const first = await previewFile(response);
  expect(first.changed).toBe(1);
  expect((await notebook.getAllItems())[0].title).toBe('Private course');
  await first.apply!();
  expect((await notebook.getAllItems())[0].title).toBe('Offline relay');
  await expect(first.apply!()).rejects.toThrow('preview');
  expect((await previewFile(response)).apply).toBeUndefined();
  expect((await pilotStatus())?.pending).toBe(1);
  await expect(phoneFile()).rejects.toThrow();
  await syncNow(server.session);
  expect((await pilotStatus())?.pending).toBe(0);
  expect(browser.pending).toBe(1);
  await browser.importTransfer(readTransfer(await phoneFile(), 'phone', { vault, connection }).packets, 'phone');
  expect(browser.pending).toBe(0);
  expect((await peer(code)).replica.view()).toEqual(browser.view());
});

if (process.env.CAPTURE_FILE) {
  it('pairs the built capture UI by file and imports each browser reply exactly once', async () => {
    const code = await setup();
    await syncNow(server.session);
    const targets = process.env.CAPTURE_FILE!.split(',');
    const replies = JSON.parse(execFileSync('python3', ['tests/fixtures/capture-file.py', ...targets], {
      encoding: 'utf8', timeout: 140000, input: JSON.stringify({ phone: await phoneFile(), code }),
    }));
    for (const target of targets) {
      const incoming = await previewFile(replies[target]);
      expect(incoming.added).toBe(1);
      await incoming.apply!();
      expect((await previewFile(replies[target])).apply).toBeUndefined();
    }
    expect((await pilotStatus())?.pending).toBe(targets.length);
    await syncNow(server.session);
    expect((await pilotStatus())?.pending).toBe(0);
    const records = (await peer(code)).replica.view().records;
    for (const target of targets) {
      expect(records.filter(r => r.entity === 'entry' && r.data.blocks.some(
        b => b.kind === 'text' && b.markdown === 'বই পড়ি · ' + target))).toHaveLength(1);
    }
  }, 150000);
}

if (process.env.CAPTURE_LAB === '1') {
  it('pairs the built capture UI and copies a whole browser notebook to the phone once', async () => {
    const code = await setup();
    await syncNow(server.session);
    const [first, second] = JSON.parse(execFileSync('python3', ['tests/fixtures/capture-copy.py'], {
      encoding: 'utf8', timeout: 140000, input: JSON.stringify({ phone: await phoneFile(), code, shots: process.env.SHOTS }),
    }));
    const incoming = await previewFile(first);
    expect(incoming).toMatchObject({ added: 80, removed: 0, changed: 0 });
    await incoming.apply!();
    // Edited and deleted on the phone in between. Neither is undone.
    const items = await notebook.getAllItems();
    const [renamed, dropped] = [items.find(i => i.title === 'Browser thread 3')!, items.find(i => i.title === 'Browser thread 4')!];
    await notebook.updatePartialItem(renamed.id, { title: 'Renamed on the phone', updatedAt: Date.now() });
    await notebook.stageDelete(dropped.id);
    await notebook.expireDeletes(Date.now() + 10000);
    const later = await previewFile(second);
    expect(later).toMatchObject({ added: 3, removed: 0, changed: 0 });
    await later.apply!();
    await syncNow(server.session);
    const titles = (await notebook.getAllItems()).map(i => i.title);
    expect(titles).toHaveLength(41);
    expect(titles).toEqual(expect.arrayContaining(['Renamed on the phone', 'Later thread', 'Browser thread 39']));
    expect(titles).not.toContain('Browser thread 4');
    const { replica } = await peer(code);
    expect(replica.view().conflicts).toEqual([]);
    expect(replica.view().records.filter(r => r.entity === 'thread')).toHaveLength(41);
  }, 150000);
}

if (process.env.CAPTURE_FILE) {
  it('pairs the built capture UI to resolve a conflict and shares only the selected change', async () => {
    const code = await setup();
    await syncNow(server.session);
    const { replica, provider } = await peer(code);
    const edited = replica.view().records.find(r => r.entity === 'thread')!;
    edited.data.title = 'Other device';
    await replica.save([{ kind: 'put', record: edited }]);
    await notebook.updatePartialItem('thread', { title: 'Phone edit', updatedAt: 2000 });
    await replica.sync(provider);
    const result = await syncNow(server.session);
    await result.apply?.();
    expect((await pilotStatus())?.review).toBe(1);
    const target = process.env.CAPTURE_FILE!.split(',')[0];
    const replies = JSON.parse(execFileSync('python3', ['tests/fixtures/capture-file.py', target], {
      encoding: 'utf8', timeout: 60000,
      input: JSON.stringify({ phone: await phoneFile(), code, resolve: 'Other device' }),
    }));
    const incoming = await previewFile(replies[target]);
    expect(incoming.reviews).toBe(0);
    await incoming.apply!();
    await syncNow(server.session);
    expect((await notebook.getAllItems())[0].title).toBe('Other device');
    expect((await peer(code)).replica.view().conflicts).toEqual([]);
  }, 70000);
}

it('retries a partially read change feed from its original position and refreshes after a day', async () => {
  const code = await setup();
  await syncNow(server.session);
  const { replica, provider } = await peer(code);
  const thread = replica.view().records.find(r => r.entity === 'thread')!;
  for (const title of ['First edit', 'Final edit']) {
    thread.data.title = title;
    await replica.save([{ kind: 'put', record: thread }]);
  }
  await replica.sync(provider);
  const { options } = server;
  options.paginate = options.failSecond = true;
  options.reads = options.feed = options.lists = 0;
  const revision = () => db.prepare('SELECT revision FROM sync_journals').get()?.revision;
  const before = revision();
  await expect(syncNow(server.session)).rejects.toThrow('busy');
  expect(revision()).toBe(before);
  expect(options).toMatchObject({ feed: 2, reads: 0, lists: 0 });
  options.failSecond = false;
  const update = await syncNow(server.session);
  await update.apply!();
  expect(options).toMatchObject({ feed: 4, reads: 2, lists: 0 });
  expect((await notebook.getAllItems())[0].title).toBe('Final edit');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86400001);
  try {
    await syncNow(server.session);
    expect(options).toMatchObject({ lists: 1, reads: 2 });
  } finally { clock.mockRestore(); }
});

it('keeps file restore separate from the upload queue even while paused', async () => {
  await setup();
  await syncNow(server.session);
  await notebook.commitCapture(note('unsent'));
  const before = await notebook.getAllEntries();
  const imported = { ...thread, title: 'Stale copy', updatedAt: Date.now() };
  for (const paused of [false, true]) {
    await pausePilot(paused);
    await expect(notebook.saveThreadsAndEntries([imported], [note('restored')]))
      .rejects.toBeInstanceOf(notebook.RestoreBlocked);
    expect(await notebook.getAllEntries()).toEqual(before);
    expect((await notebook.getAllItems())[0].title).toBe(thread.title);
    expect((await pilotStatus())?.pending).toBe(1);
    expect(server.files).toHaveLength(2);
  }
  await pausePilot(false);
  await syncNow(server.session);
  await disconnectPilot();
  await notebook.saveThreadsAndEntries([imported], [note('restored')]);
  expect(await notebook.getAllEntries()).toHaveLength(3);
  expect((await notebook.getAllItems())[0].title).toBe('Stale copy');
});

it('keeps pending writes through quota errors and exposes counts without personal data', async () => {
  await setup();
  const before = server.session.usage;
  server.options.status = 403;
  server.options.reason = 'storageQuotaExceeded';
  await expect(syncNow(server.session)).rejects.toThrow(/^Google Drive is full\..*sync again\.$/);
  server.options.reason = 'userRateLimitExceeded';
  await expect(syncNow(server.session)).rejects.toThrow('30 seconds');
  expect(server.session.usage).toEqual({ requests: before.requests + 2, uploads: before.uploads });
  expect((await pilotStatus())?.pending).toBe(1);
  server.options.status = 0;
  await syncNow(server.session);
  expect((await pilotStatus())?.pending).toBe(0);
  expect(server.session.usage.uploads).toBe(before.uploads + 1);
});

it('restores an old local backup without publishing a deleted thread on reconnection', async () => {
  const code = await setup();
  await syncNow(server.session);
  await notebook.stageDelete(thread.id);
  await notebook.expireDeletes(Date.now() + 10000);
  await syncNow(server.session);
  await disconnectPilot();
  await notebook.saveThreadsAndEntries([thread], [note('initial')]);
  const flow = await inspectDrive(server.session);
  const plan = await flow.prepare(code);
  expect(plan.removed).toBe(2);
  expect(plan.reviews).toBeGreaterThan(0);
  expect((await notebook.getAllEntries())).toHaveLength(1);
  await plan.confirm();
  await syncNow(server.session);
  expect((await peer(code)).replica.view().records).toEqual([]);
  expect((await pilotStatus())?.review).toBeGreaterThan(0);
});

if (process.env.CAPTURE_PREVIOUS) {
  it('upgrades an offline browser without exposing local notes or dropping a pending capture', async () => {
    const code = await setup();
    await syncNow(server.session);
    const raw = execFileSync('python3', ['tests/fixtures/capture-upgrade.py'], {
      encoding: 'utf8', timeout: 120000, input: JSON.stringify({ phone: await phoneFile(), code }),
    });
    const changes = await previewFile(raw);
    expect(changes.added).toBe(2);
    await changes.apply!();
    await syncNow(server.session);
    expect((await previewFile(raw)).apply).toBeUndefined();
    const records = (await peer(code)).replica.view().records;
    expect(records).toHaveLength(4);
    expect(JSON.stringify(records)).toContain('Second paired capture');
    expect(JSON.stringify(records)).toContain('Offline during upgrade · পড়ি');
    expect(JSON.stringify(records)).not.toContain('Local-only draft');
  }, 135000);
}

it('rehearses an independent compact notebook offline without changing Drive, SQLite or saved secrets', async () => {
  await setup();
  await syncNow(server.session);
  for (let i = 0; i < 12; i++) {
    await notebook.updatePartialItem('thread', { title: 'বাংলা ' + i, updatedAt: i + 100 });
  }
  await expect(checkHistory()).rejects.toThrow('waiting');
  await syncNow(server.session);
  const before = () => JSON.stringify([
    [...keys], server.files, server.session.usage,
    db.prepare('SELECT * FROM pilot_profile').all(), db.prepare('SELECT * FROM sync_journals').all(),
  ]);
  const original = before();
  server.options.offline = true;
  const stats = await checkHistory();
  expect(stats).toMatchObject({ records: 2, writers: 1, batches: 13, nextBatches: 1 });
  expect(stats.nextBytes).toBeLessThan(stats.bytes);
  expect(before()).toEqual(original);
  expect((await notebook.getAllItems())[0]).toMatchObject({ title: 'বাংলা 11', dueDate: 999 });
  expect(auth).not.toHaveBeenCalled();
});

const silent = async () => new DriveSession('lab', server.transport);
it('keeps one phone card for a browser save across duplicate Drive files, reloads and sync retries', async () => {
  const code = await setup();
  await syncNow(server.session);
  const { replica, provider } = await peer(code);
  const saved = capture({ title: 'Study', note: 'বই পড়ি', url: 'https://example.org/course', parent: '' }, 500);
  await replica.save(saved.edits);
  await replica.sync(provider);
  const batch = server.files.at(-1)!;
  server.files.push({ ...batch, id: 'extraDriveFile' });
  expect(await automaticSync(silent, () => false)).toBe('deferred');
  expect(await automaticSync(silent)).toBe('imported');
  async function checkCard() {
    const cards = await notebook.getAllItems();
    expect(cards.filter(item => item.id === saved.id)).toHaveLength(1);
    expect(cards).toHaveLength(2);
    expect(await notebook.ensureEntriesForItems(cards)).toHaveLength(0);
    expect((await notebook.getAllEntries()).filter(entry => entry.threadId === saved.id)).toHaveLength(1);
  }
  await checkCard();
  server.options.expire = true;
  expect((await syncNow(server.session)).apply).toBeUndefined();
  await notebook.updatePartialItem(saved.id, { title: 'Updated course' });
  expect(await automaticSync(silent)).toBe('current');
  await replica.sync(provider);
  const inBrowser = replica.view().records.filter(record => record.entity === 'thread' && record.data.id === saved.id);
  expect(inBrowser).toMatchObject([{ data: { title: 'Updated course' } }]);
  await replica.sync(provider);
  expect((await syncNow(server.session)).apply).toBeUndefined();
  await checkCard();
});

it('reports storage by parent, coalesces wakes and recovers after an offline edit', async () => {
  expect(await pilotLocations()).toBeNull();
  const get = vi.fn(silent);
  expect(await automaticSync(get)).toBe('skipped');
  await setup();
  expect((await pilotLocations())?.get('thread')).toBe('waiting');
  expect(await Promise.all([automaticSync(get), automaticSync(get)])).toEqual(['current', 'current']);
  expect(get).toHaveBeenCalledTimes(1);
  expect((await pilotLocations())?.get('thread')).toBe('drive');
  await notebook.commitCapture(note('later'));
  server.options.offline = true;
  expect(await automaticSync(get)).toBe('retry');
  expect((await pilotLocations())?.get('thread')).toBe('waiting');
  server.options.offline = false;
  expect(await automaticSync(get)).toBe('current');
  expect((await pilotLocations())?.get('thread')).toBe('drive');
  expect((await pilotStatus())?.pending).toBe(0);
});

it('avoids interactive prompts, wrong accounts, pause and disabled sync, even during consent', async () => {
  await setup();
  const get = vi.fn(silent);
  expect(await automaticSync(async () => null)).toBe('account');
  expect(await automaticSync(get)).toBe('skipped');
  await syncNow(server.session);
  await notebook.commitCapture(note('later'));
  const count = server.files.length;
  server.options.account = '55556666';
  expect(await automaticSync(get)).toBe('retry');
  server.options.account = '12345678';
  await pausePilot(true);
  expect(await automaticSync(get)).toBe('skipped');
  await pausePilot(false);
  expect(await automaticSync(async () => { await setAutomatic(false); return silent(); })).toBe('skipped');
  expect(await automaticSync(get)).toBe('skipped');
  expect(get).toHaveBeenCalledTimes(1);
  expect(server.files).toHaveLength(count);
  await setAutomatic(true);
  expect(await automaticSync(get)).toBe('current');
});

it('defers changes in editors, imports once and holds remote deletion for review', async () => {
  const code = await setup();
  await syncNow(server.session);
  const { replica, provider } = await peer(code);
  const record = replica.view().records.find(r => r.entity === 'thread')!;
  record.data.category = 'work';
  await replica.save([{ kind: 'put', record }]);
  await replica.sync(provider);
  expect(await automaticSync(silent, () => false)).toBe('deferred');
  expect((await notebook.getAllItems())[0].category).toBe('study');
  expect(await automaticSync(silent)).toBe('imported');
  expect(await automaticSync(silent)).toBe('current');
  expect((await notebook.getAllItems())[0].category).toBe('work');
  await replica.save([{ kind: 'delete', entity: 'thread', id: 'thread' }]);
  await replica.sync(provider);
  expect(await automaticSync(silent)).toBe('review');
  expect(await automaticSync(silent)).toBe('skipped');
  expect(await notebook.getAllItems()).toHaveLength(1);
});

it('requires a verified new key, preserves the old vault and never sends future changes to it', async () => {
  const old = await setup();
  await syncNow(server.session);
  const { replica, provider } = await peer(old);
  await notebook.commitCapture(note('before'));
  await syncNow(server.session);
  await pausePilot(true);
  auth.mockResolvedValue({ success: true });
  const move = await prepareRotation(await silent());
  expect(move.code).not.toBe(old);
  await expect(move.confirm('invalid')).rejects.toThrow('eight');
  await move.confirm(move.code.slice(-8));
  expect(await viewRecoveryCode()).toBe(move.code);
  expect((await pilotStatus())?.paused).toBe(false);
  expect((await pilotLocations())?.get('thread')).toBe('drive');
  await notebook.commitCapture(note('future'));
  expect(await automaticSync(silent)).toBe('current');
  await replica.sync(provider);
  expect(replica.view().records.some(r => r.data.id === 'before')).toBe(true);
  expect(replica.view().records.some(r => r.data.id === 'future')).toBe(false);
  const { vault, header } = await server.session.openWithCode(server.options.account, parseEnvelope(server.files[0].body), move.code);
  const browser = await Replica.open(vault, 'new-reader', new MemoryJournal());
  await browser.sync(server.session.provider(server.options.account, header, []));
  expect(browser.view().records.some(r => r.data.id === 'future')).toBe(true);
});

it('stops a vault move if a peer writes during confirmation', async () => {
  const code = await setup();
  await syncNow(server.session);
  const { replica, provider } = await peer(code);
  await pausePilot(true);
  auth.mockResolvedValue({ success: true });
  const move = await prepareRotation(await silent());
  await replica.save([{ kind: 'delete', entity: 'thread', id: 'thread' }]);
  await replica.sync(provider);
  await expect(move.confirm(move.code.slice(-8))).rejects.toThrow('Other devices');
  expect(await viewRecoveryCode()).toBe(code);
  expect((await pilotStatus())?.paused).toBe(true);
});

if (process.env.CAPTURE_LAB === '1') {
  it('pairs the built capture UI for trusted background sync, menu saves and lock across restarts', async () => {
    const code = await setup();
    await syncNow(server.session);
    const files = JSON.parse(execFileSync('python3', ['tests/fixtures/capture-auto.py'], {
      encoding: 'utf8', timeout: 190000, input: JSON.stringify({ phone: await phoneFile(), code,
        files: server.files, account: server.options.account }),
    }));
    expect(JSON.stringify(files)).not.toMatch(/Passage|toolbar|example\.(net|org)/);
    server.files.push(...files.slice(server.files.length));
    const incoming = await syncNow(server.session);
    expect(incoming.added).toBe(6);
    await incoming.apply!();
    expect((await syncNow(server.session)).apply).toBeUndefined();
    const cards = await notebook.getAllItems();
    expect(cards.some(item => item.category === 'ideas')).toBe(true);
    expect(cards.filter(item => item.content === 'Passage · বই')).toHaveLength(1);
    expect((await notebook.getAllEntries()).flatMap(entry => entry.blocks)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'text', markdown: 'Passage · বই' }),
      expect.objectContaining({ kind: 'link', url: 'https://example.net/link?item=1' }),
      expect.objectContaining({ kind: 'link', url: 'https://example.org/read?p=2' }),
    ]));
  }, 200000);
}

it('seeds a larger phone notebook atomically, reopens and rehearses recovery', async () => {
  for (let i = 0; i < 150; i++) await notebook.commitCapture(note('extra-' + i));
  const code = await setup();
  await syncNow(server.session);
  const { replica } = await peer(code);
  expect(replica.recordCount).toBe(152);
  expect(readTransfer(await phoneFile(), 'phone', code).packets).toHaveLength(1);
  expect(await checkHistory()).toMatchObject({ records: 152, nextBatches: 1 });
  expect((await syncNow(server.session)).added).toBe(0);
  expect((await pilotStatus())?.pending).toBe(0);
}, 20000);

it('keeps oversized setup local before publishing an empty Drive vault', async () => {
  for (let i = 0; i < 12; i++) {
    await notebook.commitCapture({ ...note('large-' + i),
      blocks: [{ kind: 'text', blockId: 'block', markdown: 'ব'.repeat(62000) }] });
  }
  const flow = await inspectDrive(server.session);
  await expect(flow.prepare(flow.code!.slice(-8))).rejects.toThrow('too large for one encrypted setup');
  expect(server.files).toHaveLength(0);
  expect(keys.size).toBe(0);
  expect(await pilotStatus()).toBeNull();
  expect((await notebook.getAllItems())[0].title).toBe(thread.title);
});

it('accepts 130 browser edits, then exports the whole history without replaying uploads', async () => {
  const code = await setup();
  await syncNow(server.session);
  const { replica, provider } = await peer(code);
  const remote = replica.view().records.find(r => r.entity === 'thread')!;
  for (let i = 1; i <= 130; i++) {
    remote.data.title = 'Browser edit ' + i;
    await replica.save([{ kind: 'put', record: remote }]);
  }
  await replica.sync(provider);
  const preview = await syncNow(server.session);
  expect(preview.changed).toBe(1);
  await preview.apply!();
  expect((await notebook.getAllItems()).map(i => i.title)).toEqual(['Browser edit 130']);
  expect(readTransfer(await phoneFile(), 'phone', code).packets).toHaveLength(131);
  const before = server.files.length;
  expect((await syncNow(server.session)).changed).toBe(0);
  expect(server.files).toHaveLength(before);
  expect((await peer(code)).replica.view()).toEqual(replica.view());
}, 30000);

it('stores a large baseline as small sealed chunks and refuses a damaged chunk', async () => {
  for (let i = 0; i < 6; i++) {
    await notebook.commitCapture({ ...note('large-' + i),
      blocks: [{ kind: 'text', blockId: 'block', markdown: 'ব'.repeat(62000) }] });
  }
  const code = await setup();
  const sizes = db.prepare('SELECT count(*) AS n, max(length(body)) AS max, sum(length(body)) AS bytes FROM sync_packet_parts').get()!;
  expect(Number(sizes.bytes)).toBeGreaterThan(1000000);
  expect(Number(sizes.max)).toBeLessThanOrEqual(131072);
  expect(Number(db.prepare('SELECT length(bytes) AS n FROM sync_journals').get()!.n)).toBeLessThan(4096);
  await syncNow(server.session);
  expect((await peer(code)).replica.recordCount).toBe(8);
  expect((await checkHistory()).records).toBe(8);
  expect(readTransfer(await phoneFile(), 'phone', code).packets).toHaveLength(1);
  expect(db.prepare('SELECT count(*) AS n FROM sync_packet_parts').get()!.n).toBe(sizes.n);
  db.exec('UPDATE sync_packet_parts SET body=zeroblob(length(body)) WHERE part=1');
  expect((await pilotStatus())?.locked).toBe(true);
  await expect(syncNow(server.session)).rejects.toThrow();
  expect(await notebook.getAllEntries()).toHaveLength(7);
  await disconnectPilot();
  expect(db.prepare('SELECT count(*) AS n FROM sync_packet_parts').get()!.n).toBe(0);
}, 30000);

it('rolls back a partially appended packet and keeps the local save for one retry', async () => {
  const code = await setup();
  await syncNow(server.session);
  const before = db.prepare('SELECT revision FROM sync_journals').get();
  db.exec("CREATE TRIGGER partial BEFORE INSERT ON sync_packet_parts WHEN NEW.part=1 BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  await notebook.commitCapture({ ...note('offline-large'),
    blocks: [{ kind: 'text', blockId: 'block', markdown: 'ব'.repeat(60000) }] });
  expect(db.prepare('SELECT revision FROM sync_journals').get()).toEqual(before);
  expect(db.prepare('SELECT count(*) AS n FROM sync_packet_parts').get()!.n).toBe(1);
  expect(await pilotStatus()).toMatchObject({ dirty: true, locked: false });
  db.exec('DROP TRIGGER partial');
  await syncNow(server.session);
  await syncNow(server.session);
  expect((await peer(code)).replica.view().records.filter(r => r.data.id === 'offline-large')).toHaveLength(1);
}, 20000);

it('folds a full confirmed log to take one more edit, then still moves to a new key', async () => {
  const code = await setup();
  await syncNow(server.session);
  for (let i = 0; i < 4; i++) {
    await notebook.updatePartialItem('thread', { title: 'ব'.repeat(157000) + i, updatedAt: i + 2 });
  }
  await syncNow(server.session);
  expect((await pilotStatus())!.historyPercent).toBeGreaterThanOrEqual(75);
  await notebook.updatePartialItem('thread', { title: 'ব'.repeat(157000) + 'last', updatedAt: 10 });
  expect(await pilotStatus()).toMatchObject({ dirty: false, pending: 1 });
  expect((await pilotStatus())!.historyPercent).toBeLessThan(60);
  expect((await peer(code)).replica.view().records).toHaveLength(2);
  await syncNow(server.session);
  await pausePilot(true);
  auth.mockResolvedValue({ success: true });
  const move = await prepareRotation(await silent());
  await move.confirm(move.code.slice(-8));
  expect(await pilotStatus()).toMatchObject({ dirty: false, pending: 0, paused: false });
  expect((await pilotStatus())!.historyPercent).toBeLessThan(30);
  expect((await checkHistory()).batches).toBe(1);
  expect((await notebook.getAllItems())[0].title.endsWith('last')).toBe(true);
  await notebook.updatePartialItem('thread', { title: 'After the move', updatedAt: 11 });
  await syncNow(server.session);
  expect(JSON.stringify((await peer(code)).replica.view()).includes('After the move')).toBe(false);
}, 40000);

const titled = (replica: Replica, title: string) => {
  const t = replica.view().records.find(r => r.entity === 'thread' && r.data.id === 'thread')!;
  if (t.entity === 'thread') t.data.title = title;
  return replica.save([{ kind: 'put', record: t }]);
};
const packets = () => server.files.filter(f => f.name.startsWith('mnemo-b1-'));
const bases = () => server.files.filter(f => f.name.startsWith('mnemo-base-v1-'));

it('keeps syncing far past 512 changes on both ends, and a new device needs few downloads', async () => {
  const code = await setup();
  await syncNow(server.session);
  const { replica, journal, vault, header } = await peer(code);
  const provider = async () => server.session.provider(server.options.account, header, confirmed((await journal.read())!), 'changes');
  for (let round = 0; round < 4; round++) {
    for (let i = 0; i < 200; i++) await titled(replica, 'Round ' + round + ' edit ' + i);
    await replica.sync(await provider());
    const incoming = await syncNow(server.session);
    await incoming.apply!();
    await notebook.commitCapture(note('phone-' + round));
    await syncNow(server.session);
    await replica.sync(await provider());
  }
  expect(packets().length).toBeGreaterThan(800);
  expect((await notebook.getAllItems())[0].title).toBe('Round 3 edit 199');
  expect(await pilotStatus()).toMatchObject({ dirty: false, pending: 0, review: 0 });
  // Neither carries more than the notes and the latest changes.
  expect(Number(db.prepare('SELECT count(*) AS n FROM sync_packet_parts').get()!.n)).toBeLessThan(300);
  expect((await journal.read())!.packets.length).toBeLessThan(300);
  // The shared copies are few, sealed, and none of the originals is gone.
  expect(bases().length).toBeGreaterThan(0);
  expect(bases().length).toBeLessThan(6);
  expect(JSON.stringify(server.files)).not.toMatch(/Round|phone-/);

  server.options.reads = 0;
  const fresh = await Replica.open(vault, 'fresh', new MemoryJournal());
  await fresh.sync(server.session.provider(server.options.account, header, [], 'changes'));
  expect(server.options.reads).toBeLessThan(400);
  expect(fresh.view().records).toEqual(replica.view().records);
  // A restart, a day later: every original must still be there.
  const checkpoint = (await journal.read())!;
  const again = await Replica.open(vault, 'peer', journal);
  await again.sync(server.session.provider(server.options.account, header, confirmed(checkpoint), true));
  const [gone] = server.files.splice(server.files.indexOf(packets()[5]), 1);
  await expect(again.sync(server.session.provider(server.options.account, header, confirmed(checkpoint), true))).rejects.toThrow('missing');
  server.files.push(gone);

  // A phone that reconnects starts from the same place, and so does a file.
  const file = readTransfer(await phoneFile(), 'phone', code);
  const offline = await Replica.open(vault, 'offline', new MemoryJournal());
  await offline.importTransfer(file.packets, 'phone', file.base);
  expect(offline.view().records).toEqual(replica.view().records);
  await disconnectPilot();
  const setupAgain = await (await inspectDrive(server.session)).prepare(code);
  await setupAgain.confirm();
  await syncNow(server.session);
  expect(await notebook.getAllEntries()).toHaveLength(5);
  expect((await peer(code)).replica.view().conflicts).toEqual([]);
}, 60000);

it('sends what is waiting first when a long time offline has used all the room', async () => {
  const code = await setup();
  await syncNow(server.session);
  for (let i = 0; i < 4; i++) {
    await notebook.updatePartialItem('thread', { title: 'ব'.repeat(150000) + i, updatedAt: i + 2 });
  }
  // The last one is only in the phone's own database.
  await notebook.updatePartialItem('thread', { title: 'ব'.repeat(150000) + 'last', updatedAt: 9 });
  expect(await pilotStatus()).toMatchObject({ dirty: true });
  const { replica } = await peer(code);
  await replica.save([{ kind: 'put', record: { version: 1, entity: 'thread', data: { id: 'theirs', title: 'Theirs',
    category: 'study', status: 'active', tags: [], createdAt: 1, updatedAt: 1 } } }]);
  await replica.sync(server.session.provider(server.options.account, (await server.session.header())!, []));
  const incoming = await syncNow(server.session);
  expect(incoming).toMatchObject({ added: 1, removed: 0, changed: 0 });
  await incoming.apply!();
  expect(await pilotStatus()).toMatchObject({ dirty: false, pending: 0 });
  const seen = (await peer(code)).replica.view().records.flatMap(r => r.entity === 'thread' ? [r.data.title.slice(-6)] : []);
  expect(seen.sort()).toEqual(['Theirs', 'ববlast']);
}, 40000);
