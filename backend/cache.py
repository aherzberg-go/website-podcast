"""Disk cache for finished work, checked before every API call.

Two keys, deliberately: the German text does not depend on the voice, the
audio does. Keyed by URL alone, switching voices would hand back the other
voice's file.

No expiry, no management UI — deleting the folder is enough.
"""

import hashlib
import re
from pathlib import Path

from backend import config

_KEY_PATTERN = re.compile(r"^[0-9a-f]{16}$")


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:16]


def text_key(url: str) -> str:
    return _digest(url)


def audio_key(url: str, voice: str) -> str:
    return _digest(f"{url}|{voice}")


def is_valid_key(key: str) -> bool:
    """Reject anything that is not one of our own keys.

    The audio key arrives from the browser as a URL path segment, so this is
    what stops `../../etc/passwd` from becoming a file read.
    """
    return bool(_KEY_PATTERN.match(key))


def _directory() -> Path:
    config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    return config.CACHE_DIR


def text_path(key: str) -> Path:
    return _directory() / f"{key}.txt"


def audio_path(key: str) -> Path:
    return _directory() / f"{key}.wav"


def read_text(key: str) -> str | None:
    path = text_path(key)
    return path.read_text(encoding="utf-8") if path.exists() else None


def write_text(key: str, text: str) -> None:
    text_path(key).write_text(text, encoding="utf-8")


def has_audio(key: str) -> bool:
    return audio_path(key).exists()


def write_audio(key: str, data: bytes) -> None:
    audio_path(key).write_bytes(data)
