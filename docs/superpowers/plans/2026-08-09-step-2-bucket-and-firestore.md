# Step 2: Episodes to a bucket and Firestore — Implementation Plan

**Goal:** Episodes stop disappearing. Audio moves to a Cloud Storage bucket, metadata to Firestore, and the narration text joins the metadata so the read-along transcript survives too. After this the deployed app keeps what it makes, which is the point the whole deployment was aiming at.

**Approach:** `backend/store.py` already isolates every read and write of a finished episode behind nine functions, so this is a second implementation behind that surface rather than a change to anything above it. The cloud half lives in its own module, imported only when a bucket is configured, which keeps the SDKs off the local path and out of the test suite entirely. Audio is served by the app rather than by temporary public links: the object is fetched into instance-local scratch on first request and handed to the same file response that already answers byte-range requests correctly, so seeking keeps working with no new code and nothing leaves the sign-in.

**Tech stack:** Python 3.14, `google-cloud-storage` 3.13, `google-cloud-firestore` 2.28 (both verified to install and import on 3.14.6), FastAPI, pytest.

---

## Context for someone who has never seen this project

Paste an article URL into a web page; a Gemini call rewrites it as spoken narration in German, English or French; Cloud Text-to-Speech synthesizes it chunk by chunk; the result is one MP3 plus a small JSON metadata record. One user, one article at a time. It runs on Cloud Run behind a Google sign-in (IAP), in a single container, in `europe-west4`, project `go-de-internal-aherzberg`.

