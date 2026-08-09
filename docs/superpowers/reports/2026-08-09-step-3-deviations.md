# Step 3 — implementation report: where the build differed from the plan

Plan: `docs/superpowers/plans/2026-08-09-step-3-language-titles-chapters.md`
Branch: `phase-3-language-titles-chapters`
Result: all seven tasks done, `uv run pytest -q` → 232 passed (plan predicted
~215; the extra tests are the ones listed below).

Everything here is a decision I made without asking, because the plan either
described the code as it wasn't or left a gap. Each is the conventional choice,
not a workaround. Nothing was dropped as too complicated.

---

## 1. `synthesize_chunk` gained a fourth parameter; 14 test doubles were updated

**Plan said:** *"Existing test doubles for `synth` take four positional
parameters already; their fourth is now a short code rather than a BCP-47 code."*

**Actually:** they took three — `(text, voice, token)` — and `synthesize_chunk`
had no language parameter at all. The plan was describing a version of the file
that doesn't exist.

**Done:** `synthesize_chunk(text, voice, token, language=DEFAULT_LANGUAGE)`, and
the inner `run()` calls `synth(text, voice, token, language)`. The 14 stand-ins
in `tests/test_tts_agent.py` each gained the parameter. Passing the language
positionally is what makes the cache key and the request provably agree, which
is the entire point of Task 1, so the alternative (leaving it out of the call)
would have left the bug in place.

**Extra test added:** `test_the_cache_key_and_the_request_cannot_disagree` —
asserts the language reaching the wire is the same one that shapes the cache
key. The plan's tests checked `build_request` in isolation, which would still
have passed if `synthesize_all` had forgotten to pass the language on.

## 2. The `/process` language tests do not start real background threads

**Plan said:** *"`/process` starts a real background thread. The existing tests
in this file already tolerate that."*

**Actually:** no existing test in `tests/test_api.py` starts one — every
`test_process_*` uses the `no_background_work` fixture. Following the plan
literally would have made three tests fire real Gemini calls, breaking the
project's "no network access" rule for the suite and costing money on every run.

**Done:** the three new tests use `no_background_work`, and that fixture's
`fake_start` now records the language it was handed. This asserts more than the
plan's version did — it checks the language actually reaches `jobs.start`, not
merely that the endpoint answered 200.

## 3. `test_the_language_reaches_both_the_model_and_the_speech_call` was rewritten

**Plan's version** used `seen.setdefault("content", language) or original(...)`.
`setdefault` returns the truthy string `"fr"`, so the `or` short-circuits and
the real call never runs: the stub would have returned the string `"fr"` as the
narration and as the audio blob list, and the pipeline would have crashed. The
test would still have passed, for the wrong reason.

**Done:** plain functions that record and then delegate, plus
`assert job.state == "done"` so the test fails if the pipeline breaks.

## 4. The job record carries `language` — not in the plan at all

The plan enabled the language control but stopped there. The retry button on an
error card deliberately replays **the failed job's own** url and voice rather
than reading the form, because the form may have moved on. Language belongs in
that same set, and more urgently: the chunk cache is keyed by language, so a
retry that picked up a changed form value would silently re-buy every chunk
already paid for.

**Done:** `Job.language`, set in `run()` beside `job.voice`; `language` added to
the `/status` snapshot; `start(url, voice, language)` in `app.js`, with the
error card passing `job.language` through. Two existing tests extended.

## 5. The Episode title stays `job.title` rather than being re-derived

**Plan said:** pass `title=parsed.title or _title_from_url(url)` into
`store.Episode(...)`.

**Done:** kept `title=job.title`. `run()` has already resolved exactly that
expression — model title if present, URL slug otherwise — and the existing
comment on that constructor argues explicitly against giving one fact two
derivations. The stored value is identical either way.

## 6. Caches were moved aside, not deleted

**Plan said:** `rm -rf backend/cache backend/episodes`.

**Done:** both directories were moved to the session scratchpad
(`…/scratchpad/pre-phase-3-backup/`) instead. Same effect on the app — it
started from empty and the validation run was genuinely fresh — but the one
existing episode (5.7 MB) and three cache entries are recoverable until the
scratchpad is cleared. If you want them gone for good, delete that directory;
if you want the old episode back, move it into `backend/episodes/`. Note its
title is a URL slug and it has no chapters, which is why the plan wanted it
discarded.

## 7. Only one of the plan's two validation articles is fetchable

`simonwillison.net/2026/Aug/2/prompt-caching/` is listed in the plan as
"verified fetchable" and returns `URL_RETRIEVAL_STATUS_ERROR` today, in all
three languages. Three of the six planned probe calls therefore cost nothing.

**Done:** substituted `martinfowler.com/bliki/CircuitBreaker.html` as the second
article and used it for the full German run, so the second source is still
covered — and by the whole pipeline rather than the text step alone.

## 8. One unplanned call, to attribute a fidelity drop

The narration came back ~40% shorter than the number recorded on 2026-08-07 for
the same article. Rather than report that as a possible regression from the new
prompt, I spent one extra text call (~0.04 €) running the **old** Phase 1
instruction against the same URL: it came back shorter still. The new
instruction is therefore not the cause. Recorded in `implementation-notes.md`.

---

## Cost

Roughly 0.30 € in total: three probe calls on the Fowler article (~0.12 €),
three that failed retrieval and cost nothing, one baseline comparison call
(~0.04 €), and one full German episode (0.141 €, measured).

## Not done, deliberately

Nothing from the plan was dropped. The plan's own "deliberately not in this
step" list still holds: chapters are recorded but not displayed, there is no
regenerate path for episodes made under the old prompt, and there is no
fallback when the model omits markers beyond degrading to a URL-derived title
and no chapters.
