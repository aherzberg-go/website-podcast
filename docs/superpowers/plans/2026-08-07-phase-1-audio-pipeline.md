# Phase 1: Audio Pipeline & Storage Foundation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Store finished episodes as MP3 with a metadata record beside them, make an interrupted synthesis resumable, and put every storage access behind one module — without changing anything the browser sees.

**Architecture:** Chunks still come back from Cloud TTS as LINEAR16 and are still concatenated with the stdlib `wave` module, because PCM is the only form whose exact duration is readable without decoding — and chunk durations become chapter timestamps in Phase 3. The concatenated WAV is then encoded once to MP3 by an `ffmpeg` subprocess over pipes (no temp files, no Python audio library). Two new modules split the storage responsibility along the seam a later Cloud Storage + Firestore move runs along: `cache.py` keeps regenerable scratch (narration text, per-chunk audio), `store.py` keeps finished deliverables (the MP3 and its metadata record).

**Tech Stack:** Python 3.14, stdlib `wave` / `array` / `subprocess` / `json` / `dataclasses`, `ffmpeg` 8.x as an external binary, pytest. No new Python dependencies.

## Global Constraints

- **Python ≥ 3.13.** Target machine runs 3.14.6.
- **`pydub` is forbidden.** It imports the stdlib `audioop` module, removed in Python 3.13.
- **`ffmpeg` is now a required external binary.** This reverses the previous "ffmpeg is not needed" constraint. Installed here at `/opt/homebrew/bin/ffmpeg` (8.1.2); one `apt-get install ffmpeg` line in a container. `pydub` remains forbidden regardless.
- **No new Python dependencies.** Everything in this phase is stdlib plus a subprocess.
- **The existing frontend must keep working untouched.** `frontend/index.html` is not edited in this phase. It requests `/audio/{audio_id}` and must keep receiving playable audio.
- **Tests must not touch the network.** Every module in this phase is pure, filesystem-only, or subprocess-only. `ffmpeg` is a local binary, not a network call.
- Audio from Cloud TTS is LINEAR16, 24,000 Hz, mono, 16-bit.
- Stored audio is MP3, constant bitrate 64 kbps, mono, 24,000 Hz.
- Allowed voices: exactly `"Iapetus"` and `"Umbriel"`.
- Existing user-facing error strings are unchanged and shown verbatim:
  - `Could not retrieve content from this URL.`
  - `Google credentials expired. Please run: gcloud auth application-default login`
  - `Speech synthesis failed. Please try again.`
- One new user-facing error string, shown verbatim:
  - `ffmpeg is not installed. Please run: brew install ffmpeg`
- No partial audio ever reaches the user. A chunk that fails all retry attempts aborts the whole job.
- Existing cache contents are discarded, not migrated (confirmed with the user). Old entries carry no metadata and their source URLs are unrecoverable from a hash.

## File Structure

```
backend/
├── config.py        MODIFY  + MP3_BITRATE, WAVEFORM_BUCKETS, DEFAULT_LANGUAGE, CHUNK_DIR
├── errors.py        MODIFY  + FFMPEG_MISSING, + TransientError
├── pricing.py       CREATE  cost model — pure arithmetic, one place for every rate
├── encode.py        CREATE  WAV measurement (duration, peaks) + MP3 encoding
├── cache.py         MODIFY  keys gain language; per-chunk audio scratch cache
├── store.py         CREATE  finished episodes: MP3 bytes + Episode metadata record
├── tts_agent.py     MODIFY  exponential backoff w/ 429 handling; per-chunk cache
├── jobs.py          MODIFY  wire encode + store into the pipeline
└── main.py          MODIFY  serve audio/mpeg from store

tests/
├── test_pricing.py  CREATE
├── test_encode.py   CREATE
├── test_store.py    CREATE
├── test_cache.py    MODIFY
├── test_tts_agent.py MODIFY
├── test_jobs.py     MODIFY
└── test_api.py      MODIFY
```

Responsibility split, stated once because it is the decision this phase exists to lock in:

- **`cache.py`** — regenerable intermediate work that never has to outlive a job: narration text, per-chunk audio. On Cloud Run this is ephemeral scratch, which is correct.
- **`store.py`** — finished deliverables that must survive: the episode MP3 and its metadata record. This is the only module Phase 9 reimplements against GCS + Firestore.

---

### Task 1: Cost model

**Files:**
- Create: `backend/pricing.py`
- Test: `tests/test_pricing.py`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `estimate_seconds(words: int) -> float`
  - `synthesis_cost_eur(seconds: float, chars: int) -> float`
  - `narration_cost_eur(narration_chars: int) -> float`
  - `estimated_total_eur(words: int, chars: int) -> float`
  - `actual_total_eur(seconds: float, chars: int) -> float`

- [ ] **Step 1: Write the failing tests**

Create `tests/test_pricing.py`:

```python
from backend import pricing


def test_calibrated_rate_gives_one_minute_for_a_minute_of_words():
    assert pricing.estimate_seconds(135) == 60.0


def test_estimate_scales_linearly():
    assert pricing.estimate_seconds(270) == 2 * pricing.estimate_seconds(135)


def test_no_words_is_no_audio():
    assert pricing.estimate_seconds(0) == 0.0


def test_one_hour_of_audio_costs_about_eighty_cents():
    # 3600 s * 25 tokens/s = 90,000 tokens at 8.778 EUR/1M.
    # Cross-checks against the project's independent "~$0.90 per hour" note.
    cost = pricing.synthesis_cost_eur(3600.0, chars=0)
    assert 0.75 < cost < 0.85


def test_synthesis_cost_is_dominated_by_audio_not_text():
    audio_only = pricing.synthesis_cost_eur(600.0, chars=0)
    with_text = pricing.synthesis_cost_eur(600.0, chars=20_000)
    assert with_text > audio_only
    assert (with_text - audio_only) / with_text < 0.05


def test_a_typical_episode_lands_in_a_plausible_band():
    # A real cached episode: 16,299 characters, 2,043 words, 988 s of audio.
    total = pricing.actual_total_eur(seconds=988.0, chars=16_299)
    assert 0.15 < total < 0.45


def test_estimate_agrees_with_actual_when_the_guess_is_right():
    words, chars = 2_043, 16_299
    seconds = pricing.estimate_seconds(words)
    assert pricing.estimated_total_eur(words, chars) == pricing.actual_total_eur(
        seconds, chars
    )


def test_long_articles_cost_more_than_short_ones():
    assert pricing.estimated_total_eur(4_000, 32_000) > pricing.estimated_total_eur(
        2_000, 16_000
    )


def test_the_text_step_is_a_real_but_minority_share():
    total = pricing.actual_total_eur(seconds=988.0, chars=16_299)
    text = pricing.narration_cost_eur(16_299)
    assert 0.05 < text / total < 0.40
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_pricing.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'backend.pricing'`

- [ ] **Step 3: Write the implementation**

Create `backend/pricing.py`:

