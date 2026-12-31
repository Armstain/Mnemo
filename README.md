# Mnemo

**Resume your life.**

Mnemo is a memory app for busy, interrupted people. It captures your thoughts the
second they appear — usually by voice, one-handed — organises them into meaningful
threads, and helps you pick up right where you left off. No staring at a blank note
wondering what you meant. No lost threads.

## The idea

Sessions are short and stolen: walking between meetings, winding down at night,
standing in a shop. Mnemo optimises for two moments:

1. **Capture** — the time between "I had a thought" and "it's safely captured"
   should approach zero.
2. **Re-entry** — opening the app should answer "what was I doing?" instantly,
   not show you an archive to browse.

## Features

- 🎙️ **Voice-first capture** — hold, speak, done. Online, Gemini transcribes
  (Bangla, English, or both mixed in one sentence); if Gemini can't, Groq's Whisper
  steps in as backup. Offline, your phone's own speech recognition takes over and
  nothing is recorded.
- 🗣️ **Voice written out on the phone (Android, optional)** — turn on *Write voice out
  on the phone* and voice notes are written out by [tinyasr](https://github.com/dkaraush/tinyasr)
  (Telegram's speech recognizer, Apache-2.0), in both modes: no Gemini, no Google speech
  service, the sound never leaves the phone. A one-time 75 MB download (Bangla and
  English, size- and checksum-checked). Mixed Bangla–English notes are written by the
  Bangla model, English words included, often in Bangla letters; a note wholly in English
  goes to the English model. If the phone can't write one out, the recording is kept and
  tried again on the phone; it is never sent to Gemini or Groq instead.
- 🧵 **Threads, not notes** — captures are organised into threads with an AI-written
  title, summary, *where you left off*, and *next step*. Auto-filing suggests where
  things belong; you stay in control.
- 🏷️ **Projects, tasks and ideas** — each thread is told apart by what it *is*,
  not just what it's about. Gemini says so in the same call that writes the note
  (no extra request); offline, the phone guesses from the words. A thread that
  keeps growing becomes a project; set it yourself and it stays. Filter by it in
  the Library.
- 👋 **Welcome back** — open the app after a few days away and Home says how long
  it's been, which reminders passed, what's still to do across every thread, and
  which projects went quiet. A full welcome page opens once on return: where
  to start, what's coming up, next steps to tick off right there, where each
  quiet project was left, and ideas kept for later. Worked out on the phone,
  so it's instant and works offline.
- ⏰ **Reminders that actually fire** — natural language ("remind me in 20 mins"),
  repeats ("every weekday", "every other Wednesday", "every 3 days", "the last
  Friday of every month", "every year"), several timed steps in one note ("bring
  the file at 10, send it at 11"), and serious reliability engineering for
  Android's battery-saving habits. A quiet "Reminder set" notification right
  after a note sets one has **Undo / Change / Add note**, so a wrong time can be
  fixed without opening the app first.
- 📅 **Appointments** — somewhere to be ("dentist tomorrow at 10") also gets
  heads-ups before it (the evening before and an hour before by default; a week,
  a day, 2 h, 30 or 15 min to choose from). A heads-up's button is **OK**, which
  only puts it away; the reminder itself keeps **Done**. Optionally, appointments
  go into the phone's calendar and stay in step with the thread, without alarms
  of their own.
- 📍 **Place reminders (optional)** — off until you turn them on in Settings →
  Location. Save a place by dropping a pin on the map or using where you are,
  then get reminded on arriving or leaving, even with the app closed ("when I
  get to the gym", "dokane gele…", "বাসা থেকে বের হলে…"). A place is a circle,
  at least 150 m across, and anywhere inside counts as being there; the map
  shows exactly that, with your other places, so overlaps are visible. Mnemo
  says when a reminder may not go off (circles overlapping, location not
  allowed all the time, battery saver, more than 20 places waiting) instead of
  failing silently, and catches one the phone held back when you open the app.
  Edge cases are handled in `lib/places.ts` and `lib/geofence.ts`. Locations stay on
  the phone; map tiles come from OpenStreetMap while you place a pin.
- 🔍 **Search that finds things** — hybrid keyword + semantic search.
  No connection? Keyword search still works.
- 📓 **Reviews & overviews** — a thread's loose notes organised by theme when you
  ask; wrap-ups and nudges resurface what matters before it
  goes cold.
- 📸 **More than text** — checklists, photos, links with previews, measures and
  rollups.
- ⚡ **Capture from anywhere** — home-screen widget, quick actions, share intents
  from other apps; a shared link is categorised from its page, no note needed.
- 📴 **Works without AI** — the phone reads times, amounts, lists, links and a
  best-guess category on its own.
- 🧠 **Optional on-device model (Android)** — turn on *Name notes on the
  phone* (offline, or as a fallback when Gemini can't answer) and a small model
  (Qwen3.5-0.8B, 533 MB, or the better Qwen3.5-2B, 1.3 GB; a one-time download,
  size- and checksum-checked) gives notes short titles and tags a few seconds after they're
  saved. It only fills gaps the phone's reader leaves; your words are never
  rewritten and nothing leaves the phone.
- 🔒 **Encrypted backups** — passphrase-protected, photos included, nothing uploaded
  anywhere. On Android, a daily automatic backup into a folder you choose, and a
  nudge on Home when your notes haven't been backed up in a while.

## Privacy

Mnemo is local-first. There is no account, no server, no analytics, no ads.

- **Your data lives on your phone.** Notes, threads, photos, voice recordings.
- **Bring your own key.** AI features use *your* Gemini API key (a Groq key is
  optional, as transcription backup). Keys are stored in your phone's secure
  storage. No key is ever bundled with the app.
- **What leaves your phone, and only with your key:** note text, voice recordings
  and photos sent to Google for transcription and structuring; thread titles for
  filing; the title and description of a link you save, so notes about it make sense;
  link previews fetched by your phone. Voice recordings are deleted once
  transcribed.
- **The on-device model**, if you turn it on, is downloaded once from Hugging Face;
  notes are never sent to be named.
- **Voice written out on the phone**, if you turn it on: the speech pack is downloaded
  once from GitHub, then recordings are never sent anywhere (with Smart mode on, Gemini
  gets the words, as for a typed note).
- **What never leaves:** everything else. There is no telemetry — nothing to opt
  out of, because nothing is collected.

Read the full privacy notes in the app (Settings → Privacy).

## Tech

Built with Expo (SDK 57) and React Native, in strict TypeScript:

- **Navigation:** expo-router (typed routes)
- **Storage:** SQLite (`expo-sqlite`) with versioned migrations; preferences in
  AsyncStorage; secrets in `expo-secure-store`
- **Search:** BM25 keyword index + Gemini embeddings (768-dim, stored locally)
- **Voice:** `expo-audio` recording; Gemini / Groq Whisper / on-device recognition
- **On-device model:** `llama.rn` (llama.cpp), JSON-schema-constrained output; see `lib/local-ai.ts`
- **On-device speech:** tinyasr (Rust, built by `scripts/build-tinyasr.sh`, needs `rustup`), linked
  through `modules/mnemo-voice` (JNI + Kotlin, MediaCodec decoding); see `lib/phone-voice.ts`
- **Native:** Android widget, quick actions, share intents, reliability helpers

## Project structure

```
app/            # Screens (expo-router): tabs (Home, Library, Context), capture, review, wrap-up…
components/     # UI components
lib/            # Core: db, AI clients, voice, search, backup, reminders
hooks/          # State (mnemo store), capture, accessibility
modules/        # Native modules (Android reliability)
widgets/        # Android widget
plugins/        # Expo config plugins
docs/           # Specs & platform notes
tests/          # Unit tests (vitest)
```

Key docs: [PRODUCT.md](PRODUCT.md) (vision, scope, design principles),
[docs/specs/threads.md](docs/specs/threads.md) (threads data model),
[docs/reminders-on-android.md](docs/reminders-on-android.md) (reminder reliability).

## Development

Prerequisites: Node LTS.

```bash
npm ci            # install dependencies
npm run check     # typecheck + lint + tests (CI runs this on every push)
npm start         # start the Expo dev server
npm run android   # run on Android
npm run ios       # run on iOS
npm test          # unit tests (vitest)
```

On first launch the app asks for your Gemini API key —
[get one free from Google AI Studio](https://aistudio.google.com/apikey).
It's stored only in your device's secure storage.

## Status

Mnemo is **Android-first and ready for dogfooding**. iOS support (widget, share
intents, production builds) is in progress. If you're evaluating the code, start
with [PRODUCT.md](PRODUCT.md).
