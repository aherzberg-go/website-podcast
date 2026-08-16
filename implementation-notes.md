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

### D-Expo-1 — Expo port, decisions the user would notice (2026-08-16, wave 1)

Work: `docs/superpowers/plans/2026-08-15-expo-mobile-port.md`. **User-visible
deviations from the mobile web app, decided at plan time:**

- **No "MP3 laden" button anywhere in the app** (done card, player). A native
  download needs the whole offline-downloads machinery the owner put out of
  scope; the web app keeps its links.
- **No offline pre-check before submitting a URL.** The web checks
  `navigator.onLine` and shows "Keine Internetverbindung." before sending; the
  app has no equivalent signal without a new dependency, so an offline submit
  surfaces as the (identical-looking) offline error card after the request
  fails instead of before it is sent.
- **Delete confirmation is a native alert**, not the web's styled dialog —
  same copy, same server-first behavior.
- **The unknown-state card's hint is reworded** ("ein Update der App" instead
  of "ein Neuladen der Seite") because an app cannot reload a page.
- Process note: subagents do not commit; the orchestrator commits per wave, so
  task-level commits from the plan are folded into wave commits.
- Dependency note (wave-1 simplify): `react-native-reanimated`,
  `react-native-gesture-handler` and `react-native-worklets` were removed from
  the app's own dependencies (nothing imports them) but still ship in every
  build — expo-router pulls them in transitively. Removing them for real means
  leaving expo-router; not worth it.

**Wave 4/5 additions:**

- **A restored, still-running job is invisible until the Aufnehmen tab is
  opened.** The price question itself always surfaces (the cost sheet mounts
  at the root since wave 4 — a cold start with a parked job asks immediately,
  wherever you are). But a job that is past the gate and synthesizing shows
  its card only on Aufnehmen — and if you have set "unter 0,25 € nicht mehr
  fragen", a restored parked job can auto-approve and start spending while you
  sit in the Bibliothek. The web behaves the same way after a reload on
  another tab, so this is shared, not new — but on a phone it is easier to hit.
  The design already drew the remedy (a dot on the Aufnehmen tab while a job
  runs, screen 1i); it was dropped as a design extra. One to revisit.
- **Delete-episode consistency (stop player + forget position) lives in the
  library screen**, the only delete entry point. If a second one is ever added
  (delete from the player, swipe-to-delete returning), move the
  server-first-delete → stop-if-current → forget sequence into a lib first —
  a missed "forget" makes a re-synthesized episode start mid-way and never
  show under "Ungehört", silently.
- Fixed during wave-4 review, user-visible: the player screen's language tag
  was hard-coded to the German green — an English episode wore the wrong
  color there while the library showed the right one. One shared language
  table now serves both (as on the web).

### D0 — Mobile auth handoff answered, not built (2026-08-15)

**Plan expectation:** `specs/2026-08-15-mobile-auth-handoff.md` is a research
task; it explicitly forbids implementing until the owner picks an option.
**What happened:** produced
`specs/2026-08-15-mobile-auth-recommendation.md`. No change to `deploy.sh`, the
backend, or the cloud project. **No user-visible behaviour changed.**
**Two decisions the handoff did not anticipate, logged because they change what
the eventual build looks like:** (1) the recommended route is IAP's
`programmaticClients` allowlist, which is not one of the three options the
handoff listed — it avoids creating a custom OAuth brand entirely; (2) the
handoff's "Cloud Run IAM directly" option was dropped as unbuildable rather than
compared on effort, because a user-obtained ID token can never carry the service
URL as its audience, so it would require a service account key inside the app.
**Left unverified on purpose:** the allowlist was not written to the live IAP
resource — that is a deployment change awaiting the owner's decision.

### D1 — No git worktree

**Plan/skill expectation:** work in an isolated git worktree.
**What happened:** `git worktree add` requires at least one commit; the
repository had none.
**Conservative choice:** create the branch `feat/url-to-podcast` off the unborn
HEAD and work there. Still off `main`, no history to lose.

### Step 2 — bucket and Firestore (2026-08-09)

**S2-1 — The fail-fast had no test in the plan.** `config.py` raises on import
when `ON_CLOUD_RUN` and no `GCS_BUCKET`, and the plan's verification list asks
for that behaviour without saying how to check it. Added a test that reloads the
module with `K_SERVICE` set, then reloads it back — the standard way to exercise
an import-time check.

**S2-2 — `store.audio_path` stays public.** The plan calls it "internal to the
filesystem half", but `tests/test_store.py` asserts on it to prove episodes stay
out of the scratch directory. Renaming it would have cost that test for nothing;
no `backend/` module outside `store.py` calls it any more, which is what the
plan's grep actually checks. (That grep does report one hit: a prose mention of
`config.STORE_DIR` in `cache.py`'s docstring, not a code reference.)

**S2-3 — Two IAM grants could not be run from here.** The bucket, the Firestore
delete protection and the two APIs are done. `roles/storage.objectUser` on the
bucket and `roles/datastore.user` on the project were refused by this
environment's permission gate, so the deploy is not done either — deploying with
`GCS_BUCKET` set but no roles would fail every episode write. Both commands are
in `docs/deploy.md` and have to be run by hand.

### Step 5 — the library and the player (2026-08-09)

**S5-1 — `app.css` did need changes after all.** The plan states the stylesheet
needs nothing, because every class the two screens use already exists. The row
internals do; the page-level shapes around them do not. Added, all from tokens:
the library's heading row (the summary sits on the heading's *baseline*, and
`.row` centres), the filter row, 3d's lede and call to action, and the player's
heading block. Also the two heading sizes the design asks for — 30px for
Bibliothek and 34px for the player — because the design system's bare `h1` is
42px and nothing was overriding it.

