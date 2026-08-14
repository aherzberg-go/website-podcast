from pathlib import Path

import pytest

from backend import cache, config, disk


def test_text_key_is_sixteen_hex_characters():
    key = cache.text_key("https://example.com/a", "de")
    assert len(key) == 16
    assert disk.is_valid_key(key)


def test_text_key_is_stable():
    assert cache.text_key("https://example.com/a", "de") == cache.text_key(
        "https://example.com/a", "de"
    )


def test_text_key_separates_languages():
    # The German and English narrations of one article are different texts and
    # must never collide.
    assert cache.text_key("https://example.com/a", "de") != cache.text_key(
        "https://example.com/a", "en"
    )


def test_text_key_separates_urls():
    assert cache.text_key("https://example.com/a", "de") != cache.text_key(
        "https://example.com/b", "de"
    )


def test_text_round_trips():
    key = cache.text_key("https://example.com/a", "de")
    assert cache.read_text(key) is None
    cache.write_text(key, "Straße mit Umlauten")
    assert cache.read_text(key) == "Straße mit Umlauten"


def test_chunk_key_is_content_addressed():
    # Keyed by the chunk's text, not its position, so re-chunking after a
    # resumed job still hits everything already paid for.
    first = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    again = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    assert first == again
    assert disk.is_valid_key(first)


def test_chunk_key_separates_voices_and_languages():
    base = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    assert base != cache.chunk_key("Ein Satz.", "Umbriel", "de")
    assert base != cache.chunk_key("Ein Satz.", "Iapetus", "en")
    assert base != cache.chunk_key("Anderer Satz.", "Iapetus", "de")


def test_chunk_round_trips():
    key = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    assert cache.read_chunk(key) is None
    cache.write_chunk(key, b"\x01\x02\x03")
    assert cache.read_chunk(key) == b"\x01\x02\x03"


def test_an_empty_chunk_file_is_a_miss_not_a_finished_chunk():
    # A truncating write interrupted before any bytes land leaves a 0-byte
    # file. Reading it back as b"" would splice silence into the episode where
    # a paragraph belongs, and the job would still report success.
    key = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    # mkdir by hand: chunk_path is a pure path computation, so nothing exists
    # until something actually writes.
    cache.chunk_path(key).parent.mkdir(parents=True, exist_ok=True)
    cache.chunk_path(key).write_bytes(b"")
    assert cache.chunk_path(key).exists()
    assert cache.read_chunk(key) is None


def test_asking_where_a_chunk_would_go_creates_nothing():
    # chunk_path is a path computation, not a filesystem operation. It used to
    # mkdir, so merely *reading* a cache miss left chunks/<scope>/ behind — and
    # a job that never wrote a chunk still littered the scratch directory.
    scope = "a" * 16
    cache.chunk_path(cache.chunk_key("Ein Satz.", "Iapetus", "de"), scope)
    assert not config.CHUNK_DIR.exists()
    assert cache.read_chunk(cache.chunk_key("Ein Satz.", "Iapetus", "de"), scope) is None
    assert not config.CHUNK_DIR.exists()


def test_an_interrupted_chunk_write_leaves_no_half_chunk(monkeypatch):
    # The designed-for scenario: the instance goes down mid-synthesis. What
    # must never survive is a short file under the FINAL name, because nothing
    # downstream can tell that apart from a complete chunk.
    key = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    real_write_bytes = Path.write_bytes

    def dying_write_bytes(self, data):
        real_write_bytes(self, data[: len(data) // 3])  # a third of it lands
        raise KeyboardInterrupt("instance shut down mid-write")

    monkeypatch.setattr(Path, "write_bytes", dying_write_bytes)
    with pytest.raises(KeyboardInterrupt):
        cache.write_chunk(key, b"\x01\x02" * 4096)

    # No monkeypatch.undo() here: it would also revert conftest's CACHE_DIR
    # fixture and
    # the assertions below would look in the real cache directory and pass for
    # the wrong reason. read_chunk only reads, and reading is not patched.
    assert cache.read_chunk(key) is None
    assert not cache.chunk_path(key).exists()
    assert list(cache.chunk_path(key).parent.glob("*.tmp")) == []


def test_an_interrupted_text_write_leaves_no_truncated_narration(monkeypatch):
    # read_text short-circuits the whole of Step A on finding *anything* under
    # this name, so a narration truncated mid-write would be synthesized and
    # served as though it were the complete article — and never repaired.
    key = cache.text_key("https://example.com/a", "de")
    real_write_bytes = Path.write_bytes

    def dying_write_bytes(self, data):
        real_write_bytes(self, data[: len(data) // 3])
        raise KeyboardInterrupt("instance shut down mid-write")

    monkeypatch.setattr(Path, "write_bytes", dying_write_bytes)
    with pytest.raises(KeyboardInterrupt):
        cache.write_text(key, "Ein sehr langer Absatz. " * 200)

    # No monkeypatch.undo(), for the same reason as the chunk test above.
    # read_text has no emptiness guard of its own — unlike read_chunk — so the
    # only thing standing between an interrupted write and a half narration is
    # that the final name never appears.
    assert not cache.text_path(key).exists()
    assert cache.read_text(key) is None
    assert list(cache.text_path(key).parent.glob("*.tmp")) == []


def test_one_episodes_scratch_is_cleared_without_touching_anothers():
    # Two jobs can run at once — two browser tabs is enough. One finishing must
    # not delete chunks the other has already paid for.
    mine, theirs = "a" * 16, "b" * 16
    key = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    cache.write_chunk(key, b"meine", mine)
    cache.write_chunk(key, b"ihre", theirs)

    cache.clear_chunks(mine)

    assert cache.read_chunk(key, mine) is None
    assert cache.read_chunk(key, theirs) == b"ihre"


def test_clearing_the_last_scratch_leaves_no_empty_chunks_directory():
    scope = "a" * 16
    cache.write_chunk(cache.chunk_key("Ein Satz.", "Iapetus", "de"), b"x", scope)
    cache.clear_chunks(scope)
    assert not config.CHUNK_DIR.exists()


def test_clear_chunks_removes_scratch_but_not_text():
    text_id = cache.text_key("https://example.com/a", "de")
    cache.write_text(text_id, "bleibt")
    chunk_id = cache.chunk_key("Ein Satz.", "Iapetus", "de")
    cache.write_chunk(chunk_id, b"geht weg")

    cache.clear_chunks()

    assert cache.read_chunk(chunk_id) is None
    assert cache.read_text(text_id) == "bleibt"


def test_clear_chunks_on_a_fresh_machine_does_not_raise():
    cache.clear_chunks()


def test_invalid_keys_are_rejected():
    assert not disk.is_valid_key("../../etc/passwd")
    assert not disk.is_valid_key("")
    assert not disk.is_valid_key("XYZ")
    assert not disk.is_valid_key("0" * 15)
    assert not disk.is_valid_key("0" * 17)


def test_a_persona_changes_the_narration_key():
    assert cache.text_key("https://x.example/a", "de", "kurz") != cache.text_key(
        "https://x.example/a", "de", "voll"
    )


def test_the_default_persona_keeps_the_narration_key_it_always_had():
    # Narration already paid for stays reachable; nothing is re-fetched.
    from backend import disk

    assert cache.text_key("https://x.example/a", "de") == disk.digest(
        "https://x.example/a|de"
    )
