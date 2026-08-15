# Spike 1 — background audio + lock-screen controls (Expo)

Answers one question and no others: **does `expo-audio` really give us
background playback and working lock-screen controls on a physical iPhone,
streaming from a URL?** That assumption is the whole reason Expo was chosen over
a PWA (see `../specs/2026-08-15-expo-mobile-transition-brief.md`), so it gets
tested before any screen is built on top of it.

The app lives in `spikes/audio-spike/` and is **gitignored** — throwaway, delete
it once the findings below are filled in.

## What was built

One screen: a source toggle, play/pause, a clock, −15 s / +30 s, and a status
line. Expo SDK 57, `expo-audio`, no navigation, no state library, no tests.

**Two sources, switchable on the phone without a rebuild:**

1. **Öffentlich (HTTPS)** — `soundhelix.com/…/SoundHelix-Song-1.mp3`, ~6 min.
   No local network, no firewall, no ATS exception involved.
2. **Mein Mac (Backend)** — `http://192.168.0.86:8000/audio/e47f89cbfe5da04d`,
   the real *Circuit Breaker* episode, 9 min, out of this repo's
   `backend/episodes/`.

Splitting it this way keeps the failure legible: if 1 works and 2 doesn't, the
problem is the Mac, the Wi-Fi or the backend — not Expo. `192.168.0.86` is
hardcoded in `App.tsx` and changes with the network.

## Three settings that are load-bearing

- `interruptionMode: 'doNotMix'` — **without it the audio plays but the lock
  screen never appears.** Documented, and the single easiest way to conclude
  "Expo can't do this" when the truth is a one-line config miss.
- `shouldPlayInBackground: true` plus the `expo-audio` config plugin with
  `enableBackgroundPlayback: true`, which is what puts `UIBackgroundModes:
  audio` into `Info.plist` (verified present in the generated project).
- Artwork is set **once** per source and never re-pushed. Repeatedly updating
  lock-screen artwork from a remote URL is an open crash in `expo-audio` on iOS
  ([expo#44496](https://github.com/expo/expo/issues/44496)). A real player that
  refreshes metadata per chapter would walk straight into it.

## How to run it

```bash
uv run uvicorn backend.main:app --host 0.0.0.0 --port 8000
```

Phone on the same Wi-Fi as the Mac. Then open
`spikes/audio-spike/ios/audiospike.xcworkspace` in Xcode, pick the iPhone, Run.
Xcode rather than `npx expo run:ios` on purpose: it gives a live device log.

**Not Expo Go** — its fixed sandbox ignores this app's native config, so
background audio silently does nothing there and the spike would report a false
negative. **Not the simulator** for the verdict — iOS background and
power-management behaviour on real hardware is the thing being tested.

## The checklist — all of these by hand, on the phone

- [ ] Playback continues when the screen locks.
- [ ] The lock screen shows title, artist and artwork, with working play/pause.
- [ ] Scrubbing/seeking from the lock screen actually moves the position.
- [ ] Pausing from the lock screen shows as paused when the app is reopened.
- [ ] Playback survives a long backgrounding, not just a quick lock.
- [ ] All of the above with source 2 (this project's own backend), not just 1 —
      AVPlayer is fussier about Range requests than a browser, and the backend
      has only ever been tested against browsers.

## Verdict: passed, 2026-08-15

**The whole checklist was confirmed by hand on the owner's iPhone.** Playback
survives locking and long backgrounding, the lock screen shows title, artist and
artwork with working play/pause and seek, and a pause from the lock screen is
reflected in the app when it is reopened — against this project's own backend,
not just a public URL.

So the assumption Expo was chosen on holds: `expo-audio` gives us background
playback and lock-screen controls, with no friction worth designing around.
Nothing about the mobile app's architecture has to bend to accommodate it, and
`react-native-track-player` stays unneeded.

The two settings that carry this are `interruptionMode: 'doNotMix'` and the
`enableBackgroundPlayback` plugin flag; both must survive into the real app.
Artwork is still set once and never re-pushed — see the crash note above.

## Simulator run, earlier the same day

Everything that does not need real hardware has been checked and passed.

- **The public HTTPS source plays.** Duration read correctly (6:12), clock runs.
- **This project's backend plays, over plain HTTP, from the LAN address.**
  Duration 9:04, matching the stored record. The ATS exception in `app.json` is
  what makes that possible; without it the request is refused outright.
- **Seeking works against our own backend.** `+30 s` jumped 0:09 → 0:39, and
  uvicorn logged three `206 Partial Content` responses — AVPlayer's Range
  requests, answered correctly. This was the one genuinely uncertain thing about
  the backend: it had only ever been exercised by browsers, which are less
  fussy.
- **Playback continued while the simulator was locked**, 0:39 → 1:54 across a
  lock/unlock cycle. `UIBackgroundModes: audio` is doing its job.

**Not answered, and only the phone can answer it:** whether the lock screen
actually *shows* title, artwork and working controls. The simulator's lock
screen showed no Now Playing card and its Control Center is a stub, which proves
nothing either way — this is exactly the behaviour the brief said not to trust a
simulator for. Everything upstream of it works, so if the card fails to appear
on the phone, suspect the metadata call, not the audio.

Left running for the device test: `uvicorn` on `0.0.0.0:8000`.

## Known before the spike started

- **Episodes have no artwork.** The stored record has title, host, duration and
  chapters — no image. The spike uses a placeholder purely to prove the slot
  renders. What a real episode should show on a lock screen (nothing, the site's
  favicon, a generated cover) is still an open product decision.
- **Xcode's iOS platform component had to be downloaded** (8.5 GB,
  `xcodebuild -downloadPlatform iOS`) before anything could build at all —
  neither the phone nor any simulator was an eligible target without it.
- The backend answers Range requests correctly (`206 Partial Content`,
  `accept-ranges: bytes`), confirmed by hand before the spike ran.
