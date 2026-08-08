'use strict';

/* ==========================================================================
   URL zu Podcast — one page, four screens, one audio element.
   Sections are shown and hidden rather than navigated to, because a page load
   would destroy #audio and stop playback mid-episode.
   ========================================================================== */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

const audio = $('#audio');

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

function route() {
  const { screen } = parseHash();
  $$('[data-screen]').forEach((section) => {
    section.hidden = section.dataset.screen !== screen;
  });
  $$('.app-nav a').forEach((link) => {
    if (link.dataset.tab === SCREENS[screen].tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  // Blobs decorate the Aufnehmen hero only.
  $$('.blob').forEach((blob) => { blob.hidden = screen !== 'aufnehmen'; });
  document.title = screen === 'aufnehmen'
    ? 'URL zu Podcast'
    : `URL zu Podcast — ${SCREENS[screen].title}`;
}

window.addEventListener('hashchange', route);

/* ---------- API ---------------------------------------------------------- */

const POLL_MS = 1000;
const JOB_KEY = 'url-zu-podcast:job';
const OFFLINE = 'Server not reachable. Is it still running?';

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

/* ---------- German formatting -------------------------------------------- */

// One formatter, built once: constructing an Intl formatter costs far more
// than using one, and the running card formats a euro amount every second.
const EUR = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
const euro = (n) => EUR.format(n);

function duration(seconds) {
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m ? `${m} min ${s} s` : `${s} s`;
}

/* ---------- form state --------------------------------------------------- */

function setBusy(busy) {
  $('#start').disabled = busy;
  $('#url').disabled = busy;
  $$('#voice input').forEach((radio) => { radio.disabled = busy; });
  // #language stays disabled either way until Phase 3.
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

/* The job card is rebuilt from scratch on every poll, so it cannot itself be
   the live region — a screen reader would re-read the whole card each second.
   This one-line summary is, and it only changes when the wording does. */
function announce(message) {
  const line = $('#job-status');
  if (line.textContent !== message) line.textContent = message;
}

/* ---------- starting a job ----------------------------------------------- */

async function start() {
  const url = $('#url').value.trim();
  if (!url) { $('#url').focus(); return; }

  showFormError('');
  $('#url').classList.remove('is-error');
  setBusy(true);
  renderJob({ state: 'pending', progress: 0 });

  const voice = $('#voice input:checked').value;
  let payload;
  try {
    payload = await postJson('/process', { url, voice });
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

function attach(jobId) {
  currentJobId = jobId;
  sessionStorage.setItem(JOB_KEY, jobId);
  clearInterval(pollTimer);
  pollTimer = setInterval(poll, POLL_MS);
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
}

async function poll() {
  if (!currentJobId) return;
  let job;
  try {
    const response = await fetch(`/status/${currentJobId}`);
    if (response.status === 404) {
      // The server restarted, or this job predates it. Nothing to reattach to.
      release();
      clearCard();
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
  } catch (err) {
    release();
    renderJob({ state: 'error', error: OFFLINE, error_kind: 'offline', progress: 0 });
    return;
  }

  renderJob(job);
  renderArticle(job);

  if (job.state === 'done' || job.state === 'error') release();
}

/* A job survives a reload server-side; reattach instead of losing it. */
function restoreJob() {
  const saved = sessionStorage.getItem(JOB_KEY);
  if (saved) { setBusy(true); attach(saved); }
}

/* ---------- the narration preview ---------------------------------------- */

/* The narration arrives before the audio does (job.text is set at the end of
   step A), so it shows during synthesis rather than waiting for "done". */
let shownText = null;

function renderArticle(job) {
  const box = $('#article');
  if (!job.text) { box.hidden = true; return; }
  // The narration never changes once step A has finished, but poll() calls
  // this every second — so split the text and touch the DOM only once.
  if (job.text === shownText && !box.hidden) return;
  shownText = job.text;
  $('#article-title').textContent = job.title || '';
  $('#article-host').textContent = job.host || '';
  // First paragraph only — the full transcript belongs to the player.
  $('#article-text').textContent = job.text.split(/\n\s*\n/)[0] || '';
  box.hidden = false;
}

/* ---------- the job card ------------------------------------------------- */

const CONCURRENCY = 4;   // config.TTS_CONCURRENCY — four chunks at a time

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
  if (!job.text) return 'Artikel wird abgerufen';
  if (!job.chunks_total) return 'Synthese wird vorbereitet';
  if (job.chunks_done < job.chunks_total) {
    return `Synthese, Chunk ${Math.max(1, job.chunks_done)} von ${job.chunks_total}`;
  }
  return 'Audio wird kodiert';
}

function renderRunning(job) {
  const card = el('div', 'card job');

  const line = stageLine(job);
  card.append(jobHead('tag-accent', 'Läuft', line, eta(job)));

  card.append(bar(job.progress || 0));

  if (job.chunks_total) {
    card.append(chunkStrip(job.chunks_done, job.chunks_total));
  }

  const foot = el('div', 'job-foot');
  foot.append(el('span', null, job.text
    ? `Abruf abgeschlossen · ${job.text_from_cache ? 'Text aus Cache' : 'Text neu erzeugt'}`
    : 'Abruf läuft'));
  foot.append(el('span', null, 'Vier Chunks gleichzeitig'));
  if (job.cost_eur) foot.append(el('span', null, `geschätzt ${euro(job.cost_eur)}`));
  card.append(foot);

  announce(line);
  return card;
}

function renderJob(job) {
  const slot = $('#job-slot');
  if (!job || job.state === 'idle') { slot.replaceChildren(); announce(''); return; }
  if (job.state === 'done') { slot.replaceChildren(renderDone(job)); return; }
  if (job.state === 'error') { slot.replaceChildren(renderError(job)); return; }
  slot.replaceChildren(renderRunning(job));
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
  $('#article').hidden = true;
  shownText = null;
}

function renderDone(job) {
  // Pulled out of the payload so the handlers below capture two short strings
  // rather than the whole job, whose `text` is the entire narration and would
  // be retained for as long as the card is on screen.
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
  const listen = el('button', 'btn btn-primary', 'Anhören');
  listen.addEventListener('click', () => {
    audio.src = `/audio/${audioId}`;
    audio.controls = true;
    card.append(audio);          // Phase 5 replaces this with the real player.
    audio.play().catch(() => {}); // a blocked autoplay is not an error here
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
// The first three kinds come from backend/errors.py via jobs._ERROR_KINDS.
// `offline` is the frontend's own: the server never answered, so it never
// named a kind.
const ERRORS = {
  retrieval: {
    tag: 'Abruf fehlgeschlagen',
    hint: 'Die Seite lässt den Abruf nicht zu. Es wird kein Ersatztext erzeugt — '
        + 'lieber keine Folge als eine erfundene.',
    dismiss: 'Andere URL',
    blamesUrl: true,
    clearsUrl: true,
  },
  auth: { tag: 'Anmeldung abgelaufen', hint: '', copy: true, dismiss: '' },
  synthesis: {
    tag: 'Synthese fehlgeschlagen',
    hint: 'Fertige Chunks bleiben im Cache. Ein neuer Lauf überspringt sie.',
    dismiss: 'Verwerfen',
  },
  offline: {
    tag: 'Server nicht erreichbar',
    hint: 'Der lokale Server antwortet nicht. Läuft uvicorn noch?',
    dismiss: 'Verwerfen',
  },
  server: {
    tag: 'Server-Fehler',
    hint: 'Der Server hat den Auftrag nicht beantwortet. Die Ursache steht im '
        + 'Terminal, in dem uvicorn läuft.',
    dismiss: 'Verwerfen',
  },
};

function renderError(job) {
  const kind = ERRORS[job.error_kind] ? job.error_kind : 'synthesis';
  const spec = ERRORS[kind];
  const resuming = kind === 'synthesis' && job.chunks_done > 0;
  const message = job.error || 'Something went wrong.';
  const card = el('div', 'card job is-error');

  let meta = '';
  if (kind === 'retrieval') {
    meta = `nach ${duration(job.elapsed)} abgebrochen · keine Kosten`;
  } else if (resuming) {
    // Scaled: job.cost_eur is the estimate for the whole episode, and only the
    // chunks that finished were actually paid for.
    const spent = job.cost_eur * job.chunks_done / job.chunks_total;
    meta = `bei Chunk ${job.chunks_done + 1} von ${job.chunks_total} · `
         + `${euro(spent)} bereits verbraucht`;
  }
  card.append(jobHead('tag-error', spec.tag, '', meta));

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
  const retry = el('button',
    resuming ? 'btn btn-primary' : `btn btn-${spec.copy ? 'ghost' : 'secondary'}`,
    resuming ? `Ab Chunk ${job.chunks_done + 1} fortsetzen` : 'Erneut versuchen');
  retry.addEventListener('click', start);
  actions.append(retry);

  if (spec.dismiss) {
    const other = el('button', 'btn btn-ghost', spec.dismiss);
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

/* ---------- wire-up ------------------------------------------------------ */

$('#start').addEventListener('click', start);
$('#url').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') start();
});

route();
restoreJob();
