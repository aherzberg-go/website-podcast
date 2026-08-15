"""Job records and the pipeline that fills them in.

Jobs live in a dictionary in process memory and the work runs in a background
thread. For one user on a laptop, a database or a queue would be ceremony
without benefit. Finished results, by contrast, live on disk and survive a
restart.
"""

import contextlib
import logging
import re
import threading
import time
import urllib.parse
import uuid
from dataclasses import dataclass, field

from backend import (
    audio,
    cache,
    config,
    content_agent,
    encode,
    errors,
    narration,
    personas,
    pricing,
    store,
    tts_agent,
)

logger = logging.getLogger(__name__)

# Every user-visible status string, in one place.
STAGES = {
    "queued": "Waiting for the current article…",
    "fetching": "Fetching article…",
    "awaiting": "Waiting for your go-ahead…",
    "synthesizing": "Synthesizing, chunk {done} of {total}…",
    "encoding": "Encoding audio…",
    "done": "Done",
    "cancelled": "Cancelled",
}

_FETCH_SHARE = 0.1  # fraction of the progress bar spent on Step A
_ENCODE_SHARE = 0.05  # and the tail spent turning WAV into MP3

# The UI needs three different recovery cards, and matching on the English
# message text would break the moment a string is reworded.
_ERROR_KINDS = {
    errors.RETRIEVAL_FAILED: "retrieval",
    errors.AUTH_EXPIRED: "auth",
    errors.NOT_PERMITTED: "permission",
    errors.SYNTHESIS_FAILED: "synthesis",
    errors.FFMPEG_MISSING: "synthesis",
    errors.TOO_LONG: "too_long",
}


@dataclass
class Job:
    id: str
    # pending | running | awaiting | done | error | cancelled
    state: str = "pending"
    stage: str = ""
    progress: float = 0.0
    text: str | None = None
    audio_id: str | None = None
    error: str | None = None
    # What this job was asked to do. On the record rather than only in the
    # caller's hands, because a retry must repeat the article that failed — read
    # back from the input box, it would silently retry whatever is in there now.
    url: str = ""
    voice: str = ""
    # On the record for the same reason as `voice`: the chunk cache is keyed by
    # language, so a retry that picked the language up from the form instead
    # would re-pay for every chunk whenever the form had moved on.
    language: str = ""
    # On the record for the same reason as `voice` and `language`: a retry has
    # to repeat the style that was asked for. Read back from the form instead,
    # it would retry in whatever the radio buttons say now — and, since the
    # persona is part of the episode key, would then buy a second episode
    # rather than resume the first.
    persona: str = ""
    # Everything below exists so the UI can render the designed cards without
    # parsing `stage` or matching on an English error string.
    title: str = ""
    host: str = ""
    words: int = 0
    chars: int = 0
    chunks_done: int = 0
    chunks_total: int = 0
    text_from_cache: bool = False
    cost_eur: float = 0.0
    # What a click on "Synthetisieren" would actually spend, as opposed to
    # cost_eur, which is the whole episode including the text step already paid
    # for. The dialog approves this figure and only this figure.
    synthesis_eur: float = 0.0
    error_kind: str = ""  # retrieval | auth | permission | synthesis | too_long
    started: float = 0.0  # time.monotonic() at the start of run()
    finished: float = 0.0
    # Set while the job is waiting rather than working — at the synthesis gate,
    # or for a human to approve the spend. See _off_the_clock.
    waiting_since: float = 0.0
    # Machinery, not state: set to release a job parked for approval. Never in
    # the snapshot.
    approved: threading.Event = field(default_factory=threading.Event)


_jobs: dict[str, Job] = {}
_lock = threading.Lock()

# One synthesis at a time, process-wide. A single episode already peaks around
# 351 MB, so two running together exceed the deployed container and both are
# killed mid-synthesis — after the API calls have been paid for, and with no
# error to show. A second job waits its turn instead, which is also what a
# later batch queue needs.
#
# Synthesis only, not the whole pipeline. The fetch is one API call returning
# about 16 KB, so it costs nothing to run alongside; and a job parked waiting
# for a human to approve the spend must not hold this, or clicking would become
# a prerequisite for anybody else's job starting at all.
_pipeline = threading.Semaphore(1)


