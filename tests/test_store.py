import datetime
import json
import re

import pytest

from backend import config, store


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
        chapters=[{"title": "Warum überhaupt testen", "start": 120.0}],
        text="Erster Absatz.\n\nZweiter Absatz.",
    )
    fields.update(overrides)
    return store.Episode(**fields)


def test_audio_key_separates_voice_and_language():
    base = store.audio_key("https://example.com/a", "Iapetus", "de")
    assert base != store.audio_key("https://example.com/a", "Umbriel", "de")
    assert base != store.audio_key("https://example.com/a", "Iapetus", "en")
    assert base != store.audio_key("https://example.com/b", "Iapetus", "de")


def test_audio_key_is_a_valid_path_segment():
    from backend import disk

    assert disk.is_valid_key(store.audio_key("https://example.com/a", "Iapetus", "de"))


def test_episodes_are_kept_out_of_the_scratch_cache_directory():
    # The whole point of the cache/store split, asserted rather than merely
    # documented. When both modules wrote to one directory, <key>.mp3 and
    # <key>.json landed beside cache.py's <key>.txt and chunks/, and
    # list_meta() globbed a directory two modules wrote into. That split is the
    # seam a later move to Cloud Storage plus Firestore runs along — collapsing
    # the paths again would be invisible without this test.
    from backend import cache

    key = "0123456789abcdef"
    text_key = cache.text_key("https://example.com/a", "de")
    cache.write_text(text_key, "Erzähltext")
    store.save_audio(key, b"fake mp3 bytes")
    store.save_meta(an_episode())

    assert config.STORE_DIR != config.CACHE_DIR
    assert store.audio_path(key).parent == config.STORE_DIR
    assert store.meta_path(key).parent == config.STORE_DIR
    # Non-recursive on purpose: the complaint is episodes landing *beside* the
    # scratch, in the same directory. The cache holds the narration and nothing
    # else — no .mp3, no .json.
    assert sorted(p.name for p in config.CACHE_DIR.glob("*")) == [f"{text_key}.txt"]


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


def test_chapters_round_trip():
    episode = an_episode(
        chapters=[{"title": "Eins", "start": 0.0}, {"title": "Zwei", "start": 92.5}]
    )
    store.save_meta(episode)
    assert store.load_meta(episode.key).chapters == [
        {"title": "Eins", "start": 0.0},
        {"title": "Zwei", "start": 92.5},
    ]


def test_a_record_written_before_chapters_existed_still_loads():
    path = store.meta_path("0123456789abcdef")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('{"key": "0123456789abcdef", "title": "Alt"}', encoding="utf-8")
    assert store.load_meta("0123456789abcdef").chapters == []


def test_the_narration_round_trips():
    episode = an_episode(text="Erster Absatz.\n\nZweiter Absatz.")
    store.save_meta(episode)
    assert store.load_meta(episode.key).text == "Erster Absatz.\n\nZweiter Absatz."


def test_a_record_written_before_the_narration_was_stored_still_loads():
    path = store.meta_path("0123456789abcdef")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text('{"key": "0123456789abcdef", "title": "Alt"}', encoding="utf-8")
    assert store.load_meta("0123456789abcdef").text == ""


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


def test_created_now_is_an_unambiguous_utc_timestamp():
    # A bare date is wrong twice over on a UTC server: an episode made at 00:30
    # Berlin time is filed under the day before, and two episodes made hours
    # apart are indistinguishable in the library.
    stamp = store.created_now()
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", stamp), stamp
    now = datetime.datetime.now(datetime.UTC)
    assert stamp[:13] == now.strftime("%Y-%m-%dT%H")


def test_listing_orders_timestamps_within_one_day():
    store.save_meta(an_episode(key="a" * 16, created="2026-08-08T07:15:03Z"))
    store.save_meta(an_episode(key="b" * 16, created="2026-08-08T21:15:03Z"))
    store.save_meta(an_episode(key="c" * 16, created="2026-08-08T13:00:00Z"))
    assert [e.key for e in store.list_meta()] == ["b" * 16, "c" * 16, "a" * 16]


def test_listing_still_orders_records_that_predate_timestamps():
    # Records already on disk hold a plain date. They must keep sorting into the
    # right place rather than all sinking to the bottom.
    store.save_meta(an_episode(key="a" * 16, created="2026-08-07"))
    store.save_meta(an_episode(key="b" * 16, created="2026-08-08T21:15:03Z"))
    store.save_meta(an_episode(key="c" * 16, created="2026-08-06T09:00:00Z"))
    assert [e.key for e in store.list_meta()] == ["b" * 16, "a" * 16, "c" * 16]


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


@pytest.mark.parametrize(
    "payload", ["[]", '"hello"', "42", "null"], ids=["array", "string", "number", "null"]
)
def test_metadata_that_is_valid_json_but_not_a_record_is_skipped(payload):
    # Valid JSON is not necessarily a record. Anything but an object would
    # reach _from_dict and raise on .items() — which is not a "skip": it would
    # propagate out and take the whole library listing down with it.
    good = an_episode(key="a" * 16)
    store.save_meta(good)
    store.meta_path("b" * 16).write_text(payload, encoding="utf-8")

    assert store.load_meta("b" * 16) is None
    assert [e.key for e in store.list_meta()] == ["a" * 16]


