import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { useFonts } from 'expo-font';
import { StatusBar } from 'expo-status-bar';
import { color } from '../theme';
import { initAudio } from '../lib/player';
import { usePrefs } from '../lib/prefs';

export default function RootLayout() {
  const [ready] = useFonts({
    Caprasimo_400Regular: require('../assets/fonts/Caprasimo-Regular.ttf'),
    Figtree_400Regular: require('../assets/fonts/Figtree-Regular.ttf'),
    Figtree_600SemiBold: require('../assets/fonts/Figtree-SemiBold.ttf'),
  });

  useEffect(() => { initAudio(); usePrefs.getState().restore(); }, []);
  if (!ready) return null;

  return (
    <>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bg } }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="folge/[key]" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="onboarding" options={{ animation: 'fade' }} />
        <Stack.Screen name="anmelden" options={{ animation: 'fade' }} />
      </Stack>
    </>
  );
}
