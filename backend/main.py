"""FastAPI app: the JSON API and the frontend, served from one origin.

One origin is deliberate — opening index.html as a file:// URL would make the
browser block requests to the local server (CORS). Serving both from
localhost:8000 avoids that without any exemptions.

Polling rather than one long request, because synthesis takes one to several
minutes and a single long HTTP request can hit a browser timeout after the
cost has already been incurred.
"""

import logging
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from backend import config, disk, jobs, store

logging.basicConfig(
    level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
)

FRONTEND_DIR = Path(__file__).resolve().parent.parent / "frontend"
FRONTEND = FRONTEND_DIR / "index.html"

app = FastAPI(title="URL to Podcast")


class ProcessRequest(BaseModel):
    url: str
    voice: str = config.DEFAULT_VOICE


@app.post("/process")
def process(request: ProcessRequest) -> dict:
    # Reject an unknown voice here rather than passing it through to Google,
    # which would answer with an error the user cannot interpret.
    if request.voice not in config.VOICES:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown voice. Choose one of: {', '.join(config.VOICES)}",
        )
    url = request.url.strip()
    if not url.startswith(("http://", "https://")):
        raise HTTPException(
            status_code=400, detail="URL must start with http:// or https://"
        )
    job = jobs.start(url, request.voice)
    return {"job_id": job.id}


@app.get("/status/{job_id}")
def status(job_id: str) -> dict:
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Unknown job")
    return jobs.snapshot(job)


@app.get("/audio/{audio_id}")
def audio_file(audio_id: str) -> FileResponse:
    # disk, not cache: the key being validated is a store key, and key shaping
    # belongs to neither half of the storage split.
    if not disk.is_valid_key(audio_id):
        raise HTTPException(status_code=400, detail="Invalid audio id")
    if not store.has_audio(audio_id):
        raise HTTPException(status_code=404, detail="Unknown audio id")
    # Starlette's FileResponse answers Range requests with 206, which is what
    # lets the player seek without downloading the whole episode first.
    return FileResponse(store.audio_path(audio_id), media_type=store.AUDIO_MEDIA_TYPE)


@app.get("/")
def index() -> FileResponse:
    return FileResponse(FRONTEND, media_type="text/html")


# Mounted at /static, not at /, so it cannot shadow /process, /status or
# /audio. Declared last for the same reason.
app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="static")
