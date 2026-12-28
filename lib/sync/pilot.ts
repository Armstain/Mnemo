import type { SQLiteDatabase } from 'expo-sqlite';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import { authenticateAsync } from 'expo-local-authentication';
import { Platform } from 'react-native';
import { requireNativeModule } from 'expo';
import { bytesToHex, hexToBytes } from '@noble/ciphers/utils.js';
import { pilotTransaction } from '@/lib/db';
import { randomId, type Packet, type Vault } from '@/packages/sync-core/batch';
import { encryptedJournal } from '@/packages/sync-core/checkpoint';
import { sqliteSlot } from '@/packages/sync-core/sqlite-slot';
import { Replica, type Checkpoint, type Journal } from '@/packages/sync-core/replica';
import { difference, recordKey } from '@/packages/sync-core/fields';
import { encodeRecord } from '@/packages/sync-core/notebook';
import { DriveSession, PilotError, type Account } from '@/packages/sync-core/drive-provider';
import { createVault, normalizeCode, parseEnvelope, recoverVault, type Envelope } from '@/packages/sync-core/vault';
import { exportTransfer, readTransfer } from '@/packages/sync-core/transfer';
import { choose, reviews } from '@/packages/sync-core/review';
import { makeSnapshot, rehearseSnapshot } from '@/packages/sync-core/snapshot';
import type { Change } from './local-changes';
import { changesFor, project, toRows, type Rows } from './projection';

const random = (n: number) => Crypto.getRandomValues(new Uint8Array(n));
const secret = (device: string) => 'mnemo.sync.v1.' + device;
const recoverySecret = (device: string) => 'mnemo.recovery.v1.' + device;
async function forgetSecrets(device: string) {
  await Promise.all([secret(device), recoverySecret(device)].map(key => SecureStore.deleteItemAsync(key)));
}

