// One player for the whole app. Mounted once in app/_layout.tsx; every screen
// reads it through usePlayer(). It must never be recreated on navigation —
// that is what stops playback mid-episode.
//
// Logic mirrors the web player (frontend/app.js:289-372) with one addition
// the web never needed: `resumeReady`. On the web, localStorage reads are
// synchronous, so startEpisode can seek before anything else happens. Here
// the stored position arrives via a promise, and while it is in flight the
// native player honestly reports currentTime = 0 — so the position WRITERS
// are gated on resumeReady, not just the resume itself (CLAUDE.md rule from
// Spike 2). An ungated writer would save that 0 over the position it is
// about to restore, silently erasing how far the listener got.

import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { api, type Episode } from './api';
import { coverUrl } from './cover';
import { positionOf, usePositions } from './positions';

const SPEED_KEY = 'url-zu-podcast:speed';

// The web's exact list (frontend/app.js:269-274).
export const SPEEDS = [1, 1.25, 1.5, 2] as const;

let player: AudioPlayer | null = null;

// Every load() bumps this and re-checks it after each await. Two quick taps
// on different episodes otherwise interleave across the awaited seek — the
// first load's continuation would attach its listener (closing over episode
// A's key) to episode B's player and file B's positions under A's key.
// stop() bumps it too, so an in-flight load dies instead of crashing on the
// nulled player.
let loadSeq = 0;

// One module-level number shared across episodes, never reset by a load —
// exactly like the web's `lastRemembered` (frontend/app.js:361). Writes
// always store the CURRENT playback time at write time; a delay timer that
// persists a stale captured value is the old implementation's bug.
let lastRemembered = 0;

/**
 * Call once at startup. Without this, audio dies when the screen locks.
 *
 * Spike-proven verbatim — all three fields are load-bearing, and the third
 * is the treacherous one: without `doNotMix` the audio keeps playing but iOS
 * never binds the lock screen to us, which reads exactly like "the library
 * cannot do this".
 */
export async function initAudio(): Promise<void> {
  await setAudioModeAsync({
    playsInSilentMode: true,
    shouldPlayInBackground: true,   // + the expo-audio plugin, see app.json
    interruptionMode: 'doNotMix',
  });

  // Start reading stored positions now so the first load() usually finds
  // them already in memory. load() awaits hydration itself either way.
  usePositions.getState().hydrate();

  // Restore the playback speed. Number(null) is 0, Number('garbage') is NaN;
  // both fall through the guard to the web's default of 1.
  try {
    const raw = await AsyncStorage.getItem(SPEED_KEY);
    const n = Number(raw);
    usePlayer.setState({ speed: Number.isFinite(n) && n > 0 ? n : 1 });
  } catch {
    // Unreadable speed is the default speed.
  }
}

type PlayerState = {
  episode: Episode | null;
  playing: boolean;
  position: number;
  speed: number;
  /** False while a load is restoring the stored position. Gates the position
   *  writers AND the transport (screens disable controls until it flips). */
  resumeReady: boolean;
  load: (episode: Episode, startAt?: number) => Promise<void>;
  toggle: () => void;
  seekTo: (seconds: number) => void;
  setSpeed: (rate: number) => void;
  stop: () => void;
};

