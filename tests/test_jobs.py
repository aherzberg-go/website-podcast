import re
import threading
import time

import pytest

from backend import cache, config, errors, jobs, pricing, store
from tests.conftest import make_wav, wav_saying


def run_in_thread(
    job, url, voice="Iapetus", confirm=False, force=False, persona="voll"
) -> threading.Thread:
    """Start a job in the background.

    `confirm` is off unless a test is about the approval pause: with it on the
    job parks until someone answers, which for every other test here is simply
    a hang.
    """
    thread = threading.Thread(
        target=jobs.run,
        args=(job, url, voice, "de", persona, confirm, force),
        daemon=True,
    )
    thread.start()
    return thread


@pytest.fixture(autouse=True)
def impatient_approval(monkeypatch):
    """Nobody is going to click, so do not wait half an hour to find out.

    Autouse: a test that forgets `confirm=False` otherwise parks on
    `job.approved.wait(1800)` and the whole suite hangs silently — there is no
    pytest-timeout here to cut it short. With this it fails in a second, saying
    the job was cancelled, which points straight at the missing flag.

    Five seconds rather than one: the approval tests answer within a few tens of
    milliseconds, but a loaded machine should not be able to time one of them
    out and turn a real pass into a spurious cancellation.
    """
    monkeypatch.setattr(config, "CONFIRM_TIMEOUT_SECONDS", 5.0)


@pytest.fixture
def stub_pipeline(monkeypatch):
    """Replace both Google calls and the encoder with local stand-ins."""
    # `text` is what the fake fetch returns; a test that needs different
    # narration sets it rather than re-patching fetch_narration with another
    # copy of the stub's signature.
    calls = {"fetch": 0, "synth": 0, "text": "Erster Absatz.\n\nZweiter Absatz."}

    def fake_fetch(url, language="de", persona="voll"):
        calls["fetch"] += 1
        calls["persona"] = persona
        return calls["text"]

    # Note the `language` parameter: jobs.run now passes it positionally, and
    # `scope` — the episode key the chunk scratch is filed under.
    def fake_synth(chunks, voice, language="de", on_progress=None, scope=""):
        calls["synth"] += 1
        for index in range(len(chunks)):
            if on_progress:
                on_progress(index + 1, len(chunks))
        return [wav_saying(f"{voice}-{i}") for i in range(len(chunks))]

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", fake_fetch)
    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", fake_synth)
    # to_mp3 is stubbed rather than stubbing concat_wav: the pipeline now
    # measures the assembled WAV for duration and peaks, so it must be a real
    # WAV. Only the encoder is faked, and it echoes the voice so that
    # switching voices still produces different bytes.
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda wav: b"mp3:" + wav[:64])
    return calls


MARKED = """[[TITEL: Der echte Titel]]

Kalter Einstieg.

[[KAPITEL: Erstes Kapitel]]

Erster Abschnitt.

[[KAPITEL: Zweites Kapitel]]

Zweiter Abschnitt."""


def test_the_model_title_beats_the_url_slug(stub_pipeline):
    stub_pipeline["text"] = MARKED
    job = jobs.create()
    jobs.run(job, "https://example.com/an-article", "Iapetus", confirm=False)
    assert job.title == "Der echte Titel"
    assert store.load_meta(job.audio_id).title == "Der echte Titel"


def test_without_a_title_marker_the_url_slug_is_still_used(stub_pipeline):
    stub_pipeline["text"] = "Nur Text."
    job = jobs.create()
    jobs.run(job, "https://example.com/an-article", "Iapetus", confirm=False)
    assert job.title == "An Article"


def test_the_markers_are_not_in_the_text_that_gets_synthesized(
    monkeypatch, stub_pipeline
):
    spoken = {}
    # Delegates opaquely to whatever the fixture installed, so this wrapper
    # never has to mirror synthesize_all's signature.
    stand_in = jobs.tts_agent.synthesize_all

    def capture(chunks, *args, **kwargs):
        spoken["chunks"] = chunks
        return stand_in(chunks, *args, **kwargs)

    stub_pipeline["text"] = MARKED
    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", capture)
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert all("[[" not in chunk for chunk in spoken["chunks"])
    assert "[[" not in (job.text or "")


