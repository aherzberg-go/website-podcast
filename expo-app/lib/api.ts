// Every backend route, in one place. Shapes follow backend/store.py
// (Episode) and backend/jobs.py (snapshot) — keep them in step.

const BASE = process.env.EXPO_PUBLIC_API_BASE ?? 'http://localhost:8000';

// The shared transport sentinel: thrown here whenever a request never got a
// usable answer, matched verbatim by lib/job.ts to pick the offline card, and
// re-exported by lib/errors.ts next to that card's copy. Same string as the
// web's OFFLINE (app.js:86) — English on purpose, like the backend's detail
// strings it stands in for.
export const OFFLINE = 'Server not reachable. Is it still running?';

export type Voice = 'Iapetus' | 'Umbriel';
export type Language = 'de' | 'en' | 'fr';
export type Persona = 'voll' | 'kurz' | 'begeistert';

export type JobState = 'pending' | 'running' | 'awaiting' | 'done' | 'error' | 'cancelled';
export type ErrorKind = 'retrieval' | 'auth' | 'permission' | 'synthesis' | 'too_long';

/** Exactly what jobs.snapshot() puts on the wire — nothing added.
 *  The three optional keys are the ones snapshot() only writes when it has
 *  them; everything else is always present, which is the point of that
 *  function. Note there is no job_id in here: /process handed it to you. */
export type JobSnapshot = {
  state: JobState;
  stage: string;
  progress: number;
  has_text: boolean;
  url: string; voice: Voice; language: Language; persona: Persona;
  title: string; host: string;
  words: number; chars: number;
  /** The length policy as facts. Both are decided server-side — quote them,
   *  never re-derive them: the too_long card states these two numbers. */
  longest_seconds: number;
  ceiling_seconds: number;
  chunks_done: number; chunks_total: number;
  text_from_cache: boolean;
  /** state === 'running' && waiting behind another job. NOT a state of its
   *  own — the card keeps the running shape and changes its words. */
  queued: boolean;
  cost_eur: number; synthesis_eur: number;
  elapsed: number;
  audio_id?: string;
  error?: string;
  error_kind?: ErrorKind;
};

/** The snapshot plus the id you already had. api.status attaches it. */
export type Job = JobSnapshot & { job_id: string };

export type Chapter = { title: string; start: number };

export type Episode = {
  key: string; url: string; host: string; title: string; created: string;
  voice: Voice; language: Language; persona: Persona;
  chars: number; words: number;
  duration: number; size_bytes: number; cost_eur: number;
  peaks: number[]; chunk_seconds: number[];
  chapters: Chapter[];
  /** No audio_id here on purpose: store.Episode does not have one. The MP3 is
   *  filed under the same store key as the record — store.local_audio(key) —
   *  and /audio/{audio_id} validates it with the very same disk.is_valid_key.
   *  So the audio URL is built from episode.key. */
  text?: string;
};

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    });
  } catch {
    // A network-level failure throws the native fetch error ("fetch failed:
    // UnexpectedException…"), which must never reach the user. The web wraps
    // this into its OFFLINE sentinel (app.js postJson).
    throw new Error(OFFLINE);
  }
  if (!res.ok) {
    // The backend's detail strings are written to be shown verbatim
    // (backend/errors.py). Do not rewrite them, do not translate them.
    const body = await res.json().catch(() => ({}));
    throw new Error(body.detail ?? OFFLINE);
  }
  return res.json();
}

export const api = {
  /** Pass an episode.key, or a running job's snapshot.audio_id — the two are
   *  the same kind of store key. */
  audioUrl: (storeKey: string) => `${BASE}/audio/${storeKey}`,

  /** confirm: true parks the job before anything is paid for. */
  process: (body: {
    url: string; voice: Voice; language: Language; persona: Persona;
    confirm?: boolean; force?: boolean;
  }) => json<{ job_id: string }>('/process', { method: 'POST', body: JSON.stringify(body) }),

  confirm: (jobId: string, proceed: boolean) =>
    json<{ ok: true }>(`/confirm/${jobId}`, { method: 'POST', body: JSON.stringify({ proceed }) }),

  status: (jobId: string) =>
    json<JobSnapshot>(`/status/${jobId}`).then((s): Job => ({ ...s, job_id: jobId })),
  text: (jobId: string) => json<{ text: string | null }>(`/text/${jobId}`),

  episodes: () => json<{ episodes: Episode[] }>('/episodes'),
  episode: (key: string) => json<Episode>(`/episodes/${key}`),
  remove: (key: string) => json<{ ok: true }>(`/episodes/${key}`, { method: 'DELETE' }),
};
