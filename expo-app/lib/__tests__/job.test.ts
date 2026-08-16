// The job engine: these pin the web lifecycle (frontend/app.js:629-938) onto
// the store — the storage key survives a restart, the poll stops when the job
// ends, the approval fires exactly once, and the narration is fetched once.

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'));

// The real lib/errors.ts loads (it re-exports OFFLINE from api), so the api
// mock must carry the sentinel. Literal on purpose — it pins the contract the
// offline card matches on; an import here would make the assertion circular.
jest.mock('../api', () => ({
  OFFLINE: 'Server not reachable. Is it still running?',
  api: {
    process: jest.fn(),
    confirm: jest.fn(),
    status: jest.fn(),
    text: jest.fn(),
  },
}));

import AsyncStorage from '@react-native-async-storage/async-storage';
import { api, type Job } from '../api';
import { useJob } from '../job';
import { usePrefs } from '../prefs';

const JOB_KEY = 'url-zu-podcast:job';
const mocked = jest.mocked(api);

// A full /status snapshot, so the store never sees a shape the wire would
// not produce (synthetic snapshots are the store's own business).
const snap = (over: Partial<Job>): Job => ({
  job_id: 'j', state: 'running', stage: 'synthesizing', progress: 0.5,
  has_text: false, url: 'https://example.com/artikel',
  voice: 'Iapetus', language: 'de', persona: 'voll',
  title: '', host: '', words: 900, chars: 5400,
  longest_seconds: 540, ceiling_seconds: 1800,
  chunks_done: 2, chunks_total: 8, text_from_cache: false, queued: false,
  cost_eur: 0.12, synthesis_eur: 0.1, elapsed: 12,
  ...over,
});

// Fake timers stop real waiting; microtasks still need draining by hand.
const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

beforeEach(async () => {
  jest.useFakeTimers();
  useJob.getState().clear(); // stops a previous test's interval, drops its id
  await flush();
  useJob.setState({
    job: null, busy: false, formError: null, urlDraft: '',
    article: null, approvalJob: null,
  });
  usePrefs.setState({ voice: 'Iapetus', language: 'de', persona: 'voll', askAbove: 0 });
  await AsyncStorage.clear();
  mocked.process.mockReset();
  mocked.confirm.mockReset();
  mocked.status.mockReset();
  mocked.text.mockReset();
});

afterEach(async () => {
  useJob.getState().clear();
  await flush();
  jest.useRealTimers();
});

describe('start', () => {
  it('stores the job id under the web key and posts confirm:true with prefs defaults', async () => {
    mocked.process.mockResolvedValue({ job_id: 'job-1' });
    mocked.status.mockResolvedValue(snap({ job_id: 'job-1', state: 'running' }));

    useJob.getState().setUrlDraft('  https://example.com/artikel  ');
    await useJob.getState().start();
    await flush();

    expect(mocked.process).toHaveBeenCalledWith({
      url: 'https://example.com/artikel',
      voice: 'Iapetus', language: 'de', persona: 'voll',
      confirm: true, force: false,
    });
    expect(await AsyncStorage.getItem(JOB_KEY)).toBe('job-1');
    expect(useJob.getState().urlDraft).toBe('https://example.com/artikel'); // trimmed back into the field
    expect(useJob.getState().busy).toBe(true);
  });

  it('does nothing on an empty urlDraft — no request, no card, no message', async () => {
    useJob.getState().setUrlDraft('   ');
    await useJob.getState().start();

    expect(mocked.process).not.toHaveBeenCalled();
    expect(useJob.getState().job).toBeNull();
    expect(useJob.getState().busy).toBe(false);
    expect(useJob.getState().formError).toBeNull();
  });

  it('turns a /process rejection with a detail into the inline formError, not a card', async () => {
    mocked.process.mockRejectedValue(new Error('Not a valid URL.'));

    await useJob.getState().start({ url: 'nonsense' });

    expect(useJob.getState().formError).toBe('Not a valid URL.');
    expect(useJob.getState().job).toBeNull(); // NOT an error card
    expect(useJob.getState().busy).toBe(false);
    expect(await AsyncStorage.getItem(JOB_KEY)).toBeNull();
  });
});

