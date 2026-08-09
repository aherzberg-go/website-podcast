# Step 4: Cost gate and episode-length ceiling — Implementation Plan

**Goal:** Nothing expensive happens without the user seeing the price first. After the article is fetched — which is cheap and already cached — the job pauses, shows what synthesis will cost, and waits for a click. A hard ceiling refuses absurdly long articles outright, including when the confirmation has been switched off.

**Approach:** The pipeline already knows the exact narration length before it spends anything on speech, so the pause costs nothing and cancelling wastes only the few cents already spent on the text. The one-at-a-time gate that protects container memory moves so that it wraps only synthesis: a job parked waiting for a human must not hold it, or clicking becomes a prerequisite for anybody else's job starting. The threshold that suppresses the dialog for small amounts lives in the browser, because the browser is the only place that knows the amount before deciding whether to ask.

**Tech stack:** Python 3.14, stdlib `threading`, FastAPI, pytest. Plain HTML/CSS/vanilla JS for the dialog, using the design system's existing `.dialog` component. No new dependencies.

---

## Context for someone who has never seen this project

Paste an article URL into a web page; a Gemini call rewrites it as spoken narration; Cloud Text-to-Speech turns that into audio chunk by chunk; the result is one MP3 plus a small JSON metadata record. One user, one article at a time. It is deployed on Cloud Run behind a Google sign-in, with a single container.

