// The job lifecycle: start a run, follow it once a second, park politely
// while the approval question is open, and stop the moment it ends. This is
// the web app's engine (frontend/app.js:629-938) with the DOM cut away — the
// snapshots land in a zustand store and the screens draw whatever is there.
//
// Everything with a lifetime longer than one render but shorter than the app
// — the timer, the followed job id, the one-answer guard, the in-flight
// article fetch — lives in module variables, not in the store. Screens have
// no business re-rendering because a timer was re-armed.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { api, type Job, type Language, type Persona, type Voice } from './api';
import { OFFLINE } from './errors';
import { MUTE_BELOW, personaOf, usePrefs } from './prefs';

const POLL_MS = 1000;
const AWAIT_POLL_MS = 10000;
// The web keeps this in sessionStorage — a tab's lifetime. The app has no
// tabs, and being killed by the OS is its normal end, so the id must survive
// a restart or every backgrounded run would lose its card.
const JOB_KEY = 'url-zu-podcast:job';

// The backend's literal 404 detail for a job the server no longer holds
// (backend/main.py). api.json throws it verbatim, so it doubles as the
// "gone" sentinel the way OFFLINE doubles as the network one.
const UNKNOWN_JOB = 'Unknown job';

type JobState = {
  job: Job | null;
  busy: boolean;
  formError: string | null;
  urlDraft: string;
  setUrlDraft: (url: string) => void;
  article: { title: string; host: string; paragraph: string } | null;
  approvalJob: Job | null;
  start: (opts?: {
    url?: string; voice?: Voice; language?: Language; persona?: Persona; force?: boolean;
  }) => Promise<void>;
  /** Restart from a Job snapshot or an Episode record. Owns the ||-undefined
   *  fallback mapping (web restartHandler / Neu synthetisieren). */
  startFrom: (
    source: { url?: string; voice?: string; language?: string; persona?: string },
    force?: boolean,
  ) => Promise<void>;
  answer: (proceed: boolean, mute: boolean) => Promise<void>;
  clear: () => void;
  restore: () => Promise<void>;
};

/* ---------- module-level lifecycle state (web app.js:73-92) --------------- */

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollEvery = POLL_MS;
let currentJobId: string | null = null;
// One answer per job: guards a double tap, and the silent auto-approve,
// which would otherwise fire again on every poll (web app.js:792).
let answeredJobId: string | null = null;
// Set BEFORE the /text request goes out, so a slow response and a
// one-second poll cannot stack up duplicate requests (web app.js:900).
let articleJobId: string | null = null;

/** The snapshots this file makes up itself — pending placeholders and the
 *  offline/gone/server error cards. They carry only what they carry; the
 *  card renderers are written to survive the missing fields. */
function synthetic(fields: {
  state: Job['state']; progress: number;
  error?: string; error_kind?: 'offline' | 'gone' | 'server';
}): Job {
  return fields as unknown as Job;
}

