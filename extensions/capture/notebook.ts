import { fitsHistory, MAX_RECORDS, PORTABLE_LIMIT } from '../../packages/sync-core/limits';
import { accountTag, linkLifetime, readLink } from '../../packages/sync-core/browser-link';
import { parseEnvelope, type Envelope } from '../../packages/sync-core/vault';
import { bytesToHex, concatBytes, equalBytes, hexToBytes, randomBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { CATEGORIES, type Category } from '../../types/mnemo';
import { locations } from '../../packages/sync-core/location';
import { randomId, type Packet, type Vault } from '../../packages/sync-core/batch';
import { encryptedJournal } from '../../packages/sync-core/checkpoint';
import { DriveSession, PilotError } from '../../packages/sync-core/drive-provider';
import { indexedDBSlot } from '../../packages/sync-core/indexeddb-slot';
import { captureJournal, portableCheckpoint } from './journal';
import { confirmed, Replica, type Checkpoint, type Edit } from '../../packages/sync-core/replica';
import { recordKey } from '../../packages/sync-core/fields';
import { choose } from '../../packages/sync-core/review';
import { exportTransfer, readTransfer, type Connection } from '../../packages/sync-core/transfer';
import type { NotebookRecord } from '../../packages/sync-core/notebook';
import { compacted, crowded } from './compact';
import * as edits from './edits';
import { smart } from './smart';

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

// A phone-approved profile can be reopened after Lock & forget with the
// phone or recovery code. The public marker is separate from the random salt.
const phoneMarker = utf8ToBytes('mnemoQR1');
const phoneProfile = (bytes: Uint8Array) => equalBytes(bytes.slice(0, phoneMarker.length), phoneMarker);
export async function needsPhone() { return phoneProfile(await lockedProfile('paired')); }

// A notebook started without a passphrase is sealed with a random key that
// the browser keeps and never reveals. Adding a passphrase later reseals it.
const ownMarker = utf8ToBytes('mnemoOWN');
const ownProfile = (bytes: Uint8Array) => equalBytes(bytes.slice(0, ownMarker.length), ownMarker);
export async function needsNothing() { return await configured('local') && ownProfile(await lockedProfile('local')); }

async function profileKey(secret: string | CryptoKey | Uint8Array, salt: Uint8Array) {
  if (typeof secret === 'string') return wrappingKey(secret, salt);
  if (!(secret instanceof Uint8Array)) return secret;
  const material = await crypto.subtle.importKey('raw', new Uint8Array(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(salt),
    info: new TextEncoder().encode('mnemo/capture/phone-unlock/v1') }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function seal(mode: Mode, passphrase: string | CryptoKey | Uint8Array, profile: Profile) {
  if (typeof passphrase === 'string' && passphrase.trim().length < 12) throw new PilotError('Use a passphrase of at least 12 characters.');
  const salt = randomBytes(16);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await profileKey(passphrase, salt);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context(mode) },
    key, new TextEncoder().encode(JSON.stringify(profile)));
  const marker = typeof passphrase === 'string' ? new Uint8Array() : passphrase instanceof Uint8Array ? phoneMarker : ownMarker;
  return { key, bytes: concatBytes(marker, salt, iv, new Uint8Array(encrypted)) };
}

type Initial = { packets: Packet[]; base?: string };
async function prepare(mode: Mode, passphrase: string | CryptoKey | Uint8Array, vault: Vault, connection?: Connection, initial?: Initial) {
  const device = randomId();
  const profile: Profile = { device, id: vault.id, key: bytesToHex(vault.key), connection };
  const { key, bytes } = await seal(mode, passphrase, profile);
  // Create the empty encrypted journal before publishing its pointer. Races
  // cannot replace an existing profile or reuse its device counter.
  const slot = await indexedDBSlot(device);
  try {
    const journal = captureJournal(slot, vault, device);
    await journal.replace(0, { version: 1, revision: 1, device, scope: { id: vault.id, epoch: vault.epoch },
      cursor: null, pending: [], packets: [] });
    const book = await openNotebook(profile, slot, key, initial);
    const pointer = await profileSlot(mode);
    try { await pointer.swap(0, { revision: 1, bytes }); }
    finally { pointer.close(); }
    return book;
  } catch (error) { slot.close(); throw error; }
}

export function pairFile(raw: string, code: string, passphrase: string) {
  const { connection, vault, packets, base } = readTransfer(raw, 'phone', code);
  return prepare('paired', passphrase, vault, connection, { packets, base });
}

export function createLocal(passphrase: string | CryptoKey) {
  return prepare('local', passphrase, { id: randomId(), epoch: 1, key: randomBytes(32) });
}

export async function pairing(session: DriveSession) {
  const account = await session.account();
  const header = await session.header();
  if (!header) throw new PilotError('Turn on sync in Android Sync Lab first. Check the Google account.');
  async function open(match: { header: Envelope; vault: Vault }, pass?: string, check?: () => void) {
    await session.verify(account.id, match.header);
    check?.();
    if (pass === undefined && await configured('paired')) {
      if (!await needsPhone()) throw new PilotError('Reopen with your existing browser passphrase.');
      try { return await unlock('paired', match.vault.key); }
      catch { throw new PilotError('This browser has another notebook or cannot open it. Your local copy is unchanged.'); }
    }
    check?.();
    return prepare('paired', pass ?? match.vault.key, match.vault, { header: match.header, account: account.id });
  }
  return {
    label: account.label,
    async finish(code: string, passphrase?: string) {
      return open(await session.openWithCode(account.id, header, code), passphrase);
    },
    async request() {
      const keys = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, false, ['encrypt', 'decrypt']);
      const nonce = bytesToHex(randomBytes(16));
      const { n } = await crypto.subtle.exportKey('jwk', keys.publicKey);
      const raw = ['Mnemo1', Date.now() + linkLifetime, nonce, accountTag(account.id, nonce), n].join('.');
      const link = readLink(raw, account.id);
      let done = false;
      const check = () => {
        if (done) throw new PilotError('Pairing stopped.');
        link.check();
      };
      return {
        raw, number: link.number, expires: link.expires,
        cancel() { done = true; },
        async poll() {
          check();
          const body = await session.browserReply(link.id);
          if (!body) return;
          let match;
          try {
            const reply = JSON.parse(body);
            const header = parseEnvelope(JSON.stringify(reply.header));
            if (typeof reply.sealed !== 'string' || !/^[a-f0-9]{512}$/.test(reply.sealed)) throw Error();
            const data = new Uint8Array(await crypto.subtle.decrypt('RSA-OAEP', keys.privateKey,
              new Uint8Array(hexToBytes(reply.sealed))));
            try {
              if (data.length !== 64 || !equalBytes(data.subarray(0, 32), hexToBytes(link.proof(header)))) throw Error();
              match = { header, vault: { id: header.id, epoch: header.epoch, key: data.slice(32) } };
            } finally { data.fill(0); }
          } catch { throw new PilotError('Could not verify this approval. Show a new QR.'); }
          check();
          const next = await open(match, undefined, check);
          if (done) { next.close(); return; }
          done = true;
          return next;
        },
      };
    },
  };
}