export const usePlayer = create<PlayerState>()((set, get) => ({
  episode: null, playing: false, position: 0, speed: 1, resumeReady: false,

  async load(episode, startAt) {
    const myLoad = ++loadSeq;

    // The episode is "loaded" from the first moment of the load. Screens key
    // their busy gate on (this episode && !resumeReady), and that must cover
    // the in-flight window too — otherwise a double-tap starts two loads.
    set({ episode, playing: false, resumeReady: false, position: startAt ?? positionOf(episode.key) });

    await usePositions.getState().hydrate();
    if (myLoad !== loadSeq) return;

    // An explicit start time (a chapter tap, a skip on a cold screen) is
    // clamped like any other seek — the web's startEpisode-then-seekTo does
    // the same. Only a STORED resume gets the finished-episode rule
    // (app.js:311): a position within 2 s of the end restarts at 0.
    const resume = positionOf(episode.key);
    const target = startAt !== undefined
      ? Math.min(Math.max(0, startAt), episode.duration)
      : resume > 0 && resume < episode.duration - 2 ? resume : 0;

    player?.remove();
    // episode.key, not an audio_id: the record has no such field — the MP3
    // is filed under the same store key (see the note on Episode in api.ts).
    // NEVER pass downloadFirst: it buffers the whole file before playing and
    // hides streaming problems rather than surfacing them.
    player = createAudioPlayer({ uri: api.audioUrl(episode.key) });
    // playbackRate is a read-only property on the native class — the setter
    // is the method (assigning throws "has only a getter" at runtime).
    player.setPlaybackRate(get().speed);

    // The lock screen — claimed ONCE per loaded episode and never in the
    // status listener: repeatedly pushing artwork at the lock screen is an
    // open EXC_BAD_ACCESS crash in expo-audio on iOS,
    // https://github.com/expo/expo/issues/44496.
    player.setActiveForLockScreen(
      true,
      { title: episode.title, artist: episode.host, artworkUrl: coverUrl() },
      { showSeekBackward: true, showSeekForward: true, isLiveStream: false },
    );

    if (target > 0) await player.seekTo(target);
    if (myLoad !== loadSeq) return;
    set({ position: target, resumeReady: true });

    const key = episode.key;
    player.addListener('playbackStatusUpdate', (s) => {
      // BOTH writers below are gated, not just the resume (CLAUDE.md rule):
      // before a resume lands, the player legitimately reports 0, and this
      // also silences a dying player's last events once a new load begins.
      if (!get().resumeReady) return;
      const wasPlaying = get().playing;
      set({ playing: s.playing, position: s.currentTime });

      // Throttled writer, the web's exact conditions (app.js:361-369):
      // moved forward MORE than 5 s since last remembered, or backward at all.
      if (s.currentTime - lastRemembered > 5 || s.currentTime < lastRemembered) {
        lastRemembered = s.currentTime;
        usePositions.getState().remember(key, s.currentTime);
      }

      // Unconditional write on pause (web app.js:370-372) — a pause pressed
      // on the lock screen arrives here as this transition, not a UI event.
      if (wasPlaying && !s.playing) usePositions.getState().remember(key, s.currentTime);
    });

    player.play();
  },

  toggle() {
    // Self-gated like the writers: poking the player mid-restore is the same
    // hazard whether it comes from a screen or the mini-player, and a screen
    // that forgets its disabled prop then degrades to cosmetics, not bugs.
    if (!get().resumeReady) return;
    const p = player;
    if (!p) return;
    // State follows via the status listener, like the web's play/pause events.
    p.playing ? p.pause() : p.play();
  },

  seekTo(seconds) {
    if (!get().resumeReady) return;
    // Clamp to [0, duration] like the web (app.js:325-331). Optimistic set:
    // the native seek is async and the next status event confirms it.
    const total = get().episode?.duration ?? 0;
    const target = Math.min(Math.max(0, seconds), total);
    player?.seekTo(target);
    set({ position: target });
  },

  setSpeed(rate) {
    // setPlaybackRate is synchronous (spike 2) — apply the moment it's known.
    player?.setPlaybackRate(rate);
    set({ speed: rate });
    AsyncStorage.setItem(SPEED_KEY, String(rate)).catch(() => {
      // A speed that fails to persist is still the speed until the app dies.
    });
  },

  stop() {
    loadSeq++;   // an in-flight load must die, not resume against null
    player?.remove();
    player = null;
    set({ episode: null, playing: false, position: 0, resumeReady: false });
  },
}));

/** True while a load for THIS episode is restoring — the shared busy gate for
 *  transports (folge, mini-player, library rows), so nobody hand-derives it. */
export const useTransportBusy = (key: string | undefined) =>
  usePlayer((s) => !!key && s.episode?.key === key && !s.resumeReady);

/** Where an episode stands: the live position if it is the loaded one, its
 *  remembered position otherwise (web playerTime, app.js:1721-1723) —
 *  reactive to both stores, so hydration and forget() propagate. */
export const useEpisodePosition = (key: string | undefined): number => {
  const live = usePlayer((s) => (key && s.episode?.key === key ? s.position : null));
  const stored = usePositions((s) => (key ? s.map[key] : undefined));
  return live ?? (typeof stored === 'number' ? stored : 0);
};
