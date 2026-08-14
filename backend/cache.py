"""Scratch space for regenerable intermediate work.

Two things live here: the narration text for a URL, and the audio for a single
synthesized chunk. Both can be recomputed by spending money again, and neither
has to outlive the job that produced it — on Cloud Run this directory is
ephemeral, which is exactly right.

Finished episodes are not here, and not under this directory either: they are
in store.py, under config.STORE_DIR, which is the module that later moves to
Cloud Storage and Firestore.

No expiry, no management UI — deleting config.CACHE_DIR is enough, and because
it holds nothing but scratch, deleting it costs only the money to recompute.
"""

import contextlib
import shutil
from pathlib import Path

from backend import config, disk, personas


def text_key(url: str, language: str, persona: str = personas.DEFAULT) -> str:
    """Key for a narration.

    Language is part of it: the German and English narrations of one article are
    different texts. So is the persona, for the stronger reason — a Kurzfassung
    and a full narration of the same article are different texts too, and a
    shared key would serve whichever was made first as if it were the other.

    The default persona adds nothing to the key, so narration paid for before
    personas existed is still found. See personas.key_part.
    """
    return disk.digest(f"{url}|{language}{personas.key_part(persona)}")


def chunk_key(text: str, voice: str, language: str) -> str:
    """Key for one synthesized chunk.

    Content-addressed rather than indexed by position. If a resumed job chunks
    the text slightly differently, every chunk whose text is unchanged still
    hits — which is the whole reason this cache exists.
    """
    return disk.digest(f"{text}|{voice}|{language}")


def _directory() -> Path:
    config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return config.CACHE_DIR


def text_path(key: str) -> Path:
    return _directory() / f"{key}.txt"


def read_text(key: str) -> str | None:
    path = text_path(key)
    return path.read_text(encoding="utf-8") if path.exists() else None


def write_text(key: str, text: str) -> None:
    """Store the narration. Atomic, like every other write in the app: a later
    run short-circuits on read_text finding *anything* here, so a truncated
    narration would be spoken as if it were the whole article."""
    disk.write_text_atomic(text_path(key), text)


def chunk_path(key: str, scope: str = "") -> Path:
    """Where one chunk lives. Pure: asking creates nothing.

    `scope` is the owning episode's key, so each job's scratch sits in its own
    subdirectory. Two jobs can run at once (two browser tabs is enough), and
    one finishing must not be able to delete chunks the other has already paid
    for. Resumability is unaffected: the same URL, voice and language produce
    the same scope, so a re-run still finds its own chunks.

    An empty scope needs no special case: Path("/a/b") / "" is Path("/a/b").
    """
    return config.CHUNK_DIR / scope / f"{key}.pcm"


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
    that the next run would mistake for finished audio.

    Writing is the only operation that needs the directory to exist, so it is
    the only one that creates it. Reading a miss used to create chunks/<scope>/
    as a side effect of computing the path.
    """
    path = chunk_path(key, scope)
    path.parent.mkdir(parents=True, exist_ok=True)
    disk.write_bytes_atomic(path, data)


def clear_chunks(scope: str = "") -> None:
    """Drop scratch chunks once an episode is assembled and stored.

    Scoped to one episode. An unscoped call still clears everything, which is
    what a "wipe the scratch" operation should do, but the pipeline always
    names its own scope so a finishing job cannot touch a running one.
    """
    if scope:
        shutil.rmtree(config.CHUNK_DIR / scope, ignore_errors=True)
        # Leaves no empty chunks/ behind — but only once no other job needs it,
        # since rmdir on a non-empty directory fails and is ignored.
        with contextlib.suppress(OSError):
            config.CHUNK_DIR.rmdir()
        return
    shutil.rmtree(config.CHUNK_DIR, ignore_errors=True)
