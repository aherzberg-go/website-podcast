# Step 3: Output language, article titles, chapter markers — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the user pick German, English or French; give every episode a real article title instead of a guess from the URL; and record chapter markers with exact timestamps so a later phase can build a chapter list that seeks.

**Architecture:** One rewrite of the content model's instructions asks it to emit `[[TITEL: …]]` and `[[KAPITEL: …]]` markers inline in the narration it already produces. A new pure module parses those out, leaving text that is safe to speak, plus the sections between them. Chapters are forced to begin on a chunk boundary, which makes a chapter's timestamp the exact sum of the measured durations of the chunks before it — no alignment, no estimation. Everything language-dependent moves into one table so the narration language and the speech language can never disagree.

**Tech Stack:** Python 3.14, stdlib `re` and `dataclasses`, pytest. No new dependencies. The only file that talks to a network is `content_agent.py`, unchanged in that respect.

---

## Context for someone who has never seen this project

**What the app does.** You paste an article URL into a web page. A Gemini call (via Vertex AI, with a tool that fetches the page) rewrites the article as spoken narration. That text is split into chunks of at most 3,800 bytes, each chunk is sent to Cloud Text-to-Speech, the returned audio is concatenated and encoded to one MP3, and the episode plus a small metadata record is stored. It is a personal tool: one user, one article at a time.

**Read before you start:**

- `CLAUDE.md` — architecture, constraints, and the decisions with non-obvious reasoning. Also read its Communication Style section: the owner wants consequences, not implementation notes.
- `implementation-notes.md` — what was learned building the earlier steps, including measured numbers and the verified API behaviour.
- `docs/superpowers/plans/2026-08-08-roadmap-to-cloud-run.md` — where this step sits.
- `backend/content_agent.py`, `backend/audio.py`, `backend/jobs.py`, `backend/config.py`, `backend/store.py`.

**The state of things.** The app is deployed to Cloud Run behind a Google sign-in and works end to end. Storage is still the container's own disk, so episodes vanish when the container sleeps — that is the *next* step, not this one. Locally, `backend/cache/` and `backend/episodes/` persist. 180 tests, no network access.

**Where titles come from today.** `jobs._title_from_url()` turns `…/exploring-gen-ai.html` into "Exploring Gen Ai". It is a placeholder this step replaces. Keep the function: it is still the fallback when the model omits a title.

---

## Global Constraints

- **No new dependencies.** Everything here is stdlib.
- **The retrieval guard is untouchable.** `content_agent.extract_narration()` decides whether the page was really fetched by reading `url_context_metadata`, because a failed fetch produces fluent, entirely invented narration that is indistinguishable from success by reading the text. Do not restructure that function, do not switch the model to a JSON response schema (forced JSON and the URL-context tool do not reliably combine, and it would mean rewriting this check). Markers inline in the prose are the whole reason this design was chosen.
- **"Do NOT summarize" stays in the prompt.** The project's recorded decision is fidelity over brevity. An experiment that grants the model licence to shorten lives on the branch `prompt/professor-persona-shortening` and must not leak into this work.
- **A marker must never be spoken.** If a bracket survives into the text sent to the speech API, the listener hears it read aloud. The parser strips anything bracket-shaped, not only well-formed markers.
- **Marker keywords are language-independent.** The model writes `[[TITEL: …]]` and `[[KAPITEL: …]]` whatever language the narration is in, so one parser handles all three. The parser also accepts `TITLE` and `CHAPTER` because a model writing English prose will sometimes translate the keyword.
- Voices stay exactly `Iapetus` and `Umbriel`. **Verified 2026-08-07:** both work with `en-US`, `fr-FR` and `de-DE` despite Google's voice list claiming `en-US` only.
- User-facing error strings in `backend/errors.py` are shown verbatim and are not translated.
- German UI copy is final; take it from the design handoff, do not improvise.
- The suite must end green: `uv run pytest -q`, currently 180 tests.

---

## File Structure

```
backend/
├── config.py          MODIFY  one LANGUAGES table; LANGUAGE_CODE and STYLE_PROMPT retire
├── narration.py       CREATE  marker parsing + chapter-aware chunking (pure, no I/O)
├── content_agent.py   MODIFY  the instruction takes a language; returns raw text
├── tts_agent.py       MODIFY  reads the speech language code from the table
├── jobs.py            MODIFY  parse, store chapters with timestamps
├── store.py           MODIFY  Episode gains `chapters`
└── main.py            MODIFY  /process accepts and validates `language`

frontend/
├── index.html         MODIFY  the language control stops being disabled
└── app.js             MODIFY  send the chosen language

tests/
├── test_narration.py  CREATE
├── test_config.py     MODIFY
├── test_content_agent.py MODIFY
├── test_tts_agent.py  MODIFY
├── test_jobs.py       MODIFY
├── test_store.py      MODIFY
└── test_api.py        MODIFY
```

`narration.py` is separate from `audio.py` on purpose: `audio.chunk_text` is well-tested and unchanged by this step, and the new code *calls* it rather than altering it.

---

### Task 1: One table for everything language-dependent

**Files:**
- Modify: `backend/config.py`, `backend/tts_agent.py`, `backend/main.py`
- Test: `tests/test_config.py`, `tests/test_tts_agent.py`, `tests/test_api.py`

**Interfaces:**
- Produces: `config.LANGUAGES` — `dict[str, dict]` keyed by short code, each with `name`, `code`, `style`.
- Retires: `config.LANGUAGE_CODE`, `config.STYLE_PROMPT`. Remove them; do not leave aliases.

