// Voice, language, style — the three values behind the one summary line.
// Persisted, and the defaults for the next run.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import type { Language, Persona, Voice } from './api';

const KEY = 'url-zu-podcast:prefs';

export const PERSONA_LABELS: Record<Persona, string> = {
  voll: 'Ausführlich', kurz: 'Kurzfassung', begeistert: 'Begeistert',
};
export const LANGUAGE_LABELS: Record<Language, string> = {
  de: 'Deutsch', en: 'English', fr: 'Français',
};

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
  async restore() {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw) set(JSON.parse(raw));
  },
}));

/** The line under the URL field. Always these three, always this order. */
export const prefsLine = (s: Pick<State, 'voice' | 'language' | 'persona'>) =>
  [s.voice, LANGUAGE_LABELS[s.language], PERSONA_LABELS[s.persona]].join(' · ');
