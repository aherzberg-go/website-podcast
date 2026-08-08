"""Central configuration.

Every value was verified against the real project on 2026-08-07. The
environment variables exist so the defaults can be overridden without a code
change; with no environment set at all, the app still runs.
"""

import os
from pathlib import Path

PROJECT = os.environ.get("GOOGLE_CLOUD_PROJECT", "go-de-internal-aherzberg")
LOCATION = os.environ.get("GOOGLE_CLOUD_LOCATION", "global")

TEXT_MODEL = "gemini-3.6-flash"
MAX_OUTPUT_TOKENS = 30_000

# Speech goes through the Cloud Text-to-Speech API, NOT Vertex AI.
# Gemini TTS on Vertex returns 404 for every model/region combination.
TTS_MODEL = "gemini-2.5-flash-tts"
TTS_ENDPOINT = "https://texttospeech.googleapis.com/v1beta1/text:synthesize"

VOICES = ("Iapetus", "Umbriel")
DEFAULT_VOICE = "Iapetus"

LANGUAGE_CODE = "de-DE"
SAMPLE_RATE = 24_000

# LINEAR16: two bytes per mono sample. Named because two modules need to agree
# on it — audio.py writes the WAV header with it, and encode.py divides by it to
# measure headerless PCM. Those measurements become Phase 3's chapter
# timestamps, so a divisor that drifted out of step with the header would show
# up as chapters quietly landing in the wrong place rather than as an error.
BYTES_PER_SAMPLE = 2

# Stored audio is MP3, not WAV: a 16-minute episode drops from 45 MB to 8.0 MB
# (measured), which is the difference between a pleasant and a painful download
# on a phone. Constant bitrate keeps byte-offset seeking linear, so the player
# can seek without a Xing header.
MP3_BITRATE = "64k"

# Bars in the player's waveform.
WAVEFORM_BUCKETS = 64

# Output language. Only German until Phase 3 makes this a real choice, but the
# cache keys carry it from the start so they never have to be rewritten.
DEFAULT_LANGUAGE = "de"

# The API rejects input.text above 4,000 bytes with a hard error. 3,800 is the
# safety margin. Bytes, not characters: umlauts are two bytes in UTF-8.
MAX_CHUNK_BYTES = 3_800

# Billing is by text volume, not by wall-clock time, so concurrency is free.
TTS_CONCURRENCY = 4

# Identical for every chunk, so the tone stays consistent across the whole piece.
STYLE_PROMPT = (
    "Sprich wie ein ruhiger, sympathischer Podcast-Moderator. "
    "Natürliches Tempo, warm, nicht werblich."
)

# Regenerable scratch only: narration text and per-chunk audio. Everything
# under here may be deleted at any time to reclaim space, and on Cloud Run it
# vanishes with the instance.
CACHE_DIR = Path(__file__).parent / "cache"

# Per-chunk audio, kept only so that an interrupted job resumes instead of
# paying twice. Regenerable and disposable, unlike anything in store.py.
CHUNK_DIR = CACHE_DIR / "chunks"

# Finished episodes: the MP3s and their metadata records.
#
# This must never equal CACHE_DIR, nor sit inside it. These files are the only
# copy of work already paid for, while CACHE_DIR is scratch anyone may wipe —
# so "delete the cache" would silently destroy the library. When the two were
# one directory, <key>.mp3 and <key>.json also landed beside <key>.txt and
# chunks/, which meant store.list_meta() globbed a directory that cache.py was
# writing into as well. The split is the seam a later move to Cloud Storage
# (audio) plus Firestore (metadata) runs along; collapse the paths and the seam
# is gone.
STORE_DIR = Path(__file__).parent / "episodes"

_client = None


def genai_client():
    """Lazily construct the Vertex AI client, so importing config needs no auth."""
    global _client
    if _client is None:
        from google import genai

        _client = genai.Client(vertexai=True, project=PROJECT, location=LOCATION)
    return _client
