# Spike 2 — `AsyncStorage` for position + speed (Expo) — **passed, closed**

Answered one question: **does reading/writing playback position and speed
through `AsyncStorage`'s promise-based API actually behave the way the web
app's synchronous `localStorage` code assumes, once you port it faithfully?**

**It does**, with one guard the web app does not need (see Findings). Confirmed
on the simulator and then on the owner's iPhone on 2026-08-15: position and
speed survive a full app kill, positions stay per-episode, unreadable data
degrades instead of crashing, and a pause pressed **on the lock screen** is
still saved after iOS suspends the app.

Consequence: no third-party storage library is needed, and nothing about the
mobile app's architecture has to bend around persistence.
Per the transition brief
(`../specs/2026-08-15-expo-mobile-transition-brief.md`), this is "small, low
risk, can happen any time" — it doesn't gate Spike 1 or the navigation shell,
but it has two real gotchas worth surfacing on purpose rather than discovering
mid-build of the real player screen.

**Plan correction, 2026-08-15:** this plan originally said it would extend
`spikes/audio-spike/`. Spike 1 passed and *deleted* its throwaway app, so there
is nothing left to extend — Spike 2 scaffolds its own minimal app at
`spikes/storage-spike/` instead, carrying Spike 1's three load-bearing audio
settings across verbatim (see
`2026-08-15-spike-1-background-audio.md`). The audio half is not incidental: the
"does a lock-screen pause write survive iOS suspending the app" check below
cannot run without working background audio.

**No git commits for this work**: `spikes/` is listed whole in the repo's
`.gitignore` ("Throwaway Expo spike... Not source"), so there is nothing to
stage.

## What the web app does today (the behaviour to port)

`frontend/app.js:221-283`:

- `readPositions()` — one `JSON.parse(localStorage.getItem(...))` call,
  returns `{}` on a parse failure ("unreadable is the same as unknown").
- `rememberPosition(key, seconds)` — read-modify-write the whole blob.
- `speed()` / `setSpeed(rate)` — a single number, default `1` when unset.
- Write frequency (`frontend/app.js:361-372`): on `timeupdate` (fires several
  times a second), only write when the position has moved more than 5 seconds
  forward or has gone backward — plus an unconditional write on `pause`. A
  write per animation frame would be pure waste on the web; on a bridge-backed
  store it would be worse.
- On load (`frontend/app.js:296-313`): `positionOf()` is read synchronously
  and `audio.currentTime` is set in the same tick, before playback starts. This
  is the one piece that **cannot** port as-is — `localStorage.getItem` returns
  instantly, `AsyncStorage.getItem` does not.

## Two gotchas, confirmed against current docs, not just the brief's warning

**1. The brief's warning is correct but understates it.** It frames this as a
UI-label problem ("will show 0:00 briefly"). It's actually a playback-ordering
problem: `useAudioPlayer(source)` **starts loading the source immediately on
creation**, and `expo-audio`'s `seekTo(seconds)` is itself `Promise<void>`, not
a synchronous property assignment like the web's `audio.currentTime = x`. That
means there are two async hops — the `AsyncStorage.getItem` read, then the
`seekTo` call — sitting between "player exists" and "player is actually at the
resumed position." If playback is allowed to start before both resolve, the
user hears/sees the episode start from 0:00 and then jump, not just glimpse a
misleading label. The fix is to gate `play()` (and ideally hide the transport
controls) behind a `resumeReady` flag that only flips once *both* the stored
position has been read and `seekTo` has resolved — read the position before
or in parallel with creating the player, never after.

**2. `setPlaybackRate(rate)` is synchronous** (returns `void`, confirmed
against the SDK docs) — unlike `seekTo`, there's no ordering hazard for speed.
It can be applied the moment the player exists and the stored rate has been
read; no gating needed there.

## Package choice

`@react-native-async-storage/async-storage`, installed with
`npx expo install @react-native-async-storage/async-storage` (lets Expo pick
the version matched to SDK 57 / RN 0.86, rather than pinning by hand).

