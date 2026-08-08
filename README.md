# URL to Podcast

Paste a URL, get the article as German, podcast-style narration. Local
prototype, one user, no deployment.

## Prerequisites

- Python 3.13 or newer (developed on 3.14.6)
- `uv`
- `ffmpeg` — `brew install ffmpeg`. Used to encode finished episodes to MP3.
- Google Cloud Application Default Credentials for project
  `go-de-internal-aherzberg`:
  `gcloud auth application-default login`

## Run

```bash
uv sync
uv run uvicorn backend.main:app --port 8000
```

Then open <http://localhost:8000>.

The page and its assets are served from the same origin: `/` returns
`frontend/index.html`, and everything next to it — `styles.css`, `app.css`,
`app.js`, the fonts — is served from `/static`. The two typefaces are
self-hosted rather than pulled from Google Fonts, so the app works with no
internet connection at all.

## Tests

```bash
uv run pytest
```

No test makes a network call.

## When credentials expire

The GCP account is subject to a session policy, so credentials expire
regularly. The app says so explicitly; the fix is:

```bash
gcloud auth application-default login
```

## Cost

Roughly €0.08 per five-minute article — a few cents for the text step, about
$0.90 per hour of synthesized audio. Nothing is charged when idle.

## Where files are stored

Two directories, on purpose:

- `backend/episodes/` — finished episodes: one `.mp3` per episode plus a `.json`
  metadata record, keyed by URL + voice + language. **This is the only copy of
  work you have paid for.** Deleting it means paying again.
- `backend/cache/` — scratch that only saves money: the narration text (keyed by
  URL + language) and the per-chunk audio of jobs in flight, under
  `cache/chunks/<episode key>/`. Safe to delete at any time; a rerun just
  regenerates it, at the cost of the API calls.

So: to reclaim space without losing anything, delete `backend/cache/`. To clear
the library, delete `backend/episodes/`. Both are gitignored.

## How it works

1. `gemini-3.6-flash` on Vertex AI retrieves the article with the URL-context
   tool and rewrites it as German narration.
2. The text is split into chunks of at most 3,800 **bytes** (the speech API
   rejects anything over 4,000; German umlauts are two bytes each).
3. Each chunk goes to the Cloud Text-to-Speech `v1beta1` API with
   `gemini-2.5-flash-tts`. Chunks are synthesized concurrently, four at a
   time, and reassembled in their original order.
4. The WAV chunks are concatenated with the standard-library `wave` module.
5. `ffmpeg` encodes the assembled episode to 64 kbps mono MP3 (45 MB → 8.0 MB
   for 16 minutes), which is what lands in `backend/episodes/` and what the
   browser plays.

If the URL cannot be retrieved, the job aborts before the speech step. This
matters more than it looks: on a failed retrieval the model will happily
produce fluent, entirely invented narration, and the text gives no sign of it.
Only the retrieval status field does.

## Not every site can be retrieved

Gemini's URL-context tool fetches the page itself, and some sites refuse it.
Observed on 2026-08-07: `martinfowler.com` and `simonwillison.net` work,
`jvns.ca` and `blog.pragmaticengineer.com` return a retrieval error. There is
no fallback scraper — that is deliberate, and out of scope for this version.
When a site refuses, you get a clear error rather than a fabricated article.