**S5-2 — the no-chapters transcript columns moved off the paragraph.** The
existing rule was `.player-body.no-chapters .transcript p { column-count: 2 }`,
written against a canvas that shows a single paragraph of placeholder prose. A
real narration is many paragraphs, and columns per paragraph stack instead of
flowing. The rule now sits on the container.

**S5-3 — `hidden` does not hide an element whose class sets `display`.** Already
known for `#approve`; it bit twice more. The delete dialog needed the same
escape (the rule is now on `.dialog-backdrop`, so a third dialog gets it for
free), and the filter row is *emptied* rather than hidden, because `.row` sets
`display: flex`.

**S5-4 — the waveform click had to be measured across the bars, not the strip.**
The design's bars are a fixed 3px each and do not stretch, so 64 of them occupy
381px inside a card twice that wide. Seeking from the flex container's rectangle
mapped a click on the empty space beside the bars to the middle of the episode.

**S5-5 — "Anhören" on the done card now goes to the player**, which is what 3a
says it does and what the screen is for. The audio starts before the navigation,
so the tap that started it is the one the browser sees — which is what keeps
autoplay allowed on a phone.

**S5-6 — episodes stored before Step 2 carry no narration.** The player says so
in one line rather than showing an empty transcript panel.

**Three copy fixes, because the design's text is now wrong.** The empty library
said episodes are kept "als WAV in `backend/cache`, auch offline" — they are
MP3, in a bucket, and on the deployed service not offline at all; it now reads
"Noch keine Folgen. Was du synthetisierst, liegt danach hier — und bleibt
gespeichert." The download button says "MP3 laden", not "WAV laden". The library
summary line drops the trailing "in backend/cache": naming a path that is wrong
is worse than naming none.

**Listening positions stay in the browser.** Confirmed with the owner. The
consequence is that a laptop and a phone disagree about what has been heard, and
"Ungehört" is right only on the device you used. Promoting it to the episode
record later is one field, because every field there already tolerates being
absent.

**What was verified, and where.** Locally, against the two real episodes on
disk: the library and its filters, delete, the empty state, the player against
1d, an episode without chapters against 3f, waveform and chapter seeking, the
cold open highlighting nothing, ±15/+30 clamping at both ends, deep-linking cold
at the remembered position, an unknown key, speed persisting across a reload,
and a 206 for a range request. "Neu synthetisieren" was run end to end on an
article whose narration was already cached, so it reached the approval dialog
for €0,00 and was then declined — nothing was bought.

**Fixed after review, before the first deploy of this step.** Five of these were
found by reading the diff rather than by using the app, and four of them only
show up when something else goes wrong:

- **A failed "Neu synthetisieren" used to delete the episode it was
  replacing.** `_synthesize_and_store`'s cleanup removes a half-written episode,
  which was safe only while that function could not run for an episode that
  already existed — `force` removed that precondition. Now everything that can
  fail (measuring, encoding) happens before anything is stored, and the cleanup
  only removes what the run itself created. Two tests pin both sides.
- **A deleted episode kept its player screen.** The screen is only rebuilt when
  the key changes, so Back or a bookmark walked straight back into a full player
  for an episode the server answers 404 for.
- **An unreachable server was drawn as an empty library** — the first-run
  "Noch keine Folgen" panel, which reads as *your episodes are gone*.
- **A failed delete looked like a successful one**: playback stopped and the
  listening position was discarded before the request, and its answer was
  thrown away. The server is now asked first, and nothing local is given up
  until it agrees.
- The filter chips are `<button>`s and nothing reset button styling, so every
  inactive filter drew the browser's default black 3D border in Arial and the
  active one was no longer distinguishable. Also: `stopEpisode` now clears the
  Media Session metadata, and the delete dialog got the focus trap the approval
  dialog already had (one shared function now, rather than a copy per dialog).

**Not verified: the lock screen on a phone.** It cannot be checked from a
laptop, and it needs a deploy. The Media Session metadata is set (confirmed in
the browser: title, artist, album), and the transport handlers are registered
behind a feature test, so where the API is missing the page simply carries on.
The other deployed-only check — that a range request against the bucket-backed
`/audio` still answers 206 — is likewise outstanding.

### Step 4 — cost gate and episode-length ceiling (2026-08-09)

**S4-1 — The clock had to learn to stop.** The plan moves the one-at-a-time gate
so it wraps only synthesis, and says to start the clock before the fetch. It does
not say what happens to `elapsed` for a job that then waits at that gate: the
clock is already running by the time the job gets there, so a queue wait — or the
minutes an approval dialog sits open — would be counted as work. `elapsed` is
divided by the chunks done to project a finishing time, so a five-minute wait
would have produced a wildly inflated "noch ca. …". Added `jobs._off_the_clock`,
which stops the clock for the duration of any wait; `elapsed` is now work only,
during the wait as well as after it.

**S4-3 — `synthesis_eur <= cost_eur` does not hold for a finished job.** The
plan's assertion compares an estimate against a measurement: `cost_eur` is
replaced by the Episode's *measured* cost once the audio exists, and can be lower
than the estimate the dialog showed. The comparison is only meaningful at the
moment it is acted on, so the test now asks while the job is still waiting, where
`0 < synthesis_eur < cost_eur` is exactly the claim the dialog makes.

**S4-4 — Every existing test that called `jobs.run` directly had to opt out of
the pause.** With `confirm` defaulting to true, 41 tests that predate the dialog
would have parked for the half-hour timeout. They now pass `confirm=False`
explicitly, and `run_in_thread` defaults it off, so only the approval tests turn
it on.

