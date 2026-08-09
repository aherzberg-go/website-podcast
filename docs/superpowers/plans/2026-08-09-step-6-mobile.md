# Step 6: Mobile — bottom tabs and a mini-player — Implementation Plan

**Goal:** The app becomes usable on a phone. Navigation moves to a bottom tab bar, and a mini-player docks above it so an episode keeps playing while you move between screens — tap it to open the full player, tap its button to pause without leaving where you are.

**Approach:** Almost everything is already in place. The entire 720px layout lives in `frontend/app.css` — type sizes, stacked controls, 44px targets, the reflowed player, the library row that folds its duration into the meta line — and both `.tabbar` and `.mini` are fully styled and waiting for markup. Step 5 put what is playing into one module-level object with a subscription, so the mini-player is a third subscriber alongside the library row and the player screen. This step is therefore markup, one router widening, a third subscriber, and a handful of small CSS additions.

**Tech stack:** Plain HTML, CSS and vanilla ES2022. No framework, no build step, no new dependencies. No backend work at all.

---

## Context for someone who has never seen this project

Paste an article URL into a web page; a Gemini call rewrites it as spoken narration in German, English or French; Cloud Text-to-Speech synthesizes it chunk by chunk; the result is an MP3 in a Cloud Storage bucket and a metadata record in Firestore. One user, one article at a time. It runs on Cloud Run behind a Google sign-in, and locally on files. There is a library and a player already.

