// resample() is the only pure function in Waveform: peaks come from the
// server at whatever length the encoder produced, bars come from the measured
// layout, and this maps one onto the other in both directions.

import { describe, expect, test } from '@jest/globals';

import { resample } from '../Waveform';

describe('resample', () => {
  test('more peaks than bars: each bar is the MAX of its bucket, not the mean', () => {
    // buckets [0,10] and [90,20] → the max keeps the loud syllable visible
    expect(resample([0, 10, 90, 20], 2)).toEqual([10, 90]);
  });

  test('fewer peaks than bars: nearest neighbour, no interpolation', () => {
    expect(resample([10, 90], 4)).toEqual([10, 10, 90, 90]);
  });

  test('empty peaks: a 64-element flat strip at peak 50', () => {
    const out = resample([], 64);
    expect(out).toHaveLength(64);
    expect(out.every((p) => p === 50)).toBe(true);
  });
});
