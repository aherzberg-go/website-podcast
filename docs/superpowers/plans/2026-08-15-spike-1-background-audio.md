# Spike 1 — background audio + lock-screen controls (Expo) — **passed, closed**

Answered one question and no others: **does `expo-audio` really give us
background playback and working lock-screen controls on a physical iPhone,
streaming from a URL?** That assumption is the whole reason Expo was chosen over
a PWA (see `../specs/2026-08-15-expo-mobile-transition-brief.md`), so it was
tested before any screen was built on top of it.

**It does.** Confirmed by hand on the owner's iPhone on 2026-08-15: playback
survives locking and long backgrounding, the lock screen shows title, artist and
artwork with working play/pause and seek, and a pause from the lock screen is
reflected in the app when it is reopened — against this project's own backend,
not just a public URL.

Consequences: nothing in the mobile app's architecture has to bend to
accommodate audio, and `react-native-track-player` — the heavier fallback, with
its own background service to register — stays unneeded.

The throwaway app has been deleted. Everything worth keeping is below.

## What has to survive into the real app

Three details carry the result. Lose any of them and background audio breaks in
a way that reads as a library limitation rather than a config miss.

**1. The config plugin** — this is what puts `UIBackgroundModes: audio` into
`Info.plist`; verified present in the generated project.

```json
"plugins": [["expo-audio", { "enableBackgroundPlayback": true }]]
```

**2. The audio mode, set once at startup.** Without `shouldPlayInBackground` the
audio stops on lock. Without `interruptionMode: 'doNotMix'` the audio keeps
playing but **iOS never binds the lock screen to us** — the single easiest way
to conclude "Expo can't do this" when the truth is one line.

```ts
setAudioModeAsync({
  playsInSilentMode: true,
  shouldPlayInBackground: true,
  interruptionMode: 'doNotMix',
});
```

**3. Claiming the lock screen, once per loaded episode** — never in a loop.
Repeatedly pushing remote artwork at the lock screen is an open crash
(`EXC_BAD_ACCESS`) in `expo-audio` on iOS,
[expo#44496](https://github.com/expo/expo/issues/44496). A player that refreshes
metadata per chapter would walk straight into it.

```ts
player.setActiveForLockScreen(
  true,
  { title, artist, artworkUrl },
  { showSeekBackward: true, showSeekForward: true, isLiveStream: false },
);
```

Also worth carrying: **do not set `downloadFirst: true`** on the player. It
buffers the whole file before playing, which for a 9-minute episode trades a
prompt start for a long wait, and hides streaming problems rather than surfacing
them.

## What else the spike established

- **This project's `/audio/{key}` endpoint feeds AVPlayer correctly.** Seeking
  produced `206 Partial Content` responses in the uvicorn access log. The
  endpoint had only ever been exercised by browsers, which are less fussy about
  Range requests than iOS is. No backend change needed.
- **A native app can reach the local backend over plain HTTP**, but only with an
  ATS exception — iOS refuses cleartext otherwise:

  ```json
  "infoPlist": {
    "NSAppTransportSecurity": { "NSAllowsLocalNetworking": true },
    "NSLocalNetworkUsageDescription": "…"
  }
  ```

  This matters only for talking to a Mac on the LAN during development. The
  deployed backend is HTTPS and needs none of it.
- **Xcode 26.6 was missing its iOS platform component entirely** and could build
  for neither the phone nor any simulator until `xcodebuild -downloadPlatform
  iOS` fetched 8.5 GB. Now installed; a fresh machine will need it again.
- **Expo Go cannot test this.** Its fixed sandbox ignores the app's native
  config, so background audio silently does nothing there — a false negative.
  A dev-client build (Xcode, or `npx expo run:ios --device`) is required.
- **The simulator cannot settle it either.** It kept playing while locked, but
  showed no Now Playing card and its Control Center is a stub. Useful for
  "does it stream and seek", useless for the lock-screen verdict.

## Still open, and now a product decision

**Episodes have no artwork.** The stored record has title, host, duration and
chapters — no image. The spike used a placeholder purely to prove the slot
renders. What a real episode should show on a lock screen — nothing, the article
site's favicon, a generated cover — is unanswered and belongs to the owner.

## The checklist, all confirmed on the phone

- [x] Playback continues when the screen locks.
- [x] The lock screen shows title, artist and artwork, with working play/pause.
- [x] Scrubbing/seeking from the lock screen actually moves the position.
- [x] Pausing from the lock screen shows as paused when the app is reopened.
- [x] Playback survives a long backgrounding, not just a quick lock.
- [x] All of the above against this project's own backend, not only a public URL.