```python
"""The cost model. Pure arithmetic — no I/O, no network, no clock.

Not one rate in this module has been checked against a real invoice. They live
together so that a single correction fixes every euro figure the UI shows.
"""

# Calibrated on 2026-08-07 from the six episodes then in backend/cache: four of
# five text/audio pairs clustered at 61 ms per character, i.e. ~135 words per
# minute for this style prompt and these voices.
WORDS_PER_MINUTE = 135.0

# Google bills Gemini audio at 25 tokens per second. That figure is documented
# for Live Translate rather than for gemini-2.5-flash-tts specifically, but it
# reproduces this project's independent "~$0.90 per hour" measurement to within
# 5%, so it is very probably the right constant for both.
AUDIO_TOKENS_PER_SECOND = 25.0

# Rough tokens-per-character for German prose. Only ever applied to text terms,
# which are a small minority of the total, so precision here does not matter.
CHARS_PER_TOKEN = 4.0

# Cloud Text-to-Speech, gemini-2.5-flash-tts, EUR per 1M tokens.
TTS_OUTPUT_EUR_PER_1M = 8.778
TTS_INPUT_EUR_PER_1M = 0.4389

# The content model, USD per 1M tokens, for <= 200,000 input tokens.
# TWO CAVEATS, both worth resolving before trusting a total:
#   1. This rate is documented for regional endpoints, but config.LOCATION
#      defaults to "global".
#   2. It is the 3.5 Flash rate, while config.TEXT_MODEL is gemini-3.6-flash.
TEXT_INPUT_USD_PER_1M = 1.65
TEXT_OUTPUT_USD_PER_1M = 9.00

USD_TO_EUR = 0.86

# The article's own length is never visible to us: url_context fetches the page
# inside Google and we only ever see the narration. Since the content agent is
# instructed not to summarise, assuming the article is about as long as the
# narration is the best estimate available.
ARTICLE_CHARS_PER_NARRATION_CHAR = 1.0


def estimate_seconds(words: int) -> float:
    """Predicted audio length for a narration of `words` words."""
    return words / WORDS_PER_MINUTE * 60.0


def _tokens(chars: float) -> float:
    return chars / CHARS_PER_TOKEN


def synthesis_cost_eur(seconds: float, chars: int) -> float:
    """The speech step. Audio output dominates; text input is rounding error."""
    audio_out = seconds * AUDIO_TOKENS_PER_SECOND * TTS_OUTPUT_EUR_PER_1M / 1e6
    text_in = _tokens(chars) * TTS_INPUT_EUR_PER_1M / 1e6
    return audio_out + text_in


def narration_cost_eur(narration_chars: int) -> float:
    """The content step, converted to EUR."""
    article_chars = narration_chars * ARTICLE_CHARS_PER_NARRATION_CHAR
    text_in = _tokens(article_chars) * TEXT_INPUT_USD_PER_1M / 1e6
    text_out = _tokens(narration_chars) * TEXT_OUTPUT_USD_PER_1M / 1e6
    return (text_in + text_out) * USD_TO_EUR


def estimated_total_eur(words: int, chars: int) -> float:
    """What an episode will cost. Known as soon as the narration exists."""
    return narration_cost_eur(chars) + synthesis_cost_eur(
        estimate_seconds(words), chars
    )


def actual_total_eur(seconds: float, chars: int) -> float:
    """What an episode did cost, using the measured audio length."""
    return narration_cost_eur(chars) + synthesis_cost_eur(seconds, chars)
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run pytest tests/test_pricing.py -v`
Expected: PASS, 9 tests

- [ ] **Step 5: Commit**

```bash
git add backend/pricing.py tests/test_pricing.py
git commit -m "feat: cost model with calibrated words-per-minute and token rates"
```

---

### Task 2: WAV measurement and MP3 encoding

**Files:**
- Create: `backend/encode.py`
- Modify: `backend/config.py`, `backend/errors.py`
- Test: `tests/test_encode.py`

**Interfaces:**
- Consumes: `config.SAMPLE_RATE` (existing).
- Produces:
  - `encode.duration_seconds(wav_bytes: bytes) -> float`
  - `encode.blob_seconds(blob: bytes) -> float` — tolerates raw PCM as well as WAV
  - `encode.peaks(wav_bytes: bytes, buckets: int = config.WAVEFORM_BUCKETS) -> list[int]` — values 0–100
  - `encode.to_mp3(wav_bytes: bytes) -> bytes`
  - `config.MP3_BITRATE = "64k"`, `config.WAVEFORM_BUCKETS = 64`
  - `errors.FFMPEG_MISSING`

- [ ] **Step 1: Write the failing tests**

Create `tests/test_encode.py`:

```python
import io
import math
import wave

import pytest

from backend import config, encode, errors


def make_wav(seconds: float, amplitude: int = 12_000) -> bytes:
    """A sine tone as a LINEAR16 mono WAV, matching what Cloud TTS returns."""
    frames = int(config.SAMPLE_RATE * seconds)
    samples = bytearray()
    for i in range(frames):
        value = int(amplitude * math.sin(2 * math.pi * 220 * i / config.SAMPLE_RATE))
        samples += value.to_bytes(2, "little", signed=True)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(config.SAMPLE_RATE)
        writer.writeframes(bytes(samples))
    return buffer.getvalue()


def test_duration_is_read_from_the_header():
    assert encode.duration_seconds(make_wav(2.0)) == pytest.approx(2.0, abs=0.01)


def test_blob_seconds_accepts_a_wav():
    assert encode.blob_seconds(make_wav(1.5)) == pytest.approx(1.5, abs=0.01)


def test_blob_seconds_falls_back_to_raw_pcm():
    # Cloud TTS occasionally returns headerless PCM; concat_wav already
    # tolerates that, so measurement must too.
    raw = b"\x00\x00" * config.SAMPLE_RATE  # one second of silence
    assert encode.blob_seconds(raw) == pytest.approx(1.0, abs=0.01)


def test_peaks_returns_the_requested_number_of_bars():
    assert len(encode.peaks(make_wav(3.0), buckets=32)) == 32


def test_peaks_are_in_the_zero_to_hundred_range():
    assert all(0 <= p <= 100 for p in encode.peaks(make_wav(3.0)))


def test_peaks_of_a_constant_tone_are_flat_not_random():
    # A steady tone has no dynamics, so the min-max stretch has nothing to
    # stretch. It must degrade to a flat mid-height bar, never divide by zero.
    assert encode.peaks(make_wav(2.0), buckets=8) == [50] * 8


def test_peaks_stretch_a_quiet_passage_to_the_bottom_of_the_range():
    loud = make_wav(1.0, amplitude=20_000)
    quiet = make_wav(1.0, amplitude=2_000)
    combined = _join(loud, quiet)
    values = encode.peaks(combined, buckets=8)
    assert min(values) == 0
    assert max(values) == 100
    assert values[0] > values[-1]


def test_peaks_of_empty_audio_is_empty():
    assert encode.peaks(make_wav(0.0), buckets=8) == []


def test_mp3_is_much_smaller_than_the_wav():
    wav = make_wav(5.0)
    mp3 = encode.to_mp3(wav)
    assert len(mp3) < len(wav) / 3


def test_mp3_starts_with_a_valid_header():
    mp3 = encode.to_mp3(make_wav(2.0))
    assert mp3[:3] == b"ID3" or mp3[0] == 0xFF


def test_missing_ffmpeg_names_the_fix(monkeypatch):
    def boom(*args, **kwargs):
        raise FileNotFoundError("ffmpeg")

    monkeypatch.setattr(encode.subprocess, "run", boom)
    with pytest.raises(errors.PipelineError) as caught:
        encode.to_mp3(make_wav(1.0))
    assert str(caught.value) == errors.FFMPEG_MISSING


def test_encoder_failure_becomes_a_user_facing_error(monkeypatch):
    class Failed:
        returncode = 1
        stdout = b""
        stderr = b"some libmp3lame complaint"

    monkeypatch.setattr(encode.subprocess, "run", lambda *a, **k: Failed())
    with pytest.raises(errors.PipelineError) as caught:
        encode.to_mp3(make_wav(1.0))
    assert str(caught.value) == errors.SYNTHESIS_FAILED


def _join(first: bytes, second: bytes) -> bytes:
    """Concatenate two WAVs — the same operation audio.concat_wav performs."""
    from backend import audio

    return audio.concat_wav([first, second])
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_encode.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'backend.encode'`

- [ ] **Step 3: Add the new config values**

In `backend/config.py`, immediately after the existing `SAMPLE_RATE = 24_000` line:

```python
# Stored audio is MP3, not WAV: a 16-minute episode drops from 45 MB to 8.0 MB
# (measured), which is the difference between a pleasant and a painful download
# on a phone. Constant bitrate keeps byte-offset seeking linear, so the player
# can seek without a Xing header.
MP3_BITRATE = "64k"

# Bars in the player's waveform.
WAVEFORM_BUCKETS = 64

# Output language. Only German until Phase 3 makes this a real choice, but the
# cache keys carry it from the start so they never have to be rewritten.
DEFAULT_LANGUAGE = "de"
```

- [ ] **Step 4: Add the new error string**

In `backend/errors.py`, after the existing `SYNTHESIS_FAILED` line:

```python
FFMPEG_MISSING = "ffmpeg is not installed. Please run: brew install ffmpeg"
```

- [ ] **Step 5: Write the implementation**

Create `backend/encode.py`:

