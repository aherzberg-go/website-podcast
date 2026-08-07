# URL-to-Podcast Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local FastAPI app where pasting a URL produces German, podcast-style narration audio of that article.

**Architecture:** Two sequential Google API calls. Step A: `gemini-3.6-flash` on Vertex AI with the URL-context tool rewrites the article as German narration. Step B: the German text is split into ≤3,800-byte chunks and each chunk is synthesized by the Cloud Text-to-Speech `v1beta1` REST API (`gemini-2.5-flash-tts`) — chunks run concurrently, then are reassembled **in original order** and concatenated with the stdlib `wave` module. A background thread does the work; the browser polls a job endpoint.

**Tech Stack:** Python 3.14, FastAPI + uvicorn, `google-genai` (Vertex AI), `google-auth` + `requests` (Cloud TTS REST), stdlib `wave`, pytest, plain HTML/JS frontend, `uv` for dependency management.

## Global Constraints

- **Python ≥ 3.13.** Target machine runs 3.14.6.
- **`pydub` is forbidden.** It imports the stdlib `audioop` module, removed in Python 3.13. Use `wave`. `ffmpeg` is not needed.
- **Never build a login flow.** Auth is Application Default Credentials, already configured.
- GCP project: `go-de-internal-aherzberg`. Text location: `global`.
- Text model: `gemini-3.6-flash`. Speech model: `gemini-2.5-flash-tts`.
- Speech is the **Cloud Text-to-Speech API** (`https://texttospeech.googleapis.com/v1beta1/text:synthesize`), **not** Vertex AI. Gemini TTS via Vertex AI returns 404 — do not attempt it.
- **Hard limit: 4,000 bytes** per `input.text`. We chunk at 3,800 bytes. **Measured in UTF-8 bytes, not characters** — German umlauts and ß are two bytes each.
- Audio is LINEAR16, 24,000 Hz, mono, 16-bit.
- Allowed voices: exactly `"Iapetus"` and `"Umbriel"`. Anything else → HTTP 400 before any Google call.
- **The single most important rule:** whether URL retrieval succeeded is **not** detectable from the generated text — the model invents fluent, fabricated articles on failure. Only `candidates[0].url_context_metadata.url_metadata[].url_retrieval_status == URL_RETRIEVAL_STATUS_SUCCESS` decides. Anything else: abort immediately, no speech call, no partial output.
- User-facing error strings (verbatim):
  - `Could not retrieve content from this URL.`
  - `Google credentials expired. Please run: gcloud auth application-default login`
  - `Speech synthesis failed. Please try again.`
- No partial audio ever reaches the user. A failed chunk after one retry aborts the whole job.

## File Structure

```
text-to-speech/
├── pyproject.toml          # deps, pytest config
├── .gitignore
├── README.md               # how to run (Task 10)
├── backend/
│   ├── __init__.py
│   ├── config.py           # constants, env overrides, lazy genai client
│   ├── errors.py           # PipelineError + the three user-facing messages
│   ├── cache.py            # two-key disk cache (text by URL, audio by URL+voice)
│   ├── audio.py            # byte-safe chunking + WAV concatenation (pure, no I/O)
│   ├── content_agent.py    # Step A: URL → German narration
│   ├── tts_agent.py        # Step B: chunks → WAV blobs, concurrent, ordered
│   ├── jobs.py             # job records, background thread, pipeline wiring
│   ├── main.py             # FastAPI app, the four routes
│   └── cache/              # runtime artifacts, gitignored
├── frontend/
│   └── index.html
└── tests/
    ├── test_audio.py
    ├── test_cache.py
    ├── test_content_agent.py
    ├── test_tts_agent.py
    ├── test_jobs.py
    └── test_api.py
```

**Two deviations from the module list in the spec (§5), both deliberate:**
- `errors.py` — the error taxonomy is shared by `content_agent`, `tts_agent`, `jobs` and `main`. Putting exception classes in `config.py` would muddy that module's single responsibility.
- `cache.py` — caching is its own responsibility with its own two-key scheme (§9); the spec shows the `cache/` directory but names no module for it.

The pipeline wiring lives in `jobs.py` rather than a separate module, matching the spec's "the work runs in a background thread" alongside job state.

---

### Task 1: Project scaffolding, config, and error taxonomy

**Files:**
- Create: `pyproject.toml`, `.gitignore`, `backend/__init__.py`, `backend/config.py`, `backend/errors.py`
- Test: `tests/test_config.py`

**Interfaces:**
- Consumes: nothing (first task)
- Produces:
  - `config.PROJECT: str`, `config.LOCATION: str`, `config.TEXT_MODEL: str`, `config.TTS_MODEL: str`, `config.TTS_ENDPOINT: str`, `config.VOICES: tuple[str, str]`, `config.DEFAULT_VOICE: str`, `config.LANGUAGE_CODE: str`, `config.SAMPLE_RATE: int`, `config.MAX_CHUNK_BYTES: int`, `config.MAX_OUTPUT_TOKENS: int`, `config.TTS_CONCURRENCY: int`, `config.STYLE_PROMPT: str`, `config.CACHE_DIR: pathlib.Path`
  - `config.genai_client() -> google.genai.Client` (lazy singleton)
  - `errors.PipelineError(Exception)` — carries a message meant for the end user
  - `errors.RETRIEVAL_FAILED: str`, `errors.AUTH_EXPIRED: str`, `errors.SYNTHESIS_FAILED: str`
  - `errors.wrap_google_error(exc: Exception, fallback: str) -> PipelineError`

- [ ] **Step 1: Create `pyproject.toml`**

```toml
[project]
name = "text-to-speech"
version = "0.1.0"
description = "URL to German podcast-style narration, local prototype"
requires-python = ">=3.13"
dependencies = [
    "fastapi>=0.115",
    "uvicorn>=0.32",
    "google-genai>=1.0",
    "google-auth>=2.35",
    "requests>=2.32",
]

[dependency-groups]
dev = [
    "pytest>=8.3",
    "httpx>=0.27",
]

[tool.pytest.ini_options]
testpaths = ["tests"]
pythonpath = ["."]
```

`httpx` is a dev dependency only — FastAPI's `TestClient` needs it. `requests` is the runtime HTTP client for the Cloud TTS call.

- [ ] **Step 2: Create `.gitignore`**

```gitignore
.venv/
__pycache__/
*.pyc
.pytest_cache/
backend/cache/
uv.lock
```

- [ ] **Step 3: Install dependencies**

Run:

```bash
uv sync
```

Expected: creates `.venv/` and resolves all packages. If `google-genai` has no wheel for Python 3.14, re-run with `uv sync --python 3.13` and note it in the README — every other constraint still holds.

- [ ] **Step 4: Write the failing test**

Create `tests/test_config.py`:

```python
import pytest

from backend import config, errors


def test_voices_are_exactly_the_two_allowed():
    assert config.VOICES == ("Iapetus", "Umbriel")
    assert config.DEFAULT_VOICE in config.VOICES


def test_chunk_limit_leaves_margin_below_the_hard_api_limit():
    assert config.MAX_CHUNK_BYTES == 3800
    assert config.MAX_CHUNK_BYTES < 4000


def test_tts_endpoint_is_cloud_text_to_speech_not_vertex():
    assert config.TTS_ENDPOINT == (
        "https://texttospeech.googleapis.com/v1beta1/text:synthesize"
    )


def test_pipeline_error_carries_a_user_facing_message():
    err = errors.PipelineError(errors.RETRIEVAL_FAILED)
    assert str(err) == "Could not retrieve content from this URL."


def test_auth_message_names_the_exact_command_to_run():
    assert "gcloud auth application-default login" in errors.AUTH_EXPIRED


def test_wrap_google_error_recognises_expired_credentials():
    wrapped = errors.wrap_google_error(
        RuntimeError("401 UNAUTHENTICATED: Request had invalid credentials"),
        errors.RETRIEVAL_FAILED,
    )
    assert str(wrapped) == errors.AUTH_EXPIRED


def test_wrap_google_error_falls_back_for_other_failures():
    wrapped = errors.wrap_google_error(RuntimeError("connection reset"), errors.SYNTHESIS_FAILED)
    assert str(wrapped) == errors.SYNTHESIS_FAILED


def test_wrap_google_error_passes_pipeline_errors_through_unchanged():
    original = errors.PipelineError(errors.RETRIEVAL_FAILED)
    assert errors.wrap_google_error(original, errors.SYNTHESIS_FAILED) is original
```

- [ ] **Step 5: Run test to verify it fails**

Run: `uv run pytest tests/test_config.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'backend'` (or `ImportError` for `config`).

- [ ] **Step 6: Create `backend/__init__.py`**

```python
```

Empty file.

- [ ] **Step 7: Write `backend/errors.py`**

```python
"""Error taxonomy. Every message here is shown to the user verbatim."""

RETRIEVAL_FAILED = "Could not retrieve content from this URL."
AUTH_EXPIRED = (
    "Google credentials expired. "
    "Please run: gcloud auth application-default login"
)
SYNTHESIS_FAILED = "Speech synthesis failed. Please try again."

# Substrings that identify an expired Application Default Credentials session.
# The raw failure is an opaque HTTP 401, so we match on what the SDKs actually
# put in the message.
_AUTH_MARKERS = (
    "401",
    "UNAUTHENTICATED",
    "RefreshError",
    "invalid_grant",
    "Reauthentication",
    "invalid_rapt",
    "credentials",
)


class PipelineError(Exception):
    """A failure whose message is meant for the end user, not a stack trace."""


def wrap_google_error(exc: Exception, fallback: str) -> PipelineError:
    """Translate an exception from a Google API into a user-facing error.

    Expired credentials get their own message because the raw error is an
    opaque 401 and the fix is a specific command.
    """
    if isinstance(exc, PipelineError):
        return exc
    text = f"{type(exc).__name__}: {exc}"
    if any(marker in text for marker in _AUTH_MARKERS):
        return PipelineError(AUTH_EXPIRED)
    return PipelineError(fallback)
```

