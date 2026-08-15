// Einstellungen — placeholder until wave 4 builds the real screen.
import { ScrollView, Text } from 'react-native';
import { color, space, type } from '../../theme';

export default function Einstellungen() {
  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: space.s4, paddingBottom: 160, paddingTop: 8 }}>
      <Text style={[type.h1, { color: color.text, marginBottom: space.s4 }]}>Einstellungen</Text>
      <Text style={{ ...type.note, color: color.neutral600 }}>Kommt gleich.</Text>
    </ScrollView>
  );
}
