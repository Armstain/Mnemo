import { fitsHistory, MAX_HISTORY_BYTES, MAX_HISTORY_PACKETS, MAX_RECORDS } from '../../packages/sync-core/limits';
import type { SQLiteDatabase } from 'expo-sqlite';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { authenticateAsync } from 'expo-local-authentication';
import { Platform } from 'react-native';
import { requireNativeModule } from 'expo';
import { bytesToHex, equalBytes, hexToBytes } from '@noble/ciphers/utils.js';
import { readLink } from '@/packages/sync-core/browser-link';
import { syncEvent } from './events';
import { locations, type Location } from '@/packages/sync-core/location';
import { pilotTransaction } from '@/lib/db';
import { randomId, type Packet, type Vault } from '@/packages/sync-core/batch';
import { packetJournal } from '@/packages/sync-core/packet-journal';
import { phoneSlot, sqliteSlot } from '@/packages/sync-core/sqlite-slot';
import { confirmed, foldedIn, Replica, type Checkpoint, type Journal } from '@/packages/sync-core/replica';
import { difference, recordKey } from '@/packages/sync-core/fields';
import { encodeRecord } from '@/packages/sync-core/notebook';
import { DriveSession, PilotError, type Account } from '@/packages/sync-core/drive-provider';
import { createVault, normalizeCode, parseEnvelope, recoverVault, type Envelope } from '@/packages/sync-core/vault';
import { exportTransfer, readTransfer } from '@/packages/sync-core/transfer';
import { choose, reviews } from '@/packages/sync-core/review';
import { makeSnapshot, readSnapshot, rehearseSnapshot } from '@/packages/sync-core/snapshot';
import type { Change } from './local-changes';
import { changesFor, holdBack, project, toRows, type Rows } from './projection';

const random = (n: number) => Crypto.getRandomValues(new Uint8Array(n));
const secret = (device: string) => 'mnemo.sync.v1.' + device;
const hint = (device: string) => 'mnemo.account.v1.' + device;
const recoverySecret = (device: string) => 'mnemo.recovery.v1.' + device;
async function forgetSecrets(device: string) {
  await Promise.all([secret(device), recoverySecret(device), hint(device)].map(key => SecureStore.deleteItemAsync(key)));
}

type Profile = {
  device: string; account: string; header: string; paused: number; dirty: number; last: number;
};
const schema = `CREATE TABLE IF NOT EXISTS pilot_profile (
  slot INTEGER PRIMARY KEY CHECK(slot=1), device TEXT NOT NULL, account TEXT NOT NULL,
  header TEXT NOT NULL, paused INTEGER DEFAULT 0, dirty INTEGER DEFAULT 0, last INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pilot_auto (
  device TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, attention TEXT
)`;
async function profile(db: SQLiteDatabase) {
  await db.execAsync(schema);
  return db.getFirstAsync<Profile>('SELECT * FROM pilot_profile WHERE slot=1');
}
async function options(db: SQLiteDatabase, device: string) {
  return await db.getFirstAsync<{ enabled: number; attention?: string }>(
    'SELECT enabled,attention FROM pilot_auto WHERE device=?', device) ?? { enabled: 1 };
}

export async function automaticEnabled() {
  return pilotTransaction(async db => {
    const p = await profile(db);
    return !!p && !p.paused && !!(await options(db, p.device)).enabled;
  });
}

let unattended: DriveSession | undefined;
let generation = 0;
function interrupt() {
  generation++;
  unattended?.close();
}
export async function setAutomatic(enabled: boolean) {
  interrupt();
  await pilotTransaction(async db => {
    const p = await profile(db);
    if (!p) throw stale();
    await db.runAsync('INSERT OR REPLACE INTO pilot_auto(device,enabled) VALUES(?,?)', p.device, Number(enabled));
  });
  syncEvent('settings');
}

