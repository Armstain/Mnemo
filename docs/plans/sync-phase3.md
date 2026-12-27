# Phase 3 · Android Drive pilot

The pilot is a separate test installation. Use a few disposable text notes. Keep real notes in your regular Mnemo installation and maintain an independent backup. This is an early development build signed with a debug key.

## Install and check offline behavior

1. Use the **arm64** APK from the Phase 3 Build APK run on an ARM64 phone. The emulator artifact is for automated checks. This updates **Mnemo Sync Lab** from Phase 0 under `com.mnemo.app.syncprobe`. It replaces the sample-exchange screen. It leaves Mnemo and Mnemo Local Lab in their separate Android sandboxes. A signature mismatch means stop and check the build.
2. Enable airplane mode. Open **Mnemo Sync Lab**, type a disposable first note and save. Force-stop the lab and reopen it. Check the note survived.
3. Open **Settings → Sync & devices**. Expect **Off**. Opening Settings makes no Drive request. Local notes, the separate encrypted backup and the rest of the lab remain usable without enrolling.

## First live exchange

1. Go online. Choose **Set up sync**, grant access to hidden Drive app data and check the account shown. Use the same test account each time. Don't paste Google credentials, tokens, recovery codes or screenshots containing them into chat.
2. For a new vault, write down the full 32-character recovery code outside Drive. Confirm the last eight characters. For an existing vault, enter the full code. The Phase 0 test code cannot unlock this vault.
3. Choose **Preview sync**. Check the destination, record counts and estimated size. The estimate covers projected notebook records before encryption. A thread and a note are separate records. Cancel to leave the notebook unpaired. A preview never uploads notebook data.
4. Choose **Turn on sync**. Wait for verification. The app may ask Google to authorize again. Recheck the account. Expect zero batches waiting and a last-sync time. If changes arrive, read the counts and choose **Apply to this phone** or **Review later**. Outgoing changes may already be on Drive at that point.
5. Enable airplane mode, add a note and tap **Sync now**. The note should stay visible and queued. Force-stop the lab, reconnect and tap **Sync now** again. Expect one copy and zero waiting batches. Pause should keep collecting local edits and disable transfer. Resume and tap **Sync now** to send them.
6. When another test account is offered by Android, verify that changing accounts stops an existing connection before upload. A denied grant should also keep the queue. Reconnect the original account to continue.

## Recovery drill

Use a second empty lab installation where possible. If using one phone, first verify that no batches are waiting, back up the disposable notes separately and check that you saved the code. **Disconnect** retains visible notes and cloud files. It removes the local key and journal, including the outgoing queue. Avoid disconnecting with unsent edits or unresolved conflicts.

On a fresh lab installation sign in with the original test account. Try an incorrect code and verify the phone is unchanged. Use the full correct code, check the preview, confirm and sync twice. Expect one copy of each note. Check that phone-only reminders and places have not been scheduled. The recovery code is essential if the original device is gone.

The existing Brave **Phase 0** extension still exchanges fixed test samples. The browser checks for this phase use an isolated test harness. User-facing extension pairing and capture belong to Phase 4.

## Implementation boundaries

- Only the designated pilot APK enables the Settings card. The Phase 0 native module checks the Android package before issuing the Google identity request. No OAuth client secret, user token or recovery code is needed by CI. The app requests only `drive.appdata`.
- Each foreground session uses a single short-lived bearer token. The Drive account's permission ID and the exact vault header must match before transfer. The adapter uses bounded paginated lists in hidden app data, checks all previously confirmed packets for disappearance or replacement and verifies read-back of uploaded ciphertext. A successful exchange confirms storage on Drive. Receipt by another device requires a separate check.
- A 128-bit random recovery secret wraps a random 256-bit vault key using HKDF-SHA256 and XChaCha20-Poly1305 with account, format, vault and epoch binding. The phone stores its key in Expo SecureStore. The recovery code is shown at setup and is never written to the notebook. The cloud header contains a wrapped key. Device compromise, a stolen recovery code with access to the files, and a full rollback on a fresh installation remain risks.
- Inside the app's SQLite command transaction, paired writes stage immutable encrypted operations. An unavailable key or journal can mark a full rescan in the same transaction, preserving the local save. A rescan compares final projected state before exchange. Intermediate states while blocked can be coalesced. A failed SQLite commit still fails the save. Pending Undo blocks exchange until restored or finalized.
- Networking runs outside the database queue. Review and apply recheck local rows and the checkpoint revision. Incoming rows, the previous local snapshot and acknowledgment commit together. The previous snapshot is an internal recovery aid in the private app database. It has no separate restore screen. It is replaced on the next import and removed on a local data wipe.
- The pilot blocks notebooks with photos, non-web links or pending processing. It syncs text-first projections. Cloud AI embedding backfill and automatic polishing of restored notes are disabled in the pilot. Local audio, transcripts, reminders, places, drafts and credentials stay outside sync. A received link can still be opened by the user.
- The pilot is manual, foreground only. It uses full scans, a 120-record notebook limit, 128 remote batches and a 1.5 MB encrypted journal limit. A full journal requires a backup. Status counts conflicts, recovered changes and closed threads needing review. The dedicated resolution UI, device revocation, recovery-code rotation, automatic retry scheduler and compaction remain future work. Keep using backups.
- The Android package and development certificate match the Phase 0 OAuth registration. Production must use separate signing and consent configuration before any rollout.

## Automated checks

Run `npx vitest run tests/sync-pilot.test.ts tests/sync-local.test.ts` for real SQLite and simulated Google HTTP responses. No account is required.

For real browser storage, install Python Playwright and set the executable path, for example `CHROMIUM=/usr/bin/brave-browser npx vitest run --maxWorkers 1 tests/sync-pilot.test.ts tests/sync-journal.test.ts`. The optional test gives a new browser profile the disposable code and wrapped key. It saves an offline Bengali quote, closes the browser, reopens IndexedDB and exchanges ciphertext with the app database through the test provider.

Set `MNEMO_DRIVE_PILOT=1` for both local Expo prebuild and bundling. The manual **Build APK** workflow on `codex/mnemo-sync-phase3` selects the pilot, checks the package and certificate and boots an offline Android emulator for a launch and settings smoke test. Passing CI does not validate live consent, Google account selection, SecureStore recovery on a real device or provider quotas.
