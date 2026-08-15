"""Episodes in a Cloud Storage bucket and Firestore.

The other half of backend/store.py, used when config.GCS_BUCKET is set. Nothing
imports this module unless a bucket is configured, which is what keeps the cloud
SDKs off the local path and out of the test suite.

Two rules that are not obvious from the code:

  * Never ask the bucket about itself. The service account holds
    roles/storage.objectUser, which permits objects but not storage.buckets.get,
    so client.get_bucket(), bucket.exists() and blob.reload() all fail with a
    permission error that reads like a credentials problem. Construct a bucket
    reference and go straight to blobs.
  * Audio is fetched into instance-local scratch rather than streamed. The audio
    route hands a real file to the same response class that already answers
    byte-range requests, so seeking keeps working without reimplementing it. The
    scratch is capped because on Cloud Run it lives in the container's memory.
"""

import logging
import pathlib
from dataclasses import asdict, fields

from backend import config, disk

logger = logging.getLogger(__name__)

_AUDIO_PREFIX = "episodes/"
_CONTENT_TYPE = "audio/mpeg"

_storage_client = None
_firestore_client = None


def _bucket():
    """A bucket reference, never a fetched bucket — see the module docstring."""
    global _storage_client
    if _storage_client is None:
        from google.cloud import storage

        _storage_client = storage.Client(project=config.PROJECT)
    return _storage_client.bucket(config.GCS_BUCKET)


def _collection():
    global _firestore_client
    if _firestore_client is None:
        from google.cloud import firestore

        _firestore_client = firestore.Client(project=config.PROJECT)
    return _firestore_client.collection(config.FIRESTORE_COLLECTION)


def _blob(key: str):
    return _bucket().blob(f"{_AUDIO_PREFIX}{key}.mp3")


# ---------- metadata ----------

def _to_document(episode) -> dict:
    return asdict(episode)


def _from_document(raw: dict):
    """Tolerate both missing and unknown keys, exactly as the filesystem half
    does — a record written by an older version must still load."""
    from backend.store import Episode

    known = {f.name for f in fields(Episode)}
    return Episode(**{k: v for k, v in raw.items() if k in known})


def save_meta(episode) -> None:
    _collection().document(episode.key).set(_to_document(episode))


def load_meta(key: str):
    snapshot = _collection().document(key).get()
    if not snapshot.exists:
        return None
    return _from_document(snapshot.to_dict() or {})


def list_meta() -> list:
    """Every episode, newest first.

    Sorted here rather than by Firestore: ordering server-side on `created` would
    want a composite index, and for one user's library the whole collection is a
    few hundred small documents.
    """
    episodes = [_from_document(doc.to_dict() or {}) for doc in _collection().stream()]
    return sorted(episodes, key=lambda e: str(e.created), reverse=True)


# ---------- audio ----------

def has_audio(key: str) -> bool:
    return _blob(key).exists()


def save_audio(key: str, data: bytes) -> None:
    """Upload the episode, then drop the scratch copy of the take it replaces.

    "Neu synthetisieren" stores a second take under the same key, and
    local_audio short-circuits on the scratch file already existing — so without
    this the instance keeps serving the take that was just paid to be replaced,
    beside metadata that already describes the new one. Dropped after the upload
    rather than before: a failed upload then leaves scratch that still matches
    the object in the bucket.
    """
    _blob(key).upload_from_string(data, content_type=_CONTENT_TYPE)
    (_scratch_dir() / f"{key}.mp3").unlink(missing_ok=True)


def _scratch_dir() -> pathlib.Path:
    directory = config.CACHE_DIR / "audio"
    directory.mkdir(parents=True, exist_ok=True)
    return directory


def _prune_scratch(keep: str) -> None:
    """Delete the oldest cached audio until the scratch is under its cap.

    `keep` is the file about to be served and is never a candidate, so a request
    cannot delete the file it is answering with.
    """
    directory = _scratch_dir()
    limit = config.AUDIO_SCRATCH_MB * 1_000_000
    total = sum(p.stat().st_size for p in directory.glob("*.mp3"))
    oldest_first = sorted(
        (p for p in directory.glob("*.mp3") if p.name != keep),
        key=lambda p: p.stat().st_mtime,
    )
    for path in oldest_first:
        if total <= limit:
            return
        total -= path.stat().st_size
        path.unlink(missing_ok=True)
        logger.info("Evicted cached audio %s", path.name)


def local_audio(key: str):
    """A local path for this episode's audio, fetching it once if needed."""
    path = _scratch_dir() / f"{key}.mp3"
    if not path.exists():
        blob = _blob(key)
        if not blob.exists():
            return None
        # Atomic, so two requests arriving together cannot serve a half file.
        disk.write_bytes_atomic(path, blob.download_as_bytes())
    _prune_scratch(path.name)
    return path


def delete(key: str) -> None:
    # The object goes before the document that names it. Interrupted the other
    # way round, the audio outlives its only record and nothing in the app can
    # reach it again — it is billed forever and invisible. This order can instead
    # leave a record whose audio is gone, which the library still shows and a
    # second delete finishes off.
    #
    # So a bucket error propagates with the record still there, and DELETE
    # answers 500 rather than reporting a delete that only half happened. The
    # row staying put is the honest outcome: clicking Löschen again is the fix.
    blob = _blob(key)
    if blob.exists():
        blob.delete()
    (_scratch_dir() / f"{key}.mp3").unlink(missing_ok=True)
    _collection().document(key).delete()
