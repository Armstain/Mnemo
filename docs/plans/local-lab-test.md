# Mnemo Local Lab · Android phone test

Use the ARM64 APK from **Build APK** on the Phase 1 branch. The test app is **Mnemo Local Lab** with package `com.mnemo.app.locallab`. It opens an empty local notebook. Leave Mnemo and Mnemo Sync Lab installed. Stop if Android asks to replace either of them.

Use disposable examples only. Skip AI setup, leave cloud backup off and avoid importing a real backup. Brave and Google sign-in are unnecessary.

## Test in this order

1. **Offline save.** Turn on airplane mode. Create a note called “Books” with the text “বই পড়ি”. Save, close Local Lab and reopen. Expect one copy.
2. **Draft.** Start a new note with “Pick up chapter 2”. Pause for a second. Go Home, open Android Settings → Apps → Mnemo Local Lab → Force stop, then reopen Local Lab and return to Write. Expect the draft. Save it once and reopen Write. The draft should be gone.
3. **Undo now.** Delete that note. Tap **Undo** within six seconds. Reopen the app and confirm it is still there.
4. **Restart during Undo.** Use a disposable note. Delete it, close Local Lab from recent apps and reopen immediately. If the original six seconds have time left, tap **Undo**. The deadline does not restart. Some phones keep the process alive after a swipe, so this check alone cannot prove process recovery.
5. **Expired deletion.** Delete the disposable note again. Force stop Local Lab, wait at least ten seconds and reopen it. The note should stay gone. Books should still open.
6. **Move and finish.** Create two test threads, move the only entry of one into the other, edit its next step, then mark it done. Reopen and check the destination, source and completion state. The entry should appear exactly once.
7. **Optional photo.** Add a disposable photo to a note. Delete and undo. Check that the photo still opens after a restart.

Turn airplane mode off when finished. Report the step number, phone model, Android version and what appeared. Keep private content out of screenshots. Never fill your personal phone to test storage errors. Full-database tests run in an isolated SQLite fixture. Upgrade testing needs a prior version installed under the same test package.
