# Expo Mobile Port Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bring the Expo app in `expo-app/` to full behavioural parity with the
mobile web app (`frontend/app.js`), running on the iOS simulator against a
local backend, ending with a device hand-back checklist for the owner.

**Architecture:** The web app's module-level state (`nowPlaying`, the job
poller, positions/prefs in localStorage) becomes four small zustand stores
(`usePlayer`, `useJob`, `usePrefs`, `usePositions`) persisted through
AsyncStorage under the web's own key names. Screens are expo-router routes that
subscribe to the stores; all card/filter/format logic is ported as pure
functions in `lib/` so it is unit-testable with jest.

**Tech Stack:** Expo SDK 57 / RN 0.86, expo-router, expo-audio (background +
lock screen), `@react-native-async-storage/async-storage` 2.x, zustand,
lucide-react-native + react-native-svg, `@expo-google-fonts/caprasimo` +
`@expo-google-fonts/figtree`, jest-expo. **No react-native-track-player.**

**The spec:** `docs/superpowers/specs/2026-08-15-expo-port-recon.md` ("REC") —
verbatim copy, exact behaviour and line refs extracted from `frontend/app.js`,
the design canvas, the spikes and the backend. Every task below names its REC
sections. Where this plan and REC disagree, REC wins; where REC and the live
source disagree, the source wins.

## Global Constraints

- **Logic = `frontend/app.js`. Skin = design canvas turn 1 + turn 4** (variant
  2b minus clipboard, variant 3b). Where both define UI **copy**, the web's
  German copy wins **verbatim, character-for-character** (incl. `„…“` quotes,
  `·` separators, ` …` U+2026); design copy is used only where the web has no
  counterpart.
- **Dropped features** (owner decision, strip or never build): sleep timer,
  share button, clipboard card, swipe-to-delete, usage tiles / seven-day
  chart, onboarding, sign-in, search icon, "Neu" badge, running-job tab dot,
  heard-out row dimming, "Als Kurzfassung versuchen" button, "Teilen" button,
  **"MP3 laden" download buttons** (offline downloads are out of scope; log
  this as a user-visible deviation).
- **No money is spent.** Verification uses stored/cached URLs (free) and
  DECLINE on every approval sheet. Never answer an approval with "yes" during
  agent verification. The one paid end-to-end run belongs to the owner
  (hand-back).
- **AsyncStorage keys** (web-shaped, exactly): `url-zu-podcast:positions`
  (JSON `Record<episodeKey, seconds>`), `url-zu-podcast:speed` (`String(rate)`),
  `url-zu-podcast:prefs` (JSON `{voice, language, persona, askAbove}`),
  `url-zu-podcast:job` (job id string).
