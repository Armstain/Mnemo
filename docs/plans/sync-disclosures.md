# Mnemo sync disclosures for review

These drafts cover the sync features. Review the complete app, third-party dependencies and production configuration before submitting store forms.

## Browser listing

Save notes, checklists and links in a searchable, encrypted browser notebook. It works on its own, with no account or phone. Edit, organize and delete what you saved in the popup or on a full page. Optional Google Drive pairing exchanges encrypted text with Android. The extension does not collect browsing history or change browser bookmarks.

- The toolbar command and active tab permissions let Mnemo fill in the title and link of the current page when you open it from the toolbar. Known trackers and sign-in secrets are removed from the address, and the rest is kept so the link still opens the same page. Nothing is stored unless you save it or write a note with it. Choose the × on the page's card to leave it out, and Mnemo stops filling it in until you choose **Add this page**. A selection is read only when you ask.
- Drive-enabled Chromium and Firefox builds use browser identity and access to Google's API host for Google sign-in and the hidden app-data folder in your own Drive. They do not request general Drive file access. The default Firefox beta uses encrypted file exchange.
- Choosing a browser context menu command passes the requested page, link or selection to Mnemo. Locked profiles show a preview. Trusted profiles save directly. The event worker uses alarms for automatic Drive exchanges while trusted and memory-only session storage for status and a temporary Google grant.
- The browser keeps one unfinished note per notebook so that closing the popup does not lose it. The draft stays in the browser profile, encrypted with that notebook's key, until it is saved or cleared. It is not sent to Google. During Quick capture it is held only in the memory of the open sync tab.
- Remembering a notebook is optional. This stores a non-extractable unlock key in the browser profile. Anyone who can use the profile can read that notebook after a restart. Choose **Lock & forget this browser** to remove remembered access and stop automatic browser sync. The browser asks before doing so. Keep the passphrase for future unlocks.
- Mnemo suggests a title and category, and turns written lists into checklists, with rules that run inside the extension. No AI service or network request is involved.
- Deleting a note or thread is final. In a paired notebook, the deletion reaches the phone and other browsers on the next sync.
- **Save this page** (Alt+Shift+S by default) saves the current page, with the passage selected on it, without opening Mnemo. The browser grants access to that one tab for that one press.
- A browser-only notebook starts without a passphrase. It is encrypted with a non-extractable key kept in the browser profile, so anyone who can use the profile can open it. **Add a passphrase** in the menu removes that key and asks for the passphrase from then on. A backup file always has a passphrase of its own.
- With a passphrase, only that passphrase opens the local encrypted notebook, unless this browser is remembered. Quick capture is optional. While it is active, someone using the same profile can see thread titles, save notes and open the unlocked library. Close the sync tab or lock to end the session. Uninstalling the extension or erasing browser data can remove unsynced notes.

## Android sync notice

Sync is optional. Pairing enables automatic checks after edits, when you return and when Android permits background work. You can switch to manual sync or pause. Android stores the sync key, recovery code and a verified account hint in protected storage. The ordinary phone database is separate and retains its existing protections.

Google receives encrypted notebook data, version information and account and connection metadata. Text, categories, links, tags, next steps, supported structured blocks and deletion history can be included. Mnemo also leaves encrypted summaries of older changes there, so that new devices start faster. Their file names show how many changes each one covers. The original change files are not deleted. Phone reminders, place settings, drafts and recordings stay on the phone. Unfinished browser notes stay in the browser. Photos and non-web or credential-bearing link blocks stay on the source device. Other devices receive their block IDs and type markers. Text you add separately, including titles and descriptions, can still contain sensitive information. Use only disposable notes in the beta. Neither Google access nor a Google password replaces the recovery code.

## Retention and removal

Disconnecting removes the phone's pairing and leaves the phone notebook and Drive history intact. Retiring a device with a new vault protects future writes only. Previous generations and copies remain until removed separately. After backing up and checking other devices, disconnect all clients, remove the app's hidden data through Google Drive's Manage apps controls where available, and revoke Google access. Deleting app data or a browser profile separately removes that device's local copy. Revocation alone does not erase cloud history, downloaded copies or exported backups.

Before publication, provide a public privacy policy and support contact. Confirm actual store data categories, consent text, OAuth domain ownership, scopes, release certificates, browser IDs and deletion instructions in the signed builds. Test staged updates and recovery with disposable accounts before opening a cohort.
