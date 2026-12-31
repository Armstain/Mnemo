# Phase 6 · Release preparation

This branch stays in Sync Lab and Capture Lab. Keep real notes in regular Mnemo. The phone and browser still use the Phase 5 journal and only request access to hidden app data in Drive.

## Android automatic sync

- Without pairing, nothing goes to Drive. Paired Lab phones default to auto-sync. Turn it off for manual exchanges or pause all sync in Settings. The scheduler coalesces saves, checks when you return or reconnect, and backs off after failures. Android WorkManager schedules closed-app checks with a 30-minute minimum interval. Android can delay or suppress them, particularly in battery saver or after a force-stop.
- The worker can request an existing Google grant silently. It cannot open a picker. A verified account hint is stored in Android SecureStore. Every exchange still checks the Google permission ID and the vault. Reconnect with **Sync now** if consent expires. Offline changes stay queued.
- Safe additions and edits import when the phone is ready. Undo, an active editor, incomplete history, conflicts and deletions can delay import. Use Settings for review. If you turn sync off, anything already delivered remains in Drive.
- In Library, filter by category and tap the filter icon to narrow by storage. **Phone only** is local. **Waiting for Drive** means a thread or one of its entries has unconfirmed changes. **Phone + Drive** refers to the last confirmed syncable content. **Check sync** means status could not be established. Photos, audio, reminders and drafts are excluded. The Lab is for small text notebooks.

## Browser Library

Use **Capture** to save text, a selection or a page link. Choose a category for a new thread. **Library** searches across notes and links. Combine category and storage filters. Open a thread to read it. Use **Save category** or **Add a note here** for explicit changes. Ctrl or Command + Enter saves from the note field.

The device-only notebook uses its own encrypted profile. After pairing, the full page offers **Copy to my phone** for threads that are only in the browser. The menu has the same under **Copy notes from this browser**, for everything or one thread, and asks for the browser passphrase if there is one. The original remains separate. Copying again adds only threads and notes that were never copied. Later edits and deletions in the phone notebook are kept. A copy is queued for sync. The Phone sync notebook is available offline. **Device + Drive** means the latest syncable text has a receipt. A phone file can carry receipts from Android. These labels cannot detect later changes to Drive until the next exchange.

## Capture Lab 0.8.1 · Repeated saves

A repeated sync delivery keeps the original record IDs. A second capture used to create new IDs and a second card. Before creating a new thread the browser now checks the open notebook, including unsent changes, for an exact match created within the last five minutes. It compares title, category, full saved text and saved link in a single unchanged capture. It skips existing threads with multiple entries and leaves appends alone.

The toolbar keeps the draft and offers **Save another copy**. Repeated right-click saves show a check mark and an **Already saved** message when the toolbar opens. This check runs locally at save time. Independent saves on two offline devices may still create separate records. No existing copies are merged or removed. On Android compare both full cards before using **Archive** on a redundant one.

## Capture Lab 0.8.0 · Pair by scanning

1. Keep the connected Sync Lab app and its recovery code. Update the APK in place. On a fresh Brave or Chrome profile, open Mnemo and choose **Pair my phone**. A local notebook can stay separate. Existing passphrase profiles keep their original unlock method.
2. On a private computer, opt into **Remember this browser & auto-sync** if desired. Anyone using this browser profile will be able to open the notebook and save to it. Choose the Google account already connected on the phone.
3. On Android, go to **Settings → Sync & devices → Pair browser**, scan the QR in your own Mnemo tab, compare the six digits shown under **Pair browser** and approve using your phone screen lock. Never scan a QR sent by someone else. A temporary session checks Drive immediately. A remembered browser starts background sync and can close the tab.
4. **Lock & forget** removes remembered access. To reopen the same QR profile, scan again or choose **Use recovery code instead** after selecting the account. Pending records stay in the same journal. File exchange and manual pairing remain available. The default Firefox package uses encrypted files until its own Google client is registered.