```python
"""Measuring finished audio, and encoding it for storage.

Chunks arrive from Cloud TTS as LINEAR16 and are concatenated as WAV, because
PCM is the only form whose exact duration is readable without decoding — and
those per-chunk durations become chapter timestamps in Phase 3. The assembled
episode is then encoded once to MP3.

ffmpeg is invoked as a subprocess over pipes: no temporary files, and no Python
audio dependency. `pydub` is not an option and never will be — it imports the
stdlib `audioop` module, removed in Python 3.13.
"""

import array
import io
import logging
import math
import subprocess
import wave

from backend import config, errors

logger = logging.getLogger(__name__)

# Encoding a 16-minute episode takes about 2.5 seconds; this is a stuck-process
# guard, not a real expectation.
_ENCODE_TIMEOUT = 300

# Samples inspected per waveform bucket. Exact RMS over 24 million samples buys
# no visible accuracy in a 3px-wide bar.
_SAMPLES_PER_BUCKET = 512


def duration_seconds(wav_bytes: bytes) -> float:
    """Exact length of a WAV, read from its header."""
    with wave.open(io.BytesIO(wav_bytes), "rb") as reader:
        return reader.getnframes() / reader.getframerate()


def blob_seconds(blob: bytes, sample_rate: int = config.SAMPLE_RATE) -> float:
    """Length of one synthesized chunk, whether WAV-wrapped or raw PCM."""
    try:
        return duration_seconds(blob)
    except (wave.Error, EOFError):
        # Headerless PCM, 16-bit mono — the same fallback concat_wav makes.
        return len(blob) / 2 / sample_rate


def peaks(wav_bytes: bytes, buckets: int = config.WAVEFORM_BUCKETS) -> list[int]:
    """Bar heights 0-100 for the player's waveform.

    Loudness per bucket is RMS, then stretched from this episode's own
    quietest-to-loudest range onto 0-100. The stretch is the whole point:
    continuous narration has an almost flat envelope, so unstretched bars all
    land in a narrow band and the waveform reads as a solid block. The result
    is real data with exaggerated contrast, which is what makes it legible.
    """
    with wave.open(io.BytesIO(wav_bytes), "rb") as reader:
        samples = array.array("h")
        samples.frombytes(reader.readframes(reader.getnframes()))

    if not samples or buckets < 1:
        return []

    width = max(1, len(samples) // buckets)
    stride = max(1, width // _SAMPLES_PER_BUCKET)
    levels: list[float] = []
    for index in range(buckets):
        window = samples[index * width : (index + 1) * width : stride]
        if not window:
            window = array.array("h", [0])
        levels.append(math.sqrt(sum(s * s for s in window) / len(window)))

    low, high = min(levels), max(levels)
    if high - low < 1e-9:
        return [50] * buckets
    return [round((level - low) / (high - low) * 100) for level in levels]


def to_mp3(wav_bytes: bytes) -> bytes:
    """Encode an assembled episode to constant-bitrate mono MP3."""
    command = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "wav",
        "-i",
        "pipe:0",
        "-codec:a",
        "libmp3lame",
        "-b:a",
        config.MP3_BITRATE,
        "-ac",
        "1",
        "-ar",
        str(config.SAMPLE_RATE),
        "-f",
        "mp3",
        "pipe:1",
    ]
    try:
        result = subprocess.run(
            command, input=wav_bytes, capture_output=True, timeout=_ENCODE_TIMEOUT
        )
    except FileNotFoundError as exc:
        raise errors.PipelineError(errors.FFMPEG_MISSING) from exc
    except subprocess.TimeoutExpired as exc:
        logger.error("ffmpeg timed out after %d seconds", _ENCODE_TIMEOUT)
        raise errors.PipelineError(errors.SYNTHESIS_FAILED) from exc

    if result.returncode != 0 or not result.stdout:
        detail = result.stderr.decode("utf-8", errors="replace")[:500]
        logger.error("ffmpeg failed (rc=%s): %s", result.returncode, detail)
        raise errors.PipelineError(errors.SYNTHESIS_FAILED)

    logger.info(
        "Encoded %.1f MB of WAV to %.1f MB of MP3",
        len(wav_bytes) / 1e6,
        len(result.stdout) / 1e6,
    )
    return result.stdout
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `uv run pytest tests/test_encode.py -v`
Expected: PASS, 12 tests

- [ ] **Step 7: Run the whole suite to confirm nothing regressed**

Run: `uv run pytest -q`
Expected: all previously passing tests still pass (68 existing + 21 new)

- [ ] **Step 8: Commit**

```bash
git add backend/encode.py backend/config.py backend/errors.py tests/test_encode.py
git commit -m "feat: MP3 encoding via ffmpeg, plus duration and waveform measurement"
```

---

### Task 3: Cache keys with language, and the per-chunk scratch cache

**Files:**
- Modify: `backend/cache.py`, `backend/config.py`
- Test: `tests/test_cache.py`

**Interfaces:**
- Consumes: `config.CACHE_DIR` (existing), `config.DEFAULT_LANGUAGE` (Task 2).
- Produces:
  - `cache.digest(value: str) -> str` — 16 hex characters; public because `store.py` builds keys with it too
  - `cache.text_key(url: str, language: str) -> str`
  - `cache.chunk_key(text: str, voice: str, language: str) -> str`
  - `cache.read_chunk(key: str) -> bytes | None`
  - `cache.write_chunk(key: str, data: bytes) -> None`
  - `cache.clear_chunks() -> None`
  - `config.CHUNK_DIR`
- Removed: `cache.audio_key`, `cache.audio_path`, `cache.has_audio`, `cache.write_audio` — these move to `store.py` in Task 4. `cache.is_valid_key` stays, and `store.py` reuses it.

- [ ] **Step 1: Write the failing tests**

Replace the whole of `tests/test_cache.py` with:

```python
import pytest

from backend import cache, config


@pytest.fixture(autouse=True)
def temporary_cache(tmp_path, monkeypatch):
    """Never touch the real cache directory from a test."""
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(config, "CHUNK_DIR", tmp_path / "chunks")


def test_text_key_is_sixteen_hex_characters():
    key = cache.text_key("https://example.com/a", "de")
    assert len(key) == 16
    assert cache.is_valid_key(key)


def test_text_key_is_stable():
    assert cache.text_key("https://example.com/a", "de") == cache.text_key(
        "https://example.com/a", "de"
    )


def test_text_key_separates_languages():
    # The German and English narrations of one article are different texts and
    # must never collide.
    assert cache.text_key("https://example.com/a", "de") != cache.text_key(
        "https://example.com/a", "en"
    )


def test_text_key_separates_urls():
    assert cache.text_key("https://example.com/a", "de") != cache.text_key(
        "https://example.com/b", "de"
    )


def test_text_round_trips():
    key = cache.text_key("https://example.com/a", "de")
    assert cache.read_text(key) is None
    cache.write_text(key, "Straße mit Umlauten")
    assert cache.read_text(key) == "Straße mit Umlauten"


def test_chunk_key_is_content_addressed():
    # Keyed by the chunk's text, not its position, so re-chunking after a
    # resumed job still hits everything already paid for.
    first = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    again = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    assert first == again
    assert cache.is_valid_key(first)


def test_chunk_key_separates_voices_and_languages():
    base = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    assert base != cache.chunk_key("Ein Satz.", "Umbriel", "de")
    assert base != cache.chunk_key("Ein Satz.", "Iapetus", "en")
    assert base != cache.chunk_key("Anderer Satz.", "Iapetus", "de")


def test_chunk_round_trips():
    key = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    assert cache.read_chunk(key) is None
    cache.write_chunk(key, b"\x01\x02\x03")
    assert cache.read_chunk(key) == b"\x01\x02\x03"


def test_clear_chunks_removes_scratch_but_not_text():
    text_id = cache.text_key("https://example.com/a", "de")
    cache.write_text(text_id, "bleibt")
    chunk_id = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    cache.write_chunk(chunk_id, b"geht weg")

    cache.clear_chunks()

    assert cache.read_chunk(chunk_id) is None
    assert cache.read_text(text_id) == "bleibt"


def test_clear_chunks_on_a_fresh_machine_does_not_raise():
    cache.clear_chunks()


def test_invalid_keys_are_rejected():
    assert not cache.is_valid_key("../../etc/passwd")
    assert not cache.is_valid_key("")
    assert not cache.is_valid_key("XYZ")
    assert not cache.is_valid_key("0" * 15)
    assert not cache.is_valid_key("0" * 17)
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_cache.py -v`
Expected: FAIL — `TypeError: text_key() takes 1 positional argument but 2 were given`

- [ ] **Step 3: Add the chunk directory to config**

In `backend/config.py`, replace the existing `CACHE_DIR = Path(__file__).parent / "cache"` line with:

```python
CACHE_DIR = Path(__file__).parent / "cache"

# Per-chunk audio, kept only so that an interrupted job resumes instead of
# paying twice. Regenerable and disposable, unlike anything in store.py.
CHUNK_DIR = CACHE_DIR / "chunks"
```

- [ ] **Step 4: Write the implementation**

Replace the whole of `backend/cache.py` with:

```python
"""Scratch space for regenerable intermediate work.

Two things live here: the narration text for a URL, and the audio for a single
synthesized chunk. Both can be recomputed by spending money again, and neither
has to outlive the job that produced it — on Cloud Run this directory is
ephemeral, which is exactly right.

Finished episodes are not here. They are in store.py, which is the module that
later moves to Cloud Storage and Firestore.

No expiry, no management UI — deleting the folder is enough.
"""