- **Expo SDK 57 pins this to 2.2.0, not v3** — `expo install` resolved
  `"@react-native-async-storage/async-storage": "2.2.0"`. Two consequences,
  both of which *simplify* the plan rather than complicate it:
  - The v3-only `createAsyncStorage('name')` instance API does not exist here.
    The default singleton export (`AsyncStorage.getItem`) is the only API, so
    "use the legacy export" stops being a judgement call and becomes the only
    option — which is what this plan wanted anyway, to mirror the web app's
    two flat key names one-for-one.
  - The config-plugin question is moot. The plugin
    (`@react-native-async-storage/expo-with-async-storage`) addressed an
    *Android* Maven Central artifact; on iOS the module comes in through normal
    CocoaPods autolinking. Verified: no `app.json` plugin entry was needed and
    the pod is present in the generated project.
- **Still a native module** — same consequence as `expo-audio` in Spike 1:
  Expo Go can't load it, and it only exists after a `prebuild` + `pod install`
  + Xcode build. Reuse the dev-client workflow Spike 1 already proved out.
- Library minimum is RN 0.76; this project is on 0.86.2.

## What to build

In `spikes/audio-spike/App.tsx` (or a small sibling module it imports),
extending the existing per-source player:

```ts
import AsyncStorage from '@react-native-async-storage/async-storage';

const POSITIONS_KEY = 'spike:positions';
const SPEED_KEY = 'spike:speed';

async function readPositions(): Promise<Record<string, number>> {
  try {
    const raw = await AsyncStorage.getItem(POSITIONS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};                         // unreadable is the same as unknown
  }
}

async function rememberPosition(key: string, seconds: number) {
  const positions = await readPositions();
  positions[key] = seconds;
  try {
    await AsyncStorage.setItem(POSITIONS_KEY, JSON.stringify(positions));
  } catch {
    /* a full quota is not worth interrupting playback for */
  }
}

async function readSpeed(): Promise<number> {
  const raw = await AsyncStorage.getItem(SPEED_KEY);
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n > 0 ? n : 1;
}

async function writeSpeed(rate: number) {
  await AsyncStorage.setItem(SPEED_KEY, String(rate));
}
```

Wiring into the existing `App` component:

1. On source change, before/alongside creating the player for `source.id`:
   kick off `readPositions()` and `readSpeed()` in parallel
   (`Promise.all`), and set a `resumeReady = false` state until both resolve
   **and** the subsequent `player.seekTo(resume)` / `player.setPlaybackRate(rate)`
   have been applied.
2. While `!resumeReady`, disable the play button (or show a small spinner) —
   this is the concrete fix for gotcha #1, not just a cosmetic label.
