import type { SQLiteDatabase } from 'expo-sqlite';

// Versioned local change markers, never a network payload. The later sync
// engine must project allowed fields and seal them before any transfer.
export const LOCAL_FORMAT = 1;
export type Change = {
  entity: 'thread' | 'entry';
  id: string;
  kind: 'put' | 'delete';
};

// An unpaired notebook has no vault row. The Drive pilot uses its own encrypted
// journal in the same transaction as the changed rows. Pausing a paired vault must retain its queue.
export const LOCAL_SCHEMA = `
  CREATE TABLE IF NOT EXISTS vault_state (
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    vault_id TEXT UNIQUE NOT NULL,
    device_id TEXT NOT NULL,
    sequence INTEGER NOT NULL DEFAULT 0 CHECK (sequence >= 0)
  );
  CREATE TABLE IF NOT EXISTS pending_ops (
    vault_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    op_id TEXT NOT NULL,
    transaction_id TEXT NOT NULL,
    format INTEGER NOT NULL,
    entity TEXT NOT NULL CHECK (entity IN ('thread','entry')),
    entity_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('put','delete')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (vault_id, device_id, sequence),
    UNIQUE (vault_id, op_id)
  );
`;

/** Only call inside the same SQLite transaction as the changed rows. */
export async function recordChanges(db: SQLiteDatabase, changes: Change[]) {
  if (!changes.length) return;
  const state = await db.getFirstAsync<{ vault_id: string; device_id: string; sequence: number }>(
    'SELECT vault_id, device_id, sequence FROM vault_state WHERE slot = 1',
  );
  if (!state) return;
  if (state.vault_id.startsWith('pilot-')) return state.device_id;
  const { randomUUID } = await import('expo-crypto');
  const transaction = randomUUID();
  const now = Date.now();
  let sequence = state.sequence;
  if (!Number.isSafeInteger(sequence + changes.length)) throw Error('Invalid local change sequence');
  for (const change of changes) {
    await db.runAsync(
      `INSERT INTO pending_ops
        (vault_id, device_id, sequence, op_id, transaction_id, format, entity, entity_id, kind, created_at)
        VALUES ($vault, $device, $sequence, $op, $transaction, $format, $entity, $id, $kind, $now)`,
      {
        $vault: state.vault_id, $device: state.device_id, $sequence: ++sequence,
        $op: randomUUID(), $transaction: transaction, $format: LOCAL_FORMAT,
        $entity: change.entity, $id: change.id, $kind: change.kind, $now: now,
      },
    );
  }
  await db.runAsync('UPDATE vault_state SET sequence = $sequence WHERE slot = 1', { $sequence: sequence });
}
