# Phase 6B · production integration in progress

The Android app and browser extension share this repository. This branch is for development. No production service, release, or migration is enabled by default. Continue using disposable notes in Lab.

## Build boundaries

- The ordinary Android build keeps its existing package and local behavior. The manual GitHub APK workflow on this branch builds the separate Sync Lab package. Its debug certificate is rejected by the production profile.
- The EAS `production-sync` profile explicitly selects the production path for `com.mnemo.app`. Android backups are disabled for that profile. On Android the installed app must be non-debuggable and its single current signer must match the native manifest pin. The native client must match the client in Expo config. Sync settings, location indicators and the background task depend on this check. Android OAuth is authorized by Google using the installed package and signing identity. The client ID alone cannot authorize it.
- Drive setup still requires the account picker, recovery check, preview and explicit confirmation. Automatic checks start after confirmation. Automatic Gemini backfill and polishing are suppressed throughout a sync-enabled build to protect incoming notes, including before pairing. Mixed notes sync their supported blocks and show placeholders for excluded files.
- The default extension build remains Capture Lab. Production Chromium builds go under `dist/capture-production/chromium` with a separate item ID and storage. No Lab fallback is used in that build. Firefox Lab retains file exchange by default. Production Firefox builds need a separate signed add-on identity and an exact registered callback. Both browsers check the configured callback again before opening consent.

## Required public build inputs

Provision a separate Google Cloud project with Drive API enabled and the app-data scope only. Register both clients in that project. Register the Android app using the **installed app signing certificate** SHA-1. For Play App Signing this is the Play signing certificate. Pin its SHA-256 digest in the build. Plan certificate rotation before releasing an updated signer.

| Input | Value |
| --- | --- |
| `MNEMO_PRODUCTION_SYNC` | `1` for explicit production configuration |
| `MNEMO_SYNC_PROJECT_NUMBER` | Numeric production project number |
| `MNEMO_ANDROID_CLIENT_ID` | Public Android OAuth client for com.mnemo.app |
| `MNEMO_WEB_CLIENT_ID` | Separate public Web OAuth client in the same project |
| `MNEMO_SYNC_SIGNER_SHA256` | Signing certificate fingerprint, hex with optional colons |
| `MNEMO_CHROMIUM_PUBLIC_KEY` | Extension build only. Base64 DER public key from the new Chromium item |
| `MNEMO_WEB_REDIRECT_URI` | Extension build only. Exact registered https://&lt;item-id&gt;.chromiumapp.org/ callback including the trailing slash |
| `MNEMO_FIREFOX_ADDON_ID` | Optional Firefox target. Use the stable production add-on ID, separate from Lab |
| `MNEMO_FIREFOX_REDIRECT_URI` | Required for Firefox. Register the exact URL from identity.getRedirectURL(), including the trailing slash |
| `MNEMO_FIREFOX_CLIENT_ID` | Optional distinct Web client from the production project. Defaults to the production Web client |

Run `npm run sync:capture` with the production inputs to build Chromium and the configured Firefox target. Keep secrets, tokens, recovery codes and signing files out of these variables and the repository. The checks validate local consistency. Google registration, consent, app ownership and callback behavior must be verified separately. A new project and extension ID do not inherit the Lab vault, browser profile or grant. Preserve old installs and independent exports. No data is automatically copied or deleted.

## Capacity and compatibility

Update both ends before using a larger notebook. Version 0.8.3 reads existing authenticated journals. On the first successful phone write it migrates the old checkpoint into a small sealed index and immutable encrypted packets in rows of at most 128 KiB. A SQLite savepoint covers the index and every added part. Missing, reordered or damaged parts stop sync. Earlier Android builds cannot read the migrated journal. Back up before upgrading and keep recovery codes outside Drive.

A notebook can hold up to 2,048 records and 512 encrypted batches within a 2 MiB encrypted history budget. Each thread and entry counts as a record. The bound keeps replay memory finite and supports a single atomic setup batch. Portable exports have room for hex encoding and metadata. Small exports still work with earlier browser readers. Large exports need an updated reader.

At 75% of either history limit Android shows a warning. Sync the other devices and back them up, verify the current history, save the old code, pause this phone and choose **Device activity and new vault**. Compaction creates an independent vault. After verifying the old history and checking for other writes, Mnemo downloads and reopens the new copy before switching. A full log with no pending batches can include a newer phone edit that could not be staged. It goes only to the new vault. Old copies are retained. Re-pair trusted browsers in fresh profiles and check late edits separately. Pending batches or unresolved conflicts still block rotation. Never erase the local copy to fix a full journal.

## Mixed notes

The source phone keeps image data, captions, recordings, original transcripts and private link metadata. Device-only markers for photos and non-web or credential-bearing links sync alongside supported text. Another phone renders those markers without manufacturing a file path. A deliberate edit to a placeholder becomes text. A remote removal or move that would discard an original photo or private link stops before applying the change. Save the original separately before removing it locally. The storage filter identifies synced notes with excluded files. Web URLs, manually entered text, titles and tags can contain sensitive information and are included in the encrypted projection.

## Notes still being written out

A voice note can wait a long time for the phone's speech pack or for Gemini. It stays on the source phone, with its recording, until it is finished. The rest of the notebook keeps syncing in both directions, and Library shows its thread as **Waiting for Drive**. Its half-read text is never uploaded. A synced note that is being read again still pauses sync, because leaving it out would look like a deletion. If another device removes a thread that holds an unfinished note, sync stops before applying the removal. Automatic imports also wait while a note is being read. First setup, exports and a move to a new vault still need every note finished.

## Verification and release gates

- Run `npm run check`, then `npm run sync:capture`. Capture Lab exercises old and new backups, interrupted upgrades, lock, context menus and automatic sync with synthetic Google responses. The production profile workflow uses synthetic public identifiers and verifies both browser bundles, prebuild and the Kotlin module.
- See [security review](sync-phase6b-review.md). Independent assessment of the implementation, key recovery, OAuth and device retirement is outstanding. Confirm the [disclosures](sync-disclosures.md) with the store submissions.
- Validate a release-signed build and real OAuth registrations under the project owner's account. Check consent, screenshot protection, TalkBack, battery, account changes and quotas on hardware. No automatic deletion of prior generations, live deployment, or migration of Lab data is part of this build.
