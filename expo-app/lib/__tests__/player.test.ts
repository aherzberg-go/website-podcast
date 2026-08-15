// The player core: the resume gate, the write throttle, the pause write,
// speed restore, the lock screen claimed once per load. Mirrors the web
// player (frontend/app.js:289-372) plus the Spike-2 rule: the position
// WRITERS are gated on resumeReady, not just the resume.
//
// Each test re-imports the modules fresh (jest.resetModules) because the
// player module deliberately keeps module-level state — the native player
// handle and the shared `lastRemembered` throttle mark.

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import type { Episode } from '../api';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

jest.mock('../cover', () => ({ coverUrl: () => 'mock://cover' }));

// Fake expo-audio. Every created player is pushed onto mockPlayers so tests
// can reach its spies and fire its captured status listener by hand.
const mockPlayers: any[] = [];
let mockOnSeek: ((seconds: number) => void) | null = null;

jest.mock('expo-audio', () => ({
  setAudioModeAsync: jest.fn(async () => {}),
  createAudioPlayer: jest.fn((source: unknown) => {
    let rate = 1;
    const p: any = {
      source,
      playing: false,
      currentTime: 0,
      listeners: {} as Record<string, (s: any) => void>,
      play: jest.fn(() => { p.playing = true; }),
      pause: jest.fn(() => { p.playing = false; }),
      remove: jest.fn(),
      seekTo: jest.fn(async (seconds: number) => {
        p.currentTime = seconds;
        mockOnSeek?.(seconds);
      }),
      setPlaybackRate: jest.fn((r: number) => { rate = r; }),
      setActiveForLockScreen: jest.fn(),
      addListener: jest.fn((event: string, cb: (s: any) => void) => {
        p.listeners[event] = cb;
        return { remove: jest.fn() };
      }),
    };
    // Like the real native class: playbackRate is a getter only — assigning
    // to it throws at runtime, which is exactly the bug this mock once hid.
    Object.defineProperty(p, 'playbackRate', { get: () => rate });
    mockPlayers.push(p);
    return p;
  }),
}));

const POSITIONS_KEY = 'url-zu-podcast:positions';
const SPEED_KEY = 'url-zu-podcast:speed';
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const episode = (over: Partial<Episode> = {}): Episode => ({
  key: 'k1', url: 'https://example.org/a', host: 'example.org',
  title: 'Ein Artikel', created: '2026-08-15T10:00:00',
  voice: 'Iapetus', language: 'de', persona: 'voll',
  chars: 1000, words: 200, duration: 300, size_bytes: 1_000_000,
  cost_eur: 0.2, peaks: [], chunk_seconds: [], chapters: [],
  ...over,
});

let playerMod: typeof import('../player');
let positionsMod: typeof import('../positions');
let storage: typeof import('@react-native-async-storage/async-storage').default;
let audio: typeof import('expo-audio');

beforeEach(() => {
  jest.resetModules();
  mockPlayers.length = 0;
  mockOnSeek = null;
  // require, not import(): babel-preset-expo leaves dynamic import() native,
  // which jest's vm cannot run. require goes through the same fresh registry,
  // so these are the very instances the player module itself sees.
  audio = require('expo-audio');
  storage = require('@react-native-async-storage/async-storage');
  positionsMod = require('../positions');
  playerMod = require('../player');
});

const load = (e: Episode, startAt?: number) =>
  playerMod.usePlayer.getState().load(e, startAt);
const state = () => playerMod.usePlayer.getState();
const positionsMap = () => positionsMod.usePositions.getState().map;
const statusCb = (i = 0) => mockPlayers[i].listeners['playbackStatusUpdate'];

describe('load', () => {
  it('seeks to the stored position and only then flips resumeReady', async () => {
    await storage.setItem(POSITIONS_KEY, JSON.stringify({ k1: 60 }));
    let readyAtSeek: boolean | null = null;
    mockOnSeek = () => { readyAtSeek = state().resumeReady; };

    await load(episode());

    const p = mockPlayers[0];
    expect(p.seekTo).toHaveBeenCalledWith(60);
    expect(readyAtSeek).toBe(false);          // seek landed BEFORE resumeReady
    expect(state().resumeReady).toBe(true);
    expect(state().position).toBe(60);
    expect(p.play).toHaveBeenCalled();
    expect(p.source.uri).toContain('/audio/k1');
  });

  it('restarts a finished episode at 0 (stored position within 2 s of the end)', async () => {
    await storage.setItem(POSITIONS_KEY, JSON.stringify({ k1: 299 }));
    await load(episode());   // duration 300 → 299 is not < 298
    expect(mockPlayers[0].seekTo).not.toHaveBeenCalled();
    expect(state().position).toBe(0);
  });

  it('lets an explicit startAt beat the stored position', async () => {
    await storage.setItem(POSITIONS_KEY, JSON.stringify({ k1: 60 }));
    await load(episode(), 120);
    expect(mockPlayers[0].seekTo).toHaveBeenCalledWith(120);
    expect(state().position).toBe(120);
  });

  it('claims the lock screen exactly once per load, with title/artist/artwork', async () => {
    await load(episode());
    const p = mockPlayers[0];
    expect(p.setActiveForLockScreen).toHaveBeenCalledTimes(1);
    expect(p.setActiveForLockScreen).toHaveBeenCalledWith(
      true,
      { title: 'Ein Artikel', artist: 'example.org', artworkUrl: 'mock://cover' },
      { showSeekBackward: true, showSeekForward: true, isLiveStream: false },
    );

    // Status events must never re-claim it (expo#44496 artwork crash).
    statusCb()({ playing: true, currentTime: 6 });
    statusCb()({ playing: false, currentTime: 7 });
    expect(p.setActiveForLockScreen).toHaveBeenCalledTimes(1);

    // The next load tears the old player down and claims once on the new one.
    await load(episode({ key: 'k2', title: 'Noch einer' }));
    expect(p.remove).toHaveBeenCalled();
    expect(mockPlayers[1].setActiveForLockScreen).toHaveBeenCalledTimes(1);
  });

  it('applies the restored speed to the new player', async () => {
    await storage.setItem(SPEED_KEY, '1.5');
    await playerMod.initAudio();
    await load(episode());
    expect(mockPlayers[0].playbackRate).toBe(1.5);
  });
});

