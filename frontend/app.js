'use strict';

/* ==========================================================================
   URL zu Podcast — one page, four screens, one audio element.
   Sections are shown and hidden rather than navigated to, because a page load
   would destroy #audio and stop playback mid-episode.
   ========================================================================== */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const audio = $('#audio');
const playbar = $('#playbar');
// Like the two above: static in index.html, outside every section, and looked
// at on paths that run continuously — the poll, and every keystroke on the page.
const approval = $('#approve');

/* ---------- routing ------------------------------------------------------ */

// Every screen, and which nav tab lights up for it. The player is a sub-view
// of the library, not a tab of its own — see 1d, whose nav highlights
// Bibliothek. One table rather than two parallel ones, so a screen cannot get
// a tab without a title.
const SCREENS = {
  aufnehmen: { tab: 'aufnehmen', title: 'Aufnehmen' },
  bibliothek: { tab: 'bibliothek', title: 'Bibliothek' },
  stapel: { tab: 'stapel', title: 'Stapel' },
  nutzung: { tab: 'nutzung', title: 'Nutzung' },
  folge: { tab: 'bibliothek', title: 'Folge' },
};

function parseHash() {
  // The param half is unread until Phase 5's #folge/<key>; the split is here
  // now so the router does not have to be rewritten around it later.
  const [screen, param] = location.hash.replace(/^#/, '').split('/');
  return SCREENS[screen] ? { screen, param: param || '' } : { screen: 'aufnehmen', param: '' };
}

/* A screen fetches when it is shown, not at page load: a library the user never
   opens should cost nothing, and the episode behind #folge/<key> is one request
   that a visitor to Aufnehmen has no use for. Filled in further down, once the
   two screens that need it are defined. */
const ON_SHOW = {};

function route() {
  const { screen, param } = parseHash();
  $$('[data-screen]').forEach((section) => {
    section.hidden = section.dataset.screen !== screen;
  });
  // [data-tab], not '.app-nav a': the header and the mobile tab bar are the same
  // navigation drawn twice, and both mark the current screen the same way.
  $$('[data-tab]').forEach((link) => {
    if (link.dataset.tab === SCREENS[screen].tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  // The only visible way back on a narrow screen, where the nav links are gone.
  $('#nav-back').hidden = screen !== 'folge';
  // Blobs decorate the Aufnehmen hero only.
  $$('.blob').forEach((blob) => { blob.hidden = screen !== 'aufnehmen'; });
  document.title = screen === 'aufnehmen'
    ? 'URL zu Podcast'
    : `URL zu Podcast — ${SCREENS[screen].title}`;
  // The mini-player's visibility depends on the route as well as on playback,
  // so navigating has to re-evaluate it too.
  updateMini();
  if (ON_SHOW[screen]) ON_SHOW[screen](param);
}

window.addEventListener('hashchange', route);

/* ---------- API ---------------------------------------------------------- */

const POLL_MS = 1000;
// While the job is parked waiting for a click, nothing server-side can change
// except the 30-minute timeout or another tab answering — so a dialog left open
// over lunch would otherwise buy 1,800 round trips, 1,800 rebuilds of a card
// nobody can see behind the modal, and 30 minutes of a Cloud Run instance kept
// awake for it.
const AWAIT_POLL_MS = 10000;
const JOB_KEY = 'url-zu-podcast:job';
// localStorage, not sessionStorage like the job id: a preference about what to
// be asked has to outlive the tab it was set in.
const THRESHOLD_KEY = 'url-zu-podcast:ask-above';
const OFFLINE = 'Server not reachable. Is it still running?';

// What ticking "Unter … nicht mehr fragen" stores. Below this the dialog stops
// appearing and the job is approved by itself.
const MUTE_BELOW = 0.25;

let currentJobId = null;
let pollTimer = null;

async function postJson(path, body) {
  let response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    // fetch only rejects when the request never reached the server, so this
    // is always "the server is down", never a rejected request.
    throw new Error(OFFLINE);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.detail || 'Request rejected.');
  return payload;
}

/* The read side. Returns null rather than throwing: every caller here draws an
   empty or "gone" state for a missing episode, and none of them wants a
   different branch for "the server is down" than for "no such record". */
async function getJson(path) {
  try {
    const response = await fetch(path);
    if (!response.ok) return null;
    return await response.json();
  } catch (err) {
    return null;
  }
}

async function deleteJson(path) {
  try {
    const response = await fetch(path, { method: 'DELETE' });
    return response.ok;
  } catch (err) {
    return false;
  }
}

/* ---------- German formatting -------------------------------------------- */

// One formatter, built once: constructing an Intl formatter costs far more
// than using one, and the running card formats a euro amount every second.
const EUR = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const euro = (n) => EUR.format(n);
const COUNT = new Intl.NumberFormat('de-DE');
const count = (n) => COUNT.format(n);

// The dialog states a length and a price in the same breath, and they have to
// describe the same episode — so this is the rate the quoted price implies,
// not the raw one. Written as the division rather than as 112.5 so that both
// Python names remain greppable from here. Mirrored like CONCURRENCY below.
const WORDS_PER_MINUTE = 135 / 1.2;   // pricing.WORDS_PER_MINUTE / ESTIMATE_MARGIN

/* A span rather than a single number, because it is an estimate and a single
   number reads as a promise. */
function estimatedMinutes(words) {
  const minutes = (words || 0) / WORDS_PER_MINUTE;
  const low = Math.max(1, Math.floor(minutes));
  return `${low}–${low + 1} Minuten`;
}

function duration(seconds) {
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m ? `${m} min ${s} s` : `${s} s`;
}

/* mm:ss, the player's and the library's clock. Hours roll into the minutes
   rather than adding a third field: nothing here can exceed 30 minutes. */
function clock(seconds) {
  const total = Math.max(0, Math.floor(seconds || 0));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}`
       + `:${String(total % 60).padStart(2, '0')}`;
}

/* "2 h 51 min" for the library summary; minutes alone below the hour. */
function hoursAndMinutes(seconds) {
  const minutes = Math.round((seconds || 0) / 60);
  const h = Math.floor(minutes / 60);
  return h ? `${h} h ${minutes % 60} min` : `${minutes} min`;
}

function megabytes(bytes) {
  return `${COUNT.format(Math.round((bytes || 0) / 1e6))} MB`;
}

// "heute", "gestern", then a real date — the shape 1f shows in its meta line.
const DAY = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long' });
const FULL_DAY = new Intl.DateTimeFormat('de-DE',
  { day: 'numeric', month: 'long', year: 'numeric' });

function daysAgo(created) {
  const then = new Date(created);
  if (Number.isNaN(then.getTime())) return null;
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((midnight(new Date()) - midnight(then)) / 86400000);
}

function shortDate(created) {
  const days = daysAgo(created);
  if (days === null) return '';
  if (days === 0) return 'heute';
  if (days === 1) return 'gestern';
  return DAY.format(new Date(created));
}

function longDate(created) {
  const then = new Date(created);
  return Number.isNaN(then.getTime()) ? '' : FULL_DAY.format(then);
}

/* ---------- playback ----------------------------------------------------- */

/* The one <audio> element is never moved. It stays where index.html puts it —
   outside every <section> and outside #job-slot — because every render replaces
   that slot's whole subtree, and an element carried in there is taken out of
   the document with it, which stops playback dead. */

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

/* `positions` is optional, and is how a caller that asks about many keys at once
   avoids re-reading and re-parsing the whole blob for each of them — the library
   does that for every row, several times a second. */
function positionOf(key, positions) {
  const seconds = (positions || readPositions())[key];
  return typeof seconds === 'number' ? seconds : 0;
}

function rememberPosition(key, seconds) {
  const positions = readPositions();
  positions[key] = seconds;
  try {
    localStorage.setItem(POSITIONS_KEY, JSON.stringify(positions));
  } catch { /* a full quota is not worth interrupting playback for */ }
}

function forgetPosition(key) {
  const positions = readPositions();
  delete positions[key];
  try {
    localStorage.setItem(POSITIONS_KEY, JSON.stringify(positions));
  } catch { /* see above */ }
}

// The offered rates and their German labels, exactly as 1d writes them.
const SPEEDS = [
  { rate: 1, label: '1,0×' },
  { rate: 1.25, label: '1,25×' },
  { rate: 1.5, label: '1,5×' },
  { rate: 2, label: '2,0×' },
];

function speed() {
  return Number(localStorage.getItem(SPEED_KEY)) || 1;
}

function setSpeed(rate) {
  localStorage.setItem(SPEED_KEY, String(rate));
  audio.playbackRate = rate;
}

/* Whether <audio> already holds this episode's current file. Anything else has
   to be fetched again, and the key alone cannot say so: an element that failed
   its last load will never play what it is holding, and "Neu synthetisieren"
   writes a new file under the same key. `created` is the field that moves. */
function alreadyLoaded(episode) {
  return nowPlaying.key === episode.key
      && !audio.error
      && Boolean(nowPlaying.episode)
      && nowPlaying.episode.created === episode.created;
}

/* Load an episode and start it, resuming where it was left. */
function startEpisode(episode) {
  $('#audio-error').hidden = true;
  playbar.hidden = true;
  if (!alreadyLoaded(episode)) {
    nowPlaying.key = episode.key;
    nowPlaying.episode = episode;
    audio.src = `/audio/${episode.key}`;
    // Said out loud, because the src string is unchanged when the file behind
    // it has just been re-bought: an element left holding the old media or the
    // old failure would otherwise keep both.
    audio.load();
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

/* Everything a screen needs to hand to <audio> without reaching for it. */
function togglePlay() {
  if (audio.paused) audio.play().catch(() => {});
  else audio.pause();
}

function seekTo(seconds) {
  if (!nowPlaying.key) return;
  audio.currentTime = Math.min(
    nowPlaying.episode ? nowPlaying.episode.duration : seconds,
    Math.max(0, seconds));
  emitPlaybackChange();
}

/* The deleted episode was the one playing. Nothing to resume and nothing to
   fetch, so the element is emptied rather than left pointing at a 404. */
function stopEpisode() {
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  nowPlaying.key = null;
  nowPlaying.episode = null;
  nowPlaying.playing = false;
  playbar.hidden = true;
  // The other half of describeToTheSystem: left alone, the lock screen goes on
  // naming an episode that no longer exists, with a play button that would call
  // play() on an empty element and do nothing.
  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.playbackState = 'none';
  }
  emitPlaybackChange();
}

audio.addEventListener('play', () => { nowPlaying.playing = true; emitPlaybackChange(); });
audio.addEventListener('pause', () => { nowPlaying.playing = false; emitPlaybackChange(); });
audio.addEventListener('ended', () => { nowPlaying.playing = false; emitPlaybackChange(); });
audio.addEventListener('loadedmetadata', emitPlaybackChange);

/* Every screen that draws playback state is told here; each one updates only
   what moved, because this fires several times a second. The resume point is
   written far more rarely than that — a write per frame for no gain. */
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

/* Without this a failed load is completely silent: the play button does
   nothing, and nothing says why. The likely cause is a file that is no longer
   there — which is the normal state of affairs on a Cloud Run instance that has
   been restarted. #playbar is only ever revealed for this: it holds the audio
   element, which is invisible without controls, and this one line. */
audio.addEventListener('error', () => {
  if (!audio.getAttribute('src')) return;   // emptied by stopEpisode, not broken
  const line = $('#audio-error');
  line.textContent = 'Die Folge lässt sich nicht laden. Vermutlich liegt die Datei '
                   + 'nicht mehr auf dem Server — ein neuer Lauf erzeugt sie wieder.';
  line.hidden = false;
  playbar.hidden = false;
});

/* ---------- the mini-player ---------------------------------------------- */

/* A third reader of `nowPlaying`, alongside the library's rows and the player
   screen — which is the reason that object exists rather than the player owning
   what is playing. Below 720px only; app.css keeps it off wider screens, where
   the nav is visible and the player is one click away.

   Updated in place like the other two: this runs on every playback notification,
   several times a second, and rebuilding would make the pill flicker and could
   interrupt a tap. */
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
  const title = $('#mini-title');
  title.textContent = episode.title || episode.host || 'Ohne Titel';
  // The keyboard's way to the player; the pill's own click handler is the
  // pointer's. Both land on the same screen.
  title.href = `#folge/${nowPlaying.key}`;
  $('#mini-toggle').textContent = nowPlaying.playing ? '⏸' : '▶';
  const total = episode.duration || audio.duration || 0;
  const fraction = total ? Math.min(1, audio.currentTime / total) : 0;
  $('#mini-fill').style.width = `${Math.round(fraction * 100)}%`;
  $('#mini-time').textContent = clock(audio.currentTime);
}

$('#mini-toggle').addEventListener('click', (event) => {
  // Without this the tap also reaches the pill and navigates away from wherever
  // the user is, which is the opposite of what a pause button should do.
  event.stopPropagation();
  togglePlay();
});

mini.addEventListener('click', () => {
  if (nowPlaying.key) location.hash = `#folge/${nowPlaying.key}`;
});

/* ---------- form state --------------------------------------------------- */

function setBusy(busy) {
  $('#start').disabled = busy;
  $('#url').disabled = busy;
  $('#prefs').disabled = busy;
  // A sheet left open over a running job would offer three controls that are
  // disabled inside it and change nothing about the job already in flight.
  if (busy) closePrefs();
  $$('#voice input, #language input, #persona input').forEach((radio) => { radio.disabled = busy; });
}

function showFormError(message) {
  const line = $('#voice-error');
  line.textContent = message || '';
  line.hidden = !message;
}

function resetUrl() {
  const box = $('#url');
  box.value = '';
  box.classList.remove('is-error');
  box.focus();
}

/* ---------- 4a: Voreinstellungen ----------------------------------------- */

/* The three radios kept their ids, names and values when they moved into the
   sheet, so nothing else in this file learned about any of this: start(), the
   error card's retry and the player's "Neu synthetisieren" all still read
   `#voice input:checked` and friends. All this section does is state the values
   on the page, remember them, and open and close the panel. */

const prefsSheet = $('#prefs-sheet');
const PREFS_KEY = 'url-zu-podcast:prefs';
const PREFS_FIELDS = ['voice', 'language', 'persona'];

function currentPrefs() {
  const chosen = {};
  for (const field of PREFS_FIELDS) {
    const radio = $(`#${field} input:checked`);
    if (radio) chosen[field] = radio.value;
  }
  return chosen;
}

/* Stored on every change rather than when "Fertig" is pressed. The panel has no
   Save — a value that only survived if you closed the sheet the approved way
   would be worse than not remembering it at all. */
function rememberPrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(currentPrefs()));
  } catch { /* a full quota is not worth interrupting the form for */ }
}