Read before starting: `CLAUDE.md` (architecture, constraints, and the owner's communication preferences — it asks for consequences rather than implementation detail), `implementation-notes.md` (what earlier steps measured), `docs/deploy.md` (how the service is deployed and what its service account may do), and `backend/store.py`, `backend/cache.py`, `backend/disk.py`, `backend/main.py`.

**The storage split already exists and is load-bearing.** Three directories, three purposes:

- `backend/cache/` (`config.CACHE_DIR`) — regenerable scratch: the raw narration text keyed by URL and language, and per-chunk audio under `chunks/<episode key>/`. Deleting it costs only money to recompute. On Cloud Run this is an in-memory filesystem that counts against the container's memory, and it is thrown away when the instance stops. That is correct for scratch.
- `backend/episodes/` (`config.STORE_DIR`) — finished episodes: `<key>.mp3` and `<key>.json`. **This is what moves.**
- `backend/disk.py` — the shared low-level vocabulary both halves use: key hashing, key validation, atomic writes.

**What an episode is keyed by.** `store.audio_key(url, voice, language)` is a 16-character hex digest of those three joined by `|`. The same article in the same voice and language is the same episode, which is why re-submitting a URL costs nothing. `disk.is_valid_key` rejects anything that is not exactly 16 lowercase hex characters, and it is what stops a path-traversal attempt reaching the filesystem.

**What is in an episode record today** (read `store.Episode`): key, url, host, title, created (RFC-3339 UTC), voice, language, chars, words, duration, size_bytes, cost_eur, peaks (64 integers 0–100 for the waveform), chunk_seconds, chapters (`[{"title": str, "start": float}]`). Every field has a default, deliberately, so a record written by an older version still loads.

**Why the app serves the audio itself.** Signed URLs were considered and rejected: a signed URL works for anyone holding it, without signing in, until it expires — and the two advantages usually claimed for them do not exist here. Egress is the same price from the bucket or from the container, and byte-range seeking works either way. Serving through the app keeps everything behind the sign-in and needs no signing permission.

---

## Decisions this plan bakes in

Every value is decided so the plan is executable. They are listed because they are the owner's to change, and two of them are load-bearing.

- **Bucket name: `go-de-internal-aherzberg-podcast`**, single-region `europe-west4`, matching the service. Uniform bucket-level access, public access prevention on, soft delete at its 7-day default — which is the only thing standing between an accidental delete and a re-synthesis bill.
- **Firestore: the existing `(default)` database, collection `podcast_episodes`.** **Load-bearing in one direction:** a database already exists in this project, in `europe-west1`, Native mode. Do not create another — a project gets one free tier and it goes to whichever database was created first. The collection name is deliberately specific because the project is shared and something else may already use that database. The cross-region hop from `europe-west4` costs a few milliseconds on documents this small.
- **Selection by `GCS_BUCKET` alone.** If that environment variable is set, episodes go to the cloud; if it is empty, to the filesystem. One variable rather than a separate toggle, so the two cannot disagree. Paired with a fail-fast: running on Cloud Run with no bucket configured refuses to start, because silently storing episodes on an ephemeral disk is exactly the bug this step exists to fix.
- **Audio scratch cap: 200 MB** (`config.AUDIO_SCRATCH_MB`). **Load-bearing.** Fetched objects are cached on the instance so that a seek does not re-download 8 MB, but that scratch lives in the container's memory. Unbounded, listening to twenty episodes in one session would add 160 MB on top of a synthesis that already peaks near 600 MB. Raising this means raising `--memory`.
- **The narration text joins the metadata record** as `Episode.text`. It is ~10–30 KB; Firestore's document limit is 1 MiB, and the 30-minute episode ceiling caps a narration at roughly 30 KB, so the limit cannot be approached.
- **Two new dependencies in the main dependency list**, not an optional group, so the container's `uv sync --locked --no-dev` gets them without a new flag. They add 47 MB and about 250 ms of import — measured against the 1.9 s `google.genai` already costs at startup, which is why no effort is spent avoiding them. They are imported lazily anyway, so the local loop and the test suite never load them.

---

## Global Constraints

- **The test suite must not touch the network.** 263 tests, currently 4 seconds. `tests/conftest.py` has an autouse fixture that redirects every storage directory to a `tmp_path`; it must also force the filesystem backend, so no test can reach a bucket even by accident.
- **Nothing above `store.py` may learn where episodes live.** `backend/main.py` currently ends the audio route with `FileResponse(store.audio_path(...))` — that is the one place the seam leaks a filesystem path, and closing it is part of this step.
- **Never ask the bucket about itself.** The service account gets `roles/storage.objectUser`, which permits reading, writing and deleting objects but **not** `storage.buckets.get`. So construct a bucket reference (`client.bucket(name)`) and go straight to blobs; `client.get_bucket()`, `bucket.exists()` and `blob.reload()` all fetch bucket or object metadata and will fail with a permission error that looks like a credentials problem.
- No framework, no build step, no npm in the frontend. No frontend work in this step at all.
- User-facing strings in `backend/errors.py` are shown verbatim; German UI copy comes from the design and is not improvised.
- `disk.is_valid_key` stays the gate on every key arriving from the browser.

---

## File Structure

```
backend/
├── config.py       MODIFY  GCS_BUCKET, FIRESTORE_COLLECTION, AUDIO_SCRATCH_MB
├── errors.py       MODIFY  a permission message that is honest when deployed
├── store.py        MODIFY  Episode.text; delegate to the cloud when configured
├── store_cloud.py  CREATE  the bucket and Firestore half
├── jobs.py         MODIFY  put the narration on the record; the new error kind
├── tts_agent.py    MODIFY  stop reporting a permission failure as expired login
├── main.py         MODIFY  serve audio without a filesystem path; GET /export
└── pyproject.toml  MODIFY  two dependencies

tests/
├── conftest.py     MODIFY  force the filesystem backend
├── test_store.py   MODIFY  Episode.text round-trips
├── test_jobs.py    MODIFY  the narration reaches the record
└── test_api.py     MODIFY  audio still answers ranges; /export
```

---

### Task 1: Put the narration on the episode record

**Files:** modify `backend/store.py`, `backend/jobs.py`; test `tests/test_store.py`, `tests/test_jobs.py`

**Interfaces produced:** `store.Episode.text: str = ""`

**Why.** The player's read-along panel has nothing durable to read. The narration exists only in the scratch cache, keyed by URL and language — and scratch is thrown away with the container. So a library episode's transcript is blank on the deployed app after any restart. Putting the text on the record fixes it, and doing it now rather than later means the Firestore document has its final shape from the first write.

Do this before the cloud work so the round-trip is proven against the filesystem, where failures are easy to read.

- [ ] **Step 1: Write the failing tests**

In `tests/test_store.py` — add `text` to the `an_episode` helper's defaults, then:

```python
def test_the_narration_round_trips():
    episode = an_episode(text="Erster Absatz.\n\nZweiter Absatz.")
    store.save_meta(episode)
    assert store.load_meta(episode.key).text == "Erster Absatz.\n\nZweiter Absatz."


def test_a_record_written_before_the_narration_was_stored_still_loads():
    path = store.meta_path("0123456789abcdef")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('{"key": "0123456789abcdef", "title": "Alt"}', encoding="utf-8")
    assert store.load_meta("0123456789abcdef").text == ""
```

In `tests/test_jobs.py`:

```python
def test_the_stored_episode_carries_the_narration(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    episode = store.load_meta(job.audio_id)
    assert episode.text == job.text
    assert "[[" not in episode.text          # markers stripped, as spoken
```

- [ ] **Step 2: Run them and watch them fail**

Run: `uv run pytest tests/test_store.py tests/test_jobs.py -k "narration" -v`
Expected: FAIL — `TypeError: Episode.__init__() got an unexpected keyword argument 'text'`

- [ ] **Step 3: Add the field**

In `backend/store.py`, on `Episode`, after `chapters`:

```python
    # The narration as spoken, markers already stripped. On the record rather
    # than only in the scratch cache, because the cache does not survive a
    # container restart and the player's read-along panel would be blank. About
    # 10-30 KB; a Firestore document holds 1 MiB, and the episode-length ceiling
    # caps a narration well below that.
    text: str = ""
```

- [ ] **Step 4: Populate it**

In `backend/jobs.py`, find where `store.Episode(...)` is constructed and add `text=parsed.text` — the same string already assigned to `job.text`, which is the narration with markers removed. Read the construction first; do not reorder the other fields.

- [ ] **Step 5: Run the whole suite**

Run: `uv run pytest -q`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add backend/store.py backend/jobs.py tests/
git commit -m "feat: keep the narration with the episode, not only in scratch"
```

---

### Task 2: Tell the truth when a permission is missing

**Files:** modify `backend/errors.py`, `backend/tts_agent.py`, `backend/jobs.py`; test `tests/test_tts_agent.py`, `tests/test_jobs.py`

**Interfaces produced:**
- `errors.NOT_PERMITTED` — a new user-facing string
- `error_kind` gains the value `"permission"`
- `config.ON_CLOUD_RUN` — `True` when the `K_SERVICE` environment variable is set

**Why.** `tts_agent` turns both 401 and 403 into `errors.AUTH_EXPIRED`, whose text is *"Google credentials expired. Please run: gcloud auth application-default login"*, and the error card offers a button to copy that command. Locally that is exactly right. Deployed it is a lie in three ways at once: the container uses a service account that does not expire, the command cannot be run there, and the real cause — a missing IAM role or a disabled API — is somewhere else entirely. It is also the error a first deploy is most likely to hit.

A 401 really is an expired credential. A **403 is a permission problem**, and it deserves its own message. On Cloud Run, say so.

- [ ] **Step 1: Write the failing tests**

In `tests/test_tts_agent.py`:

```python
def test_a_403_is_reported_as_a_permission_problem_not_an_expired_login(monkeypatch):
    monkeypatch.setattr(config, "ON_CLOUD_RUN", True)
    monkeypatch.setattr(
        tts_agent.requests, "post", lambda *a, **k: fake_http_response(403)
    )
    with pytest.raises(errors.PipelineError) as caught:
        tts_agent.synthesize_chunk("Ein Satz.", "Iapetus", "token")
    assert str(caught.value) == errors.NOT_PERMITTED
    assert "gcloud auth" not in str(caught.value)


def test_a_401_is_still_an_expired_login(monkeypatch):
    monkeypatch.setattr(config, "ON_CLOUD_RUN", True)
    monkeypatch.setattr(
        tts_agent.requests, "post", lambda *a, **k: fake_http_response(401)
    )
    with pytest.raises(errors.PipelineError) as caught:
        tts_agent.synthesize_chunk("Ein Satz.", "Iapetus", "token")
    assert str(caught.value) == errors.AUTH_EXPIRED


def test_locally_a_403_still_suggests_the_login_command(monkeypatch):
    # On a laptop a 403 usually IS a stale ADC session, and the command helps.
    monkeypatch.setattr(config, "ON_CLOUD_RUN", False)
    monkeypatch.setattr(
        tts_agent.requests, "post", lambda *a, **k: fake_http_response(403)
    )
    with pytest.raises(errors.PipelineError) as caught:
        tts_agent.synthesize_chunk("Ein Satz.", "Iapetus", "token")
    assert str(caught.value) == errors.AUTH_EXPIRED
```

`fake_http_response` is the factory in `tests/conftest.py`; read its signature rather than writing another.

In `tests/test_jobs.py`:

```python
def test_a_permission_failure_gets_its_own_error_kind(monkeypatch, stub_pipeline):
    def refuse(*args, **kwargs):
        raise errors.PipelineError(errors.NOT_PERMITTED)

    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", refuse)
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert job.error_kind == "permission"
```

- [ ] **Step 2: Run them and watch them fail**

Run: `uv run pytest tests/test_tts_agent.py -k "permission or expired_login" -v`
Expected: FAIL — `AttributeError: module 'backend.errors' has no attribute 'NOT_PERMITTED'`

- [ ] **Step 3: Add the signal and the message**

In `backend/config.py`, near the top:

```python
# Cloud Run always sets K_SERVICE. Its absence is what marks a local run, and it
# is used rather than a flag of our own because a flag can be set wrongly and
# this cannot.
ON_CLOUD_RUN = bool(os.environ.get("K_SERVICE"))
```

In `backend/errors.py`, beside the others:

```python
# Deployed, the container uses a service account that does not expire, so
# "credentials expired" is never the right diagnosis and the gcloud command it
# suggests cannot even be run there. A 403 means a role is missing or an API is
# not enabled.
NOT_PERMITTED = (
    "The server is not allowed to call this Google API. "
    "Check the service account's roles and that the API is enabled."
)
```

- [ ] **Step 4: Split 401 from 403**

In `backend/tts_agent.py`, the branch that currently treats both alike becomes:

```python
    if response.status_code == 401:
        raise errors.PipelineError(errors.AUTH_EXPIRED)
    if response.status_code == 403:
        # Locally a 403 is usually a stale ADC session and the command helps.
        # Deployed it cannot be, so say what it actually is.
        raise errors.PipelineError(
            errors.NOT_PERMITTED if config.ON_CLOUD_RUN else errors.AUTH_EXPIRED
        )
```

Add `errors.NOT_PERMITTED: "permission"` to `_ERROR_KINDS` in `backend/jobs.py`.

- [ ] **Step 5: Give the new kind a card**

In `frontend/app.js`, the error table keyed by `error_kind` gains a `permission` entry: a German tag along the lines of "Keine Berechtigung", a line explaining that the server is missing a permission and that this is a configuration problem rather than something to retry, and **no copy button** — there is no command to copy. Read how the existing entries are shaped and match them; the `auth` entry's `copy` flag is what must not be set here.

- [ ] **Step 6: Run the whole suite**

Run: `uv run pytest -q`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add backend/ frontend/app.js tests/
git commit -m "fix: a missing permission no longer claims the login expired"
```

---

### Task 3: The cloud half

**Files:** create `backend/store_cloud.py`; modify `backend/config.py`, `pyproject.toml`, `tests/conftest.py`

**Interfaces produced** — the same names `store.py` exposes, so delegation is mechanical:

- `store_cloud.has_audio(key) -> bool`
- `store_cloud.save_audio(key, data: bytes) -> None`
- `store_cloud.local_audio(key) -> Path | None` — fetches the object into scratch and returns the path, or `None` if the object does not exist
- `store_cloud.save_meta(episode) -> None`
- `store_cloud.load_meta(key) -> Episode | None`
- `store_cloud.list_meta() -> list[Episode]`
- `store_cloud.delete(key) -> None`
- `config.GCS_BUCKET`, `config.FIRESTORE_COLLECTION`, `config.AUDIO_SCRATCH_MB`

**Why a separate module rather than branches inside each function.** Two reasons, both practical: the SDK imports stay off the local path entirely, so the test suite cannot reach a network even by mistake; and each half reads as one coherent thing instead of nine two-branch functions.

**Why `local_audio` instead of exposing a path.** The audio route needs a real file so that the existing file response keeps answering byte-range requests — that is what makes seeking work, and reimplementing it is the one thing this step is trying to avoid. So the cloud half fetches the object once into instance-local scratch and hands back a path. The filesystem half already has a path. Both satisfy the same signature.

- [ ] **Step 1: Add the dependencies and the settings**

```bash
uv add google-cloud-storage google-cloud-firestore
```

In `backend/config.py`:

```python
# Set to a bucket name to keep episodes in the cloud; empty means the local
# filesystem. One setting rather than a separate on/off flag, so the two cannot
# disagree about where episodes live.
GCS_BUCKET = os.environ.get("GCS_BUCKET", "")

# The project's Firestore database is shared, so the collection name is specific.
FIRESTORE_COLLECTION = os.environ.get("FIRESTORE_COLLECTION", "podcast_episodes")

# Objects fetched from the bucket are cached on the instance so that seeking does
# not re-download the whole episode. That scratch is in the container's memory,
# so it is capped. Raising this means raising the deployed --memory.
AUDIO_SCRATCH_MB = 200
```

- [ ] **Step 2: Keep the tests offline**

In `tests/conftest.py`, inside the existing autouse `temporary_cache` fixture, add:

```python
    # No test may reach a bucket, whether or not the shell has GCS_BUCKET set.
    monkeypatch.setattr(config, "GCS_BUCKET", "")
```

- [ ] **Step 3: Write the failing tests**

Create `tests/test_store_cloud.py`. These test the parts that need no network — the document conversion and the scratch bound:

```python
import pathlib
import time

from backend import config, store, store_cloud


def test_an_episode_survives_a_document_round_trip():
    episode = store.Episode(
        key="0123456789abcdef", url="https://example.com/a", host="example.com",
        title="Ein Titel", created="2026-08-09T10:00:00Z", voice="Iapetus",
        language="de", chars=100, words=20, duration=61.5, size_bytes=4096,
        cost_eur=0.02, peaks=[0, 50, 100], chunk_seconds=[30.5, 31.0],
        chapters=[{"title": "Eins", "start": 0.0}, {"title": "Zwei", "start": 30.5}],
        text="Erster Absatz.\n\nZweiter Absatz.",
    )
    assert store_cloud._from_document(store_cloud._to_document(episode)) == episode


def test_a_document_missing_newer_fields_still_loads():
    loaded = store_cloud._from_document({"key": "0123456789abcdef", "title": "Alt"})
    assert loaded.title == "Alt"
    assert loaded.text == ""
    assert loaded.chapters == []


def test_the_scratch_is_pruned_to_its_cap(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "AUDIO_SCRATCH_MB", 24)
    monkeypatch.setattr(store_cloud, "_scratch_dir", lambda: tmp_path)
    for index in range(5):
        path = tmp_path / f"{index:016x}.mp3"
        path.write_bytes(b"x" * 8_000_000)
        import os
        os.utime(path, (time.time() - (5 - index) * 100,) * 2)   # index 0 oldest
    keep = f"{4:016x}.mp3"
    store_cloud._prune_scratch(keep)
    remaining = sorted(p.name for p in tmp_path.glob("*.mp3"))
    assert keep in remaining                                  # never evict what is being served
    assert len(remaining) == 3                                # 24 MB of 8 MB files
    assert f"{0:016x}.mp3" not in remaining                   # oldest went first


def test_pruning_never_deletes_the_file_being_served(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "AUDIO_SCRATCH_MB", 1)
    monkeypatch.setattr(store_cloud, "_scratch_dir", lambda: tmp_path)
    keep = f"{7:016x}.mp3"
    (tmp_path / keep).write_bytes(b"x" * 8_000_000)
    store_cloud._prune_scratch(keep)
    assert (tmp_path / keep).exists()
```

- [ ] **Step 4: Run them and watch them fail**

Run: `uv run pytest tests/test_store_cloud.py -v`
Expected: FAIL — `ImportError: cannot import name 'store_cloud' from 'backend'`

- [ ] **Step 5: Write the module**

Create `backend/store_cloud.py`:

```python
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
    _blob(key).upload_from_string(data, content_type=_CONTENT_TYPE)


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
    _collection().document(key).delete()
    blob = _blob(key)
    if blob.exists():
        blob.delete()
    (_scratch_dir() / f"{key}.mp3").unlink(missing_ok=True)
```

- [ ] **Step 6: Run the tests**

Run: `uv run pytest tests/test_store_cloud.py -v`
Expected: PASS, 4 tests

- [ ] **Step 7: Run the whole suite and confirm it is still offline**

Run: `uv run pytest -q`
Expected: PASS. The run must stay around four seconds — if it slows noticeably, something is constructing a cloud client.

- [ ] **Step 8: Commit**

```bash
git add backend/store_cloud.py backend/config.py pyproject.toml uv.lock tests/
git commit -m "feat: the bucket and Firestore half of the episode store"
```

---

### Task 4: Delegate, and close the seam in the audio route

**Files:** modify `backend/store.py`, `backend/main.py`; test `tests/test_store.py`, `tests/test_api.py`

**Interfaces produced:**
- `store.local_audio(key) -> Path | None` — the filesystem half returns its own path if the file exists
- `store.audio_path` becomes internal to the filesystem half; nothing outside `store.py` calls it
- `GET /export` returns every metadata record as one JSON document

**Why `/export`.** It is the only backup story. Deleted bucket objects are recoverable for seven days by default, but a lost Firestore document is not, and two of its fields cannot be recomputed from the audio: the title and the creation date. Everything else — peaks, duration, size, chunk durations — can be derived again from the MP3. Three lines for the one thing that is genuinely irreplaceable.

- [ ] **Step 1: Write the failing tests**

In `tests/test_store.py`:

```python
def test_local_audio_returns_a_path_when_the_file_exists():
    store.save_audio("0123456789abcdef", b"bytes")
    path = store.local_audio("0123456789abcdef")
    assert path is not None and path.read_bytes() == b"bytes"


def test_local_audio_returns_none_when_it_does_not():
    assert store.local_audio("0123456789abcdef") is None


def test_the_cloud_half_is_used_when_a_bucket_is_configured(monkeypatch):
    calls = []
    monkeypatch.setattr(config, "GCS_BUCKET", "some-bucket")
    monkeypatch.setattr(store, "_cloud", lambda: _FakeCloud(calls))
    store.save_audio("0123456789abcdef", b"bytes")
    store.load_meta("0123456789abcdef")
    assert calls == ["save_audio", "load_meta"]


class _FakeCloud:
    def __init__(self, calls):
        self.calls = calls

    def __getattr__(self, name):
        def record(*args, **kwargs):
            self.calls.append(name)
            return None
        return record
```

In `tests/test_api.py`:

```python
def test_audio_still_answers_a_range_request(client):
    from backend import store

    store.save_audio("0123456789abcdef", bytes(range(256)) * 100)
    response = client.get("/audio/0123456789abcdef", headers={"Range": "bytes=100-199"})
    assert response.status_code == 206
    assert response.headers["content-range"] == "bytes 100-199/25600"
    assert len(response.content) == 100


def test_export_returns_every_record(client):
    from backend import store

    store.save_meta(store.Episode(key="a" * 16, title="Eins", created="2026-08-01T00:00:00Z"))
    store.save_meta(store.Episode(key="b" * 16, title="Zwei", created="2026-08-02T00:00:00Z"))
    payload = client.get("/export").json()
    assert [e["title"] for e in payload["episodes"]] == ["Zwei", "Eins"]   # newest first


def test_export_of_an_empty_library_is_an_empty_list(client):
    assert client.get("/export").json() == {"episodes": []}
```

- [ ] **Step 2: Run them and watch them fail**

Run: `uv run pytest tests/test_store.py tests/test_api.py -k "local_audio or cloud_half or export" -v`
Expected: FAIL — `AttributeError: module 'backend.store' has no attribute 'local_audio'`

- [ ] **Step 3: Delegate from `store.py`**

Add near the top of `backend/store.py`:

```python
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
```

Then give each public function a two-line delegation at the top. For example:

```python
def save_audio(key: str, data: bytes) -> None:
    cloud = _cloud()
    if cloud:
        return cloud.save_audio(key, data)
    disk.write_bytes_atomic(audio_path(key), data)
```

Do this for `has_audio`, `save_audio`, `save_meta`, `load_meta`, `list_meta`, `delete`, and add `local_audio`:

```python
def local_audio(key: str):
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
```

`is_complete` needs no branch — it is already built from `has_audio` and `load_meta`, which now both delegate.

Add a fail-fast at the bottom of `backend/config.py`:

```python
# Deployed without a bucket, episodes would land on an in-memory filesystem and
# vanish with the container — the exact bug the bucket exists to fix, and a
# silent one. Refuse to start instead.
if ON_CLOUD_RUN and not GCS_BUCKET:
    raise RuntimeError(
        "Running on Cloud Run with no GCS_BUCKET set: episodes would be lost. "
        "Set GCS_BUCKET on the service."
    )
```

- [ ] **Step 4: Close the seam in the route**

In `backend/main.py`, the audio route becomes:

```python
@app.get("/audio/{audio_id}")
def audio_file(audio_id: str) -> FileResponse:
    # disk, not cache: the key being validated is a store key, and key shaping
    # belongs to neither half of the storage split.
    if not disk.is_valid_key(audio_id):
        raise HTTPException(status_code=400, detail="Invalid audio id")
    path = store.local_audio(audio_id)
    if path is None:
        raise HTTPException(status_code=404, detail="Unknown audio id")
    # Starlette's FileResponse answers Range requests with 206, which is what
    # lets the player seek without downloading the whole episode first. That is
    # why the store hands back a file rather than a stream.
    return FileResponse(path, media_type=store.AUDIO_MEDIA_TYPE)
```

and add:

```python
@app.get("/export")
def export() -> dict:
    """Every metadata record, for keeping a copy somewhere.

    The audio is recoverable — a deleted bucket object comes back for seven days,
    and everything measured from it can be recomputed. A lost record cannot be:
    the title and the creation date exist nowhere else.
    """
    return {"episodes": [asdict(episode) for episode in store.list_meta()]}
```

with `from dataclasses import asdict` added to the imports.

- [ ] **Step 5: Run the whole suite**

Run: `uv run pytest -q`
Expected: PASS

- [ ] **Step 6: Confirm nothing outside the store touches a path**

Run: `grep -rn "audio_path\|STORE_DIR" backend/ --include=*.py | grep -v "^backend/store.py\|^backend/config.py"`
Expected: no output. If anything appears, the seam still leaks.

- [ ] **Step 7: Commit**

```bash
git add backend/store.py backend/main.py backend/config.py tests/
git commit -m "feat: route episode storage through one seam; add /export"
```

---

### Task 5: Create the cloud resources and deploy

**Files:** modify `docs/deploy.md`

Nothing here is testable locally; it is the part that needs the owner's project permissions.

- [ ] **Step 1: Create the bucket**

```bash
gcloud storage buckets create gs://go-de-internal-aherzberg-podcast --location=europe-west4 --uniform-bucket-level-access --public-access-prevention
```

- [ ] **Step 2: Confirm the Firestore database, and protect it**

A `(default)` database already exists in this project, in `europe-west1`, Native mode. Confirm, then turn on delete protection — a project gets one free-tier database and this one is shared with whatever else lives in the project:

```bash
gcloud firestore databases list --format='table(name,locationId,type)'
```

```bash
gcloud firestore databases update --database='(default)' --delete-protection
```

Do **not** create a second database.

- [ ] **Step 3: Grant the two roles the runtime account now needs**

```bash
SA=podcast-run@go-de-internal-aherzberg.iam.gserviceaccount.com
```

```bash
gcloud storage buckets add-iam-policy-binding gs://go-de-internal-aherzberg-podcast --member="serviceAccount:$SA" --role=roles/storage.objectUser
```

```bash
gcloud projects add-iam-policy-binding go-de-internal-aherzberg --member="serviceAccount:$SA" --role=roles/datastore.user --condition=None
```

`roles/storage.objectUser` is granted **on the bucket**, not the project, and deliberately does not include `storage.buckets.get` — which is why the code never asks the bucket about itself.

- [ ] **Step 4: Enable the two APIs**

```bash
gcloud services enable storage.googleapis.com firestore.googleapis.com
```

- [ ] **Step 5: Redeploy with the bucket configured**

```bash
gcloud beta run deploy url-zu-podcast --source . --region europe-west4 --update-env-vars GCS_BUCKET=go-de-internal-aherzberg-podcast
```

`--update-env-vars` rather than `--set-env-vars`, which would drop the three variables already set.

- [ ] **Step 6: Verify on the deployed service**

1. Make one real episode. It costs the usual ~0.15–0.25 €.
2. `gcloud storage ls gs://go-de-internal-aherzberg-podcast/episodes/` shows one object.
3. `gcloud firestore documents list --collection-ids=podcast_episodes` — or the console — shows one document carrying the narration text.
4. **The point of the whole step:** wait for the container to sleep (or `gcloud run services update url-zu-podcast --region=europe-west4 --update-env-vars WAKE=1` to force a new revision), then reload the site and confirm the episode's audio still plays. Before this step it would have been gone.
5. Seeking still works, in the browser console on the deployed site, with a real key:
   ```javascript
   fetch('/audio/PASTE_KEY', {headers: {Range: 'bytes=0-1023'}}).then(r => console.log(r.status, r.headers.get('content-range')))
   ```
   Expect `206` and a `content-range`. This is the one thing the fetch-to-scratch approach could break, and the player in the next step rests on it.
6. `GET /export` in the browser returns the record.

- [ ] **Step 7: Update the runbook**

In `docs/deploy.md`: add the bucket, the Firestore confirmation, the two roles, the two APIs and `GCS_BUCKET` to the deploy command. Remove the line under "Not in this deploy, on purpose" that says the bucket and Firestore come next — they are here. Keep the warning about the misleading auth error but note that a 403 now reports itself honestly.

- [ ] **Step 8: Update the notes and commit**

`implementation-notes.md` gains a `## Step 2` section: that the narration now lives on the record and why, the decision to serve audio through the app rather than by signed URL, the `storage.objectUser` trap about never asking the bucket about itself, and what the first cross-restart episode proved.

```bash
git add docs/ implementation-notes.md
git commit -m "docs: bucket and Firestore in the runbook"
```

---

## Verification

- [ ] `uv run pytest -q` passes — 263 before, roughly 280 after — and still runs in about four seconds with no network access
- [ ] With `GCS_BUCKET` empty, everything behaves exactly as before: episodes in `backend/episodes/`, audio served from there, ranges answered with 206
- [ ] `grep -rn "audio_path\|STORE_DIR" backend/ --include=*.py` mentions only `store.py` and `config.py`
- [ ] An episode's narration is on its record, and a record written before this step still loads with an empty one
- [ ] A 403 from the speech API reports a permission problem when `ON_CLOUD_RUN`, an expired login when not, and a 401 always reports an expired login
- [ ] The permission error card shows no "copy the command" button
- [ ] Starting on Cloud Run with no `GCS_BUCKET` refuses to start rather than storing episodes where they will vanish
- [ ] The audio scratch never exceeds its cap, and never evicts the file being served
- [ ] On the deployed service: one real episode still plays after the container has been replaced
- [ ] Seeking on the deployed service returns 206 with a `content-range`
- [ ] `GET /export` returns the records, newest first

## Deliberately excluded

- **Signed URLs.** They would put episode audio outside the sign-in — a URL that works for anyone holding it — and the two advantages usually claimed do not apply: egress costs the same either way, and byte-range seeking works either way.
- **A second Firestore database.** A project gets one free-tier database and `(default)` already exists. A named database would claim nothing extra and split the library across two places.
- **Server-side filtering or ordering in Firestore.** Ordering on `created` server-side would want a composite index; one user's library is a few hundred small documents and sorts in memory.
- **Scheduled Firestore backups.** They cost storage and live in the same region as the database they protect. `GET /export` plus a file the owner saves is the proportionate answer for a few hundred sub-kilobyte records.
- **Moving the per-chunk audio cache to the bucket.** Confirmed with the owner: a job killed mid-synthesis re-pays. The chunk cache stays local and ephemeral, which is what it is for.
- **The library and player screens.** They are the next step; this one only makes the data durable. `list_meta` gains no HTTP route here beyond `/export`.
- **The "spent this month" figure** deferred out of the approval dialog. It becomes computable once records persist, but it belongs to the screen that shows it.
