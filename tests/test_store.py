import json

import pytest

from backend import config, store


@pytest.fixture(autouse=True)
def temporary_store(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)


def an_episode(**overrides) -> store.Episode:
    fields = dict(
        key="0123456789abcdef",
        url="https://martinfowler.com/articles/exploring-gen-ai.html",
        host="martinfowler.com",
        title="Exploring Generative AI",
        created="2026-08-07",
        voice="Iapetus",
        language="de",
        chars=16_299,
        words=2_043,
        duration=988.05,
        size_bytes=8_000_000,
        cost_eur=0.26,
        peaks=[10, 40, 25],
        chunk_seconds=[120.0, 118.5, 130.2],
    )
    fields.update(overrides)
    return store.Episode(**fields)


def test_audio_key_separates_voice_and_language():
    base = store.audio_key("https://example.com/a", "Iapetus", "de")
    assert base != store.audio_key("https://example.com/a", "Umbriel", "de")
    assert base != store.audio_key("https://example.com/a", "Iapetus", "en")
    assert base != store.audio_key("https://example.com/b", "Iapetus", "de")


def test_audio_key_is_a_valid_path_segment():
    from backend import cache

    assert cache.is_valid_key(store.audio_key("https://example.com/a", "Iapetus", "de"))


def test_audio_is_stored_as_mp3():
    store.save_audio("0123456789abcdef", b"fake mp3 bytes")
    assert store.audio_path("0123456789abcdef").suffix == ".mp3"
    assert store.has_audio("0123456789abcdef")


def test_absent_audio_is_reported_absent():
    assert not store.has_audio("0123456789abcdef")


def test_metadata_round_trips():
    store.save_meta(an_episode())
    loaded = store.load_meta("0123456789abcdef")
    assert loaded == an_episode()


def test_absent_metadata_is_none():
    assert store.load_meta("0123456789abcdef") is None


def test_listing_is_newest_first():
    store.save_meta(an_episode(key="a" * 16, created="2026-08-01"))
    store.save_meta(an_episode(key="b" * 16, created="2026-08-07"))
    store.save_meta(an_episode(key="c" * 16, created="2026-08-04"))
    assert [e.created for e in store.list_meta()] == [
        "2026-08-07",
        "2026-08-04",
        "2026-08-01",
    ]


def test_listing_an_empty_store_is_empty():
    assert store.list_meta() == []


def test_a_record_from_an_older_version_still_loads():
    # Forward compatibility: a field added later must not make every existing
    # record unreadable.
    path = store.meta_path("0123456789abcdef")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"key": "0123456789abcdef", "title": "Nur ein Titel"}),
        encoding="utf-8",
    )
    loaded = store.load_meta("0123456789abcdef")
    assert loaded.title == "Nur ein Titel"
    assert loaded.peaks == []
    assert loaded.duration == 0.0


def test_an_unknown_field_is_ignored_rather_than_fatal():
    path = store.meta_path("0123456789abcdef")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"key": "0123456789abcdef", "invented_later": 42}),
        encoding="utf-8",
    )
    assert store.load_meta("0123456789abcdef").key == "0123456789abcdef"


def test_corrupt_metadata_is_skipped_not_fatal():
    # A half-written file must not make the whole library unreadable.
    good = an_episode(key="a" * 16)
    store.save_meta(good)
    bad = store.meta_path("b" * 16)
    bad.write_text("{ not json", encoding="utf-8")
    assert [e.key for e in store.list_meta()] == ["a" * 16]


def test_delete_removes_both_audio_and_metadata():
    store.save_audio("0123456789abcdef", b"bytes")
    store.save_meta(an_episode())
    store.delete("0123456789abcdef")
    assert not store.has_audio("0123456789abcdef")
    assert store.load_meta("0123456789abcdef") is None


def test_delete_of_something_absent_does_not_raise():
    store.delete("0123456789abcdef")