async function decryptProfile(mode: Mode, passphrase: string | CryptoKey | Uint8Array, bytes: Uint8Array) {
  if (bytes.length < 45 || bytes.length > 4096) throw Error();
  if (mode === 'paired' ? phoneProfile(bytes) : ownProfile(bytes)) bytes = bytes.subarray(phoneMarker.length);
  const key = await profileKey(passphrase, bytes.slice(0, 16));
  const data = await crypto.subtle.decrypt({ name: 'AES-GCM', additionalData: context(mode),
    iv: new Uint8Array(bytes.slice(16, 28)) }, key, new Uint8Array(bytes.subarray(28)));
  const profile: Profile = JSON.parse(new TextDecoder().decode(data));
  if (!!profile.connection !== (mode === 'paired')) throw Error();
  return { profile, key };
}

async function lockedProfile(mode: Mode) {
  const pointer = await profileSlot(mode);
  try {
    const stored = await pointer.load();
    if (!stored) throw Error();
    return stored.bytes;
  } finally { pointer.close(); }
}

// Reuse the two authenticated blobs already protected by the browser passphrase.
// The journal authenticates its revision, original writer, vault ID and epoch.
const signature = new TextEncoder().encode('mnemo-local-v1\n');
export const backupLimit = PORTABLE_LIMIT;

async function localBackup(vault: Vault, current: Checkpoint, open: Profile, passphrase: string) {
  let profile = await lockedProfile('local');
  // A file leaves this browser, so it always needs a passphrase of its own.
  if (ownProfile(profile)) profile = (await seal('local', passphrase, open)).bytes;
  const stored = await portableCheckpoint(vault, current);
  const header = new DataView(new ArrayBuffer(10));
  header.setUint16(0, profile.length);
  header.setFloat64(2, current.revision);
  const file = concatBytes(signature, new Uint8Array(header.buffer), profile, stored.bytes);
  if (file.length > backupLimit) throw new PilotError('Backup exceeds the beta size limit.');
  return file;
}