Read before starting: `CLAUDE.md` (architecture and the owner's communication preferences — it asks for consequences rather than implementation detail), `frontend/index.html`, `frontend/app.js`, `frontend/app.css`.

**The design is the source of truth.** Open `Podcast reader UI mockups/design_handoff_podcast_reader/design/URL zu Podcast.dc.html` in a browser. Turn `2` is every screen at 390px: `2a`–`2f` correspond to Aufnehmen idle, Aufnehmen running, the player, the library **with the mini-player**, Stapel and Nutzung. `3h` is the done/error/empty states at 390px. `Podcast reader UI mockups/design_handoff_podcast_reader/README.md` has a "Responsive behavior" section describing each change.

**How the frontend is put together.** One `index.html` holding every screen as a `<section>` inside `<main class="pad">`, shown and hidden by a hash router — never separate pages, because a page load would destroy the single `<audio>` element and stop playback. `frontend/app.js` is one file in commented sections. `frontend/styles.css` is a vendored design system and is **not edited**; `frontend/app.css` is this app's layout layer and is ours.

**What is playing lives in one object.** `nowPlaying` — `{key, episode, playing}` — with `onPlaybackChange(fn)` to subscribe. Two subscribers exist: `markPlayingRow` updates the library's rows, `updatePlayer` updates the player screen. Both update **in place** rather than rebuilding, because the notification fires roughly once a second and rebuilding would drop focus and fight the user's scrolling. `startEpisode(episode)` and `stopEpisode()` are the entry points; `positionOf(key)` and `readPositions()` give the remembered resume points.

**The `<audio>` element must never be moved in the DOM.** It sits inside `#playbar`, which sits outside `<main>` and outside every `<section>`, precisely so no render can carry it out of the document. `#playbar` is only ever revealed to show a load-failure line — the element itself has no controls and is invisible. This has been a real bug once; the comment above it in `index.html` records why.

---

## Decisions this plan bakes in

Every value is decided so the plan is executable. They are the owner's to change.

- **The mini-player shows whenever an episode is loaded and the player screen is not open.** Including when paused — that is how you resume. On the player screen the real controls are already on screen, so a second set would be noise.
- **Tapping the pill opens the player; tapping its button toggles play without navigating.** The button therefore has to stop the tap from reaching the pill.
- **The mini-player is not built for desktop.** `app.css` hides `.mini` and `.tabbar` above 720px, and there is nothing to add there: on a wide screen the nav is visible and the player screen is one click away. The pill will simply not appear.
- **A back chevron appears in the header on the player screen, on mobile only.** The design asks for it, and with the nav links hidden there is otherwise no visible way back. It goes to the library.
- **No `viewport-fit=cover`, so no `env(safe-area-inset-*)`.** The design's fixed `padding: 10px 0 18px` on the tab bar is what clears the iOS home indicator. Without `viewport-fit=cover` in the viewport meta — and there is none — iOS insets the viewport itself and `env()` would return zero. Leave both alone; changing one without the other would move the tab bar under the indicator.
- **Text glyphs for the play and pause icons**, matching what the player and library rows already use (`▶` and `⏸`). The handoff asks for Lucide icons at stroke-width 2.75, but the app has used glyphs throughout and swapping them is a separate change across every screen rather than something to start here.
- **The optional header summary is skipped.** The design offers a right-aligned 11px line in the mobile header; the library already carries its own count line, and there is nothing else honest to put there.

---

## Global Constraints

- **No framework, no build step, no npm, no TypeScript.** A deliberate project constraint.
- **Do not edit `frontend/styles.css`.**
- **`hidden` alone will not hide `.tabbar` or `.mini`.** Both set `display: flex` inside the media query, and a class beats the browser's own `[hidden]` rule — so an element with `hidden` stays visible and nothing warns you. `app.css` already carries two such fixes with comments explaining them (`.dialog-backdrop[hidden]`, and one for `.row`); this step adds a third. `CLAUDE.md` names this trap.
- **The `<audio>` element is never moved.** The mini-player draws *about* it; it does not contain it.
- The content column hugs the left and never gets `margin-inline: auto`. One breakpoint, 720px, and no second one.
- Nothing below 11px; every tap target at least 44px.
- German UI copy comes from the design.
- The suite must end green: `uv run pytest -q`, currently 290 tests. No backend change, so the count should not move.

---

## File Structure

```
frontend/
├── index.html   MODIFY  the tab bar, the mini-player, a back chevron
├── app.css      MODIFY  three additions: two [hidden] rules and the back chevron
└── app.js       MODIFY  widen the router's highlight; a third playback subscriber
```

No backend files. No tests — this step's behaviour is visual and lives at a viewport size the suite does not exercise; verification is in the browser, described in each task.

---

### Task 1: The bottom tab bar

**Files:** modify `frontend/index.html`, `frontend/app.css`, `frontend/app.js`

**Interfaces produced:** a `<nav class="tabbar">` whose links carry `data-tab`, so the router highlights them by the same rule it already uses for the header.

**Why the router needs widening.** `route()` currently does `$$('.app-nav a')` and sets `aria-current="page"` on the one whose `data-tab` matches. The tab bar's links need the same treatment — the CSS styles `.tabbar a[aria-current="page"]` in the accent colour — so the selector becomes `[data-tab]` and both sets are handled by one loop. That also means the player screen highlights Bibliothek in the tab bar, which is already what `SCREENS` says it should.

- [ ] **Step 1: Markup**

In `frontend/index.html`, immediately after `</main>` and before `#playbar` — outside `<main>` so it is not affected by anything inside it, and outside every `<section>`:

```html
  <!-- Below 720px the header's links are hidden and these take over. Fixed to
       the bottom of the viewport; the extra bottom padding in app.css clears the
       iOS home indicator. Above 720px app.css hides this entirely. -->
  <nav class="tabbar" aria-label="Hauptnavigation">
    <a href="#aufnehmen" data-tab="aufnehmen">Aufnehmen</a>
    <a href="#bibliothek" data-tab="bibliothek">Bibliothek</a>
    <a href="#stapel" data-tab="stapel">Stapel</a>
    <a href="#nutzung" data-tab="nutzung">Nutzung</a>
  </nav>
```

Use the same four labels and the same order as the header, because they are the same navigation.

- [ ] **Step 2: Widen the router's highlight**

In `frontend/app.js`, in `route()`, change the selector from `.app-nav a` to `[data-tab]` so both navigations are handled by one loop. Nothing else in the function changes.

- [ ] **Step 3: Verify in the browser**

Resize the preview to 390px and reload, so any load-time behaviour re-runs.

1. The header keeps the brand at 17px and its links are gone; the tab bar is fixed at the bottom with four labels.
2. The active tab is accent-coloured and bold, and it moves as you navigate. Opening a player URL (`#folge/<key>`) highlights **Bibliothek**.
3. Content scrolls behind the tab bar without disappearing under it — `.pad` already reserves its height.
4. Nothing scrolls sideways.
5. Widen past 720px: the tab bar vanishes and the header links come back.

- [ ] **Step 4: Commit**

```bash
git add frontend/index.html frontend/app.js
git commit -m "feat: a bottom tab bar below 720px"
```

---

### Task 2: The mini-player

**Files:** modify `frontend/index.html`, `frontend/app.css`, `frontend/app.js`

**Interfaces produced:** `updateMini()` — a third `onPlaybackChange` subscriber; `refreshMini()` called from `route()` so navigation also re-evaluates visibility.

Build from canvas `2d`, which shows it docked above the tab bar in the library: a full-width pill with a 40px round button, the episode title, a 3px progress bar and the elapsed time.

**Everything is already styled.** `.mini` is a fixed pill positioned above the tab bar, and `.mini .btn`, `.mini .ep-title` and `.mini .ep-progress` are all sized for it. `.has-mini .pad` adds the extra bottom padding that keeps the last line of content clear of it — so `has-mini` has to go on an ancestor of `.pad`, which means `.app`.

**Update in place.** This subscribes to a notification that fires about once a second. Follow `markPlayingRow`: build the pill's children once, then on each notification change only the title, the width of the progress fill, the time and the button glyph. Rebuilding would make the pill flicker and could interrupt a tap.

- [ ] **Step 1: Markup**

After the tab bar, still outside `<main>`:

```html
  <!-- Docked above the tab bar below 720px, whenever something is loaded and the
       player screen is not open. It draws from `nowPlaying`; it does not contain
       the <audio> element, which must never move. -->
  <div class="mini" id="mini" hidden>
    <button class="btn btn-primary" id="mini-toggle" aria-label="Abspielen oder anhalten">▶</button>
    <div class="ep-main">
      <div class="ep-title" id="mini-title"></div>
      <div class="ep-progress"><i id="mini-fill"></i></div>
    </div>
    <span class="ep-dur" id="mini-time"></span>
  </div>
```

`.ep-main` and `.ep-progress > i` are the same classes the library rows use, so the pill inherits their geometry.

- [ ] **Step 2: The two CSS additions**

In `frontend/app.css`, beside the existing `[hidden]` fix and with a comment in the same spirit:

```css
/* `hidden` alone does not hide these: both set display:flex inside the 720px
   block, and a class beats the browser's own [hidden] rule. Without these two
   lines the tab bar and the mini-player stay on screen and nothing warns you. */
.tabbar[hidden], .mini[hidden] { display: none; }
```

- [ ] **Step 3: Wire it up**

In `frontend/app.js`, in the playback section, after the existing subscribers:

```javascript
/* The mini-player. A third reader of `nowPlaying`, alongside the library's rows
   and the player screen — which is the reason that object exists rather than the
   player owning what is playing. */
const mini = $('#mini');

function miniShouldShow() {
  // Paused counts: the pill is how playback is resumed. On the player screen the
  // real controls are already on screen, so a second set would only be noise.
  return Boolean(nowPlaying.key) && parseHash().screen !== 'folge';
}

function updateMini() {
  const show = miniShouldShow();
  mini.hidden = !show;
  // .has-mini adds the bottom padding that keeps content clear of the pill, and
  // it has to sit on an ancestor of .pad.
  $('.app').classList.toggle('has-mini', show);
  if (!show) return;

  const episode = nowPlaying.episode;
  $('#mini-title').textContent = episode.title || '';
  $('#mini-toggle').textContent = nowPlaying.playing ? '⏸' : '▶';
  const total = episode.duration || audio.duration || 0;
  const fraction = total ? Math.min(1, audio.currentTime / total) : 0;
  $('#mini-fill').style.width = `${Math.round(fraction * 100)}%`;
  $('#mini-time').textContent = clock(audio.currentTime);
}

/* Visibility depends on the route as well as on playback, so navigation has to
   re-evaluate it too. */
function refreshMini() {
  updateMini();
}

$('#mini-toggle').addEventListener('click', (event) => {
  // Without this the tap also reaches the pill and navigates away from wherever
  // the user is, which is the opposite of what a pause button should do.
  event.stopPropagation();
  if (nowPlaying.playing) audio.pause();
  else audio.play().catch(() => {});
});

mini.addEventListener('click', () => {
  if (nowPlaying.key) location.hash = `#folge/${nowPlaying.key}`;
});

