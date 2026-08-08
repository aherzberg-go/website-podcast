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

### Phase 1 deviations from the plan

Seven, each taking the conservative option. Four were plan bugs, three were
judgement calls where the plan's literal instruction would have destroyed
something.

1. **`encode.peaks` degenerate-range guard: `1e-9` → `max(1e-9, high * 1e-3)`.**
   The plan's own test `test_peaks_of_a_constant_tone_are_flat_not_random`
   failed against the plan's own code. A steady 220 Hz tone is not
   byte-identical between buckets — `int()` truncation of the sine differs by
   an LSB, giving an RMS spread of 0.0026 on levels of ~8,480 (3e-7 relative).
   That is far above an absolute 1e-9, so the guard never fired and the
   min-max stretch amplified pure rounding noise into bars that look like data
   and are not. Fixed the implementation rather than weakening the test; a
   relative 0.1% threshold cannot mask a broken stretch, since real narration
   spans pauses to speech, orders of magnitude beyond it. Now pinned by
   `test_peaks_of_a_realistic_narration_envelope_are_not_a_flat_block`.
2. **`rm -rf backend/cache` → moved to
   `../text-to-speech-legacy-cache-2026-08-07`.** The directory is gitignored,
   so the plan's literal command was an unrecoverable deletion of 183 MB of
   already-paid-for audio. Discarding it was agreed, but discarding it
   *irreversibly in the same breath as a refactor* was not worth it. Delete
   that folder by hand once you're satisfied.
3. **Three new `test_api.py` tests gained the `client` fixture parameter.** As
   written in the plan their bodies called a bare `client`, which resolves to
   the fixture *function*, so all three would have died on `.get` and tested
   nothing.
4. **Dropped a duplicate autouse fixture in `test_jobs.py`.** Plan step 1 added
   `temporary_cache`; step 5 then replaced the file's fixtures with
   `temporary_cache_dir`, which patches the same two attributes to the same
   path. Keeping both was harmless at runtime and confusing to read.
5. **`test_jobs.py` import line omits `encode`.** Nothing in the file
   references it directly — the encoder is stubbed as `jobs.encode`.
6. **README: replaced the existing `## Requirements` section** rather than
   inserting the plan's `## Prerequisites` block above it, which would have
   left two adjacent sections stating the same things in different words.
7. **The live end-to-end run (Task 7 step 6) was not performed.** It makes
   billed Gemini and Cloud TTS calls. Everything automatable was verified
   instead, including the real ffmpeg subprocess. Still outstanding — see below.

### What adversarial review caught that the plan missed

Four independent reviewers (plan conformance, adversarial bug hunt, checklist
execution, test quality) found 12 blocker/major defects after the seven tasks
were "done" and green. All 12 were reproduced before being fixed, and each fix
was mutation-tested — reverted one at a time to confirm its regression test
actually fails. Two bugs in the *new tests* were caught that way:
`monkeypatch.undo()` also reverts the autouse `CACHE_DIR` fixture, so two
assertions were reading the real cache directory and passing for the wrong
reason.

The defects worth remembering:

- **Non-atomic writes were the root of three of them.** A plain write truncates
  the target first, so a process killed partway through leaves a *short file
  under the final name* — and `has_audio()`/`read_chunk()` tested only for
  existence. Demonstrated: a chunk truncated to 40% was consumed as complete,
  `chunk_seconds` summed to 60.00 s while the audio was 42.00 s. Now
  `disk.write_bytes_atomic` writes to a per-write unique temporary name and
  `os.replace`s it. Unique, not shared: chunk keys are content-addressed, so a
  repeated paragraph gives two concurrent writers one key, and a shared temp
  name would let one rename another's half-written file into place.
- **`clear_chunks()` was process-global.** One job finishing deleted a
  concurrently running job's paid-for scratch. Chunks now live under
  `chunks/<episode key>/`. This matters for Phase 6's batch queue.
- **An MP3 without its metadata record was never repaired.** `save_meta` sat
  inside the `if not has_audio(...)` block, so that state was permanent and the
  episode stayed invisible to `list_meta()` forever. The gate now requires
  both, and a failed metadata write deletes the orphan MP3.
- **A 200 response carrying empty audio was cached as finished silence.** Now a
  `TransientError`, so it retries. And `synthesize_all`'s
  `[b for b in results if b is not None]` filter was replaced with
  `if not all(results): raise` — that filter could only ever silently *shorten*
  an episode.