def create() -> Job:
    job = Job(id=uuid.uuid4().hex)
    with _lock:
        _jobs[job.id] = job
    return job


def get(job_id: str) -> Job | None:
    with _lock:
        return _jobs.get(job_id)


@contextlib.contextmanager
def _off_the_clock(job: Job):
    """Time spent inside this block does not count as work.

    `elapsed` is divided by the chunks done to project a finishing time, and is
    shown afterwards as how long the episode took. A queue wait counted into it
    would overstate both — and since the gate now sits after the fetch, the
    clock is already running by the time a job reaches it.

    `waiting_since` is what keeps `elapsed` honest *during* the wait; on the way
    out the whole pause is folded into `started` and the marker cleared, so two
    waits in one job add up rather than replacing each other.
    """
    job.waiting_since = time.monotonic()
    try:
        yield
    finally:
        job.started += time.monotonic() - job.waiting_since
        job.waiting_since = 0.0


def _elapsed(job: Job) -> float:
    """Seconds of actual work so far, waits excluded."""
    if not job.started:
        return 0.0
    now = job.finished or time.monotonic()
    # A wait still in progress: the clock stopped when it began.
    return (job.waiting_since or now) - job.started


def snapshot(job: Job) -> dict:
    """The /status payload.

    Every field the UI reads is always present, so the frontend renders one
    shape instead of guarding each key. Only the two genuinely absent-until-
    known values stay optional.

    The narration itself is deliberately not here — see GET /text/{job_id}.
    This payload is fetched once a second for the length of the job, and 16 KB
    of German prose does not need to make that trip a hundred and eighty times.
    Its word and character counts stay, because the card shows those while the
    body is not on screen.
    """
    elapsed = _elapsed(job)
    payload = {
        "state": job.state,
        "stage": job.stage,
        "progress": job.progress,
        "has_text": job.text is not None,
        "url": job.url,
        "voice": job.voice,
        "language": job.language,
        "persona": job.persona,
        "title": job.title,
        "host": job.host,
        "words": job.words,
        "chars": job.chars,
        # The length policy, as facts rather than as a rule the card re-derives.
        # The refusal has to explain itself — how long this article would run to,
        # and how long is allowed — and both numbers are decided here. Mirroring
        # the rate and the ceiling into app.js instead meant that moving either
        # left the card confidently quoting a policy that no longer existed,
        # with nothing to fail.
        "longest_seconds": pricing.longest_seconds(job.words),
        "ceiling_seconds": config.MAX_EPISODE_SECONDS,
        "chunks_done": job.chunks_done,
        "chunks_total": job.chunks_total,
        "text_from_cache": job.text_from_cache,
        # Waiting for another article's synthesis to finish rather than doing
        # anything. Said outright rather than left to be inferred: the gate now
        # sits after the fetch, so a queued job has narration, a clock and a
        # progress bar exactly like a working one, and the card would otherwise
        # promise "Synthese wird vorbereitet" for however long the queue lasts.
        "queued": job.state == "running" and job.waiting_since > 0,
        "cost_eur": job.cost_eur,
        "synthesis_eur": job.synthesis_eur,
        "elapsed": round(elapsed, 1),
    }
    if job.audio_id is not None:
        payload["audio_id"] = job.audio_id
    if job.error is not None:
        payload["error"] = job.error
        payload["error_kind"] = job.error_kind
    return payload


def _host(url: str) -> str:
    return urllib.parse.urlparse(url).netloc


def _title_from_url(url: str) -> str:
    """The fallback title, for a narration that carries no [[TITEL:]] marker.

    The library needs something to show, and a hash is not it.
    """
    parsed = urllib.parse.urlparse(url)
    slug = parsed.path.rstrip("/").rsplit("/", 1)[-1]
    slug = re.sub(r"\.\w{1,5}$", "", slug)  # drop .html, .php, .aspx
    words = re.split(r"[-_]+", slug)
    title = " ".join(word.capitalize() for word in words if word)
    return title or parsed.netloc


