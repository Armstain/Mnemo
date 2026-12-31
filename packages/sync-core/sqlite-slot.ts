import { concatBytes, equalBytes } from '@noble/ciphers/utils.js';
import { MAX_HISTORY_BYTES, MAX_HISTORY_PACKETS } from './limits';
import type { IndexedSlot } from './indexeddb-slot';
import type { StorageSlot, Stored } from './checkpoint';

// Database ownership and transaction boundaries belong to the caller.
interface Database {
  execAsync(sql: string): Promise<void>;
  getFirstAsync<T>(sql: string, ...args: string[]): Promise<T | null>;
  runAsync(sql: string, ...args: (string | number | Uint8Array)[]): Promise<{ changes: number }>;
}

export async function sqliteSlot(db: Database, name: string): Promise<StorageSlot> {
  await db.execAsync(`CREATE TABLE IF NOT EXISTS sync_journals (
    name TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL, bytes BLOB NOT NULL
  )`);
  return {
    async load() {
      return (await db.getFirstAsync<Stored>('SELECT revision, bytes FROM sync_journals WHERE name = ?', name)) ?? undefined;
    },
    async swap(expected, value) {
      const result = expected === 0
        ? await db.runAsync('INSERT OR IGNORE INTO sync_journals VALUES (?, ?, ?)', name, value.revision, value.bytes)
        : await db.runAsync('UPDATE sync_journals SET revision = ?, bytes = ? WHERE name = ? AND revision = ?',
          value.revision, value.bytes, name, expected);
      if (result.changes !== 1) throw Error('Stale journal writer');
    },
  };
}

// Keep every native cursor row small, even for a single large setup batch.
// The distinct authenticated journal context also prevents a v1 reader
// interpreting digests as packets. Existing v1 rows migrate on first write.
const chunkSize = 128 * 1024;
const indexed = new Uint8Array([77, 78, 69, 77, 79, 2, 73, 88]);
type Chunk = { packet: number; part: number; body: Uint8Array };
interface PhoneDatabase extends Database {
  getAllAsync<T>(sql: string, ...args: string[]): Promise<T[]>;
}

export async function phoneSlot(db: PhoneDatabase, name: string): Promise<IndexedSlot> {
  const slot = await sqliteSlot(db, name);
  await db.execAsync(`CREATE TABLE IF NOT EXISTS sync_packet_parts (
    name TEXT NOT NULL, packet INTEGER NOT NULL, part INTEGER NOT NULL,
    body BLOB NOT NULL CHECK(length(body) BETWEEN 1 AND 131072),
    PRIMARY KEY(name, packet, part)
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS clear_sync_parts AFTER DELETE ON sync_journals
    BEGIN DELETE FROM sync_packet_parts WHERE name=OLD.name; END;`);
  return {
    load: slot.load,
    async swap() { throw Error('Use indexed phone journal'); },
    close() {},
    async snapshot() {
      const head = await slot.load();
      const parts = await db.getAllAsync<Chunk>(
        'SELECT packet,part,body FROM sync_packet_parts WHERE name=? ORDER BY packet,part', name);
      if (!head || !equalBytes(head.bytes.subarray(0, indexed.length), indexed)) {
        if (parts.length) throw Error('Missing packet index');
        return { head, bodies: [] };
      }
      const groups: Uint8Array[][] = [];
      let size = 0;
      for (const { packet, part, body } of parts) {
        if (!part) groups.push([]);
        const group = groups[groups.length - 1];
        size += body.length;
        if (!group || groups.length > MAX_HISTORY_PACKETS || packet !== groups.length - 1 ||
            part !== group.length || size > MAX_HISTORY_BYTES) throw Error('Incomplete packet history');
        group.push(body);
      }
      return { head: { ...head, bytes: head.bytes.subarray(indexed.length), layout: 'indexed' },
        bodies: groups.map(group => group.length === 1 ? group[0] : concatBytes(...group)) };
    },
    async append(expected, next, { start, bodies, fresh }) {
      // A failed journal write must roll back even if the enclosing notebook
      // command catches it to retain the local note and mark it for rescan.
      await db.execAsync('SAVEPOINT mnemo_packet_write');
      try {
        await slot.swap(expected, { ...next, bytes: concatBytes(indexed, next.bytes) });
        if (fresh) await db.runAsync('DELETE FROM sync_packet_parts WHERE name=?', name);
        for (const [index, body] of bodies.entries()) {
          for (let i = 0; i < body.length; i += chunkSize) {
            await db.runAsync('INSERT INTO sync_packet_parts VALUES (?,?,?,?)',
              name, start + index, i / chunkSize, body.slice(i, i + chunkSize));
          }
        }
        await db.execAsync('RELEASE mnemo_packet_write');
      } catch (error) {
        await db.execAsync('ROLLBACK TO mnemo_packet_write; RELEASE mnemo_packet_write;');
        throw error;
      }
    },
  };
}
