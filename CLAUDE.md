# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# Communication Style

I'm a mathematician, no formal CS background, but some programming
experience (~200 hrs, small personal projects). I implement a lot through
you without knowing the codebase itself in detail. Keep jargon minimal and
briefly gloss any term that isn't obvious.

**I trust you on code. Report consequences, not implementation.**

## The filter

Before putting anything in a summary, ask: *does this change what I see, what
I have to do, what it costs, or a decision that's mine to make?*

- **Yes** → tell me, phrased as the consequence rather than the mechanism.
  "An interrupted run could have left a half-written episode that plays as
  silence" is what I need. "`write()` truncates before writing, so we switched
  to `os.replace`" is the same fact and useless to me.
- **No** → do it and say nothing.

A code-level finding is worth reporting only once you've translated it into
something I could notice. If it doesn't translate, it isn't for me.

## Always tell me

- **Decisions that are mine** — anything where you'd otherwise guess at my
  intent, spend money, or pick between options I'd have a view on.
- **Where the result differs from what we planned**, when the difference is
  something I'd notice or that changes what I decide next.
- **What doesn't work, what you skipped, what's still missing** — including
  conditions under which something only half works.
- **Money, data loss, and anything hard to undo**, before it happens.
- **What I need to do next**, if anything.

## Never include

- Refactors, renames, file layout, test structure, code hygiene — anything with
  no observable effect.
- Which implementation you picked and why, when the alternatives would look
  identical to me.
- Quality commentary on your own work: no "what's better", no "much cleaner
  now", no recounting how thorough the checking was. Verified work is just
  stated as done.
- File, line, or commit counts presented as if they were results.
- Restating my request back to me.

## Shape

Lead with what is true now that wasn't before. Default to short: if nothing
consequential happened, "done, verified, here's the one thing to know" is a
complete answer. Length should track how much I actually have to decide, not
how much work you did.

## Project status

Implemented and verified end to end on 2026-08-07; the designed frontend
landed 2026-08-08 (Phase 2); output language, real article titles and chapter
timestamps landed 2026-08-09 (Step 3); the episode library and the player landed
2026-08-09 (Step 5). See
`docs/superpowers/specs/2026-08-07-url-to-podcast-design.md` for the design,
`docs/superpowers/plans/2026-08-07-url-to-podcast.md` for the build plan,
`docs/superpowers/plans/2026-08-08-phase-2-frontend-aufnehmen.md` for Phase 2,
`docs/superpowers/plans/2026-08-09-step-3-language-titles-chapters.md` for
Step 3, `docs/superpowers/plans/2026-08-09-step-5-library-and-player.md` for
Step 5, `docs/superpowers/plans/2026-08-09-step-6-mobile.md` for the mobile
shell (Step 6, landed 2026-08-09), and `implementation-notes.md` for what was
learned while building them.

**The native Expo app is built** (2026-08-16): `expo-app/` is a runnable
project with full behavioural parity to the mobile web app — the job flow with
every card state and the money gate, the library with derived filters and
per-episode progress, the player with resume/speed/chapters/re-synthesis, all
verified on the iOS simulator against a local backend without spending
anything. The plan was
`docs/superpowers/plans/2026-08-15-expo-mobile-port.md` (behaviour extracted
into `docs/superpowers/specs/2026-08-15-expo-port-recon.md`); `expo-app/README.md`
says how to run it. **What remains is the owner's device pass** —
`docs/superpowers/specs/2026-08-16-expo-device-handback.md` lists it: the lock
screen (unprovable on the simulator) and one deliberately paid end-to-end run.

The two spikes that de-risked this are closed, their verdicts in their plans:

- `docs/superpowers/plans/2026-08-15-spike-1-background-audio.md` — `expo-audio`
  does give background playback and working lock-screen controls on a real
  iPhone, streaming from this project's own `/audio/{key}`.