def _narration(
    url: str, language: str, persona: str
) -> tuple[narration.Narration, bool]:
    """Step A, with its cache checked first.

    What is cached is the RAW model output, markers included, so the parser can
    change without paying for the article again. What is returned is the parsed
    result, and whether it came from the cache.

    A narration that parses to no speakable text is refused rather than passed
    on. It would otherwise synthesize to a header-only WAV, encode to a
    45-byte MP3 without ffmpeg complaining, and be stored as a finished
    zero-second episode that reports success — and, being both cached and
    stored, would be served that way forever. The project's rule everywhere
    else is that a failed job beats silent audio.
    """
    key = cache.text_key(url, language, persona)
    cached = cache.read_text(key)
    if cached is not None:
        parsed = narration.parse(cached)
        if parsed.text:
            logger.info("Narration served from cache")
            return parsed, True
        # Not returned and not trusted: a cached narration with nothing
        # speakable in it would fail every retry without ever re-fetching, so
        # the only way out would be deleting the cache directory by hand.
        logger.warning("Cached narration has no speakable text — fetching again")

    raw = content_agent.fetch_narration(url, language, persona)
    parsed = narration.parse(raw)
    if not parsed.text:
        logger.warning("Narration contained markers but no speakable text")
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)
    cache.write_text(key, raw)
    return parsed, False


def _synthesize_and_store(
    job: Job, parsed: narration.Narration, audio_id: str
) -> store.Episode:
    """Step B and everything after it: speak the text, encode it, store it.

    Separate from run() only for shape. run() is then a short sequence of
    statements, and the progress bookkeeping that belongs to synthesis lives
    next to the synthesis rather than four indents deep inside a try block.

    What the job was asked to do — url, voice, language — is read off the job
    rather than passed alongside it, so there is no way to hand this function a
    language that disagrees with the one on the record.
    """
    # Per chapter, not over the whole text: a chunk that spanned a chapter
    # boundary would put that boundary somewhere inside a measured duration,
    # and its timestamp could then only be estimated.
    chunks, chapter_chunks = narration.chunk_by_chapter(parsed)
    job.chunks_total = len(chunks)
    logger.info("Synthesizing %d chunk(s) with voice %s", len(chunks), job.voice)

    span = 1 - _FETCH_SHARE - _ENCODE_SHARE

    def report(done: int, total: int) -> None:
        job.chunks_done = done
        job.stage = STAGES["synthesizing"].format(done=done, total=total)
        job.progress = _FETCH_SHARE + span * done / total

    job.stage = STAGES["synthesizing"].format(done=0, total=len(chunks))
    job.progress = _FETCH_SHARE
    blobs = tts_agent.synthesize_all(
        chunks, job.voice, job.language, on_progress=report, scope=audio_id
    )

    job.stage = STAGES["encoding"]
    job.progress = 1 - _ENCODE_SHARE
    wav = audio.concat_wav(blobs)
    # Measure the chunks and drop them BEFORE encoding, not after. They are a
    # second copy of the whole episode (46 MB for sixteen minutes) and nothing
    # needs them once their lengths are recorded, so holding them across the
    # encode halves live memory at the one moment ffmpeg is also running and
    # the container is paying for two processes: measured 92 MB -> 46 MB.
    # This does not move peak RSS, which is set earlier and higher inside
    # concat_wav; that is the Phase 9 streaming-encode item, not this one.
    chunk_seconds = [encode.blob_seconds(blob) for blob in blobs]
    del blobs
    # Exact, not estimated: a chapter starts on a chunk boundary, so its
    # timestamp is the sum of the measured durations before it.
    chapters = [
        {"title": title, "start": sum(chunk_seconds[:index])}
        for title, index in chapter_chunks
    ]
    # Everything that can fail happens before anything is stored. Measuring and
    # encoding need only the WAV, so keeping them out here leaves the two store
    # writes back to back with nothing between them that can throw.
    duration = encode.duration_seconds(wav)
    peaks = encode.peaks(wav)
    mp3 = encode.to_mp3(wav)
    episode = store.Episode(
        key=audio_id,
        # From the job, not re-derived: run() settled every one of these before
        # calling this, and one fact must not have two derivations. The title in
        # particular is the model's own when it supplied one and the URL slug
        # otherwise, and only run() knows which.
        url=job.url,
        host=job.host,
        title=job.title,
        created=store.created_now(),
        voice=job.voice,
        language=job.language,
        persona=job.persona,
        chars=job.chars,
        words=job.words,
        duration=duration,
        size_bytes=len(mp3),
        cost_eur=pricing.actual_total_eur(duration, job.chars),
        peaks=peaks,
        chunk_seconds=chunk_seconds,
        chapters=chapters,
        text=parsed.text,
    )

    # Whether there is already a whole episode under this key — which there is
    # exactly when a forced re-synthesis is replacing one. It decides what the
    # cleanup below is allowed to remove, so it has to be read before the write
    # that makes it untrue.
    replacing = store.is_complete(audio_id)

    # Audio first, then metadata: a record pointing at a file that does not
    # exist is worse than a file with no record.
    store.save_audio(audio_id, mp3)
    try:
        store.save_meta(episode)
    except BaseException:
        # BaseException on purpose: a shutdown signal is exactly the case worth
        # cleaning up after. Half an episode must not survive the failure that
        # produced it.
        #
        # Only what this run created, though. "Neu synthetisieren" runs this
        # function for an episode that is already stored, and deleting there
        # would destroy work already paid for because its replacement failed —
        # the audio has been overwritten by then, but a record describing the
        # previous take of the same article beats no episode at all.
        if not replacing:
            store.delete(audio_id)
        raise
    cache.clear_chunks(audio_id)
    # Returned rather than poked onto the job here: run() reconciles the job's
    # display fields from the Episode in one place, for both the synthesized
    # and the already-stored path.
    return episode


