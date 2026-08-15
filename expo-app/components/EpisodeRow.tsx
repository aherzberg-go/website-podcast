// A library row. The trash button deletes — with a confirm, because a deleted
// episode has to be paid for again.

import { Alert, Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { api, type Episode } from '../lib/api';
import { clock } from '../lib/format';
import { usePlayer } from '../lib/player';
import { color, hit, radius, space, type as t } from '../theme';
import { Icon } from './Icon';

export default function EpisodeRow({ episode, onDeleted }: { episode: Episode; onDeleted: () => void }) {
  const router = useRouter();
  // Narrow subscriptions: position ticks several times a second while audio
  // plays, and a whole-store subscription would re-render every row per tick.
  const isCurrent = usePlayer((s) => s.episode?.key === episode.key);
  const playing = usePlayer((s) => s.playing);
  const { load, toggle } = usePlayer.getState();

  function confirmDelete() {
    Alert.alert('Folge löschen?', 'Beim nächsten Mal muss sie wieder synthetisiert werden.', [
      { text: 'Abbrechen', style: 'cancel' },
      { text: 'Löschen', style: 'destructive', onPress: async () => { await api.remove(episode.key); onDeleted(); } },
    ]);
  }

  return (
    <View style={{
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
      <Pressable onPress={() => router.push(`/folge/${episode.key}`)} style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={t.title}>{episode.title}</Text>
        <Text numberOfLines={1} style={[t.meta, { color: color.neutral700 }]}>
          {episode.host} · {episode.voice} · {clock(episode.duration)}
        </Text>
      </Pressable>
      <Pressable
        onPress={confirmDelete}
        style={{ minWidth: hit.min, minHeight: hit.min, alignItems: 'center', justifyContent: 'center' }}
      >
        <Icon name="trash" color={color.neutral600} size={20} />
      </Pressable>
    </View>
  );
}