export async function previewBackup(bytes: Uint8Array, passphrase: string) {
  if (await configured('local')) throw new PilotError('A local notebook already exists. Use a fresh browser profile.');
  try {
    if (bytes.length > backupLimit || signature.some((v, i) => bytes[i] !== v)) throw Error();
    const header = new DataView(bytes.buffer, bytes.byteOffset + signature.length, 10);
    const start = signature.length + 10;
    const end = start + header.getUint16(0);
    const revision = header.getFloat64(2);
    if (!Number.isSafeInteger(revision) || revision < 1 || end >= bytes.length) throw Error();
    const { profile } = await decryptProfile('local', passphrase, bytes.subarray(start, end));
    const vault = { id: profile.id, key: hexToBytes(profile.key), epoch: 1 };
    const journal = encryptedJournal({
      async load() { return { revision, bytes: bytes.subarray(end) }; },
      async swap() { throw Error(); },
    }, vault, profile.device);
    const checkpoint = await journal.read();
    if (!checkpoint || checkpoint.device !== profile.device || !fitsHistory(checkpoint.packets)) throw Error();
    const replica = await Replica.open(vault, profile.device, {
      async read() { return checkpoint; }, async replace() { throw Error(); },
    });
    const { records, waiting } = replica.view();
    if (waiting.length || records.length > MAX_RECORDS) throw Error();
    const notes = records.filter(r => r.entity === 'entry').length;
    return {
      notes, threads: records.length - notes,
      async restore() {
        // New writer and fresh passphrase wrapping. The final pointer uses
        // compare-and-swap so another window cannot be overwritten.
        if (await configured('local')) throw new PilotError('Another window created a notebook. Nothing was replaced.');
        return prepare('local', passphrase, vault, undefined, checkpoint);
      },
    };
  } catch { throw new PilotError('Check the browser passphrase and backup file. Nothing was restored.'); }
}