**Why this is first.** There is a latent trap in the current code. `tts_agent.synthesize_all()` takes a `language` argument, but it only feeds the cache key — the actual speech request reads the separate constant `config.LANGUAGE_CODE`. So the moment a second language exists, asking for English would cache German audio under an English key. Nothing reaches the wire from the `language` argument today. Fix the split before adding languages on top of it.

- [ ] **Step 1: Write the failing tests**

Add to `tests/test_config.py`:

```python
from backend import config


def test_three_languages_are_offered():
    assert set(config.LANGUAGES) == {"de", "en", "fr"}


def test_the_default_language_is_one_of_them():
    assert config.DEFAULT_LANGUAGE in config.LANGUAGES


def test_every_language_carries_everything_that_depends_on_it():
    for code, spec in config.LANGUAGES.items():
        assert spec["name"], code            # the name used in the prompt
        assert spec["code"], code            # BCP-47, for the speech API
        assert spec["style"], code           # the spoken-style instruction
        assert spec["code"].startswith(code), code


def test_the_old_split_constants_are_gone():
    # They are what let the narration language and the speech language
    # disagree. Nothing may read them again.
    assert not hasattr(config, "LANGUAGE_CODE")
    assert not hasattr(config, "STYLE_PROMPT")
```

Add to `tests/test_tts_agent.py`:

```python
import pytest

from backend import config, tts_agent


@pytest.mark.parametrize("language,expected", [("de", "de-DE"), ("en", "en-US"), ("fr", "fr-FR")])
def test_the_request_carries_the_language_that_was_asked_for(language, expected):
    body = tts_agent.build_request("Ein Satz.", "Iapetus", language)
    assert body["voice"]["languageCode"] == expected


def test_the_style_prompt_follows_the_language():
    german = tts_agent.build_request("x", "Iapetus", "de")["input"]["prompt"]
    french = tts_agent.build_request("x", "Iapetus", "fr")["input"]["prompt"]
    assert german != french
    assert german == config.LANGUAGES["de"]["style"]


def test_an_unknown_language_is_refused_rather_than_guessed():
    with pytest.raises(KeyError):
        tts_agent.build_request("x", "Iapetus", "zz")
```

Add to `tests/test_api.py`:

```python
def test_process_accepts_each_offered_language(client):
    for language in ("de", "en", "fr"):
        response = client.post(
            "/process",
            json={"url": "https://example.com/a", "voice": "Iapetus", "language": language},
        )
        assert response.status_code == 200, language


def test_process_rejects_an_unknown_language(client):
    response = client.post(
        "/process",
        json={"url": "https://example.com/a", "voice": "Iapetus", "language": "zz"},
    )
    assert response.status_code == 400
    assert "zz" in response.json()["detail"] or "language" in response.json()["detail"].lower()


def test_process_defaults_to_german_when_no_language_is_given(client):
    response = client.post("/process", json={"url": "https://example.com/a", "voice": "Iapetus"})
    assert response.status_code == 200
```

Note on the API tests: `/process` starts a real background thread. The existing tests in this file already tolerate that (the thread fails fast without credentials and the job lands in `error`), so no stubbing is needed — but read how the existing `test_process_*` tests are written and match them.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_config.py tests/test_tts_agent.py -k "language or split or style" -v`
Expected: FAIL — `AttributeError: module 'backend.config' has no attribute 'LANGUAGES'`

- [ ] **Step 3: Add the table and delete the split constants**

In `backend/config.py`, replace the `LANGUAGE_CODE = "de-DE"` line and the whole `STYLE_PROMPT = (...)` block with:

```python
# Everything that depends on the output language, in one place. Keeping the
# speech code and the style prompt beside the name is deliberate: they used to
# live in separate constants, and the narration language could disagree with the
# language actually spoken.
#
#   name  — how the language is named to the content model, in English
#   code  — BCP-47, for the speech API's voice.languageCode
#   style — the spoken-style instruction sent as the speech request's prompt,
#           written in the target language because that is what it steers
#
# Verified 2026-08-07: both voices (Iapetus, Umbriel) work with all three codes,
# even though Google's voices.list reports en-US only for them.
LANGUAGES = {
    "de": {
        "name": "German",
        "code": "de-DE",
        "style": (
            "Sprich wie ein ruhiger, sympathischer Podcast-Moderator. "
            "Natürliches Tempo, warm, nicht werblich."
        ),
    },
    "en": {
        "name": "English",
        "code": "en-US",
        "style": (
            "Speak like a calm, likeable podcast host. "
            "Natural pace, warm, not promotional."
        ),
    },
    "fr": {
        "name": "French",
        "code": "fr-FR",
        "style": (
            "Parle comme un animateur de podcast calme et sympathique. "
            "Rythme naturel, chaleureux, sans ton publicitaire."
        ),
    },
}
```

`DEFAULT_LANGUAGE = "de"` already exists; leave it.

- [ ] **Step 4: Make the speech request read the table**

In `backend/tts_agent.py`, change `build_request` and `synthesize_chunk` so the language argument is the short code and the BCP-47 code comes from the table:

```python
def build_request(text: str, voice: str, language: str = config.DEFAULT_LANGUAGE) -> dict:
    spec = config.LANGUAGES[language]
    return {
        "input": {"prompt": spec["style"], "text": text},
        "voice": {
            "languageCode": spec["code"],
            "name": voice,
            "modelName": config.TTS_MODEL,
        },
        "audioConfig": {
            "audioEncoding": "LINEAR16",
            "sampleRateHertz": config.SAMPLE_RATE,
        },
    }
