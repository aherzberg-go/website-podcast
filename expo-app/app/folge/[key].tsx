// Folge — the player. Rename to app/folge/[key].tsx.
//
// Reads only fields that exist on backend/store.py :: Episode —
//   key, url, host, title, created, voice, language, persona,
//   chars, words, duration, size_bytes, cost_eur,
//   peaks: number[], chunk_seconds: number[], chapters: {title, start}[], text
// There is no audio_id on the record — the MP3 is filed under `key`.
// Nothing else. Where the design wanted something the record does not carry,
// there is a NOT IN THE RECORD note instead of an invented field.

import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View, StyleSheet } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, Play, Pause } from 'lucide-react-native';
import { api, type Chapter, type Episode } from '../../lib/api';
import { LANGUAGE_LABELS } from '../../lib/prefs';
import { clock, longDate } from '../../lib/format';
import { useJob } from '../../lib/job';
import { SPEEDS, useEpisodePosition, usePlayer, useTransportBusy } from '../../lib/player';
import { color, font, opacity, radius, space } from '../../theme';
import Waveform from '../../components/Waveform';

export default function Folge() {
  const { key } = useLocalSearchParams<{ key: string }>();
  const router = useRouter();
  const [episode, setEpisode] = useState<Episode | null>(null);
  const [tab, setTab] = useState<'kapitel' | 'text'>('kapitel');
  const [scrub, setScrub] = useState<number | null>(null);
  const { episode: loaded, playing, speed, load, toggle, seekTo, setSpeed } = usePlayer();

  // A load for THIS episode is restoring its stored position: the transport
  // is inert until resumeReady flips (the store self-gates too — this is the
  // cosmetic half). When the episode is NOT loaded the controls stay live —
  // they trigger the load.
  const busy = useTransportBusy(key);

  // Where this screen's episode stands (web playerTime, app.js:1721-1723):
  // the live position only if it is the loaded one, the remembered one
  // otherwise — which is what a screen opened cold shows. The clock, the
  // waveform, the skips and the current chapter all read this one value.
  // (The hook is called unconditionally — `scrub ?? hook()` would skip it.)
  const atLive = useEpisodePosition(key);
  const at = scrub ?? atLive;

  useEffect(() => { api.episode(key).then(setEpisode); }, [key]);

  const chapters = episode?.chapters ?? [];
  const isThisOne = !!episode && loaded?.key === episode.key;

  // The active chapter is the last one that has started — and NONE before the
  // first one starts, like the web (currentChapter, app.js:1695-1701 → -1).
  const currentIndex = useMemo(
    () => chapters.reduce((found, c, i) => (at >= c.start ? i : found), -1),
    [chapters, at],
  );

  if (!episode) return null;
  const remaining = Math.max(0, episode.duration - at);

  // Every control acts on this episode, so any of them starting it is enough
  // (web seekHere, app.js:1762-1765). Seeking an episode that is not loaded
  // means loading it AT that time — one call, load(episode, sec), so the
  // tapped time replaces the stored resume rather than seeking twice.
  const seekHere = (sec: number) => {
    if (busy) return;
    if (isThisOne) seekTo(sec);
    else load(episode, sec);
  };

  return (
    <View style={{ flex: 1, backgroundColor: color.bg }}>
      <View style={s.navRow}>
        <Pressable onPress={() => router.back()} hitSlop={8} style={s.navBtn}>
          <ChevronLeft color={color.accent700} size={20} strokeWidth={2.6} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={{ paddingHorizontal: space.s4, paddingBottom: 60 }}>
        <View style={s.tagRow}>
          <Text style={[s.tag, s.tagAccent2]}>{LANGUAGE_LABELS[episode.language] ?? episode.language}</Text>
          <Text style={[s.tag, s.tagNeutral]}>{episode.voice}</Text>
          <Text style={[s.tag, s.tagNeutral]}>{clock(episode.duration)}</Text>
        </View>
        <Text style={s.title}>{episode.title}</Text>
        <Text style={s.sub}>{episode.host} · {longDate(episode.created)}</Text>

        <View style={s.card}>
          <Waveform
            peaks={episode.peaks}
            position={at}
            duration={episode.duration}
            onScrub={busy ? undefined : setScrub}
            onSeek={seekHere}
          />
          <View style={s.timeRow}>
            <Text style={s.time}>{clock(at)}</Text>
            <Text style={s.time}>−{clock(remaining)}</Text>
          </View>

          {/* Transport. 26.4 between controls; the play button is 66 so it is
              unmistakably the primary one — the two skips are 48 hit boxes
              around 27pt glyphs. Nothing here is smaller than 44. */}
          <View style={s.transport}>
            <Pressable onPress={() => seekHere(at - 15)} hitSlop={6} disabled={busy} style={[s.skip, busy && s.dim]}>
              <SkipGlyph seconds={15} back />
            </Pressable>
            <Pressable
              onPress={() => (isThisOne ? toggle() : load(episode))}
              disabled={busy}
              style={[s.play, busy && s.dim]}
            >
              {isThisOne && playing
                ? <Pause color={color.bg} size={22} fill={color.bg} strokeWidth={0} />
                : <Play color={color.bg} size={22} fill={color.bg} strokeWidth={0} style={{ marginLeft: 3 }} />}
            </Pressable>
            <Pressable onPress={() => seekHere(at + 30)} hitSlop={6} disabled={busy} style={[s.skip, busy && s.dim]}>
              <SkipGlyph seconds={30} />
            </Pressable>
          </View>

          {/* Second row: the speed pill, 36 tall.
              Speed cycles on tap — four values, one tap each, no menu. */}
          <View style={s.toolRow}>
            <Pressable
              onPress={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed as 1) + 1) % SPEEDS.length])}
              style={[s.tool, speed !== 1 && s.toolOn]}
            >
              <Text style={[s.toolLabel, speed !== 1 && s.toolLabelOn]}>
                {String(speed).replace('.', ',')}×
              </Text>
            </Pressable>
          </View>
        </View>

        {/* 3f: the model may emit no chapters. Then there is no segmented
            control and no empty Kapitel panel — the transcript takes the
            whole screen. Never render a chapter block with nothing in it. */}
        {chapters.length > 0 && (
          <View style={s.seg}>
            {(['kapitel', 'text'] as const).map((t) => (
              <Pressable key={t} onPress={() => setTab(t)} style={[s.segOpt, tab === t && s.segOptOn]}>
                <Text style={[s.segLabel, tab === t && s.segLabelOn]}>
                  {t === 'kapitel' ? 'Kapitel' : 'Text zum Mitlesen'}
                </Text>
              </Pressable>
            ))}
          </View>
        )}

        {chapters.length > 0 && tab === 'kapitel' ? (
          <View style={{ marginTop: space.s3 }}>
            {chapters.map((c: Chapter, i) => {
              const on = i === currentIndex;
              return (
                <Pressable
                  key={`${c.start}-${i}`}
                  onPress={() => seekHere(c.start)}
                  disabled={busy}
                  style={[s.chapter, i === chapters.length - 1 && { borderBottomWidth: 0 }]}
                >
                  <Text style={[s.chapterTime, on && s.chapterOn]}>{clock(c.start)}</Text>
                  <Text style={[s.chapterTitle, on && s.chapterOn]}>{c.title}</Text>
                  {on && <Play color={color.accent700} size={14} fill={color.accent700} strokeWidth={0} style={{ marginLeft: 'auto' }} />}
                </Pressable>
              );
            })}
          </View>
        ) : (
          // NOT IN THE RECORD: there is no way to follow along.
          // Episode.chapters is [{title, start}] — a time, no character or byte
          // offset — and Episode.text is one string with no marks in it. So the
          // transcript cannot be split per chapter, scrolled to the current
          // chapter, or highlighted word by word without a backend change
          // (store the offsets the narration step already computes;
          // chunk_seconds gives per-chunk durations but carries no text
          // boundaries, so it does not close the gap either).
          // Until then this is a plain, honest scroll. Do not fake it.
          <Text style={s.transcript}>{episode.text}</Text>
        )}

        {/* The only path that buys speech again (REC-PLAYER §6): a FORCED job
            with this episode's own parameters. Navigation first, then start —
            the web's order (location.hash, then start). No approval UI here:
            a forced job always parks at awaiting, so the sheet appears by
            itself on the Aufnehmen screen. */}
        <Pressable
          onPress={() => {
            router.push('/aufnehmen');
            // The param mapping (incl. pre-persona records → voll) lives in
            // the store; forced is the one flag this button owns.
            void useJob.getState().startFrom(episode, true);
          }}
          style={s.resynth}
        >
          <Text style={s.resynthLabel}>Neu synthetisieren</Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

