// Aufnehmen — the one screen that spends money. The web's #aufnehmen section
// (frontend/index.html + app.js) assembled from the tested pieces: the job
// engine (lib/job), the job/error cards, the cost gate and the prefs sheet.
// Skin: design 1f/1i minus the clipboard card.
//
// The screen holds no job state of its own — everything with a lifetime
// beyond a render lives in useJob. Local state is exactly one flag: whether
// the prefs sheet is open.

import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { api, type Job } from '../../lib/api';
import { specFor } from '../../lib/errors';
import { useJob } from '../../lib/job';
import { usePlayer } from '../../lib/player';
import { prefsLine, usePrefs } from '../../lib/prefs';
import { color, font, hit, opacity, radius, space, type as t } from '../../theme';
import CostSheet from '../../components/CostSheet';
import ErrorCard from '../../components/ErrorCard';
import { Icon } from '../../components/Icon';
import JobCard from '../../components/JobCard';
import PrefsSheet from '../../components/PrefsSheet';

export default function Aufnehmen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const job = useJob((s) => s.job);
  const busy = useJob((s) => s.busy);
  const formError = useJob((s) => s.formError);
  const urlDraft = useJob((s) => s.urlDraft);
  const setUrlDraft = useJob((s) => s.setUrlDraft);
  const article = useJob((s) => s.article);
  const approvalJob = useJob((s) => s.approvalJob);

  // Subscribed, not read once: the sheet changes these and the line under the
  // field has to follow along (web drawPrefsLine).
  const voice = usePrefs((s) => s.voice);
  const language = usePrefs((s) => s.language);
  const persona = usePrefs((s) => s.persona);

  const [prefsOpen, setPrefsOpen] = useState(false);
  const inputRef = useRef<TextInput>(null);

  // The web's setBusy(true) closes the prefs sheet; here busy comes from the
  // store, so the sheet watches it instead.
  useEffect(() => { if (busy) setPrefsOpen(false); }, [busy]);

  const submit = () => {
    const url = urlDraft.trim();
    if (!url) { inputRef.current?.focus(); return; } // no message (web start())
    void useJob.getState().start(); // reads urlDraft and prefs itself
  };

  // Unforced restart with the job's own params; a falsy field falls back to
  // the form/prefs (web restartHandler). NEVER force from here.
  const restart = (j: Job) => {
    void useJob.getState().start({
      url: j.url || undefined,
      voice: j.voice || undefined,
      language: j.language || undefined,
      persona: j.persona || undefined,
    });
  };

  // Dismiss a card; some error kinds also empty the URL field (spec.clearsUrl).
  const clearWith = (clearsUrl: boolean) => {
    useJob.getState().clear();
    if (clearsUrl) useJob.getState().setUrlDraft('');
  };

  // Playback starts BEFORE navigation, like the web's Anhören (app.js:1209-
  // 1213). A failed fetch still navigates: the player screen shows its own
  // gone-state.
  const listen = async (audioId: string) => {
    try {
      const episode = await api.episode(audioId);
      await usePlayer.getState().load(episode);
    } catch {
      // the player screen shows its own gone-state
    }
    router.push(`/folge/${audioId}`);
  };

  // The field carries the blame for errors the URL caused (web is-error).
  const blamesUrl = job?.state === 'error' && !!specFor(job.error_kind).spec.blamesUrl;

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{
        paddingTop: insets.top + space.s2,
        paddingHorizontal: space.s4,
        paddingBottom: 160, // mini-player + tab bar clearance
      }}
    >
      <Text style={[t.h1Hero, { color: color.text }]}>Ein Link.{'\n'}Fünf Minuten Hören.</Text>
      <Text style={[t.body, { color: color.neutral700, maxWidth: 300, marginTop: space.s2 }]}>
        Artikel einfügen, zuhören. Fertige Folgen bleiben gespeichert.
      </Text>

      <TextInput
        ref={inputRef}
        value={urlDraft}
        onChangeText={setUrlDraft}
        editable={!busy}
        placeholder="https://…"
        placeholderTextColor={color.neutral500}
        inputMode="url"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="go"
        onSubmitEditing={submit}
        style={{
          marginTop: space.s4, minHeight: hit.min, paddingHorizontal: 18, fontSize: 16,
          color: color.text,
          backgroundColor: busy ? color.neutral200 : color.neutral100, // disabled look, design 1i
          borderWidth: 1,
          borderColor: formError !== null || blamesUrl ? color.error : color.divider,
          borderRadius: radius.pill,
          opacity: busy ? 0.7 : 1,
        }}
      />

      {formError !== null && (
        // A validation problem with the form — an inline line, NOT a card.
        <Text style={[t.note, { color: color.error, marginTop: space.s2 }]}>{formError}</Text>
      )}

      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={submit}
        style={{
          marginTop: space.s4, minHeight: hit.primary, borderRadius: radius.pill,
          backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center',
          opacity: busy ? opacity.disabled : 1,
        }}
      >
        <Text style={{ fontFamily: font.heading, fontSize: 16, color: color.bg }}>Start</Text>
      </Pressable>

      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={() => setPrefsOpen(true)}
        style={{
          flexDirection: 'row', alignItems: 'center', gap: space.s1,
          minHeight: hit.min, marginTop: space.s3,
          opacity: busy ? opacity.disabled : 1,
        }}
      >
        <Text style={[t.small, { fontSize: 13.5, color: color.neutral700 }]}>
          {prefsLine({ voice, language, persona })}
        </Text>
        <Icon name="chevron" size={18} color={color.neutral700} />
      </Pressable>

      {job && (
        <View style={{ marginTop: space.s4 }}>
          {job.state === 'error' ? (
            <ErrorCard job={job} onRestart={restart} onClear={clearWith} />
          ) : (
            <JobCard job={job} onRestart={restart} onClear={() => clearWith(true)} onListen={listen} />
          )}
        </View>
      )}

      {job && article && (
        // The narration preview (design 1i, web #article): title, host tag,
        // first paragraph. useJob nulls it on clear() and on a new start.
        <View style={{ marginTop: space.s6, gap: space.s2 }}>
          <Text style={[t.h2, { color: color.text }]}>{article.title}</Text>
          {article.host !== '' && (
            <View style={{
              alignSelf: 'flex-start', borderRadius: radius.pill,
              paddingVertical: 3, paddingHorizontal: 10, backgroundColor: color.neutral100,
            }}>
              <Text style={{ fontFamily: font.bodySemi, fontSize: 11, color: color.neutral800 }}>
                {article.host}
              </Text>
            </View>
          )}
          <Text style={{ fontFamily: font.body, fontSize: 14, lineHeight: 24.5, color: color.neutral800 }}>
            {article.paragraph}
          </Text>
        </View>
      )}

      <Text style={[t.note, { color: color.neutral600, marginTop: space.s6 }]}>
        Nicht jede Seite lässt sich abrufen. Wenn nicht, gibt es eine Fehlermeldung
        statt eines erfundenen Artikels.
      </Text>

      <PrefsSheet open={prefsOpen} onClose={() => setPrefsOpen(false)} />

      {approvalJob && (
        <CostSheet job={approvalJob} onAnswer={(p, m) => void useJob.getState().answer(p, m)} />
      )}
    </ScrollView>
  );
}