export function pilotLocations() {
  return pilotTransaction(async (db, read) => {
    const p = await profile(db);
    if (!p) return null;
    const vault = await unlock(p);
    const store = await journal(db, p.device, vault);
    if (!await store.read()) throw stale();
    const replica = await Replica.open(vault, p.device, store, random);
    const view = replica.view();
    const result = locations(replica, view.records, true);
    const rows = await read();
    if (p.dirty || view.waiting.length) return new Map(rows.items.map(i => [i.id, 'check' as Location]));
    for (const i of rows.items) if (!result.has(i.id)) result.set(i.id, 'local');
    const { held } = holdBack(rows, replica.keys);
    for (const id of [...held.items.map(i => i.id), ...held.entries.map(e => e.threadId)]) result.set(id, 'waiting');
    return result;
  });
}

async function unlock(p: Profile): Promise<Vault> {
  const raw = await SecureStore.getItemAsync(secret(p.device));
  if (!raw) throw new PilotError('Phone key unavailable. Back up your notes, disconnect and use the recovery code.');
  const { id, epoch } = parseEnvelope(p.header);
  return { id, epoch, key: hexToBytes(raw) };
}
async function journal(db: SQLiteDatabase, device: string, vault: Vault) {
  const storage = packetJournal(await phoneSlot(db, device), vault, device, 'phone', random);
  // Scope the cache to this one SQLite transaction, never across commands.
  let cached: Checkpoint | undefined;
  return {
    async read() { return cached ??= await storage.read(); },
    async replace(expected: number, next: Checkpoint) {
      checkHistorySize(next.packets);
      await storage.replace(expected, next);
      cached = next;
    },
  };
}

// Called on the same connection inside the original notebook transaction.
// If sync is unavailable, keep the local save and a durable rescan flag.
// No incoming changes may be applied until this difference is staged.
export async function stagePilotChanges(db: SQLiteDatabase, device: string, changes: Change[], rows: Rows) {
  const p = await profile(db);
  if (!p || p.device !== device) throw Error('Missing pilot profile');
  if (p.dirty) return;
  try {
    const vault = await unlock(p);
    const store = await journal(db, device, vault);
    if (!await store.read()) throw Error('Missing journal');
    const replica = await Replica.open(vault, device, store, random);
    const keys = new Set(changes.map(c => c.entity + '/' + c.id));
    const edits = changesFor(replica.recordsFor(keys), rows, changes, replica.keys);
    if (edits.length) await replica.save(edits);
  } catch {
    await db.runAsync('UPDATE pilot_profile SET dirty=1 WHERE slot=1');
  }
}

function pressure(checkpoint: Checkpoint) {
  const bytes = checkpoint.packets.reduce((total, p) => total + p.bytes.length, 0);
  return Math.floor(100 * Math.max(bytes / MAX_HISTORY_BYTES, checkpoint.packets.length / MAX_HISTORY_PACKETS));
}

export function pilotStatus() {
  return pilotTransaction(async db => {
    const p = await profile(db);
    if (!p) return null;
    const mode = await options(db, p.device);
    const base = { automatic: !!mode.enabled, attention: mode.attention, paused: !!p.paused, last: p.last, dirty: !!p.dirty, account: p.account.slice(-4) };
    try {
      const vault = await unlock(p);
      const store = await journal(db, p.device, vault);
      const checkpoint = await store.read();
      if (!checkpoint) throw Error();
      const replica = await Replica.open(vault, p.device, store, random);
      const choices = reviews(replica.view());
      return { ...base, pending: replica.pending, locked: false, historyPercent: pressure(checkpoint),
        writers: replica.writers(), choices, review: choices.length };
    } catch {
      return { ...base, locked: true, historyPercent: 0, pending: 0, review: 0, writers: [], choices: [] };
    }
  });
}

export async function pausePilot(paused: boolean) {
  interrupt();
  await pilotTransaction(async db => {
    await db.runAsync('UPDATE pilot_profile SET paused=? WHERE slot=1', Number(paused));
  });
  syncEvent('settings');
}