The pairing tab loads a local QR encoder only while needed. The QR contains a fresh Web Crypto public key, a random challenge, a salted account tag and an expiry. The tab polls one opaque Drive filename every four seconds for at most two minutes per QR. Cancellation and expiry drop the transient non-extractable private key. Google Play services handles scanning, so Mnemo requires no new camera permission for this feature. If the scanner is unavailable, use the code fallback.

After checking the current profile, account and vault, the phone encrypts the challenge and header binding plus vault key with RSA-OAEP (SHA-256, MGF1-SHA256). The hidden Drive entry retains only the existing public header and the sealed reply. The browser checks the binding and Drive header again. It uses HKDF-SHA256 with a separate random salt and purpose to protect the local profile. Only explicit trust persists a non-extractable unlock key. The six digits are for visual comparison only. The recovery secret never enters QR pairing.

The package budget is 72 KiB compressed. The shared script is capped at 158,000 bytes and the separate QR module at 12,000 bytes. The lab exercises real QR pixels and synthetic Drive, scanner, screen-lock and encryption bridge responses. A physical phone check and security review are still needed before release.

## Capture Lab 0.7.0 · Background sync and the browser menu

1. Finish pending exchanges and back up both notebooks. Close Mnemo tabs, replace the unpacked extension files in the existing folder and reload. Keep the existing extension installed. Approve the new context menu, session storage and alarm permissions if the browser asks.
2. Open **Phone sync** in the extension and unlock it once. Choose **Auto-sync without an open tab** and read the warning. Choose **Trust browser & sync** only on your own profile. If Google needs consent, open **Sync settings** and use **Sync now** once with the original account. Close the tab. Open the toolbar to take a note or browse the library without entering the passphrase again.
3. On an HTTP or HTTPS page, right-click the page, a link or selected text and choose the corresponding Mnemo command. A trusted profile saves a new General thread in the remembered notebook. Change its category in Library. In a locked profile, unlock to review and choose a destination before saving. The review URL contains a one-time random handle. Unclaimed text expires from worker memory within 25 seconds. No page contents are observed between actions. Query strings and fragments are stripped from context menu links, so check links that require parameters.
4. The worker checks Drive on enable, after changes, on browser startup and roughly every 30 minutes while the browser is running. The browser can delay alarms. A failed transfer stays in the encrypted journal. A badge with an ellipsis indicates waiting and an exclamation mark needs attention. Opening the extension clears the badge. Check Library to confirm delivery. No interactive sign-in can start from the worker. Grant expiry or a Google account switch can require a manual reconnect.
5. **Lock & forget** removes the remembered unlock key and stops background sync. Keep your original browser passphrase. Changing notebooks via the lock and switch action also ends trust. The device-only notebook can be remembered separately and does not use Drive. The default Firefox build supports remembered access, context menus and encrypted files. It needs a registered Firefox OAuth client for direct Drive sync.

Trust is optional and off by default. It stores the non-extractable WebCrypto wrapping key for the selected notebook in extension IndexedDB. Any user or process with access to that unlocked browser profile may be able to read the notebook, including after restarting the browser. This is weaker protection than a passphrase prompt on every unlock. Do not use it on a shared profile. The original encrypted journal and password-protected profile remain compatible. There is no stored passphrase or refresh token. The extension caches a short-lived Google token in memory-only session storage during trusted use. After restart the worker requests a silent grant, verifies the paired account and vault and only then exchanges encrypted updates. A right-click never starts a Google account picker.

## Temporary Quick capture without remembered access

1. For an update, back up local notes, finish pending exchanges and close old extension tabs. Replace the unpacked files in their existing folder and reload. Removing an extension can remove its local data.
2. Open the Phone sync tab, unlock, and choose **Turn on Quick capture**. Leave that tab open. Choose **Sync now** once to enable automatic Drive sends for the session. A successful sync earlier in this tab also counts.
3. Open the toolbar to type, use the selection, or save the current page link. Check the destination. The popup displays thread titles and can append notes. The sync tab holds the notebook and handles all writes.
4. **Save** confirms the local commit first. The header says whether each save also syncs. Check delivery in the sync tab. A failed upload stays queued. Use **Sync now** to retry. With no verified grant, saves are local until you sync from the open tab. Firefox's default build uses encrypted file exchange.
5. Paired Android Lab phones check automatically unless disabled. Saving a link creates a note with a link block. The extension does not record audio or write to the browser's bookmark database.

