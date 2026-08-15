// Bibliothek. Pull to refresh, swipe a row to delete, tap to play.

import { useCallback, useState } from 'react';
import { FlatList, RefreshControl, Text, View, Pressable, ScrollView } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { api, type Episode } from '../../lib/api';
import { hoursAndMinutes, megabytes } from '../../lib/format';
import { color, space, type as t } from '../../theme';
import EpisodeRow from '../../components/EpisodeRow';

const FILTERS = ['Alle', 'Ungehört', 'Deutsch', 'English', 'Iapetus'] as const;

export default function Bibliothek() {
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [filter, setFilter] = useState<string>('Alle');
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try { setEpisodes((await api.episodes()).episodes); } finally { setRefreshing(false); }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  const total = episodes.reduce((n, e) => n + e.duration, 0);
  const bytes = episodes.reduce((n, e) => n + e.size_bytes, 0);

  return (
    <FlatList
      data={episodes}
      keyExtractor={(e) => e.key}
      contentContainerStyle={{ paddingHorizontal: space.s4, paddingBottom: 160 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} tintColor={color.accent} />}
      ListHeaderComponent={
        <View style={{ paddingTop: 8 }}>
          <Text style={[t.h1, { color: color.text }]}>Bibliothek</Text>
          <Text style={[t.meta, { color: color.neutral600, marginTop: 4 }]}>
            {episodes.length} Folgen · {hoursAndMinutes(total)} · {megabytes(bytes)}
          </Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ gap: space.s2, paddingVertical: space.s3 }}>
            {FILTERS.map((f) => (
              <Pressable key={f} onPress={() => setFilter(f)} style={{
                minHeight: 32, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 999,
                backgroundColor: filter === f ? color.accent : color.neutral100,
              }}>
                <Text style={[t.small, { fontSize: 12.5, color: filter === f ? color.bg : color.neutral800 }]}>{f}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      }
      ItemSeparatorComponent={() => <View style={{ height: space.s3 }} />}
      renderItem={({ item }) => <EpisodeRow episode={item} onDeleted={load} />}
      // TODO empty state (design 1m): keep the heading, one sentence, three
      // dashed ghosts, one primary action. Never a blank screen.
      ListEmptyComponent={null}
    />
  );
}