onPlaybackChange(updateMini);
```

`clock(seconds)` already exists in the formatting section — check its name and use it rather than writing another. Then call `refreshMini()` at the end of `route()`, so opening and leaving the player screen shows and hides the pill.

`stopEpisode()` already clears `nowPlaying` and emits, so the pill disappears on its own when an episode is deleted or stopped — confirm that rather than adding anything.

- [ ] **Step 4: Verify in the browser**

At 390px, with at least two episodes in the library:

1. Nothing playing: no pill.
2. Start an episode from a library row: the pill appears above the tab bar with the title, a moving progress bar and a running clock.
3. Navigate to Aufnehmen and back: the audio keeps playing and the pill stays. This is the whole point of the step — if playback stops here, something moved the `<audio>` element.
4. The pill's button pauses and resumes **without navigating**; the glyph changes.
5. Tapping the pill anywhere else opens the player, and the pill disappears while that screen is open. Going back to the library brings it back.
6. The last line of content on a long page is not hidden behind the pill — scroll to the bottom of the library and check.
7. Delete the playing episode: playback stops and the pill goes.
8. Widen past 720px: the pill vanishes and playback continues.
9. Compare against `2d` side by side.

- [ ] **Step 5: Commit**

```bash
git add frontend/
git commit -m "feat: a mini-player that survives moving between screens"
```

---

### Task 3: A way back from the player

**Files:** modify `frontend/index.html`, `frontend/app.css`, `frontend/app.js`

With the header's links hidden on mobile and the player being a sub-view rather than a tab, the player screen has no visible way back. The design asks for a back chevron in the header on detail views.

- [ ] **Step 1: Markup**

In the header, immediately after the brand:

```html
    <a href="#bibliothek" class="nav-back" id="nav-back" aria-label="Zurück zur Bibliothek" hidden>‹</a>
