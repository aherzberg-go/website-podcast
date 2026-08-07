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