- [ ] **Step 8: Write `backend/config.py`**

```python
"""Central configuration.

Every value was verified against the real project on 2026-08-07. The
environment variables exist so the defaults can be overridden without a code
change; with no environment set at all, the app still runs.
"""

import os
from pathlib import Path

PROJECT = os.environ.get("GOOGLE_CLOUD_PROJECT", "go-de-internal-aherzberg")
LOCATION = os.environ.get("GOOGLE_CLOUD_LOCATION", "global")

TEXT_MODEL = "gemini-3.6-flash"
MAX_OUTPUT_TOKENS = 30_000

# Speech goes through the Cloud Text-to-Speech API, NOT Vertex AI.
# Gemini TTS on Vertex returns 404 for every model/region combination.
TTS_MODEL = "gemini-2.5-flash-tts"
TTS_ENDPOINT = "https://texttospeech.googleapis.com/v1beta1/text:synthesize"

VOICES = ("Iapetus", "Umbriel")
DEFAULT_VOICE = "Iapetus"

LANGUAGE_CODE = "de-DE"
SAMPLE_RATE = 24_000

# The API rejects input.text above 4,000 bytes with a hard error. 3,800 is the
# safety margin. Bytes, not characters: umlauts are two bytes in UTF-8.
MAX_CHUNK_BYTES = 3_800

# Billing is by text volume, not by wall-clock time, so concurrency is free.
TTS_CONCURRENCY = 4

# Identical for every chunk, so the tone stays consistent across the whole piece.
STYLE_PROMPT = (
    "Sprich wie ein ruhiger, sympathischer Podcast-Moderator. "
    "Natürliches Tempo, warm, nicht werblich."
)

CACHE_DIR = Path(__file__).parent / "cache"

_client = None


def genai_client():
    """Lazily construct the Vertex AI client, so importing config needs no auth."""
    global _client
    if _client is None:
        from google import genai

        _client = genai.Client(vertexai=True, project=PROJECT, location=LOCATION)
    return _client
```

- [ ] **Step 9: Run test to verify it passes**

Run: `uv run pytest tests/test_config.py -v`
Expected: PASS, 8 tests.

- [ ] **Step 10: Commit**

```bash
git add pyproject.toml .gitignore backend/__init__.py backend/config.py backend/errors.py tests/test_config.py
git commit -m "feat: project scaffolding, configuration and error taxonomy"
```

---

### Task 2: Byte-safe text chunking

**Files:**
- Create: `backend/audio.py`
- Test: `tests/test_audio.py`

**Interfaces:**
- Consumes: `config.MAX_CHUNK_BYTES`
- Produces: `audio.chunk_text(text: str, max_bytes: int = config.MAX_CHUNK_BYTES) -> list[str]`

Splits at paragraph boundaries; a paragraph that is too large on its own is split further at sentence boundaries, then at word boundaries, and finally sliced by bytes. Every returned chunk is guaranteed ≤ `max_bytes` when UTF-8 encoded.

- [ ] **Step 1: Write the failing test**

Create `tests/test_audio.py`:

```python
import pytest

from backend import audio


def encoded_size(text: str) -> int:
    return len(text.encode("utf-8"))


def test_short_text_stays_one_chunk():
    assert audio.chunk_text("Ein kurzer Satz.") == ["Ein kurzer Satz."]


def test_empty_text_produces_no_chunks():
    assert audio.chunk_text("   \n\n  ") == []


def test_paragraphs_are_packed_up_to_the_limit():
    paragraph = "Wort " * 20  # ~100 bytes
    text = "\n\n".join([paragraph.strip()] * 10)
    chunks = audio.chunk_text(text, max_bytes=300)
    assert len(chunks) > 1
    assert all(encoded_size(c) <= 300 for c in chunks)


def test_limit_is_measured_in_bytes_not_characters():
    # 100 umlauts = 100 characters but 200 bytes.
    text = "ä" * 100
    chunks = audio.chunk_text(text, max_bytes=150)
    assert len(chunks) == 2
    assert all(encoded_size(c) <= 150 for c in chunks)


def test_oversized_paragraph_is_split_at_sentence_boundaries():
    sentence = "Dies ist ein vollständiger Satz mit Inhalt. "
    text = sentence * 30
    chunks = audio.chunk_text(text, max_bytes=200)
    assert all(encoded_size(c) <= 200 for c in chunks)
    # Every chunk ends on a sentence terminator, never mid-sentence.
    assert all(c.rstrip().endswith(".") for c in chunks)


def test_no_words_are_lost_or_reordered():
    text = "\n\n".join(f"Absatz Nummer {i} mit etwas Text darin." for i in range(50))
    chunks = audio.chunk_text(text, max_bytes=120)
    assert " ".join(chunks).split() == text.split()


def test_a_single_word_longer_than_the_limit_is_hard_sliced():
    text = "A" * 500
    chunks = audio.chunk_text(text, max_bytes=100)
    assert all(encoded_size(c) <= 100 for c in chunks)
    assert "".join(chunks) == text


def test_realistic_german_article_never_exceeds_the_api_limit():
    paragraph = (
        "Die Studie untersucht, wie sich die Größe der Stichprobe auf die "
        "Aussagekraft auswirkt. Über 3.000 Teilnehmerinnen und Teilnehmer "
        "wurden befragt. Die Ergebnisse überraschten die Fachwelt. "
    )
    text = "\n\n".join([paragraph.strip()] * 40)
    chunks = audio.chunk_text(text)
    assert all(encoded_size(c) <= 3800 for c in chunks)
    assert len(chunks) >= 2
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_audio.py -v`
Expected: FAIL with `ImportError: cannot import name 'audio'` or `AttributeError: module 'backend.audio' has no attribute 'chunk_text'`.

- [ ] **Step 3: Write `backend/audio.py` (chunking half)**

```python
"""Text chunking and WAV concatenation. Pure functions, no I/O, no network."""

import re

from backend import config

_PARAGRAPH_BREAK = re.compile(r"\n\s*\n")
_SENTENCE_END = re.compile(r"(?<=[.!?…])\s+")


def _size(text: str) -> int:
    """Length in UTF-8 bytes — the unit the speech API actually limits."""
    return len(text.encode("utf-8"))


def _hard_slice(word: str, max_bytes: int) -> list[str]:
    """Last resort for a single token longer than the limit."""
    raw = word.encode("utf-8")
    return [
        raw[i : i + max_bytes].decode("utf-8", errors="ignore")
        for i in range(0, len(raw), max_bytes)
    ]


def _pack(units: list[str], separator: str, max_bytes: int) -> list[str]:
    """Greedily join units into groups no larger than max_bytes."""
    groups: list[str] = []
    current: list[str] = []
    for unit in units:
        if current and _size(separator.join(current + [unit])) > max_bytes:
            groups.append(separator.join(current))
            current = [unit]
        else:
            current.append(unit)
    if current:
        groups.append(separator.join(current))
    return groups


def _split_words(text: str, max_bytes: int) -> list[str]:
    parts: list[str] = []
    current: list[str] = []
    for word in text.split():
        if _size(word) > max_bytes:
            if current:
                parts.append(" ".join(current))
                current = []
            parts.extend(_hard_slice(word, max_bytes))
            continue
        if current and _size(" ".join(current + [word])) > max_bytes:
            parts.append(" ".join(current))
            current = [word]
        else:
            current.append(word)
    if current:
        parts.append(" ".join(current))
    return parts


def _split_sentences(paragraph: str, max_bytes: int) -> list[str]:
    parts: list[str] = []
    for sentence in _SENTENCE_END.split(paragraph):
        if _size(sentence) <= max_bytes:
            parts.append(sentence)
        else:
            parts.extend(_split_words(sentence, max_bytes))
    return parts


def chunk_text(text: str, max_bytes: int = config.MAX_CHUNK_BYTES) -> list[str]:
    """Split narration into pieces the speech API will accept.

    Paragraph boundaries first, because that is where a natural pause belongs.
    Sentence and word boundaries are fallbacks for oversized paragraphs.
    """
    paragraphs = [p.strip() for p in _PARAGRAPH_BREAK.split(text.strip()) if p.strip()]
    chunks: list[str] = []
    fitting: list[str] = []
    for paragraph in paragraphs:
        if _size(paragraph) <= max_bytes:
            fitting.append(paragraph)
            continue
        chunks.extend(_pack(fitting, "\n\n", max_bytes))
        fitting = []
        chunks.extend(_pack(_split_sentences(paragraph, max_bytes), " ", max_bytes))
    chunks.extend(_pack(fitting, "\n\n", max_bytes))
    return [c for c in chunks if c.strip()]
```

