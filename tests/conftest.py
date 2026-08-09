"""Shared test setup and builders.

Everything here used to exist several times over: five temp-cache fixtures (two
of which had drifted and forgotten CHUNK_DIR), four hand-rolled WAV writers, and
six near-identical fake HTTP responses. One copy each, so that moving a config
attribute or a response field is one edit rather than five.
"""

import io
import math
import wave
from collections.abc import Iterable

import pytest

from backend import config

@pytest.fixture(autouse=True)
def temporary_cache(tmp_path, monkeypatch):
    """Point every cache and episode-store directory at this test's tmp_path.

    Autouse and repo-wide: no test can reach the real cache directory, whether
    or not it remembered to ask.

    All three settings, always. Neither CHUNK_DIR nor STORE_DIR is derived from
    CACHE_DIR at call time — config computes them once at import — so patching
    CACHE_DIR alone leaves per-chunk audio and finished episodes landing in the
    real backend/ directories, where tests start seeing each other's files. That
    is exactly the drift two of the fixtures this replaces had.

    Cache and store get sibling subdirectories rather than one of them being
    tmp_path itself, because that is the production layout: backend/cache/ and
    backend/episodes/ are siblings, and the store is emphatically not inside the
    cache. Pointing both at one path would hide exactly the bug this arrangement
    exists to prevent.
    """
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path / "cache")
    monkeypatch.setattr(config, "CHUNK_DIR", tmp_path / "cache" / "chunks")
    monkeypatch.setattr(config, "STORE_DIR", tmp_path / "episodes")
    # No test may reach a bucket, whether or not the shell has GCS_BUCKET set.
    monkeypatch.setattr(config, "GCS_BUCKET", "")
    return tmp_path


def pcm(values: Iterable[int]) -> bytes:
    """Sample values as LINEAR16 frames: signed 16-bit little-endian."""
    return b"".join(int(v).to_bytes(2, "little", signed=True) for v in values)


def wav_bytes(frames: bytes, sample_rate: int = config.SAMPLE_RATE) -> bytes:
    """Wrap raw LINEAR16 frames in a WAV header.

    Mono, 16-bit — the one format Cloud TTS returns and the only one the
    pipeline handles. This is the writer preamble that used to be copied into
    four different test modules.
    """
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(sample_rate)
        writer.writeframes(frames)
    return buffer.getvalue()


def make_wav(
    seconds: float,
    *,
    value: int | None = None,
    amplitude: int = 12_000,
    hertz: float = 220.0,
    swell: int = 0,
    swell_cycles: float = 3.0,
    sample_rate: int = config.SAMPLE_RATE,
) -> bytes:
    """One test WAV, in the shape the caller needs.

    - `value` pins every frame to one constant: 0 for silence, a small marker
      number when a test asserts on which audio ended up where. Constant audio
      has no dynamics, so it is wrong for anything that measures loudness.
    - Otherwise the frames are a `hertz` sine at `amplitude`, which is what the
      waveform and MP3 tests need: something with real content to compress and
      real peaks to measure.
    - `swell` adds a slow amplitude rise and fall of ±swell, `swell_cycles`
      times across the whole clip — a stand-in for the envelope of real
      narration, whose loudest-to-quietest spread is tens of percent rather
      than the flat level of a bare tone.
    """
    frames = int(seconds * sample_rate)
    if value is not None:
        return wav_bytes(value.to_bytes(2, "little", signed=True) * frames, sample_rate)

    def sample(i: int) -> int:
        envelope = amplitude
        if swell and frames:
            envelope += swell * math.sin(2 * math.pi * swell_cycles * i / frames)
        return int(envelope * math.sin(2 * math.pi * hertz * i / sample_rate))

    return wav_bytes(pcm(sample(i) for i in range(frames)), sample_rate)


def wav_saying(marker: str, seconds: float = 0.1) -> bytes:
    """A short WAV whose bytes are distinct for each `marker`.

    Used where a test has to tell one stubbed chunk's audio from another's, so
    the pattern only has to be deterministic and marker-dependent from the very
    first frames — the stub encoder keeps just the head of the blob.
    """
    seed = sum(marker.encode()) % 90 + 10
    frames = int(seconds * config.SAMPLE_RATE)
    return wav_bytes(pcm((i * seed) % 3000 for i in range(frames)))


def fake_http_response(
    status_code: int = 200, audio_content: str = "", raises: Exception | None = None
):
    """A stand-in for the `requests` response synthesize_chunk receives.

    Six hand-rolled classes differed only in `status_code`, so that is the only
    thing worth passing. `raises` is what raise_for_status should raise; for any
    non-2xx status it defaults to an AssertionError, because every status the
    code is supposed to classify from `status_code` alone must be classified
    before raise_for_status is ever reached.
    """
    if raises is None and not 200 <= status_code < 300:
        raises = AssertionError(
            f"raise_for_status() should not be reached for HTTP {status_code}"
        )

    class Response:
        def __init__(self) -> None:
            self.status_code = status_code

        def raise_for_status(self) -> None:
            if raises is not None:
                raise raises

        def json(self) -> dict:
            return {"audioContent": audio_content}

    return Response()
