// The ask-me-always toggle — one row, used by the Einstellungen GELD group and
// the PrefsSheet. Asking always = threshold 0; switching off restores the
// MUTE_BELOW mute (web drawAskLine semantics, app.js:553-561). Reads and
// writes usePrefs directly, so every place it appears stays in sync through
// the store with no wiring at the call site.

import { Switch, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { euro } from '../lib/format';
import { MUTE_BELOW, usePrefs } from '../lib/prefs';
import { color, space, type as t } from '../theme';

export default function AskToggle({ style }: { style?: StyleProp<ViewStyle> }) {
  const askAbove = usePrefs((s) => s.askAbove);
  const set = usePrefs((s) => s.set);
  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', gap: space.s3 }, style]}>
      <Text style={[t.small, { flex: 1, color: color.text }]}>
        {`Auch unter ${euro(MUTE_BELOW)} nach dem Preis fragen`}
      </Text>
      <Switch
        value={askAbove === 0}
        onValueChange={(on) => set({ askAbove: on ? 0 : MUTE_BELOW })}
        trackColor={{ false: color.neutral300, true: color.accent }}
        thumbColor={color.bg}
      />
    </View>
  );
}
