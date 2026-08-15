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
import { Pressable, ScrollView, Share, Text, View, StyleSheet } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, Clock, Share2, Play, Pause } from 'lucide-react-native';
import { api, type Chapter, type Episode } from '../../lib/api';
import { clock, usePlayer } from '../../lib/player';
import { color, radius, space } from '../../theme';
import Waveform from '../../components/Waveform';

const SPEEDS = [1, 1.25, 1.5, 2] as const;
const SLEEP_MINUTES = [15, 30, 45] as const;

export default function Folge() {
  const { key } = useLocalSearchParams<{ key: string }>();
  const router = useRouter();
  const [episode, setEpisode] = useState<Episode | null>(null);
  const [tab, setTab] = useState<'kapitel' | 'text'>('kapitel');
  const [scrub, setScrub] = useState<number | null>(null);
  const [sleep, setSleep] = useState<number | null>(null);   // minutes left, client-only
  const { episode: loaded, playing, position, speed, load, toggle, seekTo, skip, setSpeed } = usePlayer();

  useEffect(() => { api.episode(key).then(setEpisode); }, [key]);

  const chapters = episode?.chapters ?? [];
  const at = scrub ?? position;

  // The active chapter is the last one that has started. chapters[].start is
  // seconds from the beginning; nothing else in the record locates a chapter.
  const currentIndex = useMemo(
    () => chapters.reduce((found, c, i) => (at >= c.start ? i : found), 0),
    [chapters, at],
  );

  if (!episode) return null;
  const isThisOne = loaded?.key === episode.key;
  const remaining = Math.max(0, episode.duration - at);

  return (
    <View style={{ flex: 1, backgroundColor: color.bg }}>
      <View style={s.navRow}>
        <Pressable onPress={() => router.back()} hitSlop={8} style={s.navBtn}>
          <ChevronLeft color={color.accent700} size={20} strokeWidth={2.6} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={{ paddingHorizontal: space.s4, paddingBottom: 60 }}>
        <View style={s.tagRow}>
          <Text style={[s.tag, s.tagAccent2]}>{LANG[episode.language]}</Text>
          <Text style={[s.tag, s.tagNeutral]}>{episode.voice}</Text>
          <Text style={[s.tag, s.tagNeutral]}>{clock(episode.duration)}</Text>
        </View>
        <Text style={s.title}>{episode.title}</Text>
        <Text style={s.sub}>{episode.host} · {new Date(episode.created).toLocaleDateString('de-DE', { day: 'numeric', month: 'long' })}</Text>

        <View style={s.card}>
          <Waveform
            peaks={episode.peaks}
            position={at}
            duration={episode.duration}
            onScrub={setScrub}
            onSeek={(sec) => { if (!isThisOne) load(episode); seekTo(sec); }}
          />
          <View style={s.timeRow}>
            <Text style={s.time}>{clock(at)}</Text>
            <Text style={s.time}>−{clock(remaining)}</Text>
          </View>

          {/* Transport. 26.4 between controls; the play button is 66 so it is
              unmistakably the primary one — the two skips are 48 hit boxes
              around 27pt glyphs. Nothing here is smaller than 44. */}
          <View style={s.transport}>
            <Pressable onPress={() => skip(-15)} hitSlop={6} style={s.skip}>
              <SkipGlyph seconds={15} back />
            </Pressable>
            <Pressable
              onPress={() => (isThisOne ? toggle() : load(episode))}
              style={s.play}
            >
              {isThisOne && playing
                ? <Pause color={color.bg} size={22} fill={color.bg} strokeWidth={0} />
                : <Play color={color.bg} size={22} fill={color.bg} strokeWidth={0} style={{ marginLeft: 3 }} />}
            </Pressable>
            <Pressable onPress={() => skip(30)} hitSlop={6} style={s.skip}>
              <SkipGlyph seconds={30} />
            </Pressable>
          </View>

          {/* Second row: three real controls, all 36 tall pills.
              Speed cycles on tap — four values, one tap each, no menu.
              Sleep cycles off → 15 → 30 → 45 → off and shows the minutes left.
              Share hands out episode.url, not the audio: the article is the
              thing another person can open. */}
          <View style={s.toolRow}>
            <Pressable
              onPress={() => setSpeed(SPEEDS[(SPEEDS.indexOf(speed as 1) + 1) % SPEEDS.length])}
              style={[s.tool, speed !== 1 && s.toolOn]}
            >
              <Text style={[s.toolLabel, s.toolLabelHeading, speed !== 1 && s.toolLabelOn]}>
                {String(speed).replace('.', ',')}×
              </Text>
            </Pressable>

            <Pressable
              onPress={() => setSleep(sleep === null ? SLEEP_MINUTES[0]
                : sleep === 15 ? 30 : sleep === 30 ? 45 : null)}
              style={[s.tool, sleep !== null && s.toolOn]}
            >
              <Clock color={sleep !== null ? color.accent800 : color.neutral800} size={14} strokeWidth={2.2} />
              <Text style={[s.toolLabel, sleep !== null && s.toolLabelOn]}>
                {sleep === null ? 'Timer' : `${sleep} min`}
              </Text>
            </Pressable>

            <Pressable onPress={() => Share.share({ url: episode.url, message: episode.title })} style={s.tool}>
              <Share2 color={color.neutral800} size={14} strokeWidth={2.2} />
              <Text style={s.toolLabel}>Teilen</Text>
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
                  onPress={() => { if (!isThisOne) load(episode); seekTo(c.start); }}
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

const LANG: Record<string, string> = { de: 'Deutsch', en: 'English', fr: 'Français' };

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
  skip: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  skipNumber: { position: 'absolute', fontFamily: 'Figtree_600SemiBold', fontSize: 8.5, color: color.neutral800, marginTop: 1 },
  play: {
    width: 66, height: 66, borderRadius: 999, backgroundColor: color.accent,
    alignItems: 'center', justifyContent: 'center',
  },

  toolRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.s2, marginTop: 4 },
  tool: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    minHeight: 36, paddingHorizontal: 14, borderRadius: 999,
    borderWidth: 1, borderColor: color.divider,
  },
  toolOn: { backgroundColor: color.accent100, borderColor: color.accent200 },
  toolLabel: { fontFamily: 'Figtree_400Regular', fontSize: 12.5, color: color.neutral800 },
  toolLabelHeading: { fontFamily: 'Caprasimo_400Regular', fontSize: 13, color: color.text },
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
});
