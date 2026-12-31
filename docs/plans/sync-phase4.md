# Phase 4 · Mnemo Capture Lab

Use a disposable browser profile and a small text-only notebook in **Mnemo Sync Lab Phase 3**. The regular Android app stays separate. These are development builds, with no app-store distribution or background sync.

## Desktop targets

| Build | Installation | Drive support |
| --- | --- | --- |
| Chromium | Extract the Chromium ZIP. In Brave, Chrome, Edge, Opera or Vivaldi, open the extensions manager, enable developer mode and load the extracted folder. | Uses the existing public Brave Web OAuth client and the pinned Chromium extension ID. A browser must support the identity API and the registered callback. |
| Firefox | Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select the Firefox ZIP. Temporary add-ons can disappear at restart. | Local capture by default. Drive requires a Web client in the same Google project with the exact Firefox callback registered. |
| Safari | The Safari ZIP contains Web Extension resources. Use Apple's converter and Xcode for a macOS host. Apple signing and device testing are still required for distribution. | Local capture only. A native authorization bridge is pending. |

The Chromium package uses the same development ID as the Phase 0 exchange. Use a fresh profile to avoid colliding with it. Do not uninstall an extension containing the only copy of a note. Browser support for unpacked extensions varies. This work targets desktop browsers. Mobile browser support is unverified.

## Capture without a Google account

1. Open Mnemo from the toolbar or use **Alt+Shift+M** where available. Choose **Local** and set a unique browser passphrase of at least 12 characters.
2. Select a short passage on a public web page, open Mnemo and unlock. The page title and link are filled in without the query and fragment. Choose **Remove** to leave them out, or **Use selected text** to add the passage. Check the note before saving. For restricted pages, paste text manually.
3. Pick **New thread** or an existing destination. Save, open a recent thread, then choose **Add a note**. Test offline and reopen to check both entries.
4. Choose **Lock** or close the popup. It also locks after two minutes of inactivity. An unfinished note is kept, encrypted, until you return.

The local notebook is independent of the paired notebook. It is never uploaded automatically. There is no passphrase reset, export or automatic local-to-Drive migration in this first pilot. Losing the passphrase or clearing the profile can lose local data.

## Phone pairing on Chromium

1. On Android use **Sync Lab → Settings → Sync & devices**. Enable sync, save your new recovery code privately and finish the first Drive exchange. The old Phase 0 sample code cannot unlock this vault.
2. In the popup choose **Phone sync → Choose Google account**. A separate extension tab keeps sign-in alive when the popup closes. In that tab choose the Google account and check the account label.
3. Enter the Android recovery code and choose a separate browser passphrase. Do not send codes, tokens or screenshots containing them to anyone. Press **Pair this browser**, then **Sync now**. Let the exchange finish before closing the tab.
4. Reopen the popup, unlock the paired notebook and save a selection offline. Reconnect, choose **Open sync**, unlock and choose **Sync now**. Confirm that it says **Synced**. An upload confirms storage in Drive. Android still needs to receive it.
5. On Android choose **Sync now**, review the incoming counts and apply. Sync twice and check the quote appears once. If a different window saved while you were working, reopen to refresh the encrypted state.

## Resource and privacy limits

- No persistent background process, service worker, alarms, polling, content scripts, remote fonts, analytics or external JavaScript. A toolbar action opens a short-lived document. Page selection uses the active-tab and scripting permissions on demand.
- The popup uses plain HTML, CSS and bundled JavaScript. CI caps each ZIP at 160 KiB and the uncompressed script at 222,000 bytes. About 50 KB of each ZIP is Latin subsets of the app's own typefaces, made by `scripts/subset-capture-fonts.sh`, and about 20 KB is the phone's offline note reader. These are package budgets, not measurements of browser memory or battery consumption.
- Local saves use IndexedDB, authenticated encrypted checkpoints and conditional writes. A random salt and PBKDF2-SHA256 with 600,000 iterations derive a non-extractable AES-GCM key to protect the browser profile. Only an unlocked page holds usable notebook keys. The pairing code and bearer tokens are never written to disk by the extension.
- Network transfers are explicit. The browser requests only hidden Drive app data and checks account, vault header and previously confirmed IDs. It skips file bodies whose Drive SHA-256 metadata matches authenticated local ciphertext. Absent metadata requires readback. A mismatch or missing file stops the exchange. Metadata scans and header checks still consume requests.
- Capture text is capped at 8,192 characters, a notebook at 2,048 threads and notes together, and the encrypted packets held at one time at 1,024 or 2 MiB (`packages/sync-core/limits.ts`). History is replayed on unlock.
- A browser-only notebook near those limits rewrites itself as its current notes, in one verified transaction (`extensions/capture/compact.ts`), so edits do not use it up. A paired notebook folds confirmed changes into a baseline instead, which other devices can still merge with. See [Folding older changes](sync-phase6b.md#folding-older-changes).

## Build and verify

Run `npm ci`, `npm run sync:capture` and `npm run check`. Build outputs live under `dist/capture`. Optional environment variables `MNEMO_BRAVE_CLIENT_ID` and `MNEMO_FIREFOX_CLIENT_ID` accept only public Web client IDs. Do not supply secrets. The Firefox callback comes from the installed extension's `browser.identity.getRedirectURL()`. Leave the Firefox ID unset for a local-only build.

The Capture Lab workflow exercises the shared popup on three browser engines, checks the installed extension and uses synthetic Drive responses to test the shipped popup against the Android SQLite adapter. No real account or cloud notebook is used. Packaging, installed browser tests and real OAuth are separate checks.