**S4-5 — Moving the gate had made the "Wartet" card unreachable, and the plan
did not notice.** The card decided a job was queued by inference — no narration,
no chunks, a clock at zero. With the gate after the fetch, a queued job has all
three, so a second article would have shown "Läuft · Synthese wird vorbereitet"
for the whole wait. `/status` now says `queued` outright and the card reads that
instead of inferring.

**S4-6 — `hidden` does not hide the dialog on its own.** `.dialog-backdrop` sets
`display: grid`, which outranks the browser's `[hidden] { display: none }`. Left
alone the dialog would have been on screen permanently, over every screen, and
the app would have looked frozen. One rule in `app.css` fixes it.

**S4-7 — Escape is handled on the document, not on the dialog.** It has to work
wherever focus is, including on nothing — which is where it lands after a click
on the backdrop. Note the browser automation used for verification swallows
Escape before the page sees it (Tab arrives, Escape does not), so the handler was
verified by dispatching the same event rather than by pressing the key.

**S4-2 — Two existing tests gated on the fetch, not the synthesis.**
`test_a_second_job_waits_instead_of_running_alongside_the_first` and
`test_the_clock_does_not_run_while_a_job_is_queued` both blocked the *first*
job's fetch to create a queue. With the gate moved, blocking a fetch no longer
queues anything. Both now block the first job's synthesis, which is what they
were always about.

### Code-review fixes (2026-08-10)

A whole-app review produced 15 verified findings; this pass applied the small,
safe ones and skipped the rest. What was skipped, and why, in the order it
matters.

**R-1 — The narration cache still ignores the model and the prompt. Reverted
after being written.** The change (hashing `TEXT_MODEL` and the persona
instruction into `text_key`) is one line and does close the "a prompt you edited
is still spoken by the old text" hole. It was reverted for two reasons. It fails
`test_the_default_persona_keeps_the_narration_key_it_always_had`, which pins the
old key with the rationale "narration already paid for stays reachable; nothing
is re-fetched" — a decision, not an oversight. And it does not actually help on
the ordinary path: `run()` fetches the narration *before* the store lookup, and
the episode key carries neither the model nor the prompt, so the fresh narration
is fetched, paid for, and then discarded in favour of the stored episode. Net
effect would have been one wasted content fetch per known URL. **Still true, so
still the rule: after editing a narration prompt or changing `TEXT_MODEL`, delete
`backend/cache/` by hand or the old text keeps being spoken.**

**R-2 — Re-submitting a stored URL still re-pays the content fetch on Cloud
Run.** Serving the job's text, title and counts from the stored record instead of
re-fetching breaks for records written before `Episode.text` existed: their
fields all default, so those would report `has_text` true with an empty
transcript and zero counts. Guarding that needs a second flag and a three-way
branch through the ceiling, the estimate and the approval gate — past what this
pass was for. Locally the text cache still makes it free; only Cloud Run, where
the scratch cache dies with the instance, pays.

**R-3 — A dropped connection ends this page's view of the job, deliberately.**
The owner's call, and it is the rule to design to from here: *if the network
fails, the run fails and the money is gone; do not build machinery to recover
the last few cents.* A first round of fixes had added blip tolerance (three
missed polls before giving up, a preserved job id, a reconnect line), a flag so
a lost approval could be re-sent, and a `force` flag carried through retries and
persisted across reloads — about thirty references of state whose only job was
surviving a few seconds of bad Wi-Fi. All of it was removed again.

That machinery was not merely surplus, it was actively harmful: carrying `force`
into the retry meant the "no connection" card's retry button could start a
*second* forced job while the first was still running, and the backend skips the
already-stored check for a forced run — so one intended re-buy would have been
charged twice, silently under the 0,25 € threshold. The simple version never had
the flag and never had the bug.

What the simple version costs, all accepted: a dropped connection shows "Server
nicht erreichbar" and this page stops following the run (which may still finish
on the server — the card says to look in the library); an approval lost in the
same instant leaves the job to time out after 30 minutes, which buys no text
twice because the narration is cached; and a retry from an error card never
re-buys, so a failed re-synthesis hands back the stored episode and the way to a
fresh take is "Neu synthetisieren" in the player. The one guard kept is the
cheapest possible: `start()` refuses with "Keine Internetverbindung." when
`navigator.onLine` is false.

**R-4 — The delete button stays in the mobile library row.** The plan's Step 2
wanted it out, but the player screen offers no delete, so removing it would mean
building a new affordance. Folding the language into the meta line alone returns
about 76px, which puts the title at 199px against the 191px the plan measured it
needing — verified in the browser at 375px — so the row is fixed without it.

**R-5 — The cloud scratch prune can still evict a file being served.** Real
coordination (a lock or refcount shared between the audio route and the prune)
rather than a local repair.

Two things were tightened beyond the findings themselves. `_STRAY` now removes
every bracket rather than only doubled ones: with `_RESIDUAL` no longer allowed
to reach across a line, a mistyped marker leaves a single `]` behind, and the
module's own rule is that nothing bracket-shaped reaches the speech API. And the
frontend's chunk-concurrency constant said four while `config.TTS_CONCURRENCY`
has been eight since the personas commit, so the running card understated the
synthesis; the number and the German wording now agree with the backend.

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

## Phase 2: frontend shell and the Aufnehmen screen (2026-08-08)

The unstyled 145-line page is gone. `frontend/` is now a four-file app: one
`index.html` holding every screen as a `<section>`, one `app.js`, and two
vendored stylesheets served from `/static`. No framework, no build step, no
npm — the project deliberately has none and still has none.