- `docs/superpowers/plans/2026-08-15-spike-2-async-storage.md` — `AsyncStorage`
  holds playback position and speed, including across a full app kill and a
  pause pressed on the lock screen.

`docs/superpowers/specs/2026-08-15-expo-mobile-transition-brief.md` predates
both the spikes and the build; read the plans above and the port plan for what
is settled.

Signing in to the **deployed** backend is the remaining open question, and it is
research rather than a blocker: the app talks to a laptop on the LAN today. See
`docs/superpowers/specs/2026-08-15-mobile-auth-handoff.md` for the question and
`docs/superpowers/specs/2026-08-15-mobile-auth-recommendation.md` for the
answer.

**One rule from Spike 2 that the mobile player must not lose: gate the
position *writer*, not just the resume.** On the web, reading the stored
position is instant, so `startEpisode` can seek before anything else happens.
On the phone the read is a promise, and while it is in flight the player
honestly reports `currentTime = 0`. An ungated "remember where we are" writer
fires in that window and saves that `0` over the position it is about to
restore — silently erasing how far the listener got. This is implemented (and
test-pinned) in `expo-app/lib/player.ts`: both writers early-return until
`resumeReady`, and every `load()` re-checks a generation counter after each
await so two quick taps on different episodes cannot file one episode's
positions under the other's key. Do not weaken either guard.

```bash
uv sync                                        # install
uv run pytest                                  # 292 tests, no network access
uv run uvicorn backend.main:app --port 8000    # run, then open localhost:8000
```

No linter or formatter is configured.

## Where to write things down

Everything above is an index into `docs/`. When you produce a document, it goes
in one of these, named `YYYY-MM-DD-<topic>.md`:

- **`docs/superpowers/specs/`** — the thinking *before* the work: designs,
  briefs, handoffs, research answers. A spec may go stale; say so in it rather
  than silently leaving it wrong.
- **`docs/superpowers/plans/`** — implementation plans, task by task. **A
  spike's verdict belongs in its own plan**, written back into the same file
  (title marked passed/closed, checklist ticked, a Findings section), so the
  question and its answer stay in one place.
- **`docs/superpowers/reports/`** — what actually happened when it diverged
  from the plan.
- **`implementation-notes.md`** — cross-cutting lessons learned from code that
  now exists, not from work still being planned.
- **This file** — the index, plus any rule a future agent must not miss. If
  losing a finding would cost real money or silently break something for the
  user, it belongs here too, not only in the plan.

**A document that exists only in your working tree is invisible to every other
agent — commit it.** Isolated worktrees and fresh clones start from what is
committed, so an uncommitted plan cannot be read by whoever picks the work up
next; it is also one `git clean` away from gone. This was learned the hard way:
the whole 2026-08-15 mobile effort sat untracked across three agents' sessions,
including one plan whose committed-looking copy still said its findings were
pending.

Note: the sections below were written before implementation. Where they
disagree with the code, the code and `implementation-notes.md` are current —
in particular, speech goes through the Cloud Text-to-Speech API rather than
Vertex AI, and the model names are now verified rather than provisional.

## What this project is

Paste a URL into a web page, get back a podcast-style spoken version of that
article in German, English or French. Two Gemini calls in sequence — one
rewrites the article into narration in the chosen language, one turns that text
into speech. Personal tool, single user; it runs locally and on Cloud Run
behind a Google sign-in.

## The frontend

Since Phase 2 the frontend is the designed app shell, not the original
unstyled page: one `frontend/index.html` holding every screen as a
`<section>`, one `frontend/app.js` (hash router, polling, rendering), and two
stylesheets. Sections are shown and hidden rather than navigated to, so the
single `<audio>` element survives tab switches. Plain HTML, CSS and vanilla
ES2022 — **no framework, no build step, no npm, no TypeScript.** That is a
project constraint, not an oversight.

Aufnehmen, Bibliothek, the player and the mobile shell are built. Stapel and
Nutzung still ship as honest "kommt in einer späteren Version" panels.

