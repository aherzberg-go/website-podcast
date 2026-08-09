# Step 5: The episode library and the player — Implementation Plan

**Goal:** Everything already synthesized becomes reachable. A library lists it, a player plays it with a waveform you can click, chapters that seek, adjustable speed, and the read-along transcript. Lock-screen controls on a phone. Delete, so the library does not only grow.

**Approach:** All the data these screens need is already stored — waveform peaks, chapters with exact timestamps, duration, and the narration text all live on the episode record. So this step is two HTTP routes, markup, and JavaScript; `app.css` already contains every class both screens use, including the modifiers, so there is no CSS to write. One structural decision does the heavy lifting: what is playing becomes a single module-level object rather than something the player screen owns, which is what lets the library show a playing row now and lets the mobile mini-player exist later without a rewrite.

**Tech stack:** Plain HTML, CSS and vanilla ES2022 — no framework, no build step. FastAPI and pytest for the two routes. The Media Session API for lock-screen controls, feature-detected.

---

## Context for someone who has never seen this project

Paste an article URL into a web page; a Gemini call rewrites it as spoken narration in German, English or French; Cloud Text-to-Speech synthesizes it chunk by chunk; the result is one MP3 in a Cloud Storage bucket plus a metadata record in Firestore. One user, one article at a time. It runs on Cloud Run behind a Google sign-in, and also locally on files.