// A local, read-only exercise. Hold the SQLite transaction only while taking
// a consistent copy. Do not block edits or contact Drive during verification.
export async function checkHistory() {
  const { checkpoint, account, vault, rows } = await pilotTransaction(async (db, read) => {
    const p = await profile(db);
    if (!p || !p.last || p.dirty) throw new PilotError('Finish syncing before checking history.');
    const vault = await unlock(p);
    const checkpoint = await (await journal(db, p.device, vault)).read();
    if (!checkpoint || checkpoint.pending.length) throw new PilotError('Sync waiting changes first.');
    const rows = await read();
    checkRows(rows);
    return { checkpoint, account: p.account, vault, rows };
  });
  try {
    const next = createVault(account, random);
    const snapshot = await makeSnapshot(vault, next.vault, checkpoint, random);
    const recovered = recoverVault(next.header, account, next.code);
    const result = await rehearseSnapshot(recovered, snapshot, checkpoint, random, records => {
      if (changesFor(records, rows).length) throw stale();
    });
    await pilotTransaction(async (db, read) => {
      const p = await profile(db);
      if (!p || p.device !== checkpoint.device || p.dirty ||
          (await (await sqliteSlot(db, p.device)).load())?.revision !== checkpoint.revision ||
          JSON.stringify(await read()) !== JSON.stringify(rows)) throw stale();
    });
    return result;
  } catch (error) {
    if (error instanceof PilotError) throw error;
    throw new PilotError('Could not verify the compact copy. Sync and review changes first. Your history is unchanged.');
  }
}

// Only the explicit reveal action reads this entry. No device prompt or
// recovery code is needed by background saves, status checks or sync.
async function confirmOwner(link: boolean) {
  if (Platform.OS === 'android' && Number(Platform.Version) < 30) {
    const prompt = requireNativeModule<{ confirmScreenLock(): Promise<boolean> }>('MnemoProbe');
    if (!await prompt.confirmScreenLock()) throw new PilotError(link ? 'Confirm your phone screen lock to pair.' : 'Confirm your phone screen lock to view the recovery code.');
  } else {
    const auth = await authenticateAsync({
      promptMessage: link ? 'Approve browser access to Mnemo' : 'View Mnemo recovery code',
      biometricsSecurityLevel: 'strong',
      disableDeviceFallback: false,
    }).catch(() => null);
    if (!auth?.success) {
      if (auth?.error === 'not_enrolled') throw new PilotError(link ? 'Set up a phone screen lock to pair.' : 'Set up a phone screen lock to view the recovery code.');
      throw new PilotError(link ? 'Pairing cancelled.' : 'Authentication did not finish. The code stays hidden.');
    }
  }
}

type BrowserBridge = {
  scanBrowser(): Promise<string | null>;
  authorizeQuietly(email: string): Promise<string | null>;
  sealBrowser(modulus: string, payload: string): Promise<string>;
};

export async function scanBrowser(connect: () => Promise<DriveSession>) {
  const before = await pilotTransaction(db => profile(db));
  if (!before || before.paused) throw new PilotError('Connect and resume sync first.');
  const bridge = requireNativeModule<BrowserBridge>('MnemoProbe');
  const raw = await bridge.scanBrowser().catch(() => {
    throw new PilotError('Scanner unavailable. Check Google Play services or choose recovery code in the extension.');
  });
  if (raw === null) return;
  const link = readLink(raw, before.account);
  let used = false;
  async function current() {
    const p = await pilotTransaction(db => profile(db));
    if (!p || p.paused || p.device !== before!.device || p.header !== before!.header || p.account !== before!.account) throw stale();
    link.check();
    return p;
  }
  return {
    number: link.number,
    async approve() {
      if (used) throw new PilotError('Scan a fresh QR.');
      used = true;
      link.check();
      await confirmOwner(true);
      const p = await current();
      const email = await SecureStore.getItemAsync(hint(p.device));
      const token = await bridge.authorizeQuietly(email ?? '').catch(() => null);
      const session = token ? new DriveSession(token) : await connect();
      try {
        const header = parseEnvelope(p.header);
        await session.verify(p.account, header);
        if (await session.browserReply(link.id)) throw new PilotError('Already approved. Show a new QR to retry.');
        const vault = await unlock(await current());
        try {
          const sealed = await bridge.sealBrowser(link.modulus, link.proof(header) + bytesToHex(vault.key))
            .catch(() => { throw new PilotError('Cannot secure the connection. Scan a new QR.'); });
          await current();
          await session.approveBrowser(link.id, header, sealed);
        } finally { vault.key.fill(0); }
      } finally { session.close(); }
    },
  };
}