/* Compared against the radios rather than used to build a selector: this value
   comes out of localStorage, and a stored string with a quote in it would throw
   from querySelector rather than simply not matching. A value the app no longer
   offers is ignored, which leaves the group's default checked — never nothing,
   because start() would then read `null.value`. */
function restorePrefs() {
  let stored;
  try {
    stored = JSON.parse(localStorage.getItem(PREFS_KEY)) || {};
  } catch {
    stored = {};
  }
  for (const field of PREFS_FIELDS) {
    const wanted = stored[field];
    if (!wanted) continue;
    for (const radio of $$(`#${field} input`)) {
      if (radio.value === wanted) { radio.checked = true; break; }
    }
  }
}

/* The line is the only affordance on the page, so it has to be exactly what
   Start would use. Built from the same two tables the library filters and the
   cost dialog read, so one label cannot come out different in three places. */
function drawPrefsLine() {
  const { voice, language, persona } = currentPrefs();
  $('#prefs-line').textContent =
    [voice, languageTag(language).name, personaLabel(persona)].filter(Boolean).join(' · ');
}

/* The other side of the approval dialog's "nicht mehr fragen" box. Read from
   localStorage each time the sheet opens rather than remembered here, because
   the dialog writes the same value and the two must not drift apart. */
const askAlways = $('#ask-always');

function drawAskLine() {
  $('#ask-threshold').textContent = euro(MUTE_BELOW);
  askAlways.checked = askAbove() === 0;
}

askAlways.addEventListener('change', () => {
  if (askAlways.checked) localStorage.removeItem(THRESHOLD_KEY);
  else localStorage.setItem(THRESHOLD_KEY, String(MUTE_BELOW));
});

function openPrefs() {
  prefsSheet.hidden = false;
  drawAskLine();
  $('#prefs').setAttribute('aria-expanded', 'true');
  // The chosen option of the first field, not "Fertig": the fields are what the
  // sheet is for. The design system draws the ring only for :focus-visible, so a
  // mouse-opened sheet gets no outline and a keyboard-opened one does.
  const first = $('#prefs-panel input:checked') || $('#prefs-panel input');
  if (first) first.focus();
}

function closePrefs() {
  if (prefsSheet.hidden) return;
  prefsSheet.hidden = true;
  const line = $('#prefs');
  line.setAttribute('aria-expanded', 'false');
  // Back to what opened it, so a keyboard is not dropped at the top of the page.
  // Not while it is disabled, though — setBusy closes the sheet on the way into
  // a job, and focusing a disabled button silently moves focus to <body>.
  if (!line.disabled) line.focus();
}

$('#prefs').addEventListener('click', openPrefs);
$('#prefs-done').addEventListener('click', closePrefs);

/* Only a hit on the scrim itself. The sheet is nested inside it, so anything
   inside the sheet has a deeper target and must not close it. */
prefsSheet.addEventListener('click', (event) => {
  if (event.target === prefsSheet) closePrefs();
});

/* Applied immediately, as the design asks: there is no Save, so the line and the
   stored value both follow the radio straight away. */
$('#prefs-panel').addEventListener('change', () => {
  rememberPrefs();
  drawPrefsLine();
});

trapFocus(prefsSheet);

/* Escape, on the document for the same reason as the other two overlays: it has
   to work wherever focus happens to be. */
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !prefsSheet.hidden) closePrefs();
});

