# Mnemo Sync Lab · Phase 0

**Status** · Experimental. The offline exchange passed in Chrome for Testing with the Android logic running in Node. The owner also confirmed a live two-way encrypted sample exchange between Android and Brave, manual retry after reconnecting, and a working Drive changes feed. A second test account saw no phone message. Switching back to the original account restored access. These results let us [start Phase 1](sync-phase1.md). Real notebook sync stays disabled.

## Use desktop Brave without a Chrome profile

The Brave build opens Google's account picker through `chrome.identity.launchWebAuthFlow`. Use the Android registration below and create a **Web application** OAuth client in the same Google Cloud project. Leave JavaScript origins empty. Set the authorized redirect URI to exactly `https://lodjlaigpeklkbiamkminfhignogkcnf.chromiumapp.org/` including the final slash. Keep the existing Chrome Extension client for Chrome. Google rejects the custom scheme Brave uses for that client type.

1. Extract the Brave ZIP. Go to `brave://extensions`, enable **Developer mode** and choose **Load unpacked**. Select the folder with `manifest.json`. All lab variants share an ID. If you already loaded an older lab, replace its folder contents and click **Reload**. Close the old lab tab and open **Mnemo Sync Lab for Brave** from the extension menu.
2. On Android build #13, tap **Create local test → Switch to Google Drive → Send test to Drive**. Choose your test user. Wait for **Phone upload verified**.
3. In the extension, select **Google Drive** and type the private phone code. Click **Connect and send reply**. Choose that same test user in Google's window. Expect **Study · বই পড়ি** and **Reply verified in Drive**.
4. Tap **Check Drive for reply** on the phone. Expect **Drive round trip verified** and **Received · পেয়েছি**. Record the changes feed result separately. Keep the code and sign-in URLs out of screenshots.

Build from the repo root after `npm ci` with `MNEMO_BRAVE_CLIENT_ID='YOUR_PUBLIC_WEB_CLIENT_ID' npm run sync:extension`. Leave `MNEMO_CHROME_CLIENT_ID` unset. The output is in `dist/sync-probe`. For the smoke test, set `CHROMIUM` to the desktop Brave binary and run `python extensions/chrome/smoke.py` with Playwright installed.