import hashlib
import re
import shutil
from pathlib import Path

from backend import config

_KEY_PATTERN = re.compile(r"^[0-9a-f]{16}$")


def digest(value: str) -> str:
    """The one key-shaping function. Public because store.py builds keys too,
    and both must produce the same 16-hex-character shape is_valid_key accepts.
    """
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:16]


def text_key(url: str, language: str) -> str:
    """Key for a narration. Language is part of it: the German and English
    narrations of one article are different texts."""
    return digest(f"{url}|{language}")


def chunk_key(text: str, voice: str, language: str) -> str:
    """Key for one synthesized chunk.

    Content-addressed rather than indexed by position. If a resumed job chunks
    the text slightly differently, every chunk whose text is unchanged still
    hits — which is the whole reason this cache exists.
    """
    return digest(f"{text}|{voice}|{language}")


def is_valid_key(key: str) -> bool:
    """Reject anything that is not one of our own keys.

    Keys arrive from the browser as URL path segments, so this is what stops
    `../../etc/passwd` from becoming a file read.
    """
    return bool(_KEY_PATTERN.match(key))


def _directory() -> Path:
    config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return config.CACHE_DIR


def _chunk_directory() -> Path:
    config.CHUNK_DIR.mkdir(parents=True, exist_ok=True)
    return config.CHUNK_DIR


def text_path(key: str) -> Path:
    return _directory() / f"{key}.txt"


def read_text(key: str) -> str | None:
    path = text_path(key)
    return path.read_text(encoding="utf-8") if path.exists() else None


def write_text(key: str, text: str) -> None:
    text_path(key).write_text(text, encoding="utf-8")


def chunk_path(key: str) -> Path:
    return _chunk_directory() / f"{key}.pcm"


def read_chunk(key: str) -> bytes | None:
    path = chunk_path(key)
    return path.read_bytes() if path.exists() else None


def write_chunk(key: str, data: bytes) -> None:
    chunk_path(key).write_bytes(data)


def clear_chunks() -> None:
    """Drop the scratch chunks once an episode is assembled and stored."""
    shutil.rmtree(config.CHUNK_DIR, ignore_errors=True)
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `uv run pytest tests/test_cache.py -v`
Expected: PASS, 11 tests

- [ ] **Step 6: Confirm the expected breakage elsewhere**

Run: `uv run pytest -q`
Expected: FAIL in `tests/test_jobs.py` and `tests/test_api.py` — they still call `cache.audio_key` and `cache.has_audio`, which Task 4 moves to `store.py`. This is expected; do not fix it here.

- [ ] **Step 7: Commit**

```bash
git add backend/cache.py backend/config.py tests/test_cache.py
git commit -m "feat: cache keys carry language; add content-addressed chunk cache"
```

---

### Task 4: The storage seam

**Files:**
- Create: `backend/store.py`
- Test: `tests/test_store.py`

**Interfaces:**
- Consumes: `cache.is_valid_key` (Task 3), `config.CACHE_DIR`.
- Produces:
  - `store.Episode` dataclass — every field has a default, so a record written by an older version still loads after a field is added
  - `store.audio_key(url: str, voice: str, language: str) -> str`
  - `store.audio_path(key: str) -> Path`
  - `store.meta_path(key: str) -> Path`
  - `store.has_audio(key: str) -> bool`
  - `store.save_audio(key: str, data: bytes) -> None`
  - `store.save_meta(episode: Episode) -> None`
  - `store.load_meta(key: str) -> Episode | None`
  - `store.list_meta() -> list[Episode]` — newest first
  - `store.delete(key: str) -> None`

- [ ] **Step 1: Write the failing tests**

Create `tests/test_store.py`:

```python
import json

import pytest

from backend import config, store


@pytest.fixture(autouse=True)
def temporary_store(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)


def an_episode(**overrides) -> store.Episode:
    fields = dict(
        key="0123456789abcdef",
        url="https://martinfowler.com/articles/exploring-gen-ai.html",
        host="martinfowler.com",
        title="Exploring Generative AI",
        created="2026-08-07",
        voice="Iapetus",
        language="de",
        chars=16_299,
        words=2_043,
        duration=988.05,
        size_bytes=8_000_000,
        cost_eur=0.26,
        peaks=[10, 40, 25],
        chunk_seconds=[120.0, 118.5, 130.2],
    )
    fields.update(overrides)
    return store.Episode(**fields)


def test_audio_key_separates_voice_and_language():
    base = store.audio_key("https://example.com/a", "Iapetus", "de")
    assert base != store.audio_key("https://example.com/a", "Umbriel", "de")
    assert base != store.audio_key("https://example.com/a", "Iapetus", "en")
    assert base != store.audio_key("https://example.com/b", "Iapetus", "de")


def test_audio_key_is_a_valid_path_segment():
    from backend import cache

    assert cache.is_valid_key(store.audio_key("https://example.com/a", "Iapetus", "de"))


def test_audio_is_stored_as_mp3():
    store.save_audio("0123456789abcdef", b"fake mp3 bytes")
    assert store.audio_path("0123456789abcdef").suffix == ".mp3"
    assert store.has_audio("0123456789abcdef")


def test_absent_audio_is_reported_absent():
    assert not store.has_audio("0123456789abcdef")


def test_metadata_round_trips():
    store.save_meta(an_episode())
    loaded = store.load_meta("0123456789abcdef")
    assert loaded == an_episode()


def test_absent_metadata_is_none():
    assert store.load_meta("0123456789abcdef") is None


def test_listing_is_newest_first():
    store.save_meta(an_episode(key="a" * 16, created="2026-08-01"))
    store.save_meta(an_episode(key="b" * 16, created="2026-08-07"))
    store.save_meta(an_episode(key="c" * 16, created="2026-08-04"))
    assert [e.created for e in store.list_meta()] == [
        "2026-08-07",
        "2026-08-04",
        "2026-08-01",
    ]


def test_listing_an_empty_store_is_empty():
    assert store.list_meta() == []


def test_a_record_from_an_older_version_still_loads():
    # Forward compatibility: a field added later must not make every existing
    # record unreadable.
    path = store.meta_path("0123456789abcdef")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"key": "0123456789abcdef", "title": "Nur ein Titel"}),
        encoding="utf-8",
    )
    loaded = store.load_meta("0123456789abcdef")
    assert loaded.title == "Nur ein Titel"
    assert loaded.peaks == []
    assert loaded.duration == 0.0


def test_an_unknown_field_is_ignored_rather_than_fatal():
    path = store.meta_path("0123456789abcdef")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"key": "0123456789abcdef", "invented_later": 42}),
        encoding="utf-8",
    )
    assert store.load_meta("0123456789abcdef").key == "0123456789abcdef"


def test_corrupt_metadata_is_skipped_not_fatal():
    # A half-written file must not make the whole library unreadable.
    good = an_episode(key="a" * 16)
    store.save_meta(good)
    bad = store.meta_path("b" * 16)
    bad.write_text("{ not json", encoding="utf-8")
    assert [e.key for e in store.list_meta()] == ["a" * 16]


def test_delete_removes_both_audio_and_metadata():
    store.save_audio("0123456789abcdef", b"bytes")
    store.save_meta(an_episode())
    store.delete("0123456789abcdef")
    assert not store.has_audio("0123456789abcdef")
    assert store.load_meta("0123456789abcdef") is None


def test_delete_of_something_absent_does_not_raise():
    store.delete("0123456789abcdef")
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_store.py -v`
Expected: FAIL — `ModuleNotFoundError: No module named 'backend.store'`

- [ ] **Step 3: Write the implementation**

Create `backend/store.py`:

