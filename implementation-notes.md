# Implementation Notes

Running log for the implementation of
[docs/superpowers/plans/2026-08-07-url-to-podcast.md](docs/superpowers/plans/2026-08-07-url-to-podcast.md).

When an edge case forces a departure from the plan, the conservative option is
taken and recorded under **Deviations** below.

## Environment as found

- Python 3.14.6, `uv` available, `gcloud` present.
- Repository had **zero commits**. Work happens on branch `feat/url-to-podcast`,
  created off the unborn HEAD.
- Application Default Credentials exist and carry
  `quota_project_id = go-de-internal-aherzberg`, which matches the spec. Note
  that the active `gcloud config` project is a *different* one
  (`prj-sgw-dev-glbl-mrkt-data-0`); the app must therefore never read the
  project from `gcloud config`, only from ADC / the configured constant.

## Deviations

### D1 — No git worktree

**Plan/skill expectation:** work in an isolated git worktree.
**What happened:** `git worktree add` requires at least one commit; the
repository had none.
**Conservative choice:** create the branch `feat/url-to-podcast` off the unborn
HEAD and work there. Still off `main`, no history to lose.

## Verified against the real APIs during implementation

Everything the spec listed as verified held up. Confirmed again here:

| Check | Result |
|---|---|
| `gemini-3.6-flash` on `global`, `tools: [{url_context: {}}]` | works — Wikipedia page yielded 12,854 characters of German narration (spec expected ~12,767) |
| Retrieval guard on a dead URL | `URL_RETRIEVAL_STATUS_ERROR` reported and the job aborted; **no** invented narration |
| Cloud TTS `v1beta1`, voice name `Iapetus` + `modelName: gemini-2.5-flash-tts` | works — the plain short voice name is accepted, no `de-DE-Chirp3-HD-…` prefix needed |
| Audio format returned | RIFF/WAV header present, mono, 16-bit, 24,000 Hz — exactly as the spec said, so `wave`-based concatenation is valid |
| Python 3.14 wheels | `google-genai` 2.17.0, FastAPI, uvicorn all install cleanly under 3.14.6; no fallback to 3.13 needed |

## Findings worth keeping

### F1 — The URL tool cannot fetch every site

The spec assumed retrieval generally works and treats failure as the exception.
In practice it is site-dependent. Measured on 2026-08-07:

| Site | Result |
|---|---|
| `en.wikipedia.org` | works |
| `martinfowler.com` | works |
| `simonwillison.net` | works |
| `jvns.ca` | `URL_RETRIEVAL_STATUS_ERROR` |
| `blog.pragmaticengineer.com` | `URL_RETRIEVAL_STATUS_ERROR` |

No code change: the system did the right thing every time, aborting with the
plain error rather than inventing an article. A fallback scraper is explicitly
out of scope (spec §14). Recorded in the README so the behaviour is not
mistaken for a bug.

### F2 — `content_agent.fetch_narration` does not populate the cache

Only `jobs._narration` writes to the cache. That is intentional — the agent
module stays free of I/O — but it means probing a URL from the command line
does *not* warm the cache for a later run through the UI.

### F3 — Cosmetic: the first synthesis status reads "chunk 0 of 5"

The status is set to "chunk 0 of N" before the first chunk returns, which is
truthful (zero done) but reads oddly. Left as is rather than changed
unilaterally; the string lives in `jobs.STAGES` if you want it reworded.

### F4 — Toggling a radio button in the last second of a job is ignored

The controls are re-enabled by the 1-second poll, so a click landing between
"job finished" and "next poll" does nothing. Harmless for one user; noted so
it is not mistaken for a broken toggle later.

## End-to-end verification (2026-08-07)

Article: `martinfowler.com/articles/bottlenecks-of-scaleups/01-tech-debt.html`

| Check | Result |
|---|---|
| Step A | 16,299 characters of German narration, correct cold open, names preserved (Fowler, Cochran, Nygard, Thoughtworks), no summarising |
| Chunking | 5 chunks |
| Step B | ~2 min 50 s wall clock for 5 chunks at 4 concurrent |
| Output | 16 min 50 s of audio, 24 kHz mono 16-bit — consistent with 16,299 characters of German at ~145 wpm, so nothing was dropped |
| Failure path | dead URL → red "Could not retrieve content from this URL.", no player, no speech call |
| Voice toggle | Umbriel re-ran Step B only ("Narration served from cache"); produced a distinct 16 min 28 s file |
| Fully cached re-run | under 3 seconds, no API calls logged |
| Rejected voice | HTTP 400 "Unknown voice. Choose one of: Iapetus, Umbriel" |
| Scheme-less URL | HTTP 400 |
| Path traversal on `/audio/` | HTTP 404 |
| Cache contents | one `.txt`, two `.wav` — exactly the two-key scheme |

Not verified by me: how the voices actually *sound*. The files are well-formed
and play, but judging Iapetus against Umbriel is your ear, not mine.

## Progress log

- Tasks 1–10 complete, each committed separately. Full suite: 68 tests, all
  passing, none of them touching the network.

## Phase 1: audio pipeline and storage foundation (2026-08-07)

- **MP3, measured not guessed.** A 45 MB / 16-minute WAV encodes to 8.0 MB at
  64 kbps mono in 2.5 seconds, and the duration is preserved exactly
  (988.054792 s on both sides). That last point matters more than the size: it
  means chapter timestamps computed from PCM stay valid after encoding.
- **ffmpeg over pipes, not temp files.** `-f wav -i pipe:0 … -f mp3 pipe:1`
  works on non-seekable input, so no temporary file is needed.
- **Chunks stay LINEAR16.** PCM is the only form whose exact duration is
  readable without decoding, and per-chunk durations become chapter timestamps
  in Phase 3.
- **The chunk cache is content-addressed**, keyed by the chunk's own text plus
  voice and language rather than by its index. A resumed job that chunks the
  text slightly differently still hits everything already paid for.
- **Backoff is exponential and distinguishes 429.** The previous single retry
  after a flat 2 seconds was useless against a rate limit: waiting the same two
  seconds returns the same answer.
- **Waveform peaks need contrast stretching.** RMS over 64 buckets of real
  narration lands almost everything between 65 and 100 — a solid block. Peaks
  are stretched from each episode's own min-to-max range onto 0–100. The data
  is real; the contrast is exaggerated, which is what makes it legible.
- **`cache.py` versus `store.py`** is the seam for Cloud Run: scratch is
  ephemeral by nature, deliverables are durable. Firestore caps documents at
  1 MiB, so it was never a candidate for the audio — metadata only.
- **Every cost rate is unverified.** They are collected in `pricing.py` so one
  correction fixes every figure. Two known problems: the quoted content-model
  rate is documented for regional endpoints while `config.LOCATION` is
  `"global"`, and it is the 3.5 Flash rate while `TEXT_MODEL` is
  `gemini-3.6-flash`.
