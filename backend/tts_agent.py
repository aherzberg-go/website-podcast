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

from backend import cache, config, errors

logger = logging.getLogger(__name__)

_SCOPES = ["https://www.googleapis.com/auth/cloud-platform"]
_REQUEST_TIMEOUT = 300  # a single chunk takes roughly 90 seconds

# Statuses where waiting is the right response. 429 is the one that matters:
# twelve chunks four-at-a-time is a burst, and a batch is a sustained one.
_RETRY_STATUSES = (408, 429, 500, 502, 503, 504)
_MAX_ATTEMPTS = 4
_FIRST_BACKOFF_SECONDS = 2.0


def access_token() -> str:
    """Get a bearer token from Application Default Credentials."""
    try:
        credentials, _ = google.auth.default(scopes=_SCOPES)
        credentials.refresh(google.auth.transport.requests.Request())
        return credentials.token
    except Exception as exc:
        raise errors.wrap_google_error(exc, errors.AUTH_EXPIRED) from exc


def build_request(
    text: str, voice: str, language: str = config.DEFAULT_LANGUAGE
) -> dict:
    """The request body. `language` is the short code ("de"), never the BCP-47
    one — the table is the single place the two are related."""
    spec = config.LANGUAGES[language]
    return {
        "input": {"prompt": spec["style"], "text": text},
        "voice": {
            "languageCode": spec["code"],
            "name": voice,
            "modelName": config.TTS_MODEL,
        },
        "audioConfig": {
            "audioEncoding": "LINEAR16",
            "sampleRateHertz": config.SAMPLE_RATE,
        },
    }


def synthesize_chunk(
    text: str, voice: str, token: str, language: str = config.DEFAULT_LANGUAGE
) -> bytes:
    """Synthesize one chunk. Returns LINEAR16 audio bytes."""
    response = requests.post(
        config.TTS_ENDPOINT,
        json=build_request(text, voice, language),
        headers={
            "Authorization": f"Bearer {token}",
            "x-goog-user-project": config.PROJECT,
        },
        timeout=_REQUEST_TIMEOUT,
    )
    if response.status_code == 401:
        raise errors.PipelineError(errors.AUTH_EXPIRED)
    if response.status_code == 403:
        # Locally a 403 is usually a stale ADC session and the command helps.
        # Deployed it cannot be, so say what it actually is.
        raise errors.PipelineError(
            errors.NOT_PERMITTED if config.ON_CLOUD_RUN else errors.AUTH_EXPIRED
        )
    if response.status_code in _RETRY_STATUSES:
        raise errors.TransientError(f"HTTP {response.status_code}")
    response.raise_for_status()
    blob = base64.b64decode(response.json().get("audioContent") or "")
    if not blob:
        # A 200 carrying no audio must be retried, not cached: an empty blob
        # would be stored as permanent silence for that paragraph.
        raise errors.TransientError("empty audioContent")
    return blob


def _with_retries(call, sleep) -> bytes:
    """Call `call`, backing off on anything that is not permanent.

    Exponential rather than a flat pause: if the answer is "you are over
    quota", waiting the same two seconds again gets the same answer.
    """
    delay = _FIRST_BACKOFF_SECONDS
    for attempt in range(1, _MAX_ATTEMPTS + 1):
        try:
            return call()
        except errors.PipelineError:
            raise  # expired credentials and the like — retrying is pointless
        except Exception as exc:
            # TransientError and a dropped connection get the same treatment:
            # both are worth waiting out. TransientError exists so that a rate
            # limit is legible in the log rather than buried in a requests
            # traceback, and so that a 401 can be told apart from a 429 at the
            # point the response arrives.
            if attempt == _MAX_ATTEMPTS:
                logger.error("Chunk failed %d times, aborting job", attempt)
                raise errors.PipelineError(errors.SYNTHESIS_FAILED) from exc
            logger.warning(
                "Chunk failed (%s), attempt %d of %d, waiting %.0fs",
                exc,
                attempt,
                _MAX_ATTEMPTS,
                delay,
            )
            sleep(delay)
            delay *= 2
    raise errors.PipelineError(errors.SYNTHESIS_FAILED)  # unreachable


def synthesize_all(
    chunks: list[str],
    voice: str,
    language: str = config.DEFAULT_LANGUAGE,
    on_progress=None,
    synth=None,
    sleep=time.sleep,
    scope: str = "",
) -> list[bytes]:
    """Synthesize all chunks concurrently, returning them in ORIGINAL order.

    Concurrency costs nothing extra — billing is by volume, not by time — but
    the results must be placed by index, never appended on completion. A
    mistake here is audible but not visible.

    Each chunk is cached the moment it arrives, so a job that dies partway
    through resumes on the next attempt instead of paying twice. That matters
    most on Cloud Run, where closing the browser tab can take the instance
    down mid-synthesis.
    """
    synth = synth or synthesize_chunk
    if not chunks:
        return []

    token = access_token() if synth is synthesize_chunk else "test-token"
    results: list[bytes] = [b""] * len(chunks)
    completed = 0

    def run(text: str) -> bytes:
        # One `language` shapes both the cache key and the request, so a key
        # saying "en" can no longer end up over German audio — which would have
        # been cached under the wrong name forever. config.LANGUAGES is the only
        # place the short code and the BCP-47 code are related.
        key = cache.chunk_key(text, voice, language)
        cached = cache.read_chunk(key, scope)
        if cached:  # an empty cache entry is a miss, not a finished chunk
            logger.info("Chunk served from cache")
            return cached
        blob = _with_retries(lambda: synth(text, voice, token, language), sleep)
        cache.write_chunk(key, blob, scope)
        return blob

    with ThreadPoolExecutor(max_workers=config.TTS_CONCURRENCY) as pool:
        futures = {pool.submit(run, chunk): index for index, chunk in enumerate(chunks)}
        for future in as_completed(futures):
            index = futures[future]
            results[index] = future.result()  # placed BY INDEX, not appended
            completed += 1
            if on_progress:
                on_progress(completed, len(chunks))

    # Every chunk must have produced audio. Dropping the empty ones instead
    # would hand back a short episode that plays cleanly and reports success —
    # a silently missing paragraph is worse than a failed job.
    if not all(results):
        logger.error(
            "Synthesis produced %d usable chunk(s) of %d",
            sum(1 for blob in results if blob),
            len(chunks),
        )
        raise errors.PipelineError(errors.SYNTHESIS_FAILED)
    return results
