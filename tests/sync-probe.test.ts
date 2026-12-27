import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { Drive } from '../packages/sync-core/drive';
import { fileName, samples, seal, verify } from '../packages/sync-core/probe';
import { createRun, receive, restoreRun, send } from '../phase0/phone';
import { answerDrive } from '../extensions/chrome/exchange';

const random = (n: number) => new Uint8Array(randomBytes(n));
const flip = (packet: string) => (packet[0] === '0' ? '1' : '0') + packet.slice(1);
const json = (value: unknown) => new Response(JSON.stringify(value));

function stash() {
  const data: Record<string, string> = {};
  return {
    data,
    async get() { return { ...data }; },
    async set(entry: Record<string, string>) { Object.assign(data, entry); },
    async remove(key: string) { delete data[key]; },
  };
}

// Test only. Each instance represents one account's app-data space.
// Model empty intermediate pages and an upload committed before a disconnect.
function server(code: string) {
  const files: { name: string; id: string; body: string }[] = [];
  const options = { disconnect: false, feedError: 0, denial: 0 };
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const params = url.searchParams;
    expect(url.origin).toBe('https://www.googleapis.com');
    expect(new Headers(init?.headers).get('Authorization')).toMatch(/^Bearer (phone|chrome)$/);
    const wire = url.href + String(init?.body);
    for (const plain of [code, samples.phone, samples.chrome]) expect(wire).not.toContain(plain);
    if (options.denial) return new Response(null, { status: options.denial });
    switch (url.pathname) {
      case '/drive/v3/changes/startPageToken':
        return json({ startPageToken: 'first+page' });
      case '/drive/v3/changes':
        expect(params.get('spaces')).toBe('appDataFolder');
        if (options.feedError) return new Response(null, { status: options.feedError });
        if (params.get('pageToken') === 'first+page') return json({ changes: [], nextPageToken: 'last' });
        expect(params.get('pageToken')).toBe('last');
        return json({ changes: files.map(f => ({ fileId: f.id })), newStartPageToken: 'end' });
      case '/drive/v3/files': {
        expect(params.get('spaces')).toBe('appDataFolder');
        if (!params.get('pageToken')) return json({ files: [], nextPageToken: 'two+three' });
        expect(params.get('pageToken')).toBe('two+three');
        const name = params.get('q')?.match(/^trashed = false and name = '(mnemo-probe-v1-[a-f0-9]{32})'$/)?.[1];
        expect(name).toBeDefined();
        return json({ files: files.filter(f => f.name === name).map(f => ({ id: f.id, size: String(f.body.length) })) });
      }
      case '/upload/drive/v3/files': {
        expect(init?.method).toBe('POST');
        expect(params.get('uploadType')).toBe('multipart');
        const content = new Headers(init?.headers).get('Content-Type');
        expect(content).toMatch(/^multipart\/related; boundary=/);
        const boundary = content!.split('boundary=')[1];
        const parts = String(init?.body).split('--' + boundary);
        expect(parts).toHaveLength(4);
        const metadata = JSON.parse(parts[1].split('\r\n\r\n')[1]);
        expect(metadata.parents).toEqual(['appDataFolder']);
        const body = parts[2].split('\r\n\r\n')[1].trim();
        expect(body).toMatch(/^[a-f0-9]+$/);
        const id = 'id_' + files.length;
        files.push({ name: metadata.name, body, id });
        if (options.disconnect) throw Error('Disconnected');
        return json({ id });
      }
      default: {
        expect(params.get('alt')).toBe('media');
        const file = files.find(f => url.pathname === '/drive/v3/files/' + f.id);
        if (!file) throw Error('Unexpected Drive request');
        return new Response(file.body);
      }
    }
  };
  return { files, options, phone: new Drive('phone', transport), chrome: new Drive('chrome', transport) };
}