export const useJob = create<JobState>()((set, get) => ({
  job: null,
  busy: false,
  formError: null,
  urlDraft: '',
  article: null,
  approvalJob: null,

  setUrlDraft(url) {
    set({ urlDraft: url, formError: null });
  },

  // web start() (app.js:629-670), minus the DOM and the navigator.onLine
  // pre-check the app cannot make the same way.
  async start(opts) {
    const url = (opts?.url ?? get().urlDraft).trim();
    if (!url) return; // no message — the screen keeps focus on the field
    const prefs = usePrefs.getState();
    const voice = opts?.voice ?? prefs.voice;
    const language = opts?.language ?? prefs.language;
    const persona = opts?.persona ?? prefs.persona;
    const force = opts?.force ?? false;

    set({
      // So the field never disagrees with what is actually being worked on
      // (retries pass their own url, web app.js:637).
      urlDraft: url,
      formError: null,
      busy: true,
      // The running card appears before the server has said anything.
      job: synthetic({ state: 'pending', progress: 0 }),
      // A previous job's preview must not sit under this job's card until
      // its own narration arrives (web renderArticle hides it, app.js:909).
      article: null,
    });

    let payload: { job_id: string };
    try {
      payload = await api.process({ url, voice, language, persona, confirm: true, force });
    } catch (err) {
      set({ busy: false, job: null });
      if ((err as Error).message === OFFLINE) {
        // A dead server is not the form's fault; it gets the error card.
        set({ job: synthetic({ state: 'error', error: OFFLINE, error_kind: 'offline', progress: 0 }) });
        return;
      }
      // A 400 from /process is a validation problem with the form, not a
      // job failure — it gets the inline line, not the error card.
      set({ formError: (err as Error).message });
      return;
    }

    attach(payload.job_id);
  },

  // The || undefined mapping is load-bearing policy, not glue: start() falls
  // back with ??, so an empty string would NOT fall back to the form/prefs —
  // it would silently no-op (url) or bounce as a 400 (voice). One home for
  // the rule, two callers: the error/cancelled cards restart UNFORCED with
  // the job's own params (web restartHandler, app.js:1005-1013); the player's
  // "Neu synthetisieren" restarts FORCED (web app.js:1871-1878). Persona is
  // its own rule: an empty string is a pre-persona record and means 'voll' —
  // personaOf's one home for that rule — while undefined is a synthetic
  // snapshot that carries no params at all, so it falls back to the prefs.
  startFrom(source, force = false) {
    return get().start({
      url: source.url || undefined,
      voice: (source.voice || undefined) as Voice | undefined,
      language: (source.language || undefined) as Language | undefined,
      persona: source.persona !== undefined ? personaOf(source) : undefined,
      force,
    });
  },

  // web answer() (app.js:827-847). The card is never changed optimistically:
  // the next poll renders whatever actually happened.
  async answer(proceed, mute) {
    const jobId = currentJobId;
    if (jobId !== null && answeredJobId === jobId) return;
    answeredJobId = jobId;
    // The box applies to either answer: it says what you want to be asked
    // in future, not what you decided about this article.
    if (mute) usePrefs.getState().set({ askAbove: MUTE_BELOW });
    set({ approvalJob: null });
    if (!jobId) return;
    // Back to once a second: the card is about to change, and waiting up to
    // ten seconds for it would read as a tap that did nothing.
    setPollRate(POLL_MS);
    try {
      await api.confirm(jobId, proceed);
    } catch {
      // Either the job moved on by itself or the answer never left the
      // phone. The poll says which.
    }
  },

  // web clearJob() (app.js:1179-1185): stop following AND drop the card.
  clear() {
    release();
    articleJobId = null;
    set({ job: null, article: null, formError: null });
  },

  // web restoreJob() (app.js:766-775): a job survives an app kill
  // server-side; reattach instead of losing it. The first poll resolves the
  // placeholder — a finished job renders its done card once, a job the
  // restarted server no longer knows becomes the gone card.
  async restore() {
    let saved: string | null = null;
    try {
      saved = await AsyncStorage.getItem(JOB_KEY);
    } catch {
      // Unreadable is the same as nothing saved.
    }
    if (!saved) return;
    set({ busy: true, job: synthetic({ state: 'pending', progress: 0 }) });
    attach(saved);
  },
}));

/* ---------- following a job (web app.js:672-764) -------------------------- */

function attach(jobId: string) {
  // A still-pending tick would poll the NEW id on the OLD chain: a
  // resynthesis tapped while another job is followed must not leave the old
  // chain armed next to the immediate poll below.
  if (pollTimer !== null) { clearTimeout(pollTimer); pollTimer = null; }
  currentJobId = jobId;
  AsyncStorage.setItem(JOB_KEY, jobId).catch(() => {
    // Losing restore-after-kill is not worth failing the run for.
  });
  pollEvery = POLL_MS;
  void runPoll();   // one immediate poll; runPoll arms the chain after it
}

/* The poll is a chained timeout, not an interval: the next tick is armed only
   after the previous request COMPLETES, so a slow /status on a mobile link or
   a cold-starting Cloud Run never stacks concurrent requests (the web's
   setInterval accepts that overlap; a phone's network makes it visible). */
function setPollRate(ms: number) {
  if (pollEvery === ms) return;
  pollEvery = ms;
  // A pending wait re-arms at the new cadence (the web goes back to 1 s the
  // moment an approval is answered); an in-flight poll picks it up on re-arm.
  if (pollTimer !== null) armNext();
}

function armNext() {
  if (currentJobId === null) return;
  if (pollTimer !== null) clearTimeout(pollTimer);
  pollTimer = setTimeout(() => { pollTimer = null; void runPoll(); }, pollEvery);
}

async function runPoll() {
  await poll();   // never rejects — every failure path is caught inside
  armNext();      // re-arm only after completion; release() cleared currentJobId if the job ended
}

/* Stop following the job and hand the form back. No caller ever wants one
   without the other. The snapshot stays — the done/error card remains. */