```python
"""Where finished episodes live.

Two kinds of thing are kept: the episode audio (large, opaque bytes) and the
episode's metadata (small, structured). They are deliberately separated,
because that is the seam a move to Cloud Storage plus Firestore runs along —
the audio becomes a bucket object, the metadata a Firestore document (which
caps at 1 MiB, so it could never have held the audio anyway), and nothing above
this module changes.

Everything here survives. Regenerable scratch belongs in cache.py.
"""

import json
import logging
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path

from backend import cache, config

logger = logging.getLogger(__name__)


@dataclass
class Episode:
    """One finished episode.

    Every field has a default on purpose. Records are read back from disk, and
    a field added in a later phase must not make every existing record
    unreadable.
    """

    key: str = ""
    url: str = ""
    host: str = ""
    title: str = ""
    created: str = ""  # ISO-8601 date, e.g. "2026-08-07"
    voice: str = ""
    language: str = ""
    chars: int = 0
    words: int = 0
    duration: float = 0.0  # seconds of audio
    size_bytes: int = 0  # size of the stored MP3
    cost_eur: float = 0.0
    peaks: list[int] = field(default_factory=list)
    # Per-chunk audio length, in chunk order. Phase 3 turns these into chapter
    # timestamps by running-sum, which is why they are recorded now.
    chunk_seconds: list[float] = field(default_factory=list)


_FIELD_NAMES = {f.name for f in fields(Episode)}


def audio_key(url: str, voice: str, language: str) -> str:
    """Key for a finished episode. Voice and language both change the audio."""
    return cache.digest(f"{url}|{voice}|{language}")


def _directory() -> Path:
    config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return config.CACHE_DIR


def audio_path(key: str) -> Path:
    return _directory() / f"{key}.mp3"


def meta_path(key: str) -> Path:
    return _directory() / f"{key}.json"


def has_audio(key: str) -> bool:
    return audio_path(key).exists()


def save_audio(key: str, data: bytes) -> None:
    audio_path(key).write_bytes(data)


def save_meta(episode: Episode) -> None:
    meta_path(episode.key).write_text(
        json.dumps(asdict(episode), ensure_ascii=False, indent=1), encoding="utf-8"
    )


def _from_dict(raw: dict) -> Episode:
    """Tolerate both missing and unknown keys, in both directions."""
    return Episode(**{k: v for k, v in raw.items() if k in _FIELD_NAMES})


def load_meta(key: str) -> Episode | None:
    path = meta_path(key)
    if not path.exists():
        return None
    try:
        return _from_dict(json.loads(path.read_text(encoding="utf-8")))
    except (json.JSONDecodeError, TypeError, ValueError):
        logger.warning("Skipping unreadable metadata: %s", path.name)
        return None


def list_meta() -> list[Episode]:
    """Every stored episode, newest first. Unreadable records are skipped
    rather than allowed to break the whole library."""
    episodes = []
    for path in _directory().glob("*.json"):
        episode = load_meta(path.stem)
        if episode is not None:
            episodes.append(episode)
    return sorted(episodes, key=lambda e: e.created, reverse=True)


def delete(key: str) -> None:
    audio_path(key).unlink(missing_ok=True)
    meta_path(key).unlink(missing_ok=True)
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `uv run pytest tests/test_store.py -v`
Expected: PASS, 14 tests

- [ ] **Step 5: Commit**

```bash
git add backend/store.py tests/test_store.py
git commit -m "feat: store.py — the audio-blob and metadata seam for GCS/Firestore"
```

---

### Task 5: Retry with backoff, and the resumable chunk cache

**Files:**
- Modify: `backend/tts_agent.py`, `backend/errors.py`
- Test: `tests/test_tts_agent.py`

**Interfaces:**
- Consumes: `cache.chunk_key`, `cache.read_chunk`, `cache.write_chunk` (Task 3).
- Produces:
  - `errors.TransientError` — an exception class, not a message string
  - `tts_agent.synthesize_chunk(text, voice, token, language=config.LANGUAGE_CODE) -> bytes`
  - `tts_agent.synthesize_all(chunks, voice, language=config.DEFAULT_LANGUAGE, on_progress=None, synth=None, sleep=time.sleep) -> list[bytes]`

Note on `language`: `synthesize_chunk` takes a BCP-47 code such as `"de-DE"` for the API, while `synthesize_all` takes the short form `"de"` used in cache keys. Phase 3 introduces the mapping between them; in this phase `synthesize_all` passes `config.LANGUAGE_CODE` straight through.

- [ ] **Step 1: Write the failing tests**

Add to `tests/test_tts_agent.py`:

```python
import pytest

from backend import cache, config, errors, tts_agent


@pytest.fixture(autouse=True)
def temporary_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(config, "CHUNK_DIR", tmp_path / "chunks")


def test_a_transient_failure_is_retried_after_a_wait():
    attempts = []
    waits = []

    def flaky(text, voice, token, language=None):
        attempts.append(text)
        if len(attempts) < 3:
            raise errors.TransientError("HTTP 429")
        return b"audio"

    result = tts_agent.synthesize_all(
        ["Ein Satz."], "Iapetus", synth=flaky, sleep=waits.append
    )
    assert result == [b"audio"]
    assert len(attempts) == 3


def test_backoff_grows_rather_than_hammering():
    waits = []

    def always_busy(text, voice, token, language=None):
        raise errors.TransientError("HTTP 429")

    with pytest.raises(errors.PipelineError):
        tts_agent.synthesize_all(
            ["Ein Satz."], "Iapetus", synth=always_busy, sleep=waits.append
        )
    # A flat 2-second retry is useless against a rate limit; each wait must be
    # longer than the last.
    assert waits == sorted(waits)
    assert waits[-1] > waits[0]
    assert len(waits) == tts_agent._MAX_ATTEMPTS - 1


def test_giving_up_reports_a_user_facing_error():
    def always_busy(text, voice, token, language=None):
        raise errors.TransientError("HTTP 503")

    with pytest.raises(errors.PipelineError) as caught:
        tts_agent.synthesize_all(
            ["Ein Satz."], "Iapetus", synth=always_busy, sleep=lambda s: None
        )
    assert str(caught.value) == errors.SYNTHESIS_FAILED


def test_auth_failure_is_not_retried():
    attempts = []

    def expired(text, voice, token, language=None):
        attempts.append(text)
        raise errors.PipelineError(errors.AUTH_EXPIRED)

    with pytest.raises(errors.PipelineError) as caught:
        tts_agent.synthesize_all(
            ["Ein Satz."], "Iapetus", synth=expired, sleep=lambda s: None
        )
    assert str(caught.value) == errors.AUTH_EXPIRED
    assert len(attempts) == 1  # retrying expired credentials is pointless


def test_a_synthesized_chunk_is_cached():
    calls = []

    def counting(text, voice, token, language=None):
        calls.append(text)
        return b"audio"

    tts_agent.synthesize_all(["Ein Satz."], "Iapetus", synth=counting)
    assert cache.read_chunk(cache.chunk_key("Ein Satz.", "Iapetus", "de")) == b"audio"
    assert len(calls) == 1


def test_a_resumed_job_does_not_pay_for_cached_chunks():
    calls = []

    def counting(text, voice, token, language=None):
        calls.append(text)
        return b"fresh"

    cache.write_chunk(cache.chunk_key("Erster.", "Iapetus", "de"), b"already paid")
    result = tts_agent.synthesize_all(
        ["Erster.", "Zweiter."], "Iapetus", synth=counting
    )
    assert result == [b"already paid", b"fresh"]
    assert calls == ["Zweiter."]  # the cached chunk was never re-synthesized


def test_the_cache_is_keyed_per_voice():
    cache.write_chunk(cache.chunk_key("Ein Satz.", "Iapetus", "de"), b"iapetus")

    def counting(text, voice, token, language=None):
        return b"umbriel"

    assert tts_agent.synthesize_all(["Ein Satz."], "Umbriel", synth=counting) == [
        b"umbriel"
    ]


def test_chunks_are_still_returned_in_original_order():
    order = ["Eins.", "Zwei.", "Drei.", "Vier.", "Fünf."]

    def echo(text, voice, token, language=None):
        return text.encode("utf-8")

    result = tts_agent.synthesize_all(order, "Iapetus", synth=echo)
    assert result == [t.encode("utf-8") for t in order]


def test_progress_is_reported_once_per_chunk():
    seen = []

    def echo(text, voice, token, language=None):
        return b"audio"

    tts_agent.synthesize_all(
        ["A.", "B.", "C."], "Iapetus", synth=echo, on_progress=lambda d, t: seen.append((d, t))
    )
    assert sorted(seen) == [(1, 3), (2, 3), (3, 3)]


def test_no_chunks_means_no_work():
    assert tts_agent.synthesize_all([], "Iapetus", synth=None) == []
```

Also add, alongside the existing `build_request` tests:

```python
def test_rate_limit_becomes_a_transient_error(monkeypatch):
    class Busy:
        status_code = 429

        def raise_for_status(self):
            raise AssertionError("should not be reached")

    monkeypatch.setattr(tts_agent.requests, "post", lambda *a, **k: Busy())
    with pytest.raises(errors.TransientError):
        tts_agent.synthesize_chunk("Ein Satz.", "Iapetus", "token")


def test_server_error_becomes_a_transient_error(monkeypatch):
    class Broken:
        status_code = 503

        def raise_for_status(self):
            raise AssertionError("should not be reached")

    monkeypatch.setattr(tts_agent.requests, "post", lambda *a, **k: Broken())
    with pytest.raises(errors.TransientError):
        tts_agent.synthesize_chunk("Ein Satz.", "Iapetus", "token")