@pytest.mark.parametrize("created", [20260801, None], ids=["number", "null"])
def test_a_record_with_a_wrong_typed_date_does_not_break_the_listing(created):
    # `created` is a date only by convention. Sorting a number or a null
    # against a string raises TypeError in sorted(), outside load_meta's guard.
    store.save_meta(an_episode(key="a" * 16, created="2026-08-01"))
    store.meta_path("b" * 16).write_text(
        json.dumps({"key": "b" * 16, "created": created}), encoding="utf-8"
    )
    assert len(store.list_meta()) == 2


def test_an_interrupted_audio_write_leaves_no_truncated_episode(monkeypatch):
    # has_audio() can only ask whether the file is there, and every later run
    # short-circuits on that answer — so a truncated MP3 under the final name
    # would be served forever, with no self-repair.
    from pathlib import Path

    real_write_bytes = Path.write_bytes

    def dying_write_bytes(self, data):
        real_write_bytes(self, data[: len(data) // 3])
        raise KeyboardInterrupt("instance shut down mid-write")

    monkeypatch.setattr(Path, "write_bytes", dying_write_bytes)
    with pytest.raises(KeyboardInterrupt):
        store.save_audio("0123456789abcdef", b"ID3" + b"\x00" * 4096)

    # No monkeypatch.undo() here: it would also revert conftest's CACHE_DIR
    # fixture and
    # the assertions below would look in the real cache directory and pass for
    # the wrong reason. Neither exists() nor glob() is patched.
    assert not store.has_audio("0123456789abcdef")
    assert list(store.audio_path("0123456789abcdef").parent.glob("*.tmp")) == []


def test_an_interrupted_metadata_write_leaves_no_truncated_record(monkeypatch):
    # The completeness gate short-circuits on load_meta returning a record at
    # all, so a JSON file truncated mid-write would make the episode count as
    # finished while carrying whatever fields happened to land.
    from pathlib import Path

    real_write_bytes = Path.write_bytes

    def dying_write_bytes(self, data):
        real_write_bytes(self, data[: len(data) // 3])
        raise KeyboardInterrupt("instance shut down mid-write")

    monkeypatch.setattr(Path, "write_bytes", dying_write_bytes)
    with pytest.raises(KeyboardInterrupt):
        store.save_meta(an_episode())

    # No monkeypatch.undo(), for the same reason as the audio test above.
    #
    # The exists() assertion is the one that has teeth. load_meta already
    # returns None for a truncated file — its JSON decode guard catches that —
    # so asserting only `load_meta(...) is None` passes with a plain
    # write_bytes too, and proves nothing about atomicity. What atomicity buys
    # is that the final name never appears at all: no stray record for
    # list_meta() to glob and warn about on every future listing.
    assert not store.meta_path("0123456789abcdef").exists()
    assert store.load_meta("0123456789abcdef") is None
    assert list(store.meta_path("0123456789abcdef").parent.glob("*.tmp")) == []


def test_local_audio_returns_a_path_when_the_file_exists():
    store.save_audio("0123456789abcdef", b"bytes")
    path = store.local_audio("0123456789abcdef")
    assert path is not None and path.read_bytes() == b"bytes"


def test_local_audio_returns_none_when_it_does_not():
    assert store.local_audio("0123456789abcdef") is None


def test_the_cloud_half_is_used_when_a_bucket_is_configured(monkeypatch):
    calls = []
    monkeypatch.setattr(config, "GCS_BUCKET", "some-bucket")
    monkeypatch.setattr(store, "_cloud", lambda: _FakeCloud(calls))
    store.save_audio("0123456789abcdef", b"bytes")
    store.load_meta("0123456789abcdef")
    assert calls == ["save_audio", "load_meta"]


class _FakeCloud:
    def __init__(self, calls):
        self.calls = calls

    def __getattr__(self, name):
        def record(*args, **kwargs):
            self.calls.append(name)
            return None
        return record


def test_delete_removes_both_audio_and_metadata():
    store.save_audio("0123456789abcdef", b"bytes")
    store.save_meta(an_episode())
    store.delete("0123456789abcdef")
    assert not store.has_audio("0123456789abcdef")
    assert store.load_meta("0123456789abcdef") is None


def test_delete_of_something_absent_does_not_raise():
    store.delete("0123456789abcdef")


def test_a_persona_changes_the_episode_key():
    assert store.audio_key(
        "https://x.example/a", "Iapetus", "de", "kurz"
    ) != store.audio_key("https://x.example/a", "Iapetus", "de", "voll")


def test_the_default_persona_keeps_the_episode_key_every_stored_record_has():
    # The whole library was written before personas existed. A suffix here
    # would strand every one of those episodes and re-buy them on the next run.
    from backend import disk

    assert store.audio_key("https://x.example/a", "Iapetus", "de") == disk.digest(
        "https://x.example/a|Iapetus|de"
    )
