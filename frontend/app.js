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

route();