def test_unauthorized_is_permanent_not_transient(monkeypatch):
    class Denied:
        status_code = 401

        def raise_for_status(self):
            raise AssertionError("should not be reached")

    monkeypatch.setattr(tts_agent.requests, "post", lambda *a, **k: Denied())
    with pytest.raises(errors.PipelineError) as caught:
        tts_agent.synthesize_chunk("Ein Satz.", "Iapetus", "token")
    assert str(caught.value) == errors.AUTH_EXPIRED
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_tts_agent.py -v`
Expected: FAIL — `AttributeError: module 'backend.errors' has no attribute 'TransientError'`

- [ ] **Step 3: Add the transient-error class**

In `backend/errors.py`, after the `PipelineError` class:

```python
class TransientError(Exception):
    """A failure worth waiting out: a rate limit or a server-side blip.

    Distinct from PipelineError because the response is different — back off
    and try again, rather than tell the user and stop.
    """
```

- [ ] **Step 4: Write the implementation**

Replace the body of `backend/tts_agent.py` from the `_SCOPES` line onward with:

```python
_SCOPES = ["https://www.googleapis.com/auth/cloud-platform"]
_REQUEST_TIMEOUT = 300  # a single chunk takes roughly 90 seconds

# Statuses where waiting is the right response. 429 is the one that matters:
# twelve chunks four-at-a-time is a burst, and a batch is a sustained one.
_RETRY_STATUSES = (408, 429, 500, 502, 503, 504)
_MAX_ATTEMPTS = 4
_FIRST_BACKOFF_SECONDS = 2.0


def access_token() -> str:
    """Get a bearer token from Application Default Credentials."""
    try:
        credentials, _ = google.auth.default(scopes=_SCOPES)
        credentials.refresh(google.auth.transport.requests.Request())
        return credentials.token
    except Exception as exc:
        raise errors.wrap_google_error(exc, errors.AUTH_EXPIRED) from exc


def build_request(text: str, voice: str, language_code: str = config.LANGUAGE_CODE) -> dict:
    return {
        "input": {"prompt": config.STYLE_PROMPT, "text": text},
        "voice": {
            "languageCode": language_code,
            "name": voice,
            "modelName": config.TTS_MODEL,
        },
        "audioConfig": {
            "audioEncoding": "LINEAR16",
            "sampleRateHertz": config.SAMPLE_RATE,
        },
    }


def synthesize_chunk(
    text: str, voice: str, token: str, language_code: str = config.LANGUAGE_CODE
) -> bytes:
    """Synthesize one chunk. Returns LINEAR16 audio bytes."""
    response = requests.post(
        config.TTS_ENDPOINT,
        json=build_request(text, voice, language_code),
        headers={
            "Authorization": f"Bearer {token}",
            "x-goog-user-project": config.PROJECT,
        },
        timeout=_REQUEST_TIMEOUT,
    )
    if response.status_code in (401, 403):
        raise errors.PipelineError(errors.AUTH_EXPIRED)
    if response.status_code in _RETRY_STATUSES:
        raise errors.TransientError(f"HTTP {response.status_code}")
    response.raise_for_status()
    return base64.b64decode(response.json()["audioContent"])


def _with_retries(call, sleep) -> bytes:
    """Call `call`, backing off on anything that is not permanent.

    Exponential rather than a flat pause: if the answer is "you are over
    quota", waiting the same two seconds again gets the same answer.
    """
    delay = _FIRST_BACKOFF_SECONDS
    for attempt in range(1, _MAX_ATTEMPTS + 1):
        try:
            return call()
        except errors.PipelineError:
            raise  # expired credentials and the like — retrying is pointless
        except Exception as exc:
            # TransientError and a dropped connection get the same treatment:
            # both are worth waiting out. TransientError exists so that a rate
            # limit is legible in the log rather than buried in a requests
            # traceback, and so that a 401 can be told apart from a 429 at the
            # point the response arrives.
            if attempt == _MAX_ATTEMPTS:
                logger.error("Chunk failed %d times, aborting job", attempt)
                raise errors.PipelineError(errors.SYNTHESIS_FAILED) from exc
            logger.warning(
                "Chunk failed (%s), attempt %d of %d, waiting %.0fs",
                exc,
                attempt,
                _MAX_ATTEMPTS,
                delay,
            )
            sleep(delay)
            delay *= 2
    raise errors.PipelineError(errors.SYNTHESIS_FAILED)  # unreachable


def synthesize_all(
    chunks: list[str],
    voice: str,
    language: str = config.DEFAULT_LANGUAGE,
    on_progress=None,
    synth=None,
    sleep=time.sleep,
) -> list[bytes]:
    """Synthesize all chunks concurrently, returning them in ORIGINAL order.

    Concurrency costs nothing extra — billing is by volume, not by time — but
    the results must be placed by index, never appended on completion. A
    mistake here is audible but not visible.

    Each chunk is cached the moment it arrives, so a job that dies partway
    through resumes on the next attempt instead of paying twice. That matters
    most on Cloud Run, where closing the browser tab can take the instance
    down mid-synthesis.
    """
    synth = synth or synthesize_chunk
    if not chunks:
        return []

    token = access_token() if synth is synthesize_chunk else "test-token"
    results: list[bytes | None] = [None] * len(chunks)
    completed = 0

    def run(text: str) -> bytes:
        key = cache.chunk_key(text, voice, language)
        cached = cache.read_chunk(key)
        if cached is not None:
            logger.info("Chunk served from cache")
            return cached
        blob = _with_retries(
            lambda: synth(text, voice, token, config.LANGUAGE_CODE), sleep
        )
        cache.write_chunk(key, blob)
        return blob

    with ThreadPoolExecutor(max_workers=config.TTS_CONCURRENCY) as pool:
        futures = {pool.submit(run, chunk): index for index, chunk in enumerate(chunks)}
        for future in as_completed(futures):
            index = futures[future]
            results[index] = future.result()  # placed BY INDEX, not appended
            completed += 1
            if on_progress:
                on_progress(completed, len(chunks))

    return [blob for blob in results if blob is not None]
```

Update the imports at the top of the file to add `cache`:

```python
from backend import cache, config, errors
```

- [ ] **Step 5: Migrate the six existing test fakes — they will otherwise break confusingly**

Two changes now break every fake in the existing `tests/test_tts_agent.py`, and
the resulting failures are misleading rather than obvious. Fix them before
running anything.

**(a) Every fake `synth` needs a fourth parameter.** `run()` now calls
`synth(text, voice, token, config.LANGUAGE_CODE)`. A three-parameter fake raises
`TypeError`, which `_with_retries` catches as a transient failure and retries
four times before reporting `SYNTHESIS_FAILED` — so the test fails with a
plausible-looking error message that has nothing to do with the real cause.

Add `, language=None` to the signature of each of these, at
`tests/test_tts_agent.py`:

- line ~42 `slow_synth`
- line ~62 `counting_synth`
- line ~73 the inline `lambda text, voice, token: b"audio"` → `lambda text, voice, token, language=None: b"audio"`
- line ~80 `flaky_synth`
- line ~92 `always_failing`
- line ~102 `unauthorised`

**(b) Two existing tests would now sleep for real.** `_with_retries` waits
2 s, then 4 s, then 8 s. `test_a_failing_chunk_is_retried_once` and
`test_failing_twice_aborts_the_whole_job_with_no_partial_audio` do not inject
`sleep`, so they would add ~14 seconds to the suite.

Pass `sleep=lambda seconds: None` to both `synthesize_all` calls.

**(c) One existing test's name is now wrong.** `test_a_failing_chunk_is_retried_once`
asserts `attempts["count"] == 2`, which still holds — one failure, one success —
but "once" now understates the policy. Rename it to
`test_a_failing_chunk_is_retried` and leave the assertions alone.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `uv run pytest tests/test_tts_agent.py -v`
Expected: PASS — all tests, existing and new. The run should take under two
seconds; if it takes fifteen, a `sleep` injection from step 5(b) is missing.

- [ ] **Step 7: Commit**

```bash
git add backend/tts_agent.py backend/errors.py tests/test_tts_agent.py
git commit -m "feat: exponential backoff on 429 and a resumable per-chunk cache"
```

---

### Task 6: Wire the pipeline together and serve MP3

**Files:**
- Modify: `backend/jobs.py`, `backend/main.py`
- Test: `tests/test_jobs.py`, `tests/test_api.py`

**Interfaces:**
- Consumes: everything from Tasks 1–5.
- Produces:
  - `jobs.run(job, url, voice, language=config.DEFAULT_LANGUAGE) -> None`
  - `jobs.start(url, voice, language=config.DEFAULT_LANGUAGE) -> Job`
  - `jobs.STAGES["encoding"]`
  - `/audio/{audio_id}` responds with `media_type="audio/mpeg"`

The `Job` dataclass and `/status` payload are deliberately unchanged: the new
status fields belong with the Phase 4 UI that displays them.

Placeholder titles: the metadata record needs a title, but the model does not
produce one until Phase 3 rewrites the prompt. Until then the title is derived
from the URL's last path segment. Phase 3 replaces `_title_from_url` with the
model's own title; nothing else changes.

- [ ] **Step 1: Write the failing tests**

Add to `tests/test_jobs.py`:

```python
import pytest