def test_the_stored_episode_carries_the_narration(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    episode = store.load_meta(job.audio_id)
    assert episode.text == job.text
    assert "[[" not in episode.text          # markers stripped, as spoken


def test_chapters_get_timestamps_from_the_measured_chunk_durations(stub_pipeline):
    stub_pipeline["text"] = MARKED
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    episode = store.load_meta(job.audio_id)
    assert [c["title"] for c in episode.chapters] == [
        "Erstes Kapitel",
        "Zweites Kapitel",
    ]
    # Each start is the exact sum of the durations before its chunk.
    starts = [c["start"] for c in episode.chapters]
    assert starts == sorted(starts)
    assert starts[0] > 0                       # the cold open comes first
    assert starts[-1] < episode.duration
    assert starts == [
        sum(episode.chunk_seconds[:1]),
        sum(episode.chunk_seconds[:2]),
    ]


def test_a_narration_that_is_only_markers_fails_instead_of_storing_silence(
    stub_pipeline,
):
    # Markers strip to nothing, so there is no text to speak. Left unchecked
    # this synthesizes a header-only WAV, encodes to a 45-byte MP3 that ffmpeg
    # accepts, and stores a zero-second episode reporting success — which,
    # being both cached and stored, would then be served forever.
    stub_pipeline["text"] = "[[TITEL: Nur ein Titel]]\n\n[[KAPITEL: Leer]]"
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)

    assert job.state == "error"
    assert job.error == errors.RETRIEVAL_FAILED
    assert job.audio_id is None
    assert stub_pipeline["synth"] == 0
    assert store.list_meta() == []


def test_an_unspeakable_narration_is_not_cached_so_a_retry_can_recover(
    stub_pipeline,
):
    # Caching it would make every retry fail on the cached copy without ever
    # re-fetching, and the only way out would be deleting the cache by hand.
    stub_pipeline["text"] = "[[KAPITEL: Leer]]"
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False)
    assert cache.read_text(cache.text_key("https://example.com/a", "de")) is None

    stub_pipeline["text"] = "Diesmal mit Text."
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert job.state == "done"
    assert job.text == "Diesmal mit Text."


def test_a_cached_narration_with_nothing_speakable_is_fetched_again(stub_pipeline):
    # Entries written before this was refused still sit in the cache.
    cache.write_text(
        cache.text_key("https://example.com/a", "de"), "[[KAPITEL: Leer]]"
    )
    stub_pipeline["text"] = "Frischer Text."
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)

    assert job.state == "done"
    assert job.text == "Frischer Text."
    assert job.text_from_cache is False
    assert stub_pipeline["fetch"] == 1


def test_a_narration_without_markers_records_no_chapters(stub_pipeline):
    stub_pipeline["text"] = "Nur Text."
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert store.load_meta(job.audio_id).chapters == []


def test_the_language_reaches_both_the_model_and_the_speech_call(
    monkeypatch, stub_pipeline
):
    # The whole point of the language table: one chosen language, no second path
    # where the narration and the voice could end up disagreeing.
    seen = {}
    fetch_stand_in = jobs.content_agent.fetch_narration
    synth_stand_in = jobs.tts_agent.synthesize_all

    def fetch(url, language="de", persona="voll"):
        seen["content"] = language
        return fetch_stand_in(url, language, persona)

    def synth(chunks, voice, language="de", **kwargs):
        seen["speech"] = language
        return synth_stand_in(chunks, voice, language, **kwargs)

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", fetch)
    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", synth)
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Umbriel", "fr", confirm=False)
    assert job.state == "done"
    assert seen == {"content": "fr", "speech": "fr"}


def test_a_new_job_starts_pending():
    job = jobs.create()
    assert job.state == "pending"
    assert jobs.get(job.id) is job


def test_unknown_job_id_returns_none():
    assert jobs.get("does-not-exist") is None


def test_successful_run_ends_done_with_text_and_audio(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert job.state == "done"
    assert job.text == "Erster Absatz.\n\nZweiter Absatz."
    assert job.audio_id == store.audio_key("https://example.com/a", "Iapetus", "de")
    assert job.error is None
    assert store.has_audio(job.audio_id)


def test_text_is_cached_and_reused_on_a_second_run(stub_pipeline):
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False)
    jobs.run(jobs.create(), "https://example.com/a", "Umbriel", confirm=False)
    # The text does not depend on the voice, so Step A runs only once.
    assert stub_pipeline["fetch"] == 1
    # The audio does depend on the voice, so Step B runs twice.
    assert stub_pipeline["synth"] == 2


def test_switching_voices_produces_different_audio(stub_pipeline):
    first = jobs.create()
    second = jobs.create()
    jobs.run(first, "https://example.com/a", "Iapetus", confirm=False)
    jobs.run(second, "https://example.com/a", "Umbriel", confirm=False)
    assert first.audio_id != second.audio_id
    assert (
        store.audio_path(first.audio_id).read_bytes()
        != store.audio_path(second.audio_id).read_bytes()
    )


def test_a_fully_cached_run_makes_no_api_calls(stub_pipeline):
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False)
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False)
    assert stub_pipeline["fetch"] == 1
    assert stub_pipeline["synth"] == 1


