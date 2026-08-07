import time

import pytest

from backend import cache, errors, jobs


@pytest.fixture(autouse=True)
def temporary_cache_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(cache.config, "CACHE_DIR", tmp_path)
    return tmp_path


@pytest.fixture
def stub_pipeline(monkeypatch):
    """Replace both Google calls with deterministic local stand-ins."""
    calls = {"fetch": 0, "synth": 0}

    def fake_fetch(url):
        calls["fetch"] += 1
        return "Erster Absatz.\n\nZweiter Absatz."

    def fake_synth(chunks, voice, on_progress=None):
        calls["synth"] += 1
        for index in range(len(chunks)):
            if on_progress:
                on_progress(index + 1, len(chunks))
        return [f"{voice}-{i}".encode() for i in range(len(chunks))]

    monkeypatch.setattr(jobs.content_agent, "fetch_narration", fake_fetch)
    monkeypatch.setattr(jobs.tts_agent, "synthesize_all", fake_synth)
    monkeypatch.setattr(jobs.audio, "concat_wav", lambda blobs: b"".join(blobs))
    return calls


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
    assert job.audio_id == cache.audio_key("https://example.com/a", "Iapetus")
    assert job.error is None
    assert cache.has_audio(job.audio_id)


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
        cache.audio_path(first.audio_id).read_bytes()
        != cache.audio_path(second.audio_id).read_bytes()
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