- **One document, sections toggled, not four pages.** Navigating between real
  pages destroys the `<audio>` element and stops playback mid-episode. So there
  is exactly one document, one `<audio>` that lives outside every section, and a
  hash router that shows and hides `<section data-screen>`. The router already
  understands a parameterised sub-view (`#folge/<key>`) whose active tab is a
  *different* screen, because the player in a later phase highlights Bibliothek
  rather than a tab of its own — getting that wrong would mean rewriting the
  router later for no gain now.
- **"Frontend only" did not hold, and that was the right call.** The designed
  running card shows an ETA, a per-chunk strip, "Text aus Cache", an estimated
  cost, the article title and its hostname; the done card an elapsed time and a
  cost; the error card *which* of the three failures happened. `/status`
  reported none of it. All of it was either already computed or one line away,
  so `snapshot()` gained ten fields rather than the card being shipped as a
  guess. `error_kind` matters most: the frontend picks its recovery card from
  `"retrieval" | "auth" | "synthesis"` and never matches on an English error
  string, which would break the moment one is reworded.
- **Fonts are self-hosted.** `styles.css` pulled Caprasimo and Figtree from
  Google Fonts with an `@import`, which breaks a local-only tool the moment it
  is offline. Both are vendored as the `latin` woff2 subset (~21 KB and ~20 KB),
  which covers U+0000–00FF — every German umlaut and ß, the accents French
  needs, plus € and ·. Figtree is variable: Google serves one file for weights
  400, 600 and 700, so `font-weight: 400 700` on a single `@font-face` is
  correct rather than a guess.
- **Six divergences between `app.css` and the canvas**, all fixed when
  vendoring, each with a comment saying why. Five were listed in the plan: use
  `<i>` for bar children (the CSS styles `> i`, the canvas markup used
  `<span>`, and the mismatch fails silently as invisible bars); restore the
  nav's 1px bottom border, which `styles.css` explicitly sets to `none`; the
  done card's shorter waveform; the error card's tighter gap; and `100dvh`
  with a `100vh` fallback, because on iOS `100vh` exceeds the visible viewport.
  The sixth surfaced only in the browser: `.job.is-done` recoloured the
  progress *track* to accent-2 but not the fill that covers it at 100% width,
  so the finished card's bar came out accent orange.
- **A cascade bug the plan could not have predicted.** `app.css` styled the
  hero lede as `.hero p`. That descendant selector outranks `.note`, so the two
  12px notes that live inside the hero — the "Zurzeit nur Deutsch" line and the
  inline form error — silently rendered at 15px in the lede's colour. Scoped to
  `.hero .lede` instead. Worth remembering: an element-plus-ancestor selector is
  a specificity trap for any single-class utility used inside it.
- **The live region is not the card.** `#job-slot` is rebuilt from scratch once
  a second by the poll, so putting `aria-live` on it would make a screen reader
  re-read the whole card every second. A separate visually hidden one-line
  summary carries the announcement and only changes when the wording does.
- **The stage line is composed in German by the frontend.** `jobs.STAGES` is
  English ("Synthesizing, chunk 7 of 12…") and the design is German ("Synthese,
  Chunk 7 von 12"). Rather than translate in the backend or show English in a
  German UI, the card phrases it from `chunks_done` / `chunks_total` — which is
  exactly why those fields were added. Error messages are the opposite case and
  stay English verbatim: `errors.py` says they are the user-facing contract, and
  a German line underneath supplies the context.
- **The download button says "MP3 laden", not the canvas's "WAV laden".**
  `/audio/{id}` has served `audio/mpeg` since the encode step landed. German UI
  copy is otherwise taken verbatim from the handoff; a button may not name a
  format it does not hand you.
- **Verified without spending anything.** A complete episode was seeded into
  `backend/episodes/` with a matching narration in the text cache, so
  `store.is_complete()` short-circuits the pipeline and a real job runs
  `POST /process` → poll → done card → play → download with no API call at all.
  That covered the whole loop including reload recovery — reloading mid-job
  reattaches via `sessionStorage`, and an unknown job id clears the form instead
  of hanging. The fixture was deleted afterwards. The running card, which cannot
  be reached this way, was driven directly through `renderJob` and compared
  against the canvas source field by field.

## Step 1 — first Cloud Run deploy, verified (2026-08-09)

Service `url-zu-podcast` in europe-west4, IAP enabled directly on it (no load
balancer), signed in with a `demo.goreply.de` account. Storage still the
container's own disk, so episodes vanish with the instance — deliberate for this
step.

What the deployment proved that no local run could:

- **A full article works end to end in the container**, so the dedicated runtime
  service account's two grants (`roles/aiplatform.user` and
  `roles/serviceusage.serviceUsageConsumer`) are sufficient. There is no
  Text-to-Speech IAM role at all — verified against the live IAM API, no
  `roles/texttospeech.*` exists — so enabling the API is the authorisation.
- **Progress advances normally**, confirming `--no-cpu-throttling` is doing its
  job. Without it the background thread is frozen between polls and synthesis
  would never finish.
- **Byte-range requests survive IAP.** Measured in the browser, on the deployed
  service: `fetch('/audio/<key>', {headers:{Range:'bytes=0-1023'}})` →
  `206`, `content-range: bytes 0-1023/2406764`, `audio/mpeg`. This is what the
  player's seek UI and chapter clicks rest on, and it was the one fact
  unverifiable from documentation.
- **`curl` cannot test the deployed app.** Any request without a browser session
  is answered by IAP itself (`x-goog-iap-generated-response: true`, a 36-byte
  HTML body) and never reaches the app. Test from the browser console instead.
  Usefully, this also demonstrates the service is genuinely sealed.
- **Background audio on the phone works** — playback continues when leaving the
  browser or locking the screen, with no Media Session work yet.