def test_a_job_queued_behind_an_identical_one_does_not_buy_it_again(
    monkeypatch, stub_pipeline
):
    # Two submissions of one article share an episode key, and the second waits
    # out the first at the synthesis gate. The store is empty when it looks on
    # the way in and full by the time it is let through — asking only once buys
    # the whole episode a second time, silently when the estimate is small
    # enough to be approved without a dialog.
    inside = threading.Event()
    release = threading.Event()
    counting_synth = jobs.tts_agent.synthesize_all

    def gated_synth(*args, **kwargs):
        inside.set()
        release.wait(5)
        return counting_synth(*args, **kwargs)

    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", gated_synth)

    first, second = jobs.create(), jobs.create()
    leader = run_in_thread(first, "https://example.com/a")
    assert inside.wait(5)
    follower = run_in_thread(second, "https://example.com/a")
    time.sleep(0.2)  # long enough to be waiting on the gate, not still fetching

    release.set()
    leader.join(5)
    follower.join(5)

    assert stub_pipeline["synth"] == 1
    assert second.state == "done"
    assert second.audio_id == first.audio_id


def test_retrieval_failure_ends_in_error_state(monkeypatch):
    def failing_fetch(url, language="de", persona="voll"):
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", failing_fetch)
    job = jobs.create()
    jobs.run(job, "https://example.com/dead", "Iapetus", confirm=False)
    assert job.state == "error"
    assert job.error == errors.RETRIEVAL_FAILED
    assert job.audio_id is None


def test_an_unexpected_crash_still_produces_a_readable_error(monkeypatch):
    monkeypatch.setattr(
        jobs.content_agent,
        "fetch_narration",
        lambda url, language="de", persona="voll": (_ for _ in ()).throw(ZeroDivisionError("boom")),
    )
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert job.state == "error"
    assert job.error