/* The job card is rebuilt from scratch on every poll, so it cannot itself be
   the live region — a screen reader would re-read the whole card each second.
   This one-line summary is, and it only changes when the wording does. */
function announce(message) {
  const line = $('#job-status');
  if (line.textContent !== message) line.textContent = message;
}

/* ---------- starting a job ----------------------------------------------- */

/* Every argument is omitted for the Start button, which reads the form. An
   error card passes the failed job's own url, voice and language instead: the
   form is not the source of truth for a retry, since it may have been changed
   since, and a resumed job must be the article whose paid-for chunks are in the
   cache — those are keyed by voice and language too.

   `force` is the player's "Neu synthetisieren": buy the speech again for an
   episode that is already stored. One function rather than a second copy of
   this sequence, so that how a rejected job is reported cannot come to depend
   on which button started it. */
async function start(url, voice, language, persona, force = false) {
  const box = $('#url');
  if (url === undefined) url = box.value.trim();
  if (voice === undefined) voice = $('#voice input:checked').value;
  if (language === undefined) language = $('#language input:checked').value;
  if (persona === undefined) persona = $('#persona input:checked').value;
  if (!url) { box.focus(); return; }
  // So the field never disagrees with what is actually being worked on.
  box.value = url;

  showFormError('');
  box.classList.remove('is-error');
  // Asked before anything is started: offline the request cannot succeed, and
  // saying so here beats a job card that exists only to report a failure.
  if (navigator.onLine === false) {
    showFormError('Keine Internetverbindung.');
    box.classList.add('is-error');
    return;
  }
  setBusy(true);
  renderJob({ state: 'pending', progress: 0 });

  let payload;
  try {
    payload = await postJson('/process', { url, voice, language, persona, force });
  } catch (err) {
    setBusy(false);
    clearCard();
    if (err.message === OFFLINE) {
      // A dead server is not the form's fault; it gets the error card.
      renderJob({ state: 'error', error: OFFLINE, error_kind: 'offline', progress: 0 });
      return;
    }
    // A 400 from /process is a validation problem with the form, not a job
    // failure — it gets the inline line, not the error card.
    $('#url').classList.add('is-error');
    showFormError(err.message);
    return;
  }

  attach(payload.job_id);
}

/* Re-arm the poll only when the cadence actually changes, so the common case —
   every poll of a running job — does not tear down and rebuild the timer. */
let pollEvery = POLL_MS;

function setPollRate(ms) {
  if (pollTimer !== null && pollEvery === ms) return;
  pollEvery = ms;
  clearInterval(pollTimer);
  pollTimer = setInterval(poll, ms);
}

function attach(jobId) {
  currentJobId = jobId;
  sessionStorage.setItem(JOB_KEY, jobId);
  setPollRate(POLL_MS);
  poll();
}

/* Stop following the job and hand the form back. No caller ever wants one
   without the other. */
function release() {
  clearInterval(pollTimer);
  pollTimer = null;
  currentJobId = null;
  sessionStorage.removeItem(JOB_KEY);
  setBusy(false);
  // Nothing left to answer. A job that vanished — a restarted server — must not
  // leave a dialog on screen asking about it.
  closeApproval();
}

async function poll() {
  // Held for the whole call rather than read again after each await: the
  // interval keeps firing while a slow request is in flight, so two polls of
  // the same job can overtake each other, and the one that arrives after the
  // job has been let go must not draw a card nothing will ever update or arm a
  // timer nothing will ever stop.
  const jobId = currentJobId;
  if (!jobId) return;
  let job;
  try {
    const response = await fetch(`/status/${jobId}`);
    if (jobId !== currentJobId) return;
    if (response.status === 404) {
      // The server restarted, or this job predates it: the jobs it was holding
      // went with it. The run cannot be followed any further — but it may well
      // have finished first, so the card says what happened instead of simply
      // disappearing along with it.
      release();
      renderJob({
        state: 'error', error_kind: 'gone', progress: 0,
        error: 'The server does not know this job.',
      });
      return;
    }
    if (!response.ok) {
      // Anything else non-OK is a fault on the server's side, not a missing
      // job. Without this the body below would parse as a snapshot with no
      // `state`, renderJob would fall through to the running card, and the
      // poll would never stop — a spinner with no way out but a reload.
      release();
      renderJob({
        state: 'error', error_kind: 'server', progress: 0,
        error: `Server error ${response.status}.`,
      });
      return;
    }
    job = await response.json();
    if (jobId !== currentJobId) return;
  } catch (err) {
    if (jobId !== currentJobId) return;
    // The request never reached the server. The job may well run on and finish
    // there — the card says to look in the library — but this page stops
    // following it rather than keeping a handle nothing on screen can use.
    release();
    renderJob({ state: 'error', error: OFFLINE, error_kind: 'offline', progress: 0 });
    return;
  }

  // Parked jobs are polled lazily; an answered one has to be followed closely
  // again, because the next thing to happen is the synthesis starting.
  setPollRate(job.state === 'awaiting' ? AWAIT_POLL_MS : POLL_MS);

  reconcile(job);
  renderJob(job);
  renderArticle(job);

  // `cancelled` too: it is an end state, and polling it forever would keep the
  // deployed instance awake for nothing.
  if (job.state === 'done' || job.state === 'error' || job.state === 'cancelled') {
    release();
  }
}

/* A job survives a reload server-side; reattach instead of losing it. */
function restoreJob() {
  const saved = sessionStorage.getItem(JOB_KEY);
  if (!saved) return;
  setBusy(true);
  // The card the first poll replaces a moment later, so the page never comes
  // back with the form disabled and nothing on screen saying why.
  renderJob({ state: 'pending', progress: 0 });
  attach(saved);
}

/* ---------- approving the spend ------------------------------------------ */

/* The backend always stops after the fetch when asked to, because the amount is
   only known once the narration exists — so the decision about whether to *show*
   the dialog is made here, where the user's preference lives. Below the stored
   threshold the job is approved without anything appearing on screen. */

function askAbove() {
  const stored = Number(localStorage.getItem(THRESHOLD_KEY));
  // Absent, empty or nonsense: always ask. Never the other way round.
  return Number.isFinite(stored) && stored > 0 ? stored : 0;
}

// One answer per job. Guards a double click, and the auto-approve below the
// threshold, which would otherwise fire again on every poll.
let answeredJobId = null;

function openApproval(job) {
  // Already on screen, or already answered: the poll runs once a second and
  // would otherwise rebuild the dialog under the user and throw focus back to
  // the button each time.
  if (!approval.hidden) return;
  if (currentJobId !== null && answeredJobId === currentJobId) return;

  $('#approve-title').textContent = `Rund ${euro(job.synthesis_eur)} synthetisieren?`;
  $('#approve-lede').textContent =
    `${count(job.chars)} Zeichen, geschätzt ${estimatedMinutes(job.words)} Audio. `
    + 'Der Text ist schon abgerufen und kostet nichts mehr; '
    + 'bezahlt wird nur die Stimme.';
  // The style is named here too: it is the setting that decides how much audio
  // this amount is buying, and the dialog is the last point before it is spent.
  $('#approve-voice').textContent =
    `Sprachsynthese, ${job.voice} · ${personaLabel(personaOf(job))}`;
  $('#approve-amount').textContent = euro(job.synthesis_eur);
  $('#approve-threshold').textContent = euro(MUTE_BELOW);
  $('#approve-mute').checked = false;

  approval.hidden = false;
  $('#approve-go').focus();
}

function closeApproval() {
  // Guarded: renderJob reaches here on every poll of every job that is not
  // waiting, which is nearly all of them.
  if (!approval.hidden) approval.hidden = true;
}

/* Both buttons and Escape come through here. The card is not changed
   optimistically — the next poll renders whatever actually happened, which for
   a decline is the cancelled card and for an approval is the running one. */
async function answer(proceed) {
  const jobId = currentJobId;
  if (jobId !== null && answeredJobId === jobId) return;
  answeredJobId = jobId;
  // The box applies to either answer: it says what you want to be asked in
  // future, not what you decided about this article.
  if ($('#approve-mute').checked) {
    localStorage.setItem(THRESHOLD_KEY, String(MUTE_BELOW));
  }
  closeApproval();
  if (!jobId) return;
  // Back to once a second: the card behind the dialog is about to change, and
  // waiting up to ten seconds for it would read as a click that did nothing.
  setPollRate(POLL_MS);
  try {
    await postJson(`/confirm/${jobId}`, { proceed });
  } catch {
    // Either the job moved on by itself — it timed out, or another tab answered
    // first — or the answer never left the browser. The poll says which.
  }
}

/* What a fresh snapshot means for the dialog. Called by poll() before the card
   is drawn, and the only place that decides to spend without being clicked. */
function reconcile(job) {
  if (job.state !== 'awaiting') {
    // The question is settled, whether it was ever asked or not; a dialog left
    // on screen would be asking about a job that has moved on.
    closeApproval();
    return;
  }
  // Below the line the user drew: approve it and say nothing.
  if (job.synthesis_eur < askAbove()) answer(true);
  else openApproval(job);
}

