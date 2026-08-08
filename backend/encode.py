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


def blob_seconds(blob: bytes) -> float:
    """Length of one synthesized chunk, whether WAV-wrapped or raw PCM."""
    try:
        return duration_seconds(blob)
    except (wave.Error, EOFError):
        # Headerless PCM, 16-bit mono — the same fallback concat_wav makes.
        return len(blob) / config.BYTES_PER_SAMPLE / config.SAMPLE_RATE


def peaks(wav_bytes: bytes, buckets: int = config.WAVEFORM_BUCKETS) -> list[int]:
    """Bar heights 0-100 for the player's waveform.

    Loudness per bucket is RMS, then stretched from this episode's own
    quietest-to-loudest range onto 0-100. The stretch is the whole point:
    continuous narration has an almost flat envelope, so unstretched bars all
    land in a narrow band and the waveform reads as a solid block. The result
    is real data with exaggerated contrast, which is what makes it legible.
    """
    with wave.open(io.BytesIO(wav_bytes), "rb") as reader:
        raw = reader.readframes(reader.getnframes())
    # A view, not a copy. array.frombytes here duplicated the whole episode —
    # 46 MB for sixteen minutes — in order to look at 0.14% of it. Measured on
    # a real 16-minute episode, dropping the copy took peak RSS from 161 MB to
    # 115 MB, with byte-identical output. memoryview.cast reinterprets the same
    # bytes as signed 16-bit samples, and slicing a view is still a view.
    samples = memoryview(raw).cast("h")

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
    # Degenerate range check has to be relative, not absolute: a steady tone
    # still varies by an LSB or two between buckets (sample rounding), which is
    # ~1e-7 of the level but far above any fixed epsilon — and stretching that
    # noise onto 0-100 produces bars that look like data but are not.
    if high - low < max(1e-9, high * 1e-3):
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