Read before starting: `CLAUDE.md` (architecture and the owner's communication preferences — it asks for consequences rather than implementation detail), `implementation-notes.md`, `frontend/app.js`, `frontend/index.html`, `frontend/app.css`, `backend/store.py`, `backend/main.py`.

**The design is the source of truth for how these screens look.** Open `Podcast reader UI mockups/design_handoff_podcast_reader/design/URL zu Podcast.dc.html` in a browser. The screens for this step are `1d` (the player), `1f` (the library), `3d` (an empty library) and `3f` (a player for an episode the model gave no chapters). Read `Podcast reader UI mockups/design_handoff_podcast_reader/README.md` for the per-screen descriptions.

**Two stylesheets, different ownership.** `frontend/styles.css` is a vendored design system — tokens and components (`.btn`, `.card`, `.tag`, `.seg`, `.dialog`) — and is not edited. `frontend/app.css` is this app's layout layer and is ours, but for this step it needs nothing: `.wf`, `.player`, `.player-controls`, `.player-body`, `.player-right`, `.player-time`, `.chapter`, `.transcript`, `.ep-list`, `.ep`, `.ep-main`, `.ep-title`, `.ep-meta`, `.ep-dur`, `.ep-progress`, `.ghost`, `.ghosts` all already exist, as do the modifiers `.wf > i.is-played`, `.chapter.is-current`, `.ep.is-playing` and `.player-body.no-chapters`. Layer on the design system rather than replacing it: `<div class="card player">`, never `<div class="player">`.

**What is on an episode record** (read `store.Episode`): key, url, host, title, created (RFC-3339 UTC), voice, language, chars, words, duration (seconds), size_bytes, cost_eur, peaks (64 integers 0–100), chunk_seconds, chapters (`[{"title": str, "start": float}]`, `start` in seconds and exact because every chapter begins on a chunk boundary), text (the narration as spoken).

**How the frontend is organised.** One `index.html` holding every screen as a `<section>`, shown and hidden by a hash router — never separate pages, because a page load would destroy the single `<audio>` element. `app.js` is one file with commented sections: routing, API, formatting, playback, the job card, the approval dialog, errors. The router already understands `#folge/<key>` as a detail view whose active tab is Bibliothek; `SCREENS` maps it.

**Rules the design imposes that the code depends on:** the content column hugs the left and never gets `margin-inline: auto`; one breakpoint at 720px; no inline `style=` attributes except data-driven widths and heights; decorative bar children are `<i>` and not `<span>`, because the CSS styles `> i` and the mismatch fails silently.

---

## Decisions this plan bakes in

Every value is decided so the plan is executable. They are listed because they are the owner's to change.

- **What is playing lives in one module-level object**, `nowPlaying`, not in the player screen. The library needs it to mark a row, the player needs it to draw, and the mobile mini-player in the next step needs all of it. Owning it anywhere else means moving it later.
- **Two routes, deliberately different weights.** `GET /episodes` returns the list **without** the narration text; `GET /episodes/{key}` returns one record with it. A library of twenty episodes would otherwise ship about 400 KB of prose nobody is reading yet.
- **How far you got is remembered in the browser**, in `localStorage`, keyed by episode. Confirmed with the owner earlier: the consequence is that a laptop and a phone disagree about what has been heard, and the "Ungehört" filter is right only on the device you used. Promoting it to the episode record later is one field, because every field there already tolerates being absent.
- **Playback speed is remembered too**, and globally rather than per episode — it is a preference about your listening, not about an article.
- **Deleting asks first.** The bucket keeps a deleted object for seven days, but the metadata record is gone immediately, and with it the title and the date, which cannot be recomputed from the audio. `GET /export` is the backup.
- **"Neu synthetisieren" needs a new `force` flag on `POST /process`**, because a re-submitted URL otherwise short-circuits on the stored episode and never reaches the model. It re-spends the full cost, so it goes through the approval dialog like any other spend.
- **Lock-screen controls are included and feature-detected.** Verified: iOS Safari has supported the Media Session API in full since version 15, so it will work on the owner's phone. Background playback already works without it; what this adds is the episode title on the lock screen instead of the page title, and the skip buttons wired to the system transport.
- **Three copy fixes**, because the design's text is now wrong: the empty library says episodes are kept "als WAV in backend/cache" (they are MP3, in a bucket), the download button says "WAV laden", and the library summary line ends "in backend/cache".

---

## Global Constraints

- **No framework, no build step, no npm, no TypeScript.** A deliberate project constraint.
- **Do not edit `frontend/styles.css`.** `app.css` should need no changes either; if you find yourself adding a class, check the design system first.
- **The `<audio>` element is never moved in the DOM.** It sits outside every `<section>` and outside any container a render function replaces. Moving it into re-rendered markup takes it out of the document and stops playback — this was a real bug once already, and the comment above `play()` records it.
- The content column hugs the left; one breakpoint at 720px; no inline `style=` except data-driven geometry.
- German UI copy comes from the design, except the three fixes named above. Error strings from `backend/errors.py` are shown verbatim in English.
- `disk.is_valid_key` gates every key arriving from the browser, including on the new routes.
- The test suite must not touch the network. 279 tests, about four seconds.

---

## File Structure

```
backend/
├── main.py        MODIFY  GET /episodes, GET /episodes/{key}, DELETE /episodes/{key}, force on /process
└── jobs.py        MODIFY  honour force

frontend/
├── index.html     MODIFY  the library and player sections
└── app.js         MODIFY  nowPlaying, the two screens, Media Session

tests/
└── test_api.py    MODIFY  the three routes and force
```

No CSS changes. No new dependencies.

---

### Task 1: The routes the screens need

**Files:** modify `backend/main.py`, `backend/jobs.py`; test `tests/test_api.py`, `tests/test_jobs.py`

**Interfaces produced:**
- `GET /episodes` → `{"episodes": [...]}`, newest first, each record **without** `text`
- `GET /episodes/{key}` → the full record including `text`; 400 for a malformed key, 404 for an unknown one
- `DELETE /episodes/{key}` → `{"ok": true}`; 400 malformed, 404 unknown
- `POST /process` accepts `force: bool = False`
- `jobs.start(url, voice, language, confirm, force)` and `jobs.run(..., force=False)`

- [ ] **Step 1: Write the failing tests**

In `tests/test_api.py`:

```python
def test_episodes_lists_newest_first(client):
    from backend import store

    store.save_meta(store.Episode(key="a" * 16, title="Alt", created="2026-08-01T00:00:00Z"))
    store.save_meta(store.Episode(key="b" * 16, title="Neu", created="2026-08-02T00:00:00Z"))
    payload = client.get("/episodes").json()
    assert [e["title"] for e in payload["episodes"]] == ["Neu", "Alt"]


def test_the_list_leaves_the_narration_out(client):
    from backend import store

    store.save_meta(store.Episode(key="a" * 16, text="Ein langer Absatz." * 500))
    listed = client.get("/episodes").json()["episodes"][0]
    assert "text" not in listed
    # ...but everything the library row draws is there.
    for field in ("key", "title", "host", "created", "voice", "language", "duration", "size_bytes"):
        assert field in listed, field


def test_an_empty_library_lists_nothing(client):
    assert client.get("/episodes").json() == {"episodes": []}


def test_one_episode_comes_back_whole(client):
    from backend import store

    store.save_meta(store.Episode(key="a" * 16, title="Eins", text="Der Text.",
                                  peaks=[1, 2, 3], chapters=[{"title": "K", "start": 1.5}]))
    payload = client.get(f"/episodes/{'a' * 16}").json()
    assert payload["text"] == "Der Text."
    assert payload["peaks"] == [1, 2, 3]
    assert payload["chapters"] == [{"title": "K", "start": 1.5}]


def test_an_unknown_episode_is_404_and_a_malformed_key_is_400(client):
    assert client.get(f"/episodes/{'a' * 16}").status_code == 404
    assert client.get("/episodes/not-a-key").status_code == 400
    assert client.delete("/episodes/not-a-key").status_code == 400


def test_deleting_removes_the_episode(client):
    from backend import store

    store.save_audio("a" * 16, b"mp3 bytes")
    store.save_meta(store.Episode(key="a" * 16, title="Weg"))
    assert client.delete(f"/episodes/{'a' * 16}").status_code == 200
    assert client.get("/episodes").json() == {"episodes": []}
    assert client.get(f"/audio/{'a' * 16}").status_code == 404


def test_deleting_something_absent_is_404(client):
    assert client.delete(f"/episodes/{'a' * 16}").status_code == 404


def test_process_accepts_force(client):
    response = client.post(
        "/process",
        json={"url": "https://example.com/a", "voice": "Iapetus", "confirm": False, "force": True},
    )
    assert response.status_code == 200
```

In `tests/test_jobs.py`:

```python
def test_force_re_synthesizes_an_episode_that_already_exists(stub_pipeline):
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False)
    first = stub_pipeline["synth"]
    # Without force this short-circuits on the stored episode and spends nothing.
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False)
    assert stub_pipeline["synth"] == first
    jobs.run(jobs.create(), "https://example.com/a", "Iapetus", confirm=False, force=True)
    assert stub_pipeline["synth"] == first + 1


def test_force_still_goes_through_the_approval_gate(stub_pipeline):
    # It re-spends the full cost, so it must not slip past the gate.
    job = jobs.create()
    thread = threading.Thread(
        target=jobs.run,
        args=(job, "https://example.com/a", "Iapetus"),
        kwargs={"force": True},
    )
    thread.start()
    for _ in range(50):
        if job.state == "awaiting":
            break
        time.sleep(0.05)
    assert job.state == "awaiting"
    jobs.confirm(job.id, proceed=True)
    thread.join(timeout=5)
    assert job.state == "done"
```

- [ ] **Step 2: Run them and watch them fail**

Run: `uv run pytest tests/test_api.py tests/test_jobs.py -k "episodes or force or deleting" -v`
Expected: FAIL — 404 from FastAPI for routes that do not exist yet.

- [ ] **Step 3: Add the routes**

In `backend/main.py`, beside the existing routes. Note `asdict` is already imported for `/export`:

```python
# The narration is the largest thing on a record and no library row shows it.
# Twenty episodes would otherwise ship a few hundred kilobytes of prose.
_LIST_OMITS = {"text"}


@app.get("/episodes")
def episodes() -> dict:
    """Every stored episode, newest first, without the narration."""
    return {
        "episodes": [
            {k: v for k, v in asdict(episode).items() if k not in _LIST_OMITS}
            for episode in store.list_meta()
        ]
    }


@app.get("/episodes/{key}")
def episode(key: str) -> dict:
    """One episode, whole — this is the only place the narration is served."""
    if not disk.is_valid_key(key):
        raise HTTPException(status_code=400, detail="Invalid episode id")
    found = store.load_meta(key)
    if found is None:
        raise HTTPException(status_code=404, detail="Unknown episode")
    return asdict(found)


@app.delete("/episodes/{key}")
def delete_episode(key: str) -> dict:
    if not disk.is_valid_key(key):
        raise HTTPException(status_code=400, detail="Invalid episode id")
    if store.load_meta(key) is None:
        raise HTTPException(status_code=404, detail="Unknown episode")
    store.delete(key)
    return {"ok": True}
```

`ProcessRequest` gains `force: bool = False`, passed into `jobs.start`.

- [ ] **Step 4: Honour force in the pipeline**

`jobs.start` and `jobs.run` take `force: bool = False`. In `run()`, the branch that currently reads roughly `if store.is_complete(audio_id): ... else: _synthesize_and_store(...)` becomes `if not force and store.is_complete(audio_id):` — read the current code and make the smallest change that skips the short-circuit. Leave the approval gate where it is: forcing re-spends the full cost, so it must still be approved.

- [ ] **Step 5: Run the whole suite**

Run: `uv run pytest -q`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add backend/ tests/
git commit -m "feat: routes for the library, one episode, delete, and forced re-synthesis"
```

---

### Task 2: One place that knows what is playing

**Files:** modify `frontend/app.js`

**Interfaces produced:**
- `nowPlaying` — a module-level object: `{key, episode, playing}`, or `{key: null}` when nothing is loaded
- `startEpisode(episode)` — load and play an episode record
- `positionOf(key) -> number` and `rememberPosition(key, seconds)` — the resume points
- `onPlaybackChange(fn)` — subscribe; every screen that draws playback state registers here

**Why this exists before either screen.** Three things need to know what is playing and where it is: the library (which row to mark, and how far its progress bar goes), the player (the waveform, the current chapter, the clock), and the mini-player in the next step. If the player screen owns that state, the other two have to reach into it and the next step is a rewrite. One object, and a way to be told when it changes.

The existing `play(audioId)` sets a source and reveals the bar; it knows nothing about which episode it is playing. Replace it rather than adding beside it — the done card is its only caller today and switches to `startEpisode`.

- [ ] **Step 1: Replace the playback section**

In `frontend/app.js`, in the section commented `playback`:

```javascript
/* What is playing, in one place.

   The library marks a row with it, the player draws from it, and the mobile
   mini-player will read the same object. Owning this inside the player screen
   would mean moving it the moment a second screen needs it. */
const nowPlaying = { key: null, episode: null, playing: false };

const POSITIONS_KEY = 'url-zu-podcast:positions';
const SPEED_KEY = 'url-zu-podcast:speed';

const listeners = [];

/* Screens register here instead of polling the audio element, so a screen that
   is not on display costs nothing. */
function onPlaybackChange(fn) {
  listeners.push(fn);
}

function emitPlaybackChange() {
  for (const fn of listeners) fn(nowPlaying);
}

function readPositions() {
  try {
    return JSON.parse(localStorage.getItem(POSITIONS_KEY)) || {};
  } catch {
    return {};                       // unreadable is the same as unknown
  }
}

function positionOf(key) {
  const seconds = readPositions()[key];
  return typeof seconds === 'number' ? seconds : 0;
}

function rememberPosition(key, seconds) {
  const positions = readPositions();
  positions[key] = seconds;
  try {
    localStorage.setItem(POSITIONS_KEY, JSON.stringify(positions));
  } catch { /* a full quota is not worth interrupting playback for */ }
}

function speed() {
  return Number(localStorage.getItem(SPEED_KEY)) || 1;
}

function setSpeed(rate) {
  localStorage.setItem(SPEED_KEY, String(rate));
  audio.playbackRate = rate;
}

/* Load an episode and start it, resuming where it was left. */
function startEpisode(episode) {
  $('#audio-error').hidden = true;
  if (nowPlaying.key !== episode.key) {
    nowPlaying.key = episode.key;
    nowPlaying.episode = episode;
    audio.src = `/audio/${episode.key}`;
    const resume = positionOf(episode.key);
    // A position at the very end would restart at the end; treat a finished
    // episode as one to hear again.
    audio.currentTime = resume > 0 && resume < episode.duration - 2 ? resume : 0;
  }
  audio.playbackRate = speed();
  describeToTheSystem(episode);
  audio.play().catch(() => {});      // a blocked autoplay is not an error here
  emitPlaybackChange();
}

audio.addEventListener('play', () => { nowPlaying.playing = true; emitPlaybackChange(); });
audio.addEventListener('pause', () => { nowPlaying.playing = false; emitPlaybackChange(); });
audio.addEventListener('ended', () => { nowPlaying.playing = false; emitPlaybackChange(); });

/* One notification per second is enough for a clock and a waveform, and it
   keeps the resume point roughly current without a write per frame. */
let lastRemembered = 0;
audio.addEventListener('timeupdate', () => {
  if (!nowPlaying.key) return;
  emitPlaybackChange();
  if (audio.currentTime - lastRemembered > 5 || audio.currentTime < lastRemembered) {
    lastRemembered = audio.currentTime;
    rememberPosition(nowPlaying.key, audio.currentTime);
  }
});
audio.addEventListener('pause', () => {
  if (nowPlaying.key) rememberPosition(nowPlaying.key, audio.currentTime);
});
```

Keep the existing `error` listener and the comment above it. The done card's listen button becomes a call to `startEpisode`, which needs the episode record — fetch it from `GET /episodes/{key}` using `job.audio_id`.

- [ ] **Step 2: Tell the operating system what is playing**

Still in the playback section:

```javascript
/* Lock-screen title and transport buttons. Verified: iOS Safari has supported
   this in full since version 15. Feature-detected, because where it is missing
   the page must simply carry on — background playback already works without it;
   this only makes the lock screen say which episode rather than which page. */
function describeToTheSystem(episode) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: episode.title,
    artist: episode.host,
    album: 'URL zu Podcast',
  });
  const handlers = {
    play: () => audio.play(),
    pause: () => audio.pause(),
    seekbackward: () => { audio.currentTime = Math.max(0, audio.currentTime - 15); },
    seekforward: () => { audio.currentTime = Math.min(audio.duration, audio.currentTime + 30); },
    seekto: (details) => { audio.currentTime = details.seekTime; },
  };
  for (const [action, handler] of Object.entries(handlers)) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch { /* an action this browser does not know is not a problem */ }
  }
}
```

- [ ] **Step 3: Verify in the browser**

Make one episode locally (or use one already in `backend/episodes/`), then in the console:

1. `startEpisode(await (await fetch('/episodes/KEY')).json())` — it plays.
2. Let it run past five seconds, reload the page, start it again — it resumes rather than restarting.
3. `setSpeed(1.5)` then reload and start again — the speed persists.
4. `onPlaybackChange(p => console.log(p.key, audio.currentTime))` fires about once a second while playing.
5. On a phone against the deployed service: lock the screen and confirm the episode title appears rather than the page title, and that the skip buttons move by 15 and 30 seconds.

- [ ] **Step 4: Commit**

```bash
git add frontend/app.js
git commit -m "feat: one place that knows what is playing"
```

---

### Task 3: The library

**Files:** modify `frontend/index.html`, `frontend/app.js`

Build from canvas `1f`, and `3d` for the empty case. The section already exists in `index.html` as a placeholder with ghost outlines — replace its contents.

Each row is `<div class="ep">` with: a round play button (`.btn-primary` when this row is playing, `.btn-secondary` otherwise), `.ep-main` holding `.ep-title` and `.ep-meta` (`host · date · voice`), a language tag, and `.ep-dur` with the duration in tabular figures. The playing row also gets `.is-playing` and an `.ep-progress` bar showing how far in it is. Above the list: the heading with a summary line, then a filter row of tags — active is `.tag-outline`, the rest `.tag-neutral`.

**Filters** are `Alle`, `Ungehört`, then one per language present and one per voice present. Filtering is in the browser over the list already fetched; there is no server-side query and there should not be one for a library this size. "Ungehört" means no remembered position.

**The summary line** is `N Folgen · X h Y min · Z MB`. Sum `duration` and `size_bytes` over the list. **Drop the design's "in backend/cache"** — episodes are in a bucket now, and naming a path that is wrong is worse than naming none.

**The empty state** follows `3d`: keep the heading, replace the count line with one sentence, show two or three `.ghost` outlines, and offer exactly one primary action. **Rewrite the design's sentence**, which says episodes are kept "als WAV in `backend/cache`" — they are MP3, in a bucket, and on the deployed service they are not offline at all. Something true and equally short: `Noch keine Folgen. Was du synthetisierst, liegt danach hier — und bleibt gespeichert.` Keep the second line offering Stapel only if that screen exists; it does not yet, so point at Aufnehmen alone.

- [ ] **Step 1: Markup**

Replace the `bibliothek` section's contents with a heading, a summary element, a filter row and an empty `.ep-list`, each with an id for `app.js` to fill. No inline styles; no placeholder numbers baked into the HTML.

- [ ] **Step 2: Render it**

Fetch `GET /episodes` when the screen is shown, not at page load — a library the user never opens should cost nothing. Cache the list in a module variable and re-render from it when a filter changes or when playback changes; re-fetch after a delete or when returning to the screen.

Rows are rebuilt on a filter change, which is fine. But **do not rebuild the list on every playback notification** — that fires about once a second and would drop keyboard focus and fight the user's scrolling. Update only the playing row's progress bar and button state in place.

Clicking a row's play button calls `startEpisode` with that record; the record from the list has no `text`, which the library does not need. Clicking the row itself navigates to `#folge/<key>`.

