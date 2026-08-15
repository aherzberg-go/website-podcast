# Expo mobile transition — guidance brief

Written for whichever agent picks up the first step of building a native mobile
app for this project. This is **guidance, not a plan**: it lays out what
transfers, what doesn't, and what to test first — the receiving agent should do
the actual detailed planning (e.g. via a proper implementation plan) for
whichever piece it picks up, starting with the first spike below.

Everything here reflects the state of the repo as of 2026-08-15. Verify
against the actual source before relying on any specific file/line claim —
this is a snapshot, not a live document.

## Context

This repo is a personal, single-user tool: paste a URL, get back a spoken
narration of that article, in German/English/French, in one of three narration
styles ("personas"). Backend is FastAPI + Python, doing two Gemini/Google
Cloud calls in sequence (rewrite article → narration text; narration → speech)
and storing finished episodes on disk or in GCS+Firestore. Frontend today is a
single-page vanilla HTML/CSS/JS app (deliberately no framework, no build step —
see root `CLAUDE.md`) that also has a mobile-responsive web shell (bottom tab
bar, mini-player, below 720px).

The next step is a **native mobile app built with Expo/React Native**,
consuming the same backend. This was chosen over a Progressive Web App
specifically because this app plays long-running audio, and `expo-audio` has
documented, built-in support for background playback and lock-screen "Now
Playing" controls (title/artist/artwork, play/pause/seek from the lock
screen) — something a browser tab cannot reliably do on iOS. The user already
knows Expo from other projects, so this is a real second build, not a quick
wrapper job.

An interactive walkthrough of the current backend/frontend pipeline (clickable
diagram, deep-dive per component) was published during the conversation this
brief comes from:
https://claude.ai/code/artifact/8ddaf64c-641c-4f68-93ec-6756b27f99eb — useful
orientation, but the source code is the ground truth.

## The three-way split

Everything in the existing app falls into one of three buckets when moving to
Expo/React Native. This split is the main thing to keep straight when
scoping any piece of the mobile build.

### A — Ports untouched (the whole backend)

`main.py`, `jobs.py`, `content_agent.py`, `personas.py`, `tts_agent.py`,
`store.py` / `store_cloud.py`, `cache.py`, `disk.py` — none of it changes. The
Expo app is just a second client hitting the same JSON endpoints
(`/process`, `/confirm/{id}`, `/status/{id}`, `/text/{id}`, `/episodes`,
`/episodes/{key}`, `/audio/{id}`). Zero backend rework.

One thing that actually *simplifies* rather than needing work: CORS.
`main.py` serves the frontend and API from one origin specifically to dodge
CORS, which is a browser-only rule — a native app isn't bound by the
same-origin policy at all, so this stops being a concern rather than becoming
a new one.

One thing that genuinely is new work, though outside the pipeline itself:
**auth.** The app runs behind a Google sign-in today (almost certainly a
browser cookie/session flow). A native Google sign-in uses a different
mechanism (an OAuth flow through the device browser, or Expo's `AuthSession`).
Same goal, not a portable implementation — scope this explicitly whenever the
mobile app needs to talk to the deployed (not local) backend.

### B — Transfers as a concept, rewritten in React Native's terms

These are decisions/logic that carry over, but the code that expresses them
has to be rebuilt against React Native's component model instead of vanilla
DOM manipulation:

- **The hash router** (`#bibliothek`, `#folge/<key>` deciding which
  `<section>` is visible) → React Navigation / Expo Router. Same idea ("which
  screen is active"), different mechanism (mounted route components instead
  of toggling `hidden`).
- **`nowPlaying`** (the one shared object in `app.js` that the library row,
  player, and mini-player all read from and update in place) → a React
  Context or a small store (Zustand is the common lightweight choice). This is
  the cleanest 1:1 concept transfer in the app: "one source of truth,
  everything else subscribes" is exactly what React's state model gives you
  for free, where the web version had to hand-build a small pub/sub system
  (`onPlaybackChange` + a listener array) to get the same effect.
- **The job state machine's rendering** (what card to show for
  `pending`/`awaiting`/`error`/`done`, currently built with hand-rolled DOM
  helpers `el()`, `bar()`, `chunkStrip()` in `app.js`) → the same *decisions*
  expressed as JSX conditionals instead of imperative DOM construction.
- **`postJson`/`getJson` and the once-a-second poll loop** → transfers almost
  verbatim; `fetch` and `setInterval` both exist in React Native.
- **Design tokens** (colors, spacing, type scale) → transfer as *values*, not
  as CSS. React Native has no cascade, no pseudo-classes, no specificity —
  styling is `StyleSheet.create()` objects, flexbox-only. The *look* is fully
  known already; the layout code implementing it is a full rewrite, screen by
  screen.

### C — No translation possible: native-only, needs a spike

These have no meaningful web equivalent in this app today. Not a port, not a
rewrite of existing code — new capability, and the riskiest unknowns in the
whole transition:

1. **Background audio playback + lock-screen "Now Playing" controls.** The
   entire reason Expo was chosen over a PWA. Confirmed against current Expo
   docs: `expo-audio` supports this via `setAudioModeAsync({
   shouldPlayInBackground: true })` plus `player.setActiveForLockScreen(true,
   { title, artist, artworkUrl })`, and an `app.json` plugin entry
   (`enableBackgroundPlayback: true`) that adds `UIBackgroundModes: audio` to
   `Info.plist`. **This needs to be spiked before anything else — see below.**
2. **Persisted playback position + speed.** The web app stores two tiny
   values per episode in `localStorage`
   (`url-zu-podcast:positions`, `url-zu-podcast:speed`). The mobile
   equivalent is `AsyncStorage` — same purpose, same tiny payload, one real
   gotcha (see Spike 2).
