import base64
import threading
import time

import pytest

from backend import errors, tts_agent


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


def test_results_keep_their_original_order_despite_arrival_order():
    # Earlier chunks are made deliberately slower, so completion order is the
    # reverse of input order. Appending on completion would fail this test.
    total = 6

    def slow_synth(text, voice, token):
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

    def counting_synth(text, voice, token):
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
        synth=lambda text, voice, token: b"audio",
    )
    assert sorted(seen) == [(1, 3), (2, 3), (3, 3)]


def test_a_failing_chunk_is_retried_once():
    attempts = {"count": 0}

    def flaky_synth(text, voice, token):
        attempts["count"] += 1
        if attempts["count"] == 1:
            raise RuntimeError("connection reset")
        return b"audio"

    assert tts_agent.synthesize_all(["a"], "Iapetus", synth=flaky_synth) == [b"audio"]
    assert attempts["count"] == 2


def test_failing_twice_aborts_the_whole_job_with_no_partial_audio():
    def always_failing(text, voice, token):
        raise RuntimeError("connection reset")

    with pytest.raises(errors.PipelineError) as excinfo:
        tts_agent.synthesize_all(["a", "b"], "Iapetus", synth=always_failing)
    assert str(excinfo.value) == errors.SYNTHESIS_FAILED


def test_expired_credentials_are_not_retried_and_say_what_to_run():
    attempts = {"count": 0}

    def unauthorised(text, voice, token):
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