- [ ] **Step 3: Delete, with a confirmation**

Each row gets a way to delete — a `.btn-ghost` is enough; the design does not show one, so keep it quiet. It opens a confirmation built from the design system's `.dialog` and `.dialog-backdrop`, the same components the approval dialog uses; read how that one is built and match it. The wording should say plainly that the episode has to be paid for again if it is wanted back. On confirm, `DELETE /episodes/{key}`, then re-fetch the list. If the deleted episode is the one playing, stop playback and clear `nowPlaying`.

- [ ] **Step 4: Verify in the browser**

With two or three episodes on disk:

1. The list matches `1f` side by side: row shape, the 44px round button, the meta line, the language tag, right-aligned duration.
2. Playing a row marks it, shows its progress bar, and the bar advances — while the rest of the list does not flicker or lose scroll position.
3. Each filter narrows the list correctly; `Ungehört` empties once you have listened to everything.
4. The summary line adds up.
5. Delete asks first, then the row goes and the audio 404s.
6. With no episodes at all, the empty state appears and its text says nothing untrue.

- [ ] **Step 5: Commit**

```bash
git add frontend/
git commit -m "feat: the library, with filters, delete and an honest empty state"
```

---

### Task 4: The player

**Files:** modify `frontend/index.html`, `frontend/app.js`

