import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Packet } from '../../packages/sync-core/batch';
import type { View } from '../../packages/sync-core/replay';
import type { BrowserInput } from './sync-browser';

export async function browserBundle() {
  const { build } = await import('vite');
  const outDir = mkdtempSync(join(tmpdir(), 'mnemo-browser-test-'));
  try {
    await build({ configFile: false, publicDir: false, logLevel: 'silent', build: {
      outDir, target: 'chrome120', lib: { entry: 'tests/fixtures/sync-browser.ts',
        formats: ['iife'], name: 'MnemoTest', fileName: () => 'sync.js' },
    } });
  } catch (error) {
    rmSync(outDir, { recursive: true, force: true });
    throw error;
  }
  return (input: BrowserInput): { packets: Packet[]; view: View } => {
    try {
      const result = JSON.parse(execFileSync('python3', ['tests/fixtures/sync-browser.py', join(outDir, 'sync.js')], {
        encoding: 'utf8', timeout: 60000, input: JSON.stringify(input),
      }));
      return { view: result.view, packets: result.packets.map((p: { id: string; bytes: number[] }) =>
        ({ id: p.id, bytes: Uint8Array.from(p.bytes) })) };
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  };
}