def test_progress_reaches_the_end(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert job.progress == 1.0
    assert job.stage == jobs.STAGES["done"]


def test_snapshot_omits_fields_that_are_not_set():
    job = jobs.create()
    payload = jobs.snapshot(job)
    assert payload["state"] == "pending"
    assert "text" not in payload
    assert "audio_id" not in payload
    assert "error" not in payload


def test_the_narration_is_not_in_the_status_payload(stub_pipeline):
    # 16 KB of narration re-sent once a second for the length of the job. The
    # snapshot says only whether there is text to fetch; /text/{id} has it.
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    payload = jobs.snapshot(job)
    assert "text" not in payload
    assert payload["has_text"] is True
    # The counts stay, because the card shows them without the body.
    assert payload["words"] == 4
    assert payload["chars"] == len("Erster Absatz.\n\nZweiter Absatz.")


def test_a_job_without_narration_yet_reports_no_text():
    assert jobs.snapshot(jobs.create())["has_text"] is False


def test_snapshot_carries_the_article_identity_immediately(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://martinfowler.com/articles/exploring-gen-ai.html", "Iapetus", confirm=False)
    payload = jobs.snapshot(job)
    assert payload["title"] == "Exploring Gen Ai"
    assert payload["host"] == "martinfowler.com"


def test_snapshot_carries_the_url_voice_and_language_that_were_run(stub_pipeline):
    # Without these, "try again" retries whatever the form holds now, which need
    # not be the article that failed — and a different voice or language means
    # every already-paid-for chunk is bought a second time.
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Umbriel", "fr", confirm=False)
    payload = jobs.snapshot(job)
    assert payload["url"] == "https://example.com/a"
    assert payload["voice"] == "Umbriel"
    assert payload["language"] == "fr"


def test_a_queued_job_already_knows_its_own_article(monkeypatch, stub_pipeline):
    # The retry has to work for a job that failed before it ever ran, too, so
    # the url is on the record from the first moment — not once the fetch starts.
    inside = threading.Event()
    release = threading.Event()

    def gated_fetch(url, language="de", persona="voll"):
        inside.set()
        release.wait(5)
        return "Ein Satz."

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", gated_fetch)
    blocker = run_in_thread(jobs.create(), "https://example.com/slow")
    assert inside.wait(5)
    waiting = jobs.create()
    waiter = run_in_thread(waiting, "https://example.com/queued", "Umbriel")
    time.sleep(0.2)

    assert jobs.snapshot(waiting)["url"] == "https://example.com/queued"
    assert jobs.snapshot(waiting)["voice"] == "Umbriel"

    release.set()
    blocker.join(5)
    waiter.join(5)


def test_snapshot_counts_the_narration(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    payload = jobs.snapshot(job)
    assert payload["chars"] == len("Erster Absatz.\n\nZweiter Absatz.")
    assert payload["words"] == 4


def test_snapshot_reports_chunk_counts_not_just_a_sentence(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    payload = jobs.snapshot(job)
    assert payload["chunks_total"] == 1
    assert payload["chunks_done"] == 1


def test_a_second_run_reports_the_text_came_from_cache(stub_pipeline):
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False)
    second = jobs.create()
    jobs.run(second, "https://example.com/a", "Umbriel", confirm=False)
    assert jobs.snapshot(second)["text_from_cache"] is True


def test_a_first_run_reports_the_text_was_fetched(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert jobs.snapshot(job)["text_from_cache"] is False


def test_a_finished_job_reports_elapsed_time_and_a_cost(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    payload = jobs.snapshot(job)
    assert payload["elapsed"] >= 0.0
    assert payload["cost_eur"] > 0.0


def test_each_failure_reports_a_kind_the_ui_can_branch_on(monkeypatch):
    cases = {
        errors.RETRIEVAL_FAILED: "retrieval",
        errors.AUTH_EXPIRED: "auth",
        errors.SYNTHESIS_FAILED: "synthesis",
    }
    for message, expected in cases.items():
        def boom(url, language="de", persona="voll", _m=message):
            raise errors.PipelineError(_m)

        monkeypatch.setattr(jobs.content_agent, "fetch_narration", boom)
        job = jobs.create()
        jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
        payload = jobs.snapshot(job)
        assert payload["error"] == message
        assert payload["error_kind"] == expected


def test_a_permission_failure_gets_its_own_error_kind(monkeypatch, stub_pipeline):
    def refuse(*args, **kwargs):
        raise errors.PipelineError(errors.NOT_PERMITTED)

    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", refuse)
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert job.error_kind == "permission"


def test_a_retrieval_failure_costs_nothing(monkeypatch):
    def boom(url, language="de", persona="voll"):
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", boom)
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    # Nothing was generated, so the card must be able to say "keine Kosten".
    assert jobs.snapshot(job)["cost_eur"] == 0.0


def test_a_pending_job_snapshot_has_every_key_the_ui_reads():
    # The frontend renders from one shape; missing keys would be a crash there,
    # not a blank field.
    payload = jobs.snapshot(jobs.create())
    for key in (
        "state", "stage", "progress", "words", "chars", "chunks_done",
        "chunks_total", "text_from_cache", "title", "host", "elapsed",
        "cost_eur", "synthesis_eur", "queued", "has_text", "url", "voice",
        "language",
    ):
        assert key in payload, key


def test_start_runs_the_job_in_the_background(stub_pipeline):
    job = jobs.start("https://example.com/a", "Iapetus", confirm=False)
    for _ in range(100):
        if job.state in ("done", "error"):
            break
        time.sleep(0.02)
    assert job.state == "done"


def test_title_comes_from_the_url_slug():
    assert (
        jobs._title_from_url("https://martinfowler.com/articles/exploring-gen-ai.html")
        == "Exploring Gen Ai"
    )


def test_title_falls_back_to_the_hostname_for_a_bare_url():
    assert jobs._title_from_url("https://example.com/") == "example.com"


def test_host_is_extracted_from_the_url():
    assert jobs._host("https://martinfowler.com/articles/x.html") == "martinfowler.com"


def test_a_finished_job_writes_a_metadata_record(monkeypatch):
    wav = make_wav(1.0, value=0)
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de", persona="voll": "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [wav]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")

    job = jobs.create()
    jobs.run(job, "https://example.com/an-article", "Iapetus", confirm=False)

    assert job.state == "done"
    episode = store.load_meta(job.audio_id)
    assert episode is not None
    assert episode.url == "https://example.com/an-article"
    assert episode.host == "example.com"
    assert episode.title == "An Article"
    assert episode.voice == "Iapetus"
    assert episode.language == "de"
    assert episode.chars == len("Ein Satz.")
    assert episode.words == 2
    assert episode.duration == pytest.approx(1.0, abs=0.05)
    assert episode.size_bytes == len(b"fake mp3")
    assert episode.cost_eur > 0
    assert len(episode.peaks) == config.WAVEFORM_BUCKETS
    assert episode.chunk_seconds == pytest.approx([1.0], abs=0.05)
    # A UTC instant, not a bare date: on a UTC-clock container "today" is the
    # previous day for anything made after 22:00 Berlin time.
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", episode.created)


def test_a_finished_job_stores_mp3_not_wav(monkeypatch):
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de", persona="voll": "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [make_wav(1.0, value=0)]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)

    assert store.audio_path(job.audio_id).suffix == ".mp3"
    assert store.audio_path(job.audio_id).read_bytes() == b"fake mp3"


def test_scratch_chunks_are_cleared_once_the_episode_is_stored(monkeypatch):
    from backend import cache

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de", persona="voll": "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [make_wav(1.0, value=0)]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")
    # Chunk scratch is filed under the episode it belongs to.
    scope = store.audio_key("https://example.com/a", "Iapetus", "de")
    chunk_id = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    cache.write_chunk(chunk_id, b"scratch", scope)

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)

    assert cache.read_chunk(chunk_id, scope) is None


def test_an_already_stored_episode_skips_synthesis_entirely(monkeypatch):
    def must_not_run(*args, **kwargs):
        raise AssertionError("synthesis ran for an episode already on disk")

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de", persona="voll": "Ein Satz.")
    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", must_not_run)

    key = store.audio_key("https://example.com/a", "Iapetus", "de")
    # A *complete* stored episode is both halves: the MP3 and its record.
    # Audio alone is a half-written episode, and that must be rebuilt rather
    # than skipped — see test_an_mp3_without_its_metadata_record_is_rebuilt.
    store.save_audio(key, b"already here")
    store.save_meta(store.Episode(key=key, url="https://example.com/a"))

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)

    assert job.state == "done"
    assert job.audio_id == key


def test_one_job_finishing_does_not_destroy_another_jobs_paid_for_scratch(monkeypatch):
    # Two /process requests at once is reachable from two browser tabs. If the
    # first to finish wipes the shared scratch, the second has to re-pay for
    # chunks it already bought — the exact loss the chunk cache prevents.
    from backend import cache

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de", persona="voll": "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [make_wav(1.0, value=0)]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")

    other = store.audio_key("https://example.com/still-running", "Umbriel", "de")
    other_chunk = cache.chunk_key("Ein langsamer Absatz.", "Umbriel", "de")
    cache.write_chunk(other_chunk, b"schon bezahlt", other)

    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False)

    assert cache.read_chunk(other_chunk, other) == b"schon bezahlt"


def test_an_mp3_without_its_metadata_record_is_rebuilt(monkeypatch):
    # The instance can go down between the two writes. Short-circuiting on the
    # MP3 alone means the episode never gets a record and stays permanently
    # invisible to the library, while the job still reports success.
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de", persona="voll": "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [make_wav(1.0, value=0)]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")

    key = store.audio_key("https://example.com/a", "Iapetus", "de")
    store.save_audio(key, b"audio but no record")
    assert store.load_meta(key) is None

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)

    assert job.state == "done"
    assert store.load_meta(key) is not None
    assert [e.key for e in store.list_meta()] == [key]


