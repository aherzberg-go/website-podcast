# URL-to-Podcast Read-Aloud Tool — Design

**Date:** 2026-08-07
**Status:** approved, not yet implemented

## 1. Goal

A locally-run prototype. The user pastes a URL into a simple web page, clicks
"Start", and hears the article as German, podcast-style narration in the
browser.

Typical case: English-language blog articles of roughly five minutes' reading
time. Not a production system, no hosting, one user.

**Core requirement:** the content is *not* summarized. Facts, figures, quotes
and names are preserved. Only elements that make no sense when spoken may be
dropped (navigation, ads, cookie notices, image captions, footnotes).

## 2. Empirically verified facts

Everything below was tested against the real project on 2026-08-07, not taken
from documentation.

| Item | Result |
|---|---|
| GCP project | `go-de-internal-aherzberg` |
| Text model | `gemini-3.6-flash`, `global` endpoint |
| URL tool | `"tools": [{"urlContext": {}}]` — works |
| Speech model | `gemini-2.5-flash-tts` |
| Speech API | Cloud Text-to-Speech `v1beta1`, `text:synthesize` — **not** Vertex AI |
| German voices | 42 total, 16 male in the Chirp3/Gemini family |
| Length limit | **4,000 bytes** per `input.text` (hard error above that) |
| Audio format | LINEAR16, 24,000 Hz, mono, 16-bit |
| Time per call | ~93 s for 3,470 characters |
| Speech fidelity | 94 % of expected audio duration — no text dropped |

**Not available:** Gemini TTS via Vertex AI. Six combinations of
`gemini-2.5-flash-tts`, `gemini-2.5-flash-preview-tts`, `gemini-2.5-pro-tts` ×
`global`, `us-central1` all return HTTP 404. The Cloud Text-to-Speech API is
the only route.

**Rejected:** self-deployed Model Garden models (CAMB.AI MARS8, Sesame CSM).
Billing is per hour of endpoint *uptime*, not per use — roughly €150/day even
when idle. Absurd for this use case.

## 3. The critical failure mode

When URL retrieval fails, the API reports it via

```
candidates[0].urlContextMetadata.urlMetadata[0].urlRetrievalStatus
```

Two test runs against the same dead URL produced **different** behaviour: one
returned 799 characters in which the model admitted the failure, the other
returned 4,566 characters of fluent invented narration with fabricated names
and quotes.

**Hence the single most important rule in this system:** whether retrieval
succeeded is *not* detectable from the generated text. Only the status field
decides. If it is anything other than `URL_RETRIEVAL_STATUS_SUCCESS`, abort
immediately — no speech call, no partial output, a clear error to the user.

## 4. Architecture

FastAPI on `localhost:8000` serves **both** the JSON API **and** the frontend.
This is deliberate: opening `index.html` as a `file://` URL would make the
browser block requests to the local server (CORS). A single origin avoids that
without any exemptions.

```
POST /process   {url, voice}  → {job_id}          returns immediately
GET  /status/{job_id}         → {state, stage, progress, text?, audio_id?, error?}
GET  /audio/{audio_id}        → audio/wav
GET  /                        → index.html
```

`state` has exactly four values: `pending`, `running`, `done`, `error`. When
`running`, `stage` is set (the text for the status display); when `done`,
`text` and `audio_id` are set; when `error`, `error` is set.

`voice` accepts only `"Iapetus"` or `"Umbriel"`. Any other value is rejected
with HTTP 400 rather than passed through to Google — otherwise the user would
hit an incomprehensible error from the speech API.

Jobs live in a dictionary in process memory; the work runs in a background
thread. No database, no queue — for one user on a laptop that would be
ceremony without benefit. Finished results, by contrast, live on disk and
survive a restart.

Polling rather than a blocking request, because synthesis takes one to several
minutes and a single long HTTP request can hit a browser timeout — after the
cost has already been incurred.

## 5. Modules