- **The deduplication is visible and welcome**: a URL synthesized on the laptop
  returned its existing audio instantly on the phone, at no cost. Consequence to
  handle in step 3: a re-pasted URL never reaches the model, so old episodes will
  keep their slug titles and lack chapters unless a deliberate regenerate path
  exists.

Two gcloud details that cost time:

- `gcloud iap web add-iam-policy-binding --resource-type=cloud-run` is **beta
  only** in SDK 556. The stable track answers *"Valid choices are [app-engine,
  backend-services, forwarding-rule]"*.
- Cloud Run reports two hostnames. The project-number form
  (`url-zu-podcast-8380038506.europe-west4.run.app`) is the stable one to
  bookmark.

## Step 3 — output language, real titles, chapter markers (2026-08-09)

### What the model actually does with the markers

Measured against `martinfowler.com/articles/exploring-gen-ai.html`, one text
call per language, and one full German episode from
`martinfowler.com/bliki/CircuitBreaker.html`.

| | de | en | fr |
|---|---|---|---|
| `[[TITEL:]]` emitted | yes | yes | yes |
| title | Erkundung generativer KI | Exploring Generative AI | Explorer l'IA générative |
| chapters | 5 | 5 | 5 |
| keyword translated | no | no | no |
| bracket survived into spoken text | no | no | no |
| words | 1,277 | 1,025 | 1,555 |

Every point the plan asked us to watch came out clean: markers present, chapter
counts inside the three-to-eight band, keywords German in all three languages,
the title translated per language, no bracket anywhere in the spoken text, and
the narration in the requested language. `TITLE`/`CHAPTER` acceptance in the
parser was never exercised — kept anyway, it costs one alternation.

### Narration is ~40% shorter than the 2026-08-07 baseline, and it is not this change

The same article measured 16,299 characters on 2026-08-07 and 9,716 today. To
tell the new instruction apart from model drift, the **old** Phase 1 instruction
was run against the same URL on the same day: 8,752 characters — *shorter still*
than the new one. So the marker instructions did not cost fidelity; something
outside this repo did, either the model or the article. Recorded rather than
chased: "fidelity over brevity, accept drift for v1" is the standing decision,
and the drift is now visible rather than assumed. Owner's call on 2026-08-09:
accepted, no action — the instruction has always licensed dropping tables,
lists, captions, navigation and boilerplate, and losing those is the intended
behaviour rather than a fidelity failure.

### Chapter timestamps, measured

`Circuit Breaker`, 9 min 5 s, six chunks, five chapters:

```
chunk seconds  23.9, 86.2, 99.5, 85.7, 109.1, 140.1
00:23.9  Die Gefahr kaskadierender Systemausfälle
01:50.1  Funktionsweise eines einfachen Schutzschalters
03:29.6  Die automatische Wiederherstellung im halboffenen Zustand
04:55.4  Praxisnahe Varianten und erweiterte Kriterien
06:44.5  Überwachung und Strategien für den Ausfallfall
```

Every start is exactly a prefix sum of the measured chunk durations, strictly
increasing, and inside the episode duration. The first chapter begins after the
cold open rather than at zero, which is what the instruction asks for.

### Decisions worth keeping

- **The narration cache stores the raw model output, markers included.** Parsing
  happens after the cache, so the parser can change without paying for the
  article again. The consequence is that `job.text` — the transcript, the
  character count and what is charged for — is the *parsed* text, so all three
  describe exactly what gets spoken.
- **Chapters are chunked per section.** A chunk that spanned a chapter boundary
  would put that boundary somewhere inside a measured duration, and the
  timestamp could then only be estimated. The price is a few chunks that are not
  filled to 3,800 bytes; the CircuitBreaker run took six chunks where four would
  have fitted the text.
- **The job record carries `language`, not just `voice`.** Not in the plan, but
  the retry button reads the failed job's own parameters, and the chunk cache is
  keyed by language — a retry that picked the language up from the form instead
  would silently re-buy every chunk whenever the form had moved on.
- **The old caches and the one stored episode were discarded**, as agreed: the
  prompt changed, so cached narration has no markers and a cached run would look
  like a bug in the new code.

### Both voices really do speak all three languages

Re-verified on the wire, one short sentence per combination, because Google's
`voices.list` reports `en-US` only for Iapetus and Umbriel and a silently
ignored `languageCode` would have been audible but not visible:

```
de Iapetus 4.13s   de Umbriel 4.45s
en Iapetus 5.21s   en Umbriel 4.89s
fr Iapetus 5.81s   fr Umbriel 5.49s
```

The durations track the sentence lengths (French longest, German shortest),
which is what an ignored language code would not have produced.

### Two URLs that no longer retrieve

`simonwillison.net/2026/Aug/2/prompt-caching/` was listed in the plan as
verified fetchable; it returns `URL_RETRIEVAL_STATUS_ERROR` today, in all three
languages. `jvns.ca` still refuses retrieval and remains the cheap way to
exercise the failure path.

## Step 4 — cost gate and episode-length ceiling (2026-08-09)

Nothing expensive happens before the price is on screen. The job fetches the
article, stops at `awaiting`, and waits for a click. A hard ceiling refuses
absurdly long articles outright, including when the dialog has been switched off.

### What the two real runs cost against what was predicted

| | declined (`TwoHardThings`) | approved (`exploring-gen-ai`) |
|---|---|---|
| narration | 412 words, 2,767 chars | 975 words, 7,942 chars |
| dialog said | `Rund 0,04 €` | `Rund 0,10 €` |
| speech actually bought | nothing | 0,12 € |
| episode recorded | — | 0,14 € total, 9 min 12 s, 7 chunks, 6 chapters |
| wall clock | — | 2 min 7 s of work (the wait excluded) |

