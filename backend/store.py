"""Where finished episodes live.

Two kinds of thing are kept: the episode audio (large, opaque bytes) and the
episode's metadata (small, structured). They are deliberately separated,
because that is the seam a move to Cloud Storage plus Firestore runs along —
the audio becomes a bucket object, the metadata a Firestore document (which
caps at 1 MiB, so it could never have held the audio anyway), and nothing above
this module changes.

Everything here survives, and it lives in its own directory — config.STORE_DIR,
never config.CACHE_DIR. Regenerable scratch belongs in cache.py, under a path
anyone may delete. Key shaping and safe writing are shared with that module via
disk.py, so neither half imports the other.
"""

import datetime
import json
import logging
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path

from backend import config, disk, personas

logger = logging.getLogger(__name__)


def _cloud():
    """The cloud half, or None when episodes live on the filesystem.

    Imported here rather than at module scope so that a local run never loads
    the cloud SDKs — which is also what guarantees the test suite cannot reach a
    network.
    """
    if not config.GCS_BUCKET:
        return None
    from backend import store_cloud

    return store_cloud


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
    # RFC-3339 UTC instant, e.g. "2026-08-08T21:15:03Z". Records written before
    # this was a timestamp hold a plain "2026-08-07" and still read and sort
    # correctly; see created_now.
    created: str = ""
    voice: str = ""
    language: str = ""
    # Which narration style made this. Empty on every record written before
    # personas existed, and those were all made in the default style — so the
    # frontend reads an empty value as "Ausführlich" rather than as unknown.
    persona: str = ""
    chars: int = 0
    words: int = 0
    duration: float = 0.0  # seconds of audio
    size_bytes: int = 0  # size of the stored MP3
    cost_eur: float = 0.0
    peaks: list[int] = field(default_factory=list)
    # Per-chunk audio length, in chunk order. Chapter timestamps are running
    # sums of these, which is why they are recorded.
    chunk_seconds: list[float] = field(default_factory=list)
    # [{"title": str, "start": float}] — start in seconds from the beginning of
    # the episode, exact because every chapter begins on a chunk boundary.
    # Empty when the model emitted no markers; never render an empty list as a
    # chapter block.
    chapters: list[dict] = field(default_factory=list)
    # The narration as spoken, markers already stripped. On the record rather
    # than only in the scratch cache, because the cache does not survive a
    # container restart and the player's read-along panel would be blank. About
    # 10-30 KB; a Firestore document holds 1 MiB, and the episode-length ceiling
    # caps a narration well below that.
    text: str = ""


_FIELD_NAMES = {f.name for f in fields(Episode)}