function release() {
  if (pollTimer !== null) clearTimeout(pollTimer);
  pollTimer = null;
  currentJobId = null;
  AsyncStorage.removeItem(JOB_KEY).catch(() => {});
  // A job that vanished must not leave the cost sheet open asking about it.
  useJob.setState({ busy: false, approvalJob: null });
}

async function poll() {
  // Held for the whole call rather than read again after each await: the
  // interval keeps firing while a slow request is in flight, and a poll that
  // arrives after the job has been let go must not draw a card nothing will
  // ever update or arm a timer nothing will ever stop.
  const jobId = currentJobId;
  if (!jobId) return;
  let job: Job;
  try {
    job = await api.status(jobId);
    if (jobId !== currentJobId) return;
  } catch (err) {
    if (jobId !== currentJobId) return;
    const message = (err as Error).message;
    if (message === UNKNOWN_JOB) {
      // The server restarted: the jobs it was holding went with it. The run
      // may well have finished first, so the card says what happened
      // instead of simply disappearing along with it.
      release();
      useJob.setState({
        job: synthetic({
          state: 'error', error_kind: 'gone', progress: 0,
          error: 'The server does not know this job.',
        }),
      });
      return;
    }
    if (message === OFFLINE) {
      // The request never reached the server, or the reply was not JSON.
      // The job may well run on and finish there — the card says to look in
      // the library — but this page stops following it.
      release();
      useJob.setState({
        job: synthetic({ state: 'error', error: OFFLINE, error_kind: 'offline', progress: 0 }),
      });
      return;
    }
    // A non-ok answer with some other JSON detail: the server's fault, not a
    // missing job. api.json does not expose the status code, so unlike the
    // web's `Server error ${status}.` the message here is generic unless the
    // detail already is one.
    release();
    useJob.setState({
      job: synthetic({
        state: 'error', error_kind: 'server', progress: 0,
        error: message.startsWith('Server error') ? message : 'Server error.',
      }),
    });
    return;
  }

  // Parked jobs are polled lazily; an answered one has to be followed
  // closely again, because the next thing to happen is the synthesis
  // starting.
  setPollRate(job.state === 'awaiting' ? AWAIT_POLL_MS : POLL_MS);

  reconcile(job);
  useJob.setState({ job });
  fetchArticle(job, jobId);

  // `cancelled` too: it is an end state, and polling it forever would keep
  // the deployed instance awake for nothing.
  if (job.state === 'done' || job.state === 'error' || job.state === 'cancelled') {
    release();
  }
}

/* ---------- the approval decision (web app.js:851-861) -------------------- */

/* What a fresh snapshot means for the cost sheet. Called by poll() before the
   snapshot is stored, and the only place that decides to spend without being
   tapped. */
function reconcile(job: Job) {
  if (job.state !== 'awaiting') {
    // The question is settled, whether it was ever asked or not.
    if (useJob.getState().approvalJob !== null) useJob.setState({ approvalJob: null });
    return;
  }
  if (answeredJobId === currentJobId) return;
  // Below the line the user drew: approve it and say nothing. Strict `<` —
  // askAbove 0 means always ask (web askAbove(), app.js:784-788).
  if (job.synthesis_eur < usePrefs.getState().askAbove) {
    void useJob.getState().answer(true, false);
    return;
  }
  // Already on screen: the poll would otherwise rebuild the sheet under the
  // user's finger every ten seconds.
  if (useJob.getState().approvalJob === null) useJob.setState({ approvalJob: job });
}

/* ---------- the narration preview (web app.js:902-938) -------------------- */

/* /status carries `has_text`, not the narration itself — 16 KB of prose has no
   business riding along on a once-a-second poll. Fetched once per job from
   /text/<id>; a failed fetch leaves the claim released so the next poll asks
   again. poll() owns the error cards; a missing preview is not worth one. */
function fetchArticle(job: Job, jobId: string) {
  if (!job.has_text) return;
  if (articleJobId === currentJobId) return; // already fetched or in flight
  articleJobId = jobId;

  void (async () => {
    let text: string | null = null;
    try {
      text = (await api.text(jobId)).text;
    } catch {
      text = null;
    }
    // The user may have started something else while this was in flight;
    // that newer job's preview must not be overwritten by this one.
    if (articleJobId !== jobId) return;
    if (!text) { articleJobId = null; return; }
    useJob.setState({
      article: {
        title: job.title || '',
        host: job.host || '',
        // First paragraph only — the full transcript belongs to the player.
        paragraph: text.split(/\n\s*\n/)[0] || '',
      },
    });
  })();
}