- **expo-audio rules (spike-proven, verbatim):** app.json plugin
  `[["expo-audio", {"enableBackgroundPlayback": true}]]`;
  `setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true,
  interruptionMode: 'doNotMix' })` once at startup;
  `player.setActiveForLockScreen(true, {title, artist, artworkUrl},
  {showSeekBackward: true, showSeekForward: true, isLiveStream: false})`
  **once per loaded episode, never in a loop/listener** (expo#44496 crash);
  never set `downloadFirst: true`.
- **The position writer is gated, not just the resume** (CLAUDE.md rule):
  both the throttled write and the write-on-pause start with
  `if (!resumeReady) return`.
- ATS for dev over plain HTTP (app.json → ios.infoPlist):
  `"NSAppTransportSecurity": {"NSAllowsLocalNetworking": true}` plus
  `NSLocalNetworkUsageDescription`.
- Base URL: `process.env.EXPO_PUBLIC_API_BASE ?? 'http://localhost:8000'`
  (already in `lib/api.ts`). Simulator reaches the Mac's localhost directly.
- Verification gates per task: `npx tsc --noEmit` (in `expo-app/`), `npx jest`,
  and for UI tasks a simulator smoke check. `pod install` needs
  `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8`.
- Commits on branch `app`, one per task, message style of the repo
  (lower-case, consequence-first). Never `git add` `deploy.sh`.
- Deviations → `implementation-notes.md` `## Deviations`, user-noticeable ones
  first (execute-plan rule).

## Shared interfaces (pinned — every task codes against these exact names)

```ts
// lib/format.ts  (all pure; Intl formatters constructed once at module level)
export const euro: (n: number) => string;              // de-DE EUR: '0,25 €'
export const count: (n: number) => string;             // de-DE grouping: '14.200'
export const clock: (seconds: number) => string;       // 'MM:SS', hours roll into minutes
export const duration: (seconds: number) => string;    // '3 min 12 s' | '45 s' (app.js:156-161)
export const shortDate: (created: string) => string;   // 'heute'|'gestern'|'9. August'|'' (app.js:187-200)
export const longDate: (created: string) => string;    // copy exact impl from app.js (grep longDate)
export const hoursAndMinutes: (seconds: number) => string; // '2 h 51 min' | '12 min' (app.js:172-176)
export const megabytes: (bytes: number) => string;     // decimal MB, '184 MB' (app.js:178-180)
export const estimatedMinutes: (words: number) => string; // '12–13 Minuten', floor(words/112.5), min 1 (app.js:150-154)

// lib/positions.ts  (zustand; hydrated once at startup; memory is the truth, AsyncStorage follows)
export const usePositions: /* zustand store */ {
  map: Record<string, number>; hydrated: boolean;
  hydrate: () => Promise<void>;                 // parse failure → {} (unreadable = unknown)
  remember: (key: string, seconds: number) => void;   // set in memory + fire-and-forget persist, errors swallowed
  forget: (key: string) => void;
};
export function positionOf(key: string): number;       // 0 unless typeof map[key] === 'number'

// lib/player.ts
export const SPEEDS = [1, 1.25, 1.5, 2] as const;
export function initAudio(): Promise<void>;            // audio mode + speed restore from storage
export const usePlayer: /* zustand store */ {
  episode: Episode | null; playing: boolean; position: number; speed: number;
  resumeReady: boolean;                                // false while a load is restoring
  load: (episode: Episode, startAt?: number) => Promise<void>;
  toggle: () => void; seekTo: (seconds: number) => void; skip: (delta: number) => void;
  setSpeed: (rate: number) => void;
  stop: () => void;                                    // delete flow: tear down player, clear episode
};

// lib/cover.ts
export const coverSource: number;                      // require('../assets/images/cover.png')
export function coverUrl(): string | undefined;        // Image.resolveAssetSource(coverSource)?.uri

// lib/prefs.ts (reworked)
export const VOICES = ['Iapetus', 'Umbriel'] as const;
export const LANGUAGE_LABELS: Record<Language, string>; // de:'Deutsch', en:'English', fr:'Français'
export const PERSONA_LABELS: Record<Persona, string>;   // voll:'Ausführlich', kurz:'Kurzfassung', begeistert:'Begeistert'
export const personaOf: (e: { persona?: string }) => Persona; // empty → 'voll'
export const usePrefs: /* zustand store */ {
  voice: Voice; language: Language; persona: Persona; askAbove: number; // defaults Iapetus/de/voll/0
  set: (patch: Partial<...>) => void;                  // persists
  restore: () => Promise<void>;                        // VALIDATED: unknown stored values ignored, defaults kept
};
export function prefsLine(s: {voice; language; persona}): string; // 'Iapetus · Deutsch · Ausführlich'

// lib/errors.ts
export type CardErrorKind = ErrorKind | 'offline' | 'gone' | 'server';
export type ErrorSpec = {
  tag: string; hint: string; dismiss: string;          // '' = no dismiss button
  noRetry?: boolean; copy?: boolean; blamesUrl?: boolean; clearsUrl?: boolean;
  meta?: (job: JobSnapshot) => string;
};
export const ERRORS: Record<CardErrorKind, ErrorSpec>;
export function specFor(kind: string | undefined): { kind: CardErrorKind; spec: ErrorSpec }; // fallback 'synthesis'
export const OFFLINE = 'Server not reachable. Is it still running?';

// lib/job.ts
export const useJob: /* zustand store */ {
  job: Job | null;                                     // latest snapshot incl. synthetic error snapshots
  busy: boolean;                                       // form disabled: pending|running|awaiting (web setBusy)
  formError: string | null;                            // inline validation line, NOT a card
  urlDraft: string; setUrlDraft: (url: string) => void;
  article: { title: string; host: string; paragraph: string } | null;
  approvalJob: Job | null;                             // non-null → CostSheet open
  start: (opts?: { url?: string; voice?: Voice; language?: Language; persona?: Persona; force?: boolean }) => Promise<void>;
  answer: (proceed: boolean, mute: boolean) => Promise<void>;
  clear: () => void;                                   // web clearJob(): job, article, storage key
  restore: () => Promise<void>;                        // re-attach saved job id at startup
};

// lib/filters.ts
export type Filter = { kind: 'all'|'unheard'|'language'|'voice'|'persona'; value: string; label: string };
export function filtersFor(episodes: Episode[]): Filter[];
export function matchesFilter(episode: Episode, filter: Filter): boolean;   // 'unheard' via positionOf() === 0
export function summaryLine(episodes: Episode[]): string;

// components
JobCard({ job }: { job: Job })                          // dispatch + running/awaiting/done/cancelled/unknown
ErrorCard({ job }: { job: Job })                        // 8 kinds + length refusal
CostSheet({ job, onAnswer }: { job: Job; onAnswer: (proceed: boolean, mute: boolean) => void })
PrefsSheet({ open, onClose }: { open: boolean; onClose: () => void })
EpisodeRow({ episode, onDelete }: { episode: Episode; onDelete: (e: Episode) => void })
```

---

# Wave 1 — Make it real

Scaffold the runnable project (orchestrator does this inline — long native
build), then parallel agents fix the four known bugs and strip the dropped
features. Exit: app boots on the simulator, typecheck + jest green, committed.

### Task 1.0 (orchestrator): runnable project

**Files:** create `expo-app/package.json`, `app.json`, `tsconfig.json`,
`assets/`, jest config; rename `app/-tabs-/` → `app/(tabs)/`,
`app/folge/-key-.tsx` → `app/folge/[key].tsx`.

- [ ] `npx create-expo-app@latest` (default template, SDK 57) in scratch; merge
  template config + `assets/` into `expo-app/`; delete template example app
  code; rename our dirs as above.
- [ ] `npx expo install expo-audio expo-clipboard
  @react-native-async-storage/async-storage lucide-react-native
  react-native-svg @expo-google-fonts/caprasimo @expo-google-fonts/figtree
  jest-expo jest && npm i zustand && npm i -D @types/jest react-test-renderer`.
  (`expo-clipboard` stays: the auth error card's "Befehl kopieren" needs it.)
- [ ] app.json: name `URL zu Podcast`, slug `url-zu-podcast`,
  `ios.bundleIdentifier: de.aherzberg.urlzupodcast`, expo-audio plugin,
  ATS infoPlist block (Global Constraints), `"newArchEnabled": true` (template
  default).
- [ ] `app/_layout.tsx`: fonts via `@expo-google-fonts/*` packages (names stay
  `Caprasimo_400Regular`, `Figtree_400Regular`, `Figtree_600SemiBold`).
- [ ] jest: `"preset": "jest-expo"`, `npx jest` runs (zero tests OK).
- [ ] `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 npx expo run:ios` → app boots on the
  booted iPhone simulator. Commit.

### Task 1.1: Waveform input fix

**Files:** Modify `expo-app/components/Waveform.tsx`. **Spec:** REC-EXPO §2a.

- [ ] Derive `bars`/`stripWidth` inside `secondsAt` from `widthRef.current` at
  call time; route `onSeek`/`onScrub` through refs updated each render
  (`seekRef.current = onSeek`). PanResponder handlers call only refs.
- [ ] Jest test for the resample function (bucket-max, nearest-neighbour,
  empty→64×50) — pure function, no renderer needed. Typecheck + jest. Commit.

### Task 1.2: folge screen cleanup

**Files:** Modify `expo-app/app/folge/[key].tsx`. **Spec:** REC-EXPO §2b, §3.

- [ ] Strip sleep timer (SLEEP_MINUTES, pill, Clock import) and share pill
  (Share import, Share2).
- [ ] Fix both seek-before-load sites: `async (sec) => { if (!isThisOne) await
  load(episode); seekTo(sec); }` (waveform + chapter list). Wave 2 upgrades to
  `load(episode, startAt)`. Typecheck. Commit.

### Task 1.3: aufnehmen minimal form

**Files:** Modify `expo-app/app/(tabs)/aufnehmen.tsx`. **Spec:** REC-EXPO §1
(aufnehmen), REC-JOB start().

- [ ] Strip the clipboard card and the `expo-clipboard` usage in this file.
- [ ] Add the missing submit affordance: primary button `Start` (hit.primary
  52) under the input + `onSubmitEditing`; `busy` must include `awaiting`
  (web setBusy holds until release). Keep the existing minimal poll wiring —
  wave 3 replaces it. Typecheck. Commit.

### Task 1.4: strip remaining inventions

**Files:** Modify `expo-app/components/EpisodeRow.tsx`,
`app/(tabs)/einstellungen.tsx`, `app/_layout.tsx`, `app/(tabs)/_layout.tsx`.
**Spec:** REC-EXPO §3.

- [ ] EpisodeRow: remove `Swipeable`; delete becomes a ghost trash-icon button
  (Icon `trash`) right of the duration, `stopPropagation` from the row press,
  keep the existing Alert for now (wave 4 brings web copy). Un-nest the play
  Pressable from the row Pressable (row = separate Pressable area).
- [ ] einstellungen.tsx: drop fake tiles + Tile; leave heading `Einstellungen`
  and one `type.note` line `Kommt in dieser Version.` placeholder (wave 4
  fills it).
- [ ] `app/_layout.tsx`: remove phantom `onboarding`/`anmelden` Stack.Screens;
  keep `initAudio()` + prefs restore. `(tabs)/_layout.tsx`: drop dead
  duplicate import. Typecheck. Commit.

### Task 1.5: lib/format.ts + tests

**Files:** Create `expo-app/lib/format.ts`, `expo-app/lib/__tests__/format.test.ts`;
modify `lib/player.ts`, `components/MiniPlayer.tsx`, `components/CostSheet.tsx`,
`app/folge/[key].tsx` to import from it. **Spec:** interface block above;
implementations: `frontend/app.js:137-200` (read the file). **Interfaces:**
Produces every `lib/format.ts` export.

- [ ] Write failing tests: `euro(0.25) === '0,25 €'` (NBSP before €),
  `count(14200) === '14.200'`, `clock(761) === '12:41'`, `clock(3670) === '61:10'`,
  `duration(192) === '3 min 12 s'`, `duration(45) === '45 s'`,
  `estimatedMinutes(1400) === '12–13 Minuten'` (en-dash),
  `hoursAndMinutes(10260) === '2 h 51 min'`, `megabytes(184_000_000) === '184 MB'`,
  `shortDate(today) === 'heute'`, `shortDate('garbage') === ''`.
- [ ] Implement by porting app.js verbatim; move `clock`/`euro` out of
  player.ts (re-export there is fine to avoid touching wave-2 files deeply).
- [ ] jest + typecheck green. Commit.

**Wave exit:** simulator smoke (tabs render, an episode from the library
plays), `npx tsc --noEmit`, `npx jest`; commit; then `/simplify medium` over
the wave diff, apply, commit.

---

# Wave 2 — Audio truth

The player core: the resume gate, the write throttle, the pause write, speed
restore, the lock screen with the bundled cover.

### Task 2.1: lib/positions.ts

**Files:** Create `expo-app/lib/positions.ts`, `lib/__tests__/positions.test.ts`.
**Interfaces:** Produces `usePositions`, `positionOf` (pinned block).
**Spec:** REC-PLAYER §3, REC-DOCS §2.

- [ ] Tests (mock AsyncStorage with `@react-native-async-storage/async-storage/jest/async-storage-mock`):
  hydrate parses stored JSON; parse failure → `{}` and `hydrated: true`;
  `positionOf` returns 0 for missing/non-number; `remember` updates memory
  immediately and persists; `forget` removes and persists; persist errors are
  swallowed (mock setItem rejection does not throw).
- [ ] Implement. Storage key `url-zu-podcast:positions`. Commit.

### Task 2.2: lib/player.ts rework

**Files:** Rewrite `expo-app/lib/player.ts`. **Interfaces:** Consumes
`usePositions`/`positionOf`, `coverUrl()`; Produces `usePlayer`, `initAudio`,
`SPEEDS`. **Spec:** REC-PLAYER §2–4, REC-DOCS §1–2, REC-EXPO §5 defects 1–4.

- [ ] `initAudio()`: `setAudioModeAsync` (constraint block) + speed restore:
  `Number(raw)` guarded `Number.isFinite(n) && n > 0 ? n : 1`.
- [ ] `load(episode, startAt?)`:
  ```
  set resumeReady=false
  await usePositions hydrate if not hydrated
  resume = startAt ?? positionOf(episode.key)
  target = resume > 0 && resume < episode.duration - 2 ? resume : 0   // web app.js:311
  destroy old player; player = createAudioPlayer({ uri: api.audioUrl(episode.key) })
  player.playbackRate = get().speed
  player.setActiveForLockScreen(true, { title: episode.title, artist: episode.host,
    artworkUrl: coverUrl() }, { showSeekBackward: true, showSeekForward: true, isLiveStream: false })
    // ONCE here; never in the listener (expo#44496)
  if (target > 0) await player.seekTo(target)
  set({ episode, position: target, resumeReady: true })
  attach playbackStatusUpdate listener (below); player.play()
  ```
- [ ] Listener mirrors web app.js:361-372 with the gate:
  ```
  if (!get().resumeReady) return;              // BOTH writers gated
  set({ playing: s.playing, position: s.currentTime })
  if (s.currentTime - lastRemembered > 5 || s.currentTime < lastRemembered)
    { lastRemembered = s.currentTime; usePositions.remember(key, s.currentTime) }
  if (wasPlaying && !s.playing) usePositions.remember(key, s.currentTime)   // pause incl. lock screen
  ```
  Write the CURRENT value, not a value captured by a timer (kills the 5 s-stale
  timer throttle).
- [ ] `setSpeed`: apply to player synchronously + store + persist. `stop()`:
  remove player, clear episode/playing/resumeReady. Typecheck. Commit.

### Task 2.3: cover + app config

**Files:** Create `expo-app/assets/images/cover.png` (1024×1024) +
`expo-app/lib/cover.ts`; modify `app.json` (icon). **Spec:** owner decision —
one generated cover = the app icon, bundled.

- [ ] Generate the cover with `uv run --with pillow python` (scratch script):
  flat `#c67139`, rounded inner tile `#f5ead8` wordmark "URL → 🎧"-free simple
  typographic mark: the letters `UP` or a play-triangle + sound arcs drawn as
  shapes in `#f5ead8`/`#643312`. Keep it geometric (no fonts needed beyond
  default). Same file is `app.json` `icon` and the lock-screen artwork.
- [ ] `lib/cover.ts` per pinned interface. Typecheck. Commit.

### Task 2.4: folge + MiniPlayer integration

**Files:** Modify `expo-app/app/folge/[key].tsx`, `components/MiniPlayer.tsx`.
**Interfaces:** Consumes `usePlayer` (resumeReady, load(episode, startAt)).
**Spec:** REC-PLAYER §5.

- [ ] Transport (play, skips, waveform, chapter taps) disabled/inert while a
  load is in flight (`!resumeReady && loading this episode`).
- [ ] Seek sites become `load(episode, sec)` when not loaded (replaces wave-1
  `await load(); seekTo()`).
- [ ] Cold-open position: when the screen's episode is not the loaded one, the
  clock and waveform show `positionOf(key)` (web `playerTime()`, app.js:1721-1723).
- [ ] Simulator check: start an episode, scrub, kill app (`xcrun simctl
  terminate`), relaunch → resumes at the stored position at the stored speed;
  no audible 0:00-jump; position not clobbered (inspect via a debug log or
  re-kill). Commit.

**Wave exit:** typecheck, jest, simulator resume check; commit; `/simplify
medium`; fix; commit.

---

# Wave 3 — The job engine and its card

Everything the Aufnehmen screen does in the web app. REC-JOB is the spec for
every task here; REC-DESIGN §3 is the skin.

### Task 3.1: lib/errors.ts + tests

**Files:** Create `expo-app/lib/errors.ts`, `lib/__tests__/errors.test.ts`.
**Interfaces:** Produces `ERRORS`, `specFor`, `OFFLINE`, `CardErrorKind`.
**Spec:** REC-JOB "renderError + ERRORS table" — port all EIGHT kinds
(`retrieval, auth, permission, too_long, synthesis, offline, gone, server`)
with tags, hints, dismiss labels, flags and meta functions **verbatim**,
including the `too_long` meta (`bis zu ${Math.ceil(longest_seconds/60)}
Minuten · Grenze ${Math.round(ceiling_seconds/60)} Minuten` — ceil vs round)
and the `synthesis` spent-money meta. One copy adaptation (log as deviation):
the web `gone`/`unknown` hints say "Neuladen der Seite"; the app cannot reload
a page — use `…ein Update der App holt die passende Version.` for unknown, and
keep gone's hint (it speaks about the server, not the page).

- [ ] Tests: `specFor(undefined).kind === 'synthesis'`; `specFor('too_long')`
  noRetry + dismiss `'Andere URL'`; auth spec has `copy` and dismiss `''`;
  too_long meta with `{longest_seconds: 2460, ceiling_seconds: 1800}` →
  `'bis zu 41 Minuten · Grenze 30 Minuten'`; synthesis meta with
  `{chunks_done: 3, chunks_total: 12, cost_eur: 0.24}` contains
  `'bei Chunk 4 von 12'` and `'0,06 €'`. Implement. Commit.

### Task 3.2: lib/job.ts + tests

**Files:** Create `expo-app/lib/job.ts`, `lib/__tests__/job.test.ts`; extend
`lib/api.ts` only if a helper is missing. **Interfaces:** Consumes `api`,
`usePrefs` (askAbove, voice/language/persona), `OFFLINE`; Produces `useJob`
(pinned block). **Spec:** REC-JOB start()/attach/poll/renderArticle/
reconcile/restoreJob — mirror exactly:

- `start()`: trim url; empty → no-op (screen keeps focus); missing args fall
  back to `urlDraft` + `usePrefs` values; set busy + optimistic
  `{state:'pending', progress:0}` snapshot; POST /process; thrown OFFLINE →
  synthetic error snapshot `{state:'error', error: OFFLINE, error_kind:
  'offline', progress: 0}`; other throw → `formError = message`, no card;
  success → attach(job_id).
- attach/release: AsyncStorage `url-zu-podcast:job`; poll immediately; 1000 ms
  interval, 10000 ms while `awaiting`; stale-poll guard (captured jobId);
  release on done/error/cancelled (busy=false, approval closed, key removed).
- poll failures → synthetic snapshots exactly as web: 404 → `gone` +
  `'The server does not know this job.'`; other non-ok → `server` +
  `'Server error {status}.'`; network throw → `offline` + OFFLINE.
- `/text` once when `has_text`, articleJobId set before the fetch, retry on
  failure next poll, article = `{title: job.title||'', host: job.host||'',
  paragraph: text.split(/\n\s*\n/)[0] || ''}`.
- reconcile before rendering: `awaiting` and `synthesis_eur < askAbove` →
  `answer(true, false)` silently; else `approvalJob = job`; `answeredJobId`
  guard, one answer per job. Not awaiting → approvalJob = null.
- `answer(proceed, mute)`: `mute` → `usePrefs.set({askAbove: 0.25})` (either
  answer); close sheet; poll back to 1000 ms; POST /confirm, errors swallowed.
- `restore()`: saved key → busy + pending placeholder + attach (first poll
  resolves done/gone). Call from `app/_layout.tsx` startup.
- [ ] Tests with mocked `fetch`/api + fake timers: start→attach stores key;
  poll 404 produces gone snapshot and releases; awaiting below threshold
  auto-confirms exactly once; awaiting above threshold sets approvalJob;
  decline → /confirm {proceed:false}; text fetched once and not re-fetched;
  restore attaches saved id. Commit.

### Task 3.3: JobCard (non-error states)

**Files:** Create `expo-app/components/JobCard.tsx` (contains ProgressBar,
ChunkStrip, DecorativeWave, the head row, and the running/awaiting/done/
cancelled/unknown renderers). **Interfaces:** Consumes `useJob` actions
(`start`, `clear`), `usePlayer.load`, `api.episode`, format helpers, router;
Produces `JobCard({job})` which internally dispatches (error states delegate
to `ErrorCard` — import it). **Spec:** REC-JOB renderers (copy + logic:
`isQueued`, `stageLine`, `eta`, `chunkStrip` done/+8 running, `fetchLine`,
`'Acht Chunks gleichzeitig'`, cost lines, announce-strings dropped — no
aria-live on native). **Skin:** REC-DESIGN §3 (4a–4d): card radius 32.2,
surface `#ebddc5`; done card on `a2_100` with tag `Fertig` on
`a2_200/a2_800`-ish per canvas (`#e1eecc`/`#3d472b`); queued bar = full-width
grey `neutral400` fill; pending card shows six placeholder pills; running card
carries the design-only line `Läuft weiter, wenn du die App wegschiebst.`
(a2_700, 12px). Buttons per web: done = `Anhören` (primary; fetch
`api.episode(audio_id)`, `usePlayer.load(episode)`, `router.push('/folge/'+
audio_id)`) + `Neue URL` (ghost; `clear()` + empty urlDraft) — **no MP3
laden, no Teilen**; cancelled = `Doch synthetisieren` (primary, unforced
restart with job's own params) + `Andere URL` (ghost).

- [ ] Jest render tests (react-test-renderer): running+queued shows
  `'Ein anderer Artikel läuft noch'` and `'Wartet'`; running with
  `{has_text: true, text_from_cache: true, chunks_done: 6, chunks_total: 12,
  elapsed: 60}` shows `'Synthese, Chunk 6 von 12'`, `'noch ca. 1 min 0 s'`,
  12 strip pills; awaiting shows `'Wartet auf deine Freigabe'` +
  `'Sprachsynthese 0,19 €'`; done shows `'12 von 12 Chunks synthetisiert'`,
  `'Anhören'`; cancelled shows both buttons; unknown shows
  `'Der Server meldet „weird“.'`. Implement. Commit.

### Task 3.4: ErrorCard

**Files:** Create `expo-app/components/ErrorCard.tsx`; modify `theme.ts`
(errorFill → `#f4e5dd` per canvas, add a2_/accent ramp steps if needed).
**Interfaces:** Consumes `ERRORS`/`specFor`, `useJob.start`/`clear`,
`expo-clipboard`; Produces `ErrorCard({job})`. **Spec:** REC-JOB renderError:
English `job.error` verbatim 15px line; German hint under it; retry button
label `Erneut versuchen` / resuming `Ab Chunk {n+1} fortsetzen`
(primary when resuming); auth's `Befehl kopieren` copies
`(message.match(/gcloud .*/)||[''])[0]` via `Clipboard.setStringAsync`, label
flips to `Kopiert`; dismiss per spec (`clear()`, clearsUrl empties urlDraft);
retry = unforced `start({url: job.url||undefined, voice: …, language: …,
persona: …})`. **Skin:** REC-DESIGN 4e/4f: surface `#f4e5dd`, tag
`rgba(192,57,43,.18)` on `#7d2018`; too_long numbers box (`#f9f4ed`, radius
16, tabular): `Dieser Artikel` → `rund {ceil} min` / `Erlaubt` → `{round} min`.

- [ ] Jest render tests: one per kind asserting tag text + button set
  (retrieval: retry + `Andere URL`; auth: copy + retry, no dismiss;
  too_long: only `Andere URL`, shows both minute figures from the snapshot;
  synthesis resuming: primary `Ab Chunk 4 fortsetzen` + spent-meta; gone: only
  `Verwerfen`). Implement. Commit.

### Task 3.5: CostSheet rework

**Files:** Rewrite `expo-app/components/CostSheet.tsx`. **Interfaces:**
pinned signature (`onAnswer(proceed, mute)`). **Spec:** REC-JOB confirm
dialog + REC-DESIGN 1h skin. Title `Rund {euro(synthesis_eur)}
synthetisieren?`; body (design phrasing, web values): `Der Text steht schon
und war kostenlos. Bezahlt wird jetzt nur die Sprachausgabe —
{count(chars)} Zeichen, geschätzt {estimatedMinutes(words)} Audio.`;
breakdown rows `Text (Cache-Treffer)` → `0,00 €` and `Synthese ·
{voice} · {personaLabel(personaOf(job))}` → `euro(synthesis_eur)`; **no "Im
August bisher" row**; toggle `Unter 0,25 € nicht mehr fragen` (off each open,
its state passed to `onAnswer`); primary `Synthetisieren`, ghost `Abbrechen`;
backdrop/close = decline.

- [ ] Jest render test: values formatted, toggle default off. Implement.
  Commit.

### Task 3.6: PrefsSheet

**Files:** Create `expo-app/components/PrefsSheet.tsx`. **Interfaces:**
Consumes `usePrefs`, `Sheet`; Produces `PrefsSheet({open, onClose})`.
**Spec:** REC-PLAYER §7-8; skin 1g. Title `Feineinstellung`; three full-width
segmented groups (min-height 46, selected accent/bg): `Stimme`
[Iapetus, Umbriel], `Ausgabesprache` [Deutsch, English, Français], `Stil`
[Ausführlich, **Kurz**, Begeistert] (the short radio label is `Kurz` on
purpose); every change persists immediately (no save button); toggle
`Auch unter 0,25 € nach dem Preis fragen` = `askAbove === 0`, checked → set
askAbove 0, unchecked → 0.25.

- [ ] Implement + typecheck. Commit.

### Task 3.7: Aufnehmen screen assembly

**Files:** Rewrite `expo-app/app/(tabs)/aufnehmen.tsx`; modify
`app/_layout.tsx` (call `useJob.getState().restore()` at startup); modify
`lib/prefs.ts` (validated restore per pinned interface). **Interfaces:**
Consumes everything above. **Spec:** REC-JOB + REC-DESIGN 1f/1i minus
clipboard. Screen = hero (`Ein Link.\nFünf Minuten Hören.` + sub), URL input
(placeholder `https://…`, `is-error` red border when formError/blamesUrl),
`Start` primary button, inline formError line, prefs line (`prefsLine` +
chevron) opening PrefsSheet, `JobCard` slot, article preview (title, host
tag, first paragraph — visible once `article` set), footnote (web copy:
`Nicht jede Seite lässt sich abrufen. …`). Busy: input+button+prefs disabled
while `busy`; sheet closes when busy starts. CostSheet wired to
`approvalJob`, `onAnswer={(p, m) => useJob.answer(p, m)}`.

- [ ] Simulator verification (backend running, free paths only):
  1. Stored URL → running card → done card → `Anhören` plays + navigates.
  2. Same URL with `force` unavailable here — instead: stored URL again →
     instant done (cache path).
  3. Invalid URL (`foo`) → inline `URL must start with http:// or https://`.
  4. Backend stopped mid-poll → offline card verbatim + retry.
  5. Backend restarted, old job id → gone card (`Verwerfen` only).
  6. A NEW cached-text URL? No — anything uncached costs money: awaiting/
     decline is exercised in Wave 5 via force on a stored episode.
  Commit.

**Wave exit:** typecheck, jest, the simulator walk above; commit; `/simplify
medium`; fix; commit.

---

# Wave 4 — The library, prefs surfaces, resynthesis

### Task 4.1: lib/filters.ts + tests

**Files:** Create `expo-app/lib/filters.ts`, `lib/__tests__/filters.test.ts`.
**Interfaces:** pinned block; consumes `positionOf`, `LANGUAGE_LABELS`,
`PERSONA_LABELS`, `personaOf`, format helpers. **Spec:** REC-LIB §1-2, §5 —
port `filtersFor` (order: Alle, Ungehört, languages, voices, personas; labels
via tables; voices verbatim ids), `matchesFilter` (unheard = stored position
strictly `=== 0`), `summaryLine` (`{n} Folge/Folgen · {hoursAndMinutes} ·
{megabytes}`, whole library not the filtered view).

- [ ] Tests: chip set for a mixed library (order + labels + dedup); empty
  library → `[]` would still yield the two static chips? — NO: web renders no
  chips at all with zero episodes (renderFilters early-empty); mirror by
  returning the list but screen hides it, test both; unheard with position 0 /
  missing / 3.2; persona chip matches pre-persona records (empty persona →
  Ausführlich); summaryLine singular `1 Folge`. Implement. Commit.

### Task 4.2: EpisodeRow to web behaviour

**Files:** Rewrite `expo-app/components/EpisodeRow.tsx`. **Interfaces:**
pinned signature; consumes `usePlayer`, `usePositions`, format, labels.
**Spec:** REC-LIB §3-4; skin 1d. Title `episode.title || episode.host ||
'Ohne Titel'`; meta `[personaLabel, shortDate(created), voice].join(' · ')`
(persona ALWAYS stated); right side: language tag + `clock(duration)` +
trash ghost button; play button 46pt: current episode → toggle glyph
(`❙❙`/`▶`) primary, else outlined `▶` → `load(episode)`; row press →
`router.push('/folge/{key}')`; progress bar 4pt under meta: playing row uses
live `usePlayer.position`, others `positionOf(key)`, shown when `seconds > 0
&& duration > 0`, width `min(1, seconds/duration)*100%`; delete button calls
`onDelete(episode)`.

- [ ] Jest render test: meta line for a pre-persona record starts
  `'Ausführlich · '`; progress hidden at position 0. Implement. Commit.

### Task 4.3: Bibliothek screen

**Files:** Rewrite `expo-app/app/(tabs)/index.tsx`. **Interfaces:** consumes
4.1/4.2, `api`, `usePlayer.stop`, `usePositions.forget`. **Spec:** REC-LIB —
summary line under H1; chip row (active chip accent bg, `aria-pressed`
equivalent `accessibilityState.selected`; hidden when library empty); filter
in memory, reset to Alle when the active chip vanishes after refetch
(self-heal); filter-empty note `Keine Folge passt zu diesem Filter.`;
unreachable note verbatim (`Die Bibliothek lässt sich gerade nicht laden. …`);
empty state 1m with web copy (`Noch keine Folgen. Was du synthetisierst,
liegt danach hier — und bleibt gespeichert.`, three dashed ghosts opacity
1/.6/.3, primary `Erste Folge aufnehmen` → Aufnehmen tab); refetch on focus +
pull-to-refresh; delete flow with web dialog copy in `Alert.alert`
(title `„{title}“ löschen?`, message = web lede incl. `euro(cost_eur||0)`,
buttons `Abbrechen`/`Löschen` destructive): **server first**, on failure
Alert with `„{title}“ konnte nicht gelöscht werden. Sie ist unverändert da.`;
on success stop player if playing, `forget(key)`, refetch; sort = server
order, no client sort.

- [ ] Simulator verification: chips derived from real episodes; Ungehört
  correct on a fresh vs played episode; progress bars track playback live;
  delete round-trip (delete a REAL stored episode? NO — do not destroy the
  owner's episodes: verify delete against a temporary copy: duplicate an
  episode's `.mp3`+`.json` under a new key in `backend/episodes/` via a
  scratch script, refresh, delete THAT one). Commit.

### Task 4.4: Einstellungen reduced to what exists

**Files:** Rewrite `expo-app/app/(tabs)/einstellungen.tsx`. **Interfaces:**
consumes `usePrefs`, `PrefsSheet`. **Spec:** web offers exactly: the three
prefs + the ask-threshold. Skin 1n's row-group style (radius 24, rows 52):
group `VOREINSTELLUNGEN` rows Stimme/Ausgabesprache/Stil showing current
values, tapping any opens PrefsSheet; group `GELD` row with the
`Auch unter 0,25 € nach dem Preis fragen` toggle (same semantics as sheet).
Nothing else — no usage, no chart, no account, no WLAN toggle.

- [ ] Typecheck + simulator glance. Commit.

### Task 4.5: Neu synthetisieren

**Files:** Modify `expo-app/app/folge/[key].tsx`. **Interfaces:** consumes
`useJob.start`, router. **Spec:** REC-PLAYER §6 — ghost button
`Neu synthetisieren` in the transcript/chapters area actions; on press:
`router.navigate('/(tabs)/aufnehmen')` then `useJob.getState().start({url,
voice, language, persona: episode.persona || 'voll', force: true})`.
The approval sheet then appears by itself (force always parks).

- [ ] Simulator verification (FREE): tap on a stored episode → Aufnehmen shows
  running → awaiting card + CostSheet with real synthesis_eur → **DECLINE** →
  cancelled card verbatim (`Es wurde keine Sprachsynthese gekauft` + hint) →
  `Doch synthetisieren` NOT pressed (would park again — press `Andere URL`).
  This also closes wave 3's awaiting/decline verification gap. Commit.

**Wave exit:** typecheck, jest, simulator walk; commit; `/simplify medium`;
fix; commit.

---

# Wave 5 — End-to-end verification, docs, hand-back

### Task 5.1: full simulator pass (orchestrator + agents)

- [ ] Backend up; walk: Aufnehmen stored-URL → done → Anhören → player
  (chapters, scrub, speed cycle, −15/+30) → background the app (simulator:
  audio keeps playing) → kill + relaunch → resume position/speed → library
  filters/progress/Ungehört → mini-player (paused visible, tap targets) →
  Einstellungen prefs stick after relaunch → force-resynthesis decline path →
  offline/gone cards → prefs sheet stale-value rule (write a bogus voice into
  storage, relaunch: default Iapetus wins).
- [ ] Fix what falls out (agents per bug, systematic-debugging skill).

### Task 5.2: docs

**Files:** Rewrite `expo-app/README.md` (true install/run steps incl.
`lucide-react-native react-native-svg zustand`, fonts via @expo-google-fonts,
UTF-8 pod install, `.env` with `EXPO_PUBLIC_API_BASE=http://<laptop-LAN-IP>:8000`
for device runs); create
`docs/superpowers/specs/2026-08-15-expo-device-handback.md` — the owner's
checklist: build dev client on the phone (`npx expo run:ios --device`), set
the env var, then verify: lock-screen card (title/host/cover, play/pause/seek,
pause reflected back), background survival, resume after kill, **one real paid
run** (~0,10–0,25 €: paste a fresh URL, approve, watch chunk strip, play) —
the only step that costs money and the only one the simulator cannot prove.
Update `CLAUDE.md` project status (mobile app built; pointer to plan +
handback) and `implementation-notes.md` deviations. Commit.

- [ ] Final `/simplify medium`; fix; commit.

## Self-review notes (spec coverage)

- Definition of done (handoff §5) ↔ tasks: whole loop 3.7/4.5/5.1 + owner's
  paid run (5.2); seven card states + refusal + restore 3.1–3.4, 3.2; library
  filters/progress/delete/empty 4.1–4.3; player seek/scrub/chapters/speed/
  position/resynth 1.1, 2.2, 2.4, 4.5; prefs stick 3.6/3.7/4.4; background +
  lock screen 2.2/2.3 (simulator-unprovable part → 5.2 hand-back); no invented
  features (Global Constraints strip list); no invented backend fields
  (api.ts untouched contract, REC-BACKEND).
- Known user-visible deviations to log: no "MP3 laden" anywhere; no
  `navigator.onLine` pre-check (offline surfaces via the request instead);
  unknown-state hint copy adapted; delete confirm is a native Alert, not a
  styled dialog; announce()/aria-live equivalents dropped (RN screen readers
  read the card content itself).
