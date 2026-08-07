import base64
import threading
import time

import pytest

from backend import cache, config, errors, tts_agent


@pytest.fixture(autouse=True)
def temporary_cache(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(config, "CHUNK_DIR", tmp_path / "chunks")


def test_request_body_matches_the_verified_api_shape():
    body = tts_agent.build_request("Guten Tag.", "Iapetus")
    assert body["input"]["text"] == "Guten Tag."
    assert body["input"]["prompt"].startswith("Sprich wie ein")
    assert body["voice"] == {
        "languageCode": "de-DE",
        "name": "Iapetus",
        "modelName": "gemini-2.5-flash-tts",
    }
    assert body["audioConfig"] == {
        "audioEncoding": "LINEAR16",
        "sampleRateHertz": 24000,
    }


def test_style_prompt_is_identical_for_every_chunk():
    first = tts_agent.build_request("Erster Teil.", "Iapetus")["input"]["prompt"]
    second = tts_agent.build_request("Zweiter Teil.", "Iapetus")["input"]["prompt"]
    assert first == second


def test_rate_limit_becomes_a_transient_error(monkeypatch):
    class Busy:
        status_code = 429

        def raise_for_status(self):
            raise AssertionError("should not be reached")

    monkeypatch.setattr(tts_agent.requests, "post", lambda *a, **k: Busy())
    with pytest.raises(errors.TransientError):
        tts_agent.synthesize_chunk("Ein Satz.", "Iapetus", "token")


def test_server_error_becomes_a_transient_error(monkeypatch):
    class Broken:
        status_code = 503

        def raise_for_status(self):
            raise AssertionError("should not be reached")

    monkeypatch.setattr(tts_agent.requests, "post", lambda *a, **k: Broken())
    with pytest.raises(errors.TransientError):
        tts_agent.synthesize_chunk("Ein Satz.", "Iapetus", "token")


def test_unauthorized_is_permanent_not_transient(monkeypatch):
    class Denied:
        status_code = 401

        def raise_for_status(self):
            raise AssertionError("should not be reached")

    monkeypatch.setattr(tts_agent.requests, "post", lambda *a, **k: Denied())
    with pytest.raises(errors.PipelineError) as caught:
        tts_agent.synthesize_chunk("Ein Satz.", "Iapetus", "token")
    assert str(caught.value) == errors.AUTH_EXPIRED


def test_results_keep_their_original_order_despite_arrival_order():
    # Earlier chunks are made deliberately slower, so completion order is the
    # reverse of input order. Appending on completion would fail this test.
    total = 6

    def slow_synth(text, voice, token, language=None):
        index = int(text.split()[-1])
        time.sleep(0.05 * (total - index))
        return f"audio-{index}".encode()

    chunks = [f"Absatz {i}" for i in range(total)]
    result = tts_agent.synthesize_all(chunks, "Iapetus", synth=slow_synth)
    assert result == [f"audio-{i}".encode() for i in range(total)]


def test_concurrency_is_capped_at_four():
    active = 0
    peak = 0
    lock = threading.Lock()

    def counting_synth(text, voice, token, language=None):
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.05)
        with lock:
            active -= 1
        return b"audio"

    tts_agent.synthesize_all(
        [f"Absatz {i}" for i in range(12)], "Iapetus", synth=counting_synth
    )
    assert peak <= 4


def test_progress_is_reported_for_every_chunk():
    seen = []
    tts_agent.synthesize_all(
        ["a", "b", "c"],
        "Iapetus",
        on_progress=lambda done, total: seen.append((done, total)),
        synth=lambda text, voice, token, language=None: b"audio",
    )
    assert sorted(seen) == [(1, 3), (2, 3), (3, 3)]


def test_a_failing_chunk_is_retried():
    attempts = {"count": 0}

    def flaky_synth(text, voice, token, language=None):
        attempts["count"] += 1
        if attempts["count"] == 1:
            raise RuntimeError("connection reset")
        return b"audio"

    assert tts_agent.synthesize_all(
        ["a"], "Iapetus", synth=flaky_synth, sleep=lambda seconds: None
    ) == [b"audio"]
    assert attempts["count"] == 2


