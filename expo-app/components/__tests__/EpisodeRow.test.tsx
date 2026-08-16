// EpisodeRow pins the web row contract (REC-LIB §3–4): the meta line ALWAYS
// states the persona (a pre-persona record reads as Ausführlich, never as the
// absence of a word), the title falls back host → 'Ohne Titel', the progress
// bar is driven by the stored position — shown regardless for the loaded row —
// and the trash button only reports upward: the screen owns confirm + delete.

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

// lib/prefs and lib/positions read AsyncStorage at module level — same
// in-memory stand-in every other test uses.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

// lib/player imports expo-audio at module level; rendering a row never
// touches the native player, so stubs are enough.
jest.mock('expo-audio', () => ({
  setAudioModeAsync: jest.fn(async () => {}),
  createAudioPlayer: jest.fn(),
}));

const mockPush = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));

// lucide-react-native ships untranspiled ESM that jest-expo's transform list
// does not cover; the Icon wrapper is one line, so stub it out here.
jest.mock('../Icon', () => ({ Icon: () => null }));

import EpisodeRow from '../EpisodeRow';
import type { Episode } from '../../lib/api';
import { usePlayer } from '../../lib/player';
import { usePositions } from '../../lib/positions';

// A complete record with quiet defaults; each test overrides what it is
// about. Cast so tests can smuggle in pre-persona shapes (persona: '').
function makeEpisode(overrides: Record<string, unknown> = {}): Episode {
  return {
    key: 'k1',
    url: 'https://example.org/artikel',
    host: 'example.org',
    title: 'Ein Artikel',
    created: '2026-08-15T10:00:00',
    voice: 'Iapetus',
    language: 'de',
    persona: 'voll',
    chars: 1000,
    words: 200,
    duration: 300,
    size_bytes: 1_000_000,
    cost_eur: 0.2,
    peaks: [],
    chunk_seconds: [],
    chapters: [],
    ...overrides,
  } as Episode;
}

function render(episode: Episode, onDelete: (e: Episode) => void = () => {}): ReactTestRenderer {
  // React 19 commits asynchronously outside act(); without this wrapper
  // toJSON() would still be null when the assertions run.
  let tree!: ReactTestRenderer;
  act(() => {
    tree = renderer.create(<EpisodeRow episode={episode} onDelete={onDelete} />);
  });
  return tree;
}

const byTestId = (tree: ReactTestRenderer, id: string) =>
  tree.root.findAll((n) => n.props?.testID === id);

/** The single string child of the Text with this testID. */
function textOf(tree: ReactTestRenderer, id: string): string {
  const node = byTestId(tree, id)[0];
  if (!node) throw new Error(`no element with testID ${id}`);
  return String(node.props.children);
}

beforeEach(() => {
  mockPush.mockClear();
  // Both stores are module-level and shared across tests: park the player on
  // nothing and the positions on an empty, already-hydrated map. In act(),
  // because trees from earlier tests are still mounted and re-render on this.
  act(() => {
    usePlayer.setState({ episode: null, playing: false, position: 0, resumeReady: false });
    usePositions.setState({ map: {}, hydrated: true });
  });
});

describe('EpisodeRow', () => {
  it('meta line states the persona even on a pre-persona record', () => {
    // Eight days ago, so shortDate resolves to a real date, not heute/gestern.
    const created = new Date(Date.now() - 8 * 86400000).toISOString();
    const tree = render(makeEpisode({ persona: '', created, voice: 'Iapetus' }));
    const meta = textOf(tree, 'ep-meta');
    expect(meta.startsWith('Ausführlich · ')).toBe(true);
    expect(meta.endsWith(' · Iapetus')).toBe(true);
  });

  it('title falls back to the host, then to Ohne Titel', () => {
    expect(textOf(render(makeEpisode({ title: '' })), 'ep-title')).toBe('example.org');
    expect(textOf(render(makeEpisode({ title: '', host: '' })), 'ep-title')).toBe('Ohne Titel');
  });

  it('hides the progress bar when nothing is stored for the episode', () => {
    const tree = render(makeEpisode());
    expect(byTestId(tree, 'ep-progress')).toHaveLength(0);
  });

  it('shows the stored position as a width: 30 of 300 seconds is 10%', () => {
    act(() => { usePositions.setState({ map: { k1: 30 }, hydrated: true }); });
    const tree = render(makeEpisode({ key: 'k1', duration: 300 }));
    const fill = byTestId(tree, 'ep-progress-fill')[0];
    expect(fill.props.style.width).toBe('10%');
  });

  it('always shows the bar for the loaded row, even at position 0', () => {
    const episode = makeEpisode();
    act(() => { usePlayer.setState({ episode, playing: false, position: 0, resumeReady: true }); });
    const tree = render(episode);
    const fill = byTestId(tree, 'ep-progress-fill')[0];
    expect(fill.props.style.width).toBe('0%');
  });

  it('trash reports the wish upward with the whole episode', () => {
    const onDelete = jest.fn();
    const episode = makeEpisode();
    const tree = render(episode, onDelete);
    const hit = tree.root.findAll(
      (n) => n.props?.testID === 'ep-delete' && typeof n.props?.onPress === 'function',
    )[0];
    act(() => { (hit.props as { onPress: () => void }).onPress(); });
    expect(onDelete).toHaveBeenCalledWith(episode);
  });
});
