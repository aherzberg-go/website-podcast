# Podcast Reader: Strategy & Roadmap

**Scope:** the `design_handoff_podcast_reader` redesign plus the six new features it
implies (episode library, player with chapters and speed, batch queue, output
language, usage & cost, mobile web) — plus MP3 storage and eventual Cloud Run
deployment.

**Shape:** nine phases. Each one ends with an app that runs, passes its tests and
is usable. No phase leaves the codebase half-migrated.

---

## Sequencing strategy

Five principles decided the order. They exist to avoid one specific failure:
building the visible parts first, then discovering the foundation has to change
underneath them.

**1. Do the format and key churn first, while tests are the only consumer.**
Three things change what bytes land on disk: MP3 instead of WAV, language in the
cache key, and the episode metadata record. Every one of them is a rename-and-
rewrite if done after the library and player read from them. Right now the only
consumer is the test suite, so the cost is near zero. This is why Phase 1 is
entirely invisible from the browser.

**2. Never leave the app broken between phases.** Phase 1 changes the storage
layer while the existing `frontend/index.html` keeps working untouched — it asks
for `/audio/{id}`, and it gets audio, MP3 or not. Phase 2 replaces that page
wholesale on a backend that has already stopped moving. At no point is there a
half-built frontend talking to a half-built backend.

**3. The two keystones go before their dependents.** There are exactly two:

- **The storage seam** (`backend/store.py`, Phase 1) — the audio-blob and
  metadata-record boundary. Library, player, usage and the Firestore migration
  all sit on top of it. Built once, in Phase 1, with a filesystem implementation.
- **The CSS class layer** (Phase 2) — because the design reference is built
  entirely from inline `style="..."` attributes, and inline styles beat every
  stylesheet selector including those inside a media query. Copying the mockup's
  markup verbatim makes the Phase 8 mobile breakpoint impossible to write without
  `!important` on hundreds of properties. The inline values must be lifted into
  classes *as they are copied*, not afterwards.

**4. Isolate the work that needs live API calls into one phase.** Everything that
changes what the model produces — output language, article title, chapter markers
— is a single prompt rewrite in Phase 3. Those changes cannot be validated
offline; they need real articles and real money. Grouping them means one round of
live validation instead of three, and it keeps Phases 1, 2, 4–8 fully testable
with no network.

**5. Deployment is last and changes almost nothing.** Because of the Phase 1 seam,
Cloud Run + IAP + GCS + Firestore is a new implementation of four functions. If
it turns out not to be worth the monthly cost, Phases 1–8 are unaffected.

### Why not the obvious order

The tempting order is "redesign the screen first, it's the visible part." That
puts the frontend on top of a cache key, an audio format and a metadata schema
that all still have to change — so the screens get built, then rebuilt. The
ordering above pays the boring cost first, once.

---

## Roadmap

### Phase 1 — Audio pipeline & storage foundation
*Backend only. The current UI keeps working unchanged.*

MP3 encoding via `ffmpeg` (45 MB → 8 MB, measured). Per-chunk audio cache so an
interrupted job resumes instead of re-paying. Exponential backoff that
distinguishes HTTP 429 from a permanent failure. Measured duration, waveform
peaks and per-chunk durations. The `store.py` seam and the episode metadata
record. Cache keys gain language. Cost model as pure functions.

**Ships:** the same app, with audio files six times smaller and every finished
episode recorded in a metadata file.

**Detailed plan:** `2026-08-07-phase-1-audio-pipeline.md`

### Phase 2 — Frontend foundation & Aufnehmen
*Frontend only. Backend untouched.*

The CSS class layer extracted from the design reference's inline styles. Self-
hosted Caprasimo and Figtree (the design system `@import`s them from Google
Fonts, which breaks a local-only app when offline). App shell, `.nav` header,
hash routing over show/hide sections with one persistent `<audio>` element —
never separate HTML pages, or the Phase 8 mini-player cannot survive navigation.
Screens 1b and 1c rebuilt: idle, running, done, error. Lucide icons inlined as
SVG. German number formatting via `toLocaleString('de-DE')`.

**Ships:** the redesign, replacing today's unstyled page.

**Detailed plan:** `2026-08-08-phase-2-frontend-aufnehmen.md`