export async function viewRecoveryCode() {
  const before = await pilotTransaction(db => profile(db));
  if (!before) throw new PilotError('Connect this phone before viewing its recovery code.');
  await confirmOwner(false);
  return pilotTransaction(async db => {
    const current = await profile(db);
    if (!current || current.device !== before.device || current.header !== before.header ||
        current.account !== before.account) throw stale();
    const code = await SecureStore.getItemAsync(recoverySecret(current.device));
    if (!code) throw new PilotError('No recovery code was saved by the earlier app. Stay connected and export an encrypted backup before disconnecting.');
    try { recoverVault(parseEnvelope(current.header), current.account, code); }
    catch { throw new PilotError('This saved code could not be verified. Stay connected and back up your notes.'); }
    return code;
  });
}

export async function disconnectPilot() {
  interrupt();
  const device = await pilotTransaction(async db => {
    const p = await profile(db);
    if (!p) return;
    await db.runAsync('DELETE FROM sync_journals WHERE name=?', p.device);
    await db.execAsync('DELETE FROM pilot_auto; DELETE FROM pilot_profile; DELETE FROM vault_state; DELETE FROM pending_ops;');
    return p.device;
  });
  syncEvent('settings');
  if (device) await forgetSecrets(device);
}

function memory(initial?: Checkpoint) {
  let checkpoint = initial;
  const store: Journal = {
    async read() { return checkpoint; },
    async replace(expected, next) {
      if (expected !== (checkpoint?.revision ?? 0)) throw Error('Concurrent session');
      checkHistorySize(next.packets);
      checkpoint = next;
    },
  };
  return store;
}

class Full extends PilotError {}
const stale = () => new PilotError('The notebook changed. Open a fresh preview before continuing.');
function checkHistorySize(packets: Packet[]) {
  if (!fitsHistory(packets)) throw new Full('There is no room for more synced changes. Your notes on this phone are safe. Sync now, or remove large notes you no longer need.');
}

// With `known`, only a note sync has already seen has to finish first.
function checkRows(rows: Rows, known?: ReadonlySet<string>) {
  const { items, entries } = known ? holdBack(rows, known).ready : rows;
  if (entries.some(e => e.pending) || items.some(i => i.pending)) {
    throw new PilotError('Finish processing pending notes before syncing.');
  }
  if (rows.items.length + rows.entries.length > MAX_RECORDS) throw new PilotError('Sync supports up to ' + MAX_RECORDS + ' threads and entries combined.');
}

function preview(rows: Rows, replica: Replica) {
  const view = replica.view();
  if (view.waiting.length) throw new PilotError('Drive history is incomplete. Retry when the other device has finished.');
  const current = new Map(view.records.map(r => [recordKey(r), r]));
  const known = new Set(current.keys());
  const { ready, held } = holdBack(rows, known);
  const prior = project(ready);
  const removed = prior.filter(r => !current.has(recordKey(r)));
  const changed = prior.filter(r => {
    const next = current.get(recordKey(r));
    return next && difference(r, next).length;
  });
  const next = toRows(view.records, rows);
  checkRows(next, known);
  return {
    held: held.entries.length,
    rows: next, removed: removed.length, changed: changed.length,
    added: current.size - prior.length + removed.length, matching: prior.length - changed.length - removed.length,
    reviews: reviews(view).length,
  };
}

export async function inspectDrive(session: DriveSession) {
  const account = await session.account();
  const remote = await session.header();
  function makeSetup(separate: boolean) {
    let fresh: ReturnType<typeof createVault> | undefined;
    try { fresh = !remote || separate ? createVault(account.id, random) : undefined; }
    catch { throw new PilotError('This phone could not create a recovery code. No data was uploaded. (D13)'); }
    return {
      account, separate, code: fresh?.code,
      async prepare(input: string) {
        if (fresh && normalizeCode(input) !== fresh.code.slice(-8)) throw new PilotError('Check the last eight characters.');
        const code = fresh?.code ?? normalizeCode(input);
        const { header, vault } = fresh ?? await session.openWithCode(account.id, remote!, code);
        return prepareSetup(session, account, header, vault, code, !!fresh, separate ? remote : undefined);
      },
    };
  }
  return {
    ...makeSetup(false),
    startFresh: remote ? () => makeSetup(true) : undefined,
  };
}

