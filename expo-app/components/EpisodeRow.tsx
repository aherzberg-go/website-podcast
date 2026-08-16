// One library row (design 1d): 46pt play button left, flexed middle (title,
// meta, progress bar), language tag + duration + trash right. The trash
// button only reports the wish upward — the SCREEN owns the confirm dialog
// and the DELETE call, because a deleted episode has to be paid for again.
//
// Web parity: frontend/app.js episodeRow (1493–1550) + markPlayingRow
// (1555–1579), via REC-LIB §3–4.

import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import type { Episode } from '../lib/api';
import { clock, shortDate } from '../lib/format';
import { useEpisodePosition, usePlayer, useTransportBusy } from '../lib/player';
import { LANGUAGE_LABELS, personaLabel, personaOf } from '../lib/prefs';
import { color, hit, opacity, radius, space, type as t } from '../theme';
import { Icon } from './Icon';

// The web's tag classes as colors (REC-LIB §3): de = tag-accent-2,
// en = tag-accent, fr and anything unknown = tag-neutral.
function languageTint(code: string): { bg: string; ink: string } {
  if (code === 'de') return { bg: color.a2_100, ink: color.a2_800 };
  if (code === 'en') return { bg: color.accent100, ink: color.accent800 };
  return { bg: color.neutral200, ink: color.neutral800 };
}

export default function EpisodeRow({ episode, onDelete }: {
  episode: Episode;
  onDelete: (episode: Episode) => void;   // the screen owns the confirm + API call
}) {
  const router = useRouter();

  // Narrow subscriptions on purpose: the position ticks several times a
  // second while audio plays, and a whole-store subscription re-renders
  // every row per tick. This was fixed once already — do not regress it.
  const isCurrent = usePlayer((s) => s.episode?.key === episode.key);
  const playing = usePlayer((s) => s.playing && s.episode?.key === episode.key);
  const busy = useTransportBusy(episode.key);
  // Live position for the loaded row, the stored one for every other row.
  const seconds = useEpisodePosition(episode.key);
  const { load, toggle } = usePlayer.getState();

  const title = episode.title || episode.host || 'Ohne Titel';
  // Persona is ALWAYS stated, even 'Ausführlich' — one shape; the default
  // style must never be merely the absence of a word (web comment 1513–1516).
  const meta = [personaLabel(personaOf(episode)), shortDate(episode.created), episode.voice]
    .filter(Boolean)
    .join(' · ');
  const language = LANGUAGE_LABELS[episode.language] ?? episode.language;
  const tint = languageTint(episode.language);

  // Web markPlayingRow: the bar shows for the row being played even at 0;
  // any other row shows it only once something is actually heard.
  const showProgress = isCurrent || (seconds > 0 && episode.duration > 0);
  const pct = Math.round(Math.min(1, episode.duration ? seconds / episode.duration : 0) * 100);

  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space.s3,
        paddingVertical: space.s3,
        paddingHorizontal: space.s3,
        borderRadius: radius.lg,
        backgroundColor: isCurrent ? color.surface : color.neutral100,
      }}
    >
      <Pressable
        testID="ep-play"
        accessibilityRole="button"
        accessibilityLabel={`„${episode.title}“ abspielen`}
        onPress={() => (isCurrent ? toggle() : load(episode))}
        disabled={busy}
        hitSlop={8}
        style={{
          width: 46,
          height: 46,
          borderRadius: radius.pill,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: isCurrent ? color.accent : 'transparent',
          borderWidth: isCurrent ? 0 : 1,
          borderColor: color.divider,
          opacity: busy ? opacity.disabled : 1,
        }}
      >
        <Text style={{ color: isCurrent ? color.bg : color.text }}>{playing ? '❙❙' : '▶'}</Text>
      </Pressable>

      {/* The row body opens the player WITHOUT starting audio (web row click,
          app.js:1544). Play and trash sit outside this pressable — the native
          equivalent of the web's stopPropagation. */}
      <Pressable
        testID="ep-open"
        onPress={() => router.push(`/folge/${episode.key}`)}
        style={{ flex: 1, minWidth: 0 }}
      >
        <Text testID="ep-title" numberOfLines={1} style={t.title}>{title}</Text>
        <Text testID="ep-meta" numberOfLines={1} style={[t.meta, { color: color.neutral700 }]}>
          {meta}
        </Text>
        {showProgress && (
          <View
            testID="ep-progress"
            style={{
              height: 4,
              marginTop: space.s2,
              borderRadius: radius.pill,
              backgroundColor: color.neutral300,
              overflow: 'hidden',
            }}
          >
            <View
              testID="ep-progress-fill"
              style={{
                height: 4,
                borderRadius: radius.pill,
                backgroundColor: color.accent,
                width: `${pct}%`,
              }}
            />
          </View>
        )}
      </Pressable>

      <View style={{ alignItems: 'flex-end', gap: space.s1 }}>
        {!!episode.language && (
          <View
            testID="ep-lang"
            style={{
              borderRadius: radius.pill,
              backgroundColor: tint.bg,
              paddingVertical: 3,
              paddingHorizontal: 10,
            }}
          >
            <Text style={[t.meta, { color: tint.ink }]}>{language}</Text>
          </View>
        )}
        <Text
          testID="ep-dur"
          style={[t.meta, { color: color.neutral700, fontVariant: ['tabular-nums'] }]}
        >
          {clock(episode.duration)}
        </Text>
      </View>

      <Pressable
        testID="ep-delete"
        accessibilityRole="button"
        accessibilityLabel={`„${episode.title}“ löschen`}
        onPress={() => onDelete(episode)}
        style={{ minWidth: hit.min, minHeight: hit.min, alignItems: 'center', justifyContent: 'center' }}
      >
        <Icon name="trash" color={color.neutral600} size={20} />
      </Pressable>
    </View>
  );
}