- [ ] **Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_audio.py -v`
Expected: PASS, 8 tests.

- [ ] **Step 5: Commit**

```bash
git add backend/audio.py tests/test_audio.py
git commit -m "feat: byte-safe text chunking at paragraph boundaries"
```

---

### Task 3: WAV concatenation

**Files:**
- Modify: `backend/audio.py` (append)
- Test: `tests/test_audio.py` (append)

**Interfaces:**
- Consumes: `config.SAMPLE_RATE`
- Produces: `audio.concat_wav(blobs: list[bytes], sample_rate: int = config.SAMPLE_RATE) -> bytes`

Takes the audio blobs returned by the speech API in order and returns one playable WAV file. The API returns LINEAR16 with a RIFF header, but the fallback for headerless raw PCM costs three lines and removes a whole class of silent corruption.

- [ ] **Step 1: Write the failing test**

Append to `tests/test_audio.py`:

```python
import io
import wave


def make_wav(seconds: float, sample_rate: int = 24000, value: int = 0) -> bytes:
    frames = int(seconds * sample_rate)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(sample_rate)
        writer.writeframes(value.to_bytes(2, "little", signed=True) * frames)
    return buffer.getvalue()


def read_wav(blob: bytes):
    with wave.open(io.BytesIO(blob), "rb") as reader:
        return reader.getparams(), reader.readframes(reader.getnframes())


def test_concatenated_duration_is_the_sum_of_the_parts():
    combined = audio.concat_wav([make_wav(1.0), make_wav(0.5), make_wav(0.25)])
    params, _ = read_wav(combined)
    assert params.nframes == 24000 + 12000 + 6000


def test_format_is_preserved():
    combined = audio.concat_wav([make_wav(0.1), make_wav(0.1)])
    params, _ = read_wav(combined)
    assert params.nchannels == 1
    assert params.sampwidth == 2
    assert params.framerate == 24000


def test_audio_content_is_kept_in_the_order_given():
    combined = audio.concat_wav([make_wav(0.01, value=1), make_wav(0.01, value=2)])
    _, frames = read_wav(combined)
    half = len(frames) // 2
    assert set(frames[:half]) == {1, 0}
    assert set(frames[half:]) == {2, 0}


def test_headerless_raw_pcm_is_accepted():
    raw = (7).to_bytes(2, "little", signed=True) * 100
    combined = audio.concat_wav([make_wav(0.01), raw])
    params, _ = read_wav(combined)
    assert params.nframes == 240 + 100


def test_single_blob_round_trips():
    original = make_wav(0.3)
    params, frames = read_wav(audio.concat_wav([original]))
    assert params.nframes == 7200
    assert len(frames) == 14400
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_audio.py -k concat -v`
Expected: FAIL with `AttributeError: module 'backend.audio' has no attribute 'concat_wav'`.

- [ ] **Step 3: Append the implementation to `backend/audio.py`**

Add these imports at the top of the file, next to `import re`:

```python
import io
import wave
```

Append at the end of the file:

```python
def concat_wav(blobs: list[bytes], sample_rate: int = config.SAMPLE_RATE) -> bytes:
    """Join speech chunks into one WAV file.

    All chunks come back in an identical format (24 kHz, mono, 16-bit), so
    joining raw frames under a single header is enough — no pydub, no ffmpeg.
    pydub is not an option anyway: it imports the stdlib audioop module, which
    was removed in Python 3.13.
    """
    frames: list[bytes] = []
    params = None
    for blob in blobs:
        try:
            with wave.open(io.BytesIO(blob), "rb") as reader:
                if params is None:
                    params = reader.getparams()
                frames.append(reader.readframes(reader.getnframes()))
        except (wave.Error, EOFError):
            # No RIFF header — treat the payload as raw PCM.
            frames.append(blob)

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        if params is not None:
            writer.setnchannels(params.nchannels)
            writer.setsampwidth(params.sampwidth)
            writer.setframerate(params.framerate)
        else:
            writer.setnchannels(1)
            writer.setsampwidth(2)
            writer.setframerate(sample_rate)
        writer.writeframes(b"".join(frames))
    return buffer.getvalue()
```

- [ ] **Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_audio.py -v`
Expected: PASS, 13 tests.

- [ ] **Step 5: Commit**

```bash
git add backend/audio.py tests/test_audio.py
git commit -m "feat: WAV concatenation via the stdlib wave module"
```

---

### Task 4: Two-key disk cache

**Files:**
- Create: `backend/cache.py`
- Test: `tests/test_cache.py`

**Interfaces:**
- Consumes: `config.CACHE_DIR`
- Produces:
  - `cache.text_key(url: str) -> str` — `sha256(url)[:16]`
  - `cache.audio_key(url: str, voice: str) -> str` — `sha256(url + "|" + voice)[:16]`
  - `cache.read_text(key: str) -> str | None`
  - `cache.write_text(key: str, text: str) -> None`
  - `cache.audio_path(key: str) -> pathlib.Path`
  - `cache.write_audio(key: str, data: bytes) -> None`
  - `cache.has_audio(key: str) -> bool`
  - `cache.is_valid_key(key: str) -> bool` — guards `/audio/{audio_id}` against path traversal

The two keys are what make the voice toggle work: the German text does not depend on the voice, the audio does. Keyed by URL alone, switching voices would return the other voice's file and the toggle would look broken.

- [ ] **Step 1: Write the failing test**

Create `tests/test_cache.py`:

```python
import pytest

from backend import cache


@pytest.fixture(autouse=True)
def temporary_cache_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(cache.config, "CACHE_DIR", tmp_path)
    return tmp_path


def test_text_key_ignores_the_voice():
    assert cache.text_key("https://example.com/a") == cache.text_key("https://example.com/a")
    assert cache.text_key("https://example.com/a") != cache.text_key("https://example.com/b")


def test_audio_key_depends_on_the_voice():
    url = "https://example.com/a"
    assert cache.audio_key(url, "Iapetus") != cache.audio_key(url, "Umbriel")


def test_keys_are_sixteen_hex_characters():
    key = cache.audio_key("https://example.com/a", "Iapetus")
    assert len(key) == 16
    assert cache.is_valid_key(key)


def test_text_round_trips():
    key = cache.text_key("https://example.com/a")
    assert cache.read_text(key) is None
    cache.write_text(key, "Ein Text mit Umlauten: äöüß")
    assert cache.read_text(key) == "Ein Text mit Umlauten: äöüß"


def test_audio_round_trips(temporary_cache_dir):
    key = cache.audio_key("https://example.com/a", "Iapetus")
    assert not cache.has_audio(key)
    cache.write_audio(key, b"RIFFfake")
    assert cache.has_audio(key)
    assert cache.audio_path(key).read_bytes() == b"RIFFfake"


def test_path_traversal_attempts_are_rejected():
    assert not cache.is_valid_key("../../etc/passwd")
    assert not cache.is_valid_key("abc")
    assert not cache.is_valid_key("g" * 16)
    assert not cache.is_valid_key("")
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_cache.py -v`
Expected: FAIL with `ImportError: cannot import name 'cache' from 'backend'`.

- [ ] **Step 3: Write `backend/cache.py`**

```python
"""Disk cache for finished work, checked before every API call.

Two keys, deliberately: the German text does not depend on the voice, the
audio does. Keyed by URL alone, switching voices would hand back the other
voice's file.

No expiry, no management UI — deleting the folder is enough.
"""

import hashlib
import re
from pathlib import Path

from backend import config

_KEY_PATTERN = re.compile(r"^[0-9a-f]{16}$")


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:16]


def text_key(url: str) -> str:
    return _digest(url)


def audio_key(url: str, voice: str) -> str:
    return _digest(f"{url}|{voice}")


def is_valid_key(key: str) -> bool:
    """Reject anything that is not one of our own keys.

    The audio key arrives from the browser as a URL path segment, so this is
    what stops `../../etc/passwd` from becoming a file read.
    """
    return bool(_KEY_PATTERN.match(key))


def _directory() -> Path:
    config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return config.CACHE_DIR


def text_path(key: str) -> Path:
    return _directory() / f"{key}.txt"


def audio_path(key: str) -> Path:
    return _directory() / f"{key}.wav"


def read_text(key: str) -> str | None:
    path = text_path(key)
    return path.read_text(encoding="utf-8") if path.exists() else None


def write_text(key: str, text: str) -> None:
    text_path(key).write_text(text, encoding="utf-8")


def has_audio(key: str) -> bool:
    return audio_path(key).exists()


def write_audio(key: str, data: bytes) -> None:
    audio_path(key).write_bytes(data)
```

- [ ] **Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_cache.py -v`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add backend/cache.py tests/test_cache.py
git commit -m "feat: two-key disk cache for text and audio"
```

---

### Task 5: Step A — fetch and rewrite the article

**Files:**
- Create: `backend/content_agent.py`
- Test: `tests/test_content_agent.py`

**Interfaces:**
- Consumes: `config.genai_client()`, `config.TEXT_MODEL`, `config.MAX_OUTPUT_TOKENS`, `errors.PipelineError`, `errors.RETRIEVAL_FAILED`, `errors.wrap_google_error`
- Produces:
  - `content_agent.SYSTEM_INSTRUCTION: str`
  - `content_agent.fetch_narration(url: str, client=None) -> str` — raises `PipelineError`
  - `content_agent.extract_narration(response) -> str` — the validation gate, tested directly

**This task implements the most important rule in the system.** Two runs against the same dead URL produced, respectively, an honest admission of failure and 4,566 characters of fluent invented narration with fabricated names and quotes. The text cannot tell you which one you got. Only the status field can.

