// One player for the whole app. Mounted once in app/_layout.tsx; every screen
// reads it through usePlayer(). It must never be recreated on navigation —
// that is what stops playback mid-episode.

import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';   // or useSyncExternalStore if you prefer no dep
import { api, type Episode } from './api';

const POSITIONS = 'url-zu-podcast:positions';
const SPEED = 'url-zu-podcast:speed';

let player: AudioPlayer | null = null;

/**
 * Call once at startup. Without this, audio dies when the screen locks.
 *
 * All three fields are load-bearing, and the third is the treacherous one:
 * without `doNotMix` the audio keeps playing but iOS never binds the lock
 * screen to us, which reads exactly like "the library cannot do this".
 * Verified on a physical iPhone; see the README's spike section.
 */
export async function initAudio() {
  await setAudioModeAsync({
    playsInSilentMode: true,
    shouldPlayInBackground: true,   // + the expo-audio plugin, see app.json note
    interruptionMode: 'doNotMix',
  });
}

type State = {
  episode: Episode | null;
  playing: boolean;
  position: number;
  speed: number;
  load: (e: Episode) => Promise<void>;
  toggle: () => void;
  seekTo: (seconds: number) => void;
  skip: (delta: number) => void;
  setSpeed: (rate: number) => void;
};

export const usePlayer = create<State>((set, get) => ({
  episode: null, playing: false, position: 0, speed: 1,

  async load(episode) {
    const resume = await readPosition(episode.key);
    player?.remove();
    // episode.key, not an audio_id: the record has no such field — the MP3 is
    // filed under the same store key. See the note on Episode in lib/api.ts.
    player = createAudioPlayer({ uri: api.audioUrl(episode.key) });
    player.playbackRate = get().speed;
    if (resume > 0) player.seekTo(resume);

    // The lock screen. expo-audio DOES have this since SDK 55
    // (`setActiveForLockScreen`), confirmed working on a real iPhone against
    // this backend — no react-native-track-player, no native module needed.
    //
    // Called once per loaded episode and never in the status listener:
    // repeatedly pushing remote artwork at the lock screen is an open crash on
    // iOS, https://github.com/expo/expo/issues/44496. If a chapter title should
    // appear up there, use updateLockScreenMetadata() on chapter *change* only,
    // and leave artworkUrl alone.
    player.setActiveForLockScreen(
      true,
      {
        title: episode.title,
        artist: episode.host,
        // TODO: episodes carry no image. Decide what belongs here — nothing,
        // the article site's favicon, or a generated cover.
        // artworkUrl: …,
      },
      { showSeekBackward: true, showSeekForward: true, isLiveStream: false },
    );

    player.addListener('playbackStatusUpdate', (s) => {
      set({ playing: s.playing, position: s.currentTime });
      // Position is remembered per device, as in the web app: a laptop and a
      // phone are allowed to disagree about what you have already heard.
      writePosition(episode.key, s.currentTime);
    });
    set({ episode, position: resume });
    player.play();
  },

  toggle() { const p = player; if (!p) return; p.playing ? p.pause() : p.play(); },
  seekTo(seconds) { player?.seekTo(seconds); },
  skip(delta) { const p = player; if (p) p.seekTo(Math.max(0, p.currentTime + delta)); },
  setSpeed(rate) { if (player) player.playbackRate = rate; set({ speed: rate }); AsyncStorage.setItem(SPEED, String(rate)); },
}));

async function readPosition(key: string) {
  const raw = await AsyncStorage.getItem(POSITIONS);
  return raw ? (JSON.parse(raw)[key] ?? 0) : 0;
}

let writeTimer: ReturnType<typeof setTimeout> | null = null;
function writePosition(key: string, seconds: number) {
  if (writeTimer) return;                       // at most once every 5 s
  writeTimer = setTimeout(async () => {
    writeTimer = null;
    const raw = await AsyncStorage.getItem(POSITIONS);
    const all = raw ? JSON.parse(raw) : {};
    all[key] = seconds;
    AsyncStorage.setItem(POSITIONS, JSON.stringify(all));
  }, 5000);
}

export const clock = (s: number) => {
  const m = Math.floor(s / 60), r = Math.floor(s % 60);
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
};

export const euro = (n: number) =>
  new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(n);