$('#approve-go').addEventListener('click', () => answer(true));
$('#approve-cancel').addEventListener('click', () => answer(false));

/* Escape cancels. On the document rather than on the dialog, because Escape has
   to work wherever focus happens to be — including on nothing at all, which is
   where it lands if the user clicks the backdrop. */
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !approval.hidden) answer(false);
});

/* Tab stays inside: a modal that lets focus wander behind it is a modal in
   appearance only. One function rather than one copy per dialog, so that a
   dialog added later cannot quietly ship without it. */
function trapFocus(dialog) {
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab') return;
    const stops = Array.from(dialog.querySelectorAll('input, button'));
    if (!stops.length) return;
    const edge = event.shiftKey ? stops[0] : stops[stops.length - 1];
    if (document.activeElement === edge) {
      (event.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
      event.preventDefault();
    }
  });
}

trapFocus(approval);

/* ---------- the narration preview ---------------------------------------- */

/* The narration arrives before the audio does — has_text turns true at the end
   of step A — so the preview shows during synthesis rather than waiting for
   "done".
   /status carries `has_text`, not the narration itself, so the text is fetched
   once from /text/<id> and kept here. It cannot change afterwards, and 16 KB of
   German prose has no business riding along on a once-a-second poll.
   `articleJobId` is set before the request goes out rather than after it comes
   back: that is what stops a slow /text and a one-second poll from stacking up
   half a dozen identical requests. */
let articleJobId = null;
let shownText = null;

async function renderArticle(job) {
  const box = $('#article');
  // Before its own narration arrives, a job must not leave the previous one's
  // sitting under its card.
  if (!job.has_text) { box.hidden = true; return; }
  if (articleJobId === currentJobId) return;
  const jobId = currentJobId;
  articleJobId = jobId;

  let text = null;
  try {
    const response = await fetch(`/text/${jobId}`);
    // Not ok, or a job whose narration has not landed after all: leave the
    // request unclaimed so the next poll asks again. poll() owns the error
    // card; a missing preview is not worth one of its own.
    if (response.ok) text = (await response.json()).text;
  } catch (err) {
    text = null;
  }
  // The user may have started something else while this was in flight; that
  // newer job's preview must not be overwritten by this one.
  if (articleJobId !== jobId) return;
  if (!text) { articleJobId = null; return; }

  // Two runs of the same article produce the same narration, so this still
  // earns its place: nothing changed, nothing gets touched.
  if (text === shownText && !box.hidden) return;
  shownText = text;
  $('#article-title').textContent = job.title || '';
  $('#article-host').textContent = job.host || '';
  // First paragraph only — the full transcript belongs to the player.
  $('#article-text').textContent = text.split(/\n\s*\n/)[0] || '';
  box.hidden = false;
}

/* ---------- the job card ------------------------------------------------- */

const CONCURRENCY = 8;   // config.TTS_CONCURRENCY — eight chunks at a time

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function bar(fraction) {
  // Clamped once and used for both: the drawn width and the announced value
  // must not be able to disagree, and aria-valuenow has to stay inside the
  // min/max declared below.
  const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  const track = el('div', 'bar');
  const fill = el('i');
  fill.setAttribute('aria-hidden', 'true');
  fill.style.width = `${percent}%`;
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.setAttribute('aria-valuenow', String(percent));
  track.append(fill);
  return track;
}

/* /status reports how many chunks are finished, not per-chunk state. The next
   CONCURRENCY after them really are the ones in flight, so derive it. */
function chunkStrip(done, total) {
  const strip = el('div', 'chunks');
  strip.setAttribute('aria-hidden', 'true');   // the counts are already in text
  for (let i = 0; i < total; i += 1) {
    const pill = el('i');
    if (i < done) pill.classList.add('is-done');
    else if (i < done + CONCURRENCY) pill.classList.add('is-running');
    strip.append(pill);
  }
  return strip;
}

/* Every card's header: a tag, an optional status line, an optional
   right-aligned meta line. Written once instead of three times. */
function jobHead(tagClass, tagText, line, meta) {
  const head = el('div', 'job-head');
  head.append(el('span', `tag ${tagClass}`, tagText));
  if (line) head.append(el('span', null, line));
  if (meta) head.append(el('span', 'job-meta', meta));
  return head;
}

/* Written once: two cards state the same fact about the same job, and a reword
   that reached only one of them would have the app saying different things
   about the cache depending on which card you were looking at. */
function fetchLine(job) {
  return `Abruf abgeschlossen · ${job.text_from_cache ? 'Text aus Cache' : 'Text neu erzeugt'}`;
}

/* The failed or declined job's OWN article, not whatever the box holds now —
   the form may have moved on, and the paid-for chunks in the cache are keyed by
   voice, language and persona as well as url. Written once because getting it
   wrong in one of the two cards silently re-buys every chunk.
   The four strings are pulled out rather than captured with the snapshot, so
   the handler outlives only them and not the whole payload. */
function restartHandler(job) {
  const { url, voice, language, persona } = job;
  // Never `force`: a retry here must not be able to buy an episode a second
  // time, and the backend skips the "already stored" check for a forced run. So
  // retrying a failed re-synthesis hands back the stored episode instead of
  // resuming — "Neu synthetisieren" in the player is the way to buy a new take.
  return () => start(url || undefined, voice || undefined, language || undefined,
                     persona || undefined);
}

function eta(job) {
  if (!job.chunks_done || !job.chunks_total) return '';
  const perChunk = job.elapsed / job.chunks_done;
  const left = perChunk * (job.chunks_total - job.chunks_done);
  return left > 1 ? `noch ca. ${duration(left)}` : '';
}

/* The backend's `stage` strings are English; the card is German. Everything
   needed to phrase it is already in the payload, which is why /status reports
   chunk counts rather than only a sentence. */
function stageLine(job) {
  if (!job.has_text) return 'Artikel wird abgerufen';
  if (!job.chunks_total) return 'Synthese wird vorbereitet';
  if (job.chunks_done < job.chunks_total) {
    return `Synthese, Chunk ${Math.max(1, job.chunks_done)} von ${job.chunks_total}`;
  }
  return 'Audio wird kodiert';
}

/* The backend synthesizes one article at a time, and a second one waits at the
   gate. It reports itself as `running` throughout — a job that looked stopped
   would invite a second click — and says outright that it is waiting, which is
   the one thing the card cannot work out for itself: the gate sits after the
   fetch, so a queued job has narration, a clock and a progress bar exactly like
   a working one. The backend also spells it out in `stage`, but the card does
   not read `stage`: it is English, and matching on it is how a reworded string
   silently turns this card back into a lie. */
function isQueued(job) {
  return job.state === 'running' && job.queued === true;
}

function renderRunning(job) {
  const card = el('div', 'card job');
  const queued = isQueued(job);
  const line = queued ? 'Ein anderer Artikel läuft noch' : stageLine(job);

  card.append(queued
    ? jobHead('tag-neutral', 'Wartet', line, '')
    : jobHead('tag-accent', 'Läuft', line, eta(job)));

  card.append(bar(job.progress || 0));

  if (job.chunks_total) {
    card.append(chunkStrip(job.chunks_done, job.chunks_total));
  }

  const foot = el('div', 'job-foot');
  if (queued) {
    // No timer and no estimate: both would sit at zero for as long as the wait
    // lasts and read as a stuck job rather than a waiting one.
    foot.append(el('span', null,
      'Startet von selbst, sobald der laufende Artikel fertig ist'));
  } else {
    foot.append(el('span', null, job.has_text ? fetchLine(job) : 'Abruf läuft'));
    // CONCURRENCY, written out: the strip above marks that many pills as in
    // flight, and the two have to be the same number.
    foot.append(el('span', null, 'Acht Chunks gleichzeitig'));
    if (job.cost_eur) foot.append(el('span', null, `geschätzt ${euro(job.cost_eur)}`));
  }
  card.append(foot);

  announce(line);
  return card;
}

/* The card behind the dialog, and the one left standing if the dialog is
   suppressed for a small amount. Nothing has been bought yet. */
function renderAwaiting(job) {
  const card = el('div', 'card job');
  card.append(jobHead('tag-neutral', 'Freigabe', 'Wartet auf deine Freigabe',
    `Sprachsynthese ${euro(job.synthesis_eur)}`));
  card.append(bar(job.progress || 0));

  const foot = el('div', 'job-foot');
  foot.append(el('span', null, fetchLine(job)));
  foot.append(el('span', null, `${count(job.chars)} Zeichen`));
  card.append(foot);

  announce('Freigabe nötig, bevor die Synthese startet.');
  return card;
}

/* Not an error card: nothing went wrong, the spend was simply not approved.
   The narration stays in the cache, which is why starting the same article
   again costs nothing for the text. */
