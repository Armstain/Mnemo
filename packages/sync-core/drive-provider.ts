import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, equalBytes, hexToBytes, utf8ToBytes } from '@noble/ciphers/utils.js';
import { MAX_PACKET, type Packet } from './batch';
import type { Provider, Scope } from './replica';
import { parseEnvelope, type Envelope } from './vault';

const root = 'https://www.googleapis.com';
const api = '/drive/v3';
const headerName = 'mnemo-pilot-v1';
const encode = encodeURIComponent;
const safeId = /^[A-Za-z0-9_-]{1,256}$/;
type File = { id: string; size: string; name: string; sha256Checksum?: string };
export type Account = { id: string; label: string };
export class PilotError extends Error {}

function sameHeader(a: Envelope | undefined, b: Envelope) {
  return !!a && a.version === b.version && a.epoch === b.epoch && a.id === b.id && a.wrapped === b.wrapped;
}

export class DriveSession {
  constructor(private token: string, private transport: typeof fetch = globalThis.fetch.bind(globalThis)) {}

  private async request(path: string, body?: string) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await this.transport(root + path, {
        method: body ? 'POST' : 'GET', body, signal: controller.signal, redirect: 'error',
        headers: { Authorization: 'Bearer ' + this.token,
          ...(body ? { 'Content-Type': 'multipart/related; boundary=mnemo_pilot_boundary' } : {}) },
      });
      if (response.status === 401 || response.status === 403) {
        throw new PilotError('Drive access is unavailable. Reconnect the original Google account and retry.');
      }
      if (response.status === 429 || response.status >= 500) {
        const retry = Number(response.headers.get('Retry-After'));
        throw new PilotError(retry > 0 ? 'Drive is busy. Retry in ' + retry + ' seconds.' : 'Drive is busy. Try again later.');
      }
      if (!response.ok) throw new PilotError('Drive could not finish the request. Check storage and access.');
      return await response.text();
    } catch (e) {
      if (e instanceof PilotError) throw e;
      throw new PilotError('Couldn’t reach Drive. Check your connection, then retry. Local changes are safe.');
    } finally { clearTimeout(timeout); }
  }

  async account(): Promise<Account> {
    const { user } = JSON.parse(await this.request(api + '/about?fields=user(permissionId,emailAddress)'));
    if (typeof user?.permissionId !== 'string' || !safeId.test(user.permissionId)) throw new PilotError('Cannot verify Drive account.');
    return { id: user.permissionId, label: user.emailAddress || 'Drive account ending in ' + user.permissionId.slice(-4) };
  }

  private async list(name: string, prefix = false) {
    const files: File[] = [];
    let page = '';
    for (let i = 0; i < 20; i++) {
      const q = "trashed = false and name " + (prefix ? 'contains' : '=') + " '" + name + "'";
      const url = api + '/files?spaces=appDataFolder&fields=nextPageToken,incompleteSearch,files(id,name,size,sha256Checksum)&q=' + encode(q);
      const data = JSON.parse(await this.request(url + page));
      if (!Array.isArray(data.files) || data.incompleteSearch) throw new PilotError('Incomplete list from Drive. Try again.');
      for (const file of data.files) {
        if (typeof file?.id !== 'string' || !safeId.test(file.id) || typeof file.name !== 'string' ||
            !(prefix ? file.name.startsWith(name) : file.name === name) ||
            !Number.isSafeInteger(Number(file.size)) || Number(file.size) < 1) throw Error('Invalid file metadata');
        files.push(file);
      }
      if (files.length > 256) break;
      if (!data.nextPageToken) return files;
      page = '&pageToken=' + encode(data.nextPageToken);
    }
    throw new PilotError('Pilot file limit reached. Keep a local backup.');
  }

  private async media(file: File, max: number) {
    if (Number(file.size) > max) throw Error('File too large');
    const text = await this.request(api + '/files/' + file.id + '?alt=media');
    if (text.length !== Number(file.size)) throw Error('Incomplete Drive file');
    return text;
  }

  private async create(name: string, payload: string) {
    const body = ['--mnemo_pilot_boundary', 'Content-Type: application/json; charset=UTF-8', '',
      JSON.stringify({ name, parents: ['appDataFolder'] }), '--mnemo_pilot_boundary',
      'Content-Type: application/octet-stream', '', payload, '--mnemo_pilot_boundary--', ''].join('\r\n');
    await this.request('/upload' + api + '/files?uploadType=multipart&fields=id', body);
  }

  async header(): Promise<Envelope | undefined> {
    let result: Envelope | undefined;
    for (const file of await this.list(headerName)) {
      const header = parseEnvelope(await this.media(file, 1024));
      if (result && !sameHeader(result, header)) throw new PilotError('Multiple vaults found. Sync stopped.');
      result = header;
    }
    if (!result && (await this.list('mnemo-b1-', true)).length) {
      throw new PilotError('The vault header is missing. Keep your local copy and recover the original Drive files.');
    }
    return result;
  }

  async verify(account: string, header: Envelope, allowCreate = false) {
    if ((await this.account()).id !== account) throw new PilotError('Different Google account. Reconnect your original account.');
    let remote = await this.header();
    if (!remote && allowCreate) {
      await this.create(headerName, JSON.stringify(header));
      remote = await this.header();
    }
    if (!sameHeader(remote, header)) {
      throw new PilotError('The original vault is missing or changed. Sync stopped. Keep your local copy.');
    }
  }

  // One immutable bearer token for this session. A new grant must start over
  // with account + header verification. Never refresh mid-transfer.
  provider(account: string, header: Envelope, confirmed: Packet[], incremental = false): Provider {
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
    return {
      // Bounded full scans avoid relying on a changes cursor for rollback
      // detection. The second scan after writes also catches racing uploads.
      read: async scope => {
        await check(scope);
        const files = await this.list(prefix, true);
        if (files.reduce((n,f) => n + Number(f.size), 0) > 16 * 1024 * 1024) throw Error('Pilot history full');
        const received = new Map<string, Packet>();
        for (const file of files) {
          const id = file.name.slice(prefix.length);
          const old = received.get(id) ?? known.get(id);
          const p = old && unchanged(file, old) ? old : await download(file);
          if (old && !equalBytes(old.bytes, p.bytes)) throw changed();
          received.set(p.id, p);
        }
        for (const id of known.keys()) if (!received.has(id)) throw changed();
        const packets = [...received.values()].filter(p => !incremental || !known.has(p.id));
        for (const p of received.values()) known.set(p.id, p);
        if (known.size > 128) throw new PilotError('This pilot supports up to 128 batches. Export a backup.');
        return { packets, cursor: 'full-v1', more: false };
      },
      put: async (scope, packet) => {
        await check(scope);
        if (!/^[a-f0-9]{32}$/.test(packet.id) || packet.bytes.length > MAX_PACKET) throw Error('Malformed packet');
        const name = prefix + packet.id;
        let files = await this.list(name);
        if (!files.length) {
          if (known.size >= 128) throw new PilotError('Pilot limit reached. Export a backup before disconnecting.');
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
