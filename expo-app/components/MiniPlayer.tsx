// The docked pill above the tab bar. Tapping it opens the episode; the play
// button inside must not be nested in the same pressable as the row.

import { Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { clock } from '../lib/format';
import { usePlayer } from '../lib/player';
import { color, opacity, radius, space, type as t } from '../theme';

export default function MiniPlayer() {
  const router = useRouter();
  const { episode, playing, position, resumeReady, toggle } = usePlayer();
  if (!episode) return null;

  const pct = Math.min(1, position / Math.max(1, episode.duration));

  return (
    <View style={{
      position: 'absolute', left: space.s3, right: space.s3, bottom: 96,
      flexDirection: 'row', alignItems: 'center', gap: space.s3,
      paddingVertical: 8, paddingHorizontal: 10, borderRadius: radius.pill,
      backgroundColor: color.surface,
      shadowColor: '#2e2b25', shadowOpacity: 0.16, shadowRadius: 10, shadowOffset: { width: 0, height: 3 }, elevation: 4,
    }}>
      {/* Inert while a load is restoring a stored position (resumeReady false):
          toggling then would poke the player mid-restore. Same gate as the
          player screen's transport, same dimming, no spinner. */}
      <Pressable onPress={toggle} disabled={!resumeReady} hitSlop={8} style={{
        width: 40, height: 40, borderRadius: radius.pill, backgroundColor: color.accent,
        alignItems: 'center', justifyContent: 'center',
        opacity: resumeReady ? 1 : opacity.disabled,
      }}>
        <Text style={{ color: color.bg, fontSize: 13 }}>{playing ? '❙❙' : '▶'}</Text>
      </Pressable>
      <Pressable style={{ flex: 1, minWidth: 0 }} onPress={() => router.push(`/folge/${episode.key}`)}>
        <Text numberOfLines={1} style={[t.title, { fontSize: 13 }]}>{episode.title}</Text>
        <View style={{ height: 3, borderRadius: radius.pill, backgroundColor: color.neutral300, marginTop: 5, overflow: 'hidden' }}>
          <View style={{ height: 3, width: `${pct * 100}%`, backgroundColor: color.accent }} />
        </View>
      </Pressable>
      <Text style={[t.meta, { color: color.neutral700, fontVariant: ['tabular-nums'] }]}>{clock(position)}</Text>
    </View>
  );
}
