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


def test_audio_endpoint_serves_mp3(client, tmp_path, monkeypatch):
    from backend import config, store

    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)
    store.save_audio("0123456789abcdef", b"fake mp3 bytes")

    response = client.get("/audio/0123456789abcdef")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.content == b"fake mp3 bytes"


def test_audio_endpoint_still_rejects_path_traversal(client):
    response = client.get("/audio/..%2F..%2Fetc%2Fpasswd")
    assert response.status_code in (400, 404)


@pytest.mark.parametrize("bad_id", ["XYZ", "0" * 17, "0" * 15, "not-a-hex-key", "%2e%2e"])
def test_an_invalid_audio_id_is_refused_by_the_guard_itself(client, bad_id):
    # 400 exactly, not "400 or 404". A traversal-shaped path never reaches the
    # handler at all — the router answers 404 first — so asserting `in (400,
    # 404)` passes even with the guard deleted. Only a routable-but-invalid key
    # exercises is_valid_key, and only 400 proves it ran.
    assert client.get(f"/audio/{bad_id}").status_code == 400


def test_a_file_outside_the_cache_directory_is_never_served(client, tmp_path, monkeypatch):
    from backend import config

    monkeypatch.setattr(config, "CACHE_DIR", tmp_path / "cache")
    secret = tmp_path / "secret.mp3"
    secret.write_bytes(b"not yours")

    for attempt in ("../secret", "..%2Fsecret", "%2e%2e%2fsecret.mp3"):
        response = client.get(f"/audio/{attempt}")
        assert response.status_code in (400, 404)
        assert b"not yours" not in response.content


def test_audio_endpoint_404s_on_an_unknown_key(client, tmp_path, monkeypatch):
    from backend import config

    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)
    response = client.get("/audio/0123456789abcdef")
    assert response.status_code == 404


def test_missing_audio_is_404(client):
    assert client.get("/audio/" + "a" * 16).status_code == 404


def test_path_traversal_in_the_audio_id_is_refused(client):
    response = client.get("/audio/..%2F..%2Fetc%2Fpasswd")
    assert response.status_code in (400, 404)


def test_root_serves_the_frontend(client):
    response = client.get("/")
    assert response.status_code == 200
    assert "<audio" in response.text
