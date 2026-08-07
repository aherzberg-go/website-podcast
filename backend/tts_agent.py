"""Step B: turn German narration chunks into speech.

Cloud Text-to-Speech v1beta1, called over plain REST. The v1beta1 endpoint is
required for `input.prompt` (the style instruction), and Gemini TTS is not
reachable through Vertex AI at all.
"""

import base64
import logging
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import google.auth
import google.auth.transport.requests
import requests

from backend import config, errors

logger = logging.getLogger(__name__)

_SCOPES = ["https://www.googleapis.com/auth/cloud-platform"]
_REQUEST_TIMEOUT = 300  # a single chunk takes roughly 90 seconds


def access_token() -> str:
    """Get a bearer token from Application Default Credentials."""
    try:
        credentials, _ = google.auth.default(scopes=_SCOPES)
        credentials.refresh(google.auth.transport.requests.Request())
        return credentials.token
    except Exception as exc:
        raise errors.wrap_google_error(exc, errors.AUTH_EXPIRED) from exc


def build_request(text: str, voice: str) -> dict:
    return {
        "input": {"prompt": config.STYLE_PROMPT, "text": text},
        "voice": {
            "languageCode": config.LANGUAGE_CODE,
            "name": voice,
            "modelName": config.TTS_MODEL,
        },
        "audioConfig": {
            "audioEncoding": "LINEAR16",
            "sampleRateHertz": config.SAMPLE_RATE,
        },
    }


def synthesize_chunk(text: str, voice: str, token: str) -> bytes:
    """Synthesize one chunk. Returns LINEAR16 audio bytes."""
    response = requests.post(
        config.TTS_ENDPOINT,
        json=build_request(text, voice),
        headers={
            "Authorization": f"Bearer {token}",
            "x-goog-user-project": config.PROJECT,
        },
        timeout=_REQUEST_TIMEOUT,
    )
    if response.status_code in (401, 403):
        raise errors.PipelineError(errors.AUTH_EXPIRED)
    response.raise_for_status()
    return base64.b64decode(response.json()["audioContent"])


def synthesize_all(
    chunks: list[str],
    voice: str,
    on_progress=None,
    synth=None,
) -> list[bytes]:
    """Synthesize all chunks concurrently, returning them in ORIGINAL order.

    Concurrency costs nothing extra — billing is by text volume, not by time —
    but the results must be placed by index, never appended on completion. A
    mistake here is audible but not visible.
    """
    synth = synth or synthesize_chunk
    if not chunks:
        return []

    token = access_token() if synth is synthesize_chunk else "test-token"
    results: list[bytes | None] = [None] * len(chunks)
    completed = 0

    def run(text: str) -> bytes:
        try:
            return synth(text, voice, token)
        except errors.PipelineError:
            raise  # auth and other permanent failures — retrying is pointless
        except Exception as exc:
            logger.warning("Chunk failed, retrying once: %s", exc)
            time.sleep(2)
            return synth(text, voice, token)

    with ThreadPoolExecutor(max_workers=config.TTS_CONCURRENCY) as pool:
        futures = {pool.submit(run, chunk): index for index, chunk in enumerate(chunks)}
        for future in as_completed(futures):
            index = futures[future]
            try:
                results[index] = future.result()  # placed BY INDEX, not appended
            except errors.PipelineError:
                raise
            except Exception as exc:
                logger.error("Chunk %d failed twice, aborting job", index)
                raise errors.PipelineError(errors.SYNTHESIS_FAILED) from exc
            completed += 1
            if on_progress:
                on_progress(completed, len(chunks))

    return [blob for blob in results if blob is not None]
