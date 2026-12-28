import { bytesToHex, concatBytes, hexToBytes, randomBytes } from '@noble/ciphers/utils.js';
import { randomId, type Packet, type Vault } from '../../packages/sync-core/batch';
import { encryptedJournal } from '../../packages/sync-core/checkpoint';
import { DriveSession, PilotError } from '../../packages/sync-core/drive-provider';
import { indexedDBSlot } from '../../packages/sync-core/indexeddb-slot';
import { Replica, type Edit } from '../../packages/sync-core/replica';
import { choose } from '../../packages/sync-core/review';
import { exportTransfer, readTransfer, type Connection } from '../../packages/sync-core/transfer';
import { recoverVault } from '../../packages/sync-core/vault';
import type { NotebookRecord } from '../../packages/sync-core/notebook';

type Mode = 'local' | 'paired';
type Profile = { device: string; id: string; key: string; connection?: Connection };
const profileSlot = (mode: Mode) => indexedDBSlot('capture-v1-' + mode);
const context = (mode: Mode) => new TextEncoder().encode('mnemo/capture/profile/v1/' + mode);

async function wrappingKey(passphrase: string, salt: Uint8Array) {
  const input = new TextEncoder().encode(passphrase);
  const base = await crypto.subtle.importKey('raw', input, 'PBKDF2', false, ['deriveKey']);
  input.fill(0);
  return crypto.subtle.deriveKey({
    name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(salt), iterations: 600000,
  }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function configured(mode: Mode) {
  const slot = await profileSlot(mode);
  try { return !!await slot.load(); }
  finally { slot.close(); }
}

async function prepare(mode: Mode, passphrase: string, vault: Vault, connection?: Connection, initial?: Packet[]) {
  if (passphrase.trim().length < 12) throw new PilotError('Use a passphrase of at least 12 characters.');
  const device = randomId();
  const salt = randomBytes(16);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const profile: Profile = { device, id: vault.id, key: bytesToHex(vault.key), connection };
  const key = await wrappingKey(passphrase, salt);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context(mode) },
    key, new TextEncoder().encode(JSON.stringify(profile)));
  const bytes = concatBytes(salt, iv, new Uint8Array(encrypted));
  // Create the empty encrypted journal before publishing its pointer. Races
  // cannot replace an existing profile or reuse its device counter.
  const slot = await indexedDBSlot(device);
  try {
    const journal = encryptedJournal(slot, vault, device);
    await journal.replace(0, { version: 1, revision: 1, device, scope: { id: vault.id, epoch: vault.epoch },
      cursor: null, pending: [], packets: [] });
    const book = await openNotebook(profile, slot, initial);
    const pointer = await profileSlot(mode);
    try { await pointer.swap(0, { revision: 1, bytes }); }
    finally { pointer.close(); }
    return book;
  } catch (error) { slot.close(); throw error; }
}

export function pairFile(raw: string, code: string, passphrase: string) {
  const { connection, vault, packets } = readTransfer(raw, 'phone', code);
  return prepare('paired', passphrase, vault, connection, packets);
}

export function createLocal(passphrase: string) {
  return prepare('local', passphrase, { id: randomId(), epoch: 1, key: randomBytes(32) });
}

export async function pairing(session: DriveSession) {
  const account = await session.account();
  const header = await session.header();
  if (!header) throw new PilotError('Turn on sync in Android Sync Lab first. Check the Google account.');
  return {
    label: account.label,
    async finish(code: string, passphrase: string) {
      let vault;
      try { vault = recoverVault(header, account.id, code); }
      catch { throw new PilotError('Check the 32-character recovery code and Google account.'); }
      await session.verify(account.id, header);
      return prepare('paired', passphrase, vault, { header, account: account.id });
    },
  };
}

export async function unlock(mode: Mode, passphrase: string) {
  const pointer = await profileSlot(mode);
  let profile: Profile;
  try {
    const bytes = (await pointer.load())?.bytes;
    if (!bytes || bytes.length < 45 || bytes.length > 4096) throw Error();
    const key = await wrappingKey(passphrase, bytes.slice(0, 16));
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', additionalData: context(mode),
      iv: new Uint8Array(bytes.slice(16, 28)) }, key, new Uint8Array(bytes.subarray(28)));
    profile = JSON.parse(new TextDecoder().decode(data));
    if (!!profile.connection !== (mode === 'paired')) throw Error();
  } catch { throw new PilotError('Couldn’t unlock. Check your browser passphrase.'); }
  finally { pointer.close(); }
  const slot = await indexedDBSlot(profile.device);
  try { return await openNotebook(profile, slot); }
  catch (error) { slot.close(); throw error; }
}

