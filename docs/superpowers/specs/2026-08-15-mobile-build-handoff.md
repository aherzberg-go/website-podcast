# Handoff: building the Expo mobile app — state of play

Written 2026-08-15, for the agent who will turn this into a wave-by-wave
implementation plan. Everything here is a snapshot; verify against the source
before relying on a specific claim.

**What to produce:** an implementation plan, in waves, for bringing the Expo
app to the same behaviour the mobile web app already has. Not code yet.

---

## 0. Read this first — the work is split across two places

This bit has already cost one agent a wasted session. As of writing:

- **All the mobile documents are on an unmerged branch.** Branch
  `worktree-spike-2-async-storage`, checked out at
  `.claude/worktrees/spike-2-async-storage/`, is **4 commits ahead of `main`**
  and carries both spike plans, the transition brief, the auth handoff, the
  auth recommendation, a work-log design, and 34 new lines in `CLAUDE.md`.
  `main`'s working tree does **not** have them.
- **All the mobile code is untracked in `main`.** `expo-app/` and
  `Mobile app design with Expo/` exist only in the main checkout, committed
  nowhere. The worktree above has no `expo-app/` at all.

So neither checkout currently contains both halves. **Step one of your plan is
to merge that branch into `main` and get `expo-app/` under version control.**
Until then any statement about "what the repo contains" is wrong from at least
one of the two directories.

The convention added in that branch's `CLAUDE.md` is worth honouring: a
document nobody committed is invisible to the next agent.

---

## 1. Where everything sits

**Code — `expo-app/` (repo root, untracked, 17 files).** The Expo app. Screens
render, the API layer is real and verified, several screens are stubs. Not yet
a runnable project: `expo-app/README.md` says to generate a project with
`create-expo-app` and copy these files over, renaming `app/-tabs-/` →
`app/(tabs)/` and `app/folge/-key-.tsx` → `app/folge/[key].tsx`.

**Design — `Mobile app design with Expo/` (repo root, untracked).** Open
`Podcast App.dc.html` in a browser; it needs `support.js` beside it. 26 screens
in four turns, referenced by option id: the flow (1a–1n), Aufnehmen variants
(2a–2c), navigation variants (3a–3d), **job-card states (4a–4f)**. `Mobile Web
heute.dc.html` is today's mobile web at 390px, for comparison.

**The logic being ported — `frontend/app.js`, 2,008 lines.** This is the
specification. See §3.

**Backend — unchanged, and it stays unchanged.** `/process`, `/confirm/{id}`,
`/status/{id}`, `/text/{id}`, `/episodes`, `/episodes/{key}`, `/audio/{key}`.

**Documents (on the branch, see §0):**

| File | What it is |
|---|---|
| `specs/2026-08-15-expo-mobile-transition-brief.md` | Why Expo, what ports and what doesn't |
| `plans/2026-08-15-spike-1-background-audio.md` | Background audio — **passed on device** |
| `plans/2026-08-15-spike-2-async-storage.md` | Persistence — **passed on device** |
| `specs/2026-08-15-mobile-auth-handoff.md` | The sign-in question |
| `specs/2026-08-15-mobile-auth-recommendation.md` | Its answer |
| `specs/2026-08-15-agent-worklog-design.md` | How parallel agents avoid colliding |

---

## 2. What is already proven — do not re-litigate

**Spike 1 — background audio: passed on the owner's iPhone.** Playback
survives locking, the lock screen shows title/artist/artwork with working
play/pause/seek, a lock-screen pause is reflected back in the app, and it all
works against this project's own `/audio/{key}` (which answers Range requests
with `206` — no backend change needed). Three settings must be carried across
verbatim, and one rule matters more than it looks:

- `setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true,
  interruptionMode: 'doNotMix' })`.