**What is playing lives in one module-level object, `nowPlaying`, not in the
player screen.** Three things read it — the library (which row to mark and how
far its bar goes), the player (the waveform, the clock, the current chapter),
and the mobile mini-player (the title, the bar, the clock, the glyph). Screens
subscribe with `onPlaybackChange` and update *in place*: that fires several
times a second, and rebuilding a list there drops keyboard focus and fights the
user's scrolling.

**Below 720px the header's links are replaced by a fixed bottom tab bar, and a
mini-player docks above it** whenever an episode is loaded and the player screen
is not open — paused included, because the pill is how playback is resumed.
Tapping the pill opens the player; tapping its button toggles play without
navigating. Both live outside `<main>` and outside every `<section>`. The player
screen gets a back chevron in the header, because with the nav links hidden
there is otherwise no way back. None of the three appear above 720px.

**Stimme, Ausgabesprache and Stil are not on the Aufnehmen page** (design turn
4a). One `.prefs` line states the three current values — "Iapetus · Deutsch ·
Ausführlich" — and a bottom sheet one tap behind it holds the fields. **The sheet
is a sheet at every width**, not 4a's sheet below 720px and 4e's dialog above:
one container means one set of radios, and because those radios kept their ids,
names and values, `start()`, the error card's retry and the player's "Neu
synthetisieren" all still read `#voice input:checked` and know nothing about the
sheet. Two containers would have meant duplicate ids or moving fields in the DOM.

The three values are remembered in `localStorage` under
`url-zu-podcast:prefs`, so a choice outlives the tab — including a
non-German language, which is worth knowing before pasting a URL. A stored value
the app no longer offers is ignored rather than applied, which leaves the group's
default checked: nothing checked would make `start()` read `null.value`.

**The `<audio>` element is never moved in the DOM.** It sits outside every
`<section>` and outside any container a render function replaces. Carrying it
into re-rendered markup takes it out of the document and stops playback — this
was a real bug once already.

How far you got in an episode, and the playback speed, are remembered in
`localStorage`, not on the record. The consequence is deliberate and confirmed:
a laptop and a phone disagree about what has been heard, and the "Ungehört"
filter is right only on the device you used.

Both stylesheets are vendored from `design_handoff_podcast_reader/` (at the repo
root, and in `.gitignore` — it is a design dump, not source):

- `frontend/styles.css` — the Organic design system: tokens and components
  (`.btn`, `.card`, `.input`, `.seg`, `.tag`, `.nav`, `.table`, `.dialog`).
  **Do not edit it**, beyond the one `@font-face` block that replaced its
  Google Fonts `@import` so the app works offline.
- `frontend/app.css` — this app's layout layer, and ours to edit. It layers on
  top of the design system: `<div class="card job">`, never `<div class="job">`.
  Watch one trap: several classes here set `display`, which outranks the
  browser's own `[hidden]` rule — so `hidden` alone does not hide a
  `.dialog-backdrop`, a `.row`, a `.tabbar`, a `.mini` or the `.nav-back`
  chevron. Every place that needs it says so explicitly, and the chevron's rule
  has to be scoped `.app-nav .nav-back` because the breakpoint's own
  `.app-nav a { display: none }` outranks a bare class.

  A second trap the mobile shell introduced: the tab bar and the mini-player are
  `position: fixed` at `z-index: 20`, and the design system gives
  `.dialog-backdrop` no stacking order at all. `app.css` puts the backdrop at 30
  so a modal stays modal — without it the tab bar sits on top of a dialog that
  is waiting for an answer about money.

**The content column is centred, reversing the design system's left-hugging
rule.** That was the owner's call, not the design's; the note that used to stand
here said the column must never get `margin-inline: auto`, and it now does. Four
things share the axis and all four have to agree or one sits off to the side:
`.app-nav`, `.pad`, `#playbar` (a sibling of `.pad`, so it needs its own copy)
and the prefs `.sheet`. Below 720px the column is narrower than `--app-col`, so
`auto` resolves to zero and nothing moves.

