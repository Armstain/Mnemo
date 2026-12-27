# Mnemo sync · Phase 1

**In progress.** Local Lab protects local capture and tests recovery in its own notebook. See the [phone test checklist](local-lab-test.md). The [Sync Lab](sync-phase0.md) uses a separate package and fixed samples. It cannot link the real notebook. No account, network, payment or setup is required to save notes.

## What happens on Save

1. Write checkpoints the current editor snapshot in the local draft table and pauses autosave. If SQLite cannot even store that snapshot, keep the editor open and show the failure. Only an already persisted draft can survive a process kill.
2. On one connection, serialize reads, index work, drafts and notebook changes. Begin a write transaction before reading the target. Create the thread or derive its updated preview from the committed entries and the new entry. Reject ID collisions. Save the entry and consume only a matching draft. A missing destination or a changed draft aborts the save.
3. If a vault exists, allocate consecutive per-device sequence numbers and record the changed IDs under one transaction ID. A queue failure rolls back the whole capture, including the sequence and draft removal.
4. After commit, publish the result to React and allow navigation, scheduling and optional processing. If loading the notebook fails, keep it unavailable and offer a retry.

Schema 10 adds two tables to version 9. A normal install has no row in `vault_state` and creates no queue records. Only the tests simulate a paired device. Format 1 in `pending_ops` records local change metadata. It contains no note bodies or snapshots and cannot reconstruct intermediate edits. Do not transmit this table. Before enabling pairing, preserve the necessary change history.

Schema 11 assigns IDs to existing blocks in batches and adds a local recovery table. A staged deletion moves the relevant rows to that table in one transaction and refreshes the remaining preview. No deletion enters the queue yet. The latest Undo action returns after restart while time remains. Restore combines the entry with any intervening appends. At expiry the transaction removes the recovery payload and records the deletion once. A failure rolls back and retries. Full local reset clears recovery data. Only the most recent deletion has a visible action at a time.

## Version 1 notebook records

`packages/sync-core/notebook.ts` contains the shared text projection and strict decoder. Each record has a version, entity and validated data. Only thread metadata, user-visible content, completion facts and supported blocks are included. Photos and non-web links use local placeholders. Drafts, scheduling and location data, search indexes, transcripts, audio, pending work and credentials have no fields in this format. Text and ordinary web links can themselves contain private information. Review the sync preview before enrollment.

The decoder rejects invalid UTF-8, duplicate block identities, unsupported fields, newer versions and records over 512 KiB. A future receiver must preserve unsupported encrypted records for retry. Do not replace a complete local row with a partial projection. This module is exercised by tests only. No upload, pairing, receiver or merge logic is enabled.

## Write inventory

| Origin | Persistence in this increment | Remaining work |
| --- | --- | --- |
| Write, share, voice, quick record, shortcut and widget launches | `saveNote` → `saveCapture` → `commitCapture` | Exercise each on a physical phone. Only Write checkpoints an editor draft. |
| Onboarding | `saveLocalThread` → `saveCapture` | Test interruption during first-run setup on Android. |
| Notification replies | Same capture path, clear response after commit | Deduplicate OS delivery across a crash after commit. |
| Thread edits, step edits, completion, snooze, place and time reminder actions | One SQLite transaction per synchronous store command, including nested changes and Undo. Scheduling follows commit. | The UI still shows edits optimistically. On failure it reports the error and reloads saved rows. |
| Entry edits, filing, AI corrections, local polish and link enrichment | Edits, moves, source removal and destination updates share a transaction per command. | A multi-stage AI job can still issue multiple commands. Test interruption between stages. |
| Delete and Undo | Persistent six-second deadline and transactional restore or expiry. Image cleanup follows successful expiry. | Verify Android restart timing and cleanup with test photos. |
| Legacy import, upgrade and backup restore | Transactional schema upgrade, bulk import, entry repair and merge. Existing IDs stay intact. | Test device restores, pairing state and duplicate IDs before enrollment. |
| Local wipe, search and drafts | Reset removes local vault state and queue. Vectors and drafts never produce changes. | Keep local reset distinct from deleting a remote notebook. |

## Verification

Run `npx vitest run tests/notebook-format.test.ts tests/sync-local.test.ts tests/onboarding.test.ts tests/write-drafts.test.ts tests/store-completion.test.ts` with Node 22. The SQLite fixture uses a temporary file and a disposable child process. It kills that process on each side of COMMIT and reopens the database. It also limits the page count to reproduce a full database and checks rollback, retry, concurrent appends and schema compatibility. The React test checks that a failed save publishes no note or reminder and a failed read allows retry.

Before completing Phase 1, repeat migration, force-stop, recovery and low-storage tests on a disposable Android notebook. Keep real Drive transfers disabled throughout this phase.
