# URL to Podcast

Paste a URL, get the article back as podcast-style narration in German, English
or French — with a title, chapters and a read-along transcript. One user, one
article at a time. It runs on a laptop and on Cloud Run behind a Google sign-in.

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

No test makes a network call, and none can reach a bucket: the shared fixture
forces the local storage backend regardless of what the shell has set.

## Deploy

```bash
./deploy.sh
```

It asks for a project id and the address allowed to sign in, then sets up
everything: APIs, a dedicated runtime service account, the episode bucket,
Firestore, IAP, and the deploy itself. Safe to re-run, so it is also the
redeploy path. `docs/deploy.md` is the same thing by hand, plus the reasoning —
read it before changing any of the flags, several of which fail silently when
they are wrong.

## What it costs

Roughly €0.08 for a five-minute article — a few cents for the text step, the
rest for synthesis at about $0.90 per hour of audio. Measured: a nine-minute
episode came to €0.14. Nothing is charged while idle, on the laptop or on Cloud
Run.

**Nothing expensive happens without the price being shown first.** After the
article is fetched — which is cheap, and cached — the job stops and waits for
you to approve the speech spend. You can switch that dialog off below a small
amount; the amount is only known once the text exists, which is why the
preference lives in the browser rather than on the server.

Articles longer than 30 minutes of audio are refused outright, not warned about.
That ceiling is set by container memory, and exceeding it kills the container
with no error and the money already spent.

## Where things are stored

Nothing is ever paid for twice: the narration and each synthesized chunk are
cached, and both are checked before any API call.

**Locally** — two directories, and the difference matters:

- `backend/episodes/` — finished episodes: one `.mp3` per episode plus a `.json`
  metadata record, keyed by URL + voice + language. **This is the only copy of
  work you have paid for.** Deleting it means paying again.
- `backend/cache/` — scratch that only saves money: the narration text and the
  per-chunk audio of jobs in flight. Safe to delete at any time.

So: to reclaim space without losing anything, delete `backend/cache/`. To clear
the library, delete `backend/episodes/`. Both are gitignored.

**Deployed** — the same split, one layer up. Set `GCS_BUCKET` and finished
episodes go to that Cloud Storage bucket (audio) and Firestore (metadata,
including the transcript), so they survive the container being replaced. The
scratch stays on the container and is thrown away with it, which is correct for
scratch. With `GCS_BUCKET` unset the app runs exactly as it does locally — and
on Cloud Run it refuses to start rather than filing episodes somewhere they
would silently vanish.

`GET /export` returns every metadata record as one JSON document. That is the
backup: deleted bucket objects come back for seven days and everything measured
from the audio can be recomputed, but a lost record takes an episode's title and
creation date with it, and those exist nowhere else.

How far you got in an episode, and the playback speed, are remembered in the
browser rather than on the record — so a laptop and a phone disagree about what
you have already heard.

## How it works

1. `gemini-3.6-flash` on Vertex AI retrieves the article with the URL-context
   tool and rewrites it as narration in the chosen language, marking the title
   and the chapter breaks inline.
2. The markers are lifted out — a marker that reached the speech API would be
   read aloud — and each chapter is split separately into chunks of at most
   3,800 **bytes** (the speech API rejects anything over 4,000; umlauts are two
   bytes each). Chapters therefore begin on a chunk boundary, which is what
   makes their timestamps exact rather than estimated.
3. Each chunk goes to the Cloud Text-to-Speech `v1beta1` API with
   `gemini-2.5-flash-tts`. Chunks are synthesized concurrently, four at a
   time, and reassembled in their original order.
4. The WAV chunks are concatenated with the standard-library `wave` module.
5. `ffmpeg` encodes the assembled episode to 64 kbps mono MP3 (45 MB → 8.0 MB
   for 16 minutes), which is what gets stored and what the browser plays.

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

## When credentials expire

The GCP account is subject to a session policy, so local credentials expire
regularly. The app says so explicitly; the fix is:

```bash
gcloud auth application-default login
```

On the deployed service that message cannot be the right one — the container
runs as a service account, which does not expire — so a permission failure there
says what it actually is: a missing role or a disabled API. See the end of
`docs/deploy.md`.
