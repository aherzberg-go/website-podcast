import { Tabs } from 'expo-router';
import { View, type ColorValue } from 'react-native';
import { color, font } from '../../theme';
import MiniPlayer from '../../components/MiniPlayer';
import { Icon } from '../../components/Icon';

// Three tabs — variant 3b of the design: Nutzung lives inside Einstellungen.
// Swap the third tab here if you pick 3a.
const tabIcon = (name: 'library' | 'link' | 'sliders') =>
  ({ color, size }: { color: ColorValue; size: number }) => <Icon name={name} color={color as string} size={size} />;

export default function TabLayout() {
  return (
    <View style={{ flex: 1, backgroundColor: color.bg }}>
      <Tabs
        screenOptions={{
          headerShown: false,
          tabBarActiveTintColor: color.accent700,
          tabBarInactiveTintColor: color.neutral600,
          tabBarStyle: {
            backgroundColor: color.bg,
            borderTopColor: color.divider,
            borderTopWidth: 1,
            height: 83, paddingTop: 8,
          },
          tabBarLabelStyle: { fontFamily: font.body, fontSize: 10.5 },
        }}
      >
        <Tabs.Screen name="index" options={{ title: 'Bibliothek', tabBarIcon: tabIcon('library') }} />
        <Tabs.Screen name="aufnehmen" options={{ title: 'Aufnehmen', tabBarIcon: tabIcon('link') }} />
        <Tabs.Screen name="einstellungen" options={{ title: 'Einstellungen', tabBarIcon: tabIcon('sliders') }} />
      </Tabs>
      {/* Docked above the tab bar, outside the navigator, so a tab switch
          cannot unmount it. Same reason the web app keeps <audio> outside
          every section. */}
      <MiniPlayer />
    </View>
  );
}
