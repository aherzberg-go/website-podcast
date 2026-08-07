import pytest
from fastapi.testclient import TestClient

from backend import cache, jobs, main


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(cache.config, "CACHE_DIR", tmp_path)
    return TestClient(main.app)


@pytest.fixture
def no_background_work(monkeypatch):
    """Create the job record without running the real pipeline."""
    started = {}

    def fake_start(url, voice):
        started["url"] = url
        started["voice"] = voice
        return jobs.create()

    monkeypatch.setattr(main.jobs, "start", fake_start)
    return started


def test_process_returns_a_job_id(client, no_background_work):
    response = client.post(
        "/process", json={"url": "https://example.com/a", "voice": "Umbriel"}
    )
    assert response.status_code == 200
    assert response.json()["job_id"]
    assert no_background_work["voice"] == "Umbriel"


def test_voice_defaults_to_iapetus(client, no_background_work):
    client.post("/process", json={"url": "https://example.com/a"})
    assert no_background_work["voice"] == "Iapetus"


def test_unknown_voice_is_rejected_before_any_google_call(client, no_background_work):
    response = client.post(
        "/process", json={"url": "https://example.com/a", "voice": "Zephyr"}
    )
    assert response.status_code == 400
    assert "Iapetus" in response.json()["detail"]
    assert no_background_work == {}


def test_a_url_without_a_scheme_is_rejected(client, no_background_work):
    response = client.post("/process", json={"url": "example.com/a"})
    assert response.status_code == 400
    assert no_background_work == {}


def test_status_reports_the_job(client, no_background_work):
    job_id = client.post("/process", json={"url": "https://example.com/a"}).json()[
        "job_id"
    ]
    payload = client.get(f"/status/{job_id}").json()
    assert payload["state"] in ("pending", "running", "done", "error")
    assert "progress" in payload


def test_status_of_an_unknown_job_is_404(client):
    assert client.get("/status/nope").status_code == 404


def test_audio_is_served_as_wav(client, tmp_path):
    key = cache.audio_key("https://example.com/a", "Iapetus")
    cache.write_audio(key, b"RIFF0000WAVEfake")
    response = client.get(f"/audio/{key}")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/wav"
    assert response.content == b"RIFF0000WAVEfake"


def test_missing_audio_is_404(client):
    assert client.get("/audio/" + "a" * 16).status_code == 404


def test_path_traversal_in_the_audio_id_is_refused(client):
    response = client.get("/audio/..%2F..%2Fetc%2Fpasswd")
    assert response.status_code in (400, 404)


def test_root_serves_the_frontend(client):
    response = client.get("/")
    assert response.status_code == 200
    assert "<audio" in response.text
