// The library's filter chips and its summary line, ported from the web
// (frontend/app.js:1437-1470; spec REC-LIB §1, §2, §5). Pure functions: the
// web kept `activeFilter` as module state, here the active filter is an
// argument so the screen owns its own selection.

import type { Episode } from './api';
import { count, hoursAndMinutes, megabytes } from './format';
import { languageTag, personaLabel, personaOf } from './prefs';
import { positionOf } from './positions';

export type Filter = {
  kind: 'all' | 'unheard' | 'language' | 'voice' | 'persona';
  value: string;
  label: string;
};

/* Chips are compared by what they filter on, not by label or identity —
   filtersFor() builds fresh objects on every fetch. filterId doubles as the
   list key. */
export const filterId = (f: Filter): string => `${f.kind}:${f.value}`;
export const sameFilter = (a: Filter, b: Filter): boolean =>
  a.kind === b.kind && a.value === b.value;

// The chip label is the tag table's label — one fallback rule (unknown code →
// the code itself), owned by prefs.languageTag.
const languageLabel = (code: string): string => languageTag(code).label;

/* Alle · Ungehört · one chip per language, voice and style present. Derived
   from the list rather than from the static tables: a filter for a language
   or a style you have never used narrows to nothing and is only in the way.
   Set insertion order = first appearance in the (newest-first) list. Language
   and voice skip empty fields via filter(Boolean); styles go through
   personaOf, so every episode contributes a persona chip — empty means voll. */
export function filtersFor(episodes: Episode[]): Filter[] {
  const languages = [...new Set(episodes.map((e) => e.language).filter(Boolean))];
  const voices = [...new Set(episodes.map((e) => e.voice).filter(Boolean))];
  const styles = [...new Set(episodes.map(personaOf))];
  return [
    { kind: 'all', value: '', label: 'Alle' },
    { kind: 'unheard', value: '', label: 'Ungehört' },
    ...languages.map((l): Filter => ({ kind: 'language', value: l, label: languageLabel(l) })),
    ...voices.map((v): Filter => ({ kind: 'voice', value: v, label: v })),
    ...styles.map((p): Filter => ({ kind: 'persona', value: p, label: personaLabel(p) })),
  ];
}

/* "Ungehört" means no remembered position — strict === 0, no threshold: any
   positive stored position, even a fraction of a second, counts as heard.
   Language and voice compare the raw field; persona goes through personaOf,
   so pre-persona records (empty persona) match the Ausführlich chip. */
export function matchesFilter(episode: Episode, filter: Filter): boolean {
  if (filter.kind === 'unheard') return positionOf(episode.key) === 0;
  if (filter.kind === 'language') return episode.language === filter.value;
  if (filter.kind === 'voice') return episode.voice === filter.value;
  if (filter.kind === 'persona') return personaOf(episode) === filter.value;
  return true;
}

/* The whole library, not the filtered view: the heading says what is stored,
   and a count that shrank with the filter would read as episodes
   disappearing. */
export function summaryLine(episodes: Episode[]): string {
  if (!episodes.length) return '';
  const seconds = episodes.reduce((sum, e) => sum + (e.duration || 0), 0);
  const bytes = episodes.reduce((sum, e) => sum + (e.size_bytes || 0), 0);
  const folgen = episodes.length === 1 ? '1 Folge' : `${count(episodes.length)} Folgen`;
  return `${folgen} · ${hoursAndMinutes(seconds)} · ${megabytes(bytes)}`;
}