def test_failing_twice_aborts_the_whole_job_with_no_partial_audio():
    def always_failing(text, voice, token, language=None):
        raise RuntimeError("connection reset")

    with pytest.raises(errors.PipelineError) as excinfo:
        tts_agent.synthesize_all(
            ["a", "b"], "Iapetus", synth=always_failing, sleep=lambda seconds: None
        )
    assert str(excinfo.value) == errors.SYNTHESIS_FAILED


def test_expired_credentials_are_not_retried_and_say_what_to_run():
    attempts = {"count": 0}

    def unauthorised(text, voice, token, language=None):
        attempts["count"] += 1
        raise errors.PipelineError(errors.AUTH_EXPIRED)

    with pytest.raises(errors.PipelineError) as excinfo:
        tts_agent.synthesize_all(["a"], "Iapetus", synth=unauthorised)
    assert str(excinfo.value) == errors.AUTH_EXPIRED
    assert attempts["count"] == 1


def test_synthesize_chunk_decodes_the_base64_payload(monkeypatch):
    class FakeResponse:
        status_code = 200

        def raise_for_status(self):
            pass

        def json(self):
            return {"audioContent": base64.b64encode(b"RIFFdata").decode()}

    monkeypatch.setattr(tts_agent.requests, "post", lambda *a, **k: FakeResponse())
    assert tts_agent.synthesize_chunk("Guten Tag.", "Iapetus", "token") == b"RIFFdata"


def test_synthesize_chunk_turns_401_into_the_auth_message(monkeypatch):
    class Unauthorised:
        status_code = 401
        text = "UNAUTHENTICATED"

        def raise_for_status(self):
            raise RuntimeError("401")

        def json(self):
            return {}

    monkeypatch.setattr(tts_agent.requests, "post", lambda *a, **k: Unauthorised())
    with pytest.raises(errors.PipelineError) as excinfo:
        tts_agent.synthesize_chunk("Guten Tag.", "Iapetus", "token")
    assert str(excinfo.value) == errors.AUTH_EXPIRED


def test_a_transient_failure_is_retried_after_a_wait():
    attempts = []
    waits = []

    def flaky(text, voice, token, language=None):
        attempts.append(text)
        if len(attempts) < 3:
            raise errors.TransientError("HTTP 429")
        return b"audio"

    result = tts_agent.synthesize_all(
        ["Ein Satz."], "Iapetus", synth=flaky, sleep=waits.append
    )
    assert result == [b"audio"]
    assert len(attempts) == 3


def test_backoff_grows_rather_than_hammering():
    waits = []

    def always_busy(text, voice, token, language=None):
        raise errors.TransientError("HTTP 429")

    with pytest.raises(errors.PipelineError):
        tts_agent.synthesize_all(
            ["Ein Satz."], "Iapetus", synth=always_busy, sleep=waits.append
        )
    # A flat 2-second retry is useless against a rate limit; each wait must be
    # longer than the last.
    assert waits == sorted(waits)
    assert waits[-1] > waits[0]
    assert len(waits) == tts_agent._MAX_ATTEMPTS - 1


def test_giving_up_reports_a_user_facing_error():
    def always_busy(text, voice, token, language=None):
        raise errors.TransientError("HTTP 503")

    with pytest.raises(errors.PipelineError) as caught:
        tts_agent.synthesize_all(
            ["Ein Satz."], "Iapetus", synth=always_busy, sleep=lambda s: None
        )
    assert str(caught.value) == errors.SYNTHESIS_FAILED


def test_auth_failure_is_not_retried():
    attempts = []

    def expired(text, voice, token, language=None):
        attempts.append(text)
        raise errors.PipelineError(errors.AUTH_EXPIRED)

    with pytest.raises(errors.PipelineError) as caught:
        tts_agent.synthesize_all(
            ["Ein Satz."], "Iapetus", synth=expired, sleep=lambda s: None
        )
    assert str(caught.value) == errors.AUTH_EXPIRED
    assert len(attempts) == 1  # retrying expired credentials is pointless


def test_a_synthesized_chunk_is_cached():
    calls = []

    def counting(text, voice, token, language=None):
        calls.append(text)
        return b"audio"

    tts_agent.synthesize_all(["Ein Satz."], "Iapetus", synth=counting)
    assert cache.read_chunk(cache.chunk_key("Ein Satz.", "Iapetus", "de")) == b"audio"
    assert len(calls) == 1


