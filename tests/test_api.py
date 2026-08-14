import pytest
from fastapi.testclient import TestClient

from backend import config, jobs, main


@pytest.fixture
def client():
    return TestClient(main.app)


@pytest.fixture
def no_background_work(monkeypatch):
    """Create the job record without running the real pipeline."""
    started = {}

    def fake_start(url, voice, language=None, persona=None, confirm=True, force=False):
        started["url"] = url
        started["voice"] = voice
        started["language"] = language
        started["persona"] = persona
        started["confirm"] = confirm
        started["force"] = force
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


def test_confirm_rejects_an_unknown_job(client):
    assert client.post("/confirm/nope", json={"proceed": True}).status_code == 404


def test_confirm_rejects_a_job_that_is_not_waiting(client, no_background_work):
    # A fresh job is `pending`, not `awaiting`. Answering it would be answering
    # a question nobody asked.
    job_id = client.post("/process", json={"url": "https://example.com/a"}).json()[
        "job_id"
    ]
    assert client.post(f"/confirm/{job_id}", json={"proceed": True}).status_code == 409


def test_confirm_answers_a_job_that_is_waiting(client, no_background_work):
    job_id = client.post("/process", json={"url": "https://example.com/a"}).json()[
        "job_id"
    ]
    jobs.get(job_id).state = "awaiting"
    response = client.post(f"/confirm/{job_id}", json={"proceed": False})
    assert response.status_code == 200
    assert response.json() == {"ok": True}
    assert jobs.get(job_id).state == "cancelled"


def test_process_accepts_the_confirm_flag(client, no_background_work):
    response = client.post(
        "/process",
        json={"url": "https://example.com/a", "voice": "Iapetus", "confirm": False},
    )
    assert response.status_code == 200
    assert no_background_work["confirm"] is False


def test_process_asks_for_confirmation_unless_told_otherwise(
    client, no_background_work
):
    client.post("/process", json={"url": "https://example.com/a"})
    assert no_background_work["confirm"] is True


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


def test_process_accepts_each_offered_language(client, no_background_work):
    for language in config.LANGUAGES:
        response = client.post(
            "/process",
            json={
                "url": "https://example.com/a",
                "voice": "Iapetus",
                "language": language,
            },
        )
        assert response.status_code == 200, language
        assert no_background_work["language"] == language


def test_process_rejects_an_unknown_language(client, no_background_work):
    response = client.post(
        "/process",
        json={"url": "https://example.com/a", "voice": "Iapetus", "language": "zz"},
    )
    assert response.status_code == 400
    assert "language" in response.json()["detail"].lower()
    assert no_background_work == {}


def test_process_defaults_to_german_when_no_language_is_given(client, no_background_work):
    response = client.post(
        "/process", json={"url": "https://example.com/a", "voice": "Iapetus"}
    )
    assert response.status_code == 200
    assert no_background_work["language"] == "de"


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


def test_the_narration_is_fetched_once_from_its_own_route(client):
    job = jobs.create()
    job.text = "Erster Absatz.\n\nZweiter Absatz."
    response = client.get(f"/text/{job.id}")
    assert response.status_code == 200
    assert response.json() == {"text": "Erster Absatz.\n\nZweiter Absatz."}


def test_the_narration_of_a_job_that_has_none_yet_is_null(client):
    job = jobs.create()
    response = client.get(f"/text/{job.id}")
    # 200 with null, not 404: the job exists, the narration does not exist yet,
    # and the UI has to tell those apart from a job the server has forgotten.
    assert response.status_code == 200
    assert response.json() == {"text": None}


def test_the_narration_of_an_unknown_job_is_404(client):
    assert client.get("/text/nope").status_code == 404


def test_audio_endpoint_serves_mp3(client):
    from backend import store

    store.save_audio("0123456789abcdef", b"fake mp3 bytes")

    response = client.get("/audio/0123456789abcdef")
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.content == b"fake mp3 bytes"


