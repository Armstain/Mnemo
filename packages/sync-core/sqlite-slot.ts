import type { StorageSlot, Stored } from './checkpoint';

// This adapter is for a separate pilot database. It never opens mnemo.db.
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
