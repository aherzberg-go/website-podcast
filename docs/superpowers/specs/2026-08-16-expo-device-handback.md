# Hand-back: the Expo app on your iPhone

2026-08-16 · Wave 5 of `docs/superpowers/plans/2026-08-15-expo-mobile-port.md` ·
for the owner

The app is built and behaves like the mobile web app: every job-card state,
the library with its filters and progress bars, the player with chapters,
scrubbing and speed, the remembered positions and preferences, and the money
gate were all verified on the simulator — including every path that declines
to spend. What the simulator cannot prove is the lock screen: it has no Now
Playing card at all (Spike 1's finding), so "does audio survive the screen
locking, and can I control it from there" is exactly the part only your
physical iPhone can answer. That, plus one deliberately paid run, is this
checklist.

## Setup

Follow "Run on a real iPhone" in `expo-app/README.md`. In short:

1. Create `expo-app/.env` containing
   `EXPO_PUBLIC_API_BASE=http://<the laptop's LAN IP>:8000` — before building.
2. Start the backend reachable from the network:
   `uv run uvicorn backend.main:app --port 8000 --host 0.0.0.0` (repo root).
3. Plug the phone in, then from `expo-app/`:
   `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 npx expo run:ios --device`.

Phone and laptop must be on the same Wi-Fi. Do not use Expo Go for any of
this — it silently disables exactly the things being tested.

## The checklist

- [ ] **Lock screen.** Play an episode, lock the phone. Audio keeps playing.
  The lock-screen card shows the episode's title, the article's site as the
  artist line (e.g. `martinfowler.com`), and the app's own cover picture.
  Play/pause and the seek bar there actually work. Pause on the lock screen,
  unlock, open the app: the player shows the pause.
- [ ] **Background survival.** Play, switch to other apps for a few minutes.
  The audio continues the whole time.
- [ ] **Kill and relaunch.** Mid-episode, swipe the app away entirely, then
  relaunch. The episode resumes where it was (within about 5 seconds —
  positions are saved in 5-second steps) and at the speed you had set.
- [ ] **The one paid run — ~0,10–0,25 €, your decision.** On Aufnehmen, paste
  a *fresh* article URL (one never synthesized before) and press `Start`.
  The price sheet appears — `Rund … € synthetisieren?` with the real amount.
  Press `Synthetisieren`, watch the chunk strip fill, then `Anhören` and play
  the result. This is the only step the simulator could not exercise for
  free: every decline path (`Abbrechen`) was already verified without
  spending anything.
- [ ] **Offline.** Turn on airplane mode and submit any URL. You get the
  offline card — tag `Server nicht erreichbar`, the English line
  `Server not reachable. Is it still running?` and the German hint under it —
  not a crash and not an endless spinner.

## Afterwards

Report back anything that differs from the expected outcomes above, however
small — a missing cover, a seek that snaps back, a resume at 0:00 — each of
those has a known likely cause and is fixable. Once this checklist passes,
`CLAUDE.md`'s project status gets updated to say the native app is verified
on a device, with a pointer to the port plan and this file.
