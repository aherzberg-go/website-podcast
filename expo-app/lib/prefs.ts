// Voice, language, style — the three values behind the one summary line.
// Persisted, and the defaults for the next run.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import type { Language, Persona, Voice } from './api';
import { color } from '../theme';

const KEY = 'url-zu-podcast:prefs';

// The "don't ask under this" threshold, mirrored from the web's MUTE_BELOW
// (app.js:88): what "nicht mehr fragen" sets askAbove to, and the amount both
// sheets name in their toggle labels.
export const MUTE_BELOW = 0.25;

// What the app currently offers. restore() checks stored values against
// these: a value the app no longer offers is IGNORED, never applied blindly —
// the web rule (app.js restorePrefs), where an unknown radio value would
// leave nothing checked and start() would read null.value.
// Exported so the prefs sheet derives its option rows from the same lists.
export const VOICES: readonly Voice[] = ['Iapetus', 'Umbriel'];
export const LANGUAGES: readonly Language[] = ['de', 'en', 'fr'];
export const PERSONAS: readonly Persona[] = ['voll', 'kurz', 'begeistert'];

const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value);

export const PERSONA_LABELS: Record<Persona, string> = {
  voll: 'Ausführlich', kurz: 'Kurzfassung', begeistert: 'Begeistert',
};
export const LANGUAGE_LABELS: Record<Language, string> = {
  de: 'Deutsch', en: 'English', fr: 'Français',
};

// How a language is named and coloured, in one table, so the library row and
// the player's tag row cannot disagree (web LANGUAGE_TAGS, app.js:1399-1407):
// de wears accent-2, en wears accent, fr and anything unknown the neutral tag.
const LANGUAGE_TAGS: Record<Language, { label: string; bg: string; ink: string }> = {
  de: { label: LANGUAGE_LABELS.de, bg: color.a2_100, ink: color.a2_800 },
  en: { label: LANGUAGE_LABELS.en, bg: color.accent100, ink: color.accent800 },
  fr: { label: LANGUAGE_LABELS.fr, bg: color.neutral200, ink: color.neutral800 },
};

// Unknown code → the code itself on the neutral tint (web languageTag,
// app.js:1405-1407) — the ONE fallback rule; lib/filters derives its chip
// label from this too.
export function languageTag(code: string): { label: string; bg: string; ink: string } {
  return LANGUAGE_TAGS[code as Language]
    ?? { label: code, bg: color.neutral200, ink: color.neutral800 };
}

// Records stored before personas existed carry an empty persona. Empty means
// the "Ausführlich" style, never "unknown" (web personaOf, app.js:1418-1420).
export const personaOf = (e: { persona?: string }): Persona =>
  (e.persona || 'voll') as Persona;

export const personaLabel = (p: string): string =>
  PERSONA_LABELS[p as Persona] ?? p;

type State = {
  voice: Voice; language: Language; persona: Persona;
  askAbove: number;               // below this amount, no cost sheet
  set: (patch: Partial<State>) => void;
  restore: () => Promise<void>;
};

export const usePrefs = create<State>((set, get) => ({
  voice: 'Iapetus', language: 'de', persona: 'voll', askAbove: 0,

  set(patch) {
    set(patch);
    const { voice, language, persona, askAbove } = get();
    AsyncStorage.setItem(KEY, JSON.stringify({ voice, language, persona, askAbove }));
  },
  // Field by field, defaults kept for anything unknown. Applied via the plain
  // zustand `set`, NOT this store's persisting set(): restoring must not
  // re-write storage.
  async restore() {
    let stored: unknown;
    try {
      const raw = await AsyncStorage.getItem(KEY);
      if (!raw) return;
      stored = JSON.parse(raw);
    } catch {
      return; // unreadable or not JSON — same as nothing saved
    }
    if (typeof stored !== 'object' || stored === null) return;
    const s = stored as Record<string, unknown>;
    const patch: Partial<State> = {};
    if (oneOf(VOICES, s.voice)) patch.voice = s.voice;
    if (oneOf(LANGUAGES, s.language)) patch.language = s.language;
    if (oneOf(PERSONAS, s.persona)) patch.persona = s.persona;
    // Same guard as the web's askAbove(): anything but a positive finite
    // number means 0 = always ask.
    const n = s.askAbove;
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) patch.askAbove = n;
    set(patch);
  },
}));

/** The line under the URL field. Always these three, always this order. */
export const prefsLine = (s: Pick<State, 'voice' | 'language' | 'persona'>) =>
  [s.voice, LANGUAGE_LABELS[s.language], PERSONA_LABELS[s.persona]].join(' · ');