Anyone with access to this browser profile during a Quick capture session can save and see destination titles. Default access is off. Turning it off ends toolbar access. Locking either view, two idle minutes or closing the owner tab ends the session. A closed popup leaves the owner active. Browser restart requires the passphrase. Pairing needs the recovery code once per profile, and a fresh Google grant may still be needed. In this temporary mode the event worker registers the menu but does not schedule Drive checks.

The owner accepts only this extension's capture page on a named runtime port. An exclusive Web Lock prevents multiple owners. Only user actions, capture inputs, destination IDs and titles, status flags and safe errors use that port. Each sync still verifies account, vault and receipts. The grant stays in the tab's memory. A failed exchange discards it. Lock aborts active Drive requests. The local notebook and phone notebook remain separate.

## Check sync history on Android

After syncing and resolving pending changes, **Check sync history** runs entirely on the phone. It builds an authenticated snapshot of live records, deletion markers, writer counters and a digest of the covered packet IDs and bytes. It uses a fresh temporary vault, key, recovery code and writer. A separate reader imports the compact encrypted batch. The check compares reopened records against the source and the phone's sync projection, then checks the original journal revision and notebook again. It shows counts and encrypted packet sizes only. The compact size excludes the temporary snapshot, original history and storage overhead.

This is a rehearsal. It creates no permanent backup, frees no space, publishes no new vault, and revokes no device. Prior history stays available. A changed source, incomplete history, unsent records or open review stops the check. A snapshot must never replace an active v1 log in place. Its compact copy lacks the field history needed for late concurrent edits. A [baseline](sync-phase6b.md#folding-older-changes) keeps it.

## New vault and device retirement

1. If a device was lost, revoke its access in your Google account. Review security sessions and remove its OAuth access where possible. Save a separate backup and the current recovery code. Finish syncing trusted devices. Close their browser sessions. Resolve all pending changes. Pause sync on the phone.
2. In **Device activity and new vault**, review the writers. A writer is an installation that contributed a batch. Times come from writer clocks. They do not identify read-only clients or show who still has Google access.
3. Choose **Create new key and compact history**. Confirm your screen lock. Save the new code separately and enter its last eight characters. Keep the old code. Mnemo verifies the source history, writes a compact live copy under a fresh key and vault ID, downloads the bytes again and checks the reopened copy before switching the phone. It checks the old vault again before the local transaction. Stale previews and lost receipts stop the switch. A failed attempt can leave a separate partial copy. Preserve the codes and retry from the same screen.
4. Pair trusted browsers with the new code in fresh profiles. Check text, category and pending counts. Do not delete previous profiles. Old clients can still write to the old namespace, including after the final scan. Review late edits separately. Re-enter any needed changes on a trusted device. No old history is deleted and the old code cannot read future writes. This does not revoke Google access or recall downloaded data.

## Release gates still open

- No automatic pruning of the preceding generation. Account for all active clients and late edits before considering deletion. The provider does not supply a complete device authorization list. Independent review of data recovery, device retirement and the cryptographic implementation remains required.
- Verify real Android authentication, screenshot protection, idle battery use, TalkBack, live Google consent and quota behavior. Review [store disclosure drafts](sync-disclosures.md), production signing, OAuth verification and staged rollout. This branch does not publish either app.

## Repeatable checks

Run `npm run check`, then `npm run sync:capture`. With Python Playwright and Brave available, run `BRAVE=/path/to/brave CAPTURE_LAB=1 npx vitest run tests/sync-pilot.test.ts -t 'quick note|trusted background'`. The tests use the real port, worker, browser restart and IndexedDB with synthetic Google grants and Drive responses. A separate headful Brave test right-clicks a disposable page in an isolated virtual display. To check an in-place offline upgrade, run `CAPTURE_PREVIOUS=/path/to/unpacked/0.5.4 npx vitest run tests/sync-pilot.test.ts -t 'upgrades an offline'`. Use a temporary test profile only.
