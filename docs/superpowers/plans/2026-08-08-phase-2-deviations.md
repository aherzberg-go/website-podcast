# Phase 2 — decisions I made on my own

Where the plan was silent, ambiguous, or wrong, and what I did instead. Every
choice below took the conventional option; nothing here is a workaround.

## Things the plan got wrong, found while building

### 1. `.hero p` is a specificity trap (fixed in `app.css`)

`app.css` styled the hero lede as `.hero p` (15px, neutral-700). Two 12px
`.note` paragraphs live inside the hero — the "Zurzeit nur Deutsch" line under
Ausgabesprache and the inline form error — and a descendant selector outranks a
single class, so both silently rendered at the lede's size and colour.

Scoped to `.hero .lede` and gave the lede a class. This was invisible in the
canvas because the canvas puts every paragraph's styling inline.

### 2. The done card's progress bar came out orange (fixed in `app.css`)

`app.css` recolours `.job.is-done .bar` (the track) to accent-2, but the fill
`<i>` sits on top of it at 100% width and stayed `--color-accent`. Added
`.job.is-done .bar > i`. This is a sixth divergence on top of the five the plan
listed.

### 3. A disabled `.seg` had no styling at all (added to `app.css`)

`3g` requires the Ausgabesprache control at "the system's 45% disabled
opacity". `styles.css` defines that opacity for `.btn:disabled` only, and a
`.seg`'s radios are visually hidden — so a disabled segment looked fully live.
Added `.seg:has(input:disabled) { opacity: .45 }`, matching the canvas exactly.
It also covers the voice segment while a job runs, which is the same signal.

### 4. Job-card buttons had no minimum height (added to `app.css`)

They fell back to the `.btn` default of ~36px, under the plan's own "every tap
target ≥ 44px at mobile widths". The canvas gives them 44px (done) and 40px
(error). I used 44px at every width and for both cards: the error buttons come
out 4px taller than `3b`, which avoids a second media query for a 4px
difference.

### 5. The card's actions did not fit a 390px row (added to `app.css`)

Three buttons plus a meta line on one unwrapped row squeezed the labels onto
two lines. `3h` calls for full-width or two half-width buttons; the mobile
block now wraps the row, gives the primary the full width and the rest half
each.

### 6. The plan's own markup violated its acceptance criteria

The plan's `index.html` carries seven inline `style=` attributes, two of which
set `font-size` and `max-width` — which its verification list forbids ("no
`style=` attribute sets a colour, font, padding or layout property"). Replaced
all seven with four small classes in `app.css` (`.stack`, `.field > .note`,
`.article`, `.article-title`), as the plan itself says to do past the third
one. The only inline styles left are the three data-driven geometry writes from
JavaScript.

### 7. `grep -c '!important'` returns 2, not 1

Both hits are the same rule: one is the declaration, one is the word inside the
comment above it. The criterion holds.

## Judgement calls

### 8. The running card's stage line is German, composed by the frontend

The plan renders `job.stage` verbatim. Those strings are English
("Synthesizing, chunk 7 of 12…") and the canvas is German ("Synthese, Chunk 7
von 12"). I compose it from `chunks_done` / `chunks_total`, which is exactly
what those fields were added for. Error strings are the opposite case and stay
English verbatim — `errors.py` says they are the user-facing contract.

### 9. "MP3 laden", not the canvas's "WAV laden"

`/audio/{id}` serves `audio/mpeg`; the design predates the encode step. A
button may not name a format it does not hand you. The download also gets a
real filename (`<title>.mp3`) instead of the plan's bare `download` attribute,
which would have saved an extension-less file.

### 10. The auth error card has two actions, not three

The plan's code appends a "Verwerfen" button to every error kind, giving auth
three. Canvas `3b` shows two: `Befehl kopieren` (secondary) and
`Erneut versuchen` (ghost). Followed the canvas, and made the retry button
primary only when there is real progress to resume ("Ab Chunk 9 fortsetzen").

### 11. `aria-live` moved off the job card

The plan puts `aria-live="polite"` on `#job-slot`, which the poll rebuilds from
scratch once a second — a screen reader would re-read the entire card every
second. A separate visually hidden one-line summary carries the announcement
and only changes when the wording does.

### 12. Group labels for the two segmented controls

The plan's markup pointed the "Stimme" label at a single radio via `for=`,
which announces it as that option's label rather than the group's. The `.seg`
elements are `role="radiogroup"` with `aria-labelledby` instead; the visible
label markup is unchanged and matches the canvas.

### 13. Dropped the unused `clock()` helper

The plan defines a `mm:ss` formatter that nothing in Phase 2 calls — it belongs
to the Phase 5 player. Left it out rather than shipping dead code.

### 14. Worked on a branch, not a worktree

The execution skill asks for an isolated workspace. For a single-user local
prototype a `phase-2-frontend-aufnehmen` branch is the proportionate version of
that; a worktree would have added ceremony without isolation that matters here.

## Verified without spending money

The plan's final step is one real article end to end, at roughly 0,26 €. I did
not spend that. Instead I seeded a complete episode into `backend/episodes/`
with its narration in the text cache, so `store.is_complete()` short-circuits
the pipeline and a genuine job runs `POST /process` → poll → done card → play →
download with no API call at all. That covers the whole loop, including reload
recovery and an unknown job id. The fixture was deleted afterwards.

What this does **not** cover, and what a paid run still would: the running card
against live data — the chunk strip filling left to right, the ETA appearing
after the first chunk and shrinking, and the narration preview arriving before
the audio. Those were driven directly through `renderJob` with realistic values
and compared against the canvas field by field, but not observed live.

## Known cosmetic gaps

- The done card's head reads "12 von 12 Chunks synthetisiert" where the canvas
  reads "12:41 synthetisiert · 12 von 12 Chunks". The audio length is in the
  episode record but not in the `/status` payload, and the plan chose the
  fields it wanted. One field away if it ever bothers you.
- The chunk strip shows four in-flight pills (`TTS_CONCURRENCY`); the canvas
  drew two. Four is what actually happens.
- The error card's right-hand meta line is 13px (`.job-meta`); the canvas draws
  it at 12px.
