# Phase 4.5 · Sync Lab and Capture Lab

Use **disposable text notes** in the separate Mnemo Sync Lab app. Keep a backup and save the vault recovery code offline. The lab APK has the same package and development certificate as earlier Sync Lab builds. It updates the lab alongside regular Mnemo. Avoid uninstalling either app or clearing browser data.

## Test a round trip in Brave

1. Install the ARM64 Sync Lab APK. In **Settings → Sync & devices**, finish [Android setup](sync-phase3.md#first-live-exchange) with the approved test account, or use **Sync now** if paired already. Keep the 32-character recovery code private. The old sample test code belongs to Phase 0.
2. Extract the Chromium ZIP to a permanent folder. In a fresh Brave profile go to `brave://extensions`, enable **Developer mode**, choose **Load unpacked** and select the folder containing `manifest.json`. The Phase 0 probe uses this same ID. Keep profiles separate. To update an existing Capture Lab installation, replace the files in its folder and choose **Reload**.
3. Open Mnemo Capture Lab. Choose **Phone sync → Open pairing tab → Choose Google account**. Check the account, enter the Android recovery code and choose a separate browser passphrase of at least 12 characters. Choose **Pair this browser → Sync now**. Check the phone thread under **Resume**.
4. Reopen the toolbar popup and unlock. Disconnect the internet. Add a short quote to that thread. Verify it survives locking and reopening. Reconnect, choose **Open sync tab**, unlock again and choose **Sync now**. Expect zero waiting batches.
5. On Android choose **Sync now**, check the counts and apply. Repeat sync and verify the quote appears once. Edit the phone note, sync on Android and then in the browser. Check the edit under **Resume**.

Sync always requires a foreground action. Closing or locking discards unsaved form text. Each unlocked page locks after two minutes idle. **Local** and **Phone sync** have separate notebooks. Pairing does not move local notes.

## Exchange encrypted files on any supported desktop engine

| Target | Installation | Direct Drive access |
| --- | --- | --- |
| Brave and Chromium | Load the extracted Chromium build. Chrome, Edge, Opera and Vivaldi are compatible targets where extension APIs and the registered redirect work. | Enabled with the pinned Chromium ID and Google Web client. Each browser still needs live verification. |
| Firefox | In `about:debugging#/runtime/this-firefox` load the Firefox ZIP as a temporary add-on. Temporary installs can disappear at restart. | Optional build using `MNEMO_FIREFOX_CLIENT_ID`. The Web client must belong to the same project and have the exact callback returned by `browser.identity.getRedirectURL()` for the installed build. |
| Safari on macOS | Open the generated Xcode project and configure signing for your Mac. | Requires native authorization work. The unsigned build tests compilation. WebKit tests cover the shared UI. |

1. On the paired Android lab, finish **Sync now** with no batches waiting. Choose **Exchange with a browser → Export phone file**. Transfer this file privately to the other device. Keep the recovery code separate.
2. On first use choose **Phone sync → Open pairing tab**. Select the phone file, enter the vault recovery code and set a browser passphrase. On later visits choose **Open sync tab** and import under **Encrypted files**.
3. Save notes in the paired popup. Open a fresh sync tab. **Download browser file** exports waiting batches. Transfer the file privately to the phone and choose **Import browser file**. Review the counts before applying. **Review later** leaves the import unapplied.
4. Choose **Sync now** on the phone. Export a new phone file and import it in the sync tab. Only matching confirmed batches leave the browser queue. Importing an older file again leaves newer changes waiting. Keep the original browser profile until delivery is confirmed.

Files contain authenticated ciphertext, a wrapped key, opaque account and vault identifiers, batch IDs and sizes. The phone file includes history, which can contain previous or deleted versions. Browser files contain queued packets. Files omit recovery codes, raw keys, access tokens and plaintext note content. Delete transfer copies after verifying both devices. File exchange requires an initially paired phone.

## Review and recovery

On Android choose **Review changes** or open the browser sync tab. Choose one version for each competing field and confirm. Other independent fields stay intact. A note edited during deletion can be restored as a new copy. A new step arriving during completion can be reviewed and its thread reopened. Sync the choice to share it. Structural conflicts that would require changing other fields can still require manual recovery. Keep independent backups. Device revocation, key rotation and journal compaction remain future work.

## Resource measurements

Client sessions verify the account and vault header. For the packet history they normally use Drive changes since the last encrypted checkpoint. First sync, a 24-hour refresh, an expired cursor, a file import or ambiguous removal can trigger reconciliation. A missing confirmed packet blocks sync. A quiet feed needs one change request, zero history listings and zero packet downloads in the fixture. The separate account and header checks still run. No background worker, polling or always-on page scripts are installed.

Run `node --expose-gc scripts/bench-sync.mjs` after `npm ci`. The following medians compare five warmed Node 24 runs before and after the changes on this development machine. The synthetic core fixture contains 2,500 bilingual notes and 500 threads across 30 packets. Heap deltas are samples and can vary with garbage collection.

| Core operation | Before | After | Heap change before / after |
| --- | ---: | ---: | ---: |
| Rebuild phone rows without search caches | 249.8 ms | 10.4 ms | 43.9 / 3.9 MiB |
| Reopen journal | 359.8 ms | 313.2 ms | 46.0 / 42.4 MiB |
| Import, edit and verify upload with a simulated provider | 669.7 ms | 418.6 ms | 92.5 / 63.0 MiB |

Run `npm run sync:capture` and then `BRAVE=/path/to/brave python3 tests/fixtures/capture-resource.py` with Python Playwright. A fresh installed Brave extension page used 2.15 MiB of JS heap when empty, 2.99 MiB after 100 local notes and 1.85 MiB after locking, sampled after garbage collection. It made zero HTTP requests and registered zero service workers. The median automated save interaction grew from 68 ms for the first ten to 178 ms for the last ten. History still gets replayed and re-encrypted. No phone battery or whole-browser memory measurements were taken.

The installed lab is limited to 120 records, 128 batches on Drive, 700,000 encrypted packet bytes in the browser and a 1.5 MB Android journal. A thread and a note count separately. Use a small test vault.

## Verification

Run `npm run check`. The Capture Lab workflow tests installed Chromium, Brave and Firefox builds, popup behavior across Chromium, Firefox and WebKit, an unsigned Safari build, encrypted file exchange and a simulated Drive session against Android's real SQLite adapter. The APK workflow checks package and certificate and runs an offline Android emulator smoke test. Live Google sign-in and a physical phone round trip remain separate tests.
