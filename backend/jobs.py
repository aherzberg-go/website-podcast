"""Job records and the pipeline that fills them in.

Jobs live in a dictionary in process memory and the work runs in a background
thread. For one user on a laptop, a database or a queue would be ceremony
without benefit. Finished results, by contrast, live on disk and survive a
restart.
"""

import datetime
import logging
import re
import threading
import urllib.parse
import uuid
from dataclasses import dataclass

from backend import (
    audio,
    cache,
    config,
    content_agent,
    encode,
    errors,
    pricing,
    store,
    tts_agent,
)

logger = logging.getLogger(__name__)

# Every user-visible status string, in one place.
STAGES = {
    "fetching": "Fetching article…",
    "synthesizing": "Synthesizing, chunk {done} of {total}…",
    "encoding": "Encoding audio…",
    "done": "Done",
}

_FETCH_SHARE = 0.1  # fraction of the progress bar spent on Step A
_ENCODE_SHARE = 0.05  # and the tail spent turning WAV into MP3


@dataclass
class Job:
    id: str
    state: str = "pending"  # pending | running | done | error
    stage: str = ""
    progress: float = 0.0
    text: str | None = None
    audio_id: str | None = None
    error: str | None = None


_jobs: dict[str, Job] = {}
_lock = threading.Lock()


def create() -> Job:
    job = Job(id=uuid.uuid4().hex)
    with _lock:
        _jobs[job.id] = job
    return job


def get(job_id: str) -> Job | None:
    with _lock:
        return _jobs.get(job_id)


def snapshot(job: Job) -> dict:
    """The /status payload. Optional fields appear only once they are set."""
    payload = {"state": job.state, "stage": job.stage, "progress": job.progress}
    if job.text is not None:
        payload["text"] = job.text
    if job.audio_id is not None:
        payload["audio_id"] = job.audio_id
    if job.error is not None:
        payload["error"] = job.error
    return payload


def _host(url: str) -> str:
    return urllib.parse.urlparse(url).netloc


def _title_from_url(url: str) -> str:
    """A readable stand-in until Phase 3 has the model supply a real title.

    The library needs something to show, and a hash is not it.
    """
    parsed = urllib.parse.urlparse(url)
    slug = parsed.path.rstrip("/").rsplit("/", 1)[-1]
    slug = re.sub(r"\.\w{1,5}$", "", slug)  # drop .html, .php, .aspx
    words = re.split(r"[-_]+", slug)
    title = " ".join(word.capitalize() for word in words if word)
    return title or parsed.netloc


def _narration(url: str, language: str) -> str:
    """Step A, with its cache checked first."""
    key = cache.text_key(url, language)
    cached = cache.read_text(key)
    if cached is not None:
        logger.info("Narration served from cache")
        return cached
    text = content_agent.fetch_narration(url)
    cache.write_text(key, text)
    return text


def _episode(
    key: str,
    url: str,
    voice: str,
    language: str,
    text: str,
    wav: bytes,
    mp3: bytes,
    chunk_seconds: list[float],
) -> store.Episode:
    duration = encode.duration_seconds(wav)
    return store.Episode(
        key=key,
        url=url,
        host=_host(url),
        title=_title_from_url(url),
        created=datetime.date.today().isoformat(),
        voice=voice,
        language=language,
        chars=len(text),
        words=len(text.split()),
        duration=duration,
        size_bytes=len(mp3),
        cost_eur=pricing.actual_total_eur(duration, len(text)),
        peaks=encode.peaks(wav),
        chunk_seconds=chunk_seconds,
    )


def run(job: Job, url: str, voice: str, language: str = config.DEFAULT_LANGUAGE) -> None:
    """The whole pipeline. Never raises — failures land in job.error."""
    try:
        job.state = "running"
        job.stage = STAGES["fetching"]
        job.progress = 0.0

        text = _narration(url, language)
        job.text = text

        audio_id = store.audio_key(url, voice, language)
        # Both halves have to be there, not just the audio. An MP3 whose
        # metadata write never landed is an episode the library cannot see, and
        # short-circuiting on the file alone means nothing would ever repair it.
        if not (store.has_audio(audio_id) and store.load_meta(audio_id) is not None):
            chunks = audio.chunk_text(text)
            logger.info("Synthesizing %d chunk(s) with voice %s", len(chunks), voice)

            span = 1 - _FETCH_SHARE - _ENCODE_SHARE

            def report(done: int, total: int) -> None:
                job.stage = STAGES["synthesizing"].format(done=done, total=total)
                job.progress = _FETCH_SHARE + span * done / total

            job.stage = STAGES["synthesizing"].format(done=0, total=len(chunks))
            job.progress = _FETCH_SHARE
            blobs = tts_agent.synthesize_all(
                chunks, voice, language, on_progress=report, scope=audio_id
            )

            job.stage = STAGES["encoding"]
            job.progress = 1 - _ENCODE_SHARE
            wav = audio.concat_wav(blobs)
            mp3 = encode.to_mp3(wav)

            # Audio first, then metadata: a record pointing at a file that does
            # not exist is worse than a file with no record.
            store.save_audio(audio_id, mp3)
            try:
                store.save_meta(
                    _episode(
                        audio_id,
                        url,
                        voice,
                        language,
                        text,
                        wav,
                        mp3,
                        [encode.blob_seconds(blob) for blob in blobs],
                    )
                )
            except BaseException:
                # BaseException on purpose: a shutdown signal is exactly the
                # case worth cleaning up after. Half an episode must not
                # survive the failure that produced it.
                store.delete(audio_id)
                raise
            cache.clear_chunks(audio_id)

        job.audio_id = audio_id
        job.stage = STAGES["done"]
        job.progress = 1.0
        job.state = "done"
    except errors.PipelineError as exc:
        logger.warning("Job %s failed: %s", job.id, exc)
        job.error = str(exc)
        job.state = "error"
    except Exception:  # nothing may escape into the thread
        logger.exception("Job %s crashed", job.id)
        job.error = errors.SYNTHESIS_FAILED
        job.state = "error"


def start(url: str, voice: str, language: str = config.DEFAULT_LANGUAGE) -> Job:
    job = create()
    threading.Thread(
        target=run, args=(job, url, voice, language), daemon=True
    ).start()
    return job