def created_now() -> str:
    """The moment an episode was made, as an RFC-3339 UTC instant.

    UTC and to the second, for three reasons. A date alone taken from the
    server's clock files a 00:30 Berlin episode under the previous day, because
    the container's day is not the listener's. A date alone also cannot separate
    two episodes made hours apart, which is what the library sorts on. And this
    format sorts lexicographically, so list_meta needs no date parsing — an
    older plain-date record still lands on the right side of any timestamp,
    sorting as the earliest moment of its day.

    Displaying it in Berlin time is the frontend's job; storing local time would
    make the stored value ambiguous twice a year.
    """
    return datetime.datetime.now(datetime.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def audio_key(
    url: str, voice: str, language: str, persona: str = personas.DEFAULT
) -> str:
    """Key for a finished episode.

    Voice, language and persona all change the audio, so all three are in the
    key — except that the default persona contributes nothing, which is what
    keeps every episode stored before personas existed exactly where it is.
    See personas.key_part.
    """
    return disk.digest(f"{url}|{voice}|{language}{personas.key_part(persona)}")


def _directory() -> Path:
    """The episode directory — STORE_DIR, never CACHE_DIR. See config.STORE_DIR
    for why the two must stay different paths."""
    config.STORE_DIR.mkdir(parents=True, exist_ok=True)
    return config.STORE_DIR


# The stored format, in one place. These two describe the same bytes, so they
# are adjacent on purpose: change the suffix without the media type and the API
# serves MP3 labelled as something else, or vice versa.
_AUDIO_SUFFIX = ".mp3"
AUDIO_MEDIA_TYPE = "audio/mpeg"


def audio_path(key: str) -> Path:
    return _directory() / f"{key}{_AUDIO_SUFFIX}"


def meta_path(key: str) -> Path:
    return _directory() / f"{key}.json"


def has_audio(key: str) -> bool:
    """Whether the audio alone is present. Stays public and separate from
    is_complete because blob existence is the primitive that survives the move
    to Cloud Storage, where it becomes a bucket lookup."""
    cloud = _cloud()
    if cloud:
        return cloud.has_audio(key)
    return audio_path(key).exists()


def is_complete(key: str) -> bool:
    """Whether this episode is wholly stored — both halves, not just the audio.

    An MP3 whose metadata write never landed is an episode the library cannot
    see, and a caller that short-circuits on the audio alone means nothing
    would ever repair it. Knowing that an episode is two files is this module's
    business, not its callers': delete() already treats them as a pair.
    """
    return has_audio(key) and load_meta(key) is not None


def save_audio(key: str, data: bytes) -> None:
    """Store the episode MP3 atomically.

    has_audio() can only ask whether the file is there, and every later run
    short-circuits on that answer — so a write interrupted halfway would leave
    a truncated episode that is served forever and never repaired. Renaming a
    complete temporary file into place makes that state unreachable.
    """
    cloud = _cloud()
    if cloud:
        return cloud.save_audio(key, data)
    disk.write_bytes_atomic(audio_path(key), data)


def local_audio(key: str) -> Path | None:
    """A local path for this episode's audio, or None if there is no episode.

    The audio route needs a real file: the response class that serves it is what
    answers byte-range requests, and that is what lets the player seek. The cloud
    half fetches the object into instance-local scratch to satisfy this.
    """
    cloud = _cloud()
    if cloud:
        return cloud.local_audio(key)
    path = audio_path(key)
    return path if path.exists() else None


def save_meta(episode: Episode) -> None:
    """Store the metadata record atomically.

    Same reason as save_audio: the completeness gate short-circuits on
    load_meta returning a record at all, so a half-written JSON file under the
    final name would be a permanently broken episode. load_meta's decode guard
    stays as well — it also catches corruption this module never caused.
    """
    cloud = _cloud()
    if cloud:
        return cloud.save_meta(episode)
    disk.write_text_atomic(
        meta_path(episode.key),
        json.dumps(asdict(episode), ensure_ascii=False, indent=1),
    )


def _from_dict(raw: dict) -> Episode:
    """Tolerate both missing and unknown keys, in both directions."""
    return Episode(**{k: v for k, v in raw.items() if k in _FIELD_NAMES})


def load_meta(key: str) -> Episode | None:
    cloud = _cloud()
    if cloud:
        return cloud.load_meta(key)
    path = meta_path(key)
    if not path.exists():
        return None
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, dict):
            # Valid JSON is not necessarily a record: an array, a string or a
            # bare null would reach _from_dict and raise on .items().
            raise TypeError("not a JSON object")
        return _from_dict(raw)
    except (ValueError, TypeError, OSError):
        # ValueError covers both json.JSONDecodeError and UnicodeDecodeError,
        # which are subclasses of it. Nothing may escape: list_meta() globs this
        # directory, so one corrupt record would take the whole library listing
        # down with it.
        logger.warning("Skipping unreadable metadata: %s", path.name)
        return None


def list_meta() -> list[Episode]:
    """Every stored episode, newest first. Unreadable records are skipped
    rather than allowed to break the whole library."""
    cloud = _cloud()
    if cloud:
        return cloud.list_meta()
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
    cloud = _cloud()
    if cloud:
        return cloud.delete(key)
    audio_path(key).unlink(missing_ok=True)
    meta_path(key).unlink(missing_ok=True)
