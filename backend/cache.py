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