- [ ] **Step 1: Write the failing test**

Create `tests/test_content_agent.py`:

```python
import types

import pytest

from backend import content_agent, errors


def fake_response(
    text="Willkommen zu dieser Folge.",
    retrieval_status="URL_RETRIEVAL_STATUS_SUCCESS",
    finish_reason="STOP",
    with_metadata=True,
):
    """Mimic the nested shape of a google-genai response."""
    url_metadata = types.SimpleNamespace(
        url_retrieval_status=types.SimpleNamespace(name=retrieval_status)
    )
    candidate = types.SimpleNamespace(
        finish_reason=types.SimpleNamespace(name=finish_reason),
        url_context_metadata=(
            types.SimpleNamespace(url_metadata=[url_metadata]) if with_metadata else None
        ),
    )
    return types.SimpleNamespace(candidates=[candidate], text=text)


def test_successful_retrieval_returns_the_narration():
    assert content_agent.extract_narration(fake_response()) == "Willkommen zu dieser Folge."


def test_failed_retrieval_aborts_even_though_the_text_looks_perfect():
    # The exact failure mode this system exists to prevent: fluent invented
    # narration that reads as a real article.
    response = fake_response(
        text="Der Bericht von Dr. Anna Weber zeigt einen Anstieg um 42 Prozent.",
        retrieval_status="URL_RETRIEVAL_STATUS_ERROR",
    )
    with pytest.raises(errors.PipelineError) as excinfo:
        content_agent.extract_narration(response)
    assert str(excinfo.value) == errors.RETRIEVAL_FAILED


def test_paywalled_url_aborts():
    response = fake_response(retrieval_status="URL_RETRIEVAL_STATUS_PAYWALL")
    with pytest.raises(errors.PipelineError):
        content_agent.extract_narration(response)


def test_missing_metadata_aborts_because_the_tool_was_never_used():
    with pytest.raises(errors.PipelineError):
        content_agent.extract_narration(fake_response(with_metadata=False))


def test_truncated_output_aborts():
    response = fake_response(finish_reason="MAX_TOKENS")
    with pytest.raises(errors.PipelineError):
        content_agent.extract_narration(response)


def test_empty_text_aborts():
    with pytest.raises(errors.PipelineError):
        content_agent.extract_narration(fake_response(text="  "))


def test_plain_string_enum_values_are_handled():
    response = fake_response()
    response.candidates[0].finish_reason = "FinishReason.STOP"
    response.candidates[0].url_context_metadata.url_metadata[0].url_retrieval_status = (
        "UrlRetrievalStatus.URL_RETRIEVAL_STATUS_SUCCESS"
    )
    assert content_agent.extract_narration(response) == "Willkommen zu dieser Folge."


def test_fetch_narration_passes_the_url_and_enables_the_url_tool():
    captured = {}

    class FakeModels:
        def generate_content(self, **kwargs):
            captured.update(kwargs)
            return fake_response()

    client = types.SimpleNamespace(models=FakeModels())
    result = content_agent.fetch_narration("https://example.com/article", client=client)

    assert result == "Willkommen zu dieser Folge."
    assert captured["contents"] == "https://example.com/article"
    assert captured["config"]["tools"] == [{"url_context": {}}]
    assert captured["config"]["max_output_tokens"] == 30000
    assert "German" in captured["config"]["system_instruction"]


def test_expired_credentials_produce_the_actionable_message():
    class FailingModels:
        def generate_content(self, **kwargs):
            raise RuntimeError("401 UNAUTHENTICATED: Reauthentication is needed")

    client = types.SimpleNamespace(models=FailingModels())
    with pytest.raises(errors.PipelineError) as excinfo:
        content_agent.fetch_narration("https://example.com/a", client=client)
    assert str(excinfo.value) == errors.AUTH_EXPIRED


def test_system_instruction_forbids_summarising():
    assert "Do NOT summarize" in content_agent.SYSTEM_INSTRUCTION
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_content_agent.py -v`
Expected: FAIL with `ImportError: cannot import name 'content_agent' from 'backend'`.

- [ ] **Step 3: Write `backend/content_agent.py`**

The system instruction is copied verbatim from Appendix A of the design document — do not paraphrase it.

```python
"""Step A: retrieve an article and rewrite it as German narration.

A single call to gemini-3.6-flash with the URL-context tool. Not a two-pass
extract-then-rewrite: two passes would be more faithful but cost twice as
much, and fidelity was sufficient on the articles tested. The character count
is logged so any drift toward summarising becomes visible instead of silent.
"""

import logging

from backend import config, errors

logger = logging.getLogger(__name__)

SYSTEM_INSTRUCTION = """You are a narration writer preparing web articles to be read aloud as a spoken
podcast segment, in German.

You will be given a URL. Use the URL context tool to retrieve the article's
content before writing anything.

Your task:

1. Rewrite the article's content as natural, flowing spoken narration in German
   — written to be read aloud, like a podcast narrator would deliver it.

2. Do NOT summarize or shorten the substantive content. Preserve all important
   facts, figures, direct quotes, names, numbers, and nuanced claims from the
   source. You may drop structural elements that don't translate to speech —
   tables, bullet lists, image captions, navigation text, ads, footnotes,
   cookie notices, related-article boilerplate — but if a table or list
   contains information necessary to understand the article, describe that
   information in flowing prose instead of dropping it.

3. Begin with a short two-to-three sentence spoken introduction in German that
   briefly states what the piece is about — like a podcast host's cold open —
   before continuing into the full narration.

4. Write entirely in German, regardless of the source article's language.

5. Style: natural spoken language, varied sentence length, smooth transitions
   between topics/paragraphs, no headers, no bullet points, no markdown
   formatting, no parenthetical asides that don't work when spoken aloud.

6. Do not add your own commentary, opinions, or meta-remarks beyond what's
   needed for narration flow. Stay faithful to the source content.

7. Output ONLY the final German narration text. No preamble, no explanation, no
   markdown formatting, no quotation marks around the whole text."""

_SUCCESS = "URL_RETRIEVAL_STATUS_SUCCESS"


def _enum_name(value) -> str:
    """Read an enum's name whether the SDK hands back an enum or a string."""
    name = getattr(value, "name", None) or str(value)
    return name.rsplit(".", 1)[-1]


def extract_narration(response) -> str:
    """Validate the response and return the narration, or raise PipelineError.

    THE CRITICAL CHECK: whether retrieval succeeded is not detectable from the
    generated text. On failure the model may return fluent, entirely invented
    narration with fabricated names and quotes. Only the status field decides.
    """
    candidate = response.candidates[0]

    metadata = getattr(candidate, "url_context_metadata", None)
    entries = getattr(metadata, "url_metadata", None) if metadata else None
    if not entries:
        logger.warning("No url_context_metadata — the URL tool was never used")
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    statuses = [_enum_name(entry.url_retrieval_status) for entry in entries]
    if any(status != _SUCCESS for status in statuses):
        logger.warning("URL retrieval failed: %s", statuses)
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    finish_reason = _enum_name(candidate.finish_reason)
    if finish_reason != "STOP":
        # MAX_TOKENS means the text ends mid-sentence.
        logger.warning("Generation did not finish cleanly: %s", finish_reason)
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    text = (response.text or "").strip()
    if not text:
        logger.warning("Retrieval reported success but the response was empty")
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    logger.info("Narration generated: %d characters", len(text))
    return text


def fetch_narration(url: str, client=None) -> str:
    """Retrieve the article at `url` and return German narration text."""
    client = client or config.genai_client()
    try:
        response = client.models.generate_content(
            model=config.TEXT_MODEL,
            contents=url,
            config={
                "system_instruction": SYSTEM_INSTRUCTION,
                "tools": [{"url_context": {}}],
                "max_output_tokens": config.MAX_OUTPUT_TOKENS,
            },
        )
    except Exception as exc:
        raise errors.wrap_google_error(exc, errors.RETRIEVAL_FAILED) from exc
    return extract_narration(response)
```

- [ ] **Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_content_agent.py -v`
Expected: PASS, 10 tests.

- [ ] **Step 5: Smoke-test against the real API**

This is the first real Google call. Verifying now means a wrong model name or SDK shape surfaces here rather than three tasks later.

Run:

```bash
uv run python -c "
import logging; logging.basicConfig(level=logging.INFO)
from backend import content_agent
text = content_agent.fetch_narration('https://en.wikipedia.org/wiki/Podcast')
print(len(text), 'characters'); print(text[:400])
"
```

Expected: several thousand characters of German prose, and a log line reporting the character count.

If this raises `Google credentials expired`, run `gcloud auth application-default login` and retry — that is the intended behaviour, not a bug.

- [ ] **Step 6: Verify the guard fires on a dead URL**

Run:

```bash
uv run python -c "
import logging; logging.basicConfig(level=logging.INFO)
from backend import content_agent
try:
    content_agent.fetch_narration('https://example.com/this-page-does-not-exist-99999')
    print('BUG: no error raised')
except Exception as e:
    print('correctly aborted:', e)