The worker checks the extension callback address, a fresh OAuth state value and the app-data scope before using the access token in memory. No client secret or refresh token is bundled. The [browser token flow](https://developers.google.com/identity/protocols/oauth2/javascript-implicit-flow) is limited to this disposable, user-triggered experiment. Google discourages direct implicit flows. Revisit authorization before syncing any real notebook or adding unattended access.

## Try the offline exchange

1. Install the **Mnemo Sync Lab** ARM64 APK on your Android phone. It uses a separate package. Keep your existing Mnemo installed. Do not proceed if Android asks to replace Mnemo.
2. On desktop Chrome, extract the extension ZIP to a folder you can keep. Visit `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose the folder containing `manifest.json`. Open **Mnemo Sync Lab** from the extensions menu. Its icon opens a tab.
3. On Android, choose **Create local test**. Enter the private 32-character code in the extension. Spaces between groups are fine. Use this code only in the test extension. Keep it out of chat, logs and screenshots.
4. Long press the **Encrypted phone message** and copy all of it. Transfer that text to your computer through a trusted channel, such as a text file over USB. Paste it into the extension and choose **Verify and create reply**. Expect **Study · বই পড়ি**.
5. Transfer the selected encrypted reply back to the phone. Paste it into **Encrypted Chrome reply** and tap **Verify manual reply**. Expect **Manual reply verified** and **Received · পেয়েছি**. The messages contain only those fixed samples. This check works offline.
6. To test recovery, close the phone app after creating a test and reopen it before verifying. The same test should return. To finish, clear the Chrome form and choose **Forget this local test** on Android. Remove temporary copies and clear the clipboard.

The default extension has no requested permissions, no content scripts and no Google credentials. It cannot read your tabs or notebook.

## Set up a real Google Drive test

Use a separate [Google Cloud project](https://console.cloud.google.com/projectcreate) you control. A Google Drive connection in a chat or another application cannot test this project's private app data.

1. In the new project, enable the [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com). Under [Google Auth Platform](https://console.cloud.google.com/auth/overview), configure branding, support contact and developer contact. Set the audience to **External** and leave publishing status at **Testing**. Add two disposable test accounts under **Audience**.
2. In **Data Access** request only `https://www.googleapis.com/auth/drive.appdata`. In **Clients**, create both OAuth clients below in this same project. Use the exact installed package and signing certificate. A different signing key needs its own registration.
3. Rebuild the extension using the public **Chrome Extension** OAuth client ID, then reload the unpacked extension from the new output folder. Use a separate Chrome profile signed into test account A. Android identifies itself by package and certificate. No client secret, service account, refresh token or web client ID is needed.
4. Create a **fresh test** on Android. Choose **Switch to Google Drive** and **Send test to Drive**. Authorize account A and wait for **Phone upload verified**. A lab upload never reads Mnemo's notes.
5. In Chrome, select **Google Drive**, enter the private test code and click **Connect and send reply**. Verify the phone sample and the successful upload confirmation. Chrome must discover and authenticate the phone file before it uploads anything.
6. On Android, select **Check Drive for reply** with the same account. Only **Drive round trip verified** confirms both directions. Record separately whether the changes feed saw the reply. A file scan can succeed even when change tracking is unavailable.

| OAuth client | Registration |
| --- | --- |
| Android package | `com.mnemo.app.syncprobe` |
| Android lab signing certificate SHA-1 | `5E:8F:16:06:2E:A3:CD:2C:4A:0D:54:78:76:BA:A6:F3:8C:AB:F6:25` |
| Chrome Extension item ID | `lodjlaigpeklkbiamkminfhignogkcnf` |

The included extension public key pins the development ID. The Android lab uses a development signing key. Register production identities separately before distribution.

### Build from the repository

Use Node 22.12 or newer and the `codex/mnemo-sync-phase0` branch. Run commands from the repository root in a POSIX shell.

```sh
npm ci
npm run sync:extension
# Load dist/sync-probe for offline mode.
# For Drive mode replace the value below with your actual public Chrome client ID.
MNEMO_CHROME_CLIENT_ID='YOUR_CLIENT_ID.apps.googleusercontent.com' npm run sync:extension
```

The second build replaces the first in `dist/sync-probe`. The Drive variant adds Chrome Identity, local storage for an interrupted encrypted reply, and host access to `https://www.googleapis.com/*`. The OAuth grant is limited to the app-data scope. Chrome handles its own token cache. A 401 clears the cached Chrome token so the next click can reauthorize.

For Android, dispatch **Build APK** on the lab branch. For a fresh local checkout with Android tooling, set `MNEMO_SYNC_PROBE=1` during both Expo prebuild and the Android build. Verify the APK using `apksigner verify --print-certs` and `aapt dump badging`. A normal app build keeps Mnemo's regular entry point. Keep the lab branch out of release builds.

## Verification record

[Android build #13](https://github.com/Armstain/Mnemo/actions/runs/52068529554) produced the ARM64 APK at commit `45fa897`. The archive matched the GitHub artifact digest. Android build tools verified the APK signature, separate package, launch activity and certificate above. The APK contains the lab screen and native authorization module. It has not been launched on a phone here. It shares native dependencies with Mnemo and inherits some Android permissions, including notifications and legacy storage. The lab does not need you to grant those permissions.

APK SHA-256 · `756af92ee11ec696134eb9cfaf37640754b67dc4888bba1ff01ec7b04e808c6b`

[CI for the extension and protocol](https://github.com/Armstain/Mnemo/actions/runs/52069061751) passed all 667 tests with default settings. The existing geofence setup hook timed out under local load. The full local suite passed with a 60-second hook timeout. No project timeouts were changed.

## Evidence and open checks

- `npm run check` covers type checking, lint and unit tests. `npx vitest run tests/sync-probe.test.ts` runs the focused suite. Its simulated Drive REST server covers multipart writes, encrypted content, pagination, duplicate and conflicting files, stale replies, tampering, empty accounts, deletion, 401/403, lost upload responses and an unavailable changes cursor. A failed cursor falls back to a file scan. The lab does not rebuild a continuous change history.
- To exercise the extension, build offline mode, install Python Playwright and run `python -m playwright install chromium --no-shell` then `python extensions/chrome/smoke.py`. The test launches a clean Chrome for Testing profile, verifies rejection of the wrong code, and completes a manual exchange with the phone logic in Node. A second temporary copy uses mocked authorization and storage to simulate Drive. It stops the actual extension worker mid-upload, retries and verifies the reply. No mocks are shipped in the ZIP.
- **Pending on real devices** · Check Android launch, consent, account selection, silent renewal after token expiry, withdrawal, interrupted Android upload, managed Chrome policies, actual Drive pagination and change tracking, and English/Bangla timings on a modest phone. Use a second Chrome profile signed into B with A's code. Expect no file and no upload. After removing A's hidden lab data, verify a fresh check fails closed. Record status codes and latency without tokens, codes or message bodies.
- **Release gate** · Confirm the app-data scope works across both clients and review [Google API user data policy](https://developers.google.com/terms/api-services-user-data-policy), [Chrome Web Store disclosures](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), developer registration, distribution and signing requirements before release. If the clients cannot see the same private files, keep manual mode available and evaluate explicit per-file grants separately. Do not broaden Drive access.

### Storage, cost and limitations

Android saves one generated 128-bit code and the sealed phone message in Expo SecureStore before transmission. HKDF-SHA-256 separates file lookup and message keys. XChaCha20-Poly1305 authenticates fixed UTF-8 samples using fresh 24-byte nonces. Replies bind to the exact sealed challenge. This single-use protocol has no vault, account recovery, real note editing, conflict merge or background scheduling. Drive can still observe metadata such as size, timing and opaque filenames. Chrome stages only the encrypted reply for retries and removes it after confirmation. Clearing the form does not clear an interrupted upload. Removing the unpacked extension clears its local storage.

**Cleanup** · Forgetting a phone test only clears the phone. In the disposable test account, use Drive settings → Manage apps → the lab project's options → Delete hidden app data, if available. This deletes all hidden data for that project. Revoke the test grant in the Google account's third-party connections when done.

A clean one-page exchange makes an estimated 16 Drive API requests. Seven file lists, two creates, five media downloads, one start token and one changes list total about 1,905 quota units using the [published limits](https://developers.google.com/workspace/drive/api/guides/limits). This is a calculation from the code. Retries and additional pages increase cost. Verify actual project quotas and pricing before enabling recurring sync. The lab has no paid backend or in-app purchases.

[Drive app data](https://developers.google.com/workspace/drive/api/guides/appdata) · [Drive changes](https://developers.google.com/workspace/drive/api/guides/manage-changes) · [Android authorization](https://developer.android.com/identity/authorization) · [Chrome Identity](https://developer.chrome.com/docs/extensions/reference/api/identity)
