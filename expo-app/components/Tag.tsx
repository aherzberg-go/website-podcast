// The little pill tag — the job card's state tag, the error card's kind tag,
// the narration preview's host tag, the language tags. One shape,
// caller-picked colors. alignSelf keeps the pill hugging its text; without it
// a column parent would stretch it full width. `style` lets a caller override
// that (the library row's right-aligned column needs alignSelf 'flex-end').

import { Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { font, radius } from '../theme';

export default function Tag({ label, bg, ink, style }: {
  label: string; bg: string; ink: string; style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[{
      alignSelf: 'flex-start',
      borderRadius: radius.pill,
      paddingVertical: 3,
      paddingHorizontal: 10,
      backgroundColor: bg,
    }, style]}>
      <Text style={{ fontFamily: font.bodySemi, fontSize: 11, color: ink }}>{label}</Text>
    </View>
  );
}