def test_a_failure_writing_metadata_leaves_no_orphan_mp3(monkeypatch):
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de", persona="voll": "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [make_wav(1.0, value=0)]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")
    monkeypatch.setattr(
        jobs.encode, "peaks", lambda *a, **k: (_ for _ in ()).throw(ValueError("boom"))
    )

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)

    assert job.state == "error"
    key = store.audio_key("https://example.com/a", "Iapetus", "de")
    assert not store.has_audio(key)  # no half-stored episode survives
    assert store.load_meta(key) is None


def test_a_second_job_waits_instead_of_synthesizing_alongside_the_first(monkeypatch):
    # Two episodes synthesizing at once exceed the deployed container's memory
    # and both die mid-run, with the money already spent. The second job has to
    # queue. This is the other half of
    # test_a_second_job_synthesizes_while_the_first_is_still_fetching: the gate
    # has to be off the fetch and still on the synthesis.
    synths = []
    inside_first = threading.Event()
    let_first_finish = threading.Event()

    def gated_synth(chunks, voice, language="de", **kwargs):
        synths.append(voice)
        if voice == "Iapetus":
            inside_first.set()
            let_first_finish.wait(5)
        return [make_wav(1.0, value=0)]

    monkeypatch.setattr(
        jobs.content_agent, "fetch_narration", lambda url, language="de", persona="voll": "Ein Satz."
    )
    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", gated_synth)
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")

    first, second = jobs.create(), jobs.create()
    first_thread = run_in_thread(first, "https://example.com/first", "Iapetus")
    assert inside_first.wait(5)
    second_thread = run_in_thread(second, "https://example.com/second", "Umbriel")
    time.sleep(0.2)

    # The second job has fetched — that is cheap, and ungated on purpose — but
    # it has bought no speech...
    assert synths == ["Iapetus"]
    # ...and it is visibly waiting rather than looking stopped.
    assert second.state == "running"
    assert second.stage == jobs.STAGES["queued"]

    let_first_finish.set()
    first_thread.join(5)
    second_thread.join(5)
    assert (first.state, second.state) == ("done", "done")
    assert synths == ["Iapetus", "Umbriel"]


