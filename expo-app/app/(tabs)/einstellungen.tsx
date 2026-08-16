// Einstellungen — exactly what the web app offers: the three preferences and
// the ask-threshold. The design canvas's 1n also drew usage tiles, a 7-day
// chart, an account row and a WLAN toggle; none of those exist anywhere in
// the product, so they do not exist here. Only 1n's row-group SKIN is kept.
//
// Tapping any preference row opens the shared PrefsSheet rather than an
// inline editor: one set of controls, one place where a choice is applied
// (every tap persists immediately through usePrefs.set). The GELD switch
// writes the same askAbove field the sheet's toggle writes, so the two stay
// in sync through the store with no wiring here.

import { useState } from 'react';
import { Pressable, ScrollView, Text, View, type TextStyle, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AskToggle from '../../components/AskToggle';
import { Icon } from '../../components/Icon';
import PrefsSheet from '../../components/PrefsSheet';
import { LANGUAGE_LABELS, PERSONA_LABELS, usePrefs } from '../../lib/prefs';
import { color, space, type as t } from '../../theme';

// 1n's row groups: bg neutral-100, radius 24 (a canvas-only value, softer
// than radius.card), rows min-height 52, separators at .08 — deliberately
// fainter than color.divider's .16.
const GROUP: ViewStyle = {
  backgroundColor: color.neutral100,
  borderRadius: 24,
  overflow: 'hidden',
};
const ROW: ViewStyle = {
  minHeight: 52,
  paddingHorizontal: space.s4,
  flexDirection: 'row',
  alignItems: 'center',
};
const SEPARATOR = 'rgba(32,30,29,0.08)';

export default function Einstellungen() {
  const insets = useSafeAreaInsets();
  const voice = usePrefs((s) => s.voice);
  const language = usePrefs((s) => s.language);
  const persona = usePrefs((s) => s.persona);

  const [open, setOpen] = useState(false);
  const openSheet = () => setOpen(true);

  return (
    <>
      <ScrollView contentContainerStyle={{
        paddingTop: insets.top + space.s2,
        paddingHorizontal: space.s4,
        paddingBottom: 160,
      }}>
        <Text style={[t.h1, { color: color.text, marginBottom: space.s4 }]}>
          Einstellungen
        </Text>

        <SectionHeader title="Voreinstellungen" />
        <View style={GROUP}>
          <PrefRow label="Stimme" value={voice} onPress={openSheet} />
          <Separator />
          <PrefRow label="Ausgabesprache" value={LANGUAGE_LABELS[language]} onPress={openSheet} />
          <Separator />
          <PrefRow label="Stil" value={PERSONA_LABELS[persona]} onPress={openSheet} />
        </View>

        <SectionHeader title="Geld" style={{ marginTop: space.s6 }} />
        <View style={GROUP}>
          <AskToggle style={[ROW, { paddingVertical: space.s2 }]} />
        </View>
      </ScrollView>

      <PrefsSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function SectionHeader({ title, style }: { title: string; style?: TextStyle }) {
  return (
    <Text style={[t.overline, {
      textTransform: 'uppercase', color: color.neutral600,
      marginBottom: space.s2, marginLeft: space.s4,
    }, style]}>{title}</Text>
  );
}

function PrefRow({ label, value, onPress }: {
  label: string; value: string; onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      onPress={onPress}
      style={({ pressed }) => [ROW, { gap: space.s2 },
        pressed && { backgroundColor: color.neutral200 }]}
    >
      <Text style={[t.body, { flex: 1, color: color.text }]}>{label}</Text>
      <Text style={[t.body, { color: color.neutral600 }]}>{value}</Text>
      <Icon name="chevron" size={18} color={color.neutral500} />
    </Pressable>
  );
}

function Separator() {
  return <View style={{ height: 1, backgroundColor: SEPARATOR, marginLeft: space.s4 }} />;
}
