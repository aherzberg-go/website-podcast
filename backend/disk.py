"""The disk vocabulary shared by cache.py and store.py.

Two things live here, both of them low-level and neither of them owned by
either caller: how a key is shaped, and how bytes reach a file safely.

This module exists to make the dependencies point the right way. Key-shaping
started out in cache.py, so store.py — the durable half — had to import the
scratch half to build an episode key, and main.py had to reach into the scratch
module to validate a *store* key. The cache/store split is the seam a later
move to Cloud Storage plus Firestore runs along, and a dependency crossing it
backwards is exactly what makes such a move painful. Both halves now depend on
this module and neither depends on the other.

Nothing here knows about episodes, narration, chunks, or config. It is files
and hex strings.
"""

import hashlib
import os
import re
import uuid
from pathlib import Path

_KEY_PATTERN = re.compile(r"^[0-9a-f]{16}$")


def digest(value: str) -> str:
    """The one key-shaping function, for every kind of key in the app.

    Both cache.py and store.py build keys with it, so every key they produce
    has the same 16-hex-character shape that is_valid_key accepts.
    """
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:16]


def is_valid_key(key: str) -> bool:
    """Reject anything that is not one of our own keys.

    Keys arrive from the browser as URL path segments, so this is what stops
    `../../etc/passwd` from becoming a file read.
    """
    return bool(_KEY_PATTERN.match(key))


def write_bytes_atomic(path: Path, data: bytes) -> None:
    """Write `data` to `path` so that no reader can ever see a partial file.

    A plain write truncates the target first, so a process killed partway
    through leaves a short file under the *final* name — and nothing
    downstream can tell that apart from a complete one. Writing to a
    temporary name and renaming means a kill leaves either the old state or
    the whole new file: `os.replace` is atomic within a filesystem.

    The temporary name is unique per write because two threads can legitimately
    write the same key at once (chunk keys are content-addressed, so a repeated
    paragraph maps to one key). Sharing a temporary name would let one writer
    rename another's half-written file into place — the very bug this prevents.
    """
    temporary = path.with_name(f"{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        temporary.write_bytes(data)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)  # no-op once the rename succeeded


def write_text_atomic(path: Path, text: str) -> None:
    """The same guarantee for text. UTF-8 everywhere: narration is German, and
    metadata records are written with ensure_ascii=False."""
    write_bytes_atomic(path, text.encode("utf-8"))