**Revised after the design was regenerated on 2026-08-08.** The handoff now ships
`app/app.css` — a production layout layer with every class and the whole 720px
breakpoint already written — so the inline-style extraction that made this phase
risky is gone. It also adds the states that were missing: done, error (three
cases), empty, no-chapters, a cost-gate dialog, and an explicit rule for a
control that ships before its backend. Two corrections fell out of planning
against it: "frontend only, backend untouched" does not hold (the running card
needs half a dozen fields `/status` does not report), and `app.css` diverges from
the canvas in five small places, listed in the detailed plan.

### Phase 3 — Content step: language, title, chapters
*Backend + two segmented controls. The one phase that needs live API calls.*

One rewrite of `content_agent.SYSTEM_INSTRUCTION`: emit `[[TITEL: …]]` and
`[[KAPITEL: …]]` markers, and write in a requested language. Per-language style
prompt and `languageCode`. Marker-aware chunking so every chapter starts at a
chunk boundary — which makes chapter timestamps a running sum of measured chunk
durations, exact rather than estimated. Deutsch / English / Français segmented
control. Inline markers rather than a JSON response schema, because forced JSON
and the `url_context` tool do not combine reliably, and because switching would
mean rewriting the retrieval-status validation that stops the model inventing an
article.

**Ships:** three output languages, real article titles, chapter data recorded.

### Phase 4 — Cost gate & rich progress
*Backend state machine + the Aufnehmen screen from Phase 2.*

The gap the design does not cover: its cost readout sits inside the *running*
card, after the money is committed. A single URL can reach ~2 hours of audio
(~1.70 €) under the current `MAX_OUTPUT_TOKENS`, and the batch screen invites
twenty URLs on one click. So: a new job state that stops after the fetch and
shows "1.840 Wörter · ca. 13 min · geschätzt 0,22 €" until confirmed. The
narration is already cached at that point, so confirming is free and cancelling
wastes only the ~0.04 € text step. Opt-in per request, so nothing else has to
change. Plus the per-chunk progress strip, the ETA, and the "Text aus Cache"
indicator.

**Ships:** no accidental spend, and the running screen at full fidelity.

### Phase 5 — Player & Library
*Screens 1d and 1f. All data already recorded by Phases 1 and 3.*

Waveform from stored peaks (min–max stretched — real narration envelopes are
nearly flat, so unstretched bars read as a solid block). Speed via
`playbackRate`, ±15/30 s, chapter list that seeks. Library from
`store.list_meta()` with filters. **Media Session API** — absent from the
handoff, and the difference between a page that plays audio and something usable
on a walk: lock-screen title, artwork and transport, with ±15/30 s mapped to
`seekbackward`/`seekforward`. Delete, which the design also omits while showing
a cache size that only grows.

**Ships:** the app becomes usable away from the keyboard.

### Phase 6 — Batch
*Screen 1e.*

A single serial worker so `TTS_CONCURRENCY` stays at 4 overall. Per-item status
rows, with retrieval refusal kept visually distinct from a synthesis error. The
pre-flight estimate the mockup shows cannot be computed before fetching — it is
replaced with an average over past episodes from the metadata records, labelled
as such.

### Phase 7 — Usage
*Screen 1g.*

An append-only event log, because cache hits produce no episode record and the
"Durch Cache gespart" tile counts exactly those. Stat tiles, seven-day bar
chart, table with cache-hit rows.

### Phase 8 — Mobile
*One 720px breakpoint. CSS over finished screens.*

Bottom tab bar, brand-only header with back chevron, stacked input, full-width
segmented controls, ≥44px tap targets, reflowed player, mini-player docked above
the tabs, table-to-list on Nutzung. Possible only because Phase 2 produced
classes rather than inline styles.

### Phase 9 — Deploy
*New implementations behind the Phase 1 seam.*

Cloud Run with `--no-cpu-throttling --min-instances=0 --max-instances=1`:
background threads need CPU outside request handling, polling keeps the instance
alive while a job runs, and it still scales to zero when the tab closes. IAP
enabled directly on the service — no load balancer, no accounts, identity
arriving in `X-Goog-Authenticated-User-Email`. Audio to a private GCS bucket
served by short-lived signed URLs, so the browser gets native Range seeking and
the container pays no egress. Metadata to Firestore (1 MiB per document, so it
holds metadata only — never the audio). Jobs stay in memory: a Firestore record
reading `"running"` after the instance died would describe work nobody is doing,
where a 404 lets the UI say so honestly. `ffmpeg` is one `apt-get` line. ADC
becomes the service account, so the recurring `gcloud auth` expiry disappears.

