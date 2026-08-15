# URL zu Podcast — Expo scaffold

A starting point for the app designed in `Podcast App.dc.html`. It is a
handoff, not a finished app: the screens render, the API layer is real, the
gaps are marked `TODO`.

## Start

```bash
npx create-expo-app@latest url-zu-podcast --template tabs
cd url-zu-podcast
npx expo install expo-audio expo-clipboard expo-router react-native-gesture-handler react-native-reanimated @react-native-async-storage/async-storage
```

Then copy the files from this folder over the generated project, keeping the
paths, and set `EXPO_PUBLIC_API_BASE` in `.env`:

> **Rename two folders on the way in.** Expo Router needs the characters this
> project's filesystem would not keep:
> `app/-tabs-/` → `app/(tabs)/` and `app/folge/-key-.tsx` → `app/folge/[key].tsx`.

```
EXPO_PUBLIC_API_BASE=http://192.168.1.20:8000
```

Not `localhost` — that is the phone, not your laptop. Use the laptop's LAN
address while developing, the Cloud Run URL later.

## Files

```
theme.ts                      colors, spacing, radii, type — mirrors frontend/styles.css
lib/api.ts                    every backend route, typed
lib/player.ts                 one audio player for the whole app, background capable
lib/prefs.ts                  voice / language / persona, persisted
app/_layout.tsx               fonts, stacks, the modal routes
app/(tabs)/_layout.tsx        the three tabs
app/(tabs)/index.tsx          Bibliothek
app/(tabs)/aufnehmen.tsx      URL entry, job card, states
app/(tabs)/einstellungen.tsx  Nutzung + Voreinstellungen + Konto
app/folge/[key].tsx           Folge (player)
components/EpisodeRow.tsx     library row, swipe to delete
components/MiniPlayer.tsx     the docked pill
components/Sheet.tsx          bottom sheet used by prefs and the cost gate
components/CostSheet.tsx      the approval gate
```

## Two things to get right first

**Background playback.** Do not hand-write the native keys. Add the config
plugin and let it place them on both platforms:

```json
"plugins": [["expo-audio", { "enableBackgroundPlayback": true }]]
```

That is what puts `UIBackgroundModes: ["audio"]` into `Info.plist` and declares
Android's playback service — writing `UIBackgroundModes` by hand covers iOS and
silently leaves Android to stop after about three minutes. On top of it,
`setAudioModeAsync` must run once at startup (`initAudio()` in `lib/player.ts`).
Without both, audio stops the moment the screen locks — which is the reason this
app exists.

**The lock screen works — don't replace the library to get it.** Verified by
hand on a real iPhone, not assumed; the details are under *What Spike 1 already
settled* below.

**The cost gate.** `POST /process` with `confirm: true` parks the job before
anything is paid for; `POST /confirm/{job_id}` releases it. Never send
`confirm: false` from a screen the user did not see a price on.

## What Spike 1 already settled (2026-08-15)

Before this scaffold existed, a throwaway Expo app (SDK 57, one screen, deleted
afterwards) was built and tested by hand on the owner's iPhone, to prove the one
assumption the whole mobile plan rests on: that a native app can do what a
browser tab on iOS cannot. This section is the entire surviving record — treat
it as findings, not as background reading.

**Proven on a physical iPhone, streaming from this backend:** playback survives
locking and long backgrounding; the lock screen shows title, artist and artwork
with working play/pause and seek; a pause from the lock screen is reflected in
the app when reopened.

**So `expo-audio` alone is enough.** `react-native-track-player` was the
considered fallback and is not needed. Any TODO or comment claiming expo-audio
lacks a now-playing API predates SDK 55 and is wrong — `setActiveForLockScreen`
is the API, and `lib/player.ts` already calls it.

**Four traps, each of which costs an afternoon:**

1. **`interruptionMode: 'doNotMix'`.** Without it audio plays but the lock
   screen never appears. Nothing errors. It reads as a library limitation.
2. **Artwork once, never in a loop.** Repeatedly pushing remote artwork at the
   lock screen is an open iOS crash,
   [expo#44496](https://github.com/expo/expo/issues/44496).
3. **`EXPO_PUBLIC_API_BASE` over plain `http://` needs an ATS exception**, or
   iOS refuses the request outright and you get a bare "network request
   failed" that looks like the backend is down:

   ```json
   "ios": { "infoPlist": {
     "NSAppTransportSecurity": { "NSAllowsLocalNetworking": true },
     "NSLocalNetworkUsageDescription": "…"
   }}
   ```

   Development only. The deployed Cloud Run URL is HTTPS and needs none of it.
4. **Expo Go cannot test any of this.** Its fixed sandbox ignores this app's
   native config, so background audio silently does nothing there — a false
   negative. Build a dev client: `npx expo prebuild` then Xcode, or
   `npx expo run:ios --device`. The simulator is fine for streaming and seeking
   but proves nothing about the lock screen.

**Also confirmed:** the backend's `/audio/{key}` answers AVPlayer's Range
requests correctly (`206 Partial Content`), so seeking works with no backend
change. It had only ever been exercised by browsers before.

**Still open, and the owner's call:** episodes carry no artwork — the record has
title, host, duration and chapters, no image. `lib/player.ts` leaves
`artworkUrl` commented out. Nothing, the article site's favicon, or a generated
cover are the options.

## Fonts

Caprasimo (headings) and Figtree (body) are the same two files the web app
self-hosts — copy them from `frontend/fonts/` into `assets/fonts/`.
