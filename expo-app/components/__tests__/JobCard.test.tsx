// JobCard renders one card per job state; these tests pin the German copy,
// the dispatch, and the three callbacks. The euro amounts are asserted via
// euro() itself, because Intl's de-DE output puts a non-breaking space before
// the € sign — a literal '0,19 €' with an ordinary space would never match.

import { describe, expect, jest, test } from '@jest/globals';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

import JobCard from '../JobCard';
import type { Job } from '../../lib/api';
import { euro } from '../../lib/format';

// A complete snapshot with quiet defaults; each test overrides what it is
// about. Cast as Job so tests can smuggle in states the type does not know
// (the Unknown card exists exactly for those).
function makeJob(overrides: Record<string, unknown> = {}): Job {
  return {
    job_id: 'j1',
    state: 'running',
    stage: '',
    progress: 0,
    has_text: false,
    url: 'https://example.org/artikel',
    voice: 'Iapetus',
    language: 'de',
    persona: 'voll',
    title: '',
    host: '',
    words: 0,
    chars: 0,
    longest_seconds: 0,
    ceiling_seconds: 1800,
    chunks_done: 0,
    chunks_total: 0,
    text_from_cache: false,
    queued: false,
    cost_eur: 0,
    synthesis_eur: 0,
    elapsed: 0,
    ...overrides,
  } as Job;
}

const noop = () => {};

function render(job: Job, handlers: {
  onRestart?: (job: Job) => void;
  onClear?: () => void;
  onListen?: (audioId: string) => void;
} = {}): ReactTestRenderer {
  // React 19 commits asynchronously outside act(); without this wrapper
  // toJSON() would still be null when the assertions run.
  let tree!: ReactTestRenderer;
  act(() => {
    tree = renderer.create(
      <JobCard
        job={job}
        onRestart={handlers.onRestart ?? noop}
        onClear={handlers.onClear ?? noop}
        onListen={handlers.onListen ?? noop}
      />,
    );
  });
  return tree;
}

// Every string leaf of the rendered host tree (toJSON is host-only, so each
// piece of copy appears exactly once).
function texts(tree: ReactTestRenderer): string[] {
  const out: string[] = [];
  const walk = (node: unknown): void => {
    if (node == null) return;
    if (typeof node === 'string') { out.push(node); return; }
    if (Array.isArray(node)) { node.forEach(walk); return; }
    walk((node as { children?: unknown }).children);
  };
  walk(tree.toJSON());
  return out;
}

function countByTestId(tree: ReactTestRenderer, id: string): number {
  let n = 0;
  const walk = (node: unknown): void => {
    if (node == null || typeof node === 'string') return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    const el = node as { props?: { testID?: string }; children?: unknown };
    if (el.props?.testID === id) n += 1;
    walk(el.children);
  };
  walk(tree.toJSON());
  return n;
}

// Fire a button through the instance tree: the first match is the button
// component itself, whose onPress is the handler under test.
function press(tree: ReactTestRenderer, id: string): void {
  const hit = tree.root.findAll(
    (node) => node.props?.testID === id && typeof node.props?.onPress === 'function',
  )[0];
  if (!hit) throw new Error(`no pressable with testID ${id}`);
  (hit.props as { onPress: () => void }).onPress();
}

describe('JobCard', () => {
  test('running + queued: parked wording, Wartet tag', () => {
    const tree = render(makeJob({ state: 'running', queued: true }));
    const all = texts(tree);
    expect(all).toContain('Ein anderer Artikel läuft noch');
    expect(all).toContain('Wartet');
    expect(all).toContain('Startet von selbst, sobald der laufende Artikel fertig ist');
  });

  test('running mid-synthesis: stage line, eta, one pill per chunk', () => {
    const tree = render(makeJob({
      state: 'running',
      has_text: true, text_from_cache: true,
      chunks_done: 6, chunks_total: 12, elapsed: 60,
    }));
    const all = texts(tree);
    expect(all).toContain('Synthese, Chunk 6 von 12');
    // perChunk = 60/6 = 10 s; 6 chunks left → 60 s → '1 min 0 s'
    expect(all).toContain('noch ca. 1 min 0 s');
    expect(all).toContain('Abruf abgeschlossen · Text aus Cache');
    expect(countByTestId(tree, 'chunk-pill')).toBe(12);
  });

  test('pending: six placeholder pills while chunks_total is unknown', () => {
    const tree = render(makeJob({ state: 'pending' }));
    expect(countByTestId(tree, 'placeholder-pill')).toBe(6);
    expect(countByTestId(tree, 'chunk-pill')).toBe(0);
    expect(texts(tree)).toContain('Läuft weiter, wenn du die App wegschiebst.');
  });

  test('awaiting: approval line and the synthesis price', () => {
    const tree = render(makeJob({ state: 'awaiting', synthesis_eur: 0.19, chars: 14200 }));
    const all = texts(tree);
    expect(all).toContain('Wartet auf deine Freigabe');
    expect(all).toContain(`Sprachsynthese ${euro(0.19)}`);
  });

  test('done: chunk summary, Anhören fires onListen with the audio id, Neue URL clears, no MP3 offer', () => {
    const onListen = jest.fn();
    const onClear = jest.fn();
    const tree = render(
      makeJob({
        state: 'done', audio_id: 'abc123def456',
        chunks_done: 12, chunks_total: 12, elapsed: 112, cost_eur: 0.19,
      }),
      { onListen, onClear },
    );
    const all = texts(tree);
    expect(all).toContain('12 von 12 Chunks synthetisiert');
    expect(all).toContain('Anhören');
    expect(all).toContain('In der Bibliothek gespeichert');

    press(tree, 'job-listen');
    expect(onListen).toHaveBeenCalledWith('abc123def456');
    press(tree, 'job-clear');
    expect(onClear).toHaveBeenCalledTimes(1);

    // 'MP3 laden' and 'Teilen' are dropped features — they must not sneak back.
    expect(all.join('\n')).not.toMatch(/MP3/);
    expect(all).not.toContain('Teilen');
  });

  test('cancelled: Doch synthetisieren restarts with the job itself', () => {
    const onRestart = jest.fn();
    const job = makeJob({ state: 'cancelled' });
    const tree = render(job, { onRestart });
    const all = texts(tree);
    expect(all).toContain('Es wurde keine Sprachsynthese gekauft');
    expect(all).toContain('Andere URL');

    press(tree, 'job-restart');
    expect(onRestart).toHaveBeenCalledWith(job);
  });

  test('unknown state: quotes the server verbatim, offers nothing', () => {
    const tree = render(makeJob({ state: 'weird' }));
    const all = texts(tree);
    expect(all).toContain('Der Server meldet „weird“.');

    // No buttons of any kind on this card.
    const buttons = tree.root.findAll(
      (node) => node.props?.accessibilityRole === 'button' && typeof node.props?.onPress === 'function',
    );
    expect(buttons).toHaveLength(0);
  });

  test('error state renders nothing — ErrorCard owns it', () => {
    const tree = render(makeJob({ state: 'error', error: 'Something went wrong.', error_kind: 'synthesis' }));
    expect(tree.toJSON()).toBeNull();
  });
});