Build from canvas `1d`, and `3f` for an episode with no chapters. The `folge` section already exists as a placeholder. The route `#folge/<key>` already resolves with Bibliothek as the active tab.

Structure: a tag row (language as `.tag-accent-2`, then voice and duration as `.tag-neutral`), the title as an `h1`, a sub-line of `host · fetch date`, then `<div class="card player">` containing the waveform and the controls, then `<div class="player-body">` with chapters on the left and the transcript on the right.

**The three pieces of arithmetic below were tested before being written down.** Use them as given.

Which bars are played:

```javascript
function playedBars(count, time, total) {
  if (!total) return 0;
  return Math.round(Math.min(1, Math.max(0, time / total)) * count);
}
```

Which chapter is current — note that time before the first chapter belongs to the cold open and highlights nothing, which is what `3f`'s note about never rendering a placeholder is about:

```javascript
function currentChapter(chapters, time) {
  let index = -1;                    // -1 is the cold open: no chapter yet
  for (let i = 0; i < chapters.length; i += 1) {
    if (chapters[i].start <= time) index = i;
  }
  return index;
}
```

Where a click on the waveform seeks to:

```javascript
function seekTarget(clientX, rect, total) {
  return Math.min(total, Math.max(0, ((clientX - rect.left) / rect.width) * total));
}
```

