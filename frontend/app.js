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

// Which nav tab lights up for each screen. The player is a sub-view of the
// library, not a tab of its own — see 1d, whose nav highlights Bibliothek.
const TABS = {
  aufnehmen: 'aufnehmen',
  bibliothek: 'bibliothek',
  stapel: 'stapel',
  nutzung: 'nutzung',
  folge: 'bibliothek',
};

const TITLES = {
  aufnehmen: 'Aufnehmen',
  bibliothek: 'Bibliothek',
  stapel: 'Stapel',
  nutzung: 'Nutzung',
  folge: 'Folge',
};

function parseHash() {
  const raw = location.hash.replace(/^#/, '');
  const [screen, param] = raw.split('/');
  return TABS[screen] ? { screen, param: param || '' } : { screen: 'aufnehmen', param: '' };
}

function route() {
  const { screen, param } = parseHash();
  $$('[data-screen]').forEach((section) => {
    section.hidden = section.dataset.screen !== screen;
  });
  $$('.app-nav a').forEach((link) => {
    if (link.dataset.tab === TABS[screen]) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  // Blobs decorate the Aufnehmen hero only.
  $$('.blob').forEach((blob) => { blob.hidden = screen !== 'aufnehmen'; });
  document.title = screen === 'aufnehmen'
    ? 'URL zu Podcast'
    : `URL zu Podcast — ${TITLES[screen]}`;
  return { screen, param };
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

const euro = (n) =>
  n.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });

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
    // A 400 from /process is a validation problem with the form, not a job
    // failure — it gets the inline line, not the error card.
    $('#job-slot').replaceChildren();
    announce('');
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

function release() {
  clearInterval(pollTimer);
  pollTimer = null;
  currentJobId = null;
  sessionStorage.removeItem(JOB_KEY);
}

async function poll() {
  if (!currentJobId) return;
  let job;
  try {
    const response = await fetch(`/status/${currentJobId}`);
    if (response.status === 404) {
      // The server restarted, or this job predates it. Nothing to reattach to.
      release();
      setBusy(false);
      $('#job-slot').replaceChildren();
      announce('');
      return;
    }
    job = await response.json();
  } catch (err) {
    release();
    setBusy(false);
    renderJob({
      state: 'error', error: OFFLINE,
      error_kind: 'synthesis', progress: 0,
    });
    return;
  }

  renderJob(job);
  renderArticle(job);

  if (job.state === 'done' || job.state === 'error') {
    release();
    setBusy(false);
  }
}

/* A job survives a reload server-side; reattach instead of losing it. */
function restoreJob() {
  const saved = sessionStorage.getItem(JOB_KEY);
  if (saved) { setBusy(true); attach(saved); }
}

/* ---------- the narration preview ---------------------------------------- */

/* The narration arrives before the audio does (job.text is set at the end of
   step A), so it shows during synthesis rather than waiting for "done". */
function renderArticle(job) {
  const box = $('#article');
  if (!job.text) { box.hidden = true; return; }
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

function bar(fraction, className) {
  const track = el('div', className || 'bar');
  const fill = el('i');
  fill.setAttribute('aria-hidden', 'true');
  fill.style.width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
  track.setAttribute('role', 'progressbar');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', '100');
  track.setAttribute('aria-valuenow', String(Math.round(fraction * 100)));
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
  const head = el('div', 'job-head');
  head.append(el('span', 'tag tag-accent', 'Läuft'));
  head.append(el('span', null, line));
  const meta = eta(job);
  if (meta) head.append(el('span', 'job-meta', meta));
  card.append(head);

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

/* ---------- done and error (placeholders — replaced in the next commit) --- */

function renderDone(job) { return el('div', 'card job is-done', 'Fertig'); }
function renderError(job) { return el('div', 'card job is-error', job.error || 'Fehler'); }

/* ---------- wire-up ------------------------------------------------------ */

$('#start').addEventListener('click', start);
$('#url').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') start();
});

route();
restoreJob();
