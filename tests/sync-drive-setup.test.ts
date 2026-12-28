import { expect, it } from 'vitest';
import { DriveSession, PilotError } from '@/packages/sync-core/drive-provider';
import { pairing } from '@/extensions/capture/notebook';

const probe = { id: 'old', name: 'mnemo-probe-v1-' + '1'.repeat(32), size: '128' };
const header = { id: 'vault', name: 'mnemo-pilot-v1', size: '22' };
function drive(...results: unknown[]) {
  const calls: string[] = [];
  const session = new DriveSession('example', async (url, init) => {
    expect(init?.method).toBe('GET');
    calls.push(new URL(String(url)).pathname);
    const data = results.shift();
    return new Response(typeof data === 'string' ? data : JSON.stringify(data));
  });
  return { session, calls };
}
const account = { user: { permissionId: '12345' } };

it('ignores unrelated probe hits in a prefix search without downloading their contents', async () => {
  const { session, calls } = drive(account, { files: [] }, { files: [] }, { files: [probe] });
  await expect(pairing(session)).rejects.toThrow('Turn on sync in Android');
  expect(calls).toEqual(['/drive/v3/about', '/drive/v3/files', '/drive/v3/files', '/drive/v3/files']);
  expect(session.usage.uploads).toBe(0);
});

it('still stops for missing vault metadata when another page contains orphaned batches', async () => {
  const batch = { ...probe, name: 'mnemo-b1-' + '2'.repeat(32) + '-' + '3'.repeat(32) };
  const { session } = drive(account, { files: [] }, { files: [] }, { files: [probe], nextPageToken: 'more' }, { files: [batch] });
  await expect(pairing(session)).rejects.toThrow('header is missing');
  expect(session.usage.uploads).toBe(0);
});

it('shows the failing Drive step without exposing response data or writing anything', async () => {
  const secret = 'private-drive-data';
  const cases: [string, unknown[]][] = [
    ['D01', [secret]],
    ['D02', [{}]],
    ['D03', [account, { files: [] }, secret]],
    ['D04', [account, secret]],
    ['D05', [account, { files: [{ id: secret }] }]],
    ['D06', [account, { files: [probe] }]],
    ['D07', [account, { files: [{ ...header, id: '/' + secret }] }]],
    ['D08', [account, { files: [{ ...header, size: '0' }] }]],
    ['D09', [account, { files: [], nextPageToken: {} }]],
    ['D10', [account, { files: [{ ...header, size: '2048' }] }]],
    ['D11', [account, { files: [header] }, secret]],
    ['D12', [account, { files: [{ ...header, size: String(secret.length) }] }, secret]],
  ];
  for (const [code, responses] of cases) {
    const { session } = drive(...responses);
    const result = await pairing(session).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(PilotError);
    expect(String(result)).toContain(code);
    expect(String(result)).not.toContain(secret);
    expect(session.usage.uploads).toBe(0);
  }
});

it('aborts active Drive requests on lock and refuses later requests on that grant', async () => {
  let calls = 0;
  const session = new DriveSession('synthetic', async (_, init) => {
    calls++;
    return new Promise<Response>((_, reject) => {
      init!.signal!.addEventListener('abort', () => reject(Error('Stopped')), { once: true });
    });
  });
  const pending = session.account();
  session.close();
  await expect(pending).rejects.toThrow();
  await expect(session.account()).rejects.toThrow('session ended');
  expect(calls).toBe(1);
});