@pytest.mark.parametrize("bad_id", ["XYZ", "0" * 17, "0" * 15, "not-a-hex-key", "%2e%2e"])
def test_an_invalid_audio_id_is_refused_by_the_guard_itself(client, bad_id):
    # 400 exactly, not "400 or 404". A traversal-shaped path never reaches the
    # handler at all — the router answers 404 first — so asserting `in (400,
    # 404)` passes even with the guard deleted. Only a routable-but-invalid key
    # exercises is_valid_key, and only 400 proves it ran.
    assert client.get(f"/audio/{bad_id}").status_code == 400


def test_a_file_outside_the_episode_store_is_never_served(client, tmp_path, monkeypatch):
    from backend import config

    # STORE_DIR, not CACHE_DIR: episodes are what /audio serves, and the two are
    # different directories now. Set here as well as in conftest on purpose —
    # the secret has to sit *outside* the served directory for `../secret` to be
    # a real escape, and if STORE_DIR were ever tmp_path itself the traversal
    # would land above tmp_path, find nothing, and pass for the wrong reason.
    monkeypatch.setattr(config, "STORE_DIR", tmp_path / "episodes")
    secret = tmp_path / "secret.mp3"
    secret.write_bytes(b"not yours")

    for attempt in ("../secret", "..%2Fsecret", "%2e%2e%2fsecret.mp3"):
        response = client.get(f"/audio/{attempt}")
        assert response.status_code in (400, 404)
        assert b"not yours" not in response.content


def test_missing_audio_is_404(client):
    assert client.get("/audio/" + "a" * 16).status_code == 404


def test_path_traversal_in_the_audio_id_is_refused(client):
    response = client.get("/audio/..%2F..%2Fetc%2Fpasswd")
    assert response.status_code in (400, 404)


def test_audio_still_answers_a_range_request(client):
    from backend import store

    store.save_audio("0123456789abcdef", bytes(range(256)) * 100)
    response = client.get("/audio/0123456789abcdef", headers={"Range": "bytes=100-199"})
    assert response.status_code == 206
    assert response.headers["content-range"] == "bytes 100-199/25600"
    assert len(response.content) == 100


def test_export_returns_every_record(client):
    from backend import store

    store.save_meta(store.Episode(key="a" * 16, title="Eins", created="2026-08-01T00:00:00Z"))
    store.save_meta(store.Episode(key="b" * 16, title="Zwei", created="2026-08-02T00:00:00Z"))
    payload = client.get("/export").json()
    assert [e["title"] for e in payload["episodes"]] == ["Zwei", "Eins"]   # newest first


def test_export_of_an_empty_library_is_an_empty_list(client):
    assert client.get("/export").json() == {"episodes": []}


def test_episodes_lists_newest_first(client):
    from backend import store

    store.save_meta(store.Episode(key="a" * 16, title="Alt", created="2026-08-01T00:00:00Z"))
    store.save_meta(store.Episode(key="b" * 16, title="Neu", created="2026-08-02T00:00:00Z"))
    payload = client.get("/episodes").json()
    assert [e["title"] for e in payload["episodes"]] == ["Neu", "Alt"]


def test_the_list_leaves_the_narration_out(client):
    from backend import store

    store.save_meta(store.Episode(key="a" * 16, text="Ein langer Absatz." * 500))
    listed = client.get("/episodes").json()["episodes"][0]
    assert "text" not in listed
    # ...but everything the library row draws is there.
    for field in ("key", "title", "host", "created", "voice", "language", "duration", "size_bytes"):
        assert field in listed, field


def test_an_empty_library_lists_nothing(client):
    assert client.get("/episodes").json() == {"episodes": []}


def test_one_episode_comes_back_whole(client):
    from backend import store

    store.save_meta(store.Episode(key="a" * 16, title="Eins", text="Der Text.",
                                  peaks=[1, 2, 3], chapters=[{"title": "K", "start": 1.5}]))
    payload = client.get(f"/episodes/{'a' * 16}").json()
    assert payload["text"] == "Der Text."
    assert payload["peaks"] == [1, 2, 3]
    assert payload["chapters"] == [{"title": "K", "start": 1.5}]