def _fail(job: Job, message: str) -> None:
    """The one way a job ends badly. Both handlers in run() go through here so
    a field added to the failure state cannot be forgotten in one of them."""
    job.error = message
    job.error_kind = _ERROR_KINDS.get(message, "synthesis")
    job.state = "error"
    job.finished = time.monotonic()


def _cancel(job: Job) -> None:
    """Not an error: nothing went wrong, the spend was simply not approved."""
    job.state = "cancelled"
    job.stage = STAGES["cancelled"]
    job.finished = time.monotonic()


def confirm(job_id: str, proceed: bool) -> bool:
    """Answer a job that is waiting. False if there is nothing to answer.

    The state is settled here rather than in the waiting thread, because a
    declined job has to look declined the moment the click lands — the browser
    polls once a second and would otherwise show a job still asking a question
    it has already been given an answer to.
    """
    job = get(job_id)
    if job is None or job.state != "awaiting":
        return False
    if not proceed:
        _cancel(job)
    job.approved.set()
    return True


def _approved(job: Job) -> bool:
    """Park until someone answers. False means: stop, do not spend anything.

    Nothing has been bought at this point beyond the text, which is already in
    the cache — so waiting here is free, and declining wastes nothing that a
    click could have saved.
    """
    job.state = "awaiting"
    job.stage = STAGES["awaiting"]
    with _off_the_clock(job):
        answered = job.approved.wait(timeout=config.CONFIRM_TIMEOUT_SECONDS)
    if not answered:  # nobody ever answered
        logger.info("Job %s was never approved — treating it as cancelled", job.id)
        _cancel(job)
        return False
    if job.state == "cancelled":  # answered, and the answer was no
        return False
    job.state = "running"
    return True


def _stored(audio_id: str) -> store.Episode | None:
    """The finished episode under this key, or None when there is not a whole one.

    is_complete, not has_audio: a stored episode is both halves, and what counts
    as complete is the store's business. See store.is_complete.
    """
    if not store.is_complete(audio_id):
        return None
    return store.load_meta(audio_id)