**The waveform** is one `<i>` per entry in `episode.peaks`, height set from the value — this is data-driven geometry and therefore the one place an inline style is correct. Bars up to `playedBars` get `.is-played`. Redraw only the class changes on a playback notification, not the whole strip.

**Chapters** are rows of `time · title`, the current one carrying `.is-current`, and clicking one seeks to its `start`. **When `episode.chapters` is empty**, follow `3f`: no chapter heading, no placeholder row, `.no-chapters` on `.player-body` so it collapses to one column and the transcript runs two-up, and a 12px note explaining that the model marked no sections.

**Controls**: a 52px round `.btn-primary` that toggles play and pause, the clock as `04:12 / 12:41` in tabular figures, then right-aligned `−15 s` and `+30 s` as `.btn-secondary`, and a `.seg` of `1,0× · 1,25× · 1,5× · 2,0×` bound to `setSpeed`. The speed control shows the remembered speed on arrival.

**Below the transcript**: `.btn-secondary` to download — the design says "WAV laden" but the file is an MP3, so **"MP3 laden"** — linking to `/audio/{key}` with `download`, and `.btn-ghost` "Neu synthetisieren", which posts to `/process` with this episode's url, voice, language and `force: true`, then hands over to the existing job flow. That re-spends the full cost, so it goes through the approval dialog exactly like a new article.