async function seedNotebook(replica: Replica, records: ReturnType<typeof project>) {
  if (!records.length) return;
  try {
    await replica.save(records.map(record => ({ kind: 'put', record })));
  } catch (error) {
    if (error instanceof Error && /Sync transaction too large|Notebook record too large/.test(error.message)) {
      throw new PilotError('This notebook is too large for one encrypted setup. Keep a local backup. Nothing was uploaded.');
    }
    throw error;
  }
}

async function prepareSetup(session: DriveSession, account: Account, header: Envelope, vault: Vault,
  code: string, fresh: boolean, original?: Envelope) {
  const rows = await pilotTransaction(async (db, read) => {
    if (await profile(db)) throw stale();
    return read();
  });
  checkRows(rows);
  const records = project(rows);
  const device = randomId(random);
  const scope = { id: vault.id, epoch: vault.epoch };
  const initial: Checkpoint = { version: 1, device, revision: 0, scope, packets: [], pending: [], cursor: null };
  const received = memory(initial);
  const remote = await Replica.open(vault, device, received, random);
  if (!fresh) await remote.receive(session.provider(account.id, header, []));
  const { packets, base, unshared } = (await received.read())!;
  const remoteView = remote.view();
  if (remoteView.waiting.length) throw new PilotError('Incomplete remote history. Retry later.');
  const store = memory(initial);
  const replica = await Replica.open(vault, device, store, random);
  const existing = new Map(remoteView.records.map(r => [recordKey(r), r]));
  // Seed independent local edits before merging history. Never give the phone
  // causal credit for seeing edits that were made before pairing.
  const seed = records.filter(r => difference(existing.get(recordKey(r)), r).length);
  const parents = new Set(seed.flatMap(r => r.entity === 'entry' ? [r.data.threadId] : []));
  const seeded = new Set(seed);
  const selected = records.filter(r => seeded.has(r) || (r.entity === 'thread' && parents.has(r.data.id)));
  await seedNotebook(replica, selected);
  const staged = (await store.read())!;
  const merged = { ...staged, packets: [...staged.packets, ...packets], revision: 1,
    ...(base ? { base } : {}), ...(unshared ? { unshared } : {}) };
  checkHistorySize(merged.packets);
  const combined = await Replica.open(vault, device, memory(merged), random);
  const { rows: next, ...summary } = preview(rows, combined);
  let confirming = false;
  return {
    attachments: records.reduce((n, r) => n + (r.entity === 'entry'
      ? r.data.blocks.filter(b => b.kind === 'local').length : 0), 0),
    ...summary, threads: rows.items.length, entries: rows.entries.length, outgoing: seed.length,
    bytes: selected.reduce((n,r) => n + encodeRecord(r).length, 0),
    async confirm() {
      if (confirming) throw stale();
      confirming = true;
      try {
        await pilotTransaction(async (db, read) => {
          if (await profile(db) || JSON.stringify(await read()) !== JSON.stringify(rows)) throw stale();
        });
        // Save both secrets before publishing any new header. Failed setup
        // leaves the old vault and notebook untouched. Retries use the same IDs.
        await SecureStore.setItemAsync(secret(device), bytesToHex(vault.key));
        await SecureStore.setItemAsync(recoverySecret(device), code);
        const email = session.accountHint(account.id);
        if (email) await SecureStore.setItemAsync(hint(device), email).catch(() => {});
        if (original) await session.createSeparateVault(account.id, original, header);
        else await session.verify(account.id, header, fresh);
        await pilotTransaction(async (db, read, apply) => {
          if (await profile(db) || JSON.stringify(await read()) !== JSON.stringify(rows)) throw stale();
          await db.runAsync('INSERT INTO pilot_profile(slot,device,account,header) VALUES(1,?,?,?)',
            device, account.id, JSON.stringify(header));
          await db.runAsync('INSERT INTO vault_state(slot,vault_id,device_id) VALUES(1,?,?)', 'pilot-' + vault.id, device);
          await (await journal(db, device, vault)).replace(0, merged);
          if (packets.length) await apply(next);
        });
        syncEvent('settings');
      } catch (e) {
        await forgetSecrets(device);
        confirming = false;
        throw e;
      }
    },
  };
}

