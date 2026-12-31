import { nothing } from './baseline';
import { FOLD_PACKETS, MAX_DRIVE_FILES } from './limits';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, equalBytes, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { MAX_PACKET, type Packet } from './batch';
import { ExpiredCursor, type Provider, type Scope } from './replica';
import { normalizeCode, parseEnvelope, recoverVault, type Envelope } from './vault';

const root = 'https://www.googleapis.com';
const api = '/drive/v3';
const headerName = 'mnemo-pilot-v1';
// The original file stays in place for existing clients. Additional vaults
// are immutable and use their own random public vault IDs, never a code.
const vaultPrefix = 'mnemo-vault-v1-';
// Named for how many changes one stands for, so the fullest is found without
// downloading any. Drive can count the changes themselves already.
const basePrefix = 'mnemo-base-v1-';
const baseName = /^(\d{6})-([a-f0-9]{32})$/;
const encode = encodeURIComponent;
const safeId = /^[A-Za-z0-9_-]{1,256}$/;
type File = { id: string; size: string; name: string; sha256Checksum?: string };
export type Account = { id: string; label: string };
export class PilotError extends Error {}
// Nothing is wrong with the request itself. Asking again later can work.
export class DriveUnreachable extends PilotError {}

function sameHeader(a: Envelope | undefined, b: Envelope) {
  return !!a && a.version === b.version && a.epoch === b.epoch && a.id === b.id && a.wrapped === b.wrapped;
}

// Session-local counts only. Never retain identifiers, request URLs or bodies.
export class DriveSession {
  private verified?: { id: string; email: string };
  accountHint(id: string) { return this.verified?.id === id ? this.verified.email : ''; }
  private requests = 0;
  private uploads = 0;
  get usage() { return { requests: this.requests, uploads: this.uploads }; }

  constructor(private token: string, private transport: typeof fetch = globalThis.fetch.bind(globalThis)) {}

  private readonly active = new Set<AbortController>();
  close() {
    this.token = '';
    this.verified = undefined;
    for (const controller of this.active) controller.abort();
  }

