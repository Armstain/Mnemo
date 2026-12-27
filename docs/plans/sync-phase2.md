# Phase 2 · Encrypted sync core

This branch implements S06 on disposable replicas. The app still opens its ordinary local notebook. No production screen, database, Chrome extension, Google account or Drive file is connected to this engine.

## One edit from save to replay

1. Open a separate SQLite or IndexedDB slot with an opaque name for one vault, epoch and device. The caller supplies a 32-byte test key and a unique writer ID. Never clone a writer ID onto a second installation.
2. Read the records and version vector together from `Replica.view()`. Pass that vector as the third argument of `save` for an editor that can remain open across sync. Refresh or merge a stale form before retrying. Submit related changes in one array with one final projection per affected record. Submit a delete only after the local Undo window has closed.
3. Save validates the Phase 1 allowlist, computes changed fields and allocates consecutive per-device counters. One encrypted packet contains the transaction ID, operation IDs, dependency vector, time, field masks and complete projected records for recovery. The local view changes only after the encrypted journal commits. Two writers racing for a slot cannot overwrite each other. Reopen after a stale writer error.
4. Sync reads pages, sends staged packets and reads again. A provider must verify the intended vault and epoch on every call. The fake provider models immutable uploads, pagination, offline failures, lost receipts, duplicates and expired cursors. A lost response leaves the exact original packet pending until an identical receipt or downloaded copy confirms it. A save during upload can remain pending for the next session.
5. Each incoming page commits its cursor and authenticated packets together. Replaying the journal derives the applied operations, missing dependencies, records and conflicts. A partial transaction cannot satisfy a dependency. A malformed or incompatible page fails before commit. Leave the remote bytes intact and retry with a compatible reader. A missing predecessor stays encrypted locally until it arrives. Received changes never enter the upload queue.

## What the user should see in a future client

- Independent title, tag, pin, block and checklist changes merge by field. Order uses saved positions with ID tie-breakers. Entries in the core view use stable record keys. The app can apply its own display order.
- Concurrent edits to a field have a deterministic preview and retain the competing projections. A resolution names all the operation IDs it reviewed. A third unseen edit remains available. A new step on a concurrently closed thread requires review. Replay never schedules a reminder.
- A deleted ID stays deleted. `deletedCopies(key)` reconstructs the deleting device's prior view, including children and open conflicts. `view().recovered` keeps unseen edits and orphaned appends. Restore selected records under fresh IDs with `restoreAsCopy`, choosing a live destination for each entry.
- An epoch mismatch stops exchange. The retirement test starts a separate trusted replica with a new key and writer ID, reviews pending changes locally and copies one selected note. It does not revoke credentials or automate device retirement.

## Security and scale limits

Packets use XChaCha20-Poly1305 with fresh 24-byte nonces. HKDF-SHA256 separates keys by purpose, format, vault and epoch. Packet keys also bind the opaque packet ID. Local checkpoint keys bind the writer ID and authenticate the storage revision. Only opaque IDs and ciphertext are sent as packet content. Storage can observe sizes, timing and routing metadata. A shared key cannot prove which trusted device authored an edit or prevent withholding or rollback of an entire valid history.

The pilot rewrites a single encrypted checkpoint with a conditional revision check. It caps that checkpoint at 16 MiB including hex encoding, 4,096 packets, 2 MiB per packet, 128 operations per transaction and 64 writers in a dependency vector. There is no automatic pruning. Deleted content remains in encrypted history. Treat capacity errors as failed saves and keep the previous checkpoint. Use small synthetic notebooks only.

Before live testing, integrate the Phase 1 command transaction with immutable operations and durable Undo, handle aliases and local-only data on import, and test the actual Expo SQLite and secure randomness paths. The current Phase 1 queue alone cannot reconstruct earlier edits. Phase 3 needs pairing and recovery, trusted vault and account checks, rollback detection, error handling, explicit enrollment and a Drive adapter. Before public release, address retention, compaction, resource budgets, key rotation and independent security review.

## Reproduce

Use Node 22.13+ or 24 with installed dependencies. Run from the repository root.

```sh
npx vitest run tests/sync-replica.test.ts tests/sync-journal.test.ts tests/notebook-format.test.ts
```

For the additional browser round trip, install Python Playwright and set `CHROMIUM` to a Brave or Chromium executable.

```sh
CHROMIUM=/usr/bin/brave-browser npx vitest run tests/sync-journal.test.ts
```

This test bundles the same TypeScript core in a temporary profile. It starts from a real SQLite file through Node, receives a synthetic thread in IndexedDB, saves a Bengali quote and an English next step offline, closes the browser, reopens the profile and sends the encrypted transaction back to reopened SQLite. The harness supplies the disposable key again on restart. This tests the storage and core interfaces independently of extension unlocking, real Drive and Android.
