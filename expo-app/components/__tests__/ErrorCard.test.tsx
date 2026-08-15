// ErrorCard is pure presentation over lib/errors' table. These tests pin the
// contract per kind: the tag, the exact button set, and the numbers the card
// quotes — the things the web's renderError promises (app.js:1332-1392).

import { describe, expect, jest, test } from '@jest/globals';
import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));

import * as Clipboard from 'expo-clipboard';
import ErrorCard from '../ErrorCard';
import type { Job } from '../../lib/api';
import { color } from '../../theme';

// Everything jobs.snapshot() always carries, so a test only names what it is
// about. `as Job` because error_kind also takes the app-made kinds ('gone')
// the wire type does not know.
const base = {
  state: 'error', job_id: 'j1', stage: 'Fehler', progress: 0, has_text: false,
  url: 'https://example.com/artikel', voice: 'Iapetus', language: 'de', persona: 'voll',
  title: '', host: 'example.com', words: 0, chars: 0,
  longest_seconds: 0, ceiling_seconds: 1800,
  chunks_done: 0, chunks_total: 0, text_from_cache: false, queued: false,
  cost_eur: 0, synthesis_eur: 0, elapsed: 0,
  error: 'Something failed.',
};
const job = (over: Partial<Record<keyof Job, unknown>> = {}): Job =>
  ({ ...base, ...over }) as unknown as Job;

type Handlers = { onRestart?: (job: Job) => void; onClear?: (clearsUrl: boolean) => void };

function render(j: Job, handlers: Handlers = {}): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(createElement(ErrorCard, {
      job: j,
      onRestart: handlers.onRestart ?? (() => {}),
      onClear: handlers.onClear ?? (() => {}),
    }));
  });
  return tree;
}

// Every Pressable in the card carries accessibilityLabel = its visible label.
// The Set dedupes the memo/forwardRef double instance react-test-renderer
// reports for one Pressable.
const buttonLabels = (tree: ReactTestRenderer): string[] => [
  ...new Set(
    tree.root
      .findAll((n) => n.props.accessibilityRole === 'button' && typeof n.props.accessibilityLabel === 'string')
      .map((n) => n.props.accessibilityLabel as string),
  ),
];

function button(tree: ReactTestRenderer, label: string): ReactTestInstance {
  const hit = tree.root.findAll(
    (n) => n.props.accessibilityRole === 'button' && n.props.accessibilityLabel === label,
  )[0];
  if (!hit) throw new Error(`Kein Button "${label}" — da sind: ${buttonLabels(tree).join(', ')}`);
  return hit;
}

const rendered = (tree: ReactTestRenderer): string => JSON.stringify(tree.toJSON());

describe('ErrorCard', () => {
  test('retrieval: tag, retry + Andere URL, meta says keine Kosten', () => {
    const tree = render(job({
      error_kind: 'retrieval', elapsed: 62,
      error: 'Could not retrieve content from this URL.',
    }));
    const s = rendered(tree);
    expect(s).toContain('Abruf fehlgeschlagen');
    expect(s).toContain('Could not retrieve content from this URL.');
    expect(s).toContain('keine Kosten');
    expect(buttonLabels(tree)).toEqual(['Erneut versuchen', 'Andere URL']);
  });

  test('retrieval: retry hands the job itself back', () => {
    const onRestart = jest.fn();
    const j = job({ error_kind: 'retrieval' });
    const tree = render(j, { onRestart });
    act(() => { button(tree, 'Erneut versuchen').props.onPress(); });
    expect(onRestart).toHaveBeenCalledWith(j);
  });

  test('auth: copy + retry, no dismiss', () => {
    const tree = render(job({ error_kind: 'auth' }));
    expect(rendered(tree)).toContain('Anmeldung abgelaufen');
    expect(buttonLabels(tree)).toEqual(['Befehl kopieren', 'Erneut versuchen']);
  });

  test('auth: copying extracts the gcloud command and flips the label', async () => {
    const tree = render(job({
      error_kind: 'auth',
      error: 'Google credentials expired. Please run: gcloud auth application-default login',
    }));
    await act(async () => { await button(tree, 'Befehl kopieren').props.onPress(); });
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('gcloud auth application-default login');
    expect(buttonLabels(tree)).toContain('Kopiert');
    expect(buttonLabels(tree)).not.toContain('Befehl kopieren');
  });

  test('too_long: no retry, primary Andere URL clears the URL, numbers quoted', () => {
    const onClear = jest.fn();
    const tree = render(job({
      error_kind: 'too_long', longest_seconds: 2460, ceiling_seconds: 1800,
      error: 'This article is too long to synthesize. Try a shorter one.',
    }), { onClear });
    expect(buttonLabels(tree)).not.toContain('Erneut versuchen');
    const dismiss = button(tree, 'Andere URL');
    expect(dismiss.props.style.backgroundColor).toBe(color.accent); // promoted to primary
    const s = rendered(tree);
    expect(s).toContain('Dieser Artikel');
    expect(s).toContain('rund 41 min');   // ceil(2460 / 60)
    expect(s).toContain('Erlaubt');
    expect(s).toContain('30 min');        // round(1800 / 60)
    act(() => { dismiss.props.onPress(); });
    expect(onClear).toHaveBeenCalledWith(true);
  });

  test('synthesis with progress: primary resume button, spent meta', () => {
    const tree = render(job({
      error_kind: 'synthesis', chunks_done: 3, chunks_total: 12, cost_eur: 0.24,
    }));
    const resume = button(tree, 'Ab Chunk 4 fortsetzen');
    expect(resume.props.style.backgroundColor).toBe(color.accent);
    const s = rendered(tree);
    expect(s).toContain('Synthese fehlgeschlagen');
    expect(s).toContain('bereits verbraucht');
    expect(buttonLabels(tree)).toEqual(['Ab Chunk 4 fortsetzen', 'Verwerfen']);
  });

  test('gone: only Verwerfen, primary, clears nothing', () => {
    const onClear = jest.fn();
    const tree = render(job({ error_kind: 'gone' }), { onClear });
    expect(rendered(tree)).toContain('Auftrag nicht mehr bekannt');
    expect(buttonLabels(tree)).toEqual(['Verwerfen']);
    const dismiss = button(tree, 'Verwerfen');
    expect(dismiss.props.style.backgroundColor).toBe(color.accent);
    act(() => { dismiss.props.onPress(); });
    expect(onClear).toHaveBeenCalledWith(false);
  });

  test('unknown kind falls back to the synthesis card shape', () => {
    const tree = render(job({ error_kind: undefined, error: undefined }));
    const s = rendered(tree);
    expect(s).toContain('Synthese fehlgeschlagen');
    expect(s).toContain('Something went wrong.');   // the message fallback too
    expect(buttonLabels(tree)).toEqual(['Erneut versuchen', 'Verwerfen']);
  });
});
