// Ported behavior from frontend/app.js:135-205 — these tests pin the web
// app's German formatting exactly, including the characters Intl actually
// emits (NBSP before €, EN DASH in the minutes span).

import { afterAll, beforeAll, describe, expect, it, jest } from '@jest/globals';

import {
  euro, count, clock, duration, shortDate, longDate,
  hoursAndMinutes, megabytes, estimatedMinutes,
} from '../format';

describe('euro', () => {
  it('formats de-DE currency with NBSP (U+00A0) before the sign', () => {
    expect(euro(0.25)).toBe('0,25 €');
  });
});

describe('count', () => {
  it('groups integers with a dot', () => {
    expect(count(14200)).toBe('14.200');
  });
});

describe('clock', () => {
  it('zero-pads both fields', () => {
    expect(clock(761)).toBe('12:41');
  });
  it('rolls hours into minutes', () => {
    expect(clock(3670)).toBe('61:10');
  });
  it('clamps negative input to zero', () => {
    expect(clock(-5)).toBe('00:00');
  });
});

describe('duration', () => {
  it('gives minutes and seconds', () => {
    expect(duration(192)).toBe('3 min 12 s');
  });
  it('rounds total seconds first and drops the minutes when zero', () => {
    expect(duration(45.4)).toBe('45 s');
  });
});

describe('estimatedMinutes', () => {
  it('spans low to low+1 with an EN DASH (U+2013)', () => {
    expect(estimatedMinutes(1400)).toBe('12–13 Minuten');
  });
  it('never goes below 1 minute', () => {
    expect(estimatedMinutes(0)).toBe('1–2 Minuten');
  });
});

describe('hoursAndMinutes', () => {
  it('gives hours and remainder minutes', () => {
    expect(hoursAndMinutes(10260)).toBe('2 h 51 min');
  });
  it('gives minutes alone below the hour', () => {
    expect(hoursAndMinutes(720)).toBe('12 min');
  });
});

describe('megabytes', () => {
  it('uses decimal megabytes', () => {
    expect(megabytes(184000000)).toBe('184 MB');
  });
  it('groups large values like count', () => {
    expect(megabytes(1234000000)).toBe('1.234 MB');
  });
});

describe('shortDate', () => {
  // Pin "now" so the day arithmetic is deterministic. The fixture times are
  // written without a Z so they parse as local time in any zone, like the
  // local-midnight comparison itself.
  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-08-16T12:00:00'));
  });
  afterAll(() => { jest.useRealTimers(); });

  it('says heute for today', () => {
    expect(shortDate(new Date().toISOString())).toBe('heute');
  });
  it('says gestern for yesterday', () => {
    expect(shortDate(new Date(Date.now() - 86400000).toISOString())).toBe('gestern');
  });
  it('gives day and long month, no year, beyond yesterday', () => {
    expect(shortDate('2026-08-09T10:00:00')).toBe('9. August');
    expect(shortDate('2026-08-09T10:00:00')).toMatch(/^\d+\. [A-ZÄÖÜ][a-zä-ü]+$/);
  });
  it('returns an empty string for an unparseable date', () => {
    expect(shortDate('garbage')).toBe('');
  });
});

describe('longDate', () => {
  it('gives day, long month and year', () => {
    expect(longDate('2026-08-09T10:00:00')).toBe('9. August 2026');
  });
  it('returns an empty string for an unparseable date', () => {
    expect(longDate('garbage')).toBe('');
  });
});