```
text-to-speech/
├── backend/
│   ├── main.py            # FastAPI app, the four routes
│   ├── config.py          # project, region, client construction
│   ├── content_agent.py   # Step A
│   ├── tts_agent.py       # Step B
│   ├── audio.py           # chunking + WAV concatenation
│   ├── jobs.py            # job state, progress strings
│   └── cache/
└── frontend/
    └── index.html
```

## 6. Step A — fetch and rewrite

A single call to `gemini-3.6-flash` on the `global` endpoint with the URL tool
enabled and the system instruction from Appendix A.

Checks after the call, in this order:

1. `urlRetrievalStatus == URL_RETRIEVAL_STATUS_SUCCESS` — otherwise abort with
   "Could not retrieve content from this URL."
2. `finishReason == STOP` — on `MAX_TOKENS`, abort, since the text ends
   mid-sentence.
3. Log the character count of the result. On long articles the model tends to
   shorten despite the instruction. The log makes that drift visible instead of
   letting it happen silently.

`maxOutputTokens` is set to 30,000.

**Deliberate decision:** a single call, not a two-pass approach (extract
verbatim first, then rewrite). Two passes would be more faithful but cost
twice as much. Fidelity was sufficient on the articles tested — the Wikipedia
test page yielded 12,767 characters, so no discernible shortening. The upgrade
remains an option if real articles come out thin.

## 7. Step B — speech synthesis

### Chunking

The German text is split at paragraph boundaries into chunks of at most
**3,800 bytes** (a safety margin below the hard 4,000-byte limit).

**Measured in bytes, not characters.** German umlauts and ß take two bytes in
UTF-8. Counting characters would overshoot the limit on umlaut-heavy text and
trigger a hard error.

If a single paragraph is already too large on its own, it is split further at
sentence boundaries.

### Calls

One call per chunk to
`https://texttospeech.googleapis.com/v1beta1/text:synthesize`:

```json
{
  "input":  { "prompt": "<style instruction>", "text": "<chunk>" },
  "voice":  { "languageCode": "de-DE", "name": "Iapetus",
              "modelName": "gemini-2.5-flash-tts" },
  "audioConfig": { "audioEncoding": "LINEAR16", "sampleRateHertz": 24000 }
}
```

Style instruction: *"Sprich wie ein ruhiger, sympathischer Podcast-Moderator.
Natürliches Tempo, warm, nicht werblich."* — identical for every chunk, so the
tone stays consistent across the whole piece.

The response carries the audio base64-encoded in `audioContent`.

### Parallelism

Chunks are synthesized **concurrently**, not sequentially. With two chunks this
halves the wait from roughly three minutes to about ninety seconds, and it
costs nothing extra because billing is by text volume, not by time.

**Critical:** the results must then be assembled in the **original order**,
regardless of the order in which they arrive. Implement via an indexed result
store, not by appending in completion order. A mistake here is audible but not
visible.

Cap: four concurrent requests.

### Concatenation

Via the standard-library `wave` module. All chunks come back in an identical
format (24 kHz, mono, 16-bit), so it suffices to join the raw frames and write
a correct WAV header.

**`pydub` is not used.** It depends on the standard-library `audioop` module,
removed in Python 3.13; the target machine runs 3.14. Side benefit: `ffmpeg` is
not needed at all.

### Retry

If a chunk fails, retry it once. If it fails again, abort the whole job. No
partial audio.

## 8. Voice selection

Two fixed options as a toggle in the UI: **Iapetus** (default) and **Umbriel**.
Both male, both in the same price tier.

**Deviation from the original plan:** selectable voices were explicitly out of
scope there. With exactly two hard-wired options the effort stays minimal. A
dropdown across all 30 voices remains out of scope.

## 9. Caching

Two separate keys:

| Content | Key | Reason |
|---|---|---|
| German text | `sha256(url)[:16]` | does not depend on the voice |
| Audio file | `sha256(url + "\|" + voice)[:16]` | depends on the voice |

This split is what makes the toggle work. If everything were keyed by URL
alone, switching voices would return the stored file of the *other* voice and
the toggle would appear broken. The side effect is welcome: switching voices
only re-runs synthesis, not the text step.