```

Then in `synthesize_chunk`, take `language` (the short code) instead of `language_code`, and pass it to `build_request`. In `synthesize_all`'s inner `run()`, the call becomes `synth(text, voice, token, language)` — the same `language` that already feeds `cache.chunk_key`, so the key and the request can no longer disagree.

Existing test doubles for `synth` take four positional parameters already; their fourth is now a short code rather than a BCP-47 code. Check each and update if it asserts on the value.

- [ ] **Step 5: Accept and validate the language at the API**

In `backend/main.py`, add `language` to `ProcessRequest` and validate it beside the voice check:

```python
class ProcessRequest(BaseModel):
    url: str
    voice: str = config.DEFAULT_VOICE
    language: str = config.DEFAULT_LANGUAGE
```

```python
    if request.language not in config.LANGUAGES:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown language. Choose one of: {', '.join(config.LANGUAGES)}",
        )
```

and pass it through: `jobs.start(url, request.voice, request.language)`.

- [ ] **Step 6: Run the whole suite**

Run: `uv run pytest -q`
Expected: PASS. Fix any existing test that referenced the removed constants — update it, never weaken it.

- [ ] **Step 7: Commit**

```bash
git add backend/config.py backend/tts_agent.py backend/main.py tests/
git commit -m "feat: one language table so narration and speech cannot disagree"
```

---

### Task 2: Parse the markers

**Files:**
- Create: `backend/narration.py`
- Test: `tests/test_narration.py`

**Interfaces:**
- Produces:
  - `narration.Section` — dataclass, `chapter: str` (`""` when the section starts no chapter) and `text: str`
  - `narration.Narration` — dataclass, `text: str`, `title: str = ""`, `sections: list[Section]`
  - `narration.parse(raw: str) -> Narration`

**The code below has been run against eleven inputs including every malformed shape listed in the tests.** Use it as given.

`Narration.text` is what gets spoken, shown as the transcript, and counted for cost. It is the sections joined with a blank line, so it always equals the concatenation of what is actually synthesized.

- [ ] **Step 1: Write the failing tests**

Create `tests/test_narration.py`:

```python
from backend import narration

FULL = """[[TITEL: Exploring Generative AI]]

Willkommen zu dieser Folge. Heute geht es um Werkzeuge.

[[KAPITEL: Warum überhaupt testen]]

Der erste Punkt betrifft die Auswahl.

Noch ein Absatz dazu.

[[KAPITEL: Was davon bleibt]]

Zum Schluss bleibt die Frage offen."""


def chapters(result):
    return [s.chapter for s in result.sections if s.chapter]


def test_the_title_is_lifted_out_of_the_text():
    result = narration.parse(FULL)
    assert result.title == "Exploring Generative AI"
    assert "Exploring Generative AI" not in result.text


def test_the_chapters_are_found_in_order():
    assert chapters(narration.parse(FULL)) == [
        "Warum überhaupt testen",
        "Was davon bleibt",
    ]


def test_the_cold_open_is_its_own_section_with_no_chapter():
    sections = narration.parse(FULL).sections
    assert sections[0].chapter == ""
    assert sections[0].text.startswith("Willkommen")


def test_no_marker_survives_into_the_spoken_text():
    # If one did, the listener would hear the brackets read aloud.
    assert "[[" not in narration.parse(FULL).text
    assert "]]" not in narration.parse(FULL).text


def test_the_spoken_text_is_exactly_the_sections_joined():
    result = narration.parse(FULL)
    assert result.text == "\n\n".join(s.text for s in result.sections if s.text)


def test_a_narration_with_no_markers_is_returned_unchanged():
    raw = "Nur ein Absatz.\n\nUnd noch einer."
    result = narration.parse(raw)
    assert result.text == raw
    assert result.title == ""
    assert chapters(result) == []


def test_a_title_without_chapters_works():
    result = narration.parse("[[TITEL: Nur ein Titel]]\n\nDer Text.")
    assert result.title == "Nur ein Titel"
    assert result.text == "Der Text."
    assert chapters(result) == []


def test_a_chapter_at_the_very_start_needs_no_cold_open():
    result = narration.parse("[[KAPITEL: Sofort]]\n\nText.")
    assert chapters(result) == ["Sofort"]
    assert result.sections[0].chapter == "Sofort"


def test_english_keywords_and_any_case_are_accepted():
    # A model writing English prose will sometimes translate the keyword.
    result = narration.parse("[[title: Mixed]]\n\nA.\n\n[[Chapter: Two]]\n\nB.")
    assert result.title == "Mixed"
    assert chapters(result) == ["Two"]


def test_sloppy_spacing_inside_a_marker_is_tolerated():
    assert narration.parse("[[  TITEL :  Getrimmt  ]]\n\nText.").title == "Getrimmt"


def test_a_malformed_marker_is_removed_rather_than_spoken():
    result = narration.parse("[[KAPITE: kaputt]]\n\nText.\n\n[[ nonsense ]]\n\nMehr.")
    assert "[[" not in result.text
    assert result.text == "Text.\n\nMehr."
    assert chapters(result) == []


def test_a_bracket_in_the_middle_of_a_sentence_leaves_no_double_space():
    result = narration.parse("Er sagte [[KAPITEL: nein]] mitten im Satz.")
    assert result.text == "Er sagte mitten im Satz."
    assert chapters(result) == []


def test_a_trailing_marker_does_not_become_an_empty_chapter():
    result = narration.parse("Text.\n\n[[KAPITEL: Leer am Ende]]")
    assert chapters(result) == []
    assert result.text == "Text."


def test_two_markers_in_a_row_yield_one_chapter_not_two():
    # Two chapters starting at the same point would share a timestamp.
    result = narration.parse("A.\n\n[[KAPITEL: Eins]]\n\n[[KAPITEL: Zwei]]\n\nB.")
    assert chapters(result) == ["Zwei"]


