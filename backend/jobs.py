"""Job records and the pipeline that fills them in.

Jobs live in a dictionary in process memory and the work runs in a background
thread. For one user on a laptop, a database or a queue would be ceremony
without benefit. Finished results, by contrast, live on disk and survive a
restart.
"""

import logging
import threading
import uuid
from dataclasses import dataclass

from backend import audio, cache, content_agent, errors, tts_agent

logger = logging.getLogger(__name__)

# Every user-visible status string, in one place.
STAGES = {
    "fetching": "Fetching article…",
    "synthesizing": "Synthesizing, chunk {done} of {total}…",
    "done": "Done",
}

_FETCH_SHARE = 0.1  # fraction of the progress bar spent on Step A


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


def _narration(url: str) -> str:
    """Step A, with its cache checked first."""
    key = cache.text_key(url)
    cached = cache.read_text(key)
    if cached is not None:
        logger.info("Narration served from cache")
        return cached
    text = content_agent.fetch_narration(url)
    cache.write_text(key, text)
    return text


def run(job: Job, url: str, voice: str) -> None:
    """The whole pipeline. Never raises — failures land in job.error."""
    try:
        job.state = "running"
        job.stage = STAGES["fetching"]
        job.progress = 0.0

        text = _narration(url)
        job.text = text

        audio_id = cache.audio_key(url, voice)
        if not cache.has_audio(audio_id):
            chunks = audio.chunk_text(text)
            logger.info("Synthesizing %d chunk(s) with voice %s", len(chunks), voice)

            def report(done: int, total: int) -> None:
                job.stage = STAGES["synthesizing"].format(done=done, total=total)
                job.progress = _FETCH_SHARE + (1 - _FETCH_SHARE) * done / total

            job.stage = STAGES["synthesizing"].format(done=0, total=len(chunks))
            job.progress = _FETCH_SHARE
            blobs = tts_agent.synthesize_all(chunks, voice, on_progress=report)
            cache.write_audio(audio_id, audio.concat_wav(blobs))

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


def start(url: str, voice: str) -> Job:
    job = create()
    threading.Thread(target=run, args=(job, url, voice), daemon=True).start()
    return job