"
```

Expected: `correctly aborted: Could not retrieve content from this URL.` — **not** a block of invented German text. If invented text comes back instead, the status check is reading the wrong field; fix it before continuing.

- [ ] **Step 7: Commit**

```bash
git add backend/content_agent.py tests/test_content_agent.py
git commit -m "feat: Step A, article retrieval with strict URL-retrieval validation"
```

---

### Task 6: Step B — concurrent speech synthesis

**Files:**
- Create: `backend/tts_agent.py`
- Test: `tests/test_tts_agent.py`

**Interfaces:**
- Consumes: `config.TTS_ENDPOINT`, `config.TTS_MODEL`, `config.STYLE_PROMPT`, `config.LANGUAGE_CODE`, `config.SAMPLE_RATE`, `config.TTS_CONCURRENCY`, `config.PROJECT`, `errors.*`
- Produces:
  - `tts_agent.access_token() -> str`
  - `tts_agent.build_request(text: str, voice: str) -> dict`
  - `tts_agent.synthesize_chunk(text: str, voice: str, token: str) -> bytes`
  - `tts_agent.synthesize_all(chunks: list[str], voice: str, on_progress=None, synth=None) -> list[bytes]` — results in **original order**; `on_progress(done: int, total: int)`

**Critical:** results must be assembled in the original order regardless of arrival order. A mistake here is audible but not visible — the tests must catch it.

- [ ] **Step 1: Write the failing test**

Create `tests/test_tts_agent.py`:

```python
import base64
import threading
import time

import pytest

from backend import errors, tts_agent


def test_request_body_matches_the_verified_api_shape():
    body = tts_agent.build_request("Guten Tag.", "Iapetus")
    assert body["input"]["text"] == "Guten Tag."
    assert body["input"]["prompt"].startswith("Sprich wie ein")
    assert body["voice"] == {
        "languageCode": "de-DE",
        "name": "Iapetus",
        "modelName": "gemini-2.5-flash-tts",
    }
    assert body["audioConfig"] == {"audioEncoding": "LINEAR16", "sampleRateHertz": 24000}


def test_style_prompt_is_identical_for_every_chunk():
    first = tts_agent.build_request("Erster Teil.", "Iapetus")["input"]["prompt"]
    second = tts_agent.build_request("Zweiter Teil.", "Iapetus")["input"]["prompt"]
    assert first == second


def test_results_keep_their_original_order_despite_arrival_order():
    # Earlier chunks are made deliberately slower, so completion order is the
    # reverse of input order. Appending on completion would fail this test.
    total = 6

    def slow_synth(text, voice, token):
        index = int(text.split()[-1])
        time.sleep(0.05 * (total - index))
        return f"audio-{index}".encode()

    chunks = [f"Absatz {i}" for i in range(total)]
    result = tts_agent.synthesize_all(chunks, "Iapetus", synth=slow_synth)
    assert result == [f"audio-{i}".encode() for i in range(total)]


def test_concurrency_is_capped_at_four():
    active = 0
    peak = 0
    lock = threading.Lock()

    def counting_synth(text, voice, token):
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.05)
        with lock:
            active -= 1
        return b"audio"

    tts_agent.synthesize_all([f"Absatz {i}" for i in range(12)], "Iapetus", synth=counting_synth)
    assert peak <= 4


def test_progress_is_reported_for_every_chunk():
    seen = []
    tts_agent.synthesize_all(
        ["a", "b", "c"],
        "Iapetus",
        on_progress=lambda done, total: seen.append((done, total)),
        synth=lambda text, voice, token: b"audio",
    )
    assert sorted(seen) == [(1, 3), (2, 3), (3, 3)]


def test_a_failing_chunk_is_retried_once():
    attempts = {"count": 0}

    def flaky_synth(text, voice, token):
        attempts["count"] += 1
        if attempts["count"] == 1:
            raise RuntimeError("connection reset")
        return b"audio"

    assert tts_agent.synthesize_all(["a"], "Iapetus", synth=flaky_synth) == [b"audio"]
    assert attempts["count"] == 2


def test_failing_twice_aborts_the_whole_job_with_no_partial_audio():
    def always_failing(text, voice, token):
        raise RuntimeError("connection reset")

    with pytest.raises(errors.PipelineError) as excinfo:
        tts_agent.synthesize_all(["a", "b"], "Iapetus", synth=always_failing)
    assert str(excinfo.value) == errors.SYNTHESIS_FAILED


def test_expired_credentials_are_not_retried_and_say_what_to_run():
    attempts = {"count": 0}

    def unauthorised(text, voice, token):
        attempts["count"] += 1
        raise errors.PipelineError(errors.AUTH_EXPIRED)

    with pytest.raises(errors.PipelineError) as excinfo:
        tts_agent.synthesize_all(["a"], "Iapetus", synth=unauthorised)
    assert str(excinfo.value) == errors.AUTH_EXPIRED
    assert attempts["count"] == 1


def test_synthesize_chunk_decodes_the_base64_payload(monkeypatch):
    class FakeResponse:
        status_code = 200

        def raise_for_status(self):
            pass

        def json(self):
            return {"audioContent": base64.b64encode(b"RIFFdata").decode()}

    monkeypatch.setattr(tts_agent.requests, "post", lambda *a, **k: FakeResponse())
    assert tts_agent.synthesize_chunk("Guten Tag.", "Iapetus", "token") == b"RIFFdata"


def test_synthesize_chunk_turns_401_into_the_auth_message(monkeypatch):
    class Unauthorised:
        status_code = 401
        text = "UNAUTHENTICATED"

        def raise_for_status(self):
            raise RuntimeError("401")

        def json(self):
            return {}

    monkeypatch.setattr(tts_agent.requests, "post", lambda *a, **k: Unauthorised())
    with pytest.raises(errors.PipelineError) as excinfo:
        tts_agent.synthesize_chunk("Guten Tag.", "Iapetus", "token")
    assert str(excinfo.value) == errors.AUTH_EXPIRED
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_tts_agent.py -v`
Expected: FAIL with `ImportError: cannot import name 'tts_agent' from 'backend'`.

- [ ] **Step 3: Write `backend/tts_agent.py`**

```python
"""Step B: turn German narration chunks into speech.

Cloud Text-to-Speech v1beta1, called over plain REST. The v1beta1 endpoint is
required for `input.prompt` (the style instruction), and Gemini TTS is not
reachable through Vertex AI at all.
"""

import base64
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import google.auth
import google.auth.transport.requests
import requests

from backend import config, errors

logger = logging.getLogger(__name__)

_SCOPES = ["https://www.googleapis.com/auth/cloud-platform"]
_REQUEST_TIMEOUT = 300  # a single chunk takes roughly 90 seconds


def access_token() -> str:
    """Get a bearer token from Application Default Credentials."""
    try:
        credentials, _ = google.auth.default(scopes=_SCOPES)
        credentials.refresh(google.auth.transport.requests.Request())
        return credentials.token
    except Exception as exc:
        raise errors.wrap_google_error(exc, errors.AUTH_EXPIRED) from exc


def build_request(text: str, voice: str) -> dict:
    return {
        "input": {"prompt": config.STYLE_PROMPT, "text": text},
        "voice": {
            "languageCode": config.LANGUAGE_CODE,
            "name": voice,
            "modelName": config.TTS_MODEL,
        },
        "audioConfig": {
            "audioEncoding": "LINEAR16",
            "sampleRateHertz": config.SAMPLE_RATE,
        },
    }


def synthesize_chunk(text: str, voice: str, token: str) -> bytes:
    """Synthesize one chunk. Returns LINEAR16 audio bytes."""
    response = requests.post(
        config.TTS_ENDPOINT,
        json=build_request(text, voice),
        headers={
            "Authorization": f"Bearer {token}",
            "x-goog-user-project": config.PROJECT,
        },
        timeout=_REQUEST_TIMEOUT,
    )
    if response.status_code in (401, 403):
        raise errors.PipelineError(errors.AUTH_EXPIRED)
    response.raise_for_status()
    return base64.b64decode(response.json()["audioContent"])


def synthesize_all(
    chunks: list[str],
    voice: str,
    on_progress=None,
    synth=None,
) -> list[bytes]:
    """Synthesize all chunks concurrently, returning them in ORIGINAL order.

    Concurrency costs nothing extra — billing is by text volume, not by time —
    but the results must be placed by index, never appended on completion. A
    mistake here is audible but not visible.
    """
    synth = synth or synthesize_chunk
    if not chunks:
        return []

    token = access_token() if synth is synthesize_chunk else "test-token"
    results: list[bytes | None] = [None] * len(chunks)
    completed = 0
    lock = threading.Lock()

    def run(text: str) -> bytes:
        try:
            return synth(text, voice, token)
        except errors.PipelineError:
            raise  # auth and other permanent failures — retrying is pointless
        except Exception as exc:
            logger.warning("Chunk failed, retrying once: %s", exc)
            time.sleep(2)
            return synth(text, voice, token)

    with ThreadPoolExecutor(max_workers=config.TTS_CONCURRENCY) as pool:
        futures = {pool.submit(run, chunk): index for index, chunk in enumerate(chunks)}
        for future in futures:
            pass  # submitted; results are collected below in completion order
        for future, index in list(futures.items()):
            try:
                results[index] = future.result()
            except errors.PipelineError:
                raise
            except Exception as exc:
                logger.error("Chunk %d failed twice, aborting job", index)
                raise errors.PipelineError(errors.SYNTHESIS_FAILED) from exc
            with lock:
                completed += 1
                if on_progress:
                    on_progress(completed, len(chunks))

    return [blob for blob in results if blob is not None]