The declined run ended as `cancelled` with no audio, and re-submitting the same
URL brought the dialog straight back with `text_from_cache: true` — no second
text charge, which is the whole reason the pause is free.

### The dialog under-quotes, and the ceiling is looser than 30 minutes

`pricing.WORDS_PER_MINUTE = 135` is optimistic. Measured against the two real
German episodes on disk:

| episode | words | duration | actual wpm |
|---|---|---|---|
| Erkundung von Generativer KI | 975 | 9.2 min | 106.5 |
| Circuit Breaker | 1,181 | 9.1 min | 130.1 |

Two consequences, both since fixed — see the section below:

- **The approval dialog read low** — it quoted 0,10 € for an episode whose
  speech cost 0,12 €, about 21% under.
- **The ceiling refused by word count, not by minutes.** 1,800 seconds at
  135 wpm is 4,050 words; at the measured 106 wpm those 4,050 words are
  **38 minutes** of audio, not 30. The memory model then gives ~735 MB rather
  than ~593 MB — still inside the deployed 1 GiB, but the plan's "still fits if
  the model is 50% optimistic" margin does not survive that.

### Two speaking rates, because the two questions are different (owner's call)

The fix was not one constant but two, because the price and the ceiling were
never asking the same thing.

- **Price: a flat `ESTIMATE_MARGIN = 1.2` on every prediction.** Deliberately a
  fudge factor rather than a recalibration — two samples are not a calibration,
  and the owner's instruction was "it's just an estimate after all". It applies
  only to predictions; `actual_total_eur`, which is computed from the measured
  duration and recorded on the episode, stays the honest number. Re-quoting the
  approved run: **0,115 € against the 0,122 € actually billed**, where before it
  said 0,096 €.
- **Ceiling: `SLOWEST_WORDS_PER_MINUTE = 100`**, below the slowest narration yet
  measured, used by `pricing.longest_seconds` and by nothing else. A safety limit
  has to be wrong in the safe direction. The refusal now lands at **3,000
  words**, which is 28.3 minutes even at the slowest measured rate and 22 at the
  fastest — so the worst case is back to ~593 MB of the deployed 1 GiB, with the
  50%-optimistic margin intact.

Sharing one rate between the two was the actual defect: an estimate wants to be
central, a limit wants to be pessimistic, and a limit built on an optimistic
estimate is not a limit. `app.js` mirrors both constants, so a future change to
either is two edits.

### Decisions worth keeping

- **The one-at-a-time gate wraps synthesis, not the whole pipeline.** A job
  parked waiting for a human must not hold it, or clicking becomes a
  prerequisite for anybody else's job starting — on the single deployed
  container the whole app would appear frozen. The fetch is one API call
  returning about 16 KB and needs no memory protection.
- **The clock stops for any wait.** `elapsed` is divided by the chunks done to
  project a finishing time and is shown as how long the episode took. With the
  gate now after the fetch, a queue wait or an open dialog would otherwise be
  counted as work. Verified on the real run: 2 min 7 s of work, with the
  approval wait excluded.
- **A cached episode is never offered for approval.** A click there would spend
  nothing, and asking anyway trains the habit of clicking through without
  reading.
- **`cancelled` is not an error.** Its card is plain, offers the same article
  again, and says the text is still cached.
- **`too_long` gets no retry button.** The same article is the same length, so
  a retry could only fail identically; the card offers a different URL instead.

## Step 2 — episodes to a bucket and Firestore (2026-08-09)

Code complete and tested; the cloud resources are half-created and **the deploy
has not happened** — see "What is still to do" at the end.

### The narration now lives on the episode record

`Episode.text` holds the narration as spoken, markers already stripped. Before
this it existed only in the scratch cache, keyed by URL and language — and
scratch is an in-memory filesystem on Cloud Run, thrown away with the instance.
So a library episode's read-along transcript would have been blank after every
restart, on exactly the episodes that were worth keeping. Doing it before the
Firestore work means the document has its final shape from the first write.

Size is not a concern: 10–30 KB against Firestore's 1 MiB document limit, and
the 30-minute episode ceiling caps a narration well below that.

### Audio is served by the app, not by a signed URL

A signed URL works for anyone holding it, without signing in, until it expires —
which would put episode audio outside the IAP gate that the whole deployment is
built around. The two advantages usually claimed for signed URLs do not exist
here: egress costs the same from the bucket or from the container, and
byte-range seeking works either way.

So `store.local_audio(key)` fetches the object once into instance-local scratch
and hands back a real path, which goes to the same `FileResponse` that already
answers Range requests with 206. Seeking keeps working with no new code. The
scratch is capped at `config.AUDIO_SCRATCH_MB` (200 MB) and pruned
oldest-first, never evicting the file currently being served — unbounded, twenty
episodes in one session would add 160 MB on top of a synthesis that already peaks
near 600 MB. **Raising that cap means raising `--memory` too.**

### The trap: never ask the bucket about itself

The runtime service account gets `roles/storage.objectUser`, which permits
reading, writing and deleting objects but **not** `storage.buckets.get`. So
`client.get_bucket()`, `bucket.exists()` and `blob.reload()` all fail — with a
permission error that reads exactly like a credentials problem. `store_cloud.py`
constructs a bucket reference with `client.bucket(name)` and goes straight to
blobs, and the module docstring says so, because the failure mode is
indistinguishable from a broken login.

### A 403 no longer claims the login expired

