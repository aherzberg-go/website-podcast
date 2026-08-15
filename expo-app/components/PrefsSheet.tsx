// Feineinstellung — voice, output language, style, and the ask-me-always
// toggle. Every tap applies and persists immediately through usePrefs.set;
// the Sheet's "Fertig" only closes (web #prefs-sheet semantics, app.js:596-599).

import type { JSX } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';
import Sheet from './Sheet';
import { euro } from '../lib/format';
import { LANGUAGE_LABELS, PERSONA_LABELS, usePrefs } from '../lib/prefs';
import type { Language, Persona, Voice } from '../lib/api';
import { color, font, radius, space, type as t } from '../theme';

const VOICES: ReadonlyArray<{ value: Voice; label: string }> = [
  { value: 'Iapetus', label: 'Iapetus' },
  { value: 'Umbriel', label: 'Umbriel' },
];

const LANGUAGES: ReadonlyArray<{ value: Language; label: string }> = ([
  'de', 'en', 'fr',
] as const).map((value) => ({ value, label: LANGUAGE_LABELS[value] }));

// The middle label is deliberately the SHORT "Kurz", not PERSONA_LABELS.kurz
// ("Kurzfassung") — three options must fit one 390px row. The web frontend
// makes the same exception (index.html:257-260); everywhere else shows the
// long label.
const PERSONAS: ReadonlyArray<{ value: Persona; label: string }> = [
  { value: 'voll', label: PERSONA_LABELS.voll },
  { value: 'kurz', label: 'Kurz' },
  { value: 'begeistert', label: PERSONA_LABELS.begeistert },
];

export default function PrefsSheet({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element {
  const prefs = usePrefs();
  return (
    <Sheet open={open} onClose={onClose} title="Feineinstellung">
      <View style={{ gap: space.s4 }}>
        <Segmented label="Stimme" options={VOICES} value={prefs.voice}
          onChange={(voice) => prefs.set({ voice })} />
        <Segmented label="Ausgabesprache" options={LANGUAGES} value={prefs.language}
          onChange={(language) => prefs.set({ language })} />
        <Segmented label="Stil" options={PERSONAS} value={prefs.persona}
          onChange={(persona) => prefs.set({ persona })} />
        {/* Asking always = threshold 0; switching off restores the 0,25 €
            mute (web drawAskLine semantics, app.js:553-561). */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3 }}>
          <Switch
            value={prefs.askAbove === 0}
            onValueChange={(on) => prefs.set({ askAbove: on ? 0 : 0.25 })}
            trackColor={{ false: color.neutral300, true: color.accent }}
            thumbColor={color.bg}
          />
          <Text style={[t.small, { flex: 1 }]}>
            {`Auch unter ${euro(0.25)} nach dem Preis fragen`}
          </Text>
        </View>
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
      <Text style={{
        fontFamily: font.bodySemi, fontSize: 11, letterSpacing: 0.5,
        textTransform: 'uppercase', color: color.neutral600, marginBottom: space.s2,
      }}>{label}</Text>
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