3. **Deep linking to one episode** (`#folge/<key>` has no native equivalent
   without registering a URL scheme / Universal Links). **Explicitly out of
   scope for v1 — see below.**
4. **True offline downloads** (keep an episode's audio file on the device,
   playable without a network connection) — not something the current web app
   does at all (it always streams from `/audio/{id}`). This would need
   `expo-file-system` (downloading to local storage, pointing the player at a
   local path instead of a URL) plus real UI (a downloads list, storage
   management, deletion). **A separate future feature, not part of this
   transition — see below.**

## Decision already made: go directly vanilla → Expo, skip a React-web
## intermediate step

Considered and rejected: rewriting the web frontend into React first, then
porting that to React Native. Reasoning: the rendering layer (DOM+CSS vs.
RN's flexbox-only views) is a full rewrite either way, so an intermediate
step doesn't save that work, it duplicates it — you'd write the JSX/hooks
layer once for web, then adapt it again for RN's styling and native APIs,
unless you additionally adopt `react-native-web` to unify them (a much bigger,
separate architectural commitment that should be chosen on its own merits, not
back into as a side effect). The genuinely shareable part — plain business
logic like the polling hook, formatters, the "what card for this state"
decision — is a small fraction of `app.js` and doesn't need a whole parallel
web app to prove out; it can be written as plain modules directly inside the
Expo project.

**Build directly against Expo/React Native. Do not build an intermediate
React-web version of the frontend.**

## Explicitly out of scope for v1 — do not spike or build these yet

- **Share / deep-link to an episode.** Confirmed low priority by the project
  owner. Skip entirely until it's actually wanted.
- **True offline downloads.** A real, separate feature (needs
  `expo-file-system`, a downloads UI, storage management) — not a detail of
  getting the app working. Revisit only when explicitly requested.
- **Caching audio locally "while the app is open."** This does not need
  explicit engineering — `expo-audio`, like the browser's `<audio>` element
  today, streams from the URL and lets the platform's own media stack handle
  buffering. Spike 1 (below) already exercises this by pointing at the real
  `/audio/{id}` endpoint, so there is nothing further to build here for v1.

## The spikes

### Spike 1 (do this first, before writing any real screen): background
### audio + lock-screen controls

This is the load-bearing assumption behind choosing Expo over a PWA in the
first place. If it turns out to have real friction, that needs to be known on
day one, not after screens are built around the assumption it'll just work.

**What to build:** a throwaway Expo project — not inside the real app yet —
with just a play/pause button, pointed at a **real** episode's
`/audio/{audio_id}` URL from this backend (not a bundled local asset: the real
app streams over the network with Range-request support, a meaningfully
different code path than a file baked into the app bundle).

**How to build/run it — concretely, given the owner has Xcode, an Apple
Developer account, and a physical device:**

1. `npx expo prebuild` — generates a real `ios/` Xcode project with the
   `expo-audio` background-mode config plugin applied to `Info.plist`.
2. **Do not test this in Expo Go.** Expo Go is a fixed, pre-built sandbox app
   that cannot include your app's native config plugins — background audio
   config silently has no effect there, and testing there will misleadingly
   look like "background audio doesn't work" when the actual problem is
   "wrong runtime." A **custom dev-client build** is required.
3. Either `npx expo run:ios --device` (Expo's CLI drives Xcode's own build
   tools, installs on the connected phone, then starts Metro for JS
   fast-reload), or open the generated `ios/*.xcworkspace` directly in
   Xcode.app and hit Run — both are equally valid local builds; no EAS Build
   / cloud step is needed since Xcode is already available locally. Opening
   Xcode directly is arguably preferable for this specific spike, since it
   gives a live device console log stream to watch during testing.
4. **Test on the physical device, not the simulator.** Background/lock-screen
   power-management behavior on iOS has a real history of not matching real
   hardware closely enough in the simulator to trust for this question.

**What "success" looks like — check all of these by hand:**
- Playback continues when the screen locks.
- The lock screen shows title/artist/artwork and working play/pause/seek
  controls.
- Pausing from the lock screen is correctly reflected back in the app when
  reopened.
- Playback survives being backgrounded for an extended period, not just a
  quick lock.

If any of this doesn't hold up, that's the finding to bring back before
committing the rest of the mobile app's architecture around it.

### Spike 2 (small, low risk, can happen any time): `AsyncStorage` for
### position + speed

Mirrors exactly what the web app already persists in `localStorage`
(`url-zu-podcast:positions`, `url-zu-podcast:speed`) — same two tiny values,
same purpose. The only real difference: `AsyncStorage.getItem()` returns a
promise, where `localStorage.getItem()` returns instantly. Code that assumes
"I can read the saved position the moment the screen mounts" needs to
`await` it instead — worth a five-minute check to get the ordering right (a
resume-position read that isn't awaited correctly will show `0:00` briefly
before snapping to the real position). Not a design question, just a
mechanical gotcha to see once on purpose.

## Recommended order

1. **Spike 1** (background audio + lock screen, dev-client build, real
   device, real streaming URL). Nothing else starts until this is proven or
   its problems are understood.
2. Build the real app's navigation shell and screens — the category-B rework
   (router, `nowPlaying` as Context/store, job-state rendering) — once Spike 1
   is settled.
3. **Spike 2** (`AsyncStorage`) can happen any time in parallel; it's low
   risk and doesn't gate anything.
4. Wire the proven Spike 1 audio code into the real player screen last, once
   the surrounding screens and state management already exist.
5. Everything under "explicitly out of scope" stays parked until it's an
   actual, explicit ask — don't let it creep into v1 scope by default.
