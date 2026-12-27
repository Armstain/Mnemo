import { Drive } from '../packages/sync-core/drive';
import { pairingCode, type Random, seal, verify } from '../packages/sync-core/probe';

export interface Run {
  code: string;
  packet: string;
  cursor?: string;
  sent?: boolean;
}

export function createRun(random: Random): Run {
  const code = pairingCode(random);
  return { code, packet: seal(code, random) };
}

export function restoreRun(json: string): Run {
  const run: Run = JSON.parse(json);
  verify(run.code, run.packet);
  return run;
}

export async function send(drive: Drive, run: Run): Promise<Run> {
  const cursor = run.cursor || await drive.cursor().catch(() => undefined);
  await drive.publish(run.code, run.packet);
  return { ...run, cursor, sent: true };
}

export async function receive(drive: Drive, run: Run) {
  if (!run.sent) throw Error('Send the test to Drive first.');
  const original = await drive.read(run.code);
  if (original?.packet !== run.packet) throw Error('Original missing. Check the account before sending again.');
  const reply = await drive.read(run.code, run.packet);
  if (!reply) throw Error('No reply yet. Check the extension and retry.');
  const seen = run.cursor && await drive.changed(run.cursor, reply.id).catch(() => undefined);
  return seen === true ? 'Changes feed confirmed.' : 'Verified by file scan. Changes feed unconfirmed.';
}