Read before starting: `CLAUDE.md` (architecture, constraints, and the owner's communication preferences), `implementation-notes.md` (what earlier steps measured and learned), `backend/jobs.py` (the job model and the pipeline), `backend/pricing.py` (the cost model), `frontend/app.js` (router, polling, rendering).

**How a job runs today.** `POST /process` creates a `Job`, starts a daemon thread, and returns a job id immediately. The browser polls `GET /status/{job_id}` once a second and renders one of four states: `pending`, `running`, `done`, `error`. Inside the thread, `run()` acquires a module-level `threading.Semaphore(1)` called `_pipeline` and holds it for the whole pipeline — fetch, synthesis, encode, store.

**Why that semaphore exists.** Two concurrent episodes need roughly 351 MB of container memory each, measured; the container has 1 GiB. One at a time is what stops the second job killing both.

**Where the money goes.** Measured on a real invoice: roughly two thirds speech, one third the text step. The dialog approves **synthesis only**, because by the time it appears the text has already been fetched and written to the cache — confirming spends nothing further on text, and cancelling cannot refund it.

**Verified figures** (computed from `backend/pricing.py` on 2026-08-09; real German narrations measured that day came out around 1,277 words):

| Narration | Estimated audio | Synthesis | Text step already spent |
|---|---|---|---|
| 1,277 words | 9.5 min | 0.13 € | 0.02 € |
| 2,000 words | 14.8 min | 0.20 € | 0.03 € |
| 2,700 words | 20.0 min | 0.27 € | 0.05 € |
| 3,375 words | 25.0 min | 0.33 € | 0.06 € |

---

## Decisions this plan bakes in

Every value here is decided, so the plan is executable as written. They are listed
because they are the owner's to change, and because two of them are load-bearing —
turning those knobs moves something else.

- **Episode ceiling: 30 minutes** (`config.MAX_EPISODE_SECONDS = 1800`).
  **Load-bearing.** Set by container memory, not preference: memory scales at
  roughly six times the assembled audio plus 75 MB, so 30 minutes needs ~593 MB of
  the deployed 1 GiB and still fits if that model is 50% optimistic. Past about 35
  minutes it does not, and the deploy needs `--memory=2Gi` to match. Exceeding
  container memory is a silent kill — no error, money already spent.

- **Suppression threshold: 0.25 €**, the amount below which the dialog stops
  asking. Pure preference, stored in the browser, change freely. Note it interacts
  with the ceiling: a 30-minute episode is ~0.40 € of synthesis, so the largest
  article the app will accept still asks.

- **Approval timeout: 30 minutes** (`config.CONFIRM_TIMEOUT_SECONDS = 1800`),
  after which an unanswered job is treated as cancelled. Only reachable locally —
  the deployed container stops well before that once the browser stops polling.

- **What the dialog approves: synthesis only, not the whole episode.** By the time
  it appears the text has been fetched and cached, so confirming spends nothing
  further on text and cancelling cannot refund it. This is why declining and
  re-submitting the same URL costs nothing extra.

- **The pause happens server-side whenever `confirm` is true**, and the browser
  decides whether to show the dialog. The amount is only known after the fetch, so
  the browser cannot decide in advance whether it wants to be asked.

---

## Global Constraints

- **No new dependencies.** Everything is stdlib plus what is already installed.
- **No framework, no build step, no npm** in the frontend. This is a deliberate project constraint.
- `frontend/styles.css` is a vendored design system — do not edit it. It already provides `.dialog`, `.dialog-backdrop`, `.dialog-title`, `.dialog-body`, `.dialog-actions`. `frontend/app.css` is this app's layer and is yours to extend.
- The content column hugs the left and never gets `margin-inline: auto`. One breakpoint, 720px. No inline `style=` except data-driven widths and heights.
- User-facing strings in `backend/errors.py` are shown verbatim in English with a German line beneath; German UI copy comes from the design and is not improvised.
- `/status` always carries every key the UI reads, so the frontend renders one shape rather than guarding each field.
- The suite must end green: `uv run pytest -q`, currently 232 tests.

---

## File Structure

```
backend/
├── config.py     MODIFY  MAX_EPISODE_SECONDS
├── errors.py     MODIFY  one new user-facing string
├── jobs.py       MODIFY  the gate moves; a new awaiting state; the ceiling
├── main.py       MODIFY  POST /confirm/{job_id}; `confirm` on /process
└── pricing.py    unchanged — it already has everything needed

frontend/
├── index.html    MODIFY  the dialog markup
├── app.css       MODIFY  the cost-breakdown block inside the dialog
└── app.js        MODIFY  the awaiting state, the dialog, the threshold

tests/
├── test_jobs.py  MODIFY
└── test_api.py   MODIFY
```

---

### Task 1: Move the gate so it protects synthesis, not the whole pipeline

**Files:** modify `backend/jobs.py`; test `tests/test_jobs.py`

**Interfaces produced:** none new. `run()` keeps its signature.

**Why this comes first.** `run()` currently does `with _pipeline:` around everything. Task 2 adds a wait for a human inside that block, which would mean a job holding the gate until someone clicks — so every other job would sit at `queued` indefinitely, and on the single deployed container the whole app would appear frozen. Moving the gate is also simply more correct: the memory pressure it guards against is the synthesis, concatenation and encode; the fetch is one API call returning about 16 KB.

**This was verified, not assumed.** A two-thread simulation confirmed that with the gate around synthesis only, a second job fetches and synthesizes to completion while the first waits for its click, and two syntheses still never overlap.

- [ ] **Step 1: Write the failing test**

```python
def test_a_second_job_synthesizes_while_the_first_is_still_fetching(monkeypatch, tmp_path):
    """The gate must protect synthesis, not the fetch.

    Task 2 parks a job here waiting for a human. If the gate covered the fetch,
    that job would hold it and nothing else could ever start.
    """
    import threading

    order = []
    first_may_finish_fetching = threading.Event()

    def slow_fetch(url, language="de"):
        order.append(f"fetch-start {url}")
        if "first" in url:
            first_may_finish_fetching.wait(timeout=5)
        order.append(f"fetch-end {url}")
        return "Ein Absatz."

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", slow_fetch)
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all",
        lambda chunks, voice, language="de", **kw: order.append("synth") or [make_wav(1.0)],
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda wav: b"mp3")

    a = threading.Thread(target=jobs.run, args=(jobs.create(), "https://x/first", "Iapetus"))
    b = threading.Thread(target=jobs.run, args=(jobs.create(), "https://x/second", "Iapetus"))
    a.start()
    b.start()
    # The second job must get all the way through while the first is still fetching.
    for _ in range(50):
        if "synth" in order:
            break
        time.sleep(0.05)
    assert "synth" in order, order
    first_may_finish_fetching.set()
    a.join(timeout=5)
    b.join(timeout=5)
```

`make_wav` comes from `tests/conftest.py` (there is also `wav_saying` for audio that differs per marker). Import what that file already provides rather than writing another builder.

Keep the existing serialisation test that proves two syntheses never overlap. It is the other half of this and must still pass.

- [ ] **Step 2: Run it and watch it fail**

Run: `uv run pytest tests/test_jobs.py -k "while_the_first" -v`
Expected: FAIL — the second job blocks at the gate, `synth` never appears, the assert fires.

- [ ] **Step 3: Move the acquisition**

In `run()`, take the `with _pipeline:` block off the whole body. Keep the queued stage and the identity assignments where they are. Acquire the gate immediately before the work that needs it — the branch that calls `_synthesize_and_store` — and release it as soon as that returns. A `with` block around just that call is enough; the existing comment explaining that `with` guarantees release on every exit path still applies and should move with it.

Two details that must survive the move:

- `job.started = time.monotonic()` marks the beginning of *work*, not of queueing, because `elapsed` is divided by chunks done to project a finish time. Now that the fetch is no longer gated, start the clock before the fetch.
- A job that is only waiting must still not look stopped. Keep `job.stage = STAGES["queued"]` for the gate wait.

- [ ] **Step 4: Run the whole suite**

Run: `uv run pytest -q`
Expected: PASS. If the serialisation test now fails, the gate has been moved too far — it must still wrap the synthesis call.

- [ ] **Step 5: Commit**

```bash
git add backend/jobs.py tests/test_jobs.py
git commit -m "refactor: gate synthesis rather than the whole pipeline"
```

---

### Task 2: Pause for confirmation

**Files:** modify `backend/config.py`, `backend/jobs.py`, `backend/main.py`; test `tests/test_jobs.py`, `tests/test_api.py`

**Interfaces produced:**
- `Job.state` gains the value `"awaiting"`.
- `Job.confirm: threading.Event` — set to proceed. Not in the snapshot; it is machinery.
- `snapshot()` gains `synthesis_eur: float` — what a click would spend, as opposed to `cost_eur` which is the whole episode including the text already paid for.
- `jobs.confirm(job_id: str, proceed: bool) -> bool` — returns False for an unknown job or one not awaiting.
- `jobs.start(url, voice, language, confirm: bool = True) -> Job`
- `POST /confirm/{job_id}` with body `{"proceed": bool}` → `{"ok": true}`; 404 unknown job; 409 if the job is not awaiting.
- `POST /process` accepts `confirm: bool = True`.
- `config.CONFIRM_TIMEOUT_SECONDS = 1800`

**Why a parked thread rather than ending the job.** The alternative is to finish
the job at "awaiting" and have the click start a fresh job, which finds the
narration already cached. That works too, and avoids a parked thread — but it
gives the browser two job ids to follow for one article, and it buys nothing:
while the dialog is open the browser is still polling, which keeps the container
alive, so the thread is never orphaned in practice. One job id, one state
machine.

**Why the backend always pauses when asked to.** The amount is only known after the fetch, so the browser cannot decide in advance whether it wants to be asked. The backend therefore pauses whenever `confirm` is true, and the browser either shows the dialog or immediately confirms without showing anything. That keeps the "don't ask me under X €" rule entirely in the browser, where the user's preference lives, and leaves the backend with one behaviour instead of two.

**Why a timeout.** A tab closed on an open dialog would otherwise leave a thread parked forever. Thirty minutes then treats it as cancelled. On the deployed container this is mostly academic — the instance stops well before that once polling stops — but a local run should not accumulate parked threads.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_job_pauses_after_the_fetch_and_before_any_speech(stub_pipeline):
    job = jobs.create()
    thread = threading.Thread(target=jobs.run, args=(job, "https://example.com/a", "Iapetus"))
    thread.start()
    for _ in range(50):
        if job.state == "awaiting":
            break
        time.sleep(0.05)
    assert job.state == "awaiting"
    assert stub_pipeline["synth"] == 0       # nothing has been spent on speech
    assert job.text                          # the narration already exists
    assert job.synthesis_eur > 0             # and we know what a click would cost
    jobs.confirm(job.id, proceed=True)
    thread.join(timeout=5)
    assert job.state == "done"
    assert stub_pipeline["synth"] == 1


def test_declining_ends_the_job_without_spending(stub_pipeline):
    job = jobs.create()
    thread = threading.Thread(target=jobs.run, args=(job, "https://example.com/a", "Iapetus"))
    thread.start()
    for _ in range(50):
        if job.state == "awaiting":
            break
        time.sleep(0.05)
    jobs.confirm(job.id, proceed=False)
    thread.join(timeout=5)
    assert job.state == "cancelled"
    assert stub_pipeline["synth"] == 0


def test_confirmation_can_be_switched_off(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert job.state == "done"              # never paused


def test_a_cached_episode_needs_no_confirmation(stub_pipeline):
    # There is nothing to approve: the audio already exists and costs nothing.
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False)
    second = jobs.create()
    jobs.run(second, "https://example.com/a", "Iapetus", confirm=True)
    assert second.state == "done"


def test_confirming_an_unknown_job_is_refused():
    assert jobs.confirm("nope", proceed=True) is False


def test_confirming_a_job_that_is_not_waiting_is_refused(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert jobs.confirm(job.id, proceed=True) is False


def test_the_snapshot_separates_what_a_click_would_spend_from_the_whole_episode(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    payload = jobs.snapshot(job)
    assert "synthesis_eur" in payload
    assert payload["synthesis_eur"] <= payload["cost_eur"]
```

And in `tests/test_api.py`:

```python
def test_confirm_rejects_an_unknown_job(client):
    assert client.post("/confirm/nope", json={"proceed": True}).status_code == 404


def test_process_accepts_the_confirm_flag(client):
    response = client.post(
        "/process",
        json={"url": "https://example.com/a", "voice": "Iapetus", "confirm": False},
    )
    assert response.status_code == 200
```

- [ ] **Step 2: Run them and watch them fail**

Run: `uv run pytest tests/test_jobs.py -k "awaiting or confirm or declin or snapshot_separates" -v`
Expected: FAIL — `AttributeError: module 'backend.jobs' has no attribute 'confirm'`

- [ ] **Step 3: Add the constant**

In `backend/config.py`:

```python
# How long a job waits for a human to approve the spend before giving up. The
# deployed container stops well before this once the browser stops polling; the
# timeout exists so a local run does not accumulate parked threads.
CONFIRM_TIMEOUT_SECONDS = 1800
```

- [ ] **Step 4: Add the state, the event and the pause**

`Job` gains `confirm: threading.Event = field(default_factory=threading.Event)` and `synthesis_eur: float = 0.0`. Add `threading` to the imports if it is not already there (it is).

`STAGES` gains an entry for the wait — English, matching the existing style, e.g. `"awaiting": "Waiting for your go-ahead…"`.

`snapshot()` gains `"synthesis_eur": job.synthesis_eur`. Do not put the Event in the payload.

In `run()`, after the narration has been parsed and the costs computed, and **before** the gate is acquired:

```python
            job.synthesis_eur = pricing.synthesis_cost_eur(
                pricing.estimate_seconds(job.words), job.chars
            )

            audio_id = store.audio_key(url, voice, language)
            already_stored = store.is_complete(audio_id)

            # Nothing to approve when the audio already exists — a click would
            # spend nothing. Asking anyway would train the habit of clicking
            # through without reading.
            if confirm and not already_stored:
                job.state = "awaiting"
                job.stage = STAGES["awaiting"]
                if not job.confirm.wait(timeout=config.CONFIRM_TIMEOUT_SECONDS):
                    _cancel(job)              # nobody answered
                    return
                if job.state == "cancelled":  # answered, and the answer was no
                    return
                job.state = "running"
                job.stage = STAGES["fetching"]
```

`run()` takes `confirm: bool = True`; `start()` passes it through.

Add the two small helpers beside the existing `_fail`:

```python
def _cancel(job: Job) -> None:
    job.state = "cancelled"
    job.stage = STAGES["cancelled"]
    job.finished = time.monotonic()


def confirm(job_id: str, proceed: bool) -> bool:
    """Answer a job that is waiting. False if there is nothing to answer."""
    job = get(job_id)
    if job is None or job.state != "awaiting":
        return False
    if not proceed:
        _cancel(job)
    job.confirm.set()
    return True
```

`STAGES` also gains `"cancelled"` — something plain, e.g. `"Cancelled"`.

- [ ] **Step 5: Add the route**

In `backend/main.py`:

```python
class ConfirmRequest(BaseModel):
    proceed: bool


@app.post("/confirm/{job_id}")
def confirm(job_id: str, request: ConfirmRequest) -> dict:
    if jobs.get(job_id) is None:
        raise HTTPException(status_code=404, detail="Unknown job")
    if not jobs.confirm(job_id, request.proceed):
        # Known job, but past the point where an answer means anything.
        raise HTTPException(status_code=409, detail="This job is not waiting for approval")
    return {"ok": True}
```

`ProcessRequest` gains `confirm: bool = True`, passed into `jobs.start`.

- [ ] **Step 6: Run the whole suite**

Run: `uv run pytest -q`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add backend/ tests/
git commit -m "feat: pause for approval after the fetch, before any speech is bought"
```

---

### Task 3: Refuse an article that is too long

**Files:** modify `backend/config.py`, `backend/errors.py`, `backend/jobs.py`; test `tests/test_jobs.py`

**Interfaces produced:**
- `config.MAX_EPISODE_SECONDS = 1800` (30 minutes)
- `errors.TOO_LONG` — a new user-facing string
- `error_kind` gains the value `"too_long"`

**Why a ceiling as well as a dialog.** The dialog can be switched off for small amounts, and the whole point of a threshold is that the user stops reading. The ceiling is the guard that does not depend on anyone paying attention. It also protects memory: container memory scales with episode length, and 1 GiB runs out somewhere around 58 minutes of audio.

**30 minutes, chosen to fit 1 GiB with room to spare.** Real articles measured on
2026-08-09 produced around 1,277 words — about 9.5 minutes — so this is a
backstop against something pathological, not a normal case. It refuses before the
fetch has any successor, so it costs the text step and nothing more.

The number is set by memory, not by taste. Container memory scales with episode
length: roughly six times the assembled audio plus 75 MB, a model that reproduces
the one real measurement (351 MB for 16 minutes) exactly. A 30-minute episode
needs about 593 MB, which is 55% of 1 GiB — and it still fits even if that model
is 50% optimistic, which matters because it rests on a single measurement. At 40
minutes that stops being true. Exceeding the container's memory is a silent kill:
no error card, and the money already spent.

A 30-minute episode is about 0.40 € of synthesis, well above the 0.25 €
suppression threshold the dialog offers, so an expensive one still asks.

- [ ] **Step 1: Write the failing tests**

```python
def test_an_article_over_the_ceiling_is_refused_before_any_speech(stub_pipeline):
    from backend import config, errors

    # stub_pipeline["text"] is the narration the fake fetch returns — set it
    # rather than re-patching fetch_narration with another copy of its signature.
    words = int(config.MAX_EPISODE_SECONDS / 60 * 200)   # comfortably over
    stub_pipeline["text"] = "Wort " * words
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert job.state == "error"
    assert job.error == errors.TOO_LONG
    assert job.error_kind == "too_long"
    assert stub_pipeline["synth"] == 0


def test_the_refusal_says_how_long_the_article_was(stub_pipeline):
    from backend import config

    stub_pipeline["text"] = "Wort " * int(config.MAX_EPISODE_SECONDS / 60 * 200)
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    # The card needs the numbers to explain itself; they are already on the job.
    assert job.words > 0
    assert jobs.snapshot(job)["words"] == job.words


def test_an_article_inside_the_ceiling_is_not_refused(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert job.state == "done"
```

- [ ] **Step 2: Run them and watch them fail**

Run: `uv run pytest tests/test_jobs.py -k "ceiling or refusal" -v`
Expected: FAIL — `AttributeError: module 'backend.errors' has no attribute 'TOO_LONG'`

- [ ] **Step 3: Add the constant and the message**

In `backend/config.py`:

```python
# The longest episode this will synthesize, in seconds of audio. A hard limit
# rather than a warning, because the approval dialog can be suppressed for small
# amounts and then nothing else is watching.
#
# The value is set by container memory, which scales with episode length at
# roughly six times the assembled audio plus 75 MB. 30 minutes needs ~593 MB,
# comfortably inside the deployed 1 GiB even if that model is 50% optimistic.
# Raising this means raising --memory too: exceeding it is a silent kill, with
# no error and the money already spent.
MAX_EPISODE_SECONDS = 1800
```

In `backend/errors.py`, beside the existing strings:

```python
TOO_LONG = "This article is too long to synthesize. Try a shorter one."
```

and add it to `_ERROR_KINDS` in `backend/jobs.py` mapped to `"too_long"`.

- [ ] **Step 4: Check the length after the fetch**

In `run()`, immediately after `job.words` is set and before the approval pause — so an over-long article is refused rather than offered:

```python
            if pricing.estimate_seconds(job.words) > config.MAX_EPISODE_SECONDS:
                logger.warning(
                    "Refusing %d words (~%.0f min), ceiling is %.0f min",
                    job.words,
                    pricing.estimate_seconds(job.words) / 60,
                    config.MAX_EPISODE_SECONDS / 60,
                )
                raise errors.PipelineError(errors.TOO_LONG)
```

- [ ] **Step 5: Run the whole suite**

Run: `uv run pytest -q`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add backend/ tests/
git commit -m "feat: refuse articles beyond the episode-length ceiling"
```

---

### Task 4: The approval dialog

**Files:** modify `frontend/index.html`, `frontend/app.css`, `frontend/app.js`

Build from canvas screen `3c` in `Podcast reader UI mockups/design_handoff_podcast_reader/design/URL zu Podcast.dc.html`. Open that file in a browser and find `3c` before writing markup.

The dialog says, in German, from the design:

- Title: `Rund 0,19 € synthetisieren?` — the amount formatted `de-DE`
- Body: `18.402 Zeichen, geschätzt 12–13 Minuten Audio. Der Text ist schon abgerufen und kostet nichts mehr; bezahlt wird nur die Stimme.`
- A `--color-neutral-100` breakdown block: `Text (Cache-Treffer) 0,00 €` and `Sprachsynthese, Iapetus 0,19 €`
- A checkbox: `Unter 0,25 € nicht mehr fragen`
- Actions: `.btn-ghost` `Abbrechen` and `.btn-primary` `Synthetisieren`

The design also shows a month-to-date line. **Leave it out** — see "Deliberately excluded".

`styles.css` already provides `.dialog-backdrop`, `.dialog`, `.dialog-title`, `.dialog-body`, `.dialog-actions`. Only the breakdown block needs a new class in `app.css`.

- [ ] **Step 1: Markup**

Add the backdrop and dialog to `index.html`, `hidden`, **outside every `<section>`** — the same reason the audio element sits outside: a screen switch must not destroy it. Give the amounts and counts empty elements with ids for `app.js` to fill; do not bake the placeholder numbers from the design into the markup.

Use a real `<dialog>` element only if you keep the styling identical; the design system styles `.dialog` as a plain div and its backdrop separately, so a div is the straightforward match. Whichever you choose, `Escape` must cancel and focus must land on `Synthetisieren` when it opens.

- [ ] **Step 2: The breakdown block in `app.css`**

One class, `--color-neutral-100` background, `--radius-md`, rows as label-left/amount-right at 13px with tabular figures for the amounts. Follow the tokens; add nothing that `styles.css` already provides.

- [ ] **Step 3: Wire it up in `app.js`**

Three pieces:

**The threshold.** `localStorage`, one key, holding a euro amount. Absent means always ask. The checkbox writes `0.25` when ticked. `sessionStorage` is already used for the job id — the threshold belongs in `localStorage` instead, because it should outlive the tab.

**The awaiting state.** `renderJob` currently has an explicit branch per state and an honest fallback for anything unknown, so `awaiting` will render as the unknown card until you add it. Add a branch that opens the dialog — unless `synthesis_eur` is below the stored threshold, in which case confirm immediately and show the running card instead, without the dialog ever appearing. Guard against the poll opening it twice.

**The answer.** `Synthetisieren` posts `{"proceed": true}` to `/confirm/{job_id}`, `Abbrechen` posts `{"proceed": false}`. Close the dialog and let the next poll render what happened; do not optimistically change the card yourself.

**The poll loop stops on `done` and `error` only** (`app.js`, in `poll()`). A
`cancelled` job would otherwise be polled once a second forever — on the
deployed container that also keeps the instance awake. Add `cancelled` to that
condition.

Two states also need cards: `cancelled` — plain, offering the form again, not styled as an error, because nothing went wrong — and the `too_long` error kind, which reuses the error card with its own tag and a German line naming the ceiling. The existing error card takes its wording from `error_kind`, so this is one more entry in that table.

- [ ] **Step 4: Verify in the browser, without spending anything**

Start the preview. Then:

1. Drive the states from the console the way earlier steps did — `renderJob({state: 'awaiting', synthesis_eur: 0.19, chars: 18402, words: 2450, voice: 'Iapetus', ...})` — and compare the dialog against `3c` side by side.
2. Confirm `Escape` cancels, that focus starts on `Synthetisieren`, and that tabbing stays inside the dialog.
3. Tick the checkbox, cancel, and drive `awaiting` again with `synthesis_eur: 0.10` — the dialog must not appear, and the job must be confirmed automatically. With `0.40` it must appear.
4. Check both new cards render: `cancelled`, and an error with `error_kind: 'too_long'`.
5. At 390px the dialog must fit without horizontal scrolling and the two buttons must stay ≥ 44px.
6. A URL the fetcher rejects (`https://jvns.ca/blog/2026/07/29/tcpdump/`) exercises fetch → error for the price of the text step, if you want one real run.

- [ ] **Step 5: Commit**

```bash
git add frontend/
git commit -m "feat: approve the spend before synthesis starts"
```

---

### Task 5: One real article, and the documentation

**Files:** modify `CLAUDE.md`, `implementation-notes.md`

- [ ] **Step 1: One real run, approved**

Paste a real article. Confirm the dialog appears with a plausible amount, that clicking `Synthetisieren` produces the episode, and that the amount shown was close to the `cost_eur` the finished episode recorded. Roughly 0.15–0.25 €.

- [ ] **Step 2: One real run, declined**

Paste a different real article and click `Abbrechen`. Confirm: the job ends as cancelled, no speech was bought, and pasting the same URL again shows the dialog immediately with no second text charge — the narration is cached, which is the whole reason the pause is free.

- [ ] **Step 3: Update the docs**

- `CLAUDE.md`: `POST /process` gains `confirm`; add `POST /confirm/{job_id}`; `/status` gains `synthesis_eur`; the state list gains `awaiting` and `cancelled`; note that the one-at-a-time gate now wraps synthesis rather than the whole pipeline, and why; note `MAX_EPISODE_SECONDS`.
- `implementation-notes.md`: a `## Step 4` section recording what the approved and declined runs actually cost against what was predicted, and the gate move with the reason.

- [ ] **Step 4: Final check**

Run: `uv run pytest -q`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add CLAUDE.md implementation-notes.md
git commit -m "docs: record the approval gate and what the real runs cost"
```

---

## Verification

- [ ] `uv run pytest -q` passes — 232 before, roughly 250 after
- [ ] A job pauses after the fetch with `state: "awaiting"` and has bought no speech
- [ ] While one job waits for a click, a second job fetches and synthesizes to completion
- [ ] Two syntheses still never overlap
- [ ] Declining ends the job as `cancelled` with nothing spent on speech
- [ ] Re-submitting a declined URL shows the dialog again without a second text charge
- [ ] A cached episode completes without asking
- [ ] An article past the 30-minute ceiling is refused with `error_kind: "too_long"` and buys no speech
- [ ] The ceiling still refuses when confirmation is switched off
- [ ] Below the stored threshold no dialog appears and the job proceeds by itself
- [ ] `Escape` cancels; focus opens on `Synthetisieren`; the dialog fits at 390px
- [ ] The dialog matches canvas `3c` side by side
- [ ] One real approved run and one real declined run behaved as above

## Deliberately excluded

- **The month-to-date line the design shows in the dialog.** It would read `0,00 €` on the deployed app, because episodes are still stored on the container's disk and vanish when it stops. A spend figure that says zero while the invoice says otherwise is worse than no figure at all — it is the one number in that dialog you would act on. It becomes correct for free once metadata moves to Firestore, and belongs in that step.
- **A server-side spending limit.** The ceiling caps one episode at roughly 0.40 €; a daily or monthly cap needs durable spend history, which does not exist yet for the same reason.
- **Applying the gate to a batch.** The design shows one approval summing a queue; the batch screen is deferred and may not be built.
- **Improving the cost model.** The estimate is known to read low. It is one constant away from being corrected and the owner has deferred it.
- **A queue UI.** More than one job waiting is possible but not worth showing for one user; each job renders its own state.