```

- [ ] **Step 2: CSS**

In `frontend/app.css`, near the other `.app-nav` rules:

```css
/* Mobile only: on a wide screen the nav links are visible and this would be a
   second way to do the same thing. Inside the breakpoint it is the only way
   back, because the links are hidden there. */
.nav-back { display: none; }
```

and inside the 720px block:

```css
  .nav-back { display: inline-flex; align-items: center; font-size: 22px;
              line-height: 1; text-decoration: none; color: var(--color-text); }
  .nav-back[hidden] { display: none; }
```

The `[hidden]` line is needed for the same reason as the last task's: the class sets `display` and would otherwise win.

- [ ] **Step 3: Show it only on the player**

In `route()`, alongside the existing per-screen work:

```javascript
  $('#nav-back').hidden = screen !== 'folge';
```

- [ ] **Step 4: Verify**

At 390px: the chevron appears only on the player screen, returns to the library, and is a comfortable tap target. Above 720px it never appears. The browser's own back button still works as before.

- [ ] **Step 5: Commit**

```bash
git add frontend/
git commit -m "feat: a way back from the player on a narrow screen"
```

---

### Task 4: Walk every screen at 390px

**Files:** modify `frontend/app.css` only if something is wrong; `implementation-notes.md`, `CLAUDE.md`

The 720px layout was written months before the screens it describes were built, and this is the first time anyone has looked at all of it on a phone. Expect to find a few things; fix them in `app.css`.

- [ ] **Step 1: Compare each screen against its mockup**

At 390px, against turn `2` of the canvas and `3h` for the states:

- **Aufnehmen idle** (`2a`): H1 at 30px, input and Start stacked full width at 48px, both segmented controls full width with 44px options, the small decorative circle gone and the large one clipped.
- **Aufnehmen running** (`2b`): the card tightened, the meta row stacked, the chunk strip readable at 4px gaps.
- **Done and error** (`3h`): the card's actions stack — primary full width, the other two half each — rather than squeezing three buttons onto one row.
- **The approval dialog**: fits without horizontal scrolling, both buttons at least 44px.
- **The player** (`2c`): waveform 36px tall with 2px bars, the play button 56px, the speed control on its own full-width row, chapters and transcript in one column with chapters first.
- **The library** (`2d`): rows keep their shape, the right-hand duration column is gone and the duration appears in the meta line instead — that comes from `.ep-meta[data-dur]::after`, so confirm the rows actually set `data-dur`.
- **An empty library** (`3d` at this width): the ghost outlines at 56px.

- [ ] **Step 2: Fix the library row, which runs out of width at 375px**

Measured in the browser at 375px, on a real episode: the row is 340px wide, the
title needs 191px, and it gets **123px** — so titles are cut off after two or
three words. The width goes to a 63px language tag and a 44px delete button
sitting beside a 44px play button.

The design already answers this and it was half-implemented. The handoff's
"Responsive behavior" section says the library row should "drop the right-hand
duration column — voice, duration **and language** fold into the 11px meta line",
and canvas `2d` shows a row reading `martinfowler.com · 12:41 · Deutsch`. Only the
duration was folded in; the language is still a tag taking its own column.

Two changes, both in the mobile block of `app.css`:

1. **Fold the language in, the way the duration already is.** The duration works
   through `.ep-meta[data-dur]::after { content: " · " attr(data-dur) }`, fed by
   `meta.dataset.dur = length` in `episodeRow`. Do the same for the language:
   set a second attribute where the row is built, hide `.ep .tag` inside the
   breakpoint, and append it from the attribute. One value, one place, so the tag
   and the text cannot disagree.
2. **Take the delete button out of the row on mobile.** It is not in the design at
   all — it was added in the previous step — and at this width it costs 44px that
   the title needs. Hide it inside the breakpoint and rely on the player screen,
   which has room, for deleting. Check the player actually offers it; if it does
   not, add it there rather than keeping the row cramped.

Freeing both returns roughly 130px to the title, which is more than the 191px it
wants at this length — so titles stop being cut off for anything of normal length.

- [ ] **Step 3: Check nothing scrolls sideways**

On every screen at 390px, including the transcript, the chapter titles and a long
episode title — a single long word can push the page wider. If one does, the fix
is `overflow-wrap: break-word` on the offending text, not a change to the column.

- [ ] **Step 4: Take one screenshot per screen at 390px**

For the commit and for comparing after future changes.

- [ ] **Step 5: One real check on the phone**

Against the deployed service, on the actual device — the one thing no desktop viewport can tell you:

1. Start an episode, lock the screen, confirm it keeps playing and the lock screen names the episode.
2. Unlock, switch tabs in the app, confirm the pill is there and playback never stopped.
3. Add the site to the home screen and open it from there. Confirm the tab bar sits above the home indicator rather than under it, and note whether you have to sign in again — that is undocumented and worth knowing either way.

- [ ] **Step 6: Update the docs and commit**

`CLAUDE.md`: note that the mobile shell exists, that `.tabbar` and `.mini` need explicit `[hidden]` rules because they set `display`, and that the mini-player is a third reader of `nowPlaying`.

`implementation-notes.md`: a `## Step 6` section recording what the walk at 390px actually turned up, and what the phone did with the home-screen icon and the lock screen.