def test_a_second_title_marker_is_ignored():
    result = narration.parse("[[TITEL: Erster]]\n\n[[TITEL: Zweiter]]\n\nText.")
    assert result.title == "Erster"


def test_empty_input_is_empty_output():
    result = narration.parse("")
    assert result.text == ""
    assert result.title == ""
    assert result.sections == []
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_narration.py -v`
Expected: FAIL — `ImportError: cannot import name 'narration' from 'backend'`

- [ ] **Step 3: Write the implementation**

Create `backend/narration.py`:

```python
"""Lifting the model's markers out of the narration it writes.

The content model is asked to mark the article's title and its section breaks
inline, with `[[TITEL: …]]` and `[[KAPITEL: …]]` on their own lines. Inline
markers rather than a structured response, because a forced JSON schema does not
combine reliably with the URL-context tool, and switching would mean rewriting
the retrieval check that stops a failed fetch becoming an invented article.

Two rules make the rest of the pipeline simple:

  * Nothing bracket-shaped survives into `Narration.text`. A marker that reached
    the speech API would be read aloud.
  * A chapter with no text under it is not a chapter, so two adjacent markers
    cannot produce two chapters that share a timestamp.

Pure functions: no I/O, no network, no clock.
"""

import re
from dataclasses import dataclass, field

from backend import audio, config

# On its own line only. A bracket in the middle of a sentence is prose the model
# wrote, not a marker — it is stripped, but it starts nothing.
_MARKER = re.compile(
    r"^[ \t]*\[\[[ \t]*(TITEL|TITLE|KAPITEL|CHAPTER)[ \t]*:[ \t]*(.+?)[ \t]*\]\][ \t]*$",
    re.MULTILINE | re.IGNORECASE,
)
_RESIDUAL = re.compile(r"\[\[.*?\]\]", re.DOTALL)
_RUNS = re.compile(r"[ \t]{2,}")
_BLANKS = re.compile(r"\n{3,}")

_TITLE_KEYWORDS = ("TITEL", "TITLE")


@dataclass
class Section:
    """One stretch of narration. `chapter` is the chapter it begins, or ""."""

    chapter: str
    text: str


@dataclass
class Narration:
    text: str
    title: str = ""
    sections: list[Section] = field(default_factory=list)


def _tidy(body: str) -> str:
    body = _RESIDUAL.sub("", body)   # never speak a stray bracket
    body = _RUNS.sub(" ", body)      # ...nor the gap removing it left behind
    return _BLANKS.sub("\n\n", body).strip()


def parse(raw: str) -> Narration:
    """Split raw model output into a title, sections, and speakable text."""
    title = ""
    sections: list[Section] = []
    pending, buffer, cursor = "", [], 0

    for match in _MARKER.finditer(raw):
        buffer.append(raw[cursor : match.start()])
        cursor = match.end()
        keyword = match.group(1).upper()
        label = match.group(2).strip()
        if keyword in _TITLE_KEYWORDS:
            if not title:            # a second title marker is noise
                title = label
            continue
        sections.append(Section(pending, _tidy("".join(buffer))))
        pending, buffer = label, []

    buffer.append(raw[cursor:])
    sections.append(Section(pending, _tidy("".join(buffer))))

    # A chapter with nothing under it is not a chapter.
    sections = [section for section in sections if section.text]

    return Narration(
        text="\n\n".join(section.text for section in sections),
        title=title,
        sections=sections,
    )
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run pytest tests/test_narration.py -v`
Expected: PASS, 16 tests

- [ ] **Step 5: Commit**

```bash
git add backend/narration.py tests/test_narration.py
git commit -m "feat: parse title and chapter markers out of the narration"
```

---

### Task 3: Chunk so that chapters land on boundaries

**Files:**
- Modify: `backend/narration.py`
- Test: `tests/test_narration.py`

**Interfaces:**
- Produces: `narration.chunk_by_chapter(result: Narration, max_bytes: int = config.MAX_CHUNK_BYTES) -> tuple[list[str], list[int]]` — the chunks, and for each chapter the index of the chunk it starts at.

**Why chapters must not share a chunk.** A chapter's timestamp is the sum of the measured durations of the chunks before it. Those durations are exact — each chunk's audio is measured from its own PCM. If a single chunk contained the end of one chapter and the start of the next, the boundary would fall somewhere inside it and could only be estimated. Chunking each section separately costs at most a few extra API calls (a chunk that is not filled to 3,800 bytes) and buys timestamps that are exactly right.

- [ ] **Step 1: Write the failing tests**

Add to `tests/test_narration.py`:

```python
from backend import config


def test_a_narration_without_chapters_chunks_exactly_as_before():
    text = "Ein Absatz.\n\nEin zweiter Absatz."
    result = narration.parse(text)
    chunks, starts = narration.chunk_by_chapter(result)
    assert chunks == audio.chunk_text(text)
    assert starts == []


def test_no_chunk_spans_two_chapters():
    result = narration.parse(
        "Kalt.\n\n[[KAPITEL: Eins]]\n\nA.\n\n[[KAPITEL: Zwei]]\n\nB."
    )
    chunks, _ = narration.chunk_by_chapter(result)
    # Every chapter's text is short, so each section is one chunk and no chunk
    # may contain text from two of them.
    assert chunks == ["Kalt.", "A.", "B."]


def test_each_chapter_reports_the_chunk_it_begins_at():
    result = narration.parse(
        "Kalt.\n\n[[KAPITEL: Eins]]\n\nA.\n\n[[KAPITEL: Zwei]]\n\nB."
    )
    _, starts = narration.chunk_by_chapter(result)
    assert starts == [1, 2]