3. Mirror the throttle from `frontend/app.js:361-372` using a ref, watching
   `status.currentTime` (from `useAudioPlayerStatus`, already polled reactively
   per Spike 1's code): write only when it has advanced more than 5 seconds
   past the last remembered value or gone backward.
4. Watch `status.playing` transition from `true` to `false` and write the
   position unconditionally at that point (mirrors the web's `pause` listener)
   — including when that transition is triggered by the **lock-screen** pause
   button, not just the in-app one.
5. When the speed selector (already scaffolded from Spike 1's row of buttons,
   or a simple new one) changes, call `player.setPlaybackRate(rate)`
   immediately and fire-and-forget `writeSpeed(rate)`.

## What "success" looks like

Split by what each runtime can actually settle — Spike 1 established that the
simulator is "useful for does it stream and seek, useless for the lock-screen
verdict", and the same line applies here.

**Settleable in the simulator — all confirmed 2026-08-15, iPhone 17 Pro
(iOS 26), streaming the real backend over the LAN:**

- [x] Playing a source, pausing at a position past 5 s, then **killing the app
      fully** and relaunching: playback resumes at roughly the paused position,
      not 0:00, and — the actual point of gotcha #1 — there is no visible snap
      from 0:00 to the resumed position; the play button stays disabled until
      the resume is already in place. Observed: paused at 1:04, stored
      `64.712903374`, relaunched straight to `1:04` with "fortgesetzt bei 1:04".
- [x] Switching the speed control, then killing and relaunching: the new
      speed is still applied on the next play, not reset to 1×. Observed:
      `speed=1.5` survived the kill and was audible in the clock's rate.
- [x] Corrupting the stored JSON via the "Kaputt machen" button and relaunching
      degrades to "no remembered position" rather than crashing.
- [x] Positions are stored per episode: switching to the second episode showed
      `0:00` and "nichts gespeichert" while the first kept its 1:04.

**Only settleable on the physical device — confirmed by the owner on the
iPhone, 2026-08-15:**

- [x] Pausing from the **lock screen**, then locking the phone and waiting
      (not just a quick tap) before reopening the app: the position written at
      that pause survived — i.e. the async write wasn't silently dropped by
      iOS suspending the process shortly after backgrounding. This is the one
      check that can't be reasoned about from the JS alone, and the simulator's
      Now Playing card is a stub, so it could not stand in.

      **This is the result that makes the design safe.** The write on pause is
      a fire-and-forget promise; had iOS suspended the app before it landed,
      every lock-screen pause would have lost the listener's place — the most
      common way this app will actually be paused. It does land.

## Findings

**The approach works.** A faithful port of the web app's position/speed logic
onto `AsyncStorage` resumes correctly, persists speed, keeps positions per
episode, and degrades rather than crashing on unreadable data. Nothing here
argues for a different storage library.

**The one thing this spike found that the brief did not predict: the async read
window is a *write* hazard, not just a display one.**

The brief (and this plan's first draft) framed the promise-vs-synchronous
difference as a resume-ordering problem — gate playback until the stored
position has been read and applied. That is real, and the gate works. But
there is a second, nastier consequence in the same window: **the throttled
position writer must also be gated.** Before the resume lands, the player
legitimately reports `currentTime = 0`, and an ungated writer fires during
that window and overwrites the stored position with `0` — destroying the very
value about to be restored. The web app cannot hit this, because its read
completes in the same tick the source is set.

In the spike this is the `if (!resumeReady) return;` guard at the top of both
write effects. Whoever builds the real player screen must carry it across; it
is a one-line omission that silently erases listening progress and would
present as "resume just doesn't work sometimes."

**Smaller findings:**

- **Two keys, not one blob, has a real payoff.** Corrupting `positions` lost
  positions but left `speed` intact, because they are separate keys. Merging
  them into one settings object would make any single parse failure take both.
- **`seekTo` is genuinely async and `setPlaybackRate` genuinely is not** —
  confirmed in practice, not just in the docs. Speed can be applied the moment
  the rate is known; position cannot.
- **Expo SDK 57 gives you AsyncStorage 2.2.0, not v3** (see Package choice
  above). The v3 `createAsyncStorage` API simply is not there, and no config
  plugin was needed — the `RNCAsyncStorage` pod autolinked and built clean.
- **`pod install` fails on this machine without a UTF-8 locale.** With `LANG`
  unset and `LC_CTYPE=C`, CocoaPods 1.17 on Ruby 4.0 dies with
  `Unicode Normalization not appropriate for ASCII-8BIT
  (Encoding::CompatibilityError)` before reading the Podfile. Prefixing
  `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8` fixes it. This will bite again on the
  real app's first prebuild, and the error names nothing relevant.

**Two observations that were flagged for the device run, and how they came out:**

- The system log showed `Setting nowPlayingInfo artwork` firing repeatedly —
  on load, and again on playback-state changes — even though
  `setActiveForLockScreen` is called exactly once per loaded source, suggesting
  `expo-audio` re-pushes artwork internally. That is the pattern behind
  [expo#44496](https://github.com/expo/expo/issues/44496), which Spike 1
  identified as a crash risk. **Nothing crashed, on simulator or device.** So
  the risk is not disproved but is not triggered by this usage either; the real
  app should still avoid deliberately re-pushing artwork (e.g. per chapter),
  which was Spike 1's original advice.
- A LogBox warning banner ("Open debugger to view warnings") appeared once
  during the first simulator run, did not recur after relaunch, and produced no
  entry in the Metro output or the device syslog. **It remains unidentified**
  and did not reappear on the device — noted rather than explained.

## Where the spike app lives

`spikes/storage-spike/` — gitignored, throwaway, same as Spike 1's was.
Built and run against the real backend at `http://192.168.0.86:8000`; that
address is hardcoded in `App.tsx` and changes with the network. To take it to
the phone for the remaining check, open
`spikes/storage-spike/ios/storagespike.xcworkspace` in Xcode, pick the iPhone,
Run — the same dev-client route Spike 1 used, and for the same reason (Expo Go
cannot load either native module).

Delete the directory once the lock-screen check above is answered.

## Known before the spike started

- Spike 1's app had already been deleted, so this spike scaffolded its own
  minimal Expo project rather than extending one.
- Expo's docs move fast for SDK 57 — the API facts here (`seekTo` returning a
  promise, `setPlaybackRate` not) were checked against the versioned SDK docs
  rather than assumed, then confirmed on the simulator.
- No test runner exists in the spike project and none was added — verification
  is the hand-checked list above, same as Spike 1.