```bash
git add frontend/ CLAUDE.md implementation-notes.md
git commit -m "fix: what the walk through 390px turned up"
```

---

## Verification

- [ ] `uv run pytest -q` still passes at 290 tests — this step changes no backend code
- [ ] Below 720px: the header is brand-only, the tab bar is fixed at the bottom, and the active tab is highlighted — including Bibliothek while the player is open
- [ ] Above 720px: no tab bar, no mini-player, no back chevron, and the header links are back
- [ ] The mini-player appears whenever an episode is loaded and the player screen is closed, paused or playing
- [ ] Playback survives moving between every screen, and the pill survives with it
- [ ] The pill's button pauses and resumes without navigating; tapping elsewhere on it opens the player
- [ ] Content is never hidden behind the pill or the tab bar
- [ ] Deleting or stopping the playing episode removes the pill
- [ ] No screen scrolls sideways at 390px, including with a long title or a long word in the transcript
- [ ] At 375px a library row shows its full title, with voice, duration and language in the meta line and no separate tag
- [ ] On the phone: background playback works, the lock screen names the episode, and the tab bar clears the home indicator
- [ ] `frontend/styles.css` is untouched

## Deliberately excluded

- **Lucide icons.** The handoff asks for them at stroke-width 2.75, and the app has used text glyphs throughout. Swapping them is one consistent change across every screen, not something to begin in the corner of the mini-player.
- **`env(safe-area-inset-*)`.** Without `viewport-fit=cover` it returns zero, and the tab bar's fixed bottom padding is what the design chose to clear the home indicator. Adding one without the other would move the bar under the indicator.
- **A second breakpoint, or a tablet layout.** One breakpoint at 720px is the design's rule.
- **Installing as a real app** — a manifest, a service worker, offline playback. Adding to the home screen already works; the rest is a different project.
- **Swipe gestures between tabs.** Nothing in the design asks for it, and it competes with the browser's own back gesture.
- **A mini-player on desktop.** The nav is visible there and the player is one click away.
- **The Stapel and Nutzung tabs' contents.** Both are still placeholders; the tab bar links to them because hiding two of four tabs would look broken, and Stapel may yet be built.
