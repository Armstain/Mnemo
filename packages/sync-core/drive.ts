import { fileName, verify } from './probe';

export const scope = 'https://www.googleapis.com/auth/drive.appdata';
const root = 'https://www.googleapis.com';
const api = '/drive/v3';
const space = 'appDataFolder';
const param = encodeURIComponent;
type FileInfo = { id: string; size?: string; name?: string };
type List = { files: FileInfo[]; nextPageToken?: string; incompleteSearch?: boolean };
type Changes = { changes: { fileId: string }[]; nextPageToken?: string; newStartPageToken?: string };

export class DriveError extends Error {
  constructor(readonly status: number) {
    super(status === 401 ? 'Drive session expired. Reconnect and retry.'
      : status === 403 ? 'Drive denied the request. Check the OAuth project, scope and quota.'
      : 'Drive request failed (' + status + '). Retry with the same test code.');
  }
}

export class Drive {
  // Native worker fetch rejects the Drive instance as its receiver.
  constructor(private token: string, private transport: typeof fetch = globalThis.fetch.bind(globalThis)) {}

  private async call(path: string, body?: string, contentType?: string) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await this.transport(root + path, {
        method: body ? 'POST' : 'GET', body, signal: controller.signal,
        headers: { Authorization: 'Bearer ' + this.token, ...(contentType ? { 'Content-Type': contentType } : {}) },
      });
      if (!response.ok) throw new DriveError(response.status);
      return await response.text();
    } finally {
      clearTimeout(timer);
    }
  }

  private async list(name: string) {
    const results: FileInfo[] = [];
    let page = '';
    for (let i = 0; i < 20; i++) {
      const q = param("trashed = false and name = '" + name + "'");
      const query = '?spaces=' + space + '&q=' + q + '&fields=nextPageToken,incompleteSearch,files(id,size)';
      const data: List = JSON.parse(await this.call(api + '/files' + query + page));
      if (data.incompleteSearch || !Array.isArray(data.files)) throw Error('Drive returned an incomplete search.');
      results.push(...data.files);
      if (results.length > 20) break;
      if (!data.nextPageToken) return results;
      page = '&pageToken=' + param(data.nextPageToken);
    }
    throw Error('Too many test results. Start a new test.');
  }

  async read(code: string, challenge?: string) {
    const name = fileName(code, challenge === undefined ? 'phone' : 'chrome');
    const files = await this.list(name);
    let found: { packet: string; id: string } | undefined;
    for (const file of files) {
      if (!/^[a-zA-Z0-9_-]+$/.test(file.id) || !(Number(file.size) > 0 && Number(file.size) <= 512)) {
        throw Error('Unexpected test file metadata.');
      }
      const packet = await this.call(api + '/files/' + file.id + '?alt=media');
      verify(code, packet, challenge);
      if (found && found.packet !== packet) throw Error('Conflicting test files. Start a new test.');
      found = { packet, id: file.id };
    }
    return found;
  }

  async publish(code: string, packet: string, challenge?: string) {
    verify(code, packet, challenge);
    // Reconcile a lost upload response before retrying. Only immutable,
    // authenticated packets from this run can be accepted.
    const existing = await this.read(code, challenge);
    if (existing) {
      if (existing.packet !== packet && challenge === undefined) throw Error('Unexpected existing test. Start again.');
      return existing;
    }
    const name = fileName(code, challenge === undefined ? 'phone' : 'chrome');
    const boundary = 'mnemo_probe_boundary';
    const body = [
      '--' + boundary, 'Content-Type: application/json; charset=UTF-8', '',
      JSON.stringify({ name, parents: [space] }),
      '--' + boundary, 'Content-Type: application/octet-stream', '', packet, '--' + boundary + '--', '',
    ].join('\r\n');
    await this.call('/upload' + api + '/files?uploadType=multipart&fields=id', body,
      'multipart/related; boundary=' + boundary);
    const saved = await this.read(code, challenge);
    if (!saved || saved.packet !== packet) throw Error('Upload unconfirmed. Retry with the same code.');
    return saved;
  }

  async cursor(): Promise<string> {
    const token = JSON.parse(await this.call(api + '/changes/startPageToken')).startPageToken;
    if (!token || typeof token !== 'string') throw Error('No changes cursor.');
    return token;
  }

  // This capability is independent of the file exchange. Never infer delivery
  // from the feed alone. Always validate the actual file with read().
  async changed(cursor: string, id: string): Promise<boolean> {
    let page = cursor;
    for (let i = 0; i < 20; i++) {
      const query = '?spaces=' + space + '&fields=nextPageToken,newStartPageToken,changes(fileId)&pageToken=' + param(page);
      const data: Changes = JSON.parse(await this.call(api + '/changes' + query));
      if (data.changes.some(change => change.fileId === id)) return true;
      if (!data.nextPageToken) return false;
      page = data.nextPageToken;
    }
    throw Error('Changes scan limit reached.');
  }
}