type Profile = {
  device: string; account: string; header: string; paused: number; dirty: number; last: number;
};
const schema = `CREATE TABLE IF NOT EXISTS pilot_profile (
  slot INTEGER PRIMARY KEY CHECK(slot=1), device TEXT NOT NULL, account TEXT NOT NULL,
  header TEXT NOT NULL, paused INTEGER DEFAULT 0, dirty INTEGER DEFAULT 0, last INTEGER DEFAULT 0
)`;
async function profile(db: SQLiteDatabase) {
  await db.execAsync(schema);
  return db.getFirstAsync<Profile>('SELECT * FROM pilot_profile WHERE slot=1');
}
async function unlock(p: Profile): Promise<Vault> {
  const raw = await SecureStore.getItemAsync(secret(p.device));
  if (!raw) throw new PilotError('Phone key unavailable. Back up your notes, disconnect and use the recovery code.');
  const { id, epoch } = parseEnvelope(p.header);
  return { id, epoch, key: hexToBytes(raw) };
}
async function journal(db: SQLiteDatabase, device: string, vault: Vault) {
  const slot = await sqliteSlot(db, device);
  const storage = encryptedJournal({
    load: slot.load,
    async swap(expected, value) {
      // Stay inside Android CursorWindow for this single-row test journal.
      if (value.bytes.length > 1500000) throw new PilotError('Lab storage limit reached. Export a backup.');
      await slot.swap(expected, value);
    },
  }, vault, device, random);
  // Scope the cache to this one SQLite transaction, never across commands.
  let cached: Checkpoint | undefined;
  return {
    async read() { return cached ??= await storage.read(); },
    async replace(expected: number, next: Checkpoint) {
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
    const edits = changesFor(replica.recordsFor(keys), rows, changes);
    if (edits.length) await replica.save(edits);
  } catch {
    await db.runAsync('UPDATE pilot_profile SET dirty=1 WHERE slot=1');
  }
}

export function pilotStatus() {
  return pilotTransaction(async db => {
    const p = await profile(db);
    if (!p) return null;
    const base = { paused: !!p.paused, last: p.last, dirty: !!p.dirty, account: p.account.slice(-4) };
    try {
      const vault = await unlock(p);
      const store = await journal(db, p.device, vault);
      if (!await store.read()) throw Error();
      const replica = await Replica.open(vault, p.device, store, random);
      const choices = reviews(replica.view());
      return { ...base, pending: replica.pending, locked: false,
        choices, review: choices.length };
    } catch {
      return { ...base, locked: true, pending: 0, review: 0, choices: [] };
    }
  });
}

export function pausePilot(paused: boolean) {
  return pilotTransaction(async db => {
    await db.runAsync('UPDATE pilot_profile SET paused=? WHERE slot=1', Number(paused));
  });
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
export async function viewRecoveryCode() {
  const before = await pilotTransaction(db => profile(db));
  if (!before) throw new PilotError('Connect this phone before viewing its recovery code.');
  if (Platform.OS === 'android' && Number(Platform.Version) < 30) {
    const prompt = requireNativeModule<{ confirmScreenLock(): Promise<boolean> }>('MnemoProbe');
    if (!await prompt.confirmScreenLock()) throw new PilotError('Confirm your phone screen lock to view the recovery code.');
  } else {
    const auth = await authenticateAsync({
      promptMessage: 'View Mnemo recovery code',
      biometricsSecurityLevel: 'strong',
      disableDeviceFallback: false,
    }).catch(() => null);
    if (!auth?.success) {
      if (auth?.error === 'not_enrolled') throw new PilotError('Set up a phone screen lock to view the recovery code.');
      throw new PilotError('Authentication did not finish. The code stays hidden.');
    }
  }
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
  const device = await pilotTransaction(async db => {
    const p = await profile(db);
    if (!p) return;
    await db.runAsync('DELETE FROM sync_journals WHERE name=?', p.device);
    await db.execAsync('DELETE FROM pilot_profile; DELETE FROM vault_state; DELETE FROM pending_ops;');
    return p.device;
  });
  if (device) await forgetSecrets(device);
}

function memory(initial?: Checkpoint) {
  let checkpoint = initial;
  const store: Journal = {
    async read() { return checkpoint; },
    async replace(expected, next) {
      if (expected !== (checkpoint?.revision ?? 0)) throw Error('Concurrent session');
      checkpoint = next;
    },
  };
  return store;
}

const stale = () => new PilotError('The notebook changed. Open a fresh preview before continuing.');
function checkRows(rows: Rows) {
  if (rows.entries.some(e => e.pending) || rows.items.some(i => i.pending)) {
    throw new PilotError('Finish processing pending notes before syncing.');
  }
  const unsupported = project(rows).filter(r => r.entity === 'entry' && r.data.blocks.some(b => b.kind === 'local'));
  if (unsupported.length) throw new PilotError(unsupported.length + ' notes have photos or private links. Use a text-only lab notebook.');
  if (rows.items.length + rows.entries.length > 120) throw new PilotError('Use a smaller lab notebook with up to 120 records.');
}

function preview(rows: Rows, replica: Replica) {
  const view = replica.view();
  if (view.waiting.length) throw new PilotError('Drive history is incomplete. Retry when the other device has finished.');
  const prior = project(rows);
  const current = new Map(view.records.map(r => [recordKey(r), r]));
  const removed = prior.filter(r => !current.has(recordKey(r)));
  const changed = prior.filter(r => {
    const next = current.get(recordKey(r));
    return next && difference(r, next).length;
  });
  const next = toRows(view.records, rows);
  checkRows(next);
  return {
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
  let packets: Packet[] = [];
  if (!fresh) packets = (await session.provider(account.id, header, []).read(scope, null)).packets;
  const initial = (packets: Packet[]): Checkpoint => ({
    version: 1, device, revision: 0, scope, packets, pending: [], cursor: null,
  });
  const remote = await Replica.open(vault, device, memory(initial(packets)), random);
  const remoteView = remote.view();
  if (remoteView.waiting.length) throw new PilotError('Incomplete remote history. Retry later.');
  const store = memory(initial([]));
  const replica = await Replica.open(vault, device, store, random);
  const existing = new Map(remoteView.records.map(r => [recordKey(r), r]));
  // Seed independent local edits before merging history. Never give the phone
  // causal credit for seeing edits that were made before pairing.
  const seed = records.filter(r => difference(existing.get(recordKey(r)), r).length);
  const parents = new Set(seed.flatMap(r => r.entity === 'entry' ? [r.data.threadId] : []));
  const selected = records.filter(r => seed.includes(r) || (r.entity === 'thread' && parents.has(r.data.id)));
  if (selected.length) await replica.save(selected.map(record => ({ kind: 'put', record })));
  const staged = (await store.read())!;
  const merged = { ...staged, packets: [...staged.packets, ...packets], revision: 1 };
  const combined = await Replica.open(vault, device, memory(merged), random);
  const { rows: next, ...summary } = preview(rows, combined);
  let confirming = false;
  return {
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
    return exportTransfer('phone', { account: p.account, header: parseEnvelope(p.header) }, vault, checkpoint.packets);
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

export const previewFile = (raw: string) => exchange(raw);
async function exchange(session: DriveSession | string) {
  const { p, rows, vault, checkpoint } = await pilotTransaction(async (db, read) => {
    const p = await profile(db);
    if (!p || p.paused) throw new PilotError('Resume sync before connecting.');
    const rows = await read();
    checkRows(rows);
    const vault = await unlock(p);
    const store = await journal(db, p.device, vault);
    if (!await store.read()) throw new PilotError('Missing local history. Use recovery.');
    const replica = await Replica.open(vault, p.device, store, random);
    const edits = changesFor(replica.view().records, rows);
    if (edits.length) await replica.save(edits);
    await db.execAsync('UPDATE pilot_profile SET dirty=0 WHERE slot=1');
    return { p: { ...p, dirty: 0 }, rows, vault, checkpoint: (await store.read())! };
  });
  const store = memory(checkpoint);
  const replica = await Replica.open(vault, p.device, store, random);
  const header = parseEnvelope(p.header);
  if (typeof session === 'string') {
    const { packets } = readTransfer(session, 'browser', { connection: { account: p.account, header }, vault });
    await replica.importTransfer(packets, 'browser');
  } else {
    const confirmed = checkpoint.packets.filter(packet => !checkpoint.pending.includes(packet.id));
    await replica.sync(session.provider(p.account, header, confirmed, 'changes'));
  }
  const result = (await store.read())!;
  const { rows: next, ...summary } = preview(rows, replica);
  const incoming = summary.added + summary.changed + summary.removed;
  const applyChanges = async () => {
    await pilotTransaction(async (db, read, apply) => {
      const current = await profile(db);
      if (!current || current.device !== p.device || current.paused || current.dirty ||
          JSON.stringify(rows) !== JSON.stringify(await read())) throw stale();
      const saved = await journal(db, p.device, vault);
      if ((await saved.read())?.revision !== checkpoint.revision) throw stale();
      if (result !== checkpoint) await saved.replace(checkpoint.revision, { ...result, revision: checkpoint.revision + 1 });
      if (incoming) await apply(next);
      if (typeof session !== 'string') await db.runAsync('UPDATE pilot_profile SET last=? WHERE slot=1', Date.now());
    });
  };
  const needsPreview = incoming || (typeof session === 'string' && result !== checkpoint);
  if (!needsPreview) await applyChanges();
  return { ...summary, apply: needsPreview ? applyChanges : undefined };
}

let active: ReturnType<typeof exchange> | undefined;
export function syncNow(session: DriveSession) {
  if (!active) active = exchange(session).finally(() => { active = undefined; });
  return active;
}