/** The circular-arrow-with-a-number glyph. Lucide has no 15/30 variant, so it
 *  is RotateCcw / RotateCw with the number set inside it. */
function SkipGlyph({ seconds, back }: { seconds: number; back?: boolean }) {
  return (
    <View style={{ width: 27, height: 27, alignItems: 'center', justifyContent: 'center' }}>
      {/* eslint-disable-next-line */}
      {back
        ? <RotateCcwIcon />
        : <RotateCwIcon />}
      <Text style={s.skipNumber}>{seconds}</Text>
    </View>
  );
}
// Imported separately to keep the glyph readable.
import { RotateCcw as RotateCcwIcon, RotateCw as RotateCwIcon } from 'lucide-react-native';


const s = StyleSheet.create({
  navRow: { height: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8 },
  navBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },

  tagRow: { flexDirection: 'row', gap: space.s2, marginBottom: space.s3 },
  tag: { fontFamily: 'Figtree_400Regular', fontSize: 11, paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999, overflow: 'hidden' },
  tagAccent2: { backgroundColor: color.a2_100, color: color.a2_800 },
  tagNeutral: { backgroundColor: color.neutral100, color: color.neutral800 },

  title: { fontFamily: 'Caprasimo_400Regular', fontSize: 26, lineHeight: 28.6, letterSpacing: -0.4, color: color.text },
  sub: { fontFamily: 'Figtree_400Regular', fontSize: 12.5, color: color.neutral600, marginTop: 6, marginBottom: space.s4 },

  card: { padding: space.s4, borderRadius: radius.card, backgroundColor: color.surface, gap: space.s3 },
  timeRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: -6 },
  time: { fontFamily: 'Figtree_400Regular', fontSize: 11.5, color: color.neutral700, fontVariant: ['tabular-nums'] },

  transport: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.s6 },
  dim: { opacity: opacity.disabled },
  skip: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  skipNumber: { position: 'absolute', fontFamily: 'Figtree_600SemiBold', fontSize: 8.5, color: color.neutral800, marginTop: 1 },
  play: {
    width: 66, height: 66, borderRadius: 999, backgroundColor: color.accent,
    alignItems: 'center', justifyContent: 'center',
  },

  toolRow: { flexDirection: 'row', alignItems: 'center', marginTop: 4 },
  tool: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    minHeight: 36, paddingHorizontal: 14, borderRadius: 999,
    borderWidth: 1, borderColor: color.divider,
  },
  toolOn: { backgroundColor: color.accent100, borderColor: color.accent200 },
  toolLabel: { fontFamily: font.heading, fontSize: 13, color: color.text },
  toolLabelOn: { color: color.accent800 },

  seg: {
    flexDirection: 'row', marginTop: space.s6, padding: 3,
    borderRadius: 999, backgroundColor: color.neutral200,
  },
  segOpt: { flex: 1, minHeight: 38, alignItems: 'center', justifyContent: 'center', borderRadius: 999 },
  segOptOn: { backgroundColor: color.bg },
  segLabel: { fontFamily: 'Figtree_400Regular', fontSize: 13.5, color: color.neutral700 },
  segLabelOn: { fontFamily: 'Figtree_600SemiBold', color: color.text },

  chapter: {
    flexDirection: 'row', alignItems: 'center', gap: space.s3,
    paddingVertical: 13, borderBottomWidth: 1, borderBottomColor: color.divider,
  },
  chapterTime: { fontFamily: 'Figtree_400Regular', fontSize: 14, color: color.neutral600, fontVariant: ['tabular-nums'] },
  chapterTitle: { fontFamily: 'Figtree_400Regular', fontSize: 14, color: color.text, flexShrink: 1 },
  chapterOn: { fontFamily: 'Figtree_600SemiBold', color: color.accent700 },

  transcript: {
    fontFamily: 'Figtree_400Regular', fontSize: 14, lineHeight: 24.5,
    color: color.neutral800, marginTop: space.s4,
  },

  // Ghost button: no background, no border — just the accent label.
  resynth: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: space.s6 },
  resynthLabel: { fontFamily: font.heading, fontSize: 15, color: color.accent700 },
});