function renderCancelled(job) {
  const card = el('div', 'card job');
  card.append(jobHead('tag-neutral', 'Abgebrochen',
    'Es wurde keine Sprachsynthese gekauft', ''));
  card.append(el('p', 'job-hint',
    'Der abgerufene Text bleibt im Cache. Dieselbe URL noch einmal zu starten '
    + 'kostet nichts für den Text — nur die Stimme wäre neu.'));

  const actions = el('div', 'row');
  const again = el('button', 'btn btn-primary', 'Doch synthetisieren');
  again.addEventListener('click', restartHandler(job));
  actions.append(again);
  const fresh = el('button', 'btn btn-ghost', 'Andere URL');
  fresh.addEventListener('click', () => { clearJob(); resetUrl(); });
  actions.append(fresh);
  card.append(actions);

  announce('Abgebrochen. Es wurde keine Sprachsynthese bezahlt.');
  return card;
}

/* A state this page has no card for. It says so, rather than falling through to
   the running card: a confident "Läuft" for something the page cannot interpret
   sends you waiting on a job that may not be going anywhere. */
function renderUnknown(job) {
  const state = String(job.state);
  const card = el('div', 'card job');
  card.append(jobHead('tag-neutral', 'Unklarer Zustand', `Der Server meldet „${state}“.`, ''));
  card.append(el('p', 'job-hint',
    'Diese Seite kennt diesen Zustand nicht. Wahrscheinlich ist der Server neuer als '
    + 'die geladene Seite — ein Neuladen der Seite holt die passende Version.'));
  announce(`Unklarer Zustand: ${state}.`);
  return card;
}

/* Cards only. Nothing here decides anything, spends anything or opens a dialog
   — see reconcile(), which poll() runs first. Rendering has to stay something
   that can be done twice with the same snapshot and mean the same thing. */
function renderJob(job) {
  const slot = $('#job-slot');
  if (!job || job.state === 'idle') { slot.replaceChildren(); announce(''); return; }
  if (job.state === 'done') { slot.replaceChildren(renderDone(job)); return; }
  if (job.state === 'error') { slot.replaceChildren(renderError(job)); return; }
  if (job.state === 'cancelled') { slot.replaceChildren(renderCancelled(job)); return; }
  if (job.state === 'awaiting') { slot.replaceChildren(renderAwaiting(job)); return; }
  // Explicit, not a fallthrough: every other state gets an honest card.
  if (job.state === 'running' || job.state === 'pending') {
    slot.replaceChildren(renderRunning(job));
    return;
  }
  slot.replaceChildren(renderUnknown(job));
}

/* ---------- done -------------------------------------------------------- */

// A stable decorative shape: real peaks are in the episode record and belong
// to Phase 5's player. Seeded from the audio id so it does not jitter as the
// card re-renders.
function decorativeWave(seed) {
  const wave = el('div', 'wf');
  wave.setAttribute('aria-hidden', 'true');
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) h = (h * 31 + seed.charCodeAt(i)) | 0;
  for (let i = 0; i < 32; i += 1) {
    h = (h * 1103515245 + 12345) & 0x7fffffff;
    const pill = el('i');
    pill.style.height = `${10 + (h % 25)}px`;
    wave.append(pill);
  }
  return wave;
}

/* Take the card down. clearJob() also drops the narration preview, which is
   right when the user is starting over and wrong when a job merely vanished. */
function clearCard() {
  $('#job-slot').replaceChildren();
  announce('');
}

function clearJob() {
  clearCard();
  sessionStorage.removeItem(JOB_KEY);
  $('#article').hidden = true;
  articleJobId = null;
  shownText = null;
}

function renderDone(job) {
  // Pulled out of the payload so the handlers below capture two short strings
  // rather than the whole snapshot.
  const audioId = job.audio_id;
  const title = job.title;
  const card = el('div', 'card job is-done');

  card.append(jobHead('tag-accent-2', 'Fertig',
    job.chunks_total
      ? `${job.chunks_total} von ${job.chunks_total} Chunks synthetisiert`
      : 'Folge liegt bereit',
    `in ${duration(job.elapsed)} · ${euro(job.cost_eur)}`));

  card.append(bar(1));
  card.append(decorativeWave(audioId || 'x'));

  const actions = el('div', 'row');
  // 3a: "Anhören" goes to the player, which is where the waveform, the chapters
  // and the transcript are. Starting the audio before navigating means the tap
  // that started it is the one the browser sees, which is what keeps autoplay
  // allowed on a phone.
  const listen = el('button', 'btn btn-primary', 'Anhören');
  listen.addEventListener('click', async () => {
    const episode = await getJson(`/episodes/${audioId}`);
    if (episode) { startEpisode(episode); showRecord(episode); }
    location.hash = `#folge/${audioId}`;
  });
  actions.append(listen);

  // "MP3 laden", not the canvas's "WAV laden": /audio serves audio/mpeg since
  // the encode step landed, and a button may not name a format it does not
  // hand you.
  const download = el('a', 'btn btn-secondary', 'MP3 laden');
  download.href = `/audio/${audioId}`;
  download.setAttribute('download', `${title || 'folge'}.mp3`);
  actions.append(download);

  const fresh = el('button', 'btn btn-ghost', 'Neue URL');
  fresh.addEventListener('click', () => { clearJob(); resetUrl(); });
  actions.append(fresh);

  actions.append(el('span', 'job-meta', 'In der Bibliothek gespeichert'));
  card.append(actions);

  announce('Fertig. Die Folge kann abgespielt werden.');
  return card;
}

/* ---------- error ------------------------------------------------------- */

// One card, one variant per failure, keyed on error_kind — never on the
// English message text. Everything that differs between them lives here as
// data rather than as branches in the renderer: `blamesUrl` marks the field
// red, `clearsUrl` empties it, `copy` adds the clipboard button. See 3b.
//
// The first five kinds come from backend/errors.py via jobs._ERROR_KINDS. The
// last three are the frontend's own, because in none of them did the server
// name a kind: `offline` never reached it, `gone` reached a server that no
// longer knows the job, and `server` got a status instead of a snapshot.
const ERRORS = {
  retrieval: {
    tag: 'Abruf fehlgeschlagen',
    hint: 'Die Seite lässt den Abruf nicht zu. Es wird kein Ersatztext erzeugt — '
        + 'lieber keine Folge als eine erfundene.',
    dismiss: 'Andere URL',
    blamesUrl: true,
    clearsUrl: true,
    meta: (job) => `nach ${duration(job.elapsed)} abgebrochen · keine Kosten`,
  },
  auth: { tag: 'Anmeldung abgelaufen', hint: '', copy: true, dismiss: '' },
  // Deliberately no `copy`: there is no command to copy. A missing IAM role or
  // a disabled API is a configuration problem, so retrying changes nothing
  // until someone has fixed it on the server.
  permission: {
    tag: 'Keine Berechtigung',
    hint: 'Dem Server fehlt eine Berechtigung für diese Google-API. Das ist eine '
        + 'Einstellung am Dienst, kein vorübergehender Fehler — ein neuer '
        + 'Versuch ändert daran nichts.',
    dismiss: 'Verwerfen',
  },
  // noRetry: the same article is the same length, so a retry would fail
  // identically. The only way on is a different one.
  // The limit itself is not named here — /status carries it, so the card states
  // the server's actual policy rather than a copy of it that can go stale.
  too_long: {
    tag: 'Artikel zu lang',
    hint: 'Länger passt nicht in den Speicher des Servers. Der Abruf ist '
        + 'bezahlt, die Stimme nicht.',
    dismiss: 'Andere URL',
    blamesUrl: true,
    clearsUrl: true,
    noRetry: true,
    // How long this one would run to, against how long is allowed — both
    // decided by the server and handed over in the snapshot. Rounded up, not to
    // nearest: an article refused by a hair would otherwise read "bis zu 30
    // Minuten · Grenze 30 Minuten" and look wrongly refused.
    meta: (job) => `bis zu ${Math.ceil(job.longest_seconds / 60)} Minuten · `
                 + `Grenze ${Math.round(job.ceiling_seconds / 60)} Minuten`,
  },
  synthesis: {
    tag: 'Synthese fehlgeschlagen',
    hint: 'Fertige Chunks bleiben im Cache. Ein neuer Lauf überspringt sie.',
    dismiss: 'Verwerfen',
    // Only once some chunks are paid for. Scaled, because job.cost_eur is the
    // estimate for the whole episode and only the finished chunks were bought.
    meta: (job) => (job.chunks_done > 0
      ? `bei Chunk ${job.chunks_done + 1} von ${job.chunks_total} · `
        + `${euro(job.cost_eur * job.chunks_done / job.chunks_total)} bereits verbraucht`
      : ''),
  },
  // A dropped network and a server that is simply not running both arrive here,
  // and so does a Start that never left the browser, so the wording has to hold
  // with a job behind it and without one. It promises no reconnection: this
  // page lets a job go on the first failed poll and does not come back to it.
  offline: {
    tag: 'Server nicht erreichbar',
    hint: 'Keine Verbindung zum Server. Ein Auftrag, der dort noch lief, läuft '
        + 'weiter und wird weiter bezahlt — diese Seite verfolgt ihn aber nicht '
        + 'mehr. Schau nachher in der Bibliothek nach, sonst dieselbe URL noch '
        + 'einmal starten: fertige Chunks bleiben im Cache.',
    dismiss: 'Verwerfen',
  },
  // Not a failed job: the server simply no longer knows this one, which is what
  // a restart looks like from here. noRetry, because this snapshot is the
  // page's own and carries no url, voice, language or persona — the button
  // could only fall back to the form, which after a reload is empty. The hint
  // says what to do instead, since starting the article again really is cheap.
  gone: {
    tag: 'Auftrag nicht mehr bekannt',
    hint: 'Der Server wurde neu gestartet und verfolgt diesen Lauf nicht mehr. '
        + 'Schau in der Bibliothek nach — wenn die Folge noch fertig geworden '
        + 'ist, liegt sie dort. Sonst dieselbe URL noch einmal starten: fertige '
        + 'Chunks bleiben im Cache und werden übersprungen.',
    dismiss: 'Verwerfen',
    noRetry: true,
  },
  server: {
    tag: 'Server-Fehler',
    hint: 'Der Server hat mit einem Fehler geantwortet statt mit dem Stand des '
        + 'Auftrags. Ein Lauf, der schon begonnen hat, läuft dort weiter — '
        + 'diese Seite verfolgt ihn aber nicht mehr. Schau in der Bibliothek '
        + 'nach; bleibt es dabei, steht die Ursache im Log des Servers.',
    dismiss: 'Verwerfen',
  },
};

