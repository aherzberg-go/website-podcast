"""Text chunking and WAV concatenation. Pure functions, no I/O, no network."""

import io
import re
import wave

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
            writer.setsampwidth(config.BYTES_PER_SAMPLE)
            writer.setframerate(sample_rate)
        writer.writeframes(b"".join(frames))
    return buffer.getvalue()
