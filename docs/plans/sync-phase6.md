# Phase 6 · Release preparation

This branch stays in Sync Lab and Capture Lab. Keep real notes in regular Mnemo. The first increment exercises short browser sessions and recovery into a fresh encrypted vault. It leaves the Phase 5 journal format and the Drive API scope unchanged.

## Quick capture in Capture Lab 0.6.1

1. For an update, back up local notes, finish pending exchanges and close old extension tabs. Replace the unpacked files in their existing folder and reload. Removing an extension can remove its local data.
2. Open the Phone sync tab, unlock, and choose **Turn on Quick capture**. Leave that tab open. Choose **Sync now** once to enable automatic Drive sends for the session. A successful sync earlier in this tab also counts.
3. Open the toolbar to type, use the selection, or save the current page link. Check the destination. The popup displays thread titles and can append notes. The sync tab holds the notebook and handles all writes.
4. **Save and sync** confirms the local commit first. Check delivery in the sync tab. A failed upload stays queued. Use **Sync now** to retry. With no verified grant, saves are local and the button says **Save on this device**. Firefox's default build uses encrypted file exchange.
5. Android still needs **Sync now** and review of incoming changes. Saving a link creates a note with a link block. The extension does not record audio or write to the browser's bookmark database.

Anyone with access to this browser profile during a Quick capture session can save and see destination titles. Default access is off. Turning it off ends toolbar access. Locking either view, two idle minutes or closing the owner tab ends the session. A closed popup leaves the owner active. Browser restart requires the passphrase. Pairing needs the recovery code once per profile, and a fresh Google grant may still be needed. This beta has no refresh token, persistent unlock token, site-wide script, polling loop, or background worker.

The owner accepts only this extension's capture page on a named runtime port. An exclusive Web Lock prevents multiple owners. Only inputs, destination IDs and titles, status flags and safe errors use that port. Each sync still verifies account, vault and receipts. The grant stays in the tab's memory. A failed exchange discards it. Lock aborts active Drive requests. The local notebook and phone notebook remain separate.

## Check sync history on Android

After syncing and resolving pending changes, **Check sync history** runs entirely on the phone. It builds an authenticated snapshot of live records, deletion markers, writer counters and a digest of the covered packet IDs and bytes. It uses a fresh temporary vault, key, recovery code and writer. A separate reader imports the compact encrypted batch. The check compares reopened records against the source and the phone's sync projection, then checks the original journal revision and notebook again. It shows counts and encrypted packet sizes only. The compact size excludes the temporary snapshot, original history and storage overhead.

This is a rehearsal. It creates no permanent backup, frees no space, publishes no new vault, and revokes no device. Prior history stays available. A changed source, incomplete history, unsent records or open review stops the check. A snapshot must never replace an active v1 log in place. Its compact copy lacks the original field history needed for late concurrent edits.

## Release gates still open

- Publish a verified successor only after a fresh remote check. Keep the preceding generation, preserve concurrent changes and require acknowledgements from active devices before any pruning. Rebase offline edits through review. Exercise rollback with the previous client.
- Show authorized devices separately from writer counters. Provide an explicit retirement flow, rotate credentials and reauthorize retained devices. Explain that old copies cannot be recalled.
- Verify real Android authentication, screenshot protection, battery use, TalkBack, live Google consent and quota behavior. Complete security review, signing continuity, production OAuth registration, store disclosures and staged rollout. There is no public distribution in this step.

## Repeatable checks

Run `npm run check`, then `npm run sync:capture`. With Python Playwright and Brave available, run `BRAVE=/path/to/brave CAPTURE_LAB=1 npx vitest run tests/sync-pilot.test.ts -t 'quick note'`. The installed extension uses the real port and IndexedDB with synthetic Google grants and Drive responses. To check an in-place offline upgrade, run `CAPTURE_PREVIOUS=/path/to/unpacked/0.5.4 npx vitest run tests/sync-pilot.test.ts -t 'upgrades an offline'`. Use a temporary test profile only.