from backend import config, encode, jobs, store


@pytest.fixture(autouse=True)
def temporary_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(config, "CHUNK_DIR", tmp_path / "chunks")


def test_title_comes_from_the_url_slug():
    assert (
        jobs._title_from_url("https://martinfowler.com/articles/exploring-gen-ai.html")
        == "Exploring Gen Ai"
    )


def test_title_falls_back_to_the_hostname_for_a_bare_url():
    assert jobs._title_from_url("https://example.com/") == "example.com"


def test_host_is_extracted_from_the_url():
    assert jobs._host("https://martinfowler.com/articles/x.html") == "martinfowler.com"


def test_a_finished_job_writes_a_metadata_record(monkeypatch):
    wav = _one_second_of_wav()
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [wav]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")

    job = jobs.create()
    jobs.run(job, "https://example.com/an-article", "Iapetus")

    assert job.state == "done"
    episode = store.load_meta(job.audio_id)
    assert episode is not None
    assert episode.url == "https://example.com/an-article"
    assert episode.host == "example.com"
    assert episode.title == "An Article"
    assert episode.voice == "Iapetus"
    assert episode.language == "de"
    assert episode.chars == len("Ein Satz.")
    assert episode.words == 2
    assert episode.duration == pytest.approx(1.0, abs=0.05)
    assert episode.size_bytes == len(b"fake mp3")
    assert episode.cost_eur > 0
    assert len(episode.peaks) == config.WAVEFORM_BUCKETS
    assert episode.chunk_seconds == pytest.approx([1.0], abs=0.05)
    assert episode.created  # an ISO date, whatever today is


def test_a_finished_job_stores_mp3_not_wav(monkeypatch):
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [_one_second_of_wav()]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")

    assert store.audio_path(job.audio_id).suffix == ".mp3"
    assert store.audio_path(job.audio_id).read_bytes() == b"fake mp3"


def test_scratch_chunks_are_cleared_once_the_episode_is_stored(monkeypatch):
    from backend import cache

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [_one_second_of_wav()]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")
    cache.write_chunk(cache.chunk_key("Ein Satz.", "Iapetus", "de"), b"scratch")

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")

    assert cache.read_chunk(cache.chunk_key("Ein Satz.", "Iapetus", "de")) is None


def test_an_already_stored_episode_skips_synthesis_entirely(monkeypatch):
    def must_not_run(*args, **kwargs):
        raise AssertionError("synthesis ran for an episode already on disk")

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", must_not_run)

    key = store.audio_key("https://example.com/a", "Iapetus", "de")
    store.save_audio(key, b"already here")

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")

    assert job.state == "done"
    assert job.audio_id == key


def test_a_failed_encode_fails_the_job_without_storing_anything(monkeypatch):
    from backend import errors

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [_one_second_of_wav()]
    )

    def broken(data):
        raise errors.PipelineError(errors.FFMPEG_MISSING)

    monkeypatch.setattr(jobs.encode, "to_mp3", broken)

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")

    assert job.state == "error"
    assert job.error == errors.FFMPEG_MISSING
    key = store.audio_key("https://example.com/a", "Iapetus", "de")
    assert not store.has_audio(key)
    assert store.load_meta(key) is None


def _one_second_of_wav() -> bytes:
    import io
    import wave

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(config.SAMPLE_RATE)
        writer.writeframes(b"\x00\x00" * config.SAMPLE_RATE)
    return buffer.getvalue()
```

In `tests/test_api.py`, update the audio-endpoint tests to use `store` and MP3:

```python
def test_audio_endpoint_serves_mp3(tmp_path, monkeypatch):
    from backend import config, store

    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)
    store.save_audio("0123456789abcdef", b"fake mp3 bytes")

    response = client.get("/audio/0123456789abcdef")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.content == b"fake mp3 bytes"


def test_audio_endpoint_still_rejects_path_traversal():
    response = client.get("/audio/..%2F..%2Fetc%2Fpasswd")
    assert response.status_code in (400, 404)


def test_audio_endpoint_404s_on_an_unknown_key(tmp_path, monkeypatch):
    from backend import config

    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)
    response = client.get("/audio/0123456789abcdef")
    assert response.status_code == 404
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `uv run pytest tests/test_jobs.py tests/test_api.py -v`
Expected: FAIL — `AttributeError: module 'backend.jobs' has no attribute '_title_from_url'`

- [ ] **Step 3: Write the jobs implementation**

Replace `backend/jobs.py` from the `STAGES` definition onward with:

```python
# Every user-visible status string, in one place.
STAGES = {
    "fetching": "Fetching article…",
    "synthesizing": "Synthesizing, chunk {done} of {total}…",
    "encoding": "Encoding audio…",
    "done": "Done",
}

_FETCH_SHARE = 0.1  # fraction of the progress bar spent on Step A
_ENCODE_SHARE = 0.05  # and the tail spent turning WAV into MP3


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


def _host(url: str) -> str:
    return urllib.parse.urlparse(url).netloc


def _title_from_url(url: str) -> str:
    """A readable stand-in until Phase 3 has the model supply a real title.

    The library needs something to show, and a hash is not it.
    """
    parsed = urllib.parse.urlparse(url)
    slug = parsed.path.rstrip("/").rsplit("/", 1)[-1]
    slug = re.sub(r"\.\w{1,5}$", "", slug)  # drop .html, .php, .aspx
    words = re.split(r"[-_]+", slug)
    title = " ".join(word.capitalize() for word in words if word)
    return title or parsed.netloc


def _narration(url: str, language: str) -> str:
    """Step A, with its cache checked first."""
    key = cache.text_key(url, language)
    cached = cache.read_text(key)
    if cached is not None:
        logger.info("Narration served from cache")
        return cached
    text = content_agent.fetch_narration(url)
    cache.write_text(key, text)
    return text


def _episode(
    key: str,
    url: str,
    voice: str,
    language: str,
    text: str,
    wav: bytes,
    mp3: bytes,
    chunk_seconds: list[float],
) -> store.Episode:
    duration = encode.duration_seconds(wav)
    return store.Episode(
        key=key,
        url=url,
        host=_host(url),
        title=_title_from_url(url),
        created=datetime.date.today().isoformat(),
        voice=voice,
        language=language,
        chars=len(text),
        words=len(text.split()),
        duration=duration,
        size_bytes=len(mp3),
        cost_eur=pricing.actual_total_eur(duration, len(text)),
        peaks=encode.peaks(wav),
        chunk_seconds=chunk_seconds,
    )


def run(job: Job, url: str, voice: str, language: str = config.DEFAULT_LANGUAGE) -> None:
    """The whole pipeline. Never raises — failures land in job.error."""
    try:
        job.state = "running"
        job.stage = STAGES["fetching"]
        job.progress = 0.0

        text = _narration(url, language)
        job.text = text

        audio_id = store.audio_key(url, voice, language)
        if not store.has_audio(audio_id):
            chunks = audio.chunk_text(text)
            logger.info("Synthesizing %d chunk(s) with voice %s", len(chunks), voice)

            span = 1 - _FETCH_SHARE - _ENCODE_SHARE

            def report(done: int, total: int) -> None:
                job.stage = STAGES["synthesizing"].format(done=done, total=total)
                job.progress = _FETCH_SHARE + span * done / total

            job.stage = STAGES["synthesizing"].format(done=0, total=len(chunks))
            job.progress = _FETCH_SHARE
            blobs = tts_agent.synthesize_all(
                chunks, voice, language, on_progress=report
            )

            job.stage = STAGES["encoding"]
            job.progress = 1 - _ENCODE_SHARE
            wav = audio.concat_wav(blobs)
            mp3 = encode.to_mp3(wav)

            # Audio first, then metadata: a record pointing at a file that does
            # not exist is worse than a file with no record.
            store.save_audio(audio_id, mp3)
            store.save_meta(
                _episode(
                    audio_id,
                    url,
                    voice,
                    language,
                    text,
                    wav,
                    mp3,
                    [encode.blob_seconds(blob) for blob in blobs],
                )
            )
            cache.clear_chunks()

        job.audio_id = audio_id
        job.stage = STAGES["done"]
        job.progress = 1.0
        job.state = "done"
    except errors.PipelineError as exc:
        logger.warning("Job %s failed: %s", job.id, exc)
        job.error = str(exc)
        job.state = "error"
    except Exception:  # nothing may escape into the thread
        logger.exception("Job %s crashed", job.id)
        job.error = errors.SYNTHESIS_FAILED
        job.state = "error"


def start(url: str, voice: str, language: str = config.DEFAULT_LANGUAGE) -> Job:
    job = create()
    threading.Thread(
        target=run, args=(job, url, voice, language), daemon=True
    ).start()
    return job
```