The cache is checked before every call. No expiry, no management UI — deleting
the folder is enough.

## 10. Frontend

One `index.html`, plain JavaScript, no build step:

- Text input for the URL
- Iapetus / Umbriel toggle
- Start button
- Status area, fed from `/status/{job_id}`, polled once per second:
  "Fetching article…", "Writing narration…", "Synthesizing, chunk 2 of 3…",
  "Done"
- On completion: an `<audio controls>` element and a collapsible panel showing
  the German text for reading along

## 11. Error handling

Three cases, each surfaced as a plain string:

| Case | Message |
|---|---|
| Retrieval failed | "Could not retrieve content from this URL." |
| Credentials expired | "Google credentials expired. Please run: `gcloud auth application-default login`" |
| Synthesis failed | "Speech synthesis failed. Please try again." |

The second case earns its explicit command: the GCP account is subject to a
session policy, credentials expire regularly, and the raw error is an opaque
HTTP 401.

## 12. Configuration

```
GOOGLE_CLOUD_PROJECT=go-de-internal-aherzberg
GOOGLE_CLOUD_LOCATION=global
GOOGLE_GENAI_USE_VERTEXAI=True
```

Auth via Application Default Credentials, already set up. **Do not build a
login flow.**

Two different access paths are required: the `google-genai` SDK against Vertex
AI for Step A, and the Cloud Text-to-Speech API for Step B. That is somewhat
inelegant, but the unified approach assumed in the original plan does not exist
in this project (see section 2).

## 13. Cost

| Item | Price |
|---|---|
| `gemini-3.6-flash` (text) | a few cents per article |
| `gemini-2.5-flash-tts` | ≈ $0.90 per hour of audio |
| **Total per 5-minute article** | **≈ €0.08** |

At one article per day, around €2.50 per month. Zero when idle.

To avoid: Studio voices ($160 per million characters, roughly nine times as
much) and Gemini-TTS Pro (twice the price with no audible benefit for narrated
prose).

The price figures come from pricing-comparison sites, not from Google's own
price list — that page is JavaScript-generated and not machine-readable. The
orders of magnitude are consistent across several sources. Authoritative
figures could be pulled from the Cloud Billing API, which would have to be
enabled in the project first.

## 14. Explicitly out of scope for this version

- A custom page extractor as a fallback (e.g. `trafilatura`)
- Multiple URLs at once, history, a library
- User accounts, multi-user operation
- Running anywhere but the local machine
- More voices, adjustable speech rate
- Two-pass extraction for higher fidelity (an option for later, see section 6)

---

## Appendix A — System instruction for Step A

To be used verbatim from the original plan:

```
You are a narration writer preparing web articles to be read aloud as a spoken
podcast segment, in German.

You will be given a URL. Use the URL context tool to retrieve the article's
content before writing anything.

Your task:

1. Rewrite the article's content as natural, flowing spoken narration in German
   — written to be read aloud, like a podcast narrator would deliver it.

2. Do NOT summarize or shorten the substantive content. Preserve all important
   facts, figures, direct quotes, names, numbers, and nuanced claims from the
   source. You may drop structural elements that don't translate to speech —
   tables, bullet lists, image captions, navigation text, ads, footnotes,
   cookie notices, related-article boilerplate — but if a table or list
   contains information necessary to understand the article, describe that
   information in flowing prose instead of dropping it.

3. Begin with a short two-to-three sentence spoken introduction in German that
   briefly states what the piece is about — like a podcast host's cold open —
   before continuing into the full narration.

4. Write entirely in German, regardless of the source article's language.

5. Style: natural spoken language, varied sentence length, smooth transitions
   between topics/paragraphs, no headers, no bullet points, no markdown
   formatting, no parenthetical asides that don't work when spoken aloud.

6. Do not add your own commentary, opinions, or meta-remarks beyond what's
   needed for narration flow. Stay faithful to the source content.

7. Output ONLY the final German narration text. No preamble, no explanation, no
   markdown formatting, no quotation marks around the whole text.
```