- `player.setActiveForLockScreen(true, {title, artist, artworkUrl}, …)` —
  **once per loaded episode, never in a loop.** Repeatedly pushing artwork is
  an open `EXC_BAD_ACCESS` crash in `expo-audio` ([expo#44496]). A player that
  refreshed metadata per chapter would walk straight into it.
- Do **not** set `downloadFirst: true`.
- `expo-audio` *does* have a lock-screen API. The comment in
  `expo-app/lib/player.ts` claiming otherwise and suggesting
  `react-native-track-player` is wrong — delete it, don't act on it.

**Spike 2 — `AsyncStorage`: passed on device.** No third-party storage library
needed. Two rules must survive into the real player:

- **Gate playback behind a `resumeReady` flag.** Both the position read and
  `seekTo` are async; if `play()` runs first the episode audibly starts at
  0:00 and jumps.
- **Guard the write effects with `if (!resumeReady) return;`.** Omitting it
  writes position 0 over the stored value before the restore lands — a
  one-line omission that silently erases listening progress and presents as
  "resume just doesn't work sometimes".
- Two separate keys (`positions`, `speed`), not one blob: a parse failure then
  costs one of them, not both. Mirror the web's write throttle
  (`frontend/app.js:361-372`): write when the position moved >5s or went
  backward, plus an unconditional write on pause — including a **lock-screen**
  pause.

**Auth — researched, answered, not needed yet.** Keep IAP; create one OAuth
client per platform; allowlist the client IDs via
`accessSettings.oauthSettings.programmatic_clients`; send a Google ID token as
`Authorization: Bearer …`. Backend unchanged, web app unaffected, roughly an
afternoon. **Out of scope for this build** — the app talks to a laptop on the
LAN. Read the recommendation before planning any auth work.

---

## 3. The scope decision (from the owner, 2026-08-15)

> The design is not the logic. The logic is the mobile web app. The screens get
> adapted accordingly. Any extra feature in the design is not relevant now.

**`frontend/app.js` is the specification. The design is the skin.** When the two
disagree about behaviour, `app.js` wins. When they disagree about appearance,
the design wins.

**Explicitly dropped** — design inventions with no counterpart in the web app:
the sleep timer, the share button, the clipboard card on Aufnehmen,
swipe-to-delete, the usage tiles and seven-day chart, the onboarding and
sign-in screens. Strip them from the existing code rather than wiring them up.

**Owner's two decisions:**

1. **Artwork:** one generated cover — the app icon — used for every episode. A
   bundled local image, which also sidesteps the remote-artwork crash above.
2. **No sign-in.** LAN/local backend only.

---

## 4. Code inventory

**Done, don't redesign:**

- `components/Waveform.tsx` — geometry, resampling (max per bucket, not mean),
  scrub-on-release, edge handling. Has one bug, below.
- `app/folge/[key].tsx` — player screen: transport, chapters with active
  highlight, transcript, tags. Contains an accurate note that follow-along
  transcript is impossible without a backend change (chapters carry `start`
  only, no character offsets).
- `lib/api.ts` — every route, typed. `JobSnapshot` mirrors `jobs.snapshot()`
  exactly. **`Episode` has no `audio_id`** — the MP3 is filed under the store
  key, so audio URLs are built from `episode.key`. Verified against
  `backend/main.py` and `backend/store.py`. Don't reintroduce it.
- `theme.ts`, `lib/prefs.ts`, `components/Sheet.tsx`, `CostSheet.tsx`,
  `MiniPlayer.tsx`, and the tab/stack layouts.

**Stubbed — the actual work:**

- **The job card** (`app/(tabs)/aufnehmen.tsx`, one `TODO`). The web app has
  seven renderers: `renderRunning`, `renderAwaiting`, `renderDone`,
  `renderError`, `renderCancelled`, `renderUnknown`, plus the length refusal —
  with `isQueued`, `stageLine`, `eta`, `chunkStrip` feeding them, and the error
  card branching five ways on `error_kind`. Drawn in the design as 4a–4f.
  `restoreJob()` (a job surviving app restart) is also missing.
- **The library** (`app/(tabs)/index.tsx`). Five hard-coded filter chips that
  filter nothing. The web builds filters from the episodes present
  (`filtersFor`, `matchesFilter`): "Alle", "Ungehört", plus one per language,
  voice and persona actually in the list. Rows need playback progress
  (`episodeRow`, `markPlayingRow`); empty state is 1m.
- **The prefs sheet** — opens, empty inside. Three groups; the web's
  `currentPrefs`/`rememberPrefs`/`restorePrefs` and the `askAbove` threshold
  are the behaviour.
- **"Neu synthetisieren"** — the player's `force` re-buy. Missing entirely.
- **Lock-screen wiring** — proven in the spike, not in the app.
- **`app/(tabs)/einstellungen.tsx`** — mostly design invention; reduce it to
  what the web actually offers.

**Known bugs:**

1. `Waveform.tsx` — the `PanResponder` is built inside a `useRef` and closes
   over the first render, when the measured width is 0 and `stripWidth`
   computes to 3. **Every tap seeks to the end of the episode.** The measured
   width is already kept in `widthRef`; read it inside the handlers.
2. `folge/[key].tsx` — seeking an episode that isn't loaded calls async
   `load()` then `seekTo()` immediately, so the seek hits the old player and is
   lost. Same in the chapter list.
3. `lib/player.ts` — speed is written to storage and never read back.
4. `expo-app/README.md` is stale: it predates `Waveform.tsx`, still says the
   gaps are TODO, and its `npx expo install` line omits `lucide-react-native`
   and `react-native-svg`, which `Icon.tsx` and the player both import. Run it
   as written and the app won't start.

---

## 5. Definition of done

The Expo app does everything the mobile web app does, on the owner's phone,
against a laptop backend:

- The whole loop: paste a URL, see the price, approve, watch it synthesize,
  play it.
- Every job state has the card `app.js` has for it, including all five error
  kinds and the length refusal; a job survives app restart.
- The library lists, filters the way the web filters, shows progress per row,
  deletes with a confirm.
- The player plays, seeks, scrubs, jumps chapters, changes speed, remembers
  position, re-synthesizes.
- Prefs set voice, language, style, and stick.
- Audio continues when locked, with title, the app-icon cover, and working
  lock-screen controls.
- No invented features, no invented backend fields.

**Not in scope:** sign-in and the Cloud Run backend, the dropped design
extras, offline downloads, deep links, follow-along transcript.

**Verification boundary — plan around it.** The simulator can verify almost
everything, but Spike 1 established it cannot settle the lock screen: no Now
Playing card, stub Control Center. **The final lock-screen check must be done
by the owner on a physical iPhone**, and the plan should end with an explicit
hand-back listing what to check. Requires a dev-client build — Expo Go cannot
load these native modules and gives a false negative.

---

## 6. Suggested wave shape (yours to refine)

1. **Make it real** — merge the branch, commit `expo-app/`, generate the
   runnable project, fix the four bugs, strip the dropped features.
2. **Audio truth** — lock-screen wiring with the bundled cover, `resumeReady`
   gating, the write throttle and pause writes.
3. **The job card** — all seven states plus the refusal, and job restore.
4. **The library** — real filters, progress, empty state.
5. **The rest** — prefs sheet, "Neu synthetisieren", settings reduced to what
   exists.
6. **Hand back for device verification.**

Waves 3 and 4 are the bulk. Each should name, per screen, the `app.js`
function that defines the behaviour and the design option id that defines the
look.

[expo#44496]: https://github.com/expo/expo/issues/44496
