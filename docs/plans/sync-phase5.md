# Mnemo Phase 5 · Owner beta

Use disposable notes in **Mnemo Sync Lab** and **Mnemo Capture Lab**. Keep the original notebook in regular Mnemo. No invitations, store distribution, paid services or automatic background sync are part of this test. Safari is on hold.

## Install or update

1. Back up any lab notes and keep the vault recovery code private. Install the **ARM64** build from [Build APK](https://github.com/Armstain/Mnemo/actions/runs/52244268779) over the previous Sync Lab. Its package is `com.mnemo.app.syncprobe`. If Android asks to remove an app, cancel and check the package and certificate first. Never install the emulator build on a phone.
2. Get the matching [Capture Lab ZIPs](https://github.com/Armstain/Mnemo/actions/runs/52244262705). In Brave, extract the Chromium ZIP to a permanent folder. Open `brave://extensions`, enable developer mode and choose **Load unpacked**. For an existing Phase 4.5 or Phase 5 Capture Lab install, replace the files in its original folder and choose **Reload**. Removing the extension or clearing its browser profile can erase local notes. The old Phase 0 sample extension uses the same ID. Give that experiment its own profile.
3. Firefox users can load the Firefox ZIP under `about:debugging#/runtime/this-firefox` as a temporary add-on. It can disappear on restart. Use encrypted file exchange. Direct Firefox sign-in needs a registered callback and a configured build.

**Before upgrading from Capture Lab 0.5.0**, export the local notebook as a `.mnemo-local` file from 0.5.0 and keep the passphrase separately. For a paired notebook, sync or download the pending encrypted browser file first. Close all extension tabs before reloading. The first successful journal write upgrades storage. An old version cannot open that updated profile. To rehearse a rollback, restore the encrypted local backup into a separate empty profile. Keep the upgraded profile intact.

## Recovery update · Capture Lab 0.5.4

Update both the [ARM64 Sync Lab APK](https://github.com/Armstain/Mnemo/actions/runs/52244268779) and [Capture Lab](https://github.com/Armstain/Mnemo/actions/runs/52244262705) from commit `da6e65b`. Back up the visible notebook first under **Settings → Backup → Encrypted backup → Export**. Save that file and its passphrase separately. Close pairing tabs before reloading the extension in the original folder.

### If the phone is disconnected and you lost the original code

1. Open **Settings → Sync & devices → Set up sync**. Select the same Google account as before. At the recovery prompt, tap **Forgot recovery code?**.
2. Read the warning. A separate vault starts with eligible notes on this phone only. The existing vault stays in Drive and still requires its own original code. Other devices paired to it continue to use that vault.
3. Choose **Get new code**. Save all 32 characters privately outside Drive. Screen capture is blocked on this screen. Enter the last eight characters and choose **Preview sync**.
4. Check the account and local note counts. Cancel if the counts look wrong. Confirm with **Create vault & sync**. Check for zero waiting batches after the exchange. If a connection drops, keep this code and retry the same preview or choose **Sync now** if already connected.
5. In an unpaired Brave profile running 0.5.4, choose **Phone sync → Open pairing tab → Choose Google account**. Use the same account, the new code and a browser passphrase. Choose **Pair this browser → Sync now**. A profile already paired to another vault can stay there. Use a separate browser profile for the new vault.

### View the code or disconnect

For connections made in this update, **View recovery code** uses Android authentication. Set a screen lock before testing. The code is stored separately in Android SecureStore. The phone checks the saved code against its vault after authentication. **Hide code**, switching away or waiting 30 seconds hides the revealed code. Existing connections from earlier builds have no saved recovery code. Keep them connected if the original code is missing and back up first.

**Disconnect** shows a warning and offers **Cancel**, **View code** or **Disconnect anyway**. Disconnecting removes this device’s saved recovery code, sync key, local history and upload queue. Visible notes and Drive files remain. Choose **Pause sync** if you want to keep the connection. A separate vault never edits the original vault or migrates its remote-only notes.

## First live test

1. On Android create a short disposable text note. In **Settings → Sync & devices**, pair with the Google test account and save the new recovery code privately, or choose **Sync now** if already paired. Wait for zero waiting batches.
2. On Brave choose **Phone sync → Open pairing tab → Choose Google account**. Use that same account. Enter the Android recovery code and choose a separate browser passphrase of at least 12 characters. If already paired, open the sync tab and unlock. Choose **Sync now** and check the phone note under **Resume**.
3. Disconnect the internet. In the popup, save a Bengali quote to that thread, lock, reopen and verify it. Reconnect. In a fresh sync tab choose **Sync now**. Check the request and upload counts. Zero waiting batches confirms delivery to Drive. On Android choose **Sync now**, review the incoming counts and apply. Repeat and verify the quote appears once.
4. Change the quote on Android and sync. Sync again in the browser. Check the changed text and confirm that repeating sync has zero upload attempts. Test the wrong account and offline mode only with disposable data. A failed exchange must keep the local queue.
5. For offline file exchange see [the encrypted file instructions](https://github.com/Armstain/Mnemo/blob/codex/mnemo-sync-phase5/docs/plans/sync-phase4-5.md#exchange-encrypted-files-on-any-supported-desktop-engine). Send files privately and keep the recovery code separate.

## Owner beta checks · 0.5.4

The owner confirmed that a Brave capture arrived once on Android with its Bengali text intact. An Android edit then appeared once in Brave. Repeating sync showed zero upload attempts and zero waiting batches.

The automated conflict test uses the built popup in a temporary Brave profile, the Android sync adapter with SQLite, and simulated Google sign-in and Drive responses. A browser that has yet to see a phone deletion saves a new note to that thread offline. After restart, the original thread must stay deleted. Cancelling recovery must leave the choice available. Confirming **Restore as a new copy** and restarting again must deliver exactly one **Recovered note** with no inherited reminder or place. Repeating sync must leave both queues empty.

Run `npm run sync:capture`, then `BRAVE=/path/to/brave CAPTURE_LAB=1 npx vitest run tests/sync-pilot.test.ts -t 'restores an offline append'`. The recovery screen tests in `tests/sync-recovery-ui.test.ts` simulate Android authentication and window protection, including cancellation and delayed protection.

| 100 local saves, disposable headless profiles | Brave, isolated repeat | Chromium |
| --- | ---: | ---: |
| 95th percentile save time | 301.4 ms | 292.5 ms |
| JS heap after 100 saves | 2.97 MiB | 2.97 MiB |
| JS heap after lock | 1.92 MiB | 1.92 MiB |
| Local HTTP requests / background workers | 0 / 0 | 0 / 0 |

Both samples exceeded the provisional 250 ms target on the shared host. The Chromium run overlapped other tests. Keep latency open for repeat measurement on reference hardware. Automated accessibility checks covered six screens in each theme at 320 px. Physical device authentication, screenshot protection, TalkBack, battery drain and real Drive quota behavior still need separate verification before widening the beta.

## Independent recovery

**Local browser notebook.** Unlock **Local**, open **Encrypted browser backup** below the capture form and choose **Download encrypted backup**. Verify the download. This file contains the encrypted local history and the wrapped browser profile. Keep the original browser passphrase separately. To rehearse recovery, load the extension in a second empty profile. Choose **Restore a browser backup**, select the `.mnemo-local` file and enter the original passphrase. Preview the counts, cancel once, then repeat and confirm. Verify the note and link, add another note, lock and reopen. Restoring creates a fresh writer and cannot replace another local notebook. A paired notebook uses the Drive recovery code and encrypted exchange files instead.

**Android.** An independent Android backup uses the existing `.mnemo` format. Export remains available when paired or paused. Restore to a separate unpaired lab. A paired Android notebook rejects file restores to keep old edits out of its upload queue. To restore on the same phone, finish syncing, verify zero waiting changes, keep the recovery code, export independently and disconnect before importing. Review any deletions or recovered edits when pairing again. Pausing keeps the queue intact. Disconnecting removes the queue and local sync key.

## Stop and recovery rules

- Stop the test after any lost, duplicated or unexpectedly shared note. Keep both devices and the original files intact. Pause sync, save independent backups and record the last successful step. Retrying sync can be appropriate for transient errors. Avoid repeated attempts during quota errors.
- Keep local access by pausing Android sync and leaving the browser sync tab closed. Export any pending browser batches via **Download browser file** before resetting a profile. Never roll back by clearing storage or downgrading an existing database.
- The beta uses at most 120 records per test notebook, 128 Drive batches, 700,000 bytes of encrypted browser packets and a 1.5 MB Android journal. Each thread and each note count separately. Use a small text-only vault. There is no automatic compaction.
- Before inviting anyone else, verify live Google authorization and offline recovery on the owner's devices, check battery and accessibility with real devices and assistive technology, and test quota exhaustion. Record only counts, versions and timings. Keep notebooks, URLs, account details, tokens, passphrases and recovery codes out of reports.

## Reproduce the checks

- Run `npm ci`, `npm run check` and `npm run sync:capture`. The extension packages use browser-native APIs and bundled code. The browser fixtures need Python Playwright with Chromium and Firefox installed.
- Run `BRAVE=/path/to/brave python3 tests/fixtures/capture-backup.py` and `BRAVE=/path/to/brave python3 tests/fixtures/capture-resource.py`. Measure local submit-to-confirmation with a renderer clock. Sample JavaScript heap after garbage collection. Neither figure measures phone battery drain.
- Set `CAPTURE_PREVIOUS` to the absolute path of a trusted, unpacked 0.5.0 Chromium build and run `npx vitest run tests/sync-pilot.test.ts -t 'upgrades an offline'`. Optionally set `BRAVE` for a second run. Both profiles are temporary. Simulated Drive responses use fresh synthetic keys.
- Run `AXE_PATH=/path/to/axe.min.js python3 tests/fixtures/capture-accessibility.py` using axe-core 4.10.3. The scanner runs on the test page only. It never ships with the extension.
- Run `node --expose-gc scripts/bench-sync.mjs 10000` with counts 0, 100, 1000 and 10000. This measures the core with synthetic fixtures and a fake provider. It bypasses the installed lab limits. Large histories still require full replay on unlock.
- The upgrade workflow uses two existing test APK artifacts on a disposable Android emulator. It verifies the package and development signing identity before installing either build. Both Phase 5 artifacts must still be available.

## Capture Lab 0.5.1 measurements

The [paired benchmark](https://github.com/Armstain/Mnemo/actions/runs/52232149504) compared 0.5.0 (`2d95682`) with 0.5.1 (`72aa72e`) on one GitHub Actions runner. Each build ran three times in alternating order, with 100 short bilingual notes per fresh Chromium profile. The table shows medians across those three runs. Save time runs from form submission to confirmation after the IndexedDB commit.

| Metric | 0.5.0 | 0.5.1 |
| --- | ---: | ---: |
| 95th percentile save time | 22.1 ms | 17.6 ms |
| Encrypted payload submitted to IndexedDB over 100 saves | 8,426,120 bytes | 868,709 bytes |
| JavaScript heap after garbage collection at 100 notes | 2.78 MiB | 2.73 MiB |
| HTTP requests during local capture | 0 | 0 |
| Registered background workers | 0 | 0 |

Each commit now adds only new encrypted packets and replaces a small encrypted index. Fresh inserts skip full replay. Reopening still verifies and replays the encrypted history. Payload counts exclude database internals and filesystem overhead. This test cannot measure device battery use. The runner differs from the first owner build measurements below.

A synthetic core rerun on Node 24 at 0, 100, 1,000 and 10,000 notes passed. The largest fixture took 2.60 seconds to import, edit and verify a receipt and showed 207.6 MiB of additional heap. Keep the beta limits in place.

### Recovery and compatibility checks

- The installed Chromium test interrupts migration before the encrypted index commits. The old profile must reopen intact and the retry must preserve the original note. A second test advances the idle clock, fills the encrypted history, checks the rejected draft and restores the exported history in 0.5.0. Set `CAPTURE_PREVIOUS` as above and run `python3 tests/fixtures/capture-lifecycle.py`.
- The browser pairing fixture simulates the wrong account, revoked access, a full Drive and a lost upload response. Reopening and resyncing must reconcile the existing encrypted packet without a duplicate. The server and grants in these checks are simulated.
- A temporary Firefox probe reported `https://545cc8bf539c8191768fc4cb50e0853f17ca93b1.extensions.allizom.org/` for the lab ID. Direct sign-in requires registering this exact URI on a Web OAuth client in the same project and building with its public `MNEMO_FIREFOX_CLIENT_ID`. The downloadable Firefox ZIP supports local use and encrypted files only.
- Before expanding the beta, run the live test above on the phone and Brave. Check TalkBack, keyboard navigation, battery use during a normal day, actual Drive usage and delivery time. Use a dedicated test account for capacity checks. Avoid filling a personal Drive.

## First owner build measurements

Both APK architectures and the two browser ZIPs were built from commit `2d95682`. The resource checks used 100 short synthetic notes in a single thread in a disposable headless browser on the shared development machine. These are individual runs, subject to host load. Times cover form submission through the saved status update.

| Installed extension | Median of last 10 saves | 95th percentile across 100 saves | JS heap at 100 notes | JS heap after locking |
| --- | ---: | ---: | ---: | ---: |
| Brave | 42.9 ms | 205.6 ms | 3.05 MiB | 1.93 MiB |
| Chromium | 58.3 ms | 303.9 ms | 3.06 MiB | 1.91 MiB |

Neither local run registered a service worker or made an HTTP request. Chromium exceeded the provisional 250 ms target. Both timings need repeating on reference hardware. The automated accessibility scan covered create, pairing, restore, capture, reading with backup controls, and unlock errors at 320 px in both themes. Screen reader and phone testing remain open.

| Synthetic core note count | Import, edit and verify a receipt | Sampled heap delta |
| ---: | ---: | ---: |
| 0 | 4 ms | 0.4 MiB |
| 100 | 135 ms | 11.5 MiB |
| 1,000 | 893 ms | 33.7 MiB |
| 10,000 | 3,146 ms | 207.8 MiB |

Core figures are medians of five warmed Node 24 runs with a fake provider. Heap deltas are snapshots, not peak or retained memory. The large run added 2,000 parent threads and used 120 encrypted packets. Keep the installed limits until journal replay and memory use improve.
