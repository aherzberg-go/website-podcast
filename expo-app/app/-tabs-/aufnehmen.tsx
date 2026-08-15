// Aufnehmen — variant 2b: the clipboard is read on focus and offered as a
// card; the field stays for everything else.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useFocusEffect } from 'expo-router';
import { api, pollJob, type Job } from '../../lib/api';
import { prefsLine, usePrefs } from '../../lib/prefs';
import { color, radius, space, hit, type as t } from '../../theme';
import Sheet from '../../components/Sheet';
import CostSheet from '../../components/CostSheet';

export default function Aufnehmen() {
  const prefs = usePrefs();
  const [url, setUrl] = useState('');
  const [clip, setClip] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const stop = useRef<() => void>();

  // The step a browser cannot offer. Only http(s), and never overwrite what
  // the user has already typed.
  useFocusEffect(useCallback(() => {
    (async () => {
      const text = (await Clipboard.getStringAsync()).trim();
      setClip(/^https?:\/\//.test(text) && text !== url ? text : null);
    })();
  }, [url]));

  useEffect(() => () => stop.current?.(), []);

  async function start(target: string) {
    const { job_id } = await api.process({
      url: target, voice: prefs.voice, language: prefs.language, persona: prefs.persona,
      confirm: true,   // park before paying — CostSheet releases it
    });
    stop.current = pollJob(job_id, setJob, () => {});
  }

  const busy = job?.state === 'running' || job?.state === 'pending';

  return (
    <View style={{ flex: 1, paddingHorizontal: space.s4, paddingTop: 8 }}>
      <Text style={[t.h1Hero, { color: color.text }]}>Ein Link.{'\n'}Fünf Minuten Hören.</Text>
      <Text style={[t.small, { color: color.neutral700, maxWidth: 300, marginTop: space.s2 }]}>
        Artikel einfügen, zuhören. Fertige Folgen bleiben gespeichert.
      </Text>

      {clip && !busy && (
        <View style={{ marginTop: space.s4, padding: space.s4, borderRadius: radius.card, backgroundColor: color.surface }}>
          <Text style={[t.meta, { color: color.accent700, letterSpacing: 0.2 }]}>IN DER ZWISCHENABLAGE</Text>
          <Text numberOfLines={2} style={[t.title, { fontSize: 17, marginTop: 6 }]}>{clip}</Text>
          <Pressable onPress={() => start(clip)} style={primary}>
            <Text style={primaryLabel}>Diesen Artikel aufnehmen</Text>
          </Pressable>
        </View>
      )}

      <TextInput
        value={url}
        onChangeText={setUrl}
        editable={!busy}
        placeholder="https://…"
        placeholderTextColor={color.neutral500}
        inputMode="url"
        autoCapitalize="none"
        autoCorrect={false}
        style={{
          marginTop: space.s4, minHeight: hit.primary, paddingHorizontal: 18, fontSize: 16,
          backgroundColor: busy ? color.neutral200 : color.neutral100,
          borderWidth: 1, borderColor: color.divider, borderRadius: radius.pill,
          opacity: busy ? 0.7 : 1,
        }}
      />

      <Pressable disabled={busy} onPress={() => setPrefsOpen(true)}
        style={{ flexDirection: 'row', alignItems: 'center', minHeight: hit.min, marginTop: space.s3, opacity: busy ? 0.45 : 1 }}>
        <Text style={[t.small, { fontSize: 13.5, color: color.neutral700 }]}>{prefsLine(prefs)}</Text>
        {/* chevron-right, rotates 90° when open */}
      </Pressable>

      {/* TODO job card: running (1i) / done (1j top) / error (1j bottom).
          The error message is job.error, shown verbatim in English, with one
          German line of context underneath and a recovery action per
          error_kind. */}

      <Text style={[t.note, { color: color.neutral600, marginTop: space.s6 }]}>
        Nicht jede Seite lässt sich abrufen. Wenn nicht, gibt es eine Fehlermeldung
        statt eines erfundenen Artikels.
      </Text>

      <Sheet open={prefsOpen} onClose={() => setPrefsOpen(false)} title="Feineinstellung">
        {/* three full-width segmented controls, 46px options — see design 1g */}
      </Sheet>

      {job?.state === 'awaiting' && (
        <CostSheet job={job} onAnswer={(ok) => api.confirm(job.job_id, ok)} />
      )}
    </View>
  );
}

const primary = {
  marginTop: space.s4, minHeight: hit.primary, borderRadius: radius.pill,
  backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center',
} as const;
const primaryLabel = { fontFamily: 'Caprasimo_400Regular', fontSize: 16, color: color.bg } as const;