Other rules the design imposes and the code depends on: one breakpoint at 720px;
no inline `style=` attributes except data-driven widths and heights; decorative
bar children are `<i>`, not `<span>`, because the CSS styles `> i` and the
mismatch fails silently.

## Planned architecture

FastAPI on `localhost:8000` serves both the JSON API and the frontend
(`GET /` returns `index.html`). Serving both from one origin is deliberate:
opening the HTML as a `file://` URL would trigger CORS errors against the API.

```
POST   /process  {url, voice, language, persona, confirm, force} → {job_id}
POST   /confirm/{job_id}      {proceed} → {ok}; 404 unknown, 409 not waiting
GET    /status/{job_id}       → the job snapshot (see below)
GET    /text/{job_id}         → {text} — the narration, fetched ONCE, not per poll
GET    /episodes              → {episodes: [...]} newest first, WITHOUT `text`
GET    /episodes/{key}        → one whole record, `text` included; 400 bad key, 404 unknown
DELETE /episodes/{key}        → {ok}; 400 bad key, 404 unknown
GET    /export                → every record, whole — the backup
GET    /audio/{audio_id}      → audio/mpeg, Range-capable
GET    /static/<file>         → frontend/ — stylesheets, app.js, fonts
```

**The list omits the narration on purpose.** It is by far the largest field on a
record and no library row shows it; twenty episodes would ship a few hundred
kilobytes of prose nobody is reading. `/episodes/{key}` is the only route that
serves it, and the player is the only caller.

`force` on `/process` is "Neu synthetisieren": buy the speech again even though
this exact episode is already stored. It re-spends the full amount, so it still
goes through the approval gate — which happens by itself, because the gate lives
inside the branch the flag steers the job into.

`/status` always carries `state`, `stage`, `progress`, `url`, `voice`,
`language`, `persona`, `title`, `host`, `words`, `chars`, `chunks_done`,
`chunks_total`,
`has_text`, `text_from_cache`, `queued`, `cost_eur`, `synthesis_eur` and
`elapsed`, plus `audio_id` and `error` + `error_kind` once they are known. The
narration itself is **not** in this payload — it is ~16 KB and the browser polls
once a second, so it comes from `/text/{job_id}` once `has_text` turns true. The
frontend renders one shape rather than
guarding every key, and picks its error card from `error_kind`
(`retrieval | auth | synthesis | too_long`) — never by matching the English
message.

`state` is `pending | running | awaiting | done | error | cancelled`.
`cost_eur` is the whole episode; `synthesis_eur` is only what a click on
"Synthetisieren" would spend, which is what the approval dialog approves.

Work runs in a background thread; jobs live in an in-process dict. **One
*synthesis* at a time** — a second job fetches freely but waits before buying
speech, and says so via `queued`, because two concurrent episodes exceed the
memory of a single small container. The gate deliberately does not cover the
fetch: a job parked waiting for approval would otherwise hold it, and clicking
would become a prerequisite for anybody else's job starting. Polling
rather than a blocking request, because a full article takes minutes to
synthesize and a single long request risks a browser timeout after all the
API cost has already been spent.

Pipeline: `URL → content_agent (Gemini + url_context tool) → raw narration with
markers → narration.parse (title and chapters lifted out) → per-chapter
paragraph chunks → tts_agent (one TTS call per chunk) → WAV concatenation →
MP3 via ffmpeg → stored episode`.

Nothing is spent twice: the narration and each synthesized chunk live in
`backend/cache/`, the finished episode and its metadata in
`backend/episodes/<sha256(url|voice|language)[:16]>.{mp3,json}`, and both are
checked before any API call.