def await_state(job, state, seconds=5.0):
    """Block until `job` reaches `state`. Returns whether it did."""
    for _ in range(int(seconds / 0.05)):
        if job.state == state:
            return True
        time.sleep(0.05)
    return False


def test_a_job_pauses_after_the_fetch_and_before_any_speech(stub_pipeline):
    job = jobs.create()
    thread = run_in_thread(job, "https://example.com/a", confirm=True)

    assert await_state(job, "awaiting")
    assert stub_pipeline["synth"] == 0       # nothing has been spent on speech
    assert job.text                          # the narration already exists
    assert job.synthesis_eur > 0             # and we know what a click would cost

    assert jobs.confirm(job.id, proceed=True) is True
    thread.join(timeout=5)
    assert job.state == "done"
    assert stub_pipeline["synth"] == 1


def test_declining_ends_the_job_without_spending(stub_pipeline):
    job = jobs.create()
    thread = run_in_thread(job, "https://example.com/a", confirm=True)

    assert await_state(job, "awaiting")
    jobs.confirm(job.id, proceed=False)
    thread.join(timeout=5)
    assert job.state == "cancelled"
    assert stub_pipeline["synth"] == 0
    assert job.audio_id is None


def test_a_job_waiting_for_approval_does_not_hold_up_anybody_else(stub_pipeline):
    # The whole reason the gate moved. A parked job must not be a prerequisite
    # for the next article starting.
    parked = jobs.create()
    parked_thread = run_in_thread(parked, "https://example.com/parked", confirm=True)
    assert await_state(parked, "awaiting")

    other = jobs.create()
    jobs.run(other, "https://example.com/other", "Iapetus", confirm=False)
    assert other.state == "done"

    jobs.confirm(parked.id, proceed=False)
    parked_thread.join(timeout=5)


def test_an_unanswered_job_gives_up_rather_than_parking_a_thread_forever(
    monkeypatch, stub_pipeline
):
    # A tab closed on an open dialog would otherwise leave the thread waiting
    # for as long as the process lives.
    monkeypatch.setattr(config, "CONFIRM_TIMEOUT_SECONDS", 0.1)
    job = jobs.create()
    thread = run_in_thread(job, "https://example.com/a", confirm=True)
    thread.join(timeout=5)
    assert job.state == "cancelled"
    assert stub_pipeline["synth"] == 0


def test_confirmation_can_be_switched_off(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert job.state == "done"              # never paused


def test_a_cached_episode_needs_no_confirmation(stub_pipeline):
    # There is nothing to approve: the audio already exists and costs nothing.
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False)
    second = jobs.create()
    jobs.run(second, "https://example.com/a", "Iapetus", confirm=True)
    assert second.state == "done"


def test_force_re_synthesizes_an_episode_that_already_exists(stub_pipeline):
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False)
    first = stub_pipeline["synth"]
    # Without force this short-circuits on the stored episode and spends nothing.
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False)
    assert stub_pipeline["synth"] == first
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False, force=True)
    assert stub_pipeline["synth"] == first + 1


def test_force_still_goes_through_the_approval_gate(stub_pipeline):
    # It re-spends the full cost, so it must not slip past the gate.
    job = jobs.create()
    thread = run_in_thread(job, "https://example.com/a", confirm=True, force=True)
    assert await_state(job, "awaiting")
    jobs.confirm(job.id, proceed=True)
    thread.join(timeout=5)
    assert job.state == "done"


def test_a_failed_forced_run_does_not_destroy_the_episode_it_was_replacing(
    monkeypatch, stub_pipeline
):
    # The cleanup after a half-written episode may only remove what that run
    # created. "Neu synthetisieren" puts an already-stored episode through the
    # same path, and deleting there would throw away work already paid for
    # because its replacement failed — on top of the re-synthesis just bought.
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    key = job.audio_id
    assert store.is_complete(key)

    def broken_save(episode):
        raise OSError("the metadata write failed")

    monkeypatch.setattr(jobs.store, "save_meta", broken_save)
    failed = jobs.create()
    jobs.run(failed, "https://example.com/a", "Iapetus", confirm=False, force=True)

    assert failed.state == "error"
    assert store.has_audio(key)                  # still playable
    assert store.load_meta(key) is not None       # still in the library
    assert [e.key for e in store.list_meta()] == [key]


def test_a_failed_first_run_still_leaves_nothing_behind(monkeypatch, stub_pipeline):
    # The other side of the same branch: with nothing stored beforehand, a
    # failure must still take the orphan MP3 with it.
    def broken_save(episode):
        raise OSError("the metadata write failed")

    monkeypatch.setattr(jobs.store, "save_meta", broken_save)
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)

    assert job.state == "error"
    key = store.audio_key("https://example.com/a", "Iapetus", "de")
    assert not store.has_audio(key)
    assert store.load_meta(key) is None