function renderError(job) {
  const kind = ERRORS[job.error_kind] ? job.error_kind : 'synthesis';
  const spec = ERRORS[kind];
  const resuming = kind === 'synthesis' && job.chunks_done > 0;
  const message = job.error || 'Something went wrong.';
  const card = el('div', 'card job is-error');

  card.append(jobHead('tag-error', spec.tag, '', spec.meta ? spec.meta(job) : ''));

  // Verbatim from backend/errors.py, in English. Do not translate.
  card.append(el('p', null, message));
  if (spec.hint) card.append(el('p', 'job-hint', spec.hint));

  const actions = el('div', 'row');
  if (spec.copy) {
    const command = (message.match(/gcloud .*/) || [''])[0];
    const copy = el('button', 'btn btn-secondary', 'Befehl kopieren');
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(command);
        copy.textContent = 'Kopiert';
      } catch { copy.textContent = command; }
    });
    actions.append(copy);
  }

  // Resuming really is what a re-run does — the chunk cache skips everything
  // already paid for — so the canvas's wording is honest, and it is the
  // primary action only when there is progress to preserve.
  if (!spec.noRetry) {
    const retry = el('button',
      resuming ? 'btn btn-primary' : `btn btn-${spec.copy ? 'ghost' : 'secondary'}`,
      resuming ? `Ab Chunk ${job.chunks_done + 1} fortsetzen` : 'Erneut versuchen');
    // `offline` and `server` cards have no job behind them, so restartHandler
    // falls back to the box for them — and starts unforced, because the job
    // this page lost sight of may still be running and paying for itself.
    retry.addEventListener('click', restartHandler(job));
    actions.append(retry);
  }

  if (spec.dismiss) {
    // Promoted when there is no retry beside it: a card whose only action is a
    // ghost button reads as having no way forward.
    const other = el('button',
      `btn btn-${spec.noRetry ? 'primary' : 'ghost'}`, spec.dismiss);
    other.addEventListener('click', () => {
      clearJob();
      if (spec.clearsUrl) resetUrl();
    });
    actions.append(other);
  }

  card.append(actions);
  // Only when the URL is what failed. Expired credentials and a dead server
  // are not the field's fault, and marking it red would send you editing a
  // URL that is fine.
  if (spec.blamesUrl) $('#url').classList.add('is-error');
  announce(`${spec.tag}. ${message}`);
  return card;
}

/* ---------- the library (1f, empty 3d) ----------------------------------- */

// How a language is named and coloured, in one table, so the library row and
// the player's tag row cannot disagree. 1f draws German as accent-2 and English
// as accent; French has no canvas, so it takes the neutral tag.
const LANGUAGE_TAGS = {
  de: { name: 'Deutsch', tag: 'tag-accent-2' },
  en: { name: 'English', tag: 'tag-accent' },
  fr: { name: 'Français', tag: 'tag-neutral' },
};

function languageTag(code) {
  return LANGUAGE_TAGS[code] || { name: code || '', tag: 'tag-neutral' };
}

/* The narration style's German label, in one table for the same reason. An
   empty value is not unknown: it is what every record written before personas
   existed carries, and all of those were made in the full style. */
const PERSONA_LABELS = {
  voll: 'Ausführlich',
  kurz: 'Kurzfassung',
  begeistert: 'Begeistert',
};

function personaOf(episode) {
  return episode.persona || 'voll';
}

function personaLabel(code) {
  return PERSONA_LABELS[code] || code;
}

/* The fetched list, kept so a filter change and a playback tick re-render from
   memory rather than asking the server again. */
let library = [];
let activeFilter = { kind: 'all', value: '' };
// key -> the drawn row on screen, so a playback tick can touch one row instead
// of rebuilding the list under the user's scroll position. See episodeRow.
let rows = new Map();

/* Alle · Ungehört · one per language, voice and style present. Derived from the
   list rather than from the tables above: a filter for a language or a style you
   have never used narrows to nothing and is only in the way. */
function filtersFor(episodes) {
  const languages = [...new Set(episodes.map((e) => e.language).filter(Boolean))];
  const voices = [...new Set(episodes.map((e) => e.voice).filter(Boolean))];
  const styles = [...new Set(episodes.map(personaOf))];
  return [
    { kind: 'all', value: '', label: 'Alle' },
    { kind: 'unheard', value: '', label: 'Ungehört' },
    ...languages.map((l) => ({ kind: 'language', value: l, label: languageTag(l).name })),
    ...voices.map((v) => ({ kind: 'voice', value: v, label: v })),
    ...styles.map((p) => ({ kind: 'persona', value: p, label: personaLabel(p) })),
  ];
}

/* "Ungehört" means no remembered position, so the caller reads them once and
   passes them in rather than having every episode re-parse the same blob. */
function matchesFilter(episode, positions) {
  if (activeFilter.kind === 'unheard') return positionOf(episode.key, positions) === 0;
  if (activeFilter.kind === 'language') return episode.language === activeFilter.value;
  if (activeFilter.kind === 'voice') return episode.voice === activeFilter.value;
  if (activeFilter.kind === 'persona') return personaOf(episode) === activeFilter.value;
  return true;
}

/* The whole library, not the filtered view: the heading says what is stored,
   and a count that shrank with the filter would read as episodes disappearing.
   The canvas ends this line "in backend/cache" — episodes live in a bucket now,
   and naming a path that is wrong is worse than naming none. */
function summaryLine(episodes) {
  if (!episodes.length) return '';
  const seconds = episodes.reduce((sum, e) => sum + (e.duration || 0), 0);
  const bytes = episodes.reduce((sum, e) => sum + (e.size_bytes || 0), 0);
  const folgen = episodes.length === 1 ? '1 Folge' : `${count(episodes.length)} Folgen`;
  return `${folgen} · ${hoursAndMinutes(seconds)} · ${megabytes(bytes)}`;
}

function renderFilters(episodes) {
  const bar = $('#lib-filters');
  bar.replaceChildren();
  // Emptied rather than hidden: .row sets display:flex, which outranks the
  // browser's [hidden] rule, and 3d shows no filter row at all.
  if (!episodes.length) return;
  for (const filter of filtersFor(episodes)) {
    const active = filter.kind === activeFilter.kind && filter.value === activeFilter.value;
    const tag = el('button', `tag ${active ? 'tag-outline' : 'tag-neutral'}`, filter.label);
    tag.setAttribute('aria-pressed', String(active));
    tag.addEventListener('click', () => {
      activeFilter = { kind: filter.kind, value: filter.value };
      renderLibrary();
    });
    bar.append(tag);
  }
}

/* One drawn row. Everything a playback tick touches is captured here as the row
   is built — the two nodes and the one number — because looking them up again
   for every row several times a second is work with nothing to show for it. */