**Deep-linking has to work.** Opening `#folge/<key>` cold, with nothing playing, must fetch the record and draw everything — the waveform, the chapters, the transcript, and the clock at the remembered position. Only pressing play starts audio. An unknown key gets a plain "diese Folge gibt es nicht mehr" panel with a way back to the library, because a bookmarked episode may since have been deleted.

- [ ] **Step 1: Markup, then rendering, then the controls**

- [ ] **Step 2: Verify in the browser**

1. Side by side against `1d`: the 44px waveform of 3px bars, the 52px round play button, the tabular clock, the speed segment, the two-column body.
2. Clicking the waveform jumps there, and the played bars change colour at the click.
3. Clicking a chapter jumps to it; the current chapter highlights and changes as it plays; nothing is highlighted during the cold open before the first chapter.
4. Speed changes take effect immediately and survive a reload.
5. ±15 and +30 clamp at both ends rather than going negative or past the end.
6. An episode with no chapters renders as `3f`: one column, two-column transcript, the note, and no empty chapter block. If none of your episodes lacks chapters, temporarily empty the array in a stored record to see it.
7. Opening `#folge/<key>` in a fresh tab draws everything without playing, at the remembered position.
8. A made-up key shows the "gone" panel rather than a broken screen.
9. "MP3 laden" downloads a playable file; "Neu synthetisieren" opens the approval dialog.
10. Seeking on the **deployed** service still works — this is the one thing the storage swap could have broken:
    ```javascript
    fetch('/audio/KEY', {headers: {Range: 'bytes=0-1023'}}).then(r => console.log(r.status, r.headers.get('content-range')))
    ```
    Expect `206`.

