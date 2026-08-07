"""Scratch space for regenerable intermediate work.

Two things live here: the narration text for a URL, and the audio for a single
synthesized chunk. Both can be recomputed by spending money again, and neither
has to outlive the job that produced it — on Cloud Run this directory is
ephemeral, which is exactly right.

Finished episodes are not here. They are in store.py, which is the module that
later moves to Cloud Storage and Firestore.

No expiry, no management UI — deleting the folder is enough.
"""

import contextlib
import hashlib
import os
import re
import shutil
import uuid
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


def write_bytes_atomic(path: Path, data: bytes) -> None:
    """Write `data` to `path` so that no reader can ever see a partial file.

    A plain write truncates the target first, so a process killed partway
    through leaves a short file under the *final* name — and nothing
    downstream can tell that apart from a complete one. Writing to a
    temporary name and renaming means a kill leaves either the old state or
    the whole new file: `os.replace` is atomic within a filesystem.

    The temporary name is unique per write because two threads can legitimately
    write the same key at once (chunk keys are content-addressed, so a repeated
    paragraph maps to one key). Sharing a temporary name would let one writer
    rename another's half-written file into place — the very bug this prevents.

    Public because store.py needs the same guarantee for episode MP3s.
    """
    temporary = path.with_name(f"{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        temporary.write_bytes(data)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)  # no-op once the rename succeeded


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


def chunk_path(key: str, scope: str = "") -> Path:
    """Where one chunk lives.

    `scope` is the owning episode's key, so each job's scratch sits in its own
    subdirectory. Two jobs can run at once (two browser tabs is enough), and
    one finishing must not be able to delete chunks the other has already paid
    for. Resumability is unaffected: the same URL, voice and language produce
    the same scope, so a re-run still finds its own chunks.
    """
    directory = _chunk_directory() / scope if scope else _chunk_directory()
    directory.mkdir(parents=True, exist_ok=True)
    return directory / f"{key}.pcm"


def read_chunk(key: str, scope: str = "") -> bytes | None:
    """A finished chunk, or None when there is nothing usable to reuse.

    An empty file counts as nothing. It is what a truncating write leaves
    behind if it is interrupted before any bytes land, and returning b"" would
    splice silence into the episode where a paragraph belongs — while the job
    still reported success.
    """
    path = chunk_path(key, scope)
    if not path.exists():
        return None
    return path.read_bytes() or None


def write_chunk(key: str, data: bytes, scope: str = "") -> None:
    """Store one chunk. Atomic, so an interrupted write leaves no half chunk
    that the next run would mistake for finished audio."""
    write_bytes_atomic(chunk_path(key, scope), data)


def clear_chunks(scope: str = "") -> None:
    """Drop scratch chunks once an episode is assembled and stored.

    Scoped to one episode. An unscoped call still clears everything, which is
    what a "wipe the scratch" operation should do, but the pipeline always
    names its own scope so a finishing job cannot touch a running one.
    """
    if scope:
        shutil.rmtree(_chunk_directory() / scope, ignore_errors=True)
        # Leaves no empty chunks/ behind — but only once no other job needs it,
        # since rmdir on a non-empty directory fails and is ignored.
        with contextlib.suppress(OSError):
            config.CHUNK_DIR.rmdir()
        return
    shutil.rmtree(config.CHUNK_DIR, ignore_errors=True)