def test_a_chapter_longer_than_one_chunk_still_starts_on_a_boundary():
    long_body = "\n\n".join(["Satz " * 40] * 6)   # several chunks' worth
    result = narration.parse(f"Kalt.\n\n[[KAPITEL: Lang]]\n\n{long_body}\n\n[[KAPITEL: Kurz]]\n\nEnde.")
    chunks, starts = narration.chunk_by_chapter(result, max_bytes=300)
    assert len(chunks) > 3
    assert starts[0] == 1                       # right after the cold open
    assert starts[1] == len(chunks) - 1         # the last chunk is the last chapter
    assert len(set(starts)) == len(starts)      # no two chapters share a chunk


def test_a_chapter_first_narration_starts_at_chunk_zero():
    result = narration.parse("[[KAPITEL: Sofort]]\n\nText.")
    _, starts = narration.chunk_by_chapter(result)
    assert starts == [0]


def test_the_chunks_reassemble_into_the_spoken_text():
    result = narration.parse(
        "Kalt.\n\n[[KAPITEL: Eins]]\n\nA.\n\n[[KAPITEL: Zwei]]\n\nB."
    )
    chunks, _ = narration.chunk_by_chapter(result)
    assert "\n\n".join(chunks) == result.text


def test_every_chunk_respects_the_byte_limit():
    long_body = "\n\n".join(["Satz " * 40] * 6)
    result = narration.parse(f"[[KAPITEL: Lang]]\n\n{long_body}")
    chunks, _ = narration.chunk_by_chapter(result, max_bytes=300)
    assert all(len(c.encode("utf-8")) <= 300 for c in chunks)


def test_timestamps_are_exact_prefix_sums_of_chunk_durations():
    result = narration.parse("Kalt.\n\n[[KAPITEL: Eins]]\n\nA.\n\n[[KAPITEL: Zwei]]\n\nB.")
    chunks, starts = narration.chunk_by_chapter(result)
    seconds = [1.5, 2.25, 3.0][: len(chunks)]
    assert [sum(seconds[:i]) for i in starts] == [1.5, 3.75]
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_narration.py -k chunk -v`
Expected: FAIL — `AttributeError: module 'backend.narration' has no attribute 'chunk_by_chapter'`

- [ ] **Step 3: Write the implementation**

Append to `backend/narration.py`:

```python
def chunk_by_chapter(
    result: Narration, max_bytes: int = config.MAX_CHUNK_BYTES
) -> tuple[list[str], list[int]]:
    """Chunk the narration, and report where each chapter begins.

    Returns the chunks, and for each chapter the INDEX of the chunk it starts
    at. Sections are chunked separately so that no chunk ever spans a chapter
    boundary — which is what makes a chapter's timestamp the exact sum of the
    measured durations of the chunks before it, rather than an estimate.
    """
    chunks: list[str] = []
    starts: list[int] = []
    for section in result.sections:
        if section.chapter:
            starts.append(len(chunks))
        chunks.extend(audio.chunk_text(section.text, max_bytes))
    return chunks, starts
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run pytest tests/test_narration.py -v`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add backend/narration.py tests/test_narration.py
git commit -m "feat: chunk per chapter so timestamps are exact, not estimated"
```

---

### Task 4: Ask the model for the markers

**Files:**
- Modify: `backend/content_agent.py`
- Test: `tests/test_content_agent.py`

**Interfaces:**
- Consumes: `config.LANGUAGES` (Task 1).
- Produces: `content_agent.fetch_narration(url: str, language: str = config.DEFAULT_LANGUAGE, client=None) -> str` — the raw model output, markers included. Parsing is the caller's job.
- Produces: `content_agent.system_instruction(language: str) -> str`.

**Return the raw text, not the parsed result.** The narration is cached by `jobs._narration`, and caching the raw output means the parser can be changed later without paying for the article again.

- [ ] **Step 1: Write the failing tests**

Replace the existing `test_system_instruction_forbids_summarising` in `tests/test_content_agent.py` and add:

```python
import pytest

from backend import config, content_agent


def test_the_instruction_still_forbids_summarising():
    # The project's recorded decision is fidelity over brevity. The opposite
    # experiment lives on the branch prompt/professor-persona-shortening.
    assert "Do NOT summarize" in content_agent.system_instruction("de")


@pytest.mark.parametrize("language,name", [("de", "German"), ("en", "English"), ("fr", "French")])
def test_the_instruction_names_the_requested_language(language, name):
    instruction = content_agent.system_instruction(language)
    assert name in instruction
    # ...and does not name a different one, which would be an invitation to
    # write in the wrong language.
    others = {"German", "English", "French"} - {name}
    assert not (others & set(instruction.split()))


def test_the_instruction_asks_for_both_marker_kinds():
    instruction = content_agent.system_instruction("de")
    assert "[[TITEL:" in instruction
    assert "[[KAPITEL:" in instruction


def test_the_marker_keywords_stay_german_in_every_language():
    # One parser serves all three languages, so the keyword must not be
    # translated even when the narration is English.
    for language in config.LANGUAGES:
        assert "[[TITEL:" in content_agent.system_instruction(language)


def test_an_unknown_language_is_refused():
    with pytest.raises(KeyError):
        content_agent.system_instruction("zz")


def test_fetch_narration_passes_the_language_specific_instruction(monkeypatch):
    seen = {}

    class FakeModels:
        def generate_content(self, **kwargs):
            seen.update(kwargs)
            raise RuntimeError("stop here — we only wanted the request")

    class FakeClient:
        models = FakeModels()

    with pytest.raises(Exception):
        content_agent.fetch_narration("https://example.com/a", "fr", client=FakeClient())
    assert "French" in seen["config"]["system_instruction"]
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_content_agent.py -v`
Expected: FAIL — `AttributeError: module 'backend.content_agent' has no attribute 'system_instruction'`

