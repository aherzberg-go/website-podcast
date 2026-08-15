// How far you got in each episode — per device, like the web app (a laptop
// and a phone are allowed to disagree about what you have already heard).
//
// Memory is the truth, AsyncStorage follows: on the web, localStorage is
// synchronous, so reading a position could never race the player. Here the
// read is a promise, so the map lives in this store and every read
// (positionOf) is synchronous against memory; hydrate() fills it once at
// startup and writes trail behind, fire-and-forget.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

// The web's own key and shape (frontend/app.js:221): one JSON object
// mapping episode key → seconds.
const POSITIONS_KEY = 'url-zu-podcast:positions';

type PositionsState = {
  map: Record<string, number>;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  remember: (key: string, seconds: number) => void;
  forget: (key: string) => void;
};

// Single-flight guard: load() and initAudio() may both call hydrate before
// the first read resolves, and they must share one read rather than letting
// a second resolve later and clobber positions remembered in between. The
// three parts are each load-bearing: the hydrated early-return ends the
// story for normal runs, the shared promise covers concurrent callers, and
// the .finally reset is what lets a test (or a future reset path) re-hydrate
// after setState({hydrated: false}).
let hydration: Promise<void> | null = null;

export const usePositions = create<PositionsState>()((set, get) => ({
  map: {},
  hydrated: false,

  hydrate() {
    if (get().hydrated) return Promise.resolve();
    if (!hydration) {
      hydration = (async () => {
        let map: Record<string, number> = {};
        try {
          const raw = await AsyncStorage.getItem(POSITIONS_KEY);
          const parsed = raw ? JSON.parse(raw) : null;
          if (parsed && typeof parsed === 'object') map = parsed;
        } catch {
          // Unreadable is the same as unknown (web readPositions, app.js:236).
        }
        // Memory is the truth: anything remembered while this read was in
        // flight beats what the disk said.
        set({ map: { ...map, ...get().map }, hydrated: true });
      })().finally(() => { hydration = null; });
    }
    return hydration;
  },

  remember(key, seconds) {
    const map = { ...get().map, [key]: seconds };
    set({ map });   // synchronously — the next positionOf() already sees it
    persist(map);
  },

  forget(key) {
    const map = { ...get().map };
    delete map[key];
    set({ map });
    persist(map);
  },
}));

function persist(map: Record<string, number>) {
  AsyncStorage.setItem(POSITIONS_KEY, JSON.stringify(map)).catch(() => {
    // A full quota is not worth interrupting playback for.
  });
}

/** 0 unless a number is actually stored — mirrors web positionOf (app.js:247). */
export function positionOf(key: string): number {
  const seconds = usePositions.getState().map[key];
  return typeof seconds === 'number' ? seconds : 0;
}