def test_an_unknown_episode_is_404_and_a_malformed_key_is_400(client):
    assert client.get(f"/episodes/{'a' * 16}").status_code == 404
    assert client.get("/episodes/not-a-key").status_code == 400
    assert client.delete("/episodes/not-a-key").status_code == 400


def test_deleting_removes_the_episode(client):
    from backend import store

    store.save_audio("a" * 16, b"mp3 bytes")
    store.save_meta(store.Episode(key="a" * 16, title="Weg"))
    assert client.delete(f"/episodes/{'a' * 16}").status_code == 200
    assert client.get("/episodes").json() == {"episodes": []}
    assert client.get(f"/audio/{'a' * 16}").status_code == 404


def test_deleting_something_absent_is_404(client):
    assert client.delete(f"/episodes/{'a' * 16}").status_code == 404


def test_process_accepts_force(client, no_background_work):
    response = client.post(
        "/process",
        json={"url": "https://example.com/a", "voice": "Iapetus", "confirm": False, "force": True},
    )
    assert response.status_code == 200
    assert no_background_work["force"] is True


def test_process_does_not_force_unless_asked(client, no_background_work):
    client.post("/process", json={"url": "https://example.com/a"})
    assert no_background_work["force"] is False


def test_root_serves_the_frontend(client):
    response = client.get("/")
    assert response.status_code == 200
    assert "text/html" in response.headers["content-type"]
    assert "<audio" in response.text


def test_stylesheets_are_served(client):
    for name in ("styles.css", "app.css"):
        response = client.get(f"/static/{name}")
        assert response.status_code == 200, name
        assert "css" in response.headers["content-type"]


def test_fonts_are_served(client):
    response = client.get("/static/fonts/caprasimo-latin.woff2")
    assert response.status_code == 200
    assert response.content[:4] == b"wOF2"


def test_the_page_and_its_assets_are_always_revalidated(client):
    # Without this the browser invents its own freshness lifetime and can serve
    # a stale app.js for around two days after a deploy — new markup driven by
    # old behaviour, with nothing on screen to suggest caching. "no-cache" means
    # "ask every time", not "do not store": the 304 answer stays cheap.
    for path in ("/", "/static/app.js", "/static/styles.css"):
        response = client.get(path)
        assert response.status_code == 200, path
        assert response.headers["cache-control"] == "no-cache", path


def test_a_revalidated_asset_still_answers_304(client):
    # The point of no-cache over no-store: the bytes are only re-sent when they
    # actually changed.
    first = client.get("/static/app.js")
    second = client.get(
        "/static/app.js", headers={"if-none-match": first.headers["etag"]}
    )
    assert second.status_code == 304
    assert second.headers["cache-control"] == "no-cache"


def test_the_static_mount_does_not_shadow_the_api(client):
    # StaticFiles mounted at "/" would swallow these. It must be at /static.
    assert client.get("/status/nope").status_code == 404
    assert client.post("/process", json={"url": "nope"}).status_code == 400


def test_process_accepts_a_persona(client, no_background_work):
    response = client.post(
        "/process", json={"url": "https://example.com/a", "persona": "kurz"}
    )
    assert response.status_code == 200
    assert no_background_work["persona"] == "kurz"


def test_process_defaults_to_the_full_persona(client, no_background_work):
    # An older client that sends no persona at all keeps working unchanged.
    client.post("/process", json={"url": "https://example.com/a"})
    assert no_background_work["persona"] == "voll"


def test_an_unknown_persona_is_refused_before_anything_is_spent(client):
    response = client.post(
        "/process", json={"url": "https://example.com/a", "persona": "professor"}
    )
    assert response.status_code == 400
    assert "persona" in response.json()["detail"].lower()
