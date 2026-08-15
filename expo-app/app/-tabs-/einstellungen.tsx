// Einstellungen — with Nutzung as two tiles at the top (variant 3b).
// TODO: the seven-day bar chart, the three preference rows opening the same
// Sheet as Aufnehmen, the threshold row, storage, sign-out.
import { ScrollView, Text, View } from 'react-native';
import { color, radius, space, type as t } from '../../theme';

export default function Einstellungen() {
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: space.s4, paddingBottom: 160, paddingTop: 8 }}>
      <Text style={[t.h1, { color: color.text, marginBottom: space.s4 }]}>Einstellungen</Text>
      <View style={{ flexDirection: 'row', gap: space.s2 }}>
        <Tile kicker="KOSTEN AUGUST" value="1,14 €" sub="2 h 51 Audio" />
        <Tile kicker="CACHE SPART" value="0,38 €" sub="9 Treffer" tone="green" />
      </View>
    </ScrollView>
  );
}

function Tile({ kicker, value, sub, tone }: { kicker: string; value: string; sub: string; tone?: 'green' }) {
  return (
    <View style={{
      flex: 1, gap: 4, padding: space.s3, borderRadius: 24,
      backgroundColor: tone === 'green' ? color.a2_100 : color.surface,
    }}>
      <Text style={{ fontFamily: 'Figtree_400Regular', fontSize: 10, letterSpacing: 1, color: tone === 'green' ? color.a2_700 : color.accent }}>{kicker}</Text>
      <Text style={{ fontFamily: 'Caprasimo_400Regular', fontSize: 24, color: color.text }}>{value}</Text>
      <Text style={[t.meta, { color: color.neutral700 }]}>{sub}</Text>
    </View>
  );
}
