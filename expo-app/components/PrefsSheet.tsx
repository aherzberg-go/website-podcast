// Feineinstellung — voice, output language, style, and the ask-me-always
// toggle. Every tap applies and persists immediately through usePrefs.set;
// the Sheet's "Fertig" only closes (web #prefs-sheet semantics, app.js:596-599).

import type { JSX } from 'react';
import { Pressable, Text, View } from 'react-native';
import AskToggle from './AskToggle';
import Sheet from './Sheet';
import {
  LANGUAGE_LABELS, LANGUAGES, PERSONA_LABELS, PERSONAS, usePrefs, VOICES,
} from '../lib/prefs';
import { color, font, radius, space, type as t } from '../theme';

// The option rows, derived from the one place that says what the app offers
// (lib/prefs) plus the label tables — never a second hand-kept list.
const VOICE_OPTIONS = VOICES.map((value) => ({ value, label: value }));

const LANGUAGE_OPTIONS = LANGUAGES.map((value) => ({ value, label: LANGUAGE_LABELS[value] }));

// The middle label is deliberately the SHORT "Kurz", not PERSONA_LABELS.kurz
// ("Kurzfassung") — three options must fit one 390px row. The web frontend
// makes the same exception (index.html:257-260); everywhere else shows the
// long label.
const PERSONA_OPTIONS = PERSONAS.map((value) => ({
  value, label: value === 'kurz' ? 'Kurz' : PERSONA_LABELS[value],
}));

export default function PrefsSheet({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element {
  const prefs = usePrefs();
  return (
    <Sheet open={open} onClose={onClose} title="Feineinstellung">
      <View style={{ gap: space.s4 }}>
        <Segmented label="Stimme" options={VOICE_OPTIONS} value={prefs.voice}
          onChange={(voice) => prefs.set({ voice })} />
        <Segmented label="Ausgabesprache" options={LANGUAGE_OPTIONS} value={prefs.language}
          onChange={(language) => prefs.set({ language })} />
        <Segmented label="Stil" options={PERSONA_OPTIONS} value={prefs.persona}
          onChange={(persona) => prefs.set({ persona })} />
        <AskToggle />
      </View>
    </Sheet>
  );
}

function Segmented<V extends string>({ label, options, value, onChange }: {
  label: string;
  options: ReadonlyArray<{ value: V; label: string }>;
  value: V;
  onChange: (next: V) => void;
}) {
  return (
    <View>
      <Text style={[t.overline, {
        textTransform: 'uppercase', color: color.neutral600, marginBottom: space.s2,
      }]}>{label}</Text>
      <View accessibilityRole="radiogroup" style={{
        flexDirection: 'row', backgroundColor: color.neutral200,
        borderRadius: radius.pill, padding: 3,
      }}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              onPress={() => onChange(option.value)}
              style={{
                flex: 1, minHeight: 46, borderRadius: radius.pill,
                alignItems: 'center', justifyContent: 'center',
                backgroundColor: selected ? color.accent : 'transparent',
              }}>
              <Text style={{
                fontFamily: selected ? font.bodySemi : font.body,
                fontSize: 14,
                color: selected ? color.bg : color.neutral800,
              }}>{option.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