def run(
    job: Job,
    url: str,
    voice: str,
    language: str = config.DEFAULT_LANGUAGE,
    persona: str = personas.DEFAULT,
    confirm: bool = True,
    force: bool = False,
) -> None:
    """The whole pipeline. Never raises — failures land in job.error.

    A job that arrives while another is synthesizing waits at the gate. It
    reports itself as running the whole time, queued stage included: a job that
    looked stopped would invite a second click.

    With `confirm`, the job stops after the fetch and waits for someone to
    approve the speech spend. It always stops when asked to, because the amount
    is only known once the narration exists — so the browser cannot decide in
    advance whether it wants to be asked, and instead either shows the dialog or
    answers straight away. One behaviour here, the preference lives there.

    With `force`, an episode that is already stored is synthesized again anyway.
    That is a full re-spend, so it still goes through the approval gate — which
    happens by itself, because the gate lives inside the branch this flag steers
    the job into.
    """
    # Before anything else: a job that fails at the very first step must already
    # know which article to offer a retry for.
    job.url = url
    job.voice = voice
    job.language = language
    job.persona = persona
    job.state = "running"
    job.stage = STAGES["fetching"]
    job.progress = 0.0
    try:
        # The clock starts with the work: `elapsed` is divided by the chunks
        # done to project a finishing time, and is shown afterwards as how long
        # the episode took. A wait counted into it would overstate both.
        job.started = time.monotonic()
        job.title = _title_from_url(url)  # until the model supplies one
        job.host = _host(url)

        parsed, from_cache = _narration(url, language, persona)
        # The clean text, markers stripped: what is safe to speak, what the
        # transcript shows, and what the character count is charged for —
        # one string for all three, so they cannot describe different things.
        text = parsed.text
        job.text = text
        job.text_from_cache = from_cache
        job.chars = len(text)
        job.words = len(text.split())
        if parsed.title:  # the article's own title beats the URL slug
            job.title = parsed.title

        # The only figure that exists before an Episode does. Everything
        # below replaces it with the measured one.
        job.cost_eur = pricing.estimated_total_eur(job.words, job.chars)
        job.synthesis_eur = pricing.synthesis_estimate_eur(job.words, job.chars)

        audio_id = store.audio_key(url, voice, language, persona)
        episode = None if force else _stored(audio_id)
        if episode is None:
            # Refused, not offered for approval: a click could only ever end in
            # an error card. The article costs the text step and nothing more.
            #
            # Here rather than above the store lookup: what the ceiling protects
            # is the memory synthesis needs, and an episode already on disk
            # synthesizes nothing — refusing it would answer a finished article
            # that costs nothing with an error card.
            #
            # longest_seconds, not estimate_seconds: what is being protected is
            # container memory, so the question is the worst this could turn
            # into, not what it will probably be.
            worst_case = pricing.longest_seconds(job.words)
            if worst_case > config.MAX_EPISODE_SECONDS:
                logger.warning(
                    "Refusing %d words (up to ~%.0f min), ceiling is %.0f min",
                    job.words,
                    worst_case / 60,
                    config.MAX_EPISODE_SECONDS / 60,
                )
                raise errors.PipelineError(errors.TOO_LONG)

            # Nothing to approve when the audio already exists — a click would
            # spend nothing, and asking anyway would train the habit of clicking
            # through without reading. Hence inside this branch, not above it.
            if confirm and not _approved(job):
                return
            job.stage = STAGES["queued"]
            with _off_the_clock(job):
                _pipeline.acquire()
            # try/finally, so that the gate is released on every way out —
            # including the crash paths below and a shutdown signal, neither of
            # which must leave every later job waiting forever on a job that is
            # gone.
            try:
                # Asked again on this side of the gate, because the answer can
                # have changed while this job queued: two submissions of one
                # article share an audio_id, and the one that went first has by
                # now stored the episode and cleared the chunk scratch they
                # share. Synthesizing anyway would buy the whole thing twice.
                episode = None if force else _stored(audio_id)
                if episode is None:
                    episode = _synthesize_and_store(job, parsed, audio_id)
            finally:
                _pipeline.release()
        # One reconcile for both paths: the Episode is the source of truth
        # for what an episode cost and how many chunks it took.
        if episode is not None:
            job.cost_eur = episode.cost_eur
            job.chunks_total = job.chunks_done = len(episode.chunk_seconds)

        job.audio_id = audio_id
        job.stage = STAGES["done"]
        job.progress = 1.0
        job.state = "done"
        job.finished = time.monotonic()
    except errors.PipelineError as exc:
        logger.warning("Job %s failed: %s", job.id, exc)
        _fail(job, str(exc))
    except Exception:  # nothing may escape into the thread
        logger.exception("Job %s crashed", job.id)
        _fail(job, errors.SYNTHESIS_FAILED)


def start(
    url: str,
    voice: str,
    language: str = config.DEFAULT_LANGUAGE,
    persona: str = personas.DEFAULT,
    confirm: bool = True,
    force: bool = False,
) -> Job:
    job = create()
    threading.Thread(
        target=run,
        args=(job, url, voice, language, persona, confirm, force),
        daemon=True,
    ).start()
    return job