export async function unlock(mode: Mode, passphrase: string | CryptoKey | Uint8Array) {
  let opened;
  try { opened = await decryptProfile(mode, passphrase, await lockedProfile(mode)); }
  catch { throw new PilotError('Couldn’t unlock. Check your browser passphrase.'); }
  const { profile, key } = opened;
  const slot = await indexedDBSlot(profile.device);
  try { return await openNotebook(profile, slot, key); }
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

// Saved pages keep the parts of the address that say which page it is, such as
// a video or a thread. Trackers, sign-in secrets and positions are dropped.
const extra = /^(utm.*|_?hs(enc|mi)|(fb|g|d|y|ms|tw|tt)clid|[gw]braid|igshid?|mc_[ce]id|_g[al]|mkt_tok|oly_\w+_id|vero_id|ref_(src|url)|si|x-amz-.*)$|(^|[_-])(token|auth|session|session_?id|sid|password|passwd|pwd|secret|sig|signature|otp|jwt|ticket|api_?key)$/i;
export function pageLink(input: string) {
  const url = new URL(cleanLink(input));
  const names = [...new Set(url.searchParams.keys())];
  // The pair that ends a sign-in, not a page.
  const signIn = names.includes('code') && names.includes('state');
  for (const name of names) if (extra.test(name) || signIn && /^(code|state)$/.test(name)) url.searchParams.delete(name);
  if (!/^#!?\/[^?=&]*$/.test(url.hash)) url.hash = '';
  return url.href;
}

function valid(category: Category) {
  if (!CATEGORIES.includes(category)) throw new PilotError('Choose a category.');
  return category;
}

export function capture(input: { category?: Category; parent: string; title: string; note: string; url: string }, now: number) {
  const id = input.parent || randomId();
  const url = cleanLink(input.url);
  const said = input.note.trim();
  if (!said && !url) throw new PilotError('Write a note or add a link first.');
  if (said.length > 8192) throw new PilotError('Shorten your title or selection.');
  const read = smart(said, now);
  const links = [...new Set([url, ...read.links.flatMap(link => {
    try { return [cleanLink(link)]; } catch { return []; }
  })])].filter(Boolean).slice(0, 20);
  // A pasted address on its own is a link, not a note about one.
  const text = /^\S+$/.test(said) && read.links.length ? '' : read.text;
  const title = input.title.trim() || read.title || (links[0] ? new URL(links[0]).hostname : said.slice(0, 68));
  if (title.length > 160) throw new PilotError('Shorten your title or selection.');
  const edits: Edit[] = [];
  if (!input.parent) edits.push({ kind: 'put', record: { version: 1, entity: 'thread', data: {
    id, title, category: valid(input.category && input.category !== 'general' ? input.category : read.category ?? 'general'),
    tags: read.tags, status: 'active', createdAt: now, updatedAt: now, ...(read.nextStep ? { nextStep: read.nextStep } : {}),
  } } });
  const blocks: Extract<NotebookRecord, { entity: 'entry' }>['data']['blocks'] = [];
  if (text) blocks.push({ id: randomId(), kind: 'text', markdown: text });
  // Keep the page's own title with its link. A thread has a name already.
  const label = input.title.trim();
  if (read.items.length) blocks.push({ id: randomId(), kind: 'checklist', items: read.items.map(item => ({ id: randomId(), ...item })) });
  for (const link of links) blocks.push({ id: randomId(), kind: 'link', url: link,
    ...(link === url && label && label !== new URL(url).hostname ? { title: label } : {}) });
  edits.push({ kind: 'put', record: { version: 1, entity: 'entry', data: {
    id: randomId(), threadId: id, createdAt: now, updatedAt: now, source: url ? 'share' : 'text', blocks,
  } } });
  return { id, edits };
}

// Match a retry against the actual unlocked notebook, including pending
// offline saves. No content fingerprints, secondary storage or timers.
export function recentCopy(replica: Replica, edits: Edit[], now: number) {
  const [parent, child] = edits;
  if (parent?.kind !== 'put' || parent.record.entity !== 'thread' ||
      child?.kind !== 'put' || child.record.entity !== 'entry') return;
  const { title, category, tags, nextStep } = parent.record.data;
  const { blocks } = child.record.data;
  const records = replica.recordsWithTitle(title);
  const candidates = new Map<string, number>();
  for (const record of records) {
    if (record.entity !== 'thread') continue;
    const t = record.data;
    if (t.category === category && t.status === 'active' &&
        t.createdAt === t.updatedAt && now >= t.createdAt && now - t.createdAt <= 5 * 60_000 &&
        t.tags.join() === tags.join() && t.nextStep === nextStep && !t.whereLeftOff && !t.kind && !t.starred && !t.pinned) {
      candidates.set(t.id, t.createdAt);
    }
  }
  if (!candidates.size) return;
  const matches = new Set<string>();
  for (const record of records) {
    if (record.entity !== 'entry') continue;
    const e = record.data;
    if (!candidates.has(e.threadId)) continue;
    if (matches.has(e.threadId) || e.source !== child.record.data.source || e.createdAt !== candidates.get(e.threadId) ||
        e.updatedAt !== e.createdAt || e.nextStep || e.leftOff || e.blocks.length !== blocks.length ||
        !e.blocks.every((b, i) => {
          const other = blocks[i];
          return b.kind === 'text' && other.kind === 'text' && b.markdown === other.markdown ||
            b.kind === 'checklist' && other.kind === 'checklist' && b.items.length === other.items.length &&
              b.items.every((row, n) => row.text === other.items[n].text && row.checked === other.items[n].checked) ||
            b.kind === 'link' && other.kind === 'link' && b.url === other.url && b.title === other.title;
        })) {
      candidates.delete(e.threadId);
      matches.delete(e.threadId);
    } else matches.add(e.threadId);
  }
  return matches.values().next().value;
}

async function openNotebook(profile: Profile, slot: Awaited<ReturnType<typeof indexedDBSlot>>, key: CryptoKey, initial?: Initial) {
  const { connection, device } = profile;
  const vault = { id: profile.id, epoch: connection?.header.epoch ?? 1, key: hexToBytes(profile.key) };
  const journal = captureJournal(slot, vault, device);
  let current = await journal.read();
  if (!current) throw new PilotError('Missing encrypted data. Keep this profile and check your backup.');
  const full = () => new PilotError('This notebook is full. ' +
    (connection && replica.pending ? 'Sync now to make room.' : 'Delete notes you no longer need, then try again.'));
  const open = () => Replica.open(vault, device, {
    async read() { return current; },
    async replace(expected, next) {
      if (!fitsHistory(next.packets)) {
        throw full();
      }
      try { await journal.replace(expected, next); }
      catch { throw new PilotError('Couldn’t commit. Keep your text, check free space and reopen if another window saved.'); }
      current = next;
    },
  });
  let replica = await open();
  // One encrypted, all-or-nothing step. Near its limit, a browser-only
  // notebook is rewritten as its current notes in that same step.
  async function commit(changes: Edit[], expected?: ReturnType<Replica['view']>['vector']) {
    if (connection || !crowded(current!)) return replica.save(changes, Date.now(), expected);
    const next = await compacted(vault, current!, replica, changes);
    if (!fitsHistory(next.packets)) throw full();
    try { await journal.rewrite(current!.revision, next); }
    catch { throw new PilotError('Couldn’t commit. Keep your text, check free space and reopen if another window saved.'); }
    current = next;
    replica = await open();
  }
  const fresh = async () => {
    // Another popup can save while a sync tab stays unlocked. Avoid
    // a false success on a no-op pull, which performs no CAS write.
    if ((await slot.load())?.revision !== current?.revision) {
      throw new PilotError('Another window saved. Lock and reopen this tab before syncing.');
    }
  };
  if (initial) await replica.importTransfer(initial.packets, 'phone', initial.base);
  return {
    // WebCrypto keeps this key non-extractable. The encrypted profile is
    // still the sole on-disk source of the vault key.
    unlockKey: key,
    get revision() { return current!.revision; },
    review: (id: string) => choose(replica, id),
    async importPhone(raw: string) {
      if (!connection) throw Error('Unpaired');
      await fresh();
      const { packets, base } = readTransfer(raw, 'phone', { connection, vault });
      await replica.importTransfer(packets, 'phone', base);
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
    async backup(passphrase = '') {
      if (connection || !current) throw Error('Only local notebooks support this backup.');
      await fresh();
      const file = await localBackup(vault, current, profile, passphrase);
      await fresh();
      return file;
    },
    // Same notes, same journal. Only the way in changes, in one step.
    async protect(passphrase: string) {
      if (connection) throw Error('Paired');
      const { bytes } = await seal('local', passphrase, profile);
      const pointer = await profileSlot('local');
      try {
        const stored = await pointer.load();
        if (!stored || !ownProfile(stored.bytes)) throw new PilotError('This notebook already has a passphrase.');
        await pointer.swap(stored.revision, { revision: stored.revision + 1, bytes });
      } finally { pointer.close(); }
    },
    get pending() { return connection ? replica.pending : 0; },
    view: () => replica.view(),
    locations: (records: NotebookRecord[]) => locations(replica, records, !!connection),
    destination: connection?.account.slice(-4),
    // What another notebook has that this one never did, each thread followed
    // by its notes. Whatever was copied before and then edited or deleted here
    // stays the way it is here.
    missing(records: NotebookRecord[]) {
      const view = replica.view();
      const gone = new Set(view.deleted);
      const seen = new Set([...gone, ...view.records.map(recordKey)]);
      const fresh = records.filter(r => !seen.has(recordKey(r)));
      return records.flatMap(thread => thread.entity !== 'thread' || gone.has(recordKey(thread)) ? [] :
        fresh.filter(r => r === thread || r.entity === 'entry' && r.data.threadId === thread.data.id)
          .sort((a, b) => Number(b === thread) - Number(a === thread)));
    },
    async copy(records: NotebookRecord[]) {
      if (!connection) throw Error();
      await fresh();
      const missing = this.missing(records);
      if (!missing.length) throw new PilotError('Already copied or removed here. Nothing changed.');
      const room = MAX_RECORDS - replica.recordCount;
      if (missing.length > room) {
        throw new PilotError('Phone sync has room for ' + room + ' more threads and notes. This is ' + missing.length + '. Nothing was copied.');
      }
      // Small steps, so that a large notebook is not one unwieldy upload. If
      // one fails, copying again picks up where this stopped.
      for (let i = 0; i < missing.length; i += 32) {
        await replica.save(missing.slice(i, i + 32).map(record => ({ kind: 'put', record })));
      }
    },
    // Every change below is one encrypted, all-or-nothing step. Returns
    // whether anything was different.
    async change(make: (from: typeof edits, view: ReturnType<Replica['view']>, now: number) => Edit[]) {
      await fresh();
      const view = replica.view();
      const next = make(edits, view, Date.now());
      if (!next.length) return false;
      await commit(next, view.vector);
      return true;
    },
    async save(input: Parameters<typeof capture>[0] & { copyOf?: string }) {
      const now = Date.now();
      const { id, edits } = capture(input, now);
      if (!input.parent) {
        const duplicate = recentCopy(replica, edits, now);
        if (duplicate && input.copyOf !== duplicate) {
          await fresh();
          return { duplicate };
        }
      }
      if (replica.recordCount + edits.length > MAX_RECORDS) throw new PilotError('Notebook full. Back up your notes.');
      await commit(edits);
      return { selected: id };
    },
    async sync(session: DriveSession) {
      if (!connection || !current) throw Error('Unpaired');
      await fresh();
      await replica.sync(session.provider(connection.account, connection.header, confirmed(current), 'changes'));
      await fresh();
      if (replica.view().waiting.length) throw new PilotError('Waiting for earlier updates. Sync the other device first.');
    },
    close() { slot.close(); vault.key.fill(0); },
  };
}
