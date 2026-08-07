import time

import pytest

from backend import cache, config, errors, jobs, store


@pytest.fixture(autouse=True)
def temporary_cache_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(cache.config, "CACHE_DIR", tmp_path)
    # Without this the chunk cache writes into the real backend/cache/chunks
    # and tests start seeing each other's audio.
    monkeypatch.setattr(cache.config, "CHUNK_DIR", tmp_path / "chunks")
    return tmp_path


@pytest.fixture
def stub_pipeline(monkeypatch):
    """Replace both Google calls and the encoder with local stand-ins."""
    calls = {"fetch": 0, "synth": 0}

    def fake_fetch(url):
        calls["fetch"] += 1
        return "Erster Absatz.\n\nZweiter Absatz."

    # Note the `language` parameter: jobs.run now passes it positionally, and
    # `scope` — the episode key the chunk scratch is filed under.
    def fake_synth(chunks, voice, language="de", on_progress=None, scope=""):
        calls["synth"] += 1
        for index in range(len(chunks)):
            if on_progress:
                on_progress(index + 1, len(chunks))
        return [_wav_saying(f"{voice}-{i}") for i in range(len(chunks))]

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", fake_fetch)
    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", fake_synth)
    # to_mp3 is stubbed rather than stubbing concat_wav: the pipeline now
    # measures the assembled WAV for duration and peaks, so it must be a real
    # WAV. Only the encoder is faked, and it echoes the voice so that
    # switching voices still produces different bytes.
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda wav: b"mp3:" + wav[:64])
    return calls


def _wav_saying(marker: str) -> bytes:
    """A tenth of a second of quiet noise, distinct per marker."""
    import io
    import wave

    seed = sum(marker.encode()) % 90 + 10
    frames = config.SAMPLE_RATE // 10
    samples = b"".join(
        ((i * seed) % 3000).to_bytes(2, "little", signed=True) for i in range(frames)
    )
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(config.SAMPLE_RATE)
        writer.writeframes(samples)
    return buffer.getvalue()


def test_a_new_job_starts_pending():
    job = jobs.create()
    assert job.state == "pending"
    assert jobs.get(job.id) is job


def test_unknown_job_id_returns_none():
    assert jobs.get("does-not-exist") is None


