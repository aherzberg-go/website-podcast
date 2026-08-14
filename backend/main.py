"""FastAPI app: the JSON API and the frontend, served from one origin.

One origin is deliberate — opening index.html as a file:// URL would make the
browser block requests to the local server (CORS). Serving both from
localhost:8000 avoids that without any exemptions.

Polling rather than one long request, because synthesis takes one to several
minutes and a single long HTTP request can hit a browser timeout after the
cost has already been incurred.
"""

import logging
from dataclasses import asdict
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend import config, disk, jobs, personas, store

logging.basicConfig(
    level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
)

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
FRONTEND = FRONTEND_DIR / "index.html"

# "revalidate every time", not "never store". Left to itself the browser guesses
# a freshness lifetime from the file's age, which after a deploy can hand the
# user a new index.html driven by an app.js up to two days old — controls that
# do nothing, and no visible reason why. The conditional request still answers
# 304 for unchanged files, so this costs three round trips on a page load.
_NO_CACHE = {"Cache-Control": "no-cache"}

app = FastAPI(title="URL to Podcast")


class ProcessRequest(BaseModel):
    url: str
    voice: str = config.DEFAULT_VOICE
    language: str = config.DEFAULT_LANGUAGE
    # The narration style. Defaults to the one every episode so far was made in,
    # so a client that does not send this keeps working unchanged.
    persona: str = personas.DEFAULT
    # Pause after the fetch and wait for POST /confirm before buying any speech.
    # On by default: the safe answer is the one you get by saying nothing.
    confirm: bool = True
    # "Neu synthetisieren": buy the speech again even though this exact episode
    # is already stored. Off by default — a re-submitted URL must keep costing
    # nothing — and it still goes through the approval gate, because it spends
    # the full amount a first run would.
    force: bool = False


class ConfirmRequest(BaseModel):
    proceed: bool


@app.post("/process")
def process(request: ProcessRequest) -> dict:
    # Reject an unknown voice here rather than passing it through to Google,
    # which would answer with an error the user cannot interpret.
    if request.voice not in config.VOICES:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown voice. Choose one of: {', '.join(config.VOICES)}",
        )
    if request.language not in config.LANGUAGES:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown language. Choose one of: {', '.join(config.LANGUAGES)}",
        )
    if request.persona not in personas.PERSONAS:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown persona. Choose one of: {', '.join(personas.PERSONAS)}",
        )
    url = request.url.strip()
    if not url.startswith(("http://", "https://")):
        raise HTTPException(
            status_code=400, detail="URL must start with http:// or https://"
        )
    job = jobs.start(
        url,
        request.voice,
        request.language,
        request.persona,
        request.confirm,
        request.force,
    )
    return {"job_id": job.id}


@app.post("/confirm/{job_id}")
def confirm(job_id: str, request: ConfirmRequest) -> dict:
    """Answer a job parked for approval. Nothing has been bought until this."""
    if jobs.get(job_id) is None:
        raise HTTPException(status_code=404, detail="Unknown job")
    if not jobs.confirm(job_id, request.proceed):
        # Known job, but past the point where an answer means anything.
        raise HTTPException(
            status_code=409, detail="This job is not waiting for approval"
        )
    return {"ok": True}


@app.get("/status/{job_id}")
def status(job_id: str) -> dict:
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Unknown job")
    return jobs.snapshot(job)


@app.get("/text/{job_id}")
def text(job_id: str) -> dict:
    """The narration, fetched once instead of ridden along on every poll.

    A known job whose narration has not arrived yet answers 200 with null: the
    job exists, its text does not, and that is a different situation from a job
    this process has never heard of — which is what a restart looks like, and
    the UI has to react differently to it.
    """
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Unknown job")
    return {"text": job.text}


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


# The narration is the largest thing on a record and no library row shows it.
# Twenty episodes would otherwise ship a few hundred kilobytes of prose.
_LIST_OMITS = {"text"}


@app.get("/episodes")
def episodes() -> dict:
    """Every stored episode, newest first, without the narration."""
    return {
        "episodes": [
            {k: v for k, v in asdict(episode).items() if k not in _LIST_OMITS}
            for episode in store.list_meta()
        ]
    }


def _episode_or_refuse(key: str) -> store.Episode:
    """The record, or the right refusal. Both episode routes go through here so
    that a malformed key and an unknown one cannot come to mean different things
    depending on which route you asked."""
    if not disk.is_valid_key(key):
        raise HTTPException(status_code=400, detail="Invalid episode id")
    found = store.load_meta(key)
    if found is None:
        raise HTTPException(status_code=404, detail="Unknown episode")
    return found


@app.get("/episodes/{key}")
def episode(key: str) -> dict:
    """One episode, whole — this is the only place the narration is served."""
    return asdict(_episode_or_refuse(key))


@app.delete("/episodes/{key}")
def delete_episode(key: str) -> dict:
    _episode_or_refuse(key)
    store.delete(key)
    return {"ok": True}


@app.get("/export")
def export() -> dict:
    """Every metadata record, for keeping a copy somewhere.

    The audio is recoverable — a deleted bucket object comes back for seven days,
    and everything measured from it can be recomputed. A lost record cannot be:
    the title and the creation date exist nowhere else.
    """
    return {"episodes": [asdict(episode) for episode in store.list_meta()]}


@app.get("/")
def index() -> FileResponse:
    return FileResponse(FRONTEND, media_type="text/html", headers=_NO_CACHE)


class RevalidatedStatic(StaticFiles):
    """StaticFiles that asks the browser to check back every time.

    file_response is the one place every served file passes through, 304s
    included, and Cache-Control is one of the headers a 304 is allowed to carry
    — so setting it here covers both answers.
    """

    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers.update(_NO_CACHE)
        return response


# Mounted at /static, not at /, so it cannot shadow /process, /status or
# /audio. Declared last for the same reason.
app.mount("/static", RevalidatedStatic(directory=FRONTEND_DIR), name="static")
