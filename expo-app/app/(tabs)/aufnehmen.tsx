// Aufnehmen — stopgap: URL field plus a Start button. Wave 3 rewrites this
// screen around a job store (job card, prefs sheet, clipboard offer).

import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { api, pollJob, type Job } from '../../lib/api';
import { prefsLine, usePrefs } from '../../lib/prefs';
import { color, font, radius, space, hit, type as t } from '../../theme';
import Sheet from '../../components/Sheet';
import CostSheet from '../../components/CostSheet';

export default function Aufnehmen() {
  const prefs = usePrefs();
  const [url, setUrl] = useState('');
  const [job, setJob] = useState<Job | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const stop = useRef<(() => void) | undefined>(undefined);

  useEffect(() => () => stop.current?.(), []);

  async function start(target: string) {
    setFormError(null);
    try {
      const { job_id } = await api.process({
        url: target, voice: prefs.voice, language: prefs.language, persona: prefs.persona,
        confirm: true,   // park before paying — CostSheet releases it
      });
      stop.current = pollJob(job_id, setJob, () => {});
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    }
  }

  function submit() {
    const target = url.trim();
    if (target && !busy) start(target);
  }

  const busy = job?.state === 'running' || job?.state === 'pending' || job?.state === 'awaiting';

  return (
    <View style={{ flex: 1, paddingHorizontal: space.s4, paddingTop: 8 }}>
      <Text style={[t.h1Hero, { color: color.text }]}>Ein Link.{'\n'}Fünf Minuten Hören.</Text>
      <Text style={[t.small, { color: color.neutral700, maxWidth: 300, marginTop: space.s2 }]}>
        Artikel einfügen, zuhören. Fertige Folgen bleiben gespeichert.
      </Text>

      <TextInput
        value={url}
        onChangeText={(v) => { setUrl(v); setFormError(null); }}
        editable={!busy}
        placeholder="https://…"
        placeholderTextColor={color.neutral500}
        inputMode="url"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="go"
        onSubmitEditing={submit}
        style={{
          marginTop: space.s4, minHeight: hit.primary, paddingHorizontal: 18, fontSize: 16,
          backgroundColor: busy ? color.neutral200 : color.neutral100,
          borderWidth: 1, borderColor: color.divider, borderRadius: radius.pill,
          opacity: busy ? 0.7 : 1,
        }}
      />

      {formError && (
        <Text style={[t.note, { color: color.error, marginTop: space.s2 }]}>{formError}</Text>
      )}

      <Pressable disabled={busy} onPress={submit} style={[primary, { opacity: busy ? 0.45 : 1 }]}>
        <Text style={primaryLabel}>Start</Text>
      </Pressable>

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
        <Text style={{ ...t.note, color: color.neutral600 }}>Kommt gleich — Stimme, Sprache, Stil.</Text>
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
const primaryLabel = { fontFamily: font.heading, fontSize: 16, color: color.bg } as const;