**Nothing expensive happens without the price being shown first.** After the
fetch — which is cheap and cached — the job stops at `awaiting` and waits for
`POST /confirm`. The pause costs nothing, because the narration is already in the
cache: declining and re-submitting the same URL buys no text a second time. The
backend always pauses when `confirm` is true; the "don't ask me under 0,25 €"
rule lives in the browser, because the amount is only known after the fetch and
the browser is the only place that can decide whether it wanted to be asked.
`config.CONFIRM_TIMEOUT_SECONDS` (30 min) treats an unanswered job as cancelled
so a local run cannot accumulate parked threads.

**`config.MAX_EPISODE_SECONDS` (1,800) is a hard refusal, not a warning.** The
dialog can be suppressed for small amounts, and then nothing else is watching.
The value is set by container memory, which scales at roughly six times the
assembled audio plus 75 MB. Raising it means raising `--memory` too: exceeding
the container's memory is a silent kill, with no error and the money already
spent.

**Two speaking rates, on purpose.** `pricing.WORDS_PER_MINUTE` (135, plus a flat
`ESTIMATE_MARGIN` of 1.2) answers "what will this probably cost". The ceiling
asks a different question — "what is the worst this could turn into" — and so
refuses by `pricing.SLOWEST_WORDS_PER_MINUTE` (100), below the slowest narration
yet measured. Sharing one rate meant a 30-minute limit admitting a 38-minute
episode, because a safety limit built on an optimistic rate is not a limit.

The ceiling's arithmetic stays on the server: `/status` carries
`longest_seconds` and `ceiling_seconds`, so the refusal card states the policy
it was handed rather than a copy of it. Only the estimate's rate is mirrored
into `app.js`, for the one sentence in the dialog that names a length.

## Decisions with non-obvious reasoning

- **Do not use `pydub`.** It depends on the stdlib `audioop` module, which was
  removed in Python 3.13; this machine runs 3.14. Chunk concatenation uses the
  stdlib `wave` module — all TTS chunks come back in an identical PCM format,
  so joining them is a few lines.
- **`ffmpeg` is required** (reversing an earlier note that said it was not).
  It is called as a subprocess over pipes in `backend/encode.py` to encode the
  assembled episode to MP3: a 16-minute episode is 45 MB as WAV and 8.0 MB as
  64 kbps mono MP3, which is the difference between a pleasant and a painful
  download on a phone. It is not a Python dependency, and `pydub` stays
  forbidden regardless. Install with `brew install ffmpeg` locally, or one
  `apt-get install ffmpeg` line in a container.
- **`backend/cache/` and `backend/episodes/` are two different directories, and
  must stay that way.** `cache.py` writes only into `backend/cache/`
  (`config.CACHE_DIR`): regenerable scratch — narration text, and per-chunk
  audio under `cache/chunks/<episode key>/` — that need not outlive a job.
  `store.py` writes only into `backend/episodes/` (`config.STORE_DIR`): finished
  episode MP3s and their `.json` metadata records, which are the only copy of
  work already paid for. `store.py` is the only module that changes when audio
  moves to Cloud Storage and metadata to Firestore. Until the quality review of
  2026-08-07 this split existed in the module names only — both wrote into
  `backend/cache/`, so "delete the cache to reclaim space" would have silently
  destroyed the library, and `store.list_meta()` globbed a directory `cache.py`
  was writing into as well. `STORE_DIR` must never equal `CACHE_DIR` nor sit
  inside it. Key shaping and atomic writing are shared through `backend/disk.py`
  so that neither half has to import the other.
- **Fidelity over brevity, but accept drift for v1.** The content agent is
  instructed not to summarize. The model will still compress long articles.
  Rather than a more expensive two-pass extract-then-rewrite, v1 makes a
  single call and makes the drift *visible*: check `finish_reason` for
  `MAX_TOKENS` and log the narration word count. Upgrade to two-pass only if
  real articles come out visibly thin.
- **One table for the output language.** `config.LANGUAGES` holds, per short
  code, the language name used in the content prompt, the BCP-47 code the
  speech API wants, and the spoken-style prompt. The old `LANGUAGE_CODE` and
  `STYLE_PROMPT` constants are gone and must not come back: while they existed,
  `language` shaped only the chunk cache key and the speech request read the
  constant, so asking for English would have filed German audio under an
  English key, permanently. Adding a fourth language is one entry here plus one
  radio button.