- [ ] **Step 3: Write the implementation**

In `backend/content_agent.py`, replace the module-level `SYSTEM_INSTRUCTION` constant with a template plus a function. Keep every existing rule; the changes are the language placeholder and the two new numbered items about markers:

```python
_INSTRUCTION = """You are a narration writer preparing web articles to be read aloud as a spoken
podcast segment, in {language}.

You will be given a URL. Use the URL context tool to retrieve the article's
content before writing anything.

Your task:

1. Rewrite the article's content as natural, flowing spoken narration in
   {language} — written to be read aloud, like a podcast narrator would
   deliver it.

2. Do NOT summarize or shorten the substantive content. Preserve all important
   facts, figures, direct quotes, names, numbers, and nuanced claims from the
   source. You may drop structural elements that don't translate to speech —
   tables, bullet lists, image captions, navigation text, ads, footnotes,
   cookie notices, related-article boilerplate — but if a table or list
   contains information necessary to understand the article, describe that
   information in flowing prose instead of dropping it.

3. Begin your output with the article's title on a line of its own, in this
   exact form:

   [[TITEL: the article's own title]]

   Use the title the article actually carries, translated into {language} only
   if the article's title is in another language. Do not invent a title, and do
   not write a subtitle or a summary here.

4. After the title, write a short two-to-three sentence spoken introduction in
   {language} that briefly states what the piece is about — like a podcast
   host's cold open — before continuing into the full narration.

5. Mark the article's natural section breaks. Before each new section of the
   narration, put a line of its own in this exact form:

   [[KAPITEL: a short label for what follows]]

   Rules for these markers:
   - Between three and eight of them for a typical article. Omit them entirely
     for a short piece that has no real sections.
   - The label is four to seven words, in {language}, describing what that
     section is about. It is not a sentence and takes no final full stop.
   - Put a blank line before and after the marker line.
   - Never place a marker inside a paragraph or in the middle of a line.
   - The introduction from point 4 comes before the first marker.
   - Write the keywords TITEL and KAPITEL exactly as spelled here, in every
     language. They are read by a program, not by a listener.

6. Write entirely in {language}, regardless of the source article's language.

7. Style: natural spoken language, varied sentence length, smooth transitions
   between topics/paragraphs, no headers, no bullet points, no markdown
   formatting, no parenthetical asides that don't work when spoken aloud.

8. Do not add your own commentary, opinions, or meta-remarks beyond what's
   needed for narration flow. Stay faithful to the source content.

9. Output ONLY the marker lines and the final {language} narration text. No
   preamble, no explanation, no markdown formatting, no quotation marks around
   the whole text."""


def system_instruction(language: str) -> str:
    """The content instruction for one output language."""
    return _INSTRUCTION.format(language=config.LANGUAGES[language]["name"])
```

Then give `fetch_narration` the language and use it:

```python
def fetch_narration(
    url: str, language: str = config.DEFAULT_LANGUAGE, client=None
) -> str:
    """Retrieve the article at `url` and return raw narration for `language`.

    The return value still contains the [[TITEL:]] and [[KAPITEL:]] markers —
    `narration.parse` removes them. Callers cache this raw text, so the parser
    can change later without paying for the article again.
    """
    client = client or config.genai_client()
    try:
        response = client.models.generate_content(
            model=config.TEXT_MODEL,
            contents=url,
            config={
                "system_instruction": system_instruction(language),
                "tools": [{"url_context": {}}],
                "max_output_tokens": config.MAX_OUTPUT_TOKENS,
            },
        )
    except Exception as exc:
        raise errors.wrap_google_error(exc, errors.RETRIEVAL_FAILED) from exc
    return extract_narration(response)
```

`extract_narration` is unchanged. Do not touch it.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run pytest tests/test_content_agent.py -v`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add backend/content_agent.py tests/test_content_agent.py
git commit -m "feat: the content instruction takes a language and asks for markers"
```

---

### Task 5: Wire it into the pipeline

**Files:**
- Modify: `backend/jobs.py`, `backend/store.py`
- Test: `tests/test_jobs.py`, `tests/test_store.py`

**Interfaces:**
- Consumes: `narration.parse`, `narration.chunk_by_chapter`, `content_agent.fetch_narration(url, language)`.
- Produces: `store.Episode.chapters: list[dict]` — each `{"title": str, "start": float}`, `start` in seconds. Default `[]`.

**What changes in `run()`.** The narration is fetched (raw, with markers), parsed, and from then on `job.text` is the *clean* text — so the transcript shown to the user and the character count that drives cost both describe what is actually synthesized. The model's title replaces the URL-derived placeholder when it supplied one; `_title_from_url` stays as the fallback.

- [ ] **Step 1: Write the failing tests**

Add to `tests/test_store.py`:

```python
def test_chapters_round_trip():
    episode = an_episode(chapters=[{"title": "Eins", "start": 0.0}, {"title": "Zwei", "start": 92.5}])
    store.save_meta(episode)
    assert store.load_meta(episode.key).chapters == [
        {"title": "Eins", "start": 0.0},
        {"title": "Zwei", "start": 92.5},
    ]


def test_a_record_written_before_chapters_existed_still_loads():
    path = store.meta_path("0123456789abcdef")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('{"key": "0123456789abcdef", "title": "Alt"}', encoding="utf-8")
    assert store.load_meta("0123456789abcdef").chapters == []
```

(`an_episode` is the existing helper in that file — add `chapters` to its defaults.)

Add to `tests/test_jobs.py`:

