// The positions store: memory is the truth, AsyncStorage follows. These pin
// the web's semantics (frontend/app.js:236-266) — unreadable data is the same
// as unknown, only real numbers count, persistence failures never surface.

import { beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { positionOf, usePositions } from '../positions';

// Literal on purpose, not an import — it pins the persistence contract, so a
// key rename that would strand every stored position fails a test.
const KEY = 'url-zu-podcast:positions';
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  await AsyncStorage.clear();
  jest.clearAllMocks();
  usePositions.setState({ map: {}, hydrated: false });
});

describe('hydrate', () => {
  it('parses the stored web-shaped map', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify({ abc123: 64.7, def456: 12 }));
    await usePositions.getState().hydrate();
    expect(usePositions.getState().hydrated).toBe(true);
    expect(usePositions.getState().map).toEqual({ abc123: 64.7, def456: 12 });
  });

  it('treats corrupt JSON as an empty map and still hydrates', async () => {
    await AsyncStorage.setItem(KEY, '{not json');
    await usePositions.getState().hydrate();
    expect(usePositions.getState().hydrated).toBe(true);
    expect(usePositions.getState().map).toEqual({});
  });

  it('treats nothing stored as an empty map', async () => {
    await usePositions.getState().hydrate();
    expect(usePositions.getState().hydrated).toBe(true);
    expect(usePositions.getState().map).toEqual({});
  });

  it('is single-flight: concurrent calls read storage once', async () => {
    await AsyncStorage.setItem(KEY, JSON.stringify({ a: 1 }));
    jest.mocked(AsyncStorage.getItem).mockClear();
    await Promise.all([
      usePositions.getState().hydrate(),
      usePositions.getState().hydrate(),
    ]);
    expect(AsyncStorage.getItem).toHaveBeenCalledTimes(1);
  });
});

describe('positionOf', () => {
  it('returns 0 for a missing key', () => {
    expect(positionOf('nope')).toBe(0);
  });

  it('returns 0 when the stored value is not a number', () => {
    usePositions.setState({ map: { bad: '61' as unknown as number } });
    expect(positionOf('bad')).toBe(0);
  });

  it('returns the stored number', () => {
    usePositions.setState({ map: { good: 61.5 } });
    expect(positionOf('good')).toBe(61.5);
  });
});

describe('remember', () => {
  it('updates the map synchronously', () => {
    usePositions.getState().remember('k1', 33);
    expect(positionOf('k1')).toBe(33);   // before any await
  });

  it('persists the whole map under the web key', async () => {
    usePositions.getState().remember('k1', 33);
    usePositions.getState().remember('k2', 7);
    await flush();
    expect(await AsyncStorage.getItem(KEY)).toBe(JSON.stringify({ k1: 33, k2: 7 }));
  });

  it('does not throw when persistence fails', async () => {
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('quota'));
    expect(() => usePositions.getState().remember('k1', 5)).not.toThrow();
    await flush();   // the rejection is swallowed, not unhandled
    expect(positionOf('k1')).toBe(5);   // memory still updated
  });
});

describe('forget', () => {
  it('removes the key from memory and disk', async () => {
    usePositions.setState({ map: { k1: 10, k2: 20 } });
    usePositions.getState().forget('k1');
    expect(positionOf('k1')).toBe(0);
    expect(positionOf('k2')).toBe(20);
    await flush();
    expect(await AsyncStorage.getItem(KEY)).toBe(JSON.stringify({ k2: 20 }));
  });

  it('does not throw when persistence fails', async () => {
    usePositions.setState({ map: { k1: 10 } });
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('quota'));
    expect(() => usePositions.getState().forget('k1')).not.toThrow();
    await flush();
  });
});