`tts_agent` used to turn both 401 and 403 into "Google credentials expired.
Please run: gcloud auth application-default login". Deployed that is wrong three
times over: the service account does not expire, the command cannot be run in a
container, and the real cause is a missing role or a disabled API. A 401 is still
an expired credential everywhere; a 403 now reports a permission problem when
`K_SERVICE` is set (Cloud Run) and keeps the old message on a laptop, where a
stale ADC session really is the usual cause. The new error card carries no
"copy the command" button, because there is no command to copy.

### `GET /export` is the backup story

Deleted bucket objects come back for seven days, and everything measured from the
audio — peaks, duration, size, chunk durations — can be recomputed. A lost
Firestore document cannot be: the title and the creation date exist nowhere else.
`/export` returns every record as one JSON document, newest first. Scheduled
Firestore backups were rejected as disproportionate for a few hundred
sub-kilobyte records.

### Where episodes live is decided by one variable

`GCS_BUCKET` set → bucket and Firestore; empty → `backend/episodes/`. One setting
rather than a separate on/off flag, so the two cannot disagree. Paired with a
refusal to start: on Cloud Run with no bucket configured, `config.py` raises at
import rather than silently filing episodes on a disk that vanishes.

The cloud SDKs are imported lazily inside `store._cloud()`, so a local run never
loads them and the test suite (285 tests, ~4 s, still offline) cannot reach a
network even by accident — `conftest.py` forces `GCS_BUCKET` empty on top of
that.

### What is still to do

Done: the bucket `gs://go-de-internal-aherzberg-podcast` (europe-west4, uniform
access, public access prevention), Firestore delete protection on the existing
`(default)` database, and the `storage`/`firestore` APIs.

Not done — refused by this environment's permission gate, so they have to be run
by hand, and **the redeploy must wait until they are**: the two IAM grants in
step 6 of `docs/deploy.md`. Deploying with `GCS_BUCKET` set but the roles missing
would fail every episode write with the (now honest) permission error.

Nothing has been verified against the real service yet: no episode has been made
since the change, so the claim this whole step exists to make — an episode still
plays after the container has been replaced — is untested.

---

## Step 6 — the mobile shell: bottom tabs and a mini-player (2026-08-09)

The 720px layout in `app.css` had been written months before the screens it
describes existed, and this was the first walk through all of it at 390px. Most
of it was right. What was not:

### What the walk turned up

**The player's controls ran off the screen.** The speed control was supposed to
drop to its own full-width row; it never did, because it lives inside
`.player-right`, which does not wrap. At 390px the "2,0×" option was simply off
the right edge, unreachable. `.player-right` now steps out of the box tree at
this width (`display: contents`) so its children can be ordered against the play
button and the clock, which is what 2c draws: −15 / play / +30 with the clock
pushed right, speed on the row below.

**The approval dialog was no longer modal.** The tab bar and the mini-player are
fixed at `z-index: 20`; the design system gives `.dialog-backdrop` no stacking
order at all, so both painted *over* the modal. A tap on Bibliothek would have
walked away from a dialog waiting for an answer about money. The backdrop now
sits at `z-index: 30`.

**A long word was silently cut off.** `.pad` clips rather than scrolls, so one
unbroken token — a German compound, a URL read out in the narration — ran past
the column and the end of it just vanished. Titles, chapter rows and the
transcript now break; the flex and grid items also needed `min-width: 0`,
because their default `min-width: auto` holds them at least as wide as their
longest word and the break alone does nothing.

**The audio-load-failure line could hide under the tab bar.** `#playbar` sits
after `.pad`, so `.pad`'s bottom reserve does not cover it. It has its own now.

**The library's duration was already fixed.** The plan reported
`meta.dataset.dur` as missing; it is set at `frontend/app.js:1229`. Nothing to do.

### Deviations from the plan

- **The back chevron goes before the brand, not after.** `.nav-brand` carries
  `margin-right: auto`, so "after the brand" would have thrown it to the far
  right of the header. 2c puts it on the left, which is also where a back
  control belongs.
- **Its CSS is scoped `.app-nav .nav-back`, not `.nav-back`.** The breakpoint's
  own `.app-nav a { display: none }` is more specific than a bare class and
  would have hidden the chevron in the one place it is needed. Same reason its
  `[hidden]` rule is scoped that far as well.
- **The pill's clock has its own `.mini-time` class** rather than the rows'
  `.ep-dur`, which is `display: none` at this width — that is the whole point of
  the meta line the library folds it into.
- **`refreshMini()` dropped.** It was a wrapper that only called `updateMini()`;
  `route()` calls that directly.
- **The 390px screenshots are not committed.** The repository tracks no binaries
  at all — the mockups directory is in `.gitignore` — and starting now for a set
  of phone screenshots was not worth the precedent. Every screen was walked and
  compared against turn 2 of the canvas in the browser.

### Not done

**Step 5 of task 4 — the check on a real phone.** Background playback with the
screen locked, the lock-screen title, the home-screen icon, and whether the tab
bar clears the home indicator in a standalone window. None of that can be
answered from a desktop viewport, and none of it has been tried. The
`padding: 10px 0 18px` on the tab bar is the design's guess at clearing the home
indicator and remains a guess until someone looks.

### What the code review caught afterwards

**The mini-player covered the audio-load-failure line.** `#playbar` had been
given a bottom reserve for the tab bar but not for the pill, and the two are
always on screen together in the one case that matters: a failed load happens on
the way into an episode, so `nowPlaying` is set and the pill is docked. Measured
at 390px with a long library scrolled to the bottom, the sentence explaining why
nothing plays sat entirely behind the pill — the user got a dead pill and no
reason. `.has-mini #playbar` now reserves both.