```

Wait — collecting with `future.result()` in submission order serialises progress reporting behind the first chunk. Replace the collection loop with `as_completed` so progress is reported as chunks actually finish, while results are still stored **by index**:

```python
from concurrent.futures import ThreadPoolExecutor, as_completed
```

and the collection block becomes:

```python
    with ThreadPoolExecutor(max_workers=config.TTS_CONCURRENCY) as pool:
        futures = {pool.submit(run, chunk): index for index, chunk in enumerate(chunks)}
        for future in as_completed(futures):
            index = futures[future]
            try:
                results[index] = future.result()   # placed BY INDEX, not appended
            except errors.PipelineError:
                raise
            except Exception as exc:
                logger.error("Chunk %d failed twice, aborting job", index)
                raise errors.PipelineError(errors.SYNTHESIS_FAILED) from exc
            completed += 1
            if on_progress:
                on_progress(completed, len(chunks))
```

Use this version. `as_completed` runs in the main thread, so `completed` needs no lock; drop the `lock` and the `threading` import if nothing else uses them.

- [ ] **Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_tts_agent.py -v`
Expected: PASS, 10 tests.

- [ ] **Step 5: Smoke-test one real synthesis call**

The `voice.name` / `modelName` combination is the least-certain part of the whole system. Verify it now with one cheap call.

Run:

```bash
uv run python -c "
from backend import tts_agent
blob = tts_agent.synthesize_chunk('Hallo, dies ist ein Test der Sprachausgabe.', 'Iapetus', tts_agent.access_token())
open('/tmp/tts_smoke.wav','wb').write(blob)
print(len(blob), 'bytes')
" && afplay /tmp/tts_smoke.wav
```

Expected: tens of thousands of bytes, and a German male voice speaking the sentence.

If the API rejects the voice name, try the fully-qualified form `de-DE-Chirp3-HD-Iapetus` in `config.VOICES` usage — keep the two user-facing names as `Iapetus`/`Umbriel` and map to the API name inside `build_request`. Update the test to match whatever the API actually accepts.

- [ ] **Step 6: Commit**

```bash
git add backend/tts_agent.py tests/test_tts_agent.py
git commit -m "feat: Step B, concurrent speech synthesis with order-preserving assembly"
```

---

### Task 7: Job state and the pipeline

**Files:**
- Create: `backend/jobs.py`
- Test: `tests/test_jobs.py`

**Interfaces:**
- Consumes: `content_agent.fetch_narration`, `audio.chunk_text`, `audio.concat_wav`, `tts_agent.synthesize_all`, `cache.*`, `errors.PipelineError`
- Produces:
  - `jobs.Job` dataclass: `id, state, stage, progress, text, audio_id, error`
  - `jobs.STAGES: dict[str, str]` — every user-visible status string, in one place
  - `jobs.create() -> Job`
  - `jobs.get(job_id: str) -> Job | None`
  - `jobs.start(url: str, voice: str) -> Job` — spawns the background thread
  - `jobs.run(job: Job, url: str, voice: str) -> None` — the pipeline, callable synchronously in tests
  - `jobs.snapshot(job: Job) -> dict` — the `/status` payload, omitting unset fields

`state` is exactly one of `pending`, `running`, `done`, `error`.

**Deviation from the spec (§10):** the spec lists "Fetching article…" and "Writing narration…" as two stages, but Step A is a single API call — there is no observable boundary between them. The stages are therefore *Fetching article…* → *Synthesizing, chunk N of M…* → *Done*. All strings live in `jobs.STAGES` so changing the wording (or translating it to German) is a one-line edit.

- [ ] **Step 1: Write the failing test**

Create `tests/test_jobs.py`:

```python
import pytest

from backend import cache, errors, jobs


@pytest.fixture(autouse=True)
def temporary_cache_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(cache.config, "CACHE_DIR", tmp_path)
    return tmp_path


@pytest.fixture
def stub_pipeline(monkeypatch):
    """Replace both Google calls with deterministic local stand-ins."""
    calls = {"fetch": 0, "synth": 0}

    def fake_fetch(url):
        calls["fetch"] += 1
        return "Erster Absatz.\n\nZweiter Absatz."

    def fake_synth(chunks, voice, on_progress=None):
        calls["synth"] += 1
        for index in range(len(chunks)):
            if on_progress:
                on_progress(index + 1, len(chunks))
        return [f"{voice}-{i}".encode() for i in range(len(chunks))]

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", fake_fetch)
    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", fake_synth)
    monkeypatch.setattr(jobs.audio, "concat_wav", lambda blobs: b"".join(blobs))
    return calls


def test_a_new_job_starts_pending():
    job = jobs.create()
    assert job.state == "pending"
    assert jobs.get(job.id) is job


def test_unknown_job_id_returns_none():
    assert jobs.get("does-not-exist") is None


def test_successful_run_ends_done_with_text_and_audio(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")
    assert job.state == "done"
    assert job.text == "Erster Absatz.\n\nZweiter Absatz."
    assert job.audio_id == cache.audio_key("https://example.com/a", "Iapetus")
    assert job.error is None
    assert cache.has_audio(job.audio_id)


def test_text_is_cached_and_reused_on_a_second_run(stub_pipeline):
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus")
    jobs.run(jobs.create(), "https://example.com/a", "Umbriel")
    # The text does not depend on the voice, so Step A runs only once.
    assert stub_pipeline["fetch"] == 1
    # The audio does depend on the voice, so Step B runs twice.
    assert stub_pipeline["synth"] == 2


def test_switching_voices_produces_different_audio(stub_pipeline):
    first = jobs.create()
    second = jobs.create()
    jobs.run(first, "https://example.com/a", "Iapetus")
    jobs.run(second, "https://example.com/a", "Umbriel")
    assert first.audio_id != second.audio_id
    assert cache.audio_path(first.audio_id).read_bytes() != cache.audio_path(
        second.audio_id
    ).read_bytes()


def test_a_fully_cached_run_makes_no_api_calls(stub_pipeline):
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus")
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus")
    assert stub_pipeline["fetch"] == 1
    assert stub_pipeline["synth"] == 1


def test_retrieval_failure_ends_in_error_state(monkeypatch):
    def failing_fetch(url):
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", failing_fetch)
    job = jobs.create()
    jobs.run(job, "https://example.com/dead", "Iapetus")
    assert job.state == "error"
    assert job.error == errors.RETRIEVAL_FAILED
    assert job.audio_id is None


def test_an_unexpected_crash_still_produces_a_readable_error(monkeypatch):
    monkeypatch.setattr(
        jobs.content_agent,
        "fetch_narration",
        lambda url: (_ for _ in ()).throw(ZeroDivisionError("boom")),
    )
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")
    assert job.state == "error"
    assert job.error


def test_progress_reaches_the_end(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")
    assert job.progress == 1.0
    assert job.stage == jobs.STAGES["done"]


def test_snapshot_omits_fields_that_are_not_set():
    job = jobs.create()
    payload = jobs.snapshot(job)
    assert payload["state"] == "pending"
    assert "text" not in payload
    assert "audio_id" not in payload
    assert "error" not in payload


def test_start_runs_the_job_in_the_background(stub_pipeline):
    job = jobs.start("https://example.com/a", "Iapetus")
    for _ in range(100):
        if job.state in ("done", "error"):
            break
        import time

        time.sleep(0.02)
    assert job.state == "done"
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_jobs.py -v`
Expected: FAIL with `ImportError: cannot import name 'jobs' from 'backend'`.

- [ ] **Step 3: Write `backend/jobs.py`**

```python
"""Job records and the pipeline that fills them in.

Jobs live in a dictionary in process memory and the work runs in a background
thread. For one user on a laptop, a database or a queue would be ceremony
without benefit. Finished results, by contrast, live on disk and survive a
restart.
"""

import logging
import threading
import uuid
from dataclasses import dataclass, field

from backend import audio, cache, content_agent, errors, tts_agent

logger = logging.getLogger(__name__)

# Every user-visible status string, in one place.
STAGES = {
    "fetching": "Fetching article…",
    "synthesizing": "Synthesizing, chunk {done} of {total}…",
    "done": "Done",
}

_FETCH_SHARE = 0.1  # fraction of the progress bar spent on Step A


@dataclass
class Job:
    id: str
    state: str = "pending"  # pending | running | done | error
    stage: str = ""
    progress: float = 0.0
    text: str | None = None
    audio_id: str | None = None
    error: str | None = None


_jobs: dict[str, Job] = {}
_lock = threading.Lock()


def create() -> Job:
    job = Job(id=uuid.uuid4().hex)
    with _lock:
        _jobs[job.id] = job
    return job


def get(job_id: str) -> Job | None:
    with _lock:
        return _jobs.get(job_id)


def snapshot(job: Job) -> dict:
    """The /status payload. Optional fields appear only once they are set."""
    payload = {"state": job.state, "stage": job.stage, "progress": job.progress}
    if job.text is not None:
        payload["text"] = job.text
    if job.audio_id is not None:
        payload["audio_id"] = job.audio_id
    if job.error is not None:
        payload["error"] = job.error
    return payload


def _narration(url: str) -> str:
    """Step A, with its cache checked first."""
    key = cache.text_key(url)
    cached = cache.read_text(key)
    if cached is not None:
        logger.info("Narration served from cache")
        return cached
    text = content_agent.fetch_narration(url)
    cache.write_text(key, text)
    return text


def _speech(job: Job, text: str, voice: str) -> str:
    """Step B, with its cache checked first. Returns the audio id."""
    key = cache.audio_key(url_and_voice_key := f"", voice) if False else None  # placeholder
    raise NotImplementedError


def run(job: Job, url: str, voice: str) -> None:
    """The whole pipeline. Never raises — failures land in job.error."""
    try:
        job.state = "running"
        job.stage = STAGES["fetching"]
        job.progress = 0.0

        text = _narration(url)
        job.text = text

        audio_id = cache.audio_key(url, voice)
        if not cache.has_audio(audio_id):
            chunks = audio.chunk_text(text)
            logger.info("Synthesizing %d chunk(s) with voice %s", len(chunks), voice)

            def report(done: int, total: int) -> None:
                job.stage = STAGES["synthesizing"].format(done=done, total=total)
                job.progress = _FETCH_SHARE + (1 - _FETCH_SHARE) * done / total

            job.stage = STAGES["synthesizing"].format(done=0, total=len(chunks))
            job.progress = _FETCH_SHARE
            blobs = tts_agent.synthesize_all(chunks, voice, on_progress=report)
            cache.write_audio(audio_id, audio.concat_wav(blobs))

        job.audio_id = audio_id
        job.stage = STAGES["done"]
        job.progress = 1.0
        job.state = "done"
    except errors.PipelineError as exc:
        logger.warning("Job %s failed: %s", job.id, exc)
        job.error = str(exc)
        job.state = "error"
    except Exception as exc:  # nothing may escape into the thread
        logger.exception("Job %s crashed", job.id)
        job.error = errors.SYNTHESIS_FAILED
        job.state = "error"


def start(url: str, voice: str) -> Job:
    job = create()
    threading.Thread(target=run, args=(job, url, voice), daemon=True).start()
    return job
```

