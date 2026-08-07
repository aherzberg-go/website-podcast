import pytest

from backend import cache


@pytest.fixture(autouse=True)
def temporary_cache_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(cache.config, "CACHE_DIR", tmp_path)
    return tmp_path


def test_text_key_ignores_the_voice():
    assert cache.text_key("https://example.com/a") == cache.text_key(
        "https://example.com/a"
    )
    assert cache.text_key("https://example.com/a") != cache.text_key(
        "https://example.com/b"
    )


def test_audio_key_depends_on_the_voice():
    url = "https://example.com/a"
    assert cache.audio_key(url, "Iapetus") != cache.audio_key(url, "Umbriel")


def test_keys_are_sixteen_hex_characters():
    key = cache.audio_key("https://example.com/a", "Iapetus")
    assert len(key) == 16
    assert cache.is_valid_key(key)


def test_text_round_trips():
    key = cache.text_key("https://example.com/a")
    assert cache.read_text(key) is None
    cache.write_text(key, "Ein Text mit Umlauten: äöüß")
    assert cache.read_text(key) == "Ein Text mit Umlauten: äöüß"


def test_audio_round_trips(temporary_cache_dir):
    key = cache.audio_key("https://example.com/a", "Iapetus")
    assert not cache.has_audio(key)
    cache.write_audio(key, b"RIFFfake")
    assert cache.has_audio(key)
    assert cache.audio_path(key).read_bytes() == b"RIFFfake"


def test_path_traversal_attempts_are_rejected():
    assert not cache.is_valid_key("../../etc/passwd")
    assert not cache.is_valid_key("abc")
    assert not cache.is_valid_key("g" * 16)
    assert not cache.is_valid_key("")