describe('the position writers', () => {
  it('write nothing while resumeReady is false (the gate)', async () => {
    await load(episode());
    playerMod.usePlayer.setState({ resumeReady: false });   // a load is restoring

    statusCb()({ playing: true, currentTime: 42 });

    expect(positionsMap()).toEqual({});      // neither writer fired
    expect(state().position).toBe(0);        // state untouched too
    expect(state().playing).toBe(false);
  });

  it('throttle: >5 s forward writes, 2 s forward does not, backward always writes', async () => {
    await load(episode());
    const cb = statusCb();

    cb({ playing: true, currentTime: 6 });   // 6 > 5 forward of 0
    expect(positionsMap()).toEqual({ k1: 6 });

    cb({ playing: true, currentTime: 8 });   // only 2 s past 6
    expect(positionsMap()).toEqual({ k1: 6 });

    cb({ playing: true, currentTime: 3 });   // backward jump
    expect(positionsMap()).toEqual({ k1: 3 });
  });

  it('writes unconditionally on the playing→paused transition', async () => {
    await load(episode());
    const cb = statusCb();

    cb({ playing: true, currentTime: 4 });     // no throttle write yet
    expect(positionsMap()).toEqual({});

    cb({ playing: false, currentTime: 4.5 });  // pause — incl. lock-screen pause
    expect(positionsMap()).toEqual({ k1: 4.5 });
    expect(state().playing).toBe(false);
  });
});

describe('initAudio', () => {
  it('sets the spike-proven audio mode and restores a stored speed', async () => {
    await storage.setItem(SPEED_KEY, '1.5');
    await playerMod.initAudio();
    expect(jest.mocked(audio.setAudioModeAsync)).toHaveBeenCalledWith({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'doNotMix',
    });
    expect(state().speed).toBe(1.5);
    await flush();
    expect(positionsMod.usePositions.getState().hydrated).toBe(true);
  });

  it('falls back to 1 for a garbage stored speed', async () => {
    await storage.setItem(SPEED_KEY, 'schnell');
    await playerMod.initAudio();
    expect(state().speed).toBe(1);
  });

  it('falls back to 1 when nothing is stored', async () => {
    await playerMod.initAudio();
    expect(state().speed).toBe(1);
  });
});

describe('setSpeed', () => {
  it('applies to the player synchronously, updates the store and persists', async () => {
    await load(episode());
    state().setSpeed(2);
    expect(mockPlayers[0].playbackRate).toBe(2);
    expect(state().speed).toBe(2);
    await flush();
    expect(await storage.getItem(SPEED_KEY)).toBe('2');
  });
});

describe('seekTo / skip', () => {
  it('clamps to [0, duration] and sets the position optimistically', async () => {
    await load(episode());   // duration 300
    state().seekTo(500);
    expect(mockPlayers[0].seekTo).toHaveBeenCalledWith(300);
    expect(state().position).toBe(300);
    state().seekTo(-7);
    expect(mockPlayers[0].seekTo).toHaveBeenCalledWith(0);
    expect(state().position).toBe(0);
  });

  it('skip is a relative seek floored at 0', async () => {
    await load(episode());
    state().seekTo(10);
    state().skip(-15);
    expect(state().position).toBe(0);
    state().skip(30);
    expect(state().position).toBe(30);
  });
});

describe('stop', () => {
  it('removes the player and clears the store', async () => {
    await load(episode());
    const p = mockPlayers[0];
    state().stop();
    expect(p.remove).toHaveBeenCalled();
    expect(state().episode).toBeNull();
    expect(state().playing).toBe(false);
    expect(state().position).toBe(0);
    expect(state().resumeReady).toBe(false);
    expect(() => state().toggle()).not.toThrow();   // no player → no-op
  });
});