  private async request(path: string, body?: string) {
    if (!this.token) throw new PilotError('Drive session ended. Reconnect to sync.');
    const controller = new AbortController();
    this.active.add(controller);
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      this.requests++;
      if (body) this.uploads++;
      const response = await this.transport(root + path, {
        method: body ? 'POST' : 'GET', body, signal: controller.signal, redirect: 'error',
        headers: { Authorization: 'Bearer ' + this.token,
          ...(body ? { 'Content-Type': 'multipart/related; boundary=mnemo_pilot_boundary' } : {}) },
      });
      if (response.status === 410 && path.startsWith(api + '/changes?')) throw new ExpiredCursor();
      let rateLimited = response.status === 429;
      if (response.status === 403) {
        // Drive also uses 403 for quota errors. Do not display Google's raw messages.
        const data = await response.json().catch(() => null);
        const reasons = Array.isArray(data?.error?.errors)
          ? data.error.errors.map((item: { reason?: string }) => item?.reason) : [];
        if (reasons.includes('storageQuotaExceeded')) {
          throw new PilotError('Google Drive is full. Your changes are saved locally. Free space in Drive, then sync again.');
        }
        rateLimited = reasons.includes('userRateLimitExceeded') || reasons.includes('rateLimitExceeded');
      }
      if (rateLimited || response.status >= 500) {
        const value = response.headers.get('Retry-After')?.trim() ?? '';
        const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
        throw new DriveUnreachable(Number.isSafeInteger(seconds) && seconds > 0
          ? 'Drive is busy. Retry in ' + seconds + ' seconds. Changes stay local.'
          : 'Drive is busy. Changes stay local. Try again later.');
      }
      if (response.status === 401 || response.status === 403) {
        throw new PilotError('Drive access is unavailable. Reconnect the original Google account and retry.');
      }
      if (!response.ok) throw new PilotError('Drive could not finish the request. Check storage and access.');
      return await response.text();
    } catch (e) {
      if (e instanceof PilotError || e instanceof ExpiredCursor) throw e;
      throw new DriveUnreachable('Couldn’t reach Drive. Check your connection, then retry. Local changes are safe.');
    } finally {
      this.active.delete(controller);
      clearTimeout(timeout);
    }
  }

  // Drive responses may include private data. Only show known stages to the user.
  private async json(path: string, failure: string) {
    const raw = await this.request(path);
    try {
      const data = JSON.parse(raw);
      if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    } catch { /* Keep response contents out of exceptions and logs. */ }
    throw new PilotError(failure);
  }

  async account(): Promise<Account> {
    const { user } = await this.json(api + '/about?fields=user(permissionId,emailAddress)',
      'Drive returned an unreadable account response. Reconnect and try again. (D01)');
    if (typeof user?.permissionId !== 'string' || !safeId.test(user.permissionId)) throw new PilotError('Cannot verify Drive account. Reconnect the original Google account. (D02)');
    this.verified = typeof user.emailAddress === 'string' && user.emailAddress.includes('@') ?
      { id: user.permissionId, email: user.emailAddress } : undefined;
    return { id: user.permissionId, label: typeof user.emailAddress === 'string' && user.emailAddress || 'Drive account ending in ' + user.permissionId.slice(-4) };
  }

  private async list(name: string, prefix = false) {
    const files: File[] = [];
    let page = '';
    for (let i = 0; i < 100; i++) {
      const q = "trashed = false and name " + (prefix ? 'contains' : '=') + " '" + name + "'";
      // Oldest first, so that no change arrives long before one it builds on.
      const url = api + '/files?spaces=appDataFolder&pageSize=1000&orderBy=createdTime&fields=nextPageToken,incompleteSearch,files(id,name,size,sha256Checksum)&q=' + encode(q);
      const data = await this.json(url + page, prefix
        ? 'Drive returned an unreadable sync history list. Retry later. (D03)'
        : 'Drive returned an unreadable file list. Retry later. (D04)');
      if (!Array.isArray(data.files) || data.incompleteSearch) throw new PilotError('Incomplete list from Drive. Try again.');
      for (const file of data.files) {
        // A search hit is only a candidate. Ignore unrelated names (including
        // old probe files) before reading metadata or downloading any content.
        if (typeof file?.name !== 'string' || !file.name) {
          throw new PilotError('Drive omitted a file name. Sync stopped to protect your notes. (D05)');
        }
        if (prefix && !file.name.startsWith(name)) continue;
        if (!prefix && file.name !== name) {
          throw new PilotError('Drive returned an unexpected file for an exact lookup. Retry later. (D06)');
        }
        if (typeof file.id !== 'string' || !safeId.test(file.id)) {
          throw new PilotError('Drive returned an invalid file ID. Keep the original Drive files. (D07)');
        }
        if (!Number.isSafeInteger(Number(file.size)) || Number(file.size) < 1) {
          throw new PilotError('Drive returned a missing or invalid file size. Keep the original Drive files. (D08)');
        }
        files.push(file);
      }
      if (files.length > MAX_DRIVE_FILES) break;
      if (data.nextPageToken == null || data.nextPageToken === '') return files;
      if (typeof data.nextPageToken !== 'string' || data.nextPageToken.length > 4000) {
        throw new PilotError('Incomplete list from Drive. Try again. (D09)');
      }
      page = '&pageToken=' + encode(data.nextPageToken);
    }
    throw new PilotError('This Drive notebook has reached its file limit. Your notes on this device are safe.');
  }

  private async media(file: File, max: number) {
    if (Number(file.size) > max) throw new PilotError('A Drive file exceeds the sync limit. Keep the original Drive files. (D10)');
    const text = await this.request(api + '/files/' + file.id + '?alt=media');
    if (text.length !== Number(file.size)) throw new PilotError('Drive returned an incomplete file. Retry on a stable connection. (D11)');
    return text;
  }

  private async create(name: string, payload: string) {
    const body = ['--mnemo_pilot_boundary', 'Content-Type: application/json; charset=UTF-8', '',
      JSON.stringify({ name, parents: ['appDataFolder'] }), '--mnemo_pilot_boundary',
      'Content-Type: application/octet-stream', '', payload, '--mnemo_pilot_boundary--', ''].join('\r\n');
    await this.request('/upload' + api + '/files?uploadType=multipart&fields=id', body);
  }

  private linkName(id: string) {
    if (!/^[a-f0-9]{32}$/.test(id)) throw new PilotError('Invalid browser request.');
    return 'mnemo-link-v1-' + id;
  }

  async browserReply(id: string) {
    const files = await this.list(this.linkName(id));
    if (files.length > 1) throw new PilotError('Multiple approvals. Show a new QR and try again.');
    return files.length ? this.media(files[0], 1024) : null;
  }

  async approveBrowser(id: string, header: Envelope, sealed: string) {
    if (!/^[a-f0-9]{512}$/.test(sealed)) throw new PilotError('Cannot encrypt browser approval.');
    await this.create(this.linkName(id), JSON.stringify({ header, sealed }));
  }

  private async readHeader(name: string, files: File[]) {
    let result: Envelope | undefined;
    for (const file of files) {
      const raw = await this.media(file, 1024);
      let header: Envelope;
      try { header = parseEnvelope(raw); }
      catch { throw new PilotError('The Drive vault header is unreadable. Keep your recovery code and existing files. (D12)'); }
      if (name !== headerName && name !== vaultPrefix + header.id) {
        throw new PilotError('Drive vault identity changed. Sync stopped.');
      }
      if (result && !sameHeader(result, header)) throw new PilotError('Multiple vaults found. Sync stopped.');
      result = header;
    }
    return result;
  }

  private async additionalHeaders() {
    const groups = new Map<string, File[]>();
    for (const file of await this.list(vaultPrefix, true)) {
      if (!/^[a-f0-9]{32}$/.test(file.name.slice(vaultPrefix.length))) {
        throw new PilotError('Unexpected Drive vault name. Keep your original files.');
      }
      const group = groups.get(file.name) ?? [];
      group.push(file);
      groups.set(file.name, group);
    }
    return groups;
  }

  async header(): Promise<Envelope | undefined> {
    const result = await this.readHeader(headerName, await this.list(headerName));
    if (result) return result;
    for (const [name, files] of await this.additionalHeaders()) {
      return this.readHeader(name, files);
    }
    if ((await this.list('mnemo-b1-', true)).length) {
      throw new PilotError('The vault header is missing. Keep your local copy and recover the original Drive files.');
    }
    return result;
  }

  // Pairing is the only time we need to discover other vaults. The code
  // is verified locally. Never put it in a file name, URL or request body.
  async openWithCode(account: string, first: Envelope, input: string) {
    const code = normalizeCode(input);
    const wrong = () => new PilotError('Check the 32-character recovery code and Google account.');
    if (!/^[a-f0-9]{32}$/.test(code)) throw wrong();
    const open = (header: Envelope) => {
      try { return { header, vault: recoverVault(header, account, code) }; }
      catch { return undefined; }
    };
    const original = open(first);
    if (original) return original;
    await this.checkAccount(account);
    for (const [name, files] of await this.additionalHeaders()) {
      if (name === vaultPrefix + first.id) continue;
      const header = await this.readHeader(name, files);
      const match = header && open(header);
      if (match) return match;
    }
    throw wrong();
  }

  private async checkAccount(account: string) {
    if ((await this.account()).id !== account) throw new PilotError('Different Google account. Reconnect your original account.');
  }

  // Cache only the location for this grant. Always reread and compare the
  // complete envelope before accessing data, even after a successful upload.
  private readonly named = new Set<string>();

  private async checkNamed(header: Envelope, create: boolean) {
    const name = vaultPrefix + header.id;
    let found = await this.readHeader(name, await this.list(name));
    if (!found && create) {
      await this.create(name, JSON.stringify(header));
      found = await this.readHeader(name, await this.list(name));
    }
    if (!sameHeader(found, header)) {
      throw new PilotError('The original vault is missing or changed. Sync stopped. Keep your local copy.');
    }
    this.named.add(header.id);
  }

  async createSeparateVault(account: string, original: Envelope, next: Envelope) {
    if (original.id === next.id) throw new PilotError('Use a new vault identity.');
    await this.verify(account, original);
    // A lost response can leave a matching file on Drive. Reuse it on retry.
    await this.checkNamed(next, true);
  }

  async verify(account: string, header: Envelope, allowCreate = false) {
    await this.checkAccount(account);
    if (this.named.has(header.id)) return this.checkNamed(header, false);
    let remote = await this.header();
    if (!remote && allowCreate) {
      await this.create(headerName, JSON.stringify(header));
      remote = await this.header();
    }
    if (!sameHeader(remote, header)) {
      if (allowCreate) throw new PilotError('The Drive vault changed. Open a fresh preview.');
      return this.checkNamed(header, false);
    }
  }

  private async delta(prefix: string, cursor: string | null, verifyCurrentHeader: () => Promise<void>) {
    const token = (value: unknown): string => {
      if (typeof value !== 'string' || !value.length || value.length > 4000) throw Error('Invalid Drive cursor');
      return value;
    };
    const saved = cursor?.match(/^drive1:(\d+):(.+)$/);
    const now = Date.now();
    const lastScan = Number(saved?.[1]);
    // Get a token BEFORE listing. A concurrent upload will appear in the
    // subsequent feed, even if it landed between two listing pages.
    let scan = !saved || now < lastScan || now - lastScan >= 86400000;
    let page = scan ? token(JSON.parse(await this.request(api + '/changes/startPageToken')).startPageToken)
      : token(saved![2]);
    const listed = scan ? await this.list(prefix, true) : [];
    const files = new Map(listed.map(f => [f.id, f]));
    let reconcile = false;
    for (let i = 0; i < 20; i++) {
      const query = '?spaces=appDataFolder&includeRemoved=true&pageSize=100&fields=' +
        'nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,trashed,size,sha256Checksum))&pageToken=';
      const data = JSON.parse(await this.request(api + '/changes' + query + encode(page)));
      if (!Array.isArray(data.changes)) throw Error('Incomplete change feed');
      for (const change of data.changes) {
        const f = change.file;
        // Of use only to a device that lists everything anyway.
        if (!change.removed && typeof f?.name === 'string' && f.name.startsWith(basePrefix)) continue;
        if (change.removed || !f || f.trashed || typeof f.name !== 'string' || !f.name.startsWith(prefix)) {
          // Removals need not include the old file name. A rename out of
          // our namespace is equally ambiguous. Never translate it to a delete.
          reconcile = true;
          continue;
        }
        if (!safeId.test(f.id) || typeof f.id !== 'string' || f.id !== change.fileId ||
            !Number.isSafeInteger(Number(f.size)) || Number(f.size) < 1) throw Error('Invalid Drive change');
        files.set(f.id, f);
        if (files.size > MAX_DRIVE_FILES) throw Error('Too many changes');
      }
      if (data.nextPageToken) {
        const next = token(data.nextPageToken);
        if (next === page) throw Error('Stalled Drive change feed');
        page = next;
        continue;
      }
      const end = token(data.newStartPageToken);
      if (reconcile) {
        await verifyCurrentHeader();
        scan = true;
      }
      return { files: reconcile ? await this.list(prefix, true) : [...files.values()], scan,
        cursor: 'drive1:' + (scan ? now : lastScan) + ':' + end };
    }
    if (!scan) throw new ExpiredCursor();
    throw new PilotError('Drive history needs a fresh scan. Retry sync.');
  }

  // One immutable bearer token for this session. A new grant must start over
  // with account + header verification. Never refresh mid-transfer.
  provider(account: string, header: Envelope, confirmed: Packet[], incremental: boolean | 'changes' = false): Provider {
    const prefix = 'mnemo-b1-' + header.id + '-';
    const known = new Map(confirmed.map(p => [p.id, p]));
    // The browser already authenticated its local packets on unlock. Drive
    // computes the checksum over the ASCII hex file, not the binary packet.
    // An absent checksum requires readback. Track every expected ID even
    // when no new bytes need to be returned to the journal.
    const digests = new Map<string, string>();
    const unchanged = (file: File, prior: Packet) => {
      if (!incremental || !file.sha256Checksum || Number(file.size) !== prior.bytes.length * 2) return false;
      let digest = digests.get(prior.id);
      if (!digest) {
        digest = bytesToHex(sha256(utf8ToBytes(bytesToHex(prior.bytes))));
        digests.set(prior.id, digest);
      }
      return digest === file.sha256Checksum;
    };
    const check = async (scope: Scope) => {
      if (scope.id !== header.id || scope.epoch !== header.epoch || !/^[a-f0-9]{32}$/.test(header.id)) throw Error('Vault changed');
      await this.verify(account, header);
    };
    const download = async (file: File) => {
      const id = file.name.slice(prefix.length);
      if (!/^[a-f0-9]{32}$/.test(id)) throw Error('Malformed packet name');
      const bytes = hexToBytes(await this.media(file, MAX_PACKET * 2));
      return { id, bytes };
    };
    const changed = () => new PilotError('Drive history is missing or different. Sync stopped to protect your notes.');
    const baselines = async () => (await this.list(basePrefix + header.id + '-', true)).flatMap(file => {
      const [, size, id] = file.name.slice(basePrefix.length + header.id.length + 1).match(baseName) ?? [];
      return id ? [{ file, id, size: Number(size) }] : [];
    }).sort((a, b) => b.size - a.size);
    // Files still to download. Handed over in small pages, so that a device
    // can fold what it has before it takes in more.
    let waiting: { groups: [string, File[]][]; cursor: string } | undefined;
    return {
      caughtUpOnRead: incremental === 'changes',
      read: async (scope, cursor, folded = nothing) => {
        await check(scope);
        const packets: Packet[] = [];
        if (!waiting) {
          const page = incremental === 'changes'
            ? await this.delta(prefix, cursor, () => this.verify(account, header))
            : { files: await this.list(prefix, true), cursor: 'full-v1', scan: true };
          const groups = new Map<string, File[]>();
          for (const file of page.files) {
            const id = file.name.slice(prefix.length);
            if (!/^[a-f0-9]{32}$/.test(id)) throw Error('Malformed packet name');
            groups.set(id, [...groups.get(id) ?? [], file]);
          }
          if (page.scan) for (const id of known.keys()) if (!groups.has(id)) throw changed();
          let past = 0;
          for (const [id, files] of groups) {
            const prior = known.get(id);
            if (folded.has(id)) past++;
            else if (prior) {
              for (const file of files) {
                if (!unchanged(file, prior) && !equalBytes((await download(file)).bytes, prior.bytes)) throw changed();
              }
              if (!incremental) packets.push(prior);
            } else continue;
            groups.delete(id);
          }
          if (page.scan && past < folded.size) throw changed();
          waiting = { groups: [...groups], cursor: page.cursor };
          // Far behind, one baseline replaces most of the downloads.
          const [best] = page.scan && groups.size > 32 ? await baselines() : [];
          if (best && best.size > folded.size) {
            const text = await this.media(best.file, MAX_PACKET * 2);
            if (/^([a-f0-9]{2})+$/.test(text)) {
              return { packets, base: { id: best.id, bytes: hexToBytes(text) }, cursor: 'more:' + Date.now(), more: true };
            }
          }
        }
        const groups = waiting.groups.filter(([id]) => !folded.has(id));
        for (const [id, [first, ...copies]] of groups.splice(0, 64)) {
          const packet = await download(first);
          for (const file of copies) {
            if (!unchanged(file, packet) && !equalBytes((await download(file)).bytes, packet.bytes)) throw changed();
          }
          known.set(id, packet);
          packets.push(packet);
        }
        const { cursor: end } = waiting;
        waiting = groups.length ? { groups, cursor: end } : undefined;
        // An unfinished list is started over by the next session.
        return { packets, cursor: waiting ? 'more:' + Date.now() + ':' + groups.length : end, more: !!waiting };
      },
      share: async (scope, base, size) => {
        await check(scope);
        const [best] = await baselines();
        if (size > 999999 || best && best.size + FOLD_PACKETS / 2 > size) return;
        await this.create(basePrefix + header.id + '-' + String(size).padStart(6, '0') + '-' + base.id, bytesToHex(base.bytes));
      },
      put: async (scope, packet) => {
        await check(scope);
        if (!/^[a-f0-9]{32}$/.test(packet.id) || packet.bytes.length > MAX_PACKET) throw Error('Malformed packet');
        const name = prefix + packet.id;
        let files = await this.list(name);
        if (!files.length) {
          await this.create(name, bytesToHex(packet.bytes));
          files = await this.list(name);
        }
        if (!files.length) throw new PilotError('Upload unconfirmed. Retry to verify the saved copy.');
        for (const file of files) if (!equalBytes((await download(file)).bytes, packet.bytes)) throw changed();
        known.set(packet.id, packet);
        return packet;
      },
    };
  }
}
