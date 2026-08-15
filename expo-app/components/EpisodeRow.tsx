// A library row. Swipe left to delete — with a confirm, because a deleted
// episode has to be paid for again.

import { Alert, Pressable, Text, View } from 'react-native';
import { Swipeable } from 'react-native-gesture-handler';
import { useRouter } from 'expo-router';
import { api, type Episode } from '../lib/api';
import { clock, usePlayer } from '../lib/player';
import { color, radius, space, type as t } from '../theme';

export default function EpisodeRow({ episode, onDeleted }: { episode: Episode; onDeleted: () => void }) {
  const router = useRouter();
  const { episode: current, playing, load, toggle } = usePlayer();
  const isCurrent = current?.key === episode.key;

  function confirmDelete() {
    Alert.alert('Folge löschen?', 'Beim nächsten Mal muss sie wieder synthetisiert werden.', [
      { text: 'Abbrechen', style: 'cancel' },
      { text: 'Löschen', style: 'destructive', onPress: async () => { await api.remove(episode.key); onDeleted(); } },
    ]);
  }

  return (
    <Swipeable renderRightActions={() => (
      <Pressable onPress={confirmDelete} style={{
        width: 88, borderRadius: radius.lg, backgroundColor: color.error,
        alignItems: 'center', justifyContent: 'center',
      }}>
        <Text style={{ color: '#fff', fontSize: 10.5, fontFamily: 'Figtree_600SemiBold' }}>Löschen</Text>
      </Pressable>
    )}>
      <Pressable onPress={() => router.push(`/folge/${episode.key}`)} style={{
        flexDirection: 'row', alignItems: 'center', gap: space.s3, padding: space.s3,
        borderRadius: radius.lg, backgroundColor: isCurrent ? color.surface : color.neutral100,
      }}>
        <Pressable
          onPress={() => (isCurrent ? toggle() : load(episode))}
          hitSlop={8}
          style={{
            width: 46, height: 46, borderRadius: 999, alignItems: 'center', justifyContent: 'center',
            backgroundColor: isCurrent ? color.accent : 'transparent',
            borderWidth: isCurrent ? 0 : 1, borderColor: color.divider,
          }}
        >
          <Text style={{ color: isCurrent ? color.bg : color.text }}>{isCurrent && playing ? '❙❙' : '▶'}</Text>
        </Pressable>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={t.title}>{episode.title}</Text>
          <Text numberOfLines={1} style={[t.meta, { color: color.neutral700 }]}>
            {episode.host} · {episode.voice} · {clock(episode.duration)}
          </Text>
        </View>
      </Pressable>
    </Swipeable>
  );
}
