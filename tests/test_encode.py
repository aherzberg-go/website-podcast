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


def test_peaks_of_a_realistic_narration_envelope_are_not_a_flat_block():
    # The degenerate-range epsilon has to be pinned from BOTH sides. The flat
    # and 10x-step tests only stop it being too narrow; nothing stops it being
    # too wide, and a too-wide epsilon collapses real narration — whose
    # loudest-to-quietest spread is a few tens of percent, not 10x — into
    # exactly the solid block the stretch exists to prevent.
    rate = config.SAMPLE_RATE
    total = rate * 8
    samples = bytearray()
    for i in range(total):
        envelope = 10_500 + 1_500 * math.sin(2 * math.pi * 3 * i / total)
        value = int(envelope * math.sin(2 * math.pi * 190 * i / rate))
        samples += value.to_bytes(2, "little", signed=True)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(rate)
        writer.writeframes(bytes(samples))

    values = encode.peaks(buffer.getvalue())
    assert len(set(values)) > 1, "real narration must not render as one flat bar"
    assert max(values) - min(values) > 50  # and the contrast must be legible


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