Replace the import block at the top of `backend/jobs.py` with:

```python
import datetime
import logging
import re
import threading
import urllib.parse
import uuid
from dataclasses import dataclass

from backend import (
    audio,
    cache,
    config,
    content_agent,
    encode,
    errors,
    pricing,
    store,
    tts_agent,
)
```

- [ ] **Step 4: Update the audio endpoint**

In `backend/main.py`, replace the `audio_file` function with:

```python
@app.get("/audio/{audio_id}")
def audio_file(audio_id: str) -> FileResponse:
    if not cache.is_valid_key(audio_id):
        raise HTTPException(status_code=400, detail="Invalid audio id")
    path = store.audio_path(audio_id)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Unknown audio id")
    # Starlette's FileResponse answers Range requests with 206, which is what
    # lets the player seek without downloading the whole episode first.
    return FileResponse(path, media_type="audio/mpeg")
```

And update its import line:

```python
from backend import cache, config, jobs, store
```

- [ ] **Step 5: Migrate the existing `stub_pipeline` fixture and the tests that use it**

The existing fixture at `tests/test_jobs.py:15-33` breaks in three ways, all of
which produce confusing failures rather than obvious ones.

Replace the two fixtures at the top of `tests/test_jobs.py` with:

```python
@pytest.fixture(autouse=True)
def temporary_cache_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(cache.config, "CACHE_DIR", tmp_path)
    # Without this the chunk cache writes into the real backend/cache/chunks
    # and tests start seeing each other's audio.
    monkeypatch.setattr(cache.config, "CHUNK_DIR", tmp_path / "chunks")
    return tmp_path


@pytest.fixture
def stub_pipeline(monkeypatch):
    """Replace both Google calls and the encoder with local stand-ins."""
    calls = {"fetch": 0, "synth": 0}

    def fake_fetch(url):
        calls["fetch"] += 1
        return "Erster Absatz.\n\nZweiter Absatz."

    # Note the `language` parameter: jobs.run now passes it positionally.
    def fake_synth(chunks, voice, language="de", on_progress=None):
        calls["synth"] += 1
        for index in range(len(chunks)):
            if on_progress:
                on_progress(index + 1, len(chunks))
        return [_wav_saying(f"{voice}-{i}") for i in range(len(chunks))]

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", fake_fetch)
    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", fake_synth)
    # to_mp3 is stubbed rather than stubbing concat_wav: the pipeline now
    # measures the assembled WAV for duration and peaks, so it must be a real
    # WAV. Only the encoder is faked, and it echoes the voice so that
    # switching voices still produces different bytes.
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda wav: b"mp3:" + wav[:64])
    return calls


def _wav_saying(marker: str) -> bytes:
    """A tenth of a second of quiet noise, distinct per marker."""
    import io
    import wave

    seed = sum(marker.encode()) % 90 + 10
    frames = config.SAMPLE_RATE // 10
    samples = b"".join(
        ((i * seed) % 3000).to_bytes(2, "little", signed=True) for i in range(frames)
    )
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(config.SAMPLE_RATE)
        writer.writeframes(samples)
    return buffer.getvalue()
```

Update the import line at the top of the file to `from backend import cache, config, errors, jobs, store`.

Then update the four assertions that reference functions which moved to
`store.py`:

- line ~51: `cache.audio_key("https://example.com/a", "Iapetus")` → `store.audio_key("https://example.com/a", "Iapetus", "de")`
- line ~53: `cache.has_audio(job.audio_id)` → `store.has_audio(job.audio_id)`
- lines ~72-73: `cache.audio_path(...)` → `store.audio_path(...)` (both occurrences)

And in `tests/test_api.py`, replace `test_audio_is_served_as_wav` entirely with
the three MP3 tests from Step 1 of this task. Its old body calls
`cache.audio_key` with two arguments and `cache.write_audio`, neither of which
exists any more.

- [ ] **Step 6: Run the tests to verify they pass**

Run: `uv run pytest tests/test_jobs.py tests/test_api.py -v`
Expected: PASS

- [ ] **Step 7: Run the whole suite**

Run: `uv run pytest -q`
Expected: PASS, all tests

- [ ] **Step 8: Commit**

```bash
git add backend/jobs.py backend/main.py tests/test_jobs.py tests/test_api.py
git commit -m "feat: pipeline stores MP3 with a metadata record; serve audio/mpeg"
```

---

### Task 7: Discard the legacy cache and update the documentation

**Files:**
- Modify: `CLAUDE.md`, `README.md`, `implementation-notes.md`
- Delete: the contents of `backend/cache/`

**Interfaces:**
- Consumes: nothing.
- Produces: nothing. This task exists so that the constraint reversal is recorded where the next reader will look.

- [ ] **Step 1: Verify the suite is green before touching anything else**

Run: `uv run pytest -q`
Expected: PASS

- [ ] **Step 2: Discard the legacy cache**

The old entries are WAV files with no metadata, keyed by a hash whose source URL
cannot be recovered. They can never appear in the library, and the key format has
changed, so they would never be hit again either. Confirmed with the user as
disposable.

```bash
rm -rf backend/cache
```

- [ ] **Step 3: Correct the ffmpeg constraint in CLAUDE.md**

In `CLAUDE.md`, replace the `Do not use pydub for audio concatenation` bullet
under "Decisions with non-obvious reasoning" with:

```markdown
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
- **`backend/cache/` and the episode store are different things.** `cache.py`
  holds regenerable scratch — narration text and per-chunk audio — that need
  not outlive a job. `store.py` holds finished episodes and their metadata, and
  is the only module that changes when audio moves to Cloud Storage and
  metadata to Firestore.
```

- [ ] **Step 4: Add ffmpeg to the README prerequisites**

In `README.md`, above the existing `uv sync` instruction:

```markdown
## Prerequisites

- Python 3.13 or newer (developed on 3.14.6)
- `ffmpeg` — `brew install ffmpeg`. Used to encode finished episodes to MP3.
- Google Cloud Application Default Credentials:
  `gcloud auth application-default login`
```

- [ ] **Step 5: Record what this phase changed in implementation-notes.md**

Append to `implementation-notes.md`:

```markdown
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
```

- [ ] **Step 6: Verify the app still runs end to end**

Run: `uv run uvicorn backend.main:app --port 8000`

Then open `http://localhost:8000`, paste a short article URL and let it finish.
Confirm: the old unstyled page still works, audio plays, and
`backend/cache/` now contains a `.mp3` and a `.json` — with no `chunks/`
directory left behind.

- [ ] **Step 7: Commit**

```bash
git add CLAUDE.md README.md implementation-notes.md
git commit -m "docs: record the ffmpeg requirement and the cache/store split"
```

---

## Verification

After Task 7, all of the following must hold:

- [ ] `uv run pytest -q` passes — about 129 tests, up from today's 68 (`test_cache.py` is rewritten from 6 to 11; `test_pricing.py` +9, `test_encode.py` +12, `test_store.py` +14, `test_tts_agent.py` +12, `test_jobs.py` +7, `test_api.py` +2)
- [ ] The suite still runs in a few seconds — a fifteen-second run means a retry test is sleeping for real
- [ ] `backend/cache/` contains one `.mp3` and one `.json` per finished episode, one `.txt` per narration, and no leftover `chunks/` directory
- [ ] A stored episode's `.mp3` is roughly one sixth the size the `.wav` would have been
- [ ] The metadata record's `duration` matches the audio's real length, and `chunk_seconds` sums to it
- [ ] `peaks` has 64 entries, all between 0 and 100, and is not all one value for real narration
- [ ] Re-running the same URL and voice does not call either API
- [ ] Killing the server mid-synthesis and re-running the same URL re-synthesizes only the chunks that had not completed
- [ ] `GET /audio/{id}` returns `content-type: audio/mpeg`, and with a `Range` header returns `206` plus a `Content-Range`
- [ ] `frontend/index.html` is unmodified and still works
- [ ] No new entry in `pyproject.toml` dependencies
