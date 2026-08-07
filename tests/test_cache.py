import pytest

from backend import cache, config


@pytest.fixture(autouse=True)
def temporary_cache(tmp_path, monkeypatch):
    """Never touch the real cache directory from a test."""
    monkeypatch.setattr(config, "CACHE_DIR", tmp_path)
    monkeypatch.setattr(config, "CHUNK_DIR", tmp_path / "chunks")


def test_text_key_is_sixteen_hex_characters():
    key = cache.text_key("https://example.com/a", "de")
    assert len(key) == 16
    assert cache.is_valid_key(key)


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
    assert cache.is_valid_key(first)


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
    assert not cache.is_valid_key("../../etc/passwd")
    assert not cache.is_valid_key("")
    assert not cache.is_valid_key("XYZ")
    assert not cache.is_valid_key("0" * 15)
    assert not cache.is_valid_key("0" * 17)