// Network exchange runs on a detached snapshot. Compare versions and local
// rows again before applying results, including after user review.
export function phoneFile() {
  return pilotTransaction(async (db, read) => {
    const p = await profile(db);
    if (!p || p.paused || p.dirty || !p.last) throw new PilotError('Sync with Drive before exporting.');
    const rows = await read();
    checkRows(rows);
    const vault = await unlock(p);
    const store = await journal(db, p.device, vault);
    const checkpoint = await store.read();
    if (!checkpoint || checkpoint.pending.length) throw new PilotError('Upload waiting changes first.');
    const replica = await Replica.open(vault, p.device, store, random);
    if (changesFor(replica.view().records, rows).length) throw stale();
    return exportTransfer('phone', { account: p.account, header: parseEnvelope(p.header) }, vault, checkpoint.packets, checkpoint.base);
  });
}

export function resolvePilot(id: string) {
  return pilotTransaction(async (db, read, apply) => {
    const p = await profile(db);
    if (!p || p.dirty || p.paused) throw stale();
    const rows = await read();
    checkRows(rows);
    const vault = await unlock(p);
    const replica = await Replica.open(vault, p.device, await journal(db, p.device, vault), random);
    if (changesFor(replica.view().records, rows).length) throw stale();
    await choose(replica, id);
    await apply(preview(rows, replica).rows);
  });
}

type Exchanged = Omit<ReturnType<typeof preview>, 'rows'> & { apply?: () => Promise<void> };
export const previewFile = (raw: string) => exchange(raw);
async function exchange(session: DriveSession | string, background?: { device: string; version: number },
  retried = false): Promise<Exchanged> {
  const { p, rows, vault, checkpoint, full } = await pilotTransaction(async (db, read) => {
    const p = await profile(db);
    if (!p || p.paused) throw new PilotError('Resume sync before connecting.');
    if (background && (background.device !== p.device || background.version !== generation ||
        !(await options(db, p.device)).enabled)) throw stale();
    const rows = await read();
    const vault = await unlock(p);
    const store = await journal(db, p.device, vault);
    if (!await store.read()) throw new PilotError('Missing local history. Use recovery.');
    const replica = await Replica.open(vault, p.device, store, random);
    checkRows(rows, replica.keys);
    const edits = changesFor(replica.view().records, rows);
    try { if (edits.length) await replica.save(edits); }
    catch (error) {
      // What is already waiting can leave no room for the rest. Send it first.
      if (!(error instanceof Full) || retried || !replica.pending || typeof session === 'string') throw error;
      return { p, rows, vault, checkpoint: (await store.read())!, full: true };
    }
    await db.execAsync('UPDATE pilot_profile SET dirty=0 WHERE slot=1');
    return { p: { ...p, dirty: 0 }, rows, vault, checkpoint: (await store.read())! };
  });
  const store = memory(checkpoint);
  const replica = await Replica.open(vault, p.device, store, random);
  const header = parseEnvelope(p.header);
  if (full && typeof session !== 'string') {
    try { await replica.send(session.provider(p.account, header, confirmed(checkpoint), 'changes')); }
    finally {
      // Keep the receipts of a partial upload as well. The notes stay as they
      // are, still marked for the rescan that follows.
      const sent = (await store.read())!;
      if (sent !== checkpoint) await pilotTransaction(async db => {
        const current = await profile(db);
        const saved = await journal(db, p.device, vault);
        if (current?.device !== p.device || (await saved.read())?.revision !== checkpoint.revision) throw stale();
        await saved.replace(checkpoint.revision, { ...sent, revision: checkpoint.revision + 1 });
      });
    }
    return exchange(session, background, true);
  }
  if (typeof session === 'string') {
    const { packets } = readTransfer(session, 'browser', { connection: { account: p.account, header }, vault });
    await replica.importTransfer(packets, 'browser');
  } else {
    await replica.sync(session.provider(p.account, header, confirmed(checkpoint), 'changes'));
  }
  const result = (await store.read())!;
  const { rows: next, ...summary } = preview(rows, replica);
  const incoming = summary.added + summary.changed + summary.removed;
  const applyChanges = async () => {
    await pilotTransaction(async (db, read, apply) => {
      const current = await profile(db);
      if (!current || current.device !== p.device || current.paused || current.dirty ||
          JSON.stringify(rows) !== JSON.stringify(await read())) throw stale();
      if (background && (background.version !== generation || !(await options(db, p.device)).enabled)) throw stale();
      const saved = await journal(db, p.device, vault);
      if ((await saved.read())?.revision !== checkpoint.revision) throw stale();
      if (result !== checkpoint) await saved.replace(checkpoint.revision, { ...result, revision: checkpoint.revision + 1 });
      if (incoming) await apply(next);
      if (typeof session !== 'string') {
        await db.runAsync('UPDATE pilot_profile SET last=? WHERE slot=1', Date.now());
        await db.runAsync('UPDATE pilot_auto SET attention=NULL WHERE device=?', p.device);
        const email = session.accountHint(p.account);
        if (email && !background) await SecureStore.setItemAsync(hint(p.device), email).catch(() => {});
      }
    });
    syncEvent(background ? incoming ? 'import' : 'status' : 'manual');
  };
  const needsPreview = incoming || (background && summary.reviews) || (typeof session === 'string' && result !== checkpoint);
  if (!needsPreview) await applyChanges();
  return { ...summary, apply: needsPreview ? applyChanges : undefined };
}