def test_confirming_an_unknown_job_is_refused():
    assert jobs.confirm("nope", proceed=True) is False


def test_confirming_a_job_that_is_not_waiting_is_refused(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert jobs.confirm(job.id, proceed=True) is False


def test_the_snapshot_separates_what_a_click_would_spend_from_the_whole_episode(
    stub_pipeline,
):
    # Asked while the job is waiting, which is the only moment the distinction
    # is acted on. The dialog approves the speech; the text step has been paid
    # for already and is exactly the difference between the two figures.
    job = jobs.create()
    thread = run_in_thread(job, "https://example.com/a", confirm=True)
    assert await_state(job, "awaiting")

    payload = jobs.snapshot(job)
    assert 0 < payload["synthesis_eur"] < payload["cost_eur"]

    jobs.confirm(job.id, proceed=False)
    thread.join(timeout=5)


def test_the_wait_for_a_click_is_not_counted_as_work(stub_pipeline):
    # `elapsed` becomes the ETA divisor and the "in X" on the done card. Minutes
    # spent reading a dialog are not minutes of synthesis.
    job = jobs.create()
    thread = run_in_thread(job, "https://example.com/a", confirm=True)
    assert await_state(job, "awaiting")
    time.sleep(0.5)
    jobs.confirm(job.id, proceed=True)
    thread.join(timeout=5)
    assert jobs.snapshot(job)["elapsed"] < 0.3


def narration_of(seconds: float) -> str:
    """A narration the ceiling will measure as roughly `seconds` of audio.

    Built through pricing.longest_seconds' own rate, so these stay on the
    intended side of the limit if either the rate or the ceiling moves.
    """
    return "Wort " * round(seconds / 60 * pricing.SLOWEST_WORDS_PER_MINUTE)


def over_the_ceiling() -> str:
    return narration_of(config.MAX_EPISODE_SECONDS * 1.5)


def test_an_article_over_the_ceiling_is_refused_before_any_speech(stub_pipeline):
    # stub_pipeline["text"] is the narration the fake fetch returns — set it
    # rather than re-patching fetch_narration with another copy of its signature.
    stub_pipeline["text"] = over_the_ceiling()
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert job.state == "error"
    assert job.error == errors.TOO_LONG
    assert job.error_kind == "too_long"
    assert stub_pipeline["synth"] == 0


def test_an_article_over_the_ceiling_is_never_offered_for_approval(stub_pipeline):
    # Refused, not offered: approving something the app will not build is a
    # click that can only end in an error card.
    stub_pipeline["text"] = over_the_ceiling()
    job = jobs.create()
    thread = run_in_thread(job, "https://example.com/a", confirm=True)
    thread.join(timeout=5)
    assert job.state == "error"
    assert stub_pipeline["synth"] == 0


def test_the_refusal_hands_the_card_the_numbers_that_explain_it(stub_pipeline):
    # The card says "bis zu N Minuten · Grenze M Minuten" and must not work
    # either figure out for itself — a mirrored rate goes stale silently.
    stub_pipeline["text"] = over_the_ceiling()
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)

    payload = jobs.snapshot(job)
    assert payload["ceiling_seconds"] == config.MAX_EPISODE_SECONDS
    assert payload["longest_seconds"] > payload["ceiling_seconds"]


def test_an_article_just_inside_the_ceiling_is_not_refused(stub_pipeline):
    # The other side of the boundary, not merely a short article: this one is
    # long enough that a ceiling off by more than 10% would turn it away.
    stub_pipeline["text"] = narration_of(config.MAX_EPISODE_SECONDS * 0.9)
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)
    assert job.state == "done"
    assert jobs.snapshot(job)["longest_seconds"] < config.MAX_EPISODE_SECONDS


def test_a_second_job_synthesizes_while_the_first_is_still_fetching(monkeypatch):
    """The gate must protect synthesis, not the fetch.

    A job parks here waiting for a human to approve the spend. If the gate
    covered the fetch, that job would hold it and nothing else could ever start.
    """
    order = []
    first_may_finish_fetching = threading.Event()

    def slow_fetch(url, language="de", persona="voll"):
        order.append(f"fetch-start {url}")
        if "first" in url:
            first_may_finish_fetching.wait(timeout=5)
        order.append(f"fetch-end {url}")
        return "Ein Absatz."

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", slow_fetch)
    monkeypatch.setattr(
        jobs.tts_agent,
        "synthesize_all",
        lambda chunks, voice, language="de", **kw: order.append("synth")
        or [make_wav(1.0, value=0)],
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda wav: b"mp3")

    first = run_in_thread(jobs.create(), "https://example.com/first")
    second = run_in_thread(jobs.create(), "https://example.com/second")
    # The second job must get all the way through while the first is still
    # fetching.
    for _ in range(50):
        if "synth" in order:
            break
        time.sleep(0.05)
    assert "synth" in order, order

    first_may_finish_fetching.set()
    first.join(timeout=5)
    second.join(timeout=5)