function episodeRow(episode) {
  const row = el('div', 'ep');
  row.dataset.key = episode.key;
  const length = clock(episode.duration);
  const language = languageTag(episode.language);

  const play = el('button', 'btn btn-secondary', '▶');
  play.setAttribute('aria-label', `„${episode.title}“ abspielen`);
  play.addEventListener('click', (event) => {
    event.stopPropagation();          // the row itself opens the player
    // Not `nowPlaying.key === episode.key`: toggling an element that failed its
    // last load, or that is holding the file a re-synthesis has replaced, is a
    // button that does nothing at all.
    if (alreadyLoaded(episode)) togglePlay();
    else startEpisode(episode);       // the list record has no text; a row needs none
  });
  row.append(play);

  const main = el('div', 'ep-main');
  main.append(el('div', 'ep-title', episode.title || episode.host || 'Ohne Titel'));
  // The style, not the host: which narration this is decides whether the row is
  // worth opening, and the host is a click away on the player's title line. It
  // is stated on every row rather than only on the unusual ones, so the line
  // has one shape and "Ausführlich" is never merely the absence of a word.
  const meta = el('div', 'ep-meta',
    [personaLabel(personaOf(episode)), shortDate(episode.created), episode.voice]
      .filter(Boolean).join(' · '));
  // Below 720px the duration column and the language tag are both dropped and
  // app.css appends these to the meta line instead, so neither is lost in the
  // narrower layout — and each is written once, so the tag and the text cannot
  // come out saying different things.
  meta.dataset.dur = length;
  if (language.name) meta.dataset.lang = language.name;
  main.append(meta);
  row.append(main);

  // Its own class as well as the design system's, so the breakpoint can hide
  // this one tag by name.
  row.append(el('span', `tag ep-lang ${language.tag}`, language.name));
  row.append(el('span', 'ep-dur', length));

  // The canvas shows no delete control, so it stays quiet: a ghost button, and
  // a dialog before anything goes.
  const remove = el('button', 'btn btn-ghost', '×');
  remove.setAttribute('aria-label', `„${episode.title}“ löschen`);
  remove.addEventListener('click', (event) => {
    event.stopPropagation();
    askToDelete(episode);
  });
  row.append(remove);

  row.addEventListener('click', () => { location.hash = `#folge/${episode.key}`; });
  return {
    key: episode.key, row, main, button: play,
    duration: episode.duration || 0,
    track: null, fill: null,   // the progress bar, made the first time it is due
  };
}

/* Only what moved. This runs on every playback notification — several times a
   second — and rebuilding the list there would drop keyboard focus and fight
   the user's scrolling. */
function markPlayingRow() {
  const positions = readPositions();   // one read for the whole list, not one per row
  for (const drawn of rows.values()) {
    const playing = drawn.key === nowPlaying.key;
    drawn.row.classList.toggle('is-playing', playing);
    drawn.button.classList.toggle('btn-primary', playing);
    drawn.button.classList.toggle('btn-secondary', !playing);
    drawn.button.textContent = playing && nowPlaying.playing ? '⏸' : '▶';

    // A bar for the row being played, and for any row already part-heard.
    const seconds = playing ? audio.currentTime : positionOf(drawn.key, positions);
    if (!playing && !(seconds > 0 && drawn.duration > 0)) {
      if (drawn.track) { drawn.track.remove(); drawn.track = null; drawn.fill = null; }
      continue;
    }
    if (!drawn.track) {
      drawn.track = el('div', 'ep-progress');
      drawn.fill = el('i');
      drawn.track.append(drawn.fill);
      drawn.main.append(drawn.track);
    }
    drawn.fill.style.width =
      `${Math.round(Math.min(1, drawn.duration ? seconds / drawn.duration : 0) * 100)}%`;
  }
}

function renderLibrary() {
  const list = $('#lib-list');
  const empty = $('#lib-empty');
  $('#lib-summary').textContent = summaryLine(library);
  empty.hidden = library.length > 0;
  renderFilters(library);
  rows = new Map();
  const positions = readPositions();
  const shown = library.filter((episode) => matchesFilter(episode, positions));
  list.replaceChildren();
  if (!shown.length && library.length) {
    // A filter that matches nothing, which is not the same as an empty library.
    list.append(el('p', 'note', 'Keine Folge passt zu diesem Filter.'));
    return;
  }
  for (const episode of shown) {
    const drawn = episodeRow(episode);
    rows.set(episode.key, drawn);
    list.append(drawn.row);
  }
  markPlayingRow();
}

/* Said outright, because the alternative is worse than saying nothing: an
   unanswered request drawn as an empty library is the first-run panel telling
   the user their episodes are gone. */
function libraryUnreachable() {
  rows = new Map();                    // the old rows are about to be detached
  $('#lib-summary').textContent = '';
  $('#lib-filters').replaceChildren();
  $('#lib-empty').hidden = true;
  $('#lib-list').replaceChildren(el('p', 'note',
    'Die Bibliothek lässt sich gerade nicht laden. Die Folgen sind nicht weg — '
    + 'der Server antwortet nur nicht.'));
}

async function loadLibrary() {
  const payload = await getJson('/episodes');
  if (!payload) { libraryUnreachable(); return; }
  library = payload.episodes || [];
  // A filter for a language or voice that has just been deleted away would
  // leave the list looking empty with no way to tell why.
  if (!filtersFor(library).some(
    (f) => f.kind === activeFilter.kind && f.value === activeFilter.value)) {
    activeFilter = { kind: 'all', value: '' };
  }
  renderLibrary();
}

/* ---------- deleting an episode ------------------------------------------ */

const removal = $('#remove');
let pendingRemoval = null;

function askToDelete(episode) {
  pendingRemoval = episode;
  $('#remove-title').textContent = `„${episode.title || 'Diese Folge'}“ löschen?`;
  $('#remove-lede').textContent =
    'Audio und Eintrag verschwinden aus der Bibliothek. Zurückholen lässt sich die '
    + 'Folge nur, indem sie neu synthetisiert wird — und das kostet wieder '
    + `${euro(episode.cost_eur || 0)}.`;
  removal.hidden = false;
  $('#remove-cancel').focus();
}

function closeRemoval() {
  if (!removal.hidden) removal.hidden = true;
  pendingRemoval = null;
}

async function confirmRemoval() {
  const episode = pendingRemoval;
  closeRemoval();
  if (!episode) return;

  // The server first, and nothing local thrown away until it has answered. A
  // delete that never landed would otherwise stop playback, forget how far in
  // the episode was, and leave the screen looking as though it had worked.
  if (!await deleteJson(`/episodes/${episode.key}`)) {
    $('#lib-list').prepend(el('p', 'note',
      `„${episode.title || 'Die Folge'}“ konnte nicht gelöscht werden. `
      + 'Sie ist unverändert da.'));
    return;
  }

  if (nowPlaying.key === episode.key) stopEpisode();
  forgetPosition(episode.key);
  // The player screen is only rebuilt when its key changes, so without this a
  // bookmark or the Back button walks straight back into the deleted episode's
  // player instead of the "gibt es nicht mehr" panel.
  forgetPlayerEpisode(episode.key);
  await loadLibrary();
  if (parseHash().param === episode.key) location.hash = '#bibliothek';
}

$('#remove-go').addEventListener('click', confirmRemoval);
$('#remove-cancel').addEventListener('click', closeRemoval);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !removal.hidden) closeRemoval();
});
trapFocus(removal);

/* ---------- the player (1d, without chapters 3f) ------------------------- */

/* The three pieces of arithmetic the screen turns on, written once. */

function playedBars(count, time, total) {
  if (!total) return 0;
  return Math.round(Math.min(1, Math.max(0, time / total)) * count);
}

/* -1 is the cold open: the time before the first chapter belongs to no chapter
   and highlights nothing, which is why 3f can say there is never a placeholder
   row. */
function currentChapter(chapters, time) {
  let index = -1;
  for (let i = 0; i < chapters.length; i += 1) {
    if (chapters[i].start <= time) index = i;
  }
  return index;
}

function seekTarget(clientX, rect, total) {
  return Math.min(total, Math.max(0, ((clientX - rect.left) / rect.width) * total));
}

// What is drawn, and the handful of nodes a playback tick touches. Rebuilt only
// when the key changes: the strip is 64 elements and the transcript is the
// whole narration, and neither of them changes while an episode plays.
let playerKey = null;
let playerEpisode = null;
let playerBars = [];
let playerChapterRows = [];
let playerClock = null;
let playerButton = null;

/* Where this screen's episode stands: the live position if it is the one
   playing, and the remembered one otherwise — which is what a screen opened
   cold shows. Written once because the clock, the two skip buttons and the
   waveform all have to agree about it. */
function playerTime() {
  return nowPlaying.key === playerKey ? audio.currentTime : positionOf(playerKey);
}

/* This episode is gone. The screen is only rebuilt when the key changes, so the
   key has to go too — otherwise showEpisode's short-circuit re-draws a deleted
   episode from what is still on screen and never asks the server. */
function forgetPlayerEpisode(key) {
  if (playerKey !== key) return;
  playerKey = null;
  playerEpisode = null;
  $('#player').replaceChildren();
}

/* The clock, the played bars and the current chapter, and nothing else. */
function updatePlayer() {
  if (!playerEpisode) return;
  const time = playerTime();
  const total = playerEpisode.duration || 0;

  const played = playedBars(playerBars.length, time, total);
  playerBars.forEach((bar, i) => { bar.classList.toggle('is-played', i < played); });

  playerClock.textContent = `${clock(time)} / ${clock(total)}`;

  const playing = nowPlaying.key === playerKey && nowPlaying.playing;
  playerButton.textContent = playing ? '⏸' : '▶';
  playerButton.setAttribute('aria-label', playing ? 'Pause' : 'Abspielen');

  const current = currentChapter(playerEpisode.chapters || [], time);
  playerChapterRows.forEach((row, i) => { row.classList.toggle('is-current', i === current); });
}

/* Every control acts on this episode, so one of them starting it is enough.
   Seeking an episode that is not loaded means loading it — a click on a chapter
   is a request to hear that chapter. */
