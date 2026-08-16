// The library's filter chips, the Ungehört rule and the summary line — these
// pin the web's behaviour (frontend/app.js:1437-1470, spec REC-LIB §1/§2/§5):
// chips derive from what is present, unheard is strict === 0, the summary
// counts the whole library.

import { beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

import type { Episode } from '../api';
import { filtersFor, matchesFilter, summaryLine, type Filter } from '../filters';
import { usePositions } from '../positions';

// Loose overrides on purpose: the interesting cases are exactly the values
// the type forbids — a pre-persona record's empty persona, an unknown
// language code — which reach the app as data regardless of the type.
const ep = (over: Partial<{ [K in keyof Episode]: unknown }> = {}): Episode =>
  ({
    key: 'k1',
    url: 'https://example.org/artikel',
    host: 'example.org',
    title: 'Ein Artikel',
    created: '2026-08-15T12:00:00Z',
    voice: 'Iapetus',
    language: 'de',
    persona: 'voll',
    chars: 1000,
    words: 200,
    duration: 600,
    size_bytes: 5_000_000,
    cost_eur: 0.2,
    peaks: [],
    chunk_seconds: [],
    chapters: [],
    ...over,
  }) as Episode;

beforeEach(() => {
  usePositions.setState({ map: {}, hydrated: true });
});

describe('filtersFor', () => {
  it('builds Alle, Ungehört, then one chip per language, voice and persona present', () => {
    const library = [
      ep({ key: 'a', language: 'de', voice: 'Iapetus', persona: 'voll' }),
      ep({ key: 'b', language: 'en', voice: 'Umbriel', persona: '' }),
      ep({ key: 'c', language: 'de', voice: 'Iapetus', persona: 'kurz' }),
    ];
    expect(filtersFor(library).map((f) => f.label)).toEqual([
      'Alle', 'Ungehört',
      'Deutsch', 'English',
      'Iapetus', 'Umbriel',
      'Ausführlich', 'Kurzfassung',
    ]);
  });

  it('carries kind and raw value on each chip', () => {
    const chips = filtersFor([ep({ language: 'en', voice: 'Umbriel', persona: '' })]);
    expect(chips).toEqual([
      { kind: 'all', value: '', label: 'Alle' },
      { kind: 'unheard', value: '', label: 'Ungehört' },
      { kind: 'language', value: 'en', label: 'English' },
      { kind: 'voice', value: 'Umbriel', label: 'Umbriel' },
      // personaOf maps the empty persona to voll before the chip is built.
      { kind: 'persona', value: 'voll', label: 'Ausführlich' },
    ]);
  });

  it('labels an unknown language code with the code itself', () => {
    const chips = filtersFor([ep({ language: 'xx' })]);
    const lang = chips.find((f) => f.kind === 'language');
    expect(lang).toEqual({ kind: 'language', value: 'xx', label: 'xx' });
  });

  it('skips the language and voice chips for empty fields but never the persona chip', () => {
    const chips = filtersFor([ep({ language: '', voice: '', persona: '' })]);
    expect(chips.map((f) => f.label)).toEqual(['Alle', 'Ungehört', 'Ausführlich']);
  });

  it('returns only Alle and Ungehört for an empty library', () => {
    expect(filtersFor([]).map((f) => f.label)).toEqual(['Alle', 'Ungehört']);
  });
});

describe('matchesFilter', () => {
  const unheard: Filter = { kind: 'unheard', value: '', label: 'Ungehört' };

  it('unheard: a stored position of exactly 0 still counts as unheard', () => {
    usePositions.setState({ map: { zero: 0 }, hydrated: true });
    expect(matchesFilter(ep({ key: 'zero' }), unheard)).toBe(true);
  });

  it('unheard: any positive stored position counts as heard — no threshold', () => {
    usePositions.setState({ map: { heard: 3.2 }, hydrated: true });
    expect(matchesFilter(ep({ key: 'heard' }), unheard)).toBe(false);
  });

  it('unheard: no stored position counts as unheard', () => {
    expect(matchesFilter(ep({ key: 'fresh' }), unheard)).toBe(true);
  });

  it('language and voice compare the raw field', () => {
    const en: Filter = { kind: 'language', value: 'en', label: 'English' };
    expect(matchesFilter(ep({ language: 'en' }), en)).toBe(true);
    expect(matchesFilter(ep({ language: 'de' }), en)).toBe(false);
    const umbriel: Filter = { kind: 'voice', value: 'Umbriel', label: 'Umbriel' };
    expect(matchesFilter(ep({ voice: 'Umbriel' }), umbriel)).toBe(true);
    expect(matchesFilter(ep({ voice: 'Iapetus' }), umbriel)).toBe(false);
  });

  it('persona: a pre-persona record (empty persona) matches the voll chip', () => {
    const voll: Filter = { kind: 'persona', value: 'voll', label: 'Ausführlich' };
    expect(matchesFilter(ep({ persona: '' }), voll)).toBe(true);
    expect(matchesFilter(ep({ persona: 'kurz' }), voll)).toBe(false);
  });

  it('all matches everything', () => {
    const alle: Filter = { kind: 'all', value: '', label: 'Alle' };
    expect(matchesFilter(ep(), alle)).toBe(true);
  });
});

describe('summaryLine', () => {
  it('is empty for an empty library', () => {
    expect(summaryLine([])).toBe('');
  });

  it('says 1 Folge for exactly one episode', () => {
    expect(summaryLine([ep({ duration: 600, size_bytes: 8_000_000 })]))
      .toBe('1 Folge · 10 min · 8 MB');
  });

  it('sums the whole library into Folgen, hours+minutes and megabytes', () => {
    const library = [
      ep({ key: 'a', duration: 10_000, size_bytes: 100_000_000 }),
      ep({ key: 'b', duration: 260, size_bytes: 23_000_000 }),
    ];
    // 10260 s → 171 min → 2 h 51 min; 123e6 bytes → decimal megabytes.
    expect(summaryLine(library)).toBe('2 Folgen · 2 h 51 min · 123 MB');
  });

  it('treats missing duration and size as zero', () => {
    const library = [
      ep({ key: 'a', duration: undefined, size_bytes: undefined }),
      ep({ key: 'b', duration: 120, size_bytes: 2_000_000 }),
    ];
    expect(summaryLine(library)).toBe('2 Folgen · 2 min · 2 MB');
  });
});