- **Both path-traversal tests were vacuous.** Deleting the `is_valid_key` guard
  entirely left the suite byte-identically green: the 404 they asserted came
  from the file simply not existing, not from the guard. The guard is now
  tested for an exact 400 across five malformed keys. Note `..` cannot appear
  in such a test — Starlette normalises it before routing.

Suite: **155 passed in 1.3 s**, up from 68. Still no network, and no new Python
dependency.

### What the quality review changed (2026-08-07)

A read-only quality pass over the Phase 1 code, applied in three batches. No
behaviour changed — everything below is a refactor or a comment — but two of the
findings were latent bugs waiting for a plausible action.

- **The cache and the store were the same directory.** Every document said they
  were separate concerns, and the modules were separate, but `store._directory()`
  returned `config.CACHE_DIR` — so a finished `<key>.mp3` and `<key>.json` landed
  beside `<key>.txt` and `chunks/`. Two consequences, both real: deleting the
  cache to reclaim space (which the README invited, and which nothing warns
  against) would have destroyed every paid-for episode, and `store.list_meta()`
  globbed a directory another module was writing into. Episodes now live in
  `backend/episodes/` (`config.STORE_DIR`), a sibling of the cache, never inside
  it. Related: key shaping and atomic writing moved out of `cache.py` into a new
  `backend/disk.py`, because `store.py` — the durable half — was importing the
  scratch half to build an episode key, and `main.py` was reaching into the
  scratch module to validate a *store* key. The cache/store boundary is the seam
  a later move to Cloud Storage plus Firestore runs along, and dependencies
  crossing it backwards are what makes such a move painful.
- **Four writers, two of them atomic.** The adversarial review fixed atomicity
  where it had been demonstrated — the episode MP3 and the per-chunk audio — and
  left the other two writers alone. But `write_text` (the narration) and
  `save_meta` (the metadata record) are read by exactly the same
  does-this-file-exist gates: a later run short-circuits on `read_text` finding
  *anything*, and the completeness gate short-circuits on `load_meta` returning a
  record at all. A truncated narration would therefore be spoken as if it were
  the whole article, and a half-written JSON file would be a permanently broken
  episode. All four writes now go through `disk.write_bytes_atomic`. The
  asymmetry is worth remembering as a pattern: a fix applied only where a bug was
  *reproduced* leaves the identical bug wherever it was not.
- **A dead parameter that could only ever cause a bug.** `tts_agent` carried a
  `language_code` argument on two functions, defaulting to `config.LANGUAGE_CODE`
  and passed `config.LANGUAGE_CODE` by its only caller — so it did nothing, while
  advertising that a caller may choose. Meanwhile the chunk cache key is built
  from a *different* value, the short `language` ("de") that arrives from the API,
  and the request from the long one ("de-DE"). Nothing forced the two to agree.
  A caller who took the parameter at face value could have cached English audio
  under a German key, permanently and invisibly. The parameter is gone, and the
  comment that replaces it says what Phase 3 has to do when language becomes a
  real choice: map short to long in exactly *one* place and derive both the key
  and the request from it.
- **Two cheap memory wins, measured on a real 16-minute episode.** Peak
  Python-side RSS for one episode went from **279.7 MB to about 222 MB**. Both
  fixes are one-liners. First, `encode.peaks` called `array.frombytes` on the
  whole assembled WAV — a full second copy, 46 MB, made in order to read 0.14% of
  it. A `memoryview(raw).cast("h")` reinterprets the same bytes instead of
  copying them: 161 MB down to 115 MB across that step, output byte-identical.
  Second, the per-chunk blobs are now measured and dropped *before* `ffmpeg`
  runs rather than after. They are another whole copy of the episode (46 MB), and
  nothing needs them once their durations are recorded, so holding them across
  the encode doubled live memory at the one moment a second process is also
  running: 92 MB down to 46 MB there. That second one does not move the peak,
  which is set earlier and higher inside `concat_wav` — see the deferred
  streaming-encode item in the roadmap's Phase 9 for the rest, which was
  deliberately not attempted here.
- **Test consolidation, not test reduction.** Five temp-cache fixtures (two of
  which had drifted and forgotten `CHUNK_DIR`), four hand-rolled WAV writers and
  six near-identical fake HTTP responses became one copy each in
  `tests/conftest.py`, where the cache/store fixture is autouse and repo-wide so
  no test can reach the real directories whether or not it remembered to ask.
  Seven tests that duplicated an older test in the same file were removed,
  keeping the older (in one case strictly stronger) version of each; four new
  tests cover the store split, the two newly atomic writers and
  `store.is_complete`. Suite: **152 passed**, net three fewer than 155. Nothing
  was weakened or deleted to make a change pass.
