# Phase 6B · production integration in progress

The Android app and browser extension share this repository. This branch is for development. No production service, release, or migration is enabled by default. Continue using disposable notes in Lab.

## Build boundaries

- The ordinary Android build keeps its existing package and local behavior. The manual GitHub APK workflow on this branch builds the separate Sync Lab package. Its debug certificate is rejected by the production profile.
- The EAS `production-sync` profile explicitly selects the production path for `com.mnemo.app`. Android backups are disabled for that profile. On Android the installed app must be non-debuggable and its single current signer must match the native manifest pin. The native client must match the client in Expo config. Sync settings, location indicators and the background task depend on this check. Android OAuth is authorized by Google using the installed package and signing identity. The client ID alone cannot authorize it.
- Drive setup still requires the account picker, recovery check, preview and explicit confirmation. Automatic checks start after confirmation. Automatic Gemini backfill and polishing are suppressed throughout a sync-enabled build to protect incoming notes, including before pairing. The existing text-only restriction still applies.
- The default extension build remains Capture Lab. Production Chromium builds go under `dist/capture-production/chromium` with a separate item ID and storage. No Lab fallback is used in that build. Firefox retains the existing Lab file exchange path. Production Firefox OAuth and store registration are pending.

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

Run `npm run sync:capture` with the production inputs to build Chromium. Keep secrets, tokens, recovery codes and signing files out of these variables and the repository. The checks validate local consistency. Google registration, consent, app ownership and callback behavior must be verified separately. A new project and extension ID do not inherit the Lab vault, browser profile or grant. Preserve old installs and independent exports. No data is automatically copied or deleted.

## Capacity and compatibility

Upgrade both ends before using larger histories. Older readers may reject the larger transactions and exports. The phone and browser now support up to 2,048 threads and entries combined and 512 encrypted batches, subject to a shared 700,000-byte encrypted packet budget. Edits consume history too. That budget keeps the hex-encoded phone checkpoint and metadata inside the existing 1,500,000-byte storage guard. Setup checks the combined history before writing secrets or publishing a new header. A phone save that cannot be staged stays local and sets the rescan flag. Preserve a local export if sync stops.

## Release gates

- Replace the single-row phone journal with bounded storage for larger histories. Verify recovery, concurrent offline edits, upgrades and safe compaction before removing remaining size limits. Older generations remain untouched.
- Review OAuth, key handling, automatic access, recovery, device retirement and store disclosures independently. Resolve attachment handling and background AI behavior before a general rollout.
- Validate a release-signed build and real production OAuth registrations on devices. Check screenshots, accessibility, battery, quotas, offline retries and the single-save duplicate report. The GitHub profile workflow uses synthetic identifiers and compiles the native module without signing or distributing an app.