def test_a_resumed_job_does_not_pay_for_cached_chunks():
    calls = []

    def counting(text, voice, token, language=None):
        calls.append(text)
        return b"fresh"

    cache.write_chunk(cache.chunk_key("Erster.", "Iapetus", "de"), b"already paid")
    result = tts_agent.synthesize_all(
        ["Erster.", "Zweiter."], "Iapetus", synth=counting
    )
    assert result == [b"already paid", b"fresh"]
    assert calls == ["Zweiter."]  # the cached chunk was never re-synthesized


def test_an_empty_cached_chunk_is_re_synthesized_not_served():
    # A 0-byte cache entry is what an interrupted write can leave behind.
    # Treating it as a finished chunk drops a paragraph from the episode and
    # still reports success — the "no partial audio" rule, broken silently.
    calls = []

    def counting(text, voice, token, language=None):
        calls.append(text)
        return b"frisch"

    cache.write_chunk(cache.chunk_key("Erster.", "Iapetus", "de"), b"")
    result = tts_agent.synthesize_all(["Erster.", "Zweiter."], "Iapetus", synth=counting)

    assert result == [b"frisch", b"frisch"]
    # sorted: chunks are synthesized concurrently, so arrival order is not fixed.
    assert sorted(calls) == ["Erster.", "Zweiter."]  # the empty entry was not reused


def test_an_empty_chunk_aborts_rather_than_shortening_the_episode():
    # Filtering empties out would hand back a short episode that plays cleanly
    # and reports success. A failed job is the better outcome.
    def silent(text, voice, token, language=None):
        return b"" if text == "Zweiter." else b"audio"

    with pytest.raises(errors.PipelineError) as caught:
        tts_agent.synthesize_all(
            ["Erster.", "Zweiter."], "Iapetus", synth=silent, sleep=lambda s: None
        )
    assert str(caught.value) == errors.SYNTHESIS_FAILED


def test_a_200_carrying_no_audio_is_transient_not_stored_as_silence(monkeypatch):
    class Empty:
        status_code = 200

        def raise_for_status(self):
            pass

        def json(self):
            return {"audioContent": ""}

    monkeypatch.setattr(tts_agent.requests, "post", lambda *a, **k: Empty())
    with pytest.raises(errors.TransientError):
        tts_agent.synthesize_chunk("Guten Tag.", "Iapetus", "token")


def test_chunks_are_filed_under_the_episode_they_belong_to():
    def echo(text, voice, token, language=None):
        return b"audio"

    scope = "a" * 16
    tts_agent.synthesize_all(["Ein Satz."], "Iapetus", synth=echo, scope=scope)
    key = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    assert cache.read_chunk(key, scope) == b"audio"
    # Clearing a different episode's scratch must not reach this one.
    cache.clear_chunks("b" * 16)
    assert cache.read_chunk(key, scope) == b"audio"


def test_the_cache_is_keyed_per_voice():
    cache.write_chunk(cache.chunk_key("Ein Satz.", "Iapetus", "de"), b"iapetus")

    def counting(text, voice, token, language=None):
        return b"umbriel"

    assert tts_agent.synthesize_all(["Ein Satz."], "Umbriel", synth=counting) == [
        b"umbriel"
    ]


def test_chunks_are_still_returned_in_original_order():
    order = ["Eins.", "Zwei.", "Drei.", "Vier.", "Fünf."]

    def echo(text, voice, token, language=None):
        return text.encode("utf-8")

    result = tts_agent.synthesize_all(order, "Iapetus", synth=echo)
    assert result == [t.encode("utf-8") for t in order]


def test_progress_is_reported_once_per_chunk():
    seen = []

    def echo(text, voice, token, language=None):
        return b"audio"

    tts_agent.synthesize_all(
        ["A.", "B.", "C."], "Iapetus", synth=echo, on_progress=lambda d, t: seen.append((d, t))
    )
    assert sorted(seen) == [(1, 3), (2, 3), (3, 3)]


def test_no_chunks_means_no_work():
    assert tts_agent.synthesize_all([], "Iapetus", synth=None) == []