function playThisOne() {
  if (!alreadyLoaded(playerEpisode)) startEpisode(playerEpisode);
  else togglePlay();
}

function seekHere(seconds) {
  if (!alreadyLoaded(playerEpisode)) startEpisode(playerEpisode);
  seekTo(seconds);
}

function waveform(peaks) {
  const strip = el('div', 'wf');
  strip.setAttribute('role', 'slider');
  strip.setAttribute('aria-label', 'Position in der Folge');
  playerBars = (peaks && peaks.length ? peaks : new Array(64).fill(50)).map((peak) => {
    const bar = el('i');
    // Data-driven geometry: the one place an inline style is right. 10-40px,
    // the range 1d draws.
    bar.style.height = `${10 + Math.round(Math.min(100, Math.max(0, peak)) * 0.3)}px`;
    strip.append(bar);
    return bar;
  });
  // Measured across the bars, not across .wf: the bars are a fixed 3px each and
  // the flex container stretches to the card, so the container's rect would map
  // a click on empty space to the middle of the episode.
  strip.addEventListener('click', (event) => {
    const first = playerBars[0].getBoundingClientRect();
    const last = playerBars[playerBars.length - 1].getBoundingClientRect();
    seekHere(seekTarget(event.clientX,
                        { left: first.left, width: last.right - first.left },
                        playerEpisode.duration || 0));
  });
  return strip;
}

function speedControl() {
  const seg = el('div', 'seg player-speed');
  seg.setAttribute('role', 'radiogroup');
  seg.setAttribute('aria-label', 'Tempo');
  const chosen = speed();
  for (const { rate, label } of SPEEDS) {
    const option = el('label', 'seg-opt');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'player-speed';
    radio.value = String(rate);
    radio.checked = rate === chosen;
    radio.addEventListener('change', () => setSpeed(rate));
    option.append(radio, document.createTextNode(label));
    seg.append(option);
  }
  return seg;
}

function chapterList(chapters) {
  const box = el('div');
  box.append(el('h3', null, 'Kapitel'));
  const rows = el('div');
  playerChapterRows = chapters.map((chapter, index) => {
    const row = el('div', 'chapter');
    const time = el('time', null, clock(chapter.start));
    time.dateTime = `PT${Math.round(chapter.start)}S`;
    row.append(time, el('span', null, chapter.title));
    row.addEventListener('click', () => seekHere(chapter.start));
    row.tabIndex = 0;
    row.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        seekHere(chapter.start);
      }
    });
    rows.append(row);
    return row;
  });
  box.append(rows);
  return box;
}

function transcriptPanel(episode) {
  const box = el('div');
  box.append(el('h3', null, 'Text zum Mitlesen'));
  const body = el('div', 'transcript');
  if (episode.text) {
    for (const paragraph of episode.text.split(/\n\s*\n/)) {
      if (paragraph.trim()) body.append(el('p', null, paragraph.trim()));
    }
  } else {
    // Records written before the narration was kept on them. Say so rather
    // than showing an empty panel.
    body.append(el('p', 'note',
      'Für diese Folge wurde der gesprochene Text nicht mitgespeichert.'));
  }
  box.append(body);

  // 3f: no chapter heading and no placeholder row — one line saying why,
  // between the text and the actions, exactly where the canvas puts it.
  if (!(episode.chapters || []).length) {
    box.append(el('p', 'note stack',
      'Für diesen Artikel hat das Modell keine Abschnitte markiert.'));
  }

  const actions = el('div', 'row stack');
  // "MP3 laden", not the canvas's "WAV laden": /audio has served audio/mpeg
  // since the encode step landed, and a button may not name a format it does
  // not hand you.
  const download = el('a', 'btn btn-secondary', 'MP3 laden');
  download.href = `/audio/${episode.key}`;
  download.setAttribute('download', `${episode.title || 'folge'}.mp3`);
  actions.append(download);

  // A full re-spend, so it goes through the approval dialog exactly like a new
  // article — which is what `force` on /process is for. Aufnehmen first: that
  // is where the job card and the dialog live.
  const { url, voice, language, persona } = episode;
  const again = el('button', 'btn btn-ghost', 'Neu synthetisieren');
  again.addEventListener('click', () => {
    location.hash = '#aufnehmen';
    // Records written before personas existed carry none; they were all made in
    // the default style, and passing undefined here would read the form instead
    // and could re-synthesize this episode as something else.
    start(url, voice, language, persona || 'voll', true);
  });
  actions.append(again);
  box.append(actions);
  return box;
}

function renderPlayer(episode) {
  const screen = $('#player');
  playerEpisode = episode;
  playerBars = [];
  playerChapterRows = [];

  const language = languageTag(episode.language);
  const tags = el('div', 'row player-tags');
  tags.append(el('span', `tag ${language.tag}`, language.name));
  if (episode.voice) tags.append(el('span', 'tag tag-neutral', episode.voice));
  if (personaOf(episode) !== 'voll') {
    tags.append(el('span', 'tag tag-neutral', personaLabel(personaOf(episode))));
  }
  tags.append(el('span', 'tag tag-neutral', clock(episode.duration)));

  const title = el('h1', 'player-title', episode.title || episode.host || 'Ohne Titel');
  const fetched = longDate(episode.created);
  const sub = el('p', 'player-sub');
  if (episode.url) {
    // The way back to the article this was made from. A new tab, because the
    // episode is very likely playing. Safe as an href without escaping:
    // POST /process refuses anything that is not http:// or https://, so no
    // record can hold a javascript: URL.
    const source = el('a', 'player-source', episode.host || episode.url);
    source.href = episode.url;
    source.target = '_blank';
    source.rel = 'noopener noreferrer';
    sub.append(source);
  } else if (episode.host) {
    sub.append(el('span', null, episode.host));
  }
  if (fetched) {
    const when = `abgerufen am ${fetched}`;
    sub.append(el('span', null, sub.hasChildNodes() ? ` · ${when}` : when));
  }

  const card = el('div', 'card player');
  card.append(waveform(episode.peaks));

  const controls = el('div', 'player-controls');
  // Kept, not looked up again: updatePlayer writes to both several times a
  // second for as long as the screen is drawn.
  playerButton = el('button', 'btn btn-primary btn-play', '▶');
  playerButton.addEventListener('click', playThisOne);
  playerClock = el('span', 'player-time', '00:00 / 00:00');
  controls.append(playerButton, playerClock);

  const right = el('div', 'player-right');
  const back = el('button', 'btn btn-secondary', '−15 s');
  back.addEventListener('click', () => seekHere(playerTime() - 15));
  const forward = el('button', 'btn btn-secondary', '+30 s');
  forward.addEventListener('click', () => seekHere(playerTime() + 30));
  right.append(back, forward, speedControl());
  controls.append(right);
  card.append(controls);

  const chapters = episode.chapters || [];
  const body = el('div', `player-body${chapters.length ? '' : ' no-chapters'}`);
  if (chapters.length) body.append(chapterList(chapters));
  body.append(transcriptPanel(episode));

  screen.replaceChildren(tags, title, sub, card, body);
  updatePlayer();
}

/* Draw a record this screen has already been handed. Separate from the fetch
   below so that a caller holding the whole episode — the done card's "Anhören",
   which needs it to start playback anyway — can hand it straight over instead of
   navigating and having the router ask for the same ~16 KB a second time. */
function showRecord(episode) {
  playerKey = episode.key;
  $('#player-gone').hidden = true;
  // The list record this may have been started from carries no narration; the
  // whole one does, so let what is playing hold the better copy.
  if (nowPlaying.key === episode.key) nowPlaying.episode = episode;
  renderPlayer(episode);
}

/* Opening #folge/<key> cold has to draw everything — the waveform, the
   chapters, the transcript and the clock at the remembered position — without
   starting any audio. Only pressing play does that. */
async function showEpisode(key) {
  const gone = $('#player-gone');
  if (key === playerKey && playerEpisode) { updatePlayer(); return; }
  playerKey = key;
  playerEpisode = null;
  $('#player').replaceChildren();
  gone.hidden = true;

  const episode = key ? await getJson(`/episodes/${key}`) : null;
  if (parseHash().param !== key) return;      // navigated on while fetching
  if (!episode) {
    playerKey = null;
    gone.hidden = false;
    return;
  }
  showRecord(episode);
}

/* ---------- wire-up ------------------------------------------------------ */

// Wrapped, not passed directly: start() now takes a url, and a click handler
// would hand it the Event object.
$('#start').addEventListener('click', () => start());
$('#url').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') start();
});

ON_SHOW.bibliothek = loadLibrary;
ON_SHOW.folge = showEpisode;

// All three are updated in place, never rebuilt: this fires several times a
// second, and a rebuild would drop focus and fight the user's scrolling.
onPlaybackChange(markPlayingRow);
onPlaybackChange(updatePlayer);
onPlaybackChange(updateMini);

// Before route(), and here rather than beside the rest of the prefs code: the
// line is built from LANGUAGE_TAGS and PERSONA_LABELS, which are declared much
// further down and would still be uninitialised up there.
restorePrefs();
drawPrefsLine();

route();
restoreJob();
