"""Central configuration.

Every value was verified against the real project on 2026-08-07. The
environment variables exist so the defaults can be overridden without a code
change; with no environment set at all, the app still runs.
"""

import os
from pathlib import Path

# Cloud Run always sets K_SERVICE. Its absence is what marks a local run, and it
# is used rather than a flag of our own because a flag can be set wrongly and
# this cannot.
ON_CLOUD_RUN = bool(os.environ.get("K_SERVICE"))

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

# Everything that depends on the output language, in one place. Keeping the
# speech code and the style prompt beside the name is deliberate: they used to
# live in separate constants, and the narration language could disagree with the
# language actually spoken.
#
#   name  — how the language is named to the content model, in English
#   code  — BCP-47, for the speech API's voice.languageCode
#   style — the spoken-style instruction sent as the speech request's prompt,
#           written in the target language because that is what it steers
#
# Verified 2026-08-07: both voices (Iapetus, Umbriel) work with all three codes,
# even though Google's voices.list reports en-US only for them.
LANGUAGES = {
    "de": {
        "name": "German",
        "code": "de-DE",
        "style": (
            "Sprich wie ein ruhiger, sympathischer Podcast-Moderator. "
            "Natürliches Tempo, warm, nicht werblich."
        ),
    },
    "en": {
        "name": "English",
        "code": "en-US",
        "style": (
            "Speak like a calm, likeable podcast host. "
            "Natural pace, warm, not promotional."
        ),
    },
    "fr": {
        "name": "French",
        "code": "fr-FR",
        "style": (
            "Parle comme un animateur de podcast calme et sympathique. "
            "Rythme naturel, chaleureux, sans ton publicitaire."
        ),
    },
}

DEFAULT_LANGUAGE = "de"

# The API rejects input.text above 4,000 bytes with a hard error. 3,800 is the
# safety margin. Bytes, not characters: umlauts are two bytes in UTF-8.
MAX_CHUNK_BYTES = 3_800

# Billing is by text volume, not by wall-clock time, so concurrency is free.
# Eight rather than four roughly halves the wall-clock time of a long episode.
# It does not move peak memory in any way that matters: eight chunks in flight
# are eight times ~3.8 KB of text and about 1.4 MB of PCM each, against the tens
# of megabytes the assembled episode already occupies.
TTS_CONCURRENCY = 8

# The longest episode this will synthesize, in seconds of audio. A hard limit
# rather than a warning, because the approval dialog can be suppressed for small
# amounts and then nothing else is watching.
#
# The value is set by container memory, which scales with episode length at
# roughly six times the assembled audio plus 75 MB — a model that reproduces the
# one real measurement (351 MB for 16 minutes) exactly. 30 minutes needs
# ~593 MB, comfortably inside the deployed 1 GiB even if that model is 50%
# optimistic. Raising this means raising --memory too: exceeding it is a silent
# kill, with no error and the money already spent.
MAX_EPISODE_SECONDS = 1800

# How long a job waits for a human to approve the spend before giving up. The
# deployed container stops well before this once the browser stops polling; the
# timeout exists so a local run does not accumulate parked threads.
CONFIRM_TIMEOUT_SECONDS = 1800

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

# Set to a bucket name to keep episodes in the cloud; empty means the local
# filesystem. One setting rather than a separate on/off flag, so the two cannot
# disagree about where episodes live.
GCS_BUCKET = os.environ.get("GCS_BUCKET", "")

# The project's Firestore database is shared, so the collection name is specific.
FIRESTORE_COLLECTION = os.environ.get("FIRESTORE_COLLECTION", "podcast_episodes")

# Objects fetched from the bucket are cached on the instance so that seeking does
# not re-download the whole episode. That scratch is in the container's memory,
# so it is capped. Raising this means raising the deployed --memory.
AUDIO_SCRATCH_MB = 200

# Deployed without a bucket, episodes would land on an in-memory filesystem and
# vanish with the container — the exact bug the bucket exists to fix, and a
# silent one. Refuse to start instead.
if ON_CLOUD_RUN and not GCS_BUCKET:
    raise RuntimeError(
        "Running on Cloud Run with no GCS_BUCKET set: episodes would be lost. "
        "Set GCS_BUCKET on the service."
    )

_client = None


def genai_client():
    """Lazily construct the Vertex AI client, so importing config needs no auth."""
    global _client
    if _client is None:
        from google import genai

        _client = genai.Client(vertexai=True, project=PROJECT, location=LOCATION)
    return _client