describe('disposable bilingual messages', () => {
  it('rejects changed, truncated, wrong-key, reversed and stale messages', () => {
    const { code, packet } = createRun(random);
    const reply = seal(code, random, packet);
    verify(code.toUpperCase(), reply, packet);
    expect(() => verify(flip(code), packet)).toThrow();
    expect(() => verify(code, flip(packet))).toThrow();
    expect(() => seal(code, random, packet.slice(2))).toThrow();
    expect(() => verify(code, reply)).toThrow();
    expect(() => verify(code, reply, seal(code, random))).toThrow();
    expect(() => verify(code, flip(reply), packet)).toThrow();
    expect(() => restoreRun(JSON.stringify({ code, packet: reply }))).toThrow();
    expect(() => fileName('bad code', 'phone')).toThrow();
  });
});

describe('Drive REST simulation', () => {
  it('calls the default fetch with the worker global as its receiver', async () => {
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ files: [] }));
    try {
      expect(await new Drive('fixture').read(createRun(random).code)).toBeUndefined();
      expect(request.mock.contexts[0]).toBe(globalThis);
    } finally {
      request.mockRestore();
    }
  });

  it('exchanges both samples across pages and confirms changes', async () => {
    const run = createRun(random);
    const s = server(run.code);
    const sent = await send(s.phone, run);
    await expect(receive(s.phone, sent)).rejects.toThrow('No reply');
    await answerDrive(s.chrome, run.code, stash(), random);
    expect(await receive(s.phone, sent)).toMatch('Changes feed confirmed');
    expect(s.files).toHaveLength(2);
    s.options.feedError = 410;
    expect(await receive(s.phone, sent)).toMatch('feed unconfirmed');
  });

  it('reconciles lost responses after phone and worker restart', async () => {
    const run = createRun(random);
    const s = server(run.code);
    const storage = stash();
    const persisted = JSON.stringify(run);
    s.options.disconnect = true;
    await expect(send(s.phone, run)).rejects.toThrow('Disconnected');
    const sent = await send(s.phone, restoreRun(persisted));
    await expect(answerDrive(s.chrome, run.code, storage, random)).rejects.toThrow('Disconnected');
    expect(Object.values(storage.data)).toEqual([s.files[1].body]);
    expect(JSON.stringify(storage.data)).not.toContain(run.code);
    await answerDrive(s.chrome, run.code, storage, () => { throw Error('Must reuse staged reply'); });
    expect(storage.data).toEqual({});
    await answerDrive(s.chrome, run.code, storage, random);
    expect(s.files).toHaveLength(2);
    expect(await receive(s.phone, sent)).toMatch('confirmed');
  });

  it('fails closed for an empty account, denied consent or cleared app data', async () => {
    const run = createRun(random);
    const s = server(run.code);
    const other = server(run.code);
    const sent = await send(s.phone, run);
    await expect(answerDrive(other.chrome, run.code, stash(), random)).rejects.toThrow('Nothing was uploaded');
    expect(other.files).toHaveLength(0);
    s.options.denial = 403;
    await expect(answerDrive(s.chrome, run.code, stash(), random)).rejects.toMatchObject({ status: 403 });
    s.options.denial = 401;
    await expect(receive(s.phone, sent)).rejects.toMatchObject({ status: 401 });
    s.options.denial = 0;
    s.files.length = 0;
    await expect(receive(s.phone, sent)).rejects.toThrow('Original missing');
  });

  it('accepts identical copies but rejects conflicts and tampered replies', async () => {
    const run = createRun(random);
    const s = server(run.code);
    const sent = await send(s.phone, run);
    await answerDrive(s.chrome, run.code, stash(), random);
    const copy = { ...s.files[1], id: 'copy' };
    s.files.push(copy);
    await expect(receive(s.phone, sent)).resolves.toMatch('confirmed');
    copy.body = seal(run.code, random, run.packet);
    await expect(receive(s.phone, sent)).rejects.toThrow('Conflicting');
    copy.body = flip(copy.body);
    await expect(receive(s.phone, sent)).rejects.toThrow('authenticate');
  });
});
