// The cost gate's contract with the screen: the pinned strings (NBSP before
// €, EN DASH in the minutes span, empty persona reads as Ausführlich), a mute
// toggle that is off on every mount, and the toggle's state reported with
// EITHER answer.

import { describe, expect, it, jest } from '@jest/globals';
import renderer, { act, type ReactTestRenderer } from 'react-test-renderer';

// The sheet reads personaOf/personaLabel from lib/prefs, which imports
// AsyncStorage at module level — same in-memory stand-in the lib tests use.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

import CostSheet from '../CostSheet';
import type { Job } from '../../lib/api';

// Only what the sheet reads. persona '' is a pre-persona record and must
// surface as "Ausführlich", never as unknown.
const job = {
  synthesis_eur: 0.19,
  chars: 14200,
  words: 1400,
  voice: 'Iapetus',
  persona: '',
} as unknown as Job;

type OnAnswer = (proceed: boolean, mute: boolean) => void;

function render(onAnswer: OnAnswer): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => { tree = renderer.create(<CostSheet job={job} onAnswer={onAnswer} />); });
  return tree;
}

/** Every string the sheet renders, newline-joined. */
function textOf(tree: ReactTestRenderer): string {
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (node == null) return;
    if (typeof node === 'string') { parts.push(node); return; }
    if (Array.isArray(node)) { node.forEach(walk); return; }
    walk((node as { children?: unknown }).children);
  };
  walk(tree.toJSON());
  return parts.join('\n');
}

/** The pressable whose label is exactly `label` — found by the handler prop,
 *  so it works however react-native wraps Pressable. */
const pressableWith = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAll((n) =>
    typeof n.props.onPress === 'function'
    && n.findAll((c) => c.props.children === label).length > 0)[0];

const theSwitch = (tree: ReactTestRenderer) =>
  tree.root.findAll((n) => typeof n.props.onValueChange === 'function')[0];

describe('CostSheet', () => {
  it('states the price, the size and the length estimate', () => {
    const text = textOf(render(jest.fn<OnAnswer>()));
    expect(text).toContain('Rund 0,19 € synthetisieren?');
    expect(text).toContain('14.200 Zeichen');
    expect(text).toContain('geschätzt 12–13 Minuten Audio');
  });

  it('breaks the cost down: cached text free, synthesis per voice and style', () => {
    const text = textOf(render(jest.fn<OnAnswer>()));
    expect(text).toContain('Synthese · Iapetus · Ausführlich');
    expect(text).toContain('0,00 €');
  });

  it('starts with the mute toggle off on every mount', () => {
    expect(theSwitch(render(jest.fn<OnAnswer>())).props.value).toBe(false);
  });

  it('answers true with the untouched toggle', () => {
    const onAnswer = jest.fn<OnAnswer>();
    const tree = render(onAnswer);
    act(() => { pressableWith(tree, 'Synthetisieren').props.onPress(); });
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith(true, false);
  });

  it('reports the flipped toggle on a decline too', () => {
    const onAnswer = jest.fn<OnAnswer>();
    const tree = render(onAnswer);
    act(() => { theSwitch(tree).props.onValueChange(true); });
    act(() => { pressableWith(tree, 'Abbrechen').props.onPress(); });
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith(false, true);
  });
});
