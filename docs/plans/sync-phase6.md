# Phase 6 · Release preparation

This branch stays in Sync Lab and Capture Lab. Keep real notes in regular Mnemo. The phone and browser still use the Phase 5 journal and only request access to hidden app data in Drive.

## Android automatic sync

- Without pairing, nothing goes to Drive. Paired Lab phones default to auto-sync. Turn it off for manual exchanges or pause all sync in Settings. The scheduler coalesces saves, checks when you return or reconnect, and backs off after failures. Android WorkManager schedules closed-app checks with a 30-minute minimum interval. Android can delay or suppress them, particularly in battery saver or after a force-stop.
- The worker can request an existing Google grant silently. It cannot open a picker. A verified account hint is stored in Android SecureStore. Every exchange still checks the Google permission ID and the vault. Reconnect with **Sync now** if consent expires. Offline changes stay queued.
- Safe additions and edits import when the phone is ready. Undo, an active editor, incomplete history, conflicts and deletions can delay import. Use Settings for review. If you turn sync off, anything already delivered remains in Drive.
- In Library, filter by category and tap the filter icon to narrow by storage. **Phone only** is local. **Waiting for Drive** means a thread or one of its entries has unconfirmed changes. **Phone + Drive** refers to the last confirmed syncable content. **Check sync** means status could not be established. Photos, audio, reminders and drafts are excluded. The Lab is for small text notebooks.

## Browser Library

Use **Capture** to save text, a selection or a page link. Choose a category for a new thread. **Library** searches across notes and links. Combine category and storage filters. Open a thread to read it. Use **Save category** or **Add a note here** for explicit changes. Ctrl or Command + Enter saves from the note field.

The device-only notebook uses its own encrypted profile. To copy one thread, open the paired tab, choose **Copy a device-only thread**, unlock the device notebook, check the account and thread and confirm. The original remains separate. Repeat copies with the same IDs are refused. A copy is queued for sync. The Phone sync notebook is available offline. **Device + Drive** means the latest syncable text has a receipt. A phone file can carry receipts from Android. These labels cannot detect later changes to Drive until the next exchange.

## Quick capture in Capture Lab 0.6.2

1. For an update, back up local notes, finish pending exchanges and close old extension tabs. Replace the unpacked files in their existing folder and reload. Removing an extension can remove its local data.
2. Open the Phone sync tab, unlock, and choose **Turn on Quick capture**. Leave that tab open. Choose **Sync now** once to enable automatic Drive sends for the session. A successful sync earlier in this tab also counts.
3. Open the toolbar to type, use the selection, or save the current page link. Check the destination. The popup displays thread titles and can append notes. The sync tab holds the notebook and handles all writes.
4. **Save and sync** confirms the local commit first. Check delivery in the sync tab. A failed upload stays queued. Use **Sync now** to retry. With no verified grant, saves are local and the button says **Save on this device**. Firefox's default build uses encrypted file exchange.
5. Paired Android Lab phones check automatically unless disabled. Saving a link creates a note with a link block. The extension does not record audio or write to the browser's bookmark database.

Anyone with access to this browser profile during a Quick capture session can save and see destination titles. Default access is off. Turning it off ends toolbar access. Locking either view, two idle minutes or closing the owner tab ends the session. A closed popup leaves the owner active. Browser restart requires the passphrase. Pairing needs the recovery code once per profile, and a fresh Google grant may still be needed. This beta has no refresh token, persistent unlock token, site-wide script, polling loop, or background worker.

The owner accepts only this extension's capture page on a named runtime port. An exclusive Web Lock prevents multiple owners. Only user actions, capture inputs, destination IDs and titles, status flags and safe errors use that port. Each sync still verifies account, vault and receipts. The grant stays in the tab's memory. A failed exchange discards it. Lock aborts active Drive requests. The local notebook and phone notebook remain separate.

## Check sync history on Android

After syncing and resolving pending changes, **Check sync history** runs entirely on the phone. It builds an authenticated snapshot of live records, deletion markers, writer counters and a digest of the covered packet IDs and bytes. It uses a fresh temporary vault, key, recovery code and writer. A separate reader imports the compact encrypted batch. The check compares reopened records against the source and the phone's sync projection, then checks the original journal revision and notebook again. It shows counts and encrypted packet sizes only. The compact size excludes the temporary snapshot, original history and storage overhead.

This is a rehearsal. It creates no permanent backup, frees no space, publishes no new vault, and revokes no device. Prior history stays available. A changed source, incomplete history, unsent records or open review stops the check. A snapshot must never replace an active v1 log in place. Its compact copy lacks the original field history needed for late concurrent edits.

## New vault and device retirement

1. If a device was lost, revoke its access in your Google account. Review security sessions and remove its OAuth access where possible. Save a separate backup and the current recovery code. Finish syncing trusted devices. Close their browser sessions. Resolve all pending changes. Pause sync on the phone.
2. In **Device activity and new vault**, review the writers. A writer is an installation that contributed a batch. Times come from writer clocks. They do not identify read-only clients or show who still has Google access.
3. Choose **Create new key and compact history**. Confirm your screen lock. Save the new code separately and enter its last eight characters. Keep the old code. Mnemo verifies the source history, writes a compact live copy under a fresh key and vault ID, downloads the bytes again and checks the reopened copy before switching the phone. It checks the old vault again before the local transaction. Stale previews and lost receipts stop the switch. A failed attempt can leave a separate partial copy. Preserve the codes and retry from the same screen.
4. Pair trusted browsers with the new code in fresh profiles. Check text, category and pending counts. Do not delete previous profiles. Old clients can still write to the old namespace, including after the final scan. Review late edits separately. Re-enter any needed changes on a trusted device. No old history is deleted and the old code cannot read future writes. This does not revoke Google access or recall downloaded data.

## Release gates still open

- No automatic pruning of the preceding generation. Account for all active clients and late edits before considering deletion. The provider does not supply a complete device authorization list. Independent review of data recovery, device retirement and the cryptographic implementation remains required.
- Verify real Android authentication, screenshot protection, idle battery use, TalkBack, live Google consent and quota behavior. Review [store disclosure drafts](sync-disclosures.md), production signing, OAuth verification and staged rollout. This branch does not publish either app.

## Repeatable checks

Run `npm run check`, then `npm run sync:capture`. With Python Playwright and Brave available, run `BRAVE=/path/to/brave CAPTURE_LAB=1 npx vitest run tests/sync-pilot.test.ts -t 'quick note'`. The installed extension uses the real port and IndexedDB with synthetic Google grants and Drive responses. To check an in-place offline upgrade, run `CAPTURE_PREVIOUS=/path/to/unpacked/0.5.4 npx vitest run tests/sync-pilot.test.ts -t 'upgrades an offline'`. Use a temporary test profile only.
