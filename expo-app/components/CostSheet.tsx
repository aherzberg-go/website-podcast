// The gate. Shown when the job reports state "awaiting" — after the character
// count is known and before anything is bought. The screen owns the answer
// logic; this sheet only reports which button was hit and where the mute
// toggle stood at that moment — on either answer, like the web dialog's
// checkbox (app.js answer()).

import { useState } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';
import Sheet from './Sheet';
import { count, estimatedMinutes, euro } from '../lib/format';
import { personaLabel, personaOf } from '../lib/prefs';
import type { Job } from '../lib/api';
import { color, font, hit, radius, space, type as t } from '../theme';

export default function CostSheet({ job, onAnswer }: {
  job: Job;
  /** mute = the toggle's state at answer time, applied on EITHER answer. */
  onAnswer: (proceed: boolean, mute: boolean) => void;
}) {
  // Deliberately local and OFF on every mount — the web unchecks the box on
  // every open, so a sheet that remembered it would mute by accident.
  const [mute, setMute] = useState(false);

  return (
    <Sheet
      open
      onClose={() => onAnswer(false, mute)} // closing IS declining (web: Escape → answer(false))
      title={`Rund ${euro(job.synthesis_eur)} synthetisieren?`}
    >
      <Text style={[t.body, { color: color.neutral800, marginBottom: space.s4 }]}>
        {`Der Text steht schon und war kostenlos. Bezahlt wird jetzt nur die `
          + `Sprachausgabe — ${count(job.chars)} Zeichen, geschätzt `
          + `${estimatedMinutes(job.words)} Audio.`}
      </Text>

      <View style={{
        gap: space.s2, paddingVertical: space.s3, paddingHorizontal: space.s4,
        borderRadius: radius.md, backgroundColor: color.neutral100,
      }}>
        <Row label="Text (Cache-Treffer)" value={euro(0)} free />
        <Row
          label={`Synthese · ${job.voice} · ${personaLabel(personaOf(job))}`}
          value={euro(job.synthesis_eur)}
        />
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s3, marginTop: space.s4 }}>
        <Text style={[t.small, { flex: 1, color: color.neutral800 }]}>
          {`Unter ${euro(0.25)} nicht mehr fragen`}
        </Text>
        <Switch value={mute} onValueChange={setMute} trackColor={{ true: color.accent }} />
      </View>

      <Pressable
        accessibilityRole="button"
        onPress={() => onAnswer(true, mute)}
        style={{
          marginTop: space.s4, minHeight: hit.primary, borderRadius: radius.pill,
          backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center',
        }}
      >
        <Text style={{ fontFamily: font.heading, fontSize: 16, color: color.bg }}>Synthetisieren</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => onAnswer(false, mute)}
        style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center' }}
      >
        <Text style={{ fontFamily: font.heading, fontSize: 15, color: color.accent700 }}>Abbrechen</Text>
      </Pressable>
    </Sheet>
  );
}

function Row({ label, value, free }: { label: string; value: string; free?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.s3 }}>
      <Text style={[t.small, { fontSize: 13, flexShrink: 1 }]}>{label}</Text>
      <Text style={[t.small, {
        fontSize: 13,
        // The green "free" figure — the whole point of the first row.
        color: free ? color.a2_700 : color.text,
        fontVariant: ['tabular-nums'],
      }]}>{value}</Text>
    </View>
  );
}