- [ ] **Step 3: Commit**

```bash
git add frontend/
git commit -m "feat: the player — waveform, chapters, speed, transcript"
```

---

### Task 5: Documentation

**Files:** modify `CLAUDE.md`, `implementation-notes.md`

- [ ] **Step 1: Update `CLAUDE.md`**

The route list gains `GET /episodes`, `GET /episodes/{key}`, `DELETE /episodes/{key}`, and `force` on `/process`. Note that the list omits the narration deliberately. Under the frontend section, record that playback state lives in one module-level object because three screens read it, and that the `<audio>` element must never be moved into re-rendered markup.

- [ ] **Step 2: Update `implementation-notes.md`**

A `## Step 5` section: whether the lock-screen controls actually worked on the phone (the one thing here that cannot be verified from a laptop), the three copy fixes and why the design's originals were wrong, and the decision to keep listening positions in the browser along with its consequence.

- [ ] **Step 3: Final check and commit**

Run: `uv run pytest -q` — expected PASS.

```bash
git add CLAUDE.md implementation-notes.md
git commit -m "docs: the library and player"
```

---

## Verification

- [ ] `uv run pytest -q` passes — 279 before, roughly 290 after
- [ ] `GET /episodes` is newest-first and carries no `text`; `GET /episodes/{key}` carries it
- [ ] A malformed key gets 400 and an unknown one 404, on both the fetch and the delete
- [ ] `force` re-synthesizes an episode that already exists, and still goes through the approval dialog
- [ ] The library matches `1f`, the empty state matches `3d` with corrected copy, the player matches `1d`, and an episode without chapters matches `3f`
- [ ] Playing advances the library row's progress bar without the list flickering or losing scroll position
- [ ] Clicking the waveform and clicking a chapter both seek; nothing is highlighted during the cold open
- [ ] Speed and the resume position both survive a reload
- [ ] `#folge/<key>` opened cold draws the whole screen without playing; an unknown key shows the "gone" panel
- [ ] Delete asks first, removes both halves, and stops playback if that episode was playing
- [ ] Nothing in the diff touches `frontend/styles.css`, and `frontend/app.css` is unchanged
- [ ] On the phone, against the deployed service: the lock screen names the episode, and range requests still return 206

## Deliberately excluded

- **The mobile tab bar and the mini-player.** Next step. This one only makes sure they will be cheap: `app.css` already carries `.tabbar`, `.mini` and `.has-mini`, and `nowPlaying` is the object the mini-player will read.
- **A "spent this month" figure and the Nutzung screen.** The figure is computable now that records persist, but it belongs to the screen that shows it, and that screen is currently dropped from the roadmap.
- **The batch queue.** Still optional, still last. The library's empty state therefore points only at Aufnehmen.
- **Server-side filtering, searching or paging.** One user's library is a few hundred small records; filtering in the browser over one fetch is the whole feature.
- **Syncing the listening position between devices.** Confirmed with the owner: it stays in the browser, and the two devices will disagree.
- **Editing an episode's title.** The model supplies it; nothing lets you correct it, and nothing should until that turns out to be annoying.