describe('poll', () => {
  it("turns the 404 detail 'Unknown job' into the gone card, stops the poll, removes the key", async () => {
    mocked.process.mockResolvedValue({ job_id: 'job-4' });
    mocked.status.mockRejectedValue(new Error('Unknown job'));

    await useJob.getState().start({ url: 'https://example.com/artikel' });
    await flush();

    expect(useJob.getState().job).toMatchObject({
      state: 'error', error_kind: 'gone',
      error: 'The server does not know this job.',
    });
    expect(useJob.getState().busy).toBe(false);
    expect(await AsyncStorage.getItem(JOB_KEY)).toBeNull();

    mocked.status.mockClear();
    await jest.advanceTimersByTimeAsync(5000);
    await flush();
    expect(mocked.status).not.toHaveBeenCalled(); // interval is gone
  });

  it('releases on done but keeps the snapshot so the card stays visible', async () => {
    mocked.process.mockResolvedValue({ job_id: 'job-10' });
    mocked.status.mockResolvedValue(snap({
      job_id: 'job-10', state: 'done', progress: 1, audio_id: 'abc123',
    }));

    await useJob.getState().start({ url: 'https://example.com/artikel' });
    await flush();

    expect(useJob.getState().busy).toBe(false); // form handed back
    expect(useJob.getState().job).toMatchObject({ job_id: 'job-10', state: 'done' });
    expect(await AsyncStorage.getItem(JOB_KEY)).toBeNull();

    mocked.status.mockClear();
    await jest.advanceTimersByTimeAsync(5000);
    await flush();
    expect(mocked.status).not.toHaveBeenCalled();
  });
});

describe('approval', () => {
  it('auto-confirms below the threshold exactly once, even across further polls', async () => {
    usePrefs.setState({ askAbove: 0.25 });
    mocked.process.mockResolvedValue({ job_id: 'job-5' });
    mocked.status.mockResolvedValue(snap({
      job_id: 'job-5', state: 'awaiting', synthesis_eur: 0.1,
    }));
    mocked.confirm.mockResolvedValue({ ok: true });

    await useJob.getState().start({ url: 'https://example.com/artikel' });
    await flush();

    expect(mocked.confirm).toHaveBeenCalledWith('job-5', true);
    expect(useJob.getState().approvalJob).toBeNull(); // silent — no sheet

    // answer() reset the cadence to 1 s; the job is still awaiting on the
    // next poll, and the answered guard must keep the money question closed.
    await jest.advanceTimersByTimeAsync(1000);
    await flush();
    await jest.advanceTimersByTimeAsync(10000);
    await flush();
    expect(mocked.confirm).toHaveBeenCalledTimes(1);
  });

  it('askAbove 0 means always ask: approvalJob is set, nothing auto-confirms', async () => {
    mocked.process.mockResolvedValue({ job_id: 'job-6' });
    mocked.status.mockResolvedValue(snap({
      job_id: 'job-6', state: 'awaiting', synthesis_eur: 0.1,
    }));

    await useJob.getState().start({ url: 'https://example.com/artikel' });
    await flush();

    expect(mocked.confirm).not.toHaveBeenCalled();
    expect(useJob.getState().approvalJob).toMatchObject({ job_id: 'job-6', state: 'awaiting' });
    expect(useJob.getState().busy).toBe(true); // awaiting still counts as busy
  });

  it('answer(false, true) declines AND raises the threshold — the box applies to either answer', async () => {
    mocked.process.mockResolvedValue({ job_id: 'job-7' });
    mocked.status.mockResolvedValue(snap({
      job_id: 'job-7', state: 'awaiting', synthesis_eur: 0.9,
    }));
    mocked.confirm.mockResolvedValue({ ok: true });

    await useJob.getState().start({ url: 'https://example.com/artikel' });
    await flush();
    expect(useJob.getState().approvalJob).not.toBeNull();

    await useJob.getState().answer(false, true);

    expect(mocked.confirm).toHaveBeenCalledWith('job-7', false);
    expect(usePrefs.getState().askAbove).toBe(0.25);
    expect(useJob.getState().approvalJob).toBeNull();
  });
});

describe('the narration preview', () => {
  it('fetches /text once across polls and keeps only the first paragraph', async () => {
    mocked.process.mockResolvedValue({ job_id: 'job-8' });
    mocked.status.mockResolvedValue(snap({
      job_id: 'job-8', state: 'running', has_text: true,
      title: 'Der Titel', host: 'example.com',
    }));
    mocked.text.mockResolvedValue({ text: 'Erster Absatz.\n \nZweiter Absatz.\n\nDritter.' });

    await useJob.getState().start({ url: 'https://example.com/artikel' });
    await flush();
    await jest.advanceTimersByTimeAsync(1000);
    await flush();
    await jest.advanceTimersByTimeAsync(1000);
    await flush();

    expect(mocked.text).toHaveBeenCalledTimes(1);
    expect(useJob.getState().article).toEqual({
      title: 'Der Titel', host: 'example.com', paragraph: 'Erster Absatz.',
    });
  });
});

describe('restore', () => {
  it('re-attaches a saved job id and polls it', async () => {
    await AsyncStorage.setItem(JOB_KEY, 'job-9');
    mocked.status.mockResolvedValue(snap({ job_id: 'job-9', state: 'running' }));

    await useJob.getState().restore();
    expect(useJob.getState().busy).toBe(true); // placeholder explains the disabled form
    await flush();

    expect(mocked.status).toHaveBeenCalledWith('job-9');
    expect(useJob.getState().job).toMatchObject({ job_id: 'job-9', state: 'running' });
  });
});