let active: ReturnType<typeof exchange> | undefined;
export function syncNow(session: DriveSession) {
  if (unattended) return Promise.reject(new PilotError('Automatic sync is running. Wait a moment.'));
  if (!active) active = exchange(session).finally(() => { active = undefined; });
  return active;
}


type GetSession = (email: string) => Promise<DriveSession | null>;
let job: Promise<string> | undefined;
export function automaticSync(authorize: GetSession, safeToImport = () => true): Promise<string> {
  if (!job) job = attemptAutomatic(authorize, safeToImport).finally(() => { job = undefined; });
  return job;
}

async function attemptAutomatic(authorize: GetSession, safeToImport: () => boolean) {
  const version = generation;
  const device = await pilotTransaction(async db => {
    const p = await profile(db);
    if (!p || p.paused || active) return;
    const mode = await options(db, p.device);
    if (!mode.enabled || mode.attention === 'review' || mode.attention === 'account' ||
        await db.getFirstAsync('SELECT 1 FROM pending_deletes LIMIT 1')) return;
    return p.device;
  });
  if (!device) return 'skipped';
  async function attention(reason: string) {
    if (generation !== version) return 'skipped';
    await pilotTransaction(async db => {
      const p = await profile(db);
      if (p && device && p.device === device && !p.paused && (await options(db, device)).enabled && version === generation) {
        await db.runAsync('INSERT OR REPLACE INTO pilot_auto(device,enabled,attention) VALUES(?,1,?)', device, reason);
      }
    });
    syncEvent('status');
    return reason;
  }
  try {
    const session = await authorize(await SecureStore.getItemAsync(hint(device)) ?? '');
    if (version !== generation || active) { session?.close(); return 'skipped'; }
    if (!session) return attention('account');
    unattended = session;
    const incoming = await exchange(session, { device, version });
    if (!incoming.apply) return 'current';
    if (incoming.removed || incoming.reviews) return attention('review');
    if (!safeToImport()) return 'deferred';
    await incoming.apply();
    return 'imported';
  } catch {
    return attention('retry');
  } finally {
    unattended?.close();
    unattended = undefined;
  }
}