def test_a_job_parked_at_the_gate_says_so_and_stops_its_clock(
    monkeypatch, stub_pipeline
):
    # Two claims about the same moment, so one blocked gate to set it up.
    #
    # It has to SAY it is waiting: the gate sits after the fetch, so a queued job
    # has narration, a clock and a progress bar exactly like a working one, and
    # the card would otherwise promise "Synthese wird vorbereitet" for the whole
    # wait.
    #
    # And the clock must not run: `elapsed` is divided by the chunks done to
    # project a finishing time and is shown as how long the episode took, so a
    # queue wait counted into it would inflate both.
    inside = threading.Event()
    release = threading.Event()

    def gated_synth(chunks, voice, language="de", **kwargs):
        inside.set()
        release.wait(5)
        return [make_wav(1.0, value=0)]

    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", gated_synth)
    blocker = run_in_thread(jobs.create(), "https://example.com/slow")
    assert inside.wait(5)
    waiting = jobs.create()
    waiter = run_in_thread(waiting, "https://example.com/queued")
    time.sleep(0.5)

    parked = jobs.snapshot(waiting)
    assert parked["queued"] is True
    assert waiting.stage == jobs.STAGES["queued"]
    # Its own fetch counts as work; the half second spent at the gate does not.
    assert parked["elapsed"] < 0.3

    release.set()
    blocker.join(5)
    waiter.join(5)
    finished = jobs.snapshot(waiting)
    assert finished["queued"] is False
    # And once it does run, it measures its own work, not the wait before it.
    assert finished["elapsed"] < 0.3


def test_a_failing_job_still_lets_the_next_one_through(monkeypatch, stub_pipeline):
    def boom(url, language="de", persona="voll"):
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", boom)
    jobs.run(jobs.create(), "https://example.com/dead", "Iapetus", confirm=False)

    # A leaked lock would leave this hanging forever rather than failing fast.
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de", persona="voll": "Ein Satz.")
    later = jobs.create()
    run_in_thread(later, "https://example.com/a").join(5)
    assert later.state == "done"


def test_an_unexpected_crash_still_lets_the_next_one_through(monkeypatch, stub_pipeline):
    monkeypatch.setattr(
        jobs.content_agent,
        "fetch_narration",
        lambda url, language="de", persona="voll": (_ for _ in ()).throw(ZeroDivisionError("boom")),
    )
    jobs.run(jobs.create(), "https://example.com/crash", "Iapetus", confirm=False)

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de", persona="voll": "Ein Satz.")
    later = jobs.create()
    run_in_thread(later, "https://example.com/a").join(5)
    assert later.state == "done"


def test_a_failed_encode_fails_the_job_without_storing_anything(monkeypatch):
    from backend import errors

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url, language="de", persona="voll": "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [make_wav(1.0, value=0)]
    )

    def broken(data):
        raise errors.PipelineError(errors.FFMPEG_MISSING)

    monkeypatch.setattr(jobs.encode, "to_mp3", broken)

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", confirm=False)

    assert job.state == "error"
    assert job.error == errors.FFMPEG_MISSING
    key = store.audio_key("https://example.com/a", "Iapetus", "de")
    assert not store.has_audio(key)
    assert store.load_meta(key) is None


def test_the_snapshot_carries_the_persona():
    # The retry button rebuilds a job from its own snapshot. A persona missing
    # here would silently retry in the wrong style.
    assert jobs.snapshot(jobs.Job(id="x", persona="kurz"))["persona"] == "kurz"


def test_an_episode_records_which_persona_made_it():
    assert store.Episode().persona == ""


def test_the_persona_reaches_the_model_and_the_stored_record(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus", "de", "kurz", confirm=False)
    assert stub_pipeline["persona"] == "kurz"
    assert store.load_meta(job.audio_id).persona == "kurz"


def test_two_personas_of_one_article_are_two_episodes(stub_pipeline):
    # Sharing a key would serve whichever was made first in place of the other,
    # for good — the money for the second one spent on nothing.
    long_job = jobs.create()
    jobs.run(long_job, "https://example.com/a", "Iapetus", "de", "voll", confirm=False)
    short_job = jobs.create()
    jobs.run(short_job, "https://example.com/a", "Iapetus", "de", "kurz", confirm=False)

    assert long_job.audio_id != short_job.audio_id
    assert len(store.list_meta()) == 2
    assert stub_pipeline["synth"] == 2
