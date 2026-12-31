# Phase 6B security review

This is a first-party implementation review using disposable keys, browser profiles, SQLite and a simulated Drive service. It does not certify production credentials, the deployed app, or the underlying cryptography.

## Findings and actions

| Area | Change or verified behavior | Evidence |
| --- | --- | --- |
| Build identity | Production builds require a distinct project, signer, separate OAuth clients and an exact callback. Firefox has its own add-on identity. The Android bridge checks the installed signature and debug flag. | sync-profile.test.ts, production-build.mjs and the Sync production profile check workflow |
| Account and permission boundaries | Browser consent requests only Drive app data. Unexpected callbacks, duplicate token parameters, malformed bearer values, wrong state and extra scopes fail. Each new session verifies the account and vault. | sync-brave.test.ts, sync-pilot.test.ts |
| Storage failures | An authenticated index covers sealed packets and pending state. SQLite writes use a savepoint. A failed migration preserves the old checkpoint. A failed append retains the local note for retry. | sync-journal.test.ts, sync-pilot.test.ts and capture-journal.test.ts |
| Recovery | Compaction rechecks the source and verifies a fresh reader before switching. The original remains on Drive. A stale preview or changed source aborts the switch. | sync-pilot.test.ts |
| Attachment privacy | A phone-only file becomes a typed marker. Incoming destructive changes cannot silently drop an original photo or private link. Explicitly written text can still contain private information. | sync-pilot.test.ts and notebook-format.test.ts |
| Note text | Text from a web page or paired browser is parsed as untrusted. The Markdown parser inside the display component is forced to a patched release: before, one synced block of quotes or brackets, within the 256 KB limit, blocked it for more than 12 seconds on a desktop. Images named in text no longer load on view, which would have told their server that a note was opened. They stay as links. Nesting is bounded, and text over 32 KB is shown unformatted. | markdown.test.ts |
| Unfinished notes | Rows that sync has never seen are held back while they are written out. Known rows are never left out of a comparison, so a hold cannot become a deletion. | sync-pilot.test.ts |
| Dependency risk | The sync schemas use Zod Mini 4.6.7 with explicit collection bounds. Compatible lockfile updates remove the critical cross-spawn finding. The Expo CLI retains a nested Zod 3 dependency outside the sync bundle. | npm audit --omit=dev, npm run check and browser size checks |

## Residual risks

- The production dependency audit reports 24 findings, 7 high and 17 moderate, all from Expo SDK 57 or react-native-svg. No finding was found reachable from note text, a synced packet or an incoming link:
  - `glob`, `minimatch`, `uuid`, `xcode`, the nested `zod` and the `@expo/*` packages run at build time only. The app and extension bundles do not include them.
  - `decode-uri-component`, through `query-string` and `expo-router`: the router only uses it to build URLs. Incoming links are read with URLSearchParams.
  - `css-select`, `css-what` and `domutils`, through `react-native-svg`: used only by its CSS and remote SVG components, which Mnemo does not use. Recheck before adding SvgCss, SvgUri or LocalSvg.
  - Expo SDK 58 carries the upstream fixes. Take it as a separate upgrade with its own device testing.
- The full audit also covers development tools. Vite, which bundles the extension, was updated past a critical development server advisory. No Mnemo script starts that server on a network. Avoid forced Expo downgrades. Treat text from a paired device as untrusted even after successful decryption.
- A trusted browser profile can unlock its notebook without prompting. The non-extractable local key is available to that profile. A compromised browser, unlocked phone or malicious signed update is outside the protection provided by encrypted transport. Forget the browser and revoke account access when retiring devices.
- A QR approval grants persistent vault access. Verify the displayed numbers before approving. A new vault limits future access. Old keys, previous exports, delayed offline edits and encrypted history cannot be recalled. There is no global atomic cutover or guarantee against a complete rollback by the storage provider.
- Validate consent, Google registration ownership, signing certificate rotation, screen-lock behavior, background refresh and backup exclusions on actual release devices. Obtain independent review before public rollout. No production tokens, private signing keys or real user notes were used for these checks.
