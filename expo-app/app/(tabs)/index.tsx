// Bibliothek — the start screen. The web's #bibliothek section (spec REC-LIB;
// skin: design 1d, empty state 1m) rebuilt on the tested pieces: filter logic
// in lib/filters, the row in components/EpisodeRow.
//
// Server order, no client sort. The list is fetched on every focus and by
// pull-to-refresh; between fetches, chips filter the cached array in memory.

import { useCallback, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { api, type Episode } from '../../lib/api';
import { filtersFor, matchesFilter, summaryLine, type Filter } from '../../lib/filters';
import { euro } from '../../lib/format';
import { usePlayer } from '../../lib/player';
import { usePositions } from '../../lib/positions';
import { color, font, hit, radius, space, type as t } from '../../theme';
import EpisodeRow from '../../components/EpisodeRow';

const ALLE: Filter = { kind: 'all', value: '', label: 'Alle' };

// Chips are compared by what they filter on, not by label or identity —
// filtersFor() builds fresh objects on every fetch.
const sameFilter = (a: Filter, b: Filter) => a.kind === b.kind && a.value === b.value;

export default function Bibliothek() {
  const insets = useSafeAreaInsets();
  const router = useRouter();

  const [episodes, setEpisodes] = useState<Episode[]>([]);
  // 'loading' only before the very first answer; afterwards the screen always
  // shows the last known truth ('ok') or the unreachable note.
  const [status, setStatus] = useState<'loading' | 'ok' | 'unreachable'>('loading');
  const [activeFilter, setActiveFilter] = useState<Filter>(ALLE);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    let eps: Episode[];
    try {
      eps = (await api.episodes()).episodes ?? [];
    } catch {
      // The previous list is cleared, not kept: a stale list under a fresh
      // note would claim knowledge the app no longer has (web
      // libraryUnreachable, app.js:1607-1615).
      setEpisodes([]);
      setStatus('unreachable');
      return;
    }
    setEpisodes(eps);
    setStatus('ok');
    // Self-heal (web loadLibrary, app.js:1621-1626): if the active chip no
    // longer exists — the last English episode was deleted, say — reset to
    // Alle, otherwise the list would look empty with no way to tell why.
    setActiveFilter((current) =>
      filtersFor(eps).some((f) => sameFilter(f, current)) ? current : ALLE);
  }, []);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  // Only a pull shows the spinner; a focus refetch is silent (web parity —
  // showing the list is not an activity).
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try { await load(); } finally { setRefreshing(false); }
  }, [load]);

  // Delete (web confirmRemoval, app.js:1630-1681). SERVER FIRST — nothing
  // local is discarded until it answers; a failed DELETE leaves the row, the
  // position and the player exactly as they were.
  const confirmRemoval = useCallback((episode: Episode) => {
    Alert.alert(
      `„${episode.title || 'Diese Folge'}“ löschen?`,
      'Audio und Eintrag verschwinden aus der Bibliothek. Zurückholen lässt sich '
      + 'die Folge nur, indem sie neu synthetisiert wird — und das kostet wieder '
      + `${euro(episode.cost_eur || 0)}.`,
      [
        { text: 'Abbrechen', style: 'cancel' },
        {
          text: 'Löschen',
          style: 'destructive',
          onPress: () => void (async () => {
            try {
              await api.remove(episode.key);
            } catch {
              Alert.alert(`„${episode.title || 'Die Folge'}“ konnte nicht gelöscht werden. Sie ist unverändert da.`);
              return;
            }
            if (usePlayer.getState().episode?.key === episode.key) usePlayer.getState().stop();
            // Forget the position, so a re-synthesized episode is unheard again.
            usePositions.getState().forget(episode.key);
            await load();
          })(),
        },
      ],
    );
  }, [load]);

  const summary = summaryLine(episodes);
  // With zero episodes no chips render at all (web renderFilters,
  // app.js:1477) — "Alle" and "Ungehört" over nothing are only in the way.
  const filters = episodes.length ? filtersFor(episodes) : [];
  const shown = episodes.filter((e) => matchesFilter(e, activeFilter));

  return (
    <FlatList
      data={shown}
      keyExtractor={(e) => e.key}
      contentContainerStyle={{
        paddingTop: insets.top + space.s2, // the H1 must not underlap the status bar
        paddingHorizontal: space.s4,
        paddingBottom: 160, // mini-player + tab bar clearance
      }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={color.accent} />}
      ListHeaderComponent={
        <View>
          <Text style={[t.h1, { color: color.text }]}>Bibliothek</Text>
          {summary !== '' && (
            <Text style={[t.meta, { color: color.neutral600, marginTop: 4 }]}>{summary}</Text>
          )}
          {filters.length > 0 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: space.s2, paddingVertical: space.s3 }}
            >
              {filters.map((f) => {
                const selected = sameFilter(f, activeFilter);
                return (
                  <Pressable
                    key={`${f.kind}:${f.value}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    onPress={() => setActiveFilter(f)}
                    style={{
                      minHeight: 32, justifyContent: 'center',
                      paddingHorizontal: 14, borderRadius: radius.pill,
                      backgroundColor: selected ? color.accent : color.neutral100,
                    }}
                  >
                    <Text style={[t.small, { fontSize: 12.5, color: selected ? color.bg : color.neutral800 }]}>
                      {f.label}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </View>
      }
      ItemSeparatorComponent={() => <View style={{ height: space.s3 }} />}
      renderItem={({ item }) => <EpisodeRow episode={item} onDelete={confirmRemoval} />}
      ListEmptyComponent={
        status === 'unreachable' ? (
          <Text style={[t.note, { color: color.neutral700, marginTop: space.s4 }]}>
            Die Bibliothek lässt sich gerade nicht laden. Die Folgen sind nicht weg — der
            Server antwortet nur nicht.
          </Text>
        ) : status === 'loading' ? null : episodes.length > 0 ? (
          // The filter emptied the list; the library itself is not empty
          // (web renderLibrary, app.js:1592-1596).
          <Text style={[t.note, { color: color.neutral700, marginTop: space.s4 }]}>
            Keine Folge passt zu diesem Filter.
          </Text>
        ) : (
          // Empty library — design 1m with the WEB copy: this app streams, so
          // the design's "spielt ohne Netz" would be a false promise.
          <View style={{ marginTop: space.s4 }}>
            <Text style={[t.body, { color: color.neutral700, maxWidth: 300 }]}>
              Noch keine Folgen. Was du synthetisierst, liegt danach hier — und bleibt gespeichert.
            </Text>
            <View style={{ marginTop: space.s4, gap: space.s2 }}>
              {[1, 0.6, 0.3].map((ghost) => (
                <View
                  key={ghost}
                  style={{
                    height: 72, borderRadius: radius.lg, opacity: ghost,
                    borderWidth: 1.5, borderStyle: 'dashed', borderColor: color.neutral300,
                  }}
                />
              ))}
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={() => router.navigate('/aufnehmen')}
              style={{
                marginTop: space.s6, minHeight: hit.primary, borderRadius: radius.pill,
                backgroundColor: color.accent, alignItems: 'center', justifyContent: 'center',
              }}
            >
              <Text style={{ fontFamily: font.heading, fontSize: 16, color: color.bg }}>
                Erste Folge aufnehmen
              </Text>
            </Pressable>
          </View>
        )
      }
    />
  );
}
