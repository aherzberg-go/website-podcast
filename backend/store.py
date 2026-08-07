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
    """Store the episode MP3 atomically.

    has_audio() can only ask whether the file is there, and every later run
    short-circuits on that answer — so a write interrupted halfway would leave
    a truncated episode that is served forever and never repaired. Renaming a
    complete temporary file into place makes that state unreachable.
    """
    cache.write_bytes_atomic(audio_path(key), data)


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
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError, OSError):
        logger.warning("Skipping unreadable metadata: %s", path.name)
        return None
    # Valid JSON is not necessarily a record. An array, a string or a bare null
    # would reach _from_dict and raise AttributeError on .items(), which is not
    # a "skip" — it would propagate out of list_meta and break the whole
    # library listing.
    if not isinstance(raw, dict):
        logger.warning("Skipping metadata that is not an object: %s", path.name)
        return None
    try:
        return _from_dict(raw)
    except (AttributeError, TypeError, ValueError):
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
    # str() because `created` is only a date by convention: an externally
    # corrupted record can carry a number or a null, and comparing those
    # against a string raises TypeError — outside load_meta's guard, so one bad
    # record would take the listing down with it.
    return sorted(episodes, key=lambda e: str(e.created), reverse=True)


def delete(key: str) -> None:
    audio_path(key).unlink(missing_ok=True)
    meta_path(key).unlink(missing_ok=True)
