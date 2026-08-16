// The little pill tag — the job card's state tag, the error card's kind tag,
// the narration preview's host tag. One shape, caller-picked colors.
// alignSelf keeps the pill hugging its text; without it a column parent would
// stretch it full width.

import { Text, View } from 'react-native';
import { font, radius } from '../theme';

export default function Tag({ label, bg, ink }: { label: string; bg: string; ink: string }) {
  return (
    <View style={{
      alignSelf: 'flex-start',
      borderRadius: radius.pill,
      paddingVertical: 3,
      paddingHorizontal: 10,
      backgroundColor: bg,
    }}>
      <Text style={{ fontFamily: font.bodySemi, fontSize: 11, color: ink }}>{label}</Text>
    </View>
  );
}