**The play button was never the size the design asks for.** Below 720px
`.player-controls .btn-play` and `.player-controls .btn` weigh exactly the same,
and the generic one came second, so the primary control rendered at 44px/12px —
identical to the −15 s and +30 s buttons beside it. Pre-existing, and invisible
unless measured, because the shape is right and only the size is wrong. The two
rules are now in the order their specificity requires, with a comment saying so.

**The pill was pointer-only.** It was a `<div>` with a click handler: no role, no
tab stop, nothing announced. Its title is now a real `<a href="#folge/…">`, which
gives the keyboard and a screen reader the same destination the tap has. A link
rather than `role="button"` on the pill itself, because the pause button inside
it may not sit inside another control.

## Personas (Step 7, 2026-08-14)

**The style is a whole prompt, not a modifier.** Three narration styles ship —
`voll`, `kurz`, `begeistert` — and each is its own complete system instruction in
`backend/personas.py`. A shared skeleton with a swappable paragraph was the
obvious shape and the wrong one: the styles disagree about whether there is a
cold open, whether chapter markers exist at all, how long the result may be, and
whether the narrator is allowed to say what surprised it.

**Most of what a "scientific paper" persona would have done, the default already
did.** Tried on a real paper before any of this was built, the existing prompt
dropped inline citations like "(Dasgupta and Maskin 2005)" of its own accord and
handled figure references sensibly — the instruction against parenthetical asides
that do not work aloud was already covering it. Rather than a fourth persona, the
default now names those behaviours explicitly, plus cutting the appendix and the
bibliography. The fidelity rule was softened at the same time: "preserve all
important names" made it read a ten-name author list aloud.

**The default persona had to stay invisible in the key.** Both the narration
cache and the episode store key on what was asked for, and the persona has to be
in there or a Kurzfassung would be served in place of the full episode forever.
But every episode already on disk was made before personas existed, so a suffix
for the default would have made the whole library unreachable — the rows would
still be listed while the next run of the same URL bought the article again.
`personas.key_part` returns "" for the default, which keeps the old keys exact.

**Eight chunks at a time instead of four.** Billing is by text volume, not by
wall-clock time, so the only cost is memory, and eight chunks in flight are about
1.4 MB of PCM each against the tens of megabytes the assembled episode already
holds. Unmeasured so far: whether Google rate-limits at eight. If it does, the
chunk retry and the per-chunk cache mean a re-run resumes rather than re-paying.

---

## Step 7 — Voreinstellungen as one line and a sheet (2026-08-14)

Design turn 4a: the three segmented controls leave the Aufnehmen page and become
a single line stating their values, with the fields one tap behind it. Turn 4e
puts that panel in a dialog on desktop; the owner asked for the sheet at every
width instead.

### What made this small

**The radios kept their ids, names and values.** They moved from a `.row-fields`
block in the hero into a `.prefs-panel` inside the sheet, and nothing else in
`app.js` changed: `start()`, the error card's retry and the player's "Neu
synthetisieren" all still read `#voice input:checked` and have no idea a sheet
exists. That is also the reason for one container rather than 4a's sheet plus
4e's dialog — two would have meant either duplicate ids or moving the fields in
the DOM between breakpoints, and this project has already been bitten once by
moving a live element.

### Decisions the handoff did not settle

- **"Kurz" in the control, "Kurzfassung" everywhere else.** Three Stil options
  have to fit one 390px row; the canvas shortens it for the same reason.
  `PERSONA_LABELS` still carries the long form, so the library filter chips and
  the cost dialog are untouched.
- **The voice error stays on the page**, not inside the panel as the README asks.
  An error about the voice usually arrives with the panel closed, and a message
  inside a closed sheet is a message nobody sees.
- **Values are stored on every change, not on "Fertig".** There is no Save; a
  value that only survived if you closed the sheet the approved way would be
  worse than not remembering it at all.
- **A stored value the app no longer offers is ignored**, leaving the default
  checked. The stored string is compared against each radio rather than spliced
  into a selector — it comes from `localStorage`, and a quote in it would throw
  from `querySelector` instead of simply not matching.

### The column is now centred

Reversing a rule `CLAUDE.md` and `app.css` both stated, on the owner's request.
Four things share the axis — `.app-nav`, `.pad`, `#playbar` and the sheet — and
`#playbar` needs its own copy because it is a sibling of `.pad`. The sheet is
centred with a negative margin rather than `translateX(-50%)`, because the
slide-up animation already owns `transform` and the two would cancel.

What was given up: the URL field no longer stays in one place as the window
resizes, which is what the left edge bought. And the hero is capped at 560px
inside a 900px column, so on a wide screen the heading sits left of the frame's
centre while the sheet is centred in it — the pill and the panel it opens are not
on the same axis. Both were flagged before the change and accepted.

### Verified

At 390px, 320px, 667×375 (small phone landscape) and 1280px: opening focuses the
chosen option of the first field; Escape, the scrim and "Fertig" all close and
return focus to the line; a click inside the sheet does not close it; a change
rewrites the line and the stored value at once; `setBusy` disables the line and
closes the sheet; no screen scrolls sideways. In landscape the sheet is 361px in
a 375px viewport — "Fertig" is reachable with 14px to spare, which is the
tightest thing in the layout.

### Not done

No real episode has been synthesized through the new control, and nothing has
been tried on a phone.

### F-Expo-1 — expo-audio's `playbackRate` is a read-only property (2026-08-16)

Assigning `player.playbackRate = rate` throws
`Cannot assign to property 'playbackRate' which has only a getter` at runtime
on SDK 57; the setter is the method `player.setPlaybackRate(rate)`. The jest
mock originally modelled it as a writable field, so 49 green tests hid a
crash-on-first-tap. The mock now defines it getter-only so the mistake cannot
come back quietly.