**DEFERRED here from Phase 1: stream PCM into `ffmpeg` instead of assembling a
WAV in memory.** Measured on 2026-08-07, on one real 16-minute episode:

| | Peak RSS, Python side |
|---|---|
| Today, after the two cheap Phase 1 fixes | **~280 MB** (279.7 → ~222 MB was the win those fixes bought) |
| Feeding `ffmpeg` the raw PCM frames chunk by chunk | **98.2 MB** |

Identical wall time, byte-identical MP3 output. Container memory is higher than
the Python figure — about **351 MB** for one episode, counting the tmpfs the
scratch chunks sit on and `ffmpeg`'s own child process. That is the number that
matters here: **two concurrent jobs would OOM a 512 MiB instance**, and the batch
screen (Phase 6) invites exactly that, even though it serialises jobs — a second
browser tab does not.

Deliberately not done in Phase 1. The remaining peak is set inside
`audio.concat_wav`, which builds the whole episode as one `bytes` object; getting
rid of it means the assembled-WAV step stops existing as a value and becomes a
producer feeding a subprocess's stdin, with the duration and the waveform peaks
computed on the way past rather than read back from a finished buffer. That is
more moving parts, in the one place where a mistake is inaudible until someone
listens to the whole episode — bought for memory that costs nothing on this
machine and only matters once the app runs on a small Cloud Run instance. Decide
it here, on these numbers: if the instance is sized at 1 GiB or more and one job
at a time is genuinely enough, the current code is fine as it stands.

---

## Cross-cutting decisions already made

| Decision | Rationale |
|---|---|
| MP3, CBR 64 kbps, mono, 24 kHz | Verified: 45 MB → 8.0 MB, 2.5 s to encode, duration preserved to the microsecond. Universal browser support including Safari; CBR keeps byte-offset seeking linear. Opus is smaller but its Safari support is patchy. |
| `ffmpeg` as a subprocess | Already installed here (8.1.2); one `apt-get` line in a container. No new Python dependency. **`pydub` stays forbidden** — it imports `audioop`, removed in Python 3.13. |
| LINEAR16 per chunk, encode once at the end | Chunk durations must be exact for chapter timestamps, and only PCM gives that without decoding. Encoding does not shift the timeline. |
| Existing cache is discarded | Confirmed with the user. Old entries carry no metadata and their URLs are unrecoverable from a hash. |
| Jobs stay in memory | Simpler *and* more honest than persisting them; see Phase 9. |
| Every rate in one `pricing.py` | None has been checked against an invoice. One module means one correction fixes every number the UI shows. |

## Known risks

- **Cost rates are unverified.** The 25-tokens-per-second audio figure is
  documented for Live Translate, not for `gemini-2.5-flash-tts`; it cross-checks
  against this project's own "≈$0.90/hour" note to within 5%. Also: the quoted
  text-model input rate is explicitly *not* for the global endpoint, while
  `config.LOCATION` defaults to `"global"`, and the quoted prices are 3.5 Flash
  while `config.TEXT_MODEL` is `gemini-3.6-flash`. Check the first real invoice.
- **TTS quota is unknown.** 12 chunks at 4-way concurrency is a burst; a batch is
  a sustained one. Phase 1's backoff is the mitigation; the per-chunk cache means
  a late failure never discards paid work.
- **The access token is fetched once per job** and long jobs may outlive it.
  Not addressed in Phase 1; revisit if it appears in practice.
- **IAP sessions expire mid-job**, turning `/status` into a redirect to a login
  page and `response.json()` into a throw. Handled in Phase 9.
- **Closing the tab mid-synthesis** on Cloud Run kills the instance within 15
  minutes. The per-chunk cache turns that from lost money into a cheap retry.
- **Memory per job is ~280 MB Python-side, ~351 MB of container memory** for one
  16-minute episode, because the whole episode is assembled in memory as a WAV
  before encoding. A 512 MiB instance therefore holds exactly one job, and two
  concurrent jobs would OOM it. Mitigations, in increasing order of effort: size
  the instance at 1 GiB, or take the deferred streaming-encode item in Phase 9
  (measured at 98.2 MB, same wall time, byte-identical output). Costs nothing
  locally, so this is a deployment risk only.