```python
MARKED = """[[TITEL: Der echte Titel]]

Kalter Einstieg.

[[KAPITEL: Erstes Kapitel]]

Erster Abschnitt.

[[KAPITEL: Zweites Kapitel]]

Zweiter Abschnitt."""


def test_the_model_title_beats_the_url_slug(monkeypatch, stub_pipeline):
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de": MARKED)
    job = jobs.create()
    jobs.run(job, "https://example.com/an-article", "Iapetus")
    assert job.title == "Der echte Titel"
    assert store.load_meta(job.audio_id).title == "Der echte Titel"


def test_without_a_title_marker_the_url_slug_is_still_used(monkeypatch, stub_pipeline):
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de": "Nur Text.")
    job = jobs.create()
    jobs.run(job, "https://example.com/an-article", "Iapetus")
    assert job.title == "An Article"


def test_the_markers_are_not_in_the_text_that_gets_synthesized(monkeypatch, stub_pipeline):
    spoken = {}

    def capture(chunks, voice, language="de", on_progress=None, scope="", **kw):
        spoken["chunks"] = chunks
        return stub_pipeline["synth_impl"](chunks, voice, language, on_progress, scope)

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de": MARKED)
    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", capture)
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")
    assert all("[[" not in chunk for chunk in spoken["chunks"])
    assert "[[" not in (job.text or "")


def test_chapters_get_timestamps_from_the_measured_chunk_durations(monkeypatch, stub_pipeline):
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de": MARKED)
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")
    episode = store.load_meta(job.audio_id)
    assert [c["title"] for c in episode.chapters] == ["Erstes Kapitel", "Zweites Kapitel"]
    # Each start is the exact sum of the durations before its chunk.
    starts = [c["start"] for c in episode.chapters]
    assert starts == sorted(starts)
    assert starts[0] > 0                       # the cold open comes first
    assert starts[-1] < episode.duration


def test_a_narration_without_markers_records_no_chapters(monkeypatch, stub_pipeline):
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de": "Nur Text.")
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")
    assert store.load_meta(job.audio_id).chapters == []


def test_the_language_reaches_both_the_model_and_the_speech_call(monkeypatch, stub_pipeline):
    seen = {}
    monkeypatch.setattr(
        jobs.content_agent, "fetch_narration",
        lambda url, language="de": seen.setdefault("content", language) or "Text.",
    )
    original = jobs.tts_agent.synthesize_all
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all",
        lambda chunks, voice, language="de", **kw: seen.setdefault("speech", language)
        or original(chunks, voice, language, **kw),
    )
    jobs.run(jobs.create(), "https://example.com/a", "Umbriel", "fr")
    assert seen["content"] == "fr"
    assert seen["speech"] == "fr"
```

The existing `stub_pipeline` fixture stubs `fetch_narration` with a one-argument lambda; it now needs a `language` parameter. Update the fixture, and expose its synthesis stub as `stub_pipeline["synth_impl"]` so the capture test above can delegate to it. Read the fixture before editing.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_jobs.py tests/test_store.py -v`
Expected: FAIL — `TypeError: <lambda>() got an unexpected keyword argument 'language'` or a missing `chapters` attribute

- [ ] **Step 3: Add the field to the record**

In `backend/store.py`, add to `Episode`, after `chunk_seconds`:

```python
    # [{"title": str, "start": float}] — start in seconds from the beginning of
    # the episode, exact because every chapter begins on a chunk boundary.
    # Empty when the model emitted no markers; never render an empty list as a
    # chapter block.
    chapters: list[dict] = field(default_factory=list)
```

- [ ] **Step 4: Parse in the pipeline**

In `backend/jobs.py`, add `narration` to the `from backend import (...)` block.

`_narration` keeps caching the **raw** text and gains the language:

```python
def _narration(url: str, language: str) -> tuple[str, bool]:
    """Step A, with its cache checked first.

    Returns the RAW model output — markers included — and whether it came from
    the cache. Caching raw means the parser can change without paying again.
    """
    key = cache.text_key(url, language)
    cached = cache.read_text(key)
    if cached is not None:
        logger.info("Narration served from cache")
        return cached, True
    text = content_agent.fetch_narration(url, language)
    cache.write_text(key, text)
    return text, False
```

In `run()`, replace the narration block:

```python
        raw, from_cache = _narration(url, language)
        parsed = narration.parse(raw)
        text = parsed.text                       # markers stripped: safe to speak
        job.text = text
        job.text_from_cache = from_cache
        job.chars = len(text)
        job.words = len(text.split())
        if parsed.title:                         # the model's own title wins
            job.title = parsed.title
        job.cost_eur = pricing.estimated_total_eur(job.words, job.chars)
```

and pass `parsed` down: change `_synthesize_and_store(job, url, voice, language, text, audio_id)` to take `parsed` instead of `text`.

Inside `_synthesize_and_store`, replace the chunking line and build the chapter list once durations are known:

```python
    chunks, chapter_chunks = narration.chunk_by_chapter(parsed)
    job.chunks_total = len(chunks)
```

then, after `chunk_seconds` is computed:

```python
    # Exact, not estimated: a chapter starts on a chunk boundary, so its
    # timestamp is the sum of the measured durations before it.
    chapters = [
        {"title": section.chapter, "start": sum(chunk_seconds[:index])}
        for section, index in zip(
            [s for s in parsed.sections if s.chapter], chapter_chunks
        )
    ]
```

and pass `chapters=chapters` and `title=parsed.title or _title_from_url(url)` into the `store.Episode(...)` construction. Read the existing construction and keep every other field as it is.

- [ ] **Step 5: Run the whole suite**

Run: `uv run pytest -q`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add backend/jobs.py backend/store.py tests/
git commit -m "feat: real titles and chapter timestamps on the episode record"
```

---

### Task 6: Turn the language control on