export function cleanLink(input: string) {
  if (!input.trim()) return '';
  let url: URL;
  try { url = new URL(input); }
  catch { throw new PilotError('Enter a valid web link.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > 4096) {
    throw new PilotError('Use a public HTTP or HTTPS link without credentials.');
  }
  return url.href;
}

export function capture(input: { parent: string; title: string; note: string; url: string }, now: number) {
  const id = input.parent || randomId();
  const url = cleanLink(input.url);
  const text = input.note.trim();
  const title = input.title.trim() || (url ? new URL(url).hostname : text.slice(0, 68));
  if (!text && !url) throw new PilotError('Write a note or add a link first.');
  if (title.length > 160 || text.length > 8192) throw new PilotError('Shorten your title or selection.');
  const edits: Edit[] = [];
  if (!input.parent) edits.push({ kind: 'put', record: { version: 1, entity: 'thread', data: {
    id, title, category: 'general', tags: [], status: 'active', createdAt: now, updatedAt: now,
  } } });
  const blocks: Extract<NotebookRecord, { entity: 'entry' }>['data']['blocks'] = [];
  if (text) blocks.push({ id: randomId(), kind: 'text', markdown: text });
  if (url) blocks.push({ id: randomId(), kind: 'link', url });
  edits.push({ kind: 'put', record: { version: 1, entity: 'entry', data: {
    id: randomId(), threadId: id, createdAt: now, updatedAt: now, source: 'share', blocks,
  } } });
  return { id, edits };
}

async function openNotebook(profile: Profile, slot: Awaited<ReturnType<typeof indexedDBSlot>>, initial?: Packet[]) {
  const { connection, device } = profile;
  const vault = { id: profile.id, epoch: connection?.header.epoch ?? 1, key: hexToBytes(profile.key) };
  const journal = encryptedJournal(slot, vault, device);
  let current = await journal.read();
  if (!current) throw new PilotError('Missing encrypted data. Keep this profile and check your backup.');
  const replica = await Replica.open(vault, device, {
    async read() { return current; },
    async replace(expected, next) {
      if (next.packets.length > 128 || next.packets.reduce((n,p) => n + p.bytes.length, 0) > 700000) {
        throw new PilotError('Lab history is full. Keep this profile and its notes.');
      }
      try { await journal.replace(expected, next); }
      catch { throw new PilotError('Couldn’t commit. Keep your text, check free space and reopen if another window saved.'); }
      current = next;
    },
  });
  const fresh = async () => {
    // Another popup can save while a sync tab stays unlocked. Avoid
    // a false success on a no-op pull, which performs no CAS write.
    if ((await slot.load())?.revision !== current?.revision) {
      throw new PilotError('Another window saved. Lock and reopen this tab before syncing.');
    }
  };
  if (initial) await replica.importTransfer(initial, 'phone');
  return {
    review: (id: string) => choose(replica, id),
    async importPhone(raw: string) {
      if (!connection) throw Error('Unpaired');
      await fresh();
      const { packets } = readTransfer(raw, 'phone', { connection, vault });
      await replica.importTransfer(packets, 'phone');
      await fresh();
    },
    async browserFile() {
      if (!connection || !current) throw Error('Unpaired');
      await fresh();
      const pending = new Set(current.pending);
      if (!pending.size) throw new PilotError('No waiting changes to send.');
      return exportTransfer('browser', connection, vault, current.packets.filter(p => pending.has(p.id)));
    },
    paired: !!connection,
    get pending() { return connection ? replica.pending : 0; },
    view: () => replica.view(),
    async save(input: Parameters<typeof capture>[0]) {
      const { id, edits } = capture(input, Date.now());
      if (replica.recordCount + edits.length > 120) throw new PilotError('This test notebook has a 120-record limit.');
      await replica.save(edits);
      return id;
    },
    async sync(session: DriveSession) {
      if (!connection || !current) throw Error('Unpaired');
      await fresh();
      const pending = new Set(current.pending);
      const confirmed = current.packets.filter(p => !pending.has(p.id));
      await replica.sync(session.provider(connection.account, connection.header, confirmed, 'changes'));
      await fresh();
      if (replica.view().waiting.length) throw new PilotError('Waiting for earlier updates. Sync the other device first.');
    },
    close() { slot.close(); vault.key.fill(0); },
  };
}