Delete the `_speech` stub shown above — it is dead code left from an earlier shape; `run` does that work inline. The file should contain `create`, `get`, `snapshot`, `_narration`, `run`, and `start` only.

- [ ] **Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_jobs.py -v`
Expected: PASS, 11 tests.

- [ ] **Step 5: Run the whole suite**

Run: `uv run pytest -v`
Expected: PASS, 52 tests.

- [ ] **Step 6: Commit**

```bash
git add backend/jobs.py tests/test_jobs.py
git commit -m "feat: job state, caching pipeline and background execution"
```

---

### Task 8: The HTTP API

**Files:**
- Create: `backend/main.py`
- Test: `tests/test_api.py`

**Interfaces:**
- Consumes: `jobs.start`, `jobs.get`, `jobs.snapshot`, `cache.is_valid_key`, `cache.audio_path`, `config.VOICES`, `config.DEFAULT_VOICE`
- Produces: the FastAPI app `main.app` with `POST /process`, `GET /status/{job_id}`, `GET /audio/{audio_id}`, `GET /`

The frontend is served from the same origin as the API. This is deliberate: opening `index.html` as a `file://` URL would make the browser block requests to the local server (CORS). A single origin avoids that without any exemptions.

- [ ] **Step 1: Write the failing test**

Create `tests/test_api.py`:

```python
import pytest
from fastapi.testclient import TestClient

from backend import cache, jobs, main


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(cache.config, "CACHE_DIR", tmp_path)
    return TestClient(main.app)


@pytest.fixture
def no_background_work(monkeypatch):
    """Create the job record without running the real pipeline."""
    started = {}

    def fake_start(url, voice):
        started["url"] = url
        started["voice"] = voice
        return jobs.create()

    monkeypatch.setattr(main.jobs, "start", fake_start)
    return started


def test_process_returns_a_job_id(client, no_background_work):
    response = client.post("/process", json={"url": "https://example.com/a", "voice": "Umbriel"})
    assert response.status_code == 200
    assert response.json()["job_id"]
    assert no_background_work["voice"] == "Umbriel"


def test_voice_defaults_to_iapetus(client, no_background_work):
    client.post("/process", json={"url": "https://example.com/a"})
    assert no_background_work["voice"] == "Iapetus"


def test_unknown_voice_is_rejected_before_any_google_call(client, no_background_work):
    response = client.post("/process", json={"url": "https://example.com/a", "voice": "Zephyr"})
    assert response.status_code == 400
    assert "Iapetus" in response.json()["detail"]
    assert no_background_work == {}


def test_a_url_without_a_scheme_is_rejected(client, no_background_work):
    response = client.post("/process", json={"url": "example.com/a"})
    assert response.status_code == 400
    assert no_background_work == {}


def test_status_reports_the_job(client, no_background_work):
    job_id = client.post("/process", json={"url": "https://example.com/a"}).json()["job_id"]
    payload = client.get(f"/status/{job_id}").json()
    assert payload["state"] in ("pending", "running", "done", "error")
    assert "progress" in payload


def test_status_of_an_unknown_job_is_404(client):
    assert client.get("/status/nope").status_code == 404


def test_audio_is_served_as_wav(client, tmp_path):
    key = cache.audio_key("https://example.com/a", "Iapetus")
    cache.write_audio(key, b"RIFF0000WAVEfake")
    response = client.get(f"/audio/{key}")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    assert response.content == b"RIFF0000WAVEfake"


def test_missing_audio_is_404(client):
    assert client.get("/audio/" + "a" * 16).status_code == 404


def test_path_traversal_in_the_audio_id_is_refused(client):
    response = client.get("/audio/..%2F..%2Fetc%2Fpasswd")
    assert response.status_code in (400, 404)


def test_root_serves_the_frontend(client):
    response = client.get("/")
    assert response.status_code == 200
    assert "<audio" in response.text
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_api.py -v`
Expected: FAIL with `ImportError: cannot import name 'main' from 'backend'`.

- [ ] **Step 3: Write `backend/main.py`**

```python
"""FastAPI app: the JSON API and the frontend, served from one origin.

One origin is deliberate — opening index.html as a file:// URL would make the
browser block requests to the local server (CORS). Serving both from
localhost:8000 avoids that without any exemptions.

Polling rather than one long request, because synthesis takes one to several
minutes and a single long HTTP request can hit a browser timeout after the
cost has already been incurred.
"""

import logging
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

from backend import cache, config, jobs

logging.basicConfig(
    level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
)

FRONTEND = Path(__file__).resolve().parent.parent / "frontend" / "index.html"

app = FastAPI(title="URL to Podcast")


class ProcessRequest(BaseModel):
    url: str
    voice: str = config.DEFAULT_VOICE


@app.post("/process")
def process(request: ProcessRequest) -> dict:
    # Reject an unknown voice here rather than passing it through to Google,
    # which would answer with an error the user cannot interpret.
    if request.voice not in config.VOICES:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown voice. Choose one of: {', '.join(config.VOICES)}",
        )
    url = request.url.strip()
    if not url.startswith(("http://", "https://")):
        raise HTTPException(
            status_code=400, detail="URL must start with http:// or https://"
        )
    job = jobs.start(url, request.voice)
    return {"job_id": job.id}


@app.get("/status/{job_id}")
def status(job_id: str) -> dict:
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Unknown job")
    return jobs.snapshot(job)


@app.get("/audio/{audio_id}")
def audio_file(audio_id: str) -> FileResponse:
    if not cache.is_valid_key(audio_id):
        raise HTTPException(status_code=400, detail="Invalid audio id")
    path = cache.audio_path(audio_id)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Unknown audio id")
    return FileResponse(path, media_type="audio/wav")


@app.get("/")
def index() -> FileResponse:
    return FileResponse(FRONTEND, media_type="text/html")
```

- [ ] **Step 4: Run test to verify it fails on the frontend test only**

Run: `uv run pytest tests/test_api.py -v`
Expected: 9 PASS, 1 FAIL (`test_root_serves_the_frontend` — `frontend/index.html` does not exist yet). That file is Task 9.

- [ ] **Step 5: Commit**

```bash
git add backend/main.py tests/test_api.py
git commit -m "feat: HTTP API with voice validation and path-traversal guard"
```

---

### Task 9: Frontend

**Files:**
- Create: `frontend/index.html`
- Test: `tests/test_api.py::test_root_serves_the_frontend` (already written in Task 8)

**Interfaces:**
- Consumes: `POST /process`, `GET /status/{job_id}`, `GET /audio/{audio_id}`
- Produces: nothing other modules depend on

One file, plain JavaScript, no build step.

- [ ] **Step 1: Write `frontend/index.html`**

