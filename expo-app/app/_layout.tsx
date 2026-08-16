import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { useFonts } from 'expo-font';
import { Caprasimo_400Regular } from '@expo-google-fonts/caprasimo';
import { Figtree_400Regular, Figtree_600SemiBold } from '@expo-google-fonts/figtree';
import { StatusBar } from 'expo-status-bar';
import { color } from '../theme';
import { useJob } from '../lib/job';
import { initAudio } from '../lib/player';
import { usePrefs } from '../lib/prefs';
import CostSheet from '../components/CostSheet';

export default function RootLayout() {
  const [ready] = useFonts({
    Caprasimo_400Regular,
    Figtree_400Regular,
    Figtree_600SemiBold,
  });

  useEffect(() => { initAudio(); usePrefs.getState().restore(); useJob.getState().restore(); }, []);
  // The money gate lives at the root, not on the Aufnehmen screen: a restored
  // job can already be parked at awaiting on a cold start, and the question
  // "spend this?" must surface wherever the user is — the web's dialog is
  // page-global for the same reason. (RN Modal renders above every screen.)
  const approvalJob = useJob((s) => s.approvalJob);
  if (!ready) return null;

  return (
    <>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bg } }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="folge/[key]" options={{ animation: 'slide_from_right' }} />
      </Stack>
      {approvalJob && (
        <CostSheet job={approvalJob} onAnswer={(p, m) => void useJob.getState().answer(p, m)} />
      )}
    </>
  );
}