// Fork once into a fresh key and namespace. No delete or mutable pointer on
// Drive: old clients continue to see the old vault, never the new key.
export async function prepareRotation(session: DriveSession) {
  const before = generation;
  await viewRecoveryCode();
  const { p, old, checkpoint, rows } = await pilotTransaction(async (db, read) => {
    const p = await profile(db);
    if (!p || !p.paused || !p.last || before !== generation) throw stale();
    const old = await unlock(p);
    const checkpoint = await (await journal(db, p.device, old)).read();
    if (!checkpoint || checkpoint.pending.length || (p.dirty && pressure(checkpoint) < 75)) throw stale();
    const rows = await read();
    checkRows(rows);
    return { p, old, checkpoint, rows };
  });
  const original = parseEnvelope(p.header);
  async function verifySource() {
    const remote = session.provider(p.account, original, confirmed(checkpoint), true);
    const page = await remote.read(checkpoint.scope, null, foldedIn(old, checkpoint));
    if (page.packets.length || page.more) {
      throw new PilotError('Other devices changed this vault. Resume, sync and review before moving.');
    }
  }
  async function unchanged(db: SQLiteDatabase, current: Rows) {
    const profileNow = await profile(db);
    if (before !== generation || profileNow?.device !== p.device || !profileNow.paused || profileNow.dirty !== p.dirty ||
        (await (await sqliteSlot(db, p.device)).load())?.revision !== checkpoint.revision ||
        JSON.stringify(rows) !== JSON.stringify(current)) throw stale();
  }
  await verifySource();
  const next = createVault(p.account, random);
  const data = readSnapshot(next.vault, await makeSnapshot(old, next.vault, checkpoint, random), checkpoint);
  // When a full journal rejected a local save, the database is newer.
  // Rebuild only after authenticating the entire old log and checking that
  // there are no pending packets, remote updates or unresolved conflicts.
  if (!p.dirty && changesFor(data.records, rows).length) throw stale();
  const baseline = p.dirty ? project(rows) : data.records;
  const device = randomId(random);
  const store = memory();
  const writer = await Replica.open(next.vault, device, store, random);
  await seedNotebook(writer, baseline);
  const packets = (await store.read())?.packets ?? [];
  if (!fitsHistory(packets)) throw stale();
  let locked = false;
  return {
    code: next.code,
    async confirm(input: string) {
      if (locked) throw stale();
      if (normalizeCode(input) !== next.code.slice(-8)) throw new PilotError('Check the last eight characters.');
      locked = true;
      try {
        await verifySource();
        await pilotTransaction(async (db, read) => unchanged(db, await read()));
        await SecureStore.setItemAsync(secret(device), bytesToHex(next.vault.key));
        await SecureStore.setItemAsync(recoverySecret(device), next.code);
        const email = session.accountHint(p.account);
        if (email) await SecureStore.setItemAsync(hint(device), email);
        await session.createSeparateVault(p.account, original, next.header);
        const scope = { id: next.vault.id, epoch: next.vault.epoch };
        const destination = session.provider(p.account, next.header, []);
        for (const packet of packets) await destination.put(scope, packet);
        // Reread bytes independently, without using the upload cache.
        const result = await session.provider(p.account, next.header, []).read(scope, null);
        if (result.more || result.packets.length !== packets.length || result.packets.some((packet, i) =>
            packet.id !== packets[i].id || !equalBytes(packet.bytes, packets[i].bytes))) throw stale();
        const saved: Checkpoint = { version: 1, device, scope, revision: 1, packets: result.packets, pending: [], cursor: null };
        const reader = await Replica.open(recoverVault(next.header, p.account, next.code), device, memory(saved), random);
        if (changesFor(reader.view().records, rows).length || reader.recordCount !== baseline.length) throw stale();
        await verifySource();
        await pilotTransaction(async (db, read) => {
          await unchanged(db, await read());
          await (await journal(db, device, next.vault)).replace(0, saved);
          await db.runAsync('UPDATE pilot_profile SET device=?,header=?,last=?,paused=0,dirty=0 WHERE slot=1',
            device, JSON.stringify(next.header), Date.now());
          await db.runAsync('UPDATE vault_state SET vault_id=?,device_id=?,sequence=0 WHERE slot=1', 'pilot-' + next.vault.id, device);
          await db.runAsync('UPDATE pilot_auto SET device=?,attention=NULL WHERE device=?', device, p.device);
          await db.runAsync('DELETE FROM sync_journals WHERE name=?', p.device);
        });
      } catch (error) {
        locked = false;
        await forgetSecrets(device).catch(() => {});
        throw error;
      }
      interrupt();
      session.close();
      syncEvent('settings');
      await forgetSecrets(p.device).catch(() => {});
    },
  };
}
