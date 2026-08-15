// The gate. Shown when the job reports state "awaiting" — after the character
// count is known and before anything is bought. Never skip it above the
// user's stored threshold.

import { Pressable, Text, View } from 'react-native';
import Sheet from './Sheet';
import { euro } from '../lib/format';
import { usePrefs } from '../lib/prefs';
import type { Job } from '../lib/api';
import { color, radius, space, hit, type as t } from '../theme';

export default function CostSheet({ job, onAnswer }: { job: Job; onAnswer: (proceed: boolean) => void }) {
  const prefs = usePrefs();
  return (
    <Sheet open onClose={() => onAnswer(false)} title={`Rund ${euro(job.synthesis_eur)} synthetisieren?`}>
      <Text style={[t.small, { color: color.neutral800, marginBottom: space.s4 }]}>
        Der Text steht schon und war kostenlos. Bezahlt wird jetzt nur die
        Sprachausgabe — {job.chars.toLocaleString('de-DE')} Zeichen.
      </Text>
      <View style={{ gap: 10, padding: space.s3, borderRadius: radius.md, backgroundColor: color.neutral100 }}>
        <Row label={job.text_from_cache ? 'Text (Cache-Treffer)' : 'Text'} value={euro(job.cost_eur - job.synthesis_eur)} free={job.text_from_cache} />
        <Row label={`Synthese · ${job.voice}`} value={euro(job.synthesis_eur)} />
      </View>
      {/* toggle: "Unter 0,25 € nicht mehr fragen" → prefs.set({ askAbove: 0.25 }) */}
      <Pressable onPress={() => onAnswer(true)} style={{
        marginTop: space.s4, minHeight: hit.primary, borderRadius: radius.pill,
        backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center',
      }}>
        <Text style={{ fontFamily: 'Caprasimo_400Regular', fontSize: 16, color: color.bg }}>Synthetisieren</Text>
      </Pressable>
      <Pressable onPress={() => onAnswer(false)} style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center' }}>
        <Text style={{ fontFamily: 'Caprasimo_400Regular', fontSize: 15, color: color.accent }}>Abbrechen</Text>
      </Pressable>
    </Sheet>
  );
}

function Row({ label, value, free }: { label: string; value: string; free?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <Text style={[t.small, { fontSize: 13 }]}>{label}</Text>
      <Text style={[t.small, { fontSize: 13, color: free ? color.a2_700 : color.text, fontVariant: ['tabular-nums'] }]}>{value}</Text>
    </View>
  );
}