```html
<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>URL zu Podcast</title>
<style>
  :root { color-scheme: light dark; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    max-width: 46rem; margin: 3rem auto; padding: 0 1.25rem; line-height: 1.6;
  }
  h1 { font-size: 1.5rem; margin-bottom: 1.5rem; }
  .row { display: flex; gap: .5rem; margin-bottom: 1rem; }
  input[type=url] { flex: 1; padding: .6rem .7rem; font-size: 1rem;
    border: 1px solid #8884; border-radius: .4rem; background: transparent; color: inherit; }
  button { padding: .6rem 1.2rem; font-size: 1rem; border-radius: .4rem;
    border: 1px solid #8884; cursor: pointer; background: #8882; color: inherit; }
  button:disabled { opacity: .5; cursor: default; }
  fieldset { border: 0; padding: 0; margin: 0 0 1rem; display: flex; gap: 1rem; align-items: center; }
  #status { min-height: 1.6rem; color: #888; }
  #status.error { color: #c0392b; }
  progress { width: 100%; height: .4rem; margin: .5rem 0 1rem; }
  audio { width: 100%; margin-top: .5rem; }
  details { margin-top: 1.5rem; }
  #text { white-space: pre-wrap; margin-top: .75rem; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
  <h1>URL zu Podcast</h1>

  <div class="row">
    <input type="url" id="url" placeholder="https://…" autocomplete="off">
    <button id="start">Start</button>
  </div>

  <fieldset id="voices">
    <label><input type="radio" name="voice" value="Iapetus" checked> Iapetus</label>
    <label><input type="radio" name="voice" value="Umbriel"> Umbriel</label>
  </fieldset>

  <p id="status"></p>
  <progress id="progress" value="0" max="1" hidden></progress>

  <audio id="player" controls hidden></audio>

  <details id="transcript" hidden>
    <summary>Text zum Mitlesen</summary>
    <div id="text"></div>
  </details>

<script>
const urlInput = document.getElementById('url');
const startButton = document.getElementById('start');
const statusLine = document.getElementById('status');
const progressBar = document.getElementById('progress');
const player = document.getElementById('player');
const transcript = document.getElementById('transcript');
const textPanel = document.getElementById('text');

let pollTimer = null;

function setBusy(busy) {
  startButton.disabled = busy;
  urlInput.disabled = busy;
  document.querySelectorAll('input[name=voice]').forEach(r => r.disabled = busy);
}

function fail(message) {
  clearInterval(pollTimer);
  statusLine.textContent = message;
  statusLine.classList.add('error');
  progressBar.hidden = true;
  setBusy(false);
}

async function start() {
  const url = urlInput.value.trim();
  if (!url) return;

  clearInterval(pollTimer);
  statusLine.classList.remove('error');
  statusLine.textContent = 'Starting…';
  progressBar.hidden = false;
  progressBar.value = 0;
  player.hidden = true;
  transcript.hidden = true;
  setBusy(true);

  const voice = document.querySelector('input[name=voice]:checked').value;

  let response;
  try {
    response = await fetch('/process', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({url, voice})
    });
  } catch (e) {
    return fail('Server not reachable. Is it still running?');
  }

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    return fail(body.detail || 'Request rejected.');
  }

  const {job_id} = await response.json();
  pollTimer = setInterval(() => poll(job_id), 1000);
  poll(job_id);
}

async function poll(jobId) {
  let response;
  try {
    response = await fetch(`/status/${jobId}`);
  } catch (e) {
    return fail('Server not reachable. Is it still running?');
  }
  if (!response.ok) return fail('Job not found.');

  const job = await response.json();
  statusLine.textContent = job.stage || job.state;
  progressBar.value = job.progress || 0;

  if (job.state === 'error') return fail(job.error || 'Something went wrong.');

  if (job.state === 'done') {
    clearInterval(pollTimer);
    progressBar.hidden = true;
    setBusy(false);
    player.src = `/audio/${job.audio_id}`;
    player.hidden = false;
    textPanel.textContent = job.text || '';
    transcript.hidden = false;
  }
}

startButton.addEventListener('click', start);
urlInput.addEventListener('keydown', e => { if (e.key === 'Enter') start(); });
</script>
</body>
</html>
```

- [ ] **Step 2: Run the API tests to verify they all pass now**

Run: `uv run pytest tests/test_api.py -v`
Expected: PASS, 10 tests.

- [ ] **Step 3: Run the whole suite**

Run: `uv run pytest -v`
Expected: PASS, 62 tests.

- [ ] **Step 4: Commit**

```bash
git add frontend/index.html
git commit -m "feat: single-page frontend with polling and voice toggle"
```

---

### Task 10: End-to-end verification and README

**Files:**
- Create: `README.md`
- Test: manual end-to-end run

**Interfaces:**
- Consumes: everything
- Produces: nothing other modules depend on

- [ ] **Step 1: Start the server**

Run:

```bash
uv run uvicorn backend.main:app --port 8000 --reload
```

Expected: `Uvicorn running on http://127.0.0.1:8000`.

- [ ] **Step 2: Run a real article end to end**

Open `http://localhost:8000`, paste an English blog article of roughly five minutes' reading time, leave the voice at Iapetus, click Start.

Expected:
- the status line moves from "Fetching article…" to "Synthesizing, chunk 1 of N…" and on to "Done"
- an audio player appears and plays German narration in a calm male voice
- the collapsible panel shows the German text
- the narration covers the whole article, not a summary — spot-check that figures and names from the source appear in the text

- [ ] **Step 3: Verify the failure path**

Paste a URL that cannot be retrieved, e.g. `https://example.com/definitely-not-a-real-page-12345`.

Expected: `Could not retrieve content from this URL.` in red, and **no audio player**. If German narration is produced instead, the retrieval guard is broken — stop and fix Task 5 before anything else.

- [ ] **Step 4: Verify the voice toggle and the cache**

Run the same URL again with Umbriel selected.

Expected: noticeably faster than the first run (Step A is served from cache — check the server log for "Narration served from cache"), a different voice, and a different file in `backend/cache/`. Then switch back to Iapetus: near-instant, since both text and audio are cached.

Run:

```bash
ls -la backend/cache/
```

Expected: one `.txt` file and two `.wav` files.

- [ ] **Step 5: Verify a rejected voice**

Run:

```bash
curl -s -X POST localhost:8000/process -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com","voice":"Zephyr"}'
```

Expected: HTTP 400 with `Unknown voice. Choose one of: Iapetus, Umbriel`.

- [ ] **Step 6: Write `README.md`**

```markdown
# URL to Podcast

Paste a URL, get the article as German, podcast-style narration. Local
prototype, one user, no deployment.

## Requirements

- Python ≥ 3.13 (the machine this was built on runs 3.14)
- `uv`
- Google Cloud Application Default Credentials for project
  `go-de-internal-aherzberg`

## Run

```bash
uv sync
uv run uvicorn backend.main:app --port 8000
```

Then open <http://localhost:8000>.

## Tests

```bash
uv run pytest
```

No test makes a network call.

## When credentials expire

The GCP account is subject to a session policy, so credentials expire
regularly. The app says so explicitly; the fix is:

```bash
gcloud auth application-default login
```

## Cost

Roughly €0.08 per five-minute article — a few cents for the text step, about
$0.90 per hour of synthesized audio. Nothing is charged when idle.

## Cache

Finished work is stored in `backend/cache/`, keyed by URL (text) and by
URL + voice (audio). To clear it, delete the folder.

## How it works

1. `gemini-3.6-flash` on Vertex AI retrieves the article with the URL-context
   tool and rewrites it as German narration.
2. The text is split into chunks of at most 3,800 **bytes** (the speech API
   rejects anything over 4,000; German umlauts are two bytes each).
3. Each chunk goes to the Cloud Text-to-Speech `v1beta1` API with
   `gemini-2.5-flash-tts`. Chunks are synthesized concurrently, four at a
   time, and reassembled in their original order.
4. The WAV chunks are concatenated with the standard-library `wave` module.

If the URL cannot be retrieved, the job aborts before the speech step. This
matters more than it looks: on a failed retrieval the model will happily
produce fluent, entirely invented narration, and the text gives no sign of it.
Only the retrieval status field does.
```

- [ ] **Step 7: Commit**

```bash
git add README.md
git commit -m "docs: README with setup, costs and the retrieval-guard rationale"
```

---

## Self-Review

**Spec coverage:**

| Spec section | Covered by |
|---|---|
| §1 Goal | Tasks 8–10 |
| §2 Verified facts (models, endpoint, format, limits) | Task 1 (`config.py`), Task 6 |
| §3 Retrieval failure mode | Task 5 — three tests plus a live check in Task 10 Step 3 |
| §4 Architecture, four routes, four states | Tasks 7, 8 |
| §5 Modules | File Structure section (two documented deviations) |
| §6 Step A, checks in order, 30k tokens, single pass | Task 5 |
| §7 Chunking in bytes, request shape, parallelism, order, concatenation, retry | Tasks 2, 3, 6 |
| §8 Two voices, 400 on anything else | Tasks 1, 8 |
| §9 Two-key cache | Task 4, verified in Tasks 7 and 10 |
| §10 Frontend | Task 9 |
| §11 Three error messages | Task 1, asserted in Tasks 5, 6, 8 |
| §12 Configuration, ADC, no login flow | Task 1 |
| §13 Cost | README, Task 10 |
| §14 Out of scope | Nothing in this plan implements any of it |
| Appendix A | Task 5, verbatim |

**Placeholders:** none. Every code step contains runnable code. Task 7 Step 3 includes an explicit instruction to delete a dead stub, and Task 6 Step 3 includes an explicit correction to the collection loop — both are called out rather than left ambiguous.

**Type consistency:** `chunk_text`, `concat_wav`, `text_key`/`audio_key`/`read_text`/`write_text`/`has_audio`/`write_audio`/`audio_path`/`is_valid_key`, `fetch_narration`/`extract_narration`, `build_request`/`synthesize_chunk`/`synthesize_all`/`access_token`, `create`/`get`/`start`/`run`/`snapshot`/`STAGES` — each is named identically where it is defined and where it is used. `synth(text, voice, token)` has the same three-argument signature in `synthesize_chunk`, in `synthesize_all`'s default, and in every test stub.

**Open question for the user (does not block implementation):** the status strings and error messages are taken verbatim from the spec, which writes them in English even though the narration itself is German. They all live in `jobs.STAGES` and `errors.py`, so translating them is a two-file, one-minute change.