- **One table for the narration style, and the default one is invisible in the
  key.** `backend/personas.py` holds, per persona, its German label and the
  whole system instruction — not a fragment spliced into a shared template,
  because the three personas disagree about whether there is an introduction,
  whether there are chapters, how long the result may be, and whether the
  narrator may have a reaction of its own. `voll` is today's faithful narration,
  `kurz` is 150–400 words, `begeistert` tells a friend the interesting parts and
  is the only one allowed to speak in the first person (it still may not add a
  fact the article does not contain). The persona is part of the narration cache
  key and the episode key, so a Kurzfassung and a full narration of one article
  are two episodes rather than one overwriting the other. But
  `personas.key_part` returns an empty string for the default, so every episode
  stored before personas existed keeps exactly the key it has: a suffix there
  would have stranded the whole library and re-bought each episode the next time
  its URL came round. Chunk keys are untouched — they are content-addressed, so
  identical text is legitimately shared. `Episode.persona` is empty on those
  older records, and the frontend reads empty as `voll` rather than as unknown.
- **Title and chapters are markers inside the prose, not structured output.**
  The content model is asked for `[[TITEL: …]]` and `[[KAPITEL: …]]` on their
  own lines; `backend/narration.py` lifts them out. Inline markers rather than
  a JSON response schema because forced JSON and the `url_context` tool do not
  combine reliably, and switching would mean rewriting the retrieval check
  below. The keywords stay German in every output language, so one parser
  serves all three (it also accepts `TITLE`/`CHAPTER`, which the model
  occasionally translates anyway). The parser strips anything bracket-shaped,
  well-formed or not — a marker that reached the speech API would be read
  aloud. A narration with no markers degrades to a URL-derived title and no
  chapters; there is no retry.
- **Chapters begin on a chunk boundary.** Each section is chunked separately,
  so a chapter's timestamp is the exact sum of the measured durations of the
  chunks before it rather than an estimate. The cost is a few chunks that are
  not filled to 3,800 bytes.
- **No custom scraper.** Page fetching is delegated to Gemini's `url_context`
  tool. Retrieval failure is detected via
  `response.candidates[0].url_context_metadata.url_metadata[].url_retrieval_status`,
  which reports paywalled and unsafe URLs explicitly — do not try to infer
  failure from the text content.

## Google Cloud / SDK notes

Uses the `google-genai` Python SDK pointed at Vertex AI (not the public
Gemini API), configured by environment variables:

```
GOOGLE_CLOUD_PROJECT=<project-id>
GOOGLE_CLOUD_LOCATION=<region>
GOOGLE_GENAI_USE_VERTEXAI=True
```

Auth is Application Default Credentials — already set up. Never build a
login flow.

- **ADC expires regularly.** This is a corporate GCP org with a reauth policy;
  `gcloud` sessions time out and the resulting 401 is opaque. Surface auth
  errors with the literal fix: `gcloud auth application-default login`.
- SDK call shapes (verified against the current `google-genai` source):
  - URL context: `config={"tools": [{"url_context": {}}]}`
  - TTS: `response_modalities=["audio"]` plus
    `SpeechConfig(voice_config=VoiceConfig(prebuilt_voice_config=PrebuiltVoiceConfig(voice_name=...)))`,
    optional `language_code`.
- Exact model strings, region availability, and the German voice list are
  **unverified against this project** — model naming has shifted across
  releases (`gemini-2.5-flash-preview-tts` vs `gemini-2.5-flash-tts`). Probe
  the actual project before assuming.

## Out of scope for v1

Fallback scrapers, multi-URL queues or history, user accounts, hosting
anywhere but this machine, or speech rate. (Selectable voices and output
language both exist now; the "no deployment" note is also out of date — the app
runs on Cloud Run behind a Google sign-in.)