def test_successful_run_ends_done_with_text_and_audio(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")
    assert job.state == "done"
    assert job.text == "Erster Absatz.\n\nZweiter Absatz."
    assert job.audio_id == store.audio_key("https://example.com/a", "Iapetus", "de")
    assert job.error is None
    assert store.has_audio(job.audio_id)


def test_text_is_cached_and_reused_on_a_second_run(stub_pipeline):
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus")
    jobs.run(jobs.create(), "https://example.com/a", "Umbriel")
    # The text does not depend on the voice, so Step A runs only once.
    assert stub_pipeline["fetch"] == 1
    # The audio does depend on the voice, so Step B runs twice.
    assert stub_pipeline["synth"] == 2


def test_switching_voices_produces_different_audio(stub_pipeline):
    first = jobs.create()
    second = jobs.create()
    jobs.run(first, "https://example.com/a", "Iapetus")
    jobs.run(second, "https://example.com/a", "Umbriel")
    assert first.audio_id != second.audio_id
    assert (
        store.audio_path(first.audio_id).read_bytes()
        != store.audio_path(second.audio_id).read_bytes()
    )


def test_a_fully_cached_run_makes_no_api_calls(stub_pipeline):
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus")
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus")
    assert stub_pipeline["fetch"] == 1
    assert stub_pipeline["synth"] == 1


def test_retrieval_failure_ends_in_error_state(monkeypatch):
    def failing_fetch(url):
        raise errors.PipelineError(errors.RETRIEVAL_FAILED)

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", failing_fetch)
    job = jobs.create()
    jobs.run(job, "https://example.com/dead", "Iapetus")
    assert job.state == "error"
    assert job.error == errors.RETRIEVAL_FAILED
    assert job.audio_id is None


def test_an_unexpected_crash_still_produces_a_readable_error(monkeypatch):
    monkeypatch.setattr(
        jobs.content_agent,
        "fetch_narration",
        lambda url: (_ for _ in ()).throw(ZeroDivisionError("boom")),
    )
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")
    assert job.state == "error"
    assert job.error


def test_progress_reaches_the_end(stub_pipeline):
    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")
    assert job.progress == 1.0
    assert job.stage == jobs.STAGES["done"]


def test_snapshot_omits_fields_that_are_not_set():
    job = jobs.create()
    payload = jobs.snapshot(job)
    assert payload["state"] == "pending"
    assert "text" not in payload
    assert "audio_id" not in payload
    assert "error" not in payload


def test_start_runs_the_job_in_the_background(stub_pipeline):
    job = jobs.start("https://example.com/a", "Iapetus")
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
    wav = _one_second_of_wav()
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [wav]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")

    job = jobs.create()
    jobs.run(job, "https://example.com/an-article", "Iapetus")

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
    assert episode.created  # an ISO date, whatever today is


def test_a_finished_job_stores_mp3_not_wav(monkeypatch):
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [_one_second_of_wav()]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")

    assert store.audio_path(job.audio_id).suffix == ".mp3"
    assert store.audio_path(job.audio_id).read_bytes() == b"fake mp3"


def test_scratch_chunks_are_cleared_once_the_episode_is_stored(monkeypatch):
    from backend import cache

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [_one_second_of_wav()]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")
    # Chunk scratch is filed under the episode it belongs to.
    scope = store.audio_key("https://example.com/a", "Iapetus", "de")
    chunk_id = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    cache.write_chunk(chunk_id, b"scratch", scope)

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")

    assert cache.read_chunk(chunk_id, scope) is None


def test_an_already_stored_episode_skips_synthesis_entirely(monkeypatch):
    def must_not_run(*args, **kwargs):
        raise AssertionError("synthesis ran for an episode already on disk")

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", must_not_run)

    key = store.audio_key("https://example.com/a", "Iapetus", "de")
    # A *complete* stored episode is both halves: the MP3 and its record.
    # Audio alone is a half-written episode, and that must be rebuilt rather
    # than skipped — see test_an_mp3_without_its_metadata_record_is_rebuilt.
    store.save_audio(key, b"already here")
    store.save_meta(store.Episode(key=key, url="https://example.com/a"))

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")

    assert job.state == "done"
    assert job.audio_id == key


def test_one_job_finishing_does_not_destroy_another_jobs_paid_for_scratch(monkeypatch):
    # Two /process requests at once is reachable from two browser tabs. If the
    # first to finish wipes the shared scratch, the second has to re-pay for
    # chunks it already bought — the exact loss the chunk cache prevents.
    from backend import cache

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [_one_second_of_wav()]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")

    other = store.audio_key("https://example.com/still-running", "Umbriel", "de")
    other_chunk = cache.chunk_key("Ein langsamer Absatz.", "Umbriel", "de")
    cache.write_chunk(other_chunk, b"schon bezahlt", other)

    jobs.run(jobs.create(), "https://example.com/a", "Iapetus")

    assert cache.read_chunk(other_chunk, other) == b"schon bezahlt"


def test_an_mp3_without_its_metadata_record_is_rebuilt(monkeypatch):
    # The instance can go down between the two writes. Short-circuiting on the
    # MP3 alone means the episode never gets a record and stays permanently
    # invisible to the library, while the job still reports success.
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [_one_second_of_wav()]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")

    key = store.audio_key("https://example.com/a", "Iapetus", "de")
    store.save_audio(key, b"audio but no record")
    assert store.load_meta(key) is None

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")

    assert job.state == "done"
    assert store.load_meta(key) is not None
    assert [e.key for e in store.list_meta()] == [key]


def test_a_failure_writing_metadata_leaves_no_orphan_mp3(monkeypatch):
    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [_one_second_of_wav()]
    )
    monkeypatch.setattr(jobs.encode, "to_mp3", lambda data: b"fake mp3")
    monkeypatch.setattr(
        jobs.encode, "peaks", lambda *a, **k: (_ for _ in ()).throw(ValueError("boom"))
    )

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")

    assert job.state == "error"
    key = store.audio_key("https://example.com/a", "Iapetus", "de")
    assert not store.has_audio(key)  # no half-stored episode survives
    assert store.load_meta(key) is None


def test_a_failed_encode_fails_the_job_without_storing_anything(monkeypatch):
    from backend import errors

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", lambda url: "Ein Satz.")
    monkeypatch.setattr(
        jobs.tts_agent, "synthesize_all", lambda *a, **k: [_one_second_of_wav()]
    )

    def broken(data):
        raise errors.PipelineError(errors.FFMPEG_MISSING)

    monkeypatch.setattr(jobs.encode, "to_mp3", broken)

    job = jobs.create()
    jobs.run(job, "https://example.com/a", "Iapetus")

    assert job.state == "error"
    assert job.error == errors.FFMPEG_MISSING
    key = store.audio_key("https://example.com/a", "Iapetus", "de")
    assert not store.has_audio(key)
    assert store.load_meta(key) is None


def _one_second_of_wav() -> bytes:
    import io
    import wave

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as writer:
        writer.setnchannels(1)
        writer.setsampwidth(2)
        writer.setframerate(config.SAMPLE_RATE)
        writer.writeframes(b"\x00\x00" * config.SAMPLE_RATE)
    return buffer.getvalue()