**Files:**
- Modify: `frontend/index.html`, `frontend/app.js`

The control already exists, rendered disabled with a note, exactly so that enabling it would not shift the layout.

- [ ] **Step 1: Enable it**

In `frontend/index.html`, remove `disabled` from all three language radios, and delete the note line:

```html
            <p class="note">Zurzeit nur Deutsch. Weitere Sprachen folgen.</p>
```

- [ ] **Step 2: Send it**

In `frontend/app.js`, `start()` currently reads only the voice. Read the language the same way and include it in the request body. Then extend `setBusy()` so the language radios are disabled while a job runs, exactly as the voice radios are — read `setBusy` and match it; it currently has a comment saying the language control stays disabled either way, which is no longer true. Remove that comment.

- [ ] **Step 3: Verify in the browser**

Start the preview and check:

1. All three languages are selectable, and Deutsch is preselected.
2. Choosing one and starting a job sends it — confirm in the network tab that the `/process` body carries `"language"`.
3. While a job runs, all three are disabled along with the voice radios; when it finishes they are enabled again.
4. The note is gone and the layout has not shifted.

Do not spend money here — a URL the fetcher rejects (`https://jvns.ca/blog/2026/07/29/tcpdump/`) exercises the whole path for the price of the text step.

- [ ] **Step 4: Commit**

```bash
git add frontend/index.html frontend/app.js
git commit -m "feat: the output language control works"
```

---

### Task 7: Validate against the real model, then document

**Files:**
- Modify: `CLAUDE.md`, `implementation-notes.md`

Everything so far is testable offline. Whether the model actually *obeys* the marker instructions is not, and it is the only real risk in this step.

- [ ] **Step 1: Clear the caches**

The prompt has changed, so every cached narration is stale — it has no markers, and a cached run would produce an episode with no title and no chapters, which looks like a bug in the new code. The stored episodes are also from the old prompt.

```bash
rm -rf backend/cache backend/episodes
```

This is deliberate and was agreed: rather than versioning the cache keys, the handful of existing episodes are discarded. (They also disappear from the deployed service whenever its container sleeps.)

- [ ] **Step 2: Validate the prompt cheaply — text only**

A full episode costs about 0.26 €; the text step alone costs about 0.04 €. Validate the markers without synthesizing anything. Write a throwaway script under the scratchpad that, for two real articles and all three languages, calls `content_agent.fetch_narration(url, language)` and then `narration.parse(...)`, and prints:

- the title it extracted
- the chapter labels, and how many
- whether `"[["` survives anywhere in `parsed.text` — this must always be false
- the first 200 characters, to eyeball that the language is right
- the word count, to confirm nothing was summarised away

Six calls, roughly 0.25 € in total. Suggested articles: `https://martinfowler.com/articles/exploring-gen-ai.html` and `https://simonwillison.net/2026/Aug/2/prompt-caching/` — both verified fetchable. Note that `jvns.ca` and `blog.pragmaticengineer.com` refuse retrieval and are useful for testing the failure path, not this.

Record the results in `implementation-notes.md`. What to look for, and what to do about it:

- **Markers missing entirely** — the instruction is being ignored. Report it rather than adding a retry; the design already degrades to no title and no chapters.
- **Between three and eight chapters** — if a typical article comes back with twenty, tighten point 5 of the instruction.
- **A keyword translated** (`[[TITLE:` in the English run) — already handled by the parser, but note it.
- **Markers mid-paragraph** — the parser ignores them as markers and strips them from the text, so nothing is spoken; the consequence is a missing chapter. Worth tightening the instruction if it happens often.

- [ ] **Step 3: One full run in German**

One complete episode, to confirm the chapter timestamps are sensible: each start inside the episode's duration, in increasing order, and roughly where the section boundaries feel like they are. Read them out of the stored `.json`. About 0.26 €.

- [ ] **Step 4: Update the documentation**

- `CLAUDE.md` — the "Planned architecture" section says `POST /process {url, voice}`; add `language`. The pipeline line should mention the marker parse. Note that `LANGUAGE_CODE` and `STYLE_PROMPT` are gone, replaced by `config.LANGUAGES`, and that the marker keywords stay German in all languages so one parser serves all three.
- `implementation-notes.md` — a `## Step 3` section: what the model actually did with the markers (from step 2's measurements), the decision to cache raw output rather than parsed, and the chapters-on-chunk-boundaries reasoning.

- [ ] **Step 5: Final verification**

Run: `uv run pytest -q`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add CLAUDE.md implementation-notes.md
git commit -m "docs: record what the model does with the markers"
```

---

## Verification

- [ ] `uv run pytest -q` passes — 180 before, roughly 215 after
- [ ] No marker survives into any chunk sent to the speech API, for every input in `tests/test_narration.py`
- [ ] `"\n\n".join(chunks) == parsed.text` — what is spoken is exactly what the transcript shows
- [ ] Every chapter timestamp is a prefix sum of `chunk_seconds`; no two chapters share one
- [ ] An episode from a narration with no markers has `chapters == []` and a URL-derived title
- [ ] A German, an English and a French episode each come back in the right language with the right voice
- [ ] `/process` rejects an unknown language with 400 and accepts all three
- [ ] `config.LANGUAGE_CODE` and `config.STYLE_PROMPT` no longer exist anywhere
- [ ] The three language options are selectable, disabled while a job runs, and the layout has not moved

## Deliberately not in this step

Displaying chapters — the player is a later step; this one only records them. No "make it again" path for episodes created under the old prompt: they are discarded instead. No fallback if the model omits markers beyond degrading gracefully. No language beyond the three, though adding one is now a single entry in `config.LANGUAGES` plus a radio button.
