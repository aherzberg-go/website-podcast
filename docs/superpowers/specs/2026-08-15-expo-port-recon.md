# Expo port — behavioural recon extract (REC)

Extracted 2026-08-15 by seven parallel readers from `frontend/app.js` (2,008
lines, the behavioural spec), `expo-app/`, the design canvas, the spike plans
and the backend. Written so implementation agents can build against exact
behaviour, verbatim German copy and line references without re-reading the
sources. Line refs were correct on extraction day; the sources are authoritative
if they have moved. Sections: REC-JOB, REC-LIB, REC-PLAYER, REC-EXPO,
REC-DESIGN, REC-DOCS, REC-BACKEND.

---

<a id="rec-job"></a>

# REC-JOB

# Aufnehmen job flow — spec extract from frontend/app.js (2008 lines) + index.html

All line refs are frontend/app.js unless marked index.html.

## Constants (app.js:73–146, 942)
- `POLL_MS = 1000` (:73)
- `AWAIT_POLL_MS = 10000` (:79) — used only while `state === 'awaiting'`
- `JOB_KEY = 'url-zu-podcast:job'` (:80) — **sessionStorage**, not localStorage
- `THRESHOLD_KEY = 'url-zu-podcast:ask-above'` (:83) — **localStorage**
- `OFFLINE = 'Server not reachable. Is it still running?'` (:84) — English on purpose; also used as thrown-error sentinel
- `MUTE_BELOW = 0.25` (:88)
- `WORDS_PER_MINUTE = 135 / 1.2` = 112.5 (:146) — mirrors pricing.WORDS_PER_MINUTE / ESTIMATE_MARGIN
- `CONCURRENCY = 8` (:942) — mirrors config.TTS_CONCURRENCY

## start(url, voice, language, persona, force = false) (:629–670)
- All args optional. When `undefined`, read from form: `url = $('#url').value.trim()` (:631), `voice = $('#voice input:checked').value`, `language = $('#language input:checked').value`, `persona = $('#persona input:checked').value` (:632–634). Radio values (index.html:243–264): voice `Iapetus` (default checked) / `Umbriel`; language `de` (checked) / `en` / `fr`; persona `voll` (checked) / `kurz` / `begeistert`.
- Empty url → `box.focus(); return` (:635) — no message.
- `box.value = url` (:637) so the field matches what runs (matters for retries passing their own url).
- Clears form error + `is-error` class (:639–640). Then offline pre-check: `if (navigator.onLine === false)` → inline form error verbatim `'Keine Internetverbindung.'` + `is-error` on `#url`, return (:643–647). This is the inline `#voice-error` line, not the error card.
- `setBusy(true)` (:648) — disables `#start`, `#url`, `#prefs`, all radios, and closes the prefs sheet (:465–473). Then `renderJob({ state: 'pending', progress: 0 })` (:649) — draws the running card immediately.
- POST `/process` body: `{ url, voice, language, persona, force }` (:653).
- On throw (:654–667): `setBusy(false); clearCard()`. If `err.message === OFFLINE` → error card `renderJob({ state: 'error', error: OFFLINE, error_kind: 'offline', progress: 0 })`. Otherwise (a 400 = validation): `#url` gets `is-error`, `showFormError(err.message)` — inline line, **no** error card. postJson (:93–109) throws `payload.detail || 'Request rejected.'` for non-ok.
- Success → `attach(payload.job_id)` (:669).
- Callers of start(): Start button `$('#start').addEventListener('click', () => start())` (:1987, wrapped so the Event isn't passed as url); Enter in `#url` (:1988–1990); error/cancelled cards via `restartHandler(job)` (:1005–1013) passing the job's own `url, voice, language, persona` with `|| undefined` fallback to the form, **never force**; player's "Neu synthetisieren" (:1871–1878): `location.hash = '#aufnehmen'; start(url, voice, language, persona || 'voll', true)` — force=true, persona defaulted to `'voll'` for pre-persona records.

### attach / release (:683–701)
- `attach(jobId)`: `currentJobId = jobId; sessionStorage.setItem(JOB_KEY, jobId); setPollRate(POLL_MS); poll()` — one immediate poll.
- `setPollRate(ms)` (:676–681): re-arms `setInterval(poll, ms)` only when cadence changed (`pollTimer !== null && pollEvery === ms` → no-op).
- `release()` (:692–701): clearInterval, `pollTimer = null`, `currentJobId = null`, remove JOB_KEY from sessionStorage, `setBusy(false)`, `closeApproval()`.

## Polling loop — poll() (:703–764)
- `jobId = currentJobId` captured once at top; after every await, `if (jobId !== currentJobId) return` (stale-poll guard, :714/:740/:742).
- `fetch('/status/' + jobId)`.
- **404** → `release()` + error card `{ state:'error', error_kind:'gone', progress:0, error:'The server does not know this job.' }` (:715–726).
- **Other non-ok** → `release()` + `{ state:'error', error_kind:'server', progress:0, error: 'Server error ' + response.status + '.' }` (:727–738). (Template: `` `Server error ${response.status}.` ``)
- **fetch threw** (network) → `release()` + `{ state:'error', error: OFFLINE, error_kind:'offline', progress:0 }` (:741–749).
- Then `setPollRate(job.state === 'awaiting' ? AWAIT_POLL_MS : POLL_MS)` (:753) — 10 s while parked, 1 s otherwise.
- Order: `reconcile(job)` (dialog/auto-approve decision) THEN `renderJob(job)` THEN `renderArticle(job)` (:755–757).
- Stop condition: `if (job.state === 'done' || job.state === 'error' || job.state === 'cancelled') release()` (:761–763). `awaiting` keeps polling (slowly).

### /text/{id} fetch — renderArticle(job) (:902–938)
- Preview `#article` hidden until `job.has_text` (:909). Guard `articleJobId === currentJobId` → already fetched/in flight, return (:910). `articleJobId` set **before** the request goes out (:912) to stop the 1 s poll stacking duplicate requests while a slow `/text` is in flight.
- `fetch('/text/' + jobId)`, take `.text` from JSON if ok (:916–920). Non-ok or thrown → `text = null`; then `articleJobId = null` so the next poll retries (:927). Stale guard `articleJobId !== jobId` → drop (:926).
- Dedup: `if (text === shownText && !box.hidden) return` (:931).
- Renders: `#article-title` = `job.title || ''`, `#article-host` = `job.host || ''`, `#article-text` = **first paragraph only**: `text.split(/\n\s*\n/)[0] || ''` (:933–936), then unhide.
- `clearJob()` (:1179–1185) resets `articleJobId = null; shownText = null`, hides `#article`, removes JOB_KEY, clears card. `clearCard()` (:1174–1177) only empties `#job-slot` + `announce('')`.

## renderJob dispatch (:1138–1151)
- `!job || job.state === 'idle'` → empty slot, `announce('')`.
- `'done'` → renderDone; `'error'` → renderError; `'cancelled'` → renderCancelled; `'awaiting'` → renderAwaiting; `'running' || 'pending'` → renderRunning; anything else → renderUnknown. Card is placed via `$('#job-slot').replaceChildren(...)` — full rebuild every poll. Live region is separate `#job-status` (sr-only, aria-live=polite, index.html:62) written via `announce(message)` (:612–615), which only writes when the text changed.

## renderRunning(job) (:1046–1078) — state 'running' or 'pending'
- `queued = isQueued(job)`; `line = queued ? 'Ein anderer Artikel läuft noch' : stageLine(job)`.
- Head: queued → tag class `tag-neutral`, tag text `'Wartet'`, line, meta `''`; else `tag-accent`, `'Läuft'`, line, meta `eta(job)`.
- `bar(job.progress || 0)` — progressbar div, width = `Math.round(clamp(fraction,0,1)*100)` %, aria-valuemin 0 / max 100 / now = same percent (:951–966).
- If `job.chunks_total` truthy: `chunkStrip(job.chunks_done, job.chunks_total)`.
- Foot: queued → single span `'Startet von selbst, sobald der laufende Artikel fertig ist'`. Else three spans: (1) `job.has_text ? fetchLine(job) : 'Abruf läuft'`; (2) `'Acht Chunks gleichzeitig'`; (3) only if `job.cost_eur` truthy: `` `geschätzt ${euro(job.cost_eur)}` ``.
- `fetchLine(job)` (:995–997): `` `Abruf abgeschlossen · ${job.text_from_cache ? 'Text aus Cache' : 'Text neu erzeugt'}` ``.
- `announce(line)`.

## renderAwaiting(job) (:1082–1095) — state 'awaiting'
- Head: tag `tag-neutral` `'Freigabe'`, line `'Wartet auf deine Freigabe'`, meta `` `Sprachsynthese ${euro(job.synthesis_eur)}` ``.
- `bar(job.progress || 0)`.
- Foot: `fetchLine(job)` and `` `${count(job.chars)} Zeichen` ``.
- `announce('Freigabe nötig, bevor die Synthese startet.')`.
- This card stands behind the dialog, and alone when the dialog is suppressed.

## renderDone(job) (:1187–1233) — state 'done'
- Captures `audioId = job.audio_id`, `title = job.title`. Card class `card job is-done`.
- Head: tag `tag-accent-2` `'Fertig'`; line = `job.chunks_total ? `${job.chunks_total} von ${job.chunks_total} Chunks synthetisiert` : 'Folge liegt bereit'`; meta `` `in ${duration(job.elapsed)} · ${euro(job.cost_eur)}` ``.
- `bar(1)` + `decorativeWave(audioId || 'x')` (:1158–1170: 32 `<i>` pills, heights `10 + (h % 25)` px, seeded LCG `h = (h*1103515245 + 12345) & 0x7fffffff` from initial `h = (h*31 + charCode)|0` over the seed).
- Buttons: `'Anhören'` (btn-primary): fetches `GET /episodes/{audioId}`; if found `startEpisode(episode); showRecord(episode)`; always then `location.hash = '#folge/' + audioId` (playback starts before navigation to keep the tap-gesture autoplay allowance). `'MP3 laden'` — an `<a>` btn-secondary, `href = '/audio/' + audioId`, `download` attr `` `${title || 'folge'}.mp3` ``. `'Neue URL'` (btn-ghost): `clearJob(); resetUrl()` (resetUrl :481–486 empties+focuses `#url`). Meta span `'In der Bibliothek gespeichert'`.
- `announce('Fertig. Die Folge kann abgespielt werden.')`.

## renderCancelled(job) (:1100–1119) — state 'cancelled'
- Head: `tag-neutral` `'Abgebrochen'`, line `'Es wurde keine Sprachsynthese gekauft'`, meta `''`.
- Hint paragraph: `'Der abgerufene Text bleibt im Cache. Dieselbe URL noch einmal zu starten kostet nichts für den Text — nur die Stimme wäre neu.'`
- Buttons: `'Doch synthetisieren'` (btn-primary) → `restartHandler(job)` = `start(job.url||undefined, job.voice||undefined, job.language||undefined, job.persona||undefined)` — unforced. `'Andere URL'` (btn-ghost) → `clearJob(); resetUrl()`.
- `announce('Abgebrochen. Es wurde keine Sprachsynthese bezahlt.')`.

## renderUnknown(job) (:1124–1133) — any state not in the dispatch list
- Head: `tag-neutral` `'Unklarer Zustand'`, line `` `Der Server meldet „${state}“.` `` (German low-9/high-6 quotes).
- Hint: `'Diese Seite kennt diesen Zustand nicht. Wahrscheinlich ist der Server neuer als die geladene Seite — ein Neuladen der Seite holt die passende Version.'`
- No buttons. `announce(`Unklarer Zustand: ${state}.`)`.

## renderError(job) + ERRORS table (:1246–1392)
- `kind = ERRORS[job.error_kind] ? job.error_kind : 'synthesis'` — **fallback kind is 'synthesis'** (:1334).
- `resuming = kind === 'synthesis' && job.chunks_done > 0` (:1336).
- `message = job.error || 'Something went wrong.'` (:1337) — rendered verbatim, English, "Do not translate" (:1343).
- Card `card job is-error`. Head: `tag-error`, spec.tag, empty line, meta = `spec.meta ? spec.meta(job) : ''`. Then `<p>` message, then optional `<p class="job-hint">` spec.hint.
- **copy button** (only `auth`): extracts `(message.match(/gcloud .*/) || [''])[0]`; button `'Befehl kopieren'`; on click clipboard-writes it, label becomes `'Kopiert'`, on clipboard failure label becomes the command itself (:1347–1356).
- **retry button** unless `spec.noRetry` (:1362–1371): label `resuming ? `Ab Chunk ${job.chunks_done + 1} fortsetzen` : 'Erneut versuchen'`; class btn-primary if resuming, else `btn-ghost` when spec.copy exists (auth) else `btn-secondary`. Handler = `restartHandler(job)` — job's own url/voice/language/persona, `|| undefined` falls back to form (relevant for offline/server whose synthetic snapshots carry none), **never force**.
- **dismiss button** if `spec.dismiss` non-empty (:1373–1383): class `btn-primary` when spec.noRetry else `btn-ghost`; label = spec.dismiss; click → `clearJob()` + `if (spec.clearsUrl) resetUrl()`.
- `if (spec.blamesUrl) $('#url').classList.add('is-error')` (:1389). `announce(`${spec.tag}. ${message}`)`.

Per kind (verbatim):
- **retrieval**: tag `'Abruf fehlgeschlagen'`; hint `'Die Seite lässt den Abruf nicht zu. Es wird kein Ersatztext erzeugt — lieber keine Folge als eine erfundene.'`; dismiss `'Andere URL'`; blamesUrl, clearsUrl; meta `` `nach ${duration(job.elapsed)} abgebrochen · keine Kosten` ``. Retry exists (unforced, job's own params).
- **auth**: tag `'Anmeldung abgelaufen'`; hint `''`; `copy: true`; dismiss `''` (no dismiss button). Retry exists (btn-ghost because copy is present).
- **permission**: tag `'Keine Berechtigung'`; hint `'Dem Server fehlt eine Berechtigung für diese Google-API. Das ist eine Einstellung am Dienst, kein vorübergehender Fehler — ein neuer Versuch ändert daran nichts.'`; dismiss `'Verwerfen'`; no copy; retry exists (not noRetry).
- **too_long**: see length-refusal section below.
- **synthesis** (also the fallback): tag `'Synthese fehlgeschlagen'`; hint `'Fertige Chunks bleiben im Cache. Ein neuer Lauf überspringt sie.'`; dismiss `'Verwerfen'`; meta only when `job.chunks_done > 0`: `` `bei Chunk ${job.chunks_done + 1} von ${job.chunks_total} · ${euro(job.cost_eur * job.chunks_done / job.chunks_total)} bereits verbraucht` `` (spent = cost_eur scaled by done/total). Retry exists; when resuming it is btn-primary labeled `Ab Chunk N+1 fortsetzen`.
- **offline** (frontend-made): tag `'Server nicht erreichbar'`; hint `'Keine Verbindung zum Server. Ein Auftrag, der dort noch lief, läuft weiter und wird weiter bezahlt — diese Seite verfolgt ihn aber nicht mehr. Schau nachher in der Bibliothek nach, sonst dieselbe URL noch einmal starten: fertige Chunks bleiben im Cache.'`; dismiss `'Verwerfen'`; retry exists (falls back to form since snapshot has no url).
- **gone** (frontend-made): tag `'Auftrag nicht mehr bekannt'`; hint `'Der Server wurde neu gestartet und verfolgt diesen Lauf nicht mehr. Schau in der Bibliothek nach — wenn die Folge noch fertig geworden ist, liegt sie dort. Sonst dieselbe URL noch einmal starten: fertige Chunks bleiben im Cache und werden übersprungen.'`; dismiss `'Verwerfen'` (btn-primary, noRetry).
- **server** (frontend-made): tag `'Server-Fehler'`; hint `'Der Server hat mit einem Fehler geantwortet statt mit dem Stand des Auftrags. Ein Lauf, der schon begonnen hat, läuft dort weiter — diese Seite verfolgt ihn aber nicht mehr. Schau in der Bibliothek nach; bleibt es dabei, steht die Ursache im Log des Servers.'`; dismiss `'Verwerfen'`; retry exists.
- First five kinds (retrieval, auth, permission, too_long, synthesis) come from backend/errors.py via jobs._ERROR_KINDS; offline/gone/server are frontend-only (:1242–1245).

## Length-refusal card (too_long) (:1271–1285)
- Trigger: `/status` snapshot with `state === 'error'` and `error_kind === 'too_long'`; renders through renderError. Uses `/status` fields `longest_seconds` and `ceiling_seconds` (server-computed policy).
- tag `'Artikel zu lang'`; hint `'Länger passt nicht in den Speicher des Servers. Der Abruf ist bezahlt, die Stimme nicht.'`; dismiss `'Andere URL'` (btn-primary since noRetry); blamesUrl + clearsUrl; **noRetry** (same article would fail identically).
- meta: `` `bis zu ${Math.ceil(job.longest_seconds / 60)} Minuten · Grenze ${Math.round(job.ceiling_seconds / 60)} Minuten` `` — longest is **ceil**, limit is **round** (ceil on longest so a hair-over refusal never reads as "30 · Grenze 30").
- Offers: only `'Andere URL'` (clear job + empty/focus URL field). No retry.

## Confirm/approval dialog (:777–889, index.html:173–202)
- `askAbove()` (:784–788): `stored = Number(localStorage.getItem(THRESHOLD_KEY))`; returns `Number.isFinite(stored) && stored > 0 ? stored : 0`. Absent/empty/NaN/≤0 → 0 = always ask.
- `reconcile(job)` (:851–861), called by poll() before rendering: if `job.state !== 'awaiting'` → `closeApproval()`. Else `if (job.synthesis_eur < askAbove()) answer(true)` — **strict less-than**, silent auto-approve — `else openApproval(job)`.
- `answeredJobId` (:792) guards one answer per job: `openApproval` returns if `!approval.hidden` or `currentJobId !== null && answeredJobId === currentJobId`; `answer` returns if `jobId !== null && answeredJobId === jobId`, then sets it.
- openApproval fills (:801–815):
  - `#approve-title` = `` `Rund ${euro(job.synthesis_eur)} synthetisieren?` ``
  - `#approve-lede` = `` `${count(job.chars)} Zeichen, geschätzt ${estimatedMinutes(job.words)} Audio. Der Text ist schon abgerufen und kostet nichts mehr; bezahlt wird nur die Stimme.` ``
  - `estimatedMinutes(words)` (:150–154): `minutes = (words||0) / 112.5; low = Math.max(1, Math.floor(minutes));` returns `` `${low}–${low + 1} Minuten` `` (en-dash span).
  - `#approve-voice` = `` `Sprachsynthese, ${job.voice} · ${personaLabel(personaOf(job))}` `` (personaOf: `episode.persona || 'voll'`; labels :1412–1416: voll→`'Ausführlich'`, kurz→`'Kurzfassung'`, begeistert→`'Begeistert'`).
  - `#approve-amount` = `euro(job.synthesis_eur)`; `#approve-threshold` = `euro(MUTE_BELOW)` (renders `0,25 €`); `#approve-mute` unchecked each open.
  - Static dialog copy (index.html:179–199): cost row 1 `Text (Cache-Treffer)` / `0,00 €`; mute label `Unter <amount> nicht mehr fragen`; buttons `Abbrechen` (approve-cancel, btn-ghost) and `Synthetisieren` (approve-go, btn-primary). Focus goes to `#approve-go` (:815).
- `answer(proceed)` (:827–847): if mute box checked → `localStorage.setItem(THRESHOLD_KEY, String(MUTE_BELOW))` — the box applies to either answer. Closes dialog, `setPollRate(POLL_MS)` (back to 1 s immediately), then `POST /confirm/{jobId}` body `{ proceed }`; errors swallowed (poll shows outcome). Card is never changed optimistically.
- Escape anywhere → `answer(false)` when dialog visible (:869–871). approve-go → `answer(true)`, approve-cancel → `answer(false)` (:863–864). Focus trapped inside dialog (trapFocus :876–887).
- Sheet-side mirror (:551–561): `#ask-always` checkbox in prefs sheet shows `askAbove() === 0`; checking it removes THRESHOLD_KEY, unchecking stores `String(MUTE_BELOW)`; `#ask-threshold` text = `euro(MUTE_BELOW)`.
- `release()` calls `closeApproval()` so a vanished job never leaves a dialog up (:699–700).

## restoreJob() (:766–775) and startup order
- Startup sequence (:2004–2008): `restorePrefs(); drawPrefsLine(); route(); restoreJob();`
- restoreJob: `saved = sessionStorage.getItem(JOB_KEY)`; if none, return. Else `setBusy(true)`, `renderJob({ state: 'pending', progress: 0 })` (placeholder running card so the disabled form is explained), `attach(saved)` — which polls immediately.
- Finished/unknown after reload: the first poll resolves it. A job that finished server-side renders its done card once, then `release()`. A job the restarted server no longer knows returns 404 → `gone` card. There is no separate restore path — restore is just re-attaching the poll.
- Note `answeredJobId` starts null after reload, so a restored `awaiting` job re-shows the dialog (or re-auto-approves below threshold) via reconcile.

## Cost/number formatting (:137–154)
- `EUR = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' })`; `euro(n) = EUR.format(n)` → e.g. `0,25 €` (comma decimal, 2 decimals, non-breaking space before €, symbol after). Used for cost_eur, synthesis_eur, MUTE_BELOW, delete-dialog re-buy price.
- `COUNT = new Intl.NumberFormat('de-DE')`; `count(n)` → grouped integers with dot separators (e.g. `12.345`). Used for `job.chars`.
- `duration(seconds)` (:156–161): rounds total; `m ? `${m} min ${s} s` : `${s} s``. Used in eta, done meta, retrieval meta.
- Formatters constructed once at module level (perf: running card formats a euro every second).

## Helpers
- **isQueued(job)** (:1042–1044): `job.state === 'running' && job.queued === true`. Deliberately does not read the English `stage` string.
- **stageLine(job)** (:1025–1032): `!job.has_text` → `'Artikel wird abgerufen'`; `!job.chunks_total` → `'Synthese wird vorbereitet'`; `job.chunks_done < job.chunks_total` → `` `Synthese, Chunk ${Math.max(1, job.chunks_done)} von ${job.chunks_total}` ``; else → `'Audio wird kodiert'`.
- **eta(job)** (:1015–1020): `''` if `!job.chunks_done || !job.chunks_total`; `perChunk = job.elapsed / job.chunks_done`; `left = perChunk * (chunks_total - chunks_done)`; return `left > 1 ? `noch ca. ${duration(left)}` : ''`.
- **chunkStrip(done, total)** (:970–980): `div.chunks`, aria-hidden. `total` pills (`<i>`): index `< done` → class `is-done`; else index `< done + CONCURRENCY` (done+8) → `is-running`; else unclassed.
- **bar(fraction)** (:951–966): clamp to [0,1], `percent = Math.round(*100)`; `div.bar` with `role=progressbar`, aria-valuemin/max/now, one `<i>` fill with `style.width = percent%`, aria-hidden.
- **jobHead(tagClass, tagText, line, meta)** (:984–990): `div.job-head` with `span.tag {tagClass}`, optional plain span (line), optional `span.job-meta`.
- **restartHandler(job)** (:1005–1013): destructures `{url, voice, language, persona}` from the snapshot; returns `() => start(url||undefined, voice||undefined, language||undefined, persona||undefined)` — never passes force; a falsy field falls back to the current form.
- **announce(message)** (:612–615): writes to `#job-status` only if text changed.
- **setBusy(busy)** (:465–473): toggles disabled on `#start`, `#url`, `#prefs`, every radio in `#voice/#language/#persona`; closes prefs sheet when going busy.
- **showFormError(message)** (:476–479): `#voice-error` text + hidden toggle. **resetUrl()** (:481–486): empty `#url`, drop `is-error`, focus.

## Related localStorage/sessionStorage keys touched by this flow
- sessionStorage `url-zu-podcast:job` — active job id (attach :685, removed in release :696 and clearJob :1181).
- localStorage `url-zu-podcast:ask-above` — threshold; only ever written as `String(0.25)` or removed.
- localStorage `url-zu-podcast:prefs` (:497) — `{voice, language, persona}` remembered on every radio change; restore ignores values no longer offered (default stays checked so start() never reads `null.value`).
---

<a id="rec-lib"></a>

# REC-LIB

# Bibliothek screen — extraction from frontend/app.js (2008 lines) + frontend/index.html

Library code block: app.js:1394–1681 (comment header "the library (1f, empty 3d)" at 1394). Screen markup: index.html:79–98. Wired at app.js:1992 (`ON_SHOW.bibliothek = loadLibrary`) — the list is fetched when the screen is shown, never at page load. Playback subscription at app.js:1997 (`onPlaybackChange(markPlayingRow)`).

## 1. filtersFor() — app.js:1437–1448

```js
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
```

- **Order**: `Alle`, `Ungehört`, then one chip per language present, then per voice present, then per persona present. Within each dimension, order is Set insertion order = first appearance in the episode list (which is server order, newest first).
- **Derived from episodes present**, not from the static tables (comment 1434–1436: a filter for an unused language/style "narrows to nothing and is only in the way").
- Language and voice use `.filter(Boolean)` (an episode with empty language/voice contributes no chip); styles go through `personaOf` (app.js:1418–1420) which maps empty → `'voll'`, so every episode contributes a persona chip.
- **Labels**: language chip label = `languageTag(code).name` from `LANGUAGE_TAGS` (app.js:1399–1403): `de` → `Deutsch` (tag-accent-2), `en` → `English` (tag-accent), `fr` → `Français` (tag-neutral); unknown code → the code itself, tag-neutral (app.js:1405–1407). Voice chip label = **the voice id verbatim** (e.g. "Iapetus" — no mapping). Persona chip label via `PERSONA_LABELS` (app.js:1412–1416): `voll` → `Ausführlich`, `kurz` → `Kurzfassung`, `begeistert` → `Begeistert`; unknown code falls through to the code itself (app.js:1422–1424).
- Verbatim chip labels: `Alle`, `Ungehört`.

### Chip rendering — renderFilters(), app.js:1472–1488
- `#lib-filters` is emptied via `replaceChildren()`, never hidden (`.row` sets `display:flex` which outranks `[hidden]`); with zero episodes no chips render at all (app.js:1477).
- Each chip: `<button class="tag tag-outline">` when active, `<button class="tag tag-neutral">` when not; `aria-pressed` = `"true"`/`"false"` (app.js:1480–1481).
- Click sets module-level `activeFilter = { kind, value }` (default `{ kind: 'all', value: '' }`, app.js:1429) and calls `renderLibrary()` — pure client-side re-render from the cached `library` array, no refetch.
- **Filter self-heal** (loadLibrary, app.js:1621–1626): after each fetch, if the active filter no longer appears in `filtersFor(library)` (e.g. the last English episode was deleted), it resets to `{ kind: 'all', value: '' }` — otherwise the list would look empty with no way to tell why.

## 2. matchesFilter() — app.js:1452–1458

```js
function matchesFilter(episode, positions) {
  if (activeFilter.kind === 'unheard') return positionOf(episode.key, positions) === 0;
  if (activeFilter.kind === 'language') return episode.language === activeFilter.value;
  if (activeFilter.kind === 'voice') return episode.voice === activeFilter.value;
  if (activeFilter.kind === 'persona') return personaOf(episode) === activeFilter.value;
  return true;   // kind === 'all'
}
```

- **"Ungehört" definition**: `positionOf(episode.key, positions) === 0`. `positionOf` (app.js:247–250) reads the passed-in `positions` object (or parses localStorage itself) and returns the stored value only if `typeof seconds === 'number'`, else `0`. So unheard = no stored position under key `url-zu-podcast:positions` (POSITIONS_KEY, app.js:221), or a stored value of exactly `0`, or a non-numeric/unparseable store (readPositions, app.js:236–242, returns `{}` on JSON error). **No threshold** — strict `=== 0`; any positive stored position (even fractions of a second) makes an episode "heard".
- Positions get written by the global audio listeners: throttled write every >5s of advance or on any backwards seek (app.js:362–369, `lastRemembered` gate), plus a write on every pause (app.js:370–372). Deleting an episode calls `forgetPosition(key)` (app.js:1667, defined 260–266), so a deleted-and-resynthesized episode is unheard again.
- Language/voice compare raw episode fields with `===` to the chip's `value`; persona compares `personaOf(episode)` (empty → `'voll'`), so pre-persona records match the `Ausführlich` chip.
- `positions` is read **once per render/tick** by the caller (renderLibrary app.js:1588, markPlayingRow app.js:1556) and passed in, to avoid re-parsing the blob per row.

## 3. episodeRow() — app.js:1493–1550

Structure of one row (`<div class="ep" data-key="{episode.key}">`):

1. **Play button** (app.js:1499–1509): `<button class="btn btn-secondary">▶</button>`, `aria-label` = `„{episode.title}“ abspielen` (German quotes „…“). Click: `event.stopPropagation()` (row itself opens the player); if `alreadyLoaded(episode)` → `togglePlay()`, else `startEpisode(episode)`. `alreadyLoaded` (app.js:289–294) = same key AND `!audio.error` AND `nowPlaying.episode.created === episode.created` (a re-synthesis changes `created` under the same key). Note comment at 1507: the list record has no `text`; a row starts playback from it directly without fetching the full record.
2. **Main column** `<div class="ep-main">` (app.js:1511–1527):
   - Title: `<div class="ep-title">` text = `episode.title || episode.host || 'Ohne Titel'` (app.js:1512).
   - **Meta line**: `<div class="ep-meta">` text = `[personaLabel(personaOf(episode)), shortDate(episode.created), episode.voice].filter(Boolean).join(' · ')` (app.js:1517–1519). Order: **persona label · date · voice id**, separator ` · ` (space-middot-space). Persona is stated on every row, including `Ausführlich` (comment 1513–1516: "one shape"; "Ausführlich" must never be merely the absence of a word). Date via `shortDate` (see §7). Voice is the raw id.
   - `meta.dataset.dur = clock(episode.duration)` and `meta.dataset.lang = languageTag(...).name` if non-empty (app.js:1524–1525) — below 720px app.css drops the duration column and language tag and appends these data attributes to the meta line via CSS instead.
   - The progress bar (`.ep-progress`) is appended into `ep-main` lazily by markPlayingRow, not built here (`track: null, fill: null` in the return, app.js:1548).
3. **Language tag**: `<span class="tag ep-lang {language.tag}">` text = language name (app.js:1531). Tag classes per LANGUAGE_TAGS: de=`tag-accent-2`, en=`tag-accent`, fr=`tag-neutral`, unknown=`tag-neutral`. Own class `ep-lang` so the 720px breakpoint can hide it by name.
4. **Duration**: `<span class="ep-dur">` text = `clock(episode.duration)` → `mm:ss` (app.js:1532, clock at 165–169).
5. **Delete button**: `<button class="btn btn-ghost">×</button>`, `aria-label` = `„{episode.title}“ löschen`; click stops propagation and calls `askToDelete(episode)` (app.js:1536–1542).
6. **Row click** (whole row): `location.hash = `#folge/${episode.key}`` (app.js:1544) — opens the player without starting audio.

Return value (app.js:1545–1549): `{ key, row, main, button: play, duration: episode.duration || 0, track: null, fill: null }` — the captured nodes a playback tick touches, stored in the module-level `rows` Map (key → drawn row, app.js:1432).

## 4. markPlayingRow() + in-place updates — app.js:1555–1579, 1997

Registered via `onPlaybackChange(markPlayingRow)` (app.js:1997). `emitPlaybackChange` fires on audio `play`/`pause`/`ended`/`loadedmetadata` (app.js:353–356), every `timeupdate` (app.js:362–364), plus explicit emissions in startEpisode/seekTo/stopEpisode — i.e. several times a second while playing. Never rebuilds the list (comment 1552–1554: rebuilding would drop keyboard focus and fight scrolling; 1995–1996 repeats this).

Per tick:
- `readPositions()` once for the whole list (app.js:1556).
- For each drawn row in `rows`:
  - `playing = drawn.key === nowPlaying.key` (note: key match only — a paused current episode still counts as the marked row).
  - Toggle `is-playing` class on the row; toggle play button between `btn-primary` (marked) and `btn-secondary`; button text = `⏸` if `playing && nowPlaying.playing` else `▶` (app.js:1559–1562).
  - **Progress bar** (app.js:1564–1578): `seconds = playing ? audio.currentTime : positionOf(drawn.key, positions)`. Bar is shown for the row being played, and for any row with `seconds > 0 && drawn.duration > 0`. Otherwise an existing track is `remove()`d and nulled. Lazily created on first need: `<div class="ep-progress"><i></i></div>` appended to `ep-main`. Fill width formula: `Math.round(Math.min(1, drawn.duration ? seconds / drawn.duration : 0) * 100)` + `%` (fill child is `<i>`, per the design system's decorative-bar rule).

## 5. renderLibrary() / loadLibrary() / unreachable — app.js:1581–1628

renderLibrary (1581–1602), in order: set `#lib-summary` text = `summaryLine(library)`; `#lib-empty`.hidden = `library.length > 0`; `renderFilters(library)`; reset `rows = new Map()`; read positions once; `shown = library.filter(matchesFilter)`; `#lib-list`.replaceChildren(). If `!shown.length && library.length`: append `<p class="note">` with verbatim text `Keine Folge passt zu diesem Filter.` and return (filter-empty ≠ library-empty). Else append each `episodeRow`, register in `rows`, then `markPlayingRow()`.

- **Sort order**: none client-side — the list renders in server order from `GET /episodes`, which returns newest first (CLAUDE.md API table). Filter changes and playback ticks re-render/update from the cached `library` array without refetching (comment 1426–1427).
- **Summary line** — summaryLine (1464–1470), over the **whole** library, not the filtered view: `''` if empty; else `{folgen} · {hoursAndMinutes(Σ duration)} · {megabytes(Σ size_bytes)}` where folgen = `1 Folge` for exactly one, else `{count(n)} Folgen` (de-DE number formatting).
- loadLibrary (1617–1628): `getJson('/episodes')`; on `null` (non-OK or network failure) → `libraryUnreachable()` (1607–1615): clears rows/summary/filters, hides `#lib-empty`, and shows one `<p class="note">` with verbatim text: `Die Bibliothek lässt sich gerade nicht laden. Die Folgen sind nicht weg — der Server antwortet nur nicht.` On success: `library = payload.episodes || []`, filter self-heal (see §1), `renderLibrary()`.

## 6. Row tap + delete flow — app.js:1544, 1630–1681

- **Row tap**: navigates to `#folge/{key}` (player screen, tab highlight stays on Bibliothek per SCREENS table app.js:29). Play button and × are `stopPropagation`'d exceptions.
- **Delete dialog** (`#remove`, index.html:206–218, a `dialog-backdrop` with `role="dialog" aria-modal="true"`; static fallback title in markup: `Folge löschen?`):
  - askToDelete (1635–1644): sets `#remove-title` = `„{episode.title || 'Diese Folge'}“ löschen?`; `#remove-lede` = verbatim: `Audio und Eintrag verschwinden aus der Bibliothek. Zurückholen lässt sich die Folge nur, indem sie neu synthetisiert wird — und das kostet wieder {euro(episode.cost_eur || 0)}.` (euro = de-DE EUR currency format). Shows dialog, focuses `#remove-cancel`.
  - Buttons (index.html:214–215): `Abbrechen` (`btn-ghost`, id remove-cancel), `Löschen` (`btn-primary`, id remove-go). Escape closes without deleting (app.js:1678–1680); `trapFocus(removal)` (1681).
  - confirmRemoval (1651–1674): **server first** — `DELETE /episodes/{episode.key}`; nothing local is discarded until it answers. On failure: prepend to `#lib-list` a `<p class="note">` verbatim: `„{episode.title || 'Die Folge'}“ konnte nicht gelöscht werden. Sie ist unverändert da.` On success: if `nowPlaying.key === episode.key` → `stopEpisode()`; `forgetPosition(key)`; `forgetPlayerEpisode(key)` (so Back doesn't reopen the deleted episode's player, 1668–1671); `await loadLibrary()`; if currently on `#folge/{that key}` → `location.hash = '#bibliothek'`.

## 7. Empty state — index.html:90–97 (3d)

`<div id="lib-empty" hidden>` shown only when `library.length === 0` (filters row renders nothing then):
- `<p class="lib-lede">` verbatim: `Noch keine Folgen. Was du synthetisierst, liegt danach hier — und bleibt gespeichert.`
- `<div class="ghosts">` containing three empty `<div class="ghost">` placeholders.
- `<a class="btn btn-primary lib-cta" href="#aufnehmen">` verbatim: `Erste Folge aufnehmen`.

## 8. Formatting helpers used above

- `clock(seconds)` — app.js:165–169: `Math.max(0, Math.floor(seconds || 0))`; output `MM:SS`, both zero-padded to 2 via `padStart(2, '0')`; hours roll into minutes (no third field). Used for row duration and meta `data-dur`.
- `shortDate(created)` — app.js:194–200 with `daysAgo` (187–192): parses `new Date(created)`; invalid → `''` (field then drops out of the meta join via filter(Boolean)). Day difference computed between **local midnights**, `Math.round((midnight(now) - midnight(then)) / 86400000)`. `0` → `heute`, `1` → `gestern`, else `DAY.format(date)` where `DAY = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long' })` (app.js:183) → e.g. `9. August` (no year).
- `hoursAndMinutes(seconds)` — app.js:172–176: `minutes = Math.round((seconds||0)/60)`; if `h = Math.floor(minutes/60)` > 0 → `{h} h {minutes % 60} min`, else `{minutes} min`. (Summary line only.)
- `megabytes(bytes)` — app.js:178–180: `COUNT.format(Math.round((bytes||0)/1e6))` + ` MB` — **decimal** megabytes (1e6, not 1024²), rounded to integer, de-DE digit grouping.
- `count(n)` — app.js:139–140: `new Intl.NumberFormat('de-DE')` (thousands separator `.`).
- `euro(n)` — app.js:137–138: `new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' })` (e.g. `0,25 €`). Used in the delete lede.
- All Intl formatters are constructed once at module level (comment 135–136).

## Cross-cutting facts the planner needs

- Module state: `library = []` (1428), `activeFilter = { kind: 'all', value: '' }` (1429), `rows = new Map()` (1432). Filter selection is **not persisted** — page load starts at `Alle`.
- localStorage keys touched by this screen: `url-zu-podcast:positions` (read for Ungehört + progress bars, deleted-from on episode delete).
- The list payload from `/episodes` omits `text` by design; rows never need it (startEpisode works from the list record; the player fetches `/episodes/{key}` itself).
- `„…“` German low-high quotes appear in three strings (play aria-label, delete aria-label, delete dialog title, delete failure note) — reuse character-for-character.

---

<a id="rec-player"></a>

# REC-PLAYER

# Recon: playback / player / prefs / mini-player in frontend/app.js (2008 lines) + frontend/index.html

## 1. nowPlaying

- Declared app.js:219: `const nowPlaying = { key: null, episode: null, playing: false };` — exactly three fields. `episode` holds the full episode record object (list record without `text` when started from a library row; the full record when started from the player or the done card; showRecord upgrades it, see below).
- Writers:
  - `startEpisode()` app.js:301-302 sets `key` + `episode` (only when `!alreadyLoaded(episode)`).
  - `stopEpisode()` app.js:339-341 nulls `key`/`episode`, `playing=false`.
  - `<audio>` listeners app.js:353-355: `play` → `playing=true`; `pause` → `playing=false`; `ended` → `playing=false`. Each emits.
  - `showRecord()` app.js:1958: `if (nowPlaying.key === episode.key) nowPlaying.episode = episode;` — swaps in the full record (with `text`) for a list record.
- Subscription: `listeners` array app.js:224; `onPlaybackChange(fn)` app.js:228-230 pushes; `emitPlaybackChange()` app.js:232-234 calls every listener with `nowPlaying`. Three subscribers registered app.js:1997-1999: `markPlayingRow`, `updatePlayer`, `updateMini` — comment: "All three are updated in place, never rebuilt: this fires several times a second".
- Emit sites: play/pause/ended (353-355), `loadedmetadata` (356), every `timeupdate` (364) — i.e. several times/sec while playing — plus `startEpisode` (316), `seekTo` (330), `stopEpisode` (350).

## 2. startEpisode()

app.js:297-317, signature `startEpisode(episode)` — takes a whole episode object, never a key.
Sequence:
1. `$('#audio-error').hidden = true; playbar.hidden = true;` (298-299)
2. If `!alreadyLoaded(episode)` (300-312):
   - `nowPlaying.key = episode.key; nowPlaying.episode = episode;`
   - `audio.src = `/audio/${episode.key}``; `audio.load()` (explicit, because the src string is unchanged after "Neu synthetisieren" replaced the file);
   - `const resume = positionOf(episode.key);`
   - `audio.currentTime = resume > 0 && resume < episode.duration - 2 ? resume : 0;` (311) — restore happens synchronously BEFORE play; a position within 2 s of the end restarts at 0 ("treat a finished episode as one to hear again").
3. Always: `audio.playbackRate = speed();` (313), `describeToTheSystem(episode)` (314, mediaSession), `audio.play().catch(() => {})` (315, blocked autoplay swallowed), `emitPlaybackChange()` (316).

`alreadyLoaded(episode)` app.js:289-294: `nowPlaying.key === episode.key && !audio.error && Boolean(nowPlaying.episode) && nowPlaying.episode.created === episode.created` — `created` is the field that detects a re-synthesized file under the same key.

Callers/fetching: library row play button (1501-1508) passes the list record (no `text`) — `startEpisode` never fetches. Done card "Anhören" (1209-1213) fetches `/episodes/${audioId}` itself, then `startEpisode(episode); showRecord(episode);` then navigates. Player screen: `showEpisode(key)` (1965-1981) fetches `/episodes/${key}` to draw; `playThisOne`/`seekHere` pass `playerEpisode`.

## 3. Position/speed persistence

- Keys app.js:221-222: `POSITIONS_KEY = 'url-zu-podcast:positions'`, `SPEED_KEY = 'url-zu-podcast:speed'`.
- Positions format: one JSON object `{ "<episode key>": <seconds:number>, ... }` in a single localStorage entry. `readPositions()` 236-242 (parse failure → `{}`); `positionOf(key, positions?)` 247-250 returns 0 unless `typeof seconds === 'number'`; `rememberPosition` 252-258 read-modify-write, quota errors swallowed; `forgetPosition` 260-266 deletes the key (called on episode delete, app.js:1667).
- Throttled write app.js:361-369:
  ```js
  let lastRemembered = 0;
  audio.addEventListener('timeupdate', () => {
    if (!nowPlaying.key) return;
    emitPlaybackChange();
    if (audio.currentTime - lastRemembered > 5 || audio.currentTime < lastRemembered) {
      lastRemembered = audio.currentTime;
      rememberPosition(nowPlaying.key, audio.currentTime);
    }
  });
  ```
  Exact conditions: moved forward MORE than 5 s since last remembered, OR moved backward at all (`currentTime < lastRemembered`). `lastRemembered` is one module-level number, shared across episodes (not per key), never reset by `startEpisode`.
- Unconditional write on pause app.js:370-372: `audio.addEventListener('pause', () => { if (nowPlaying.key) rememberPosition(nowPlaying.key, audio.currentTime); });`
- On `ended` (355): no dedicated write and no `forgetPosition` — handler only sets `playing=false` and emits. (The browser fires `pause` before `ended`, so the pause writer stores the end position; the resume rule at 311 then treats it as finished.)
- Speed format: `String(rate)` under `SPEED_KEY`; `speed()` 276-278 = `Number(localStorage.getItem(SPEED_KEY)) || 1` → default 1.

## 4. Speed control

- `SPEEDS` app.js:269-274, exact list:
  - `{ rate: 1, label: '1,0×' }`
  - `{ rate: 1.25, label: '1,25×' }`
  - `{ rate: 1.5, label: '1,5×' }`
  - `{ rate: 2, label: '2,0×' }`
- UI: a segmented radio group, NOT a cycling button — `speedControl()` app.js:1792-1809: `div.seg.player-speed`, `role="radiogroup"`, `aria-label="Tempo"`, radios `name="player-speed"`, `value=String(rate)`, checked where `rate === speed()`. `change` → `setSpeed(rate)` (280-283: stores + sets `audio.playbackRate` immediately). Default 1. Also applied in `startEpisode` (313).

## 5. Player screen

`renderPlayer(episode)` app.js:1884-1947. Rebuilt only when `playerKey` changes (`showEpisode` short-circuit 1967). Module state 1710-1716: `playerKey, playerEpisode, playerBars, playerChapterRows, playerClock, playerButton`.

- `playerTime()` 1721-1723: `nowPlaying.key === playerKey ? audio.currentTime : positionOf(playerKey)` — a cold-opened screen shows the remembered position without starting audio.
- Tags row 1891-1897: language tag (`LANGUAGE_TAGS`), voice tag, persona tag only if persona !== 'voll', duration as `clock(episode.duration)`.
- Title 1899: `episode.title || episode.host || 'Ohne Titel'`. Sub line 1901-1918: source link text `episode.host || episode.url`, `target="_blank" rel="noopener noreferrer"`; date `abgerufen am ${longDate(created)}`, joined with ` · ` when a source precedes it.
- Waveform 1767-1790: `role="slider"`, `aria-label="Position in der Folge"`. Bars from `episode.peaks`, or 64 bars of value 50 if absent. Height: `10 + Math.round(Math.min(100, Math.max(0, peak)) * 0.3)` px → 10–40 px. Click-to-seek: geometry measured across the first and last bar's rects (not the flex container); `seekTarget(clientX, rect, total)` 1703-1705 clamps to [0, total]; goes through `seekHere`.
- Played state: `playedBars(count, time, total)` 1687-1690 = `Math.round(clamp01(time/total) * count)` bars get `.is-played` (1741-1742).
- Transport 1926-1937: play button `btn btn-primary btn-play`, glyphs `'▶'`/`'⏸'`, aria-label `'Abspielen'`/`'Pause'` (1747-1748); back button label `'−15 s'` → `seekHere(playerTime() - 15)`; forward label `'+30 s'` → `seekHere(playerTime() + 30)`. `seekTo` 325-331 clamps to `[0, episode.duration]`.
- `playThisOne()` 1757-1760: `!alreadyLoaded(playerEpisode)` → `startEpisode` else `togglePlay`. `seekHere(seconds)` 1762-1765: if not loaded, `startEpisode` first, then `seekTo` — a chapter click on a cold screen starts playback.
- Clock 1744: `` `${clock(time)} / ${clock(total)}` ``; `clock()` 165-169: `mm:ss`, both zero-padded to 2, hours roll into minutes. Initial placeholder `'00:00 / 00:00'` (1928).
- Chapters: heading `'Kapitel'` (1813). Row = `<time>` with `clock(chapter.start)` + `dateTime = PT{round(start)}S` + `<span>` title; click / Enter / Space → `seekHere(chapter.start)`; `tabIndex = 0` (1815-1830). Active chapter: `currentChapter(chapters, time)` 1695-1701 — last index with `chapters[i].start <= time`; `-1` before the first chapter highlights nothing; `updatePlayer` toggles `.is-current` (1750-1751).
- Transcript panel 1835-1882: heading `'Text zum Mitlesen'`; paragraphs = `episode.text.split(/\n\s*\n/)`, trimmed, empty skipped. Missing text note: `'Für diese Folge wurde der gesprochene Text nicht mitgespeichert.'` No-chapters note (below transcript): `'Für diesen Artikel hat das Modell keine Abschnitte markiert.'` Download link `'MP3 laden'`, `href=/audio/{key}`, `download="${episode.title || 'folge'}.mp3"`.
- On ended: nothing player-specific — `ended` listener (355) sets `playing=false`, emit flips button to `'▶'`. No auto-advance, no position reset.
- Gone/cold-open: `showEpisode(key)` 1965-1981 — fetch `/episodes/{key}`; if the hash param changed while fetching, abort; `null` → show `#player-gone` panel. `forgetPlayerEpisode(key)` 1728-1733 clears `playerKey` after a delete so Back doesn't redraw a deleted episode.

## 6. "Neu synthetisieren"

- Location: player transcript panel actions, app.js:1871-1878 — `el('button', 'btn btn-ghost', 'Neu synthetisieren')`.
- Click handler: `location.hash = '#aufnehmen';` then `start(url, voice, language, persona || 'voll', true)` — the episode's OWN url/voice/language/persona (destructured 1870), `persona || 'voll'` because pre-persona records carry none. Fifth arg `force = true`.
- Request: `start()` (629-670) → `POST /process` body `{ url, voice, language, persona, force }` with `force: true`. Semantics (comment 1867-1869 + CLAUDE.md): buy the speech again for an already-stored episode; goes through the approval gate like any job.
- After: `attach(job_id)` (683-688) → sessionStorage `'url-zu-podcast:job'`, poll every `POLL_MS = 1000` ms (`AWAIT_POLL_MS = 10000` while `awaiting`). No confirm of its own before sending; the standard approval dialog appears when the job reaches `awaiting` (unless `synthesis_eur < askAbove()`).
- `restartHandler` (1005-1013) deliberately NEVER passes `force` — retrying a failed forced run returns the stored episode; "Neu synthetisieren" is the only path that buys again.

## 7. Prefs

- `PREFS_KEY = 'url-zu-podcast:prefs'` app.js:497; `PREFS_FIELDS = ['voice', 'language', 'persona']` (498). Value: JSON object of radio values, e.g. `{"voice":"Iapetus","language":"de","persona":"voll"}`.
- `currentPrefs()` 500-507 reads `#voice input:checked` etc. `rememberPrefs()` 512-516 writes on EVERY change (change listener on `#prefs-panel` 596-599, also redraws line); no Save button. `restorePrefs()` 523-537: parse (failure → `{}`); per field, loop radios and check the one whose `value ===` stored value; a stored value matching no radio is ignored → the HTML-default stays checked (never nothing; `start()` would read `null.value`). Called before `route()` at 2004-2005.
- Option lists (frontend/index.html, radios keep ids/names/values the rest of app.js reads):
  - Stimme (label index.html:241; group `#voice` 242): `value="Iapetus"` label `Iapetus` (checked = default); `value="Umbriel"` label `Umbriel` (243-244).
  - Ausgabesprache (label 248; group `#language` 249): `value="de"` label `Deutsch` (checked); `value="en"` label `English`; `value="fr"` label `Français` (250-252).
  - Stil (label 256; group `#persona` 261): `value="voll"` label `Ausführlich` (checked); `value="kurz"` label `Kurz`; `value="begeistert"` label `Begeistert` (262-264). NOTE: the radio shows `Kurz`, but everywhere else uses `PERSONA_LABELS.kurz = 'Kurzfassung'` (app.js:1412-1416) — deliberate, to fit three options in a 390 px row (index.html comment 257-260).
- Display tables app.js: `LANGUAGE_TAGS` 1399-1403: `de {name:'Deutsch', tag:'tag-accent-2'}`, `en {name:'English', tag:'tag-accent'}`, `fr {name:'Français', tag:'tag-neutral'}`; fallback `{name: code || '', tag:'tag-neutral'}` (1405-1407). `PERSONA_LABELS` 1412-1416: `voll:'Ausführlich', kurz:'Kurzfassung', begeistert:'Begeistert'`; `personaOf(episode) = episode.persona || 'voll'` (1418-1420); `personaLabel` falls back to the code.
- Summary line: `drawPrefsLine()` 542-546: `[voice, languageTag(language).name, personaLabel(persona)].filter(Boolean).join(' · ')` → e.g. `Iapetus · Deutsch · Ausführlich`, into `#prefs-line` (button `#prefs`, index.html:47-49, `aria-expanded`/`aria-controls="prefs-panel"`).
- Sheet: `#prefs-sheet` (index.html:229-276), a bottom sheet at EVERY width; title `Feineinstellung` (234); close button `Fertig` (237, closes only — everything already applied/stored). openPrefs 563-572 focuses first checked input; closePrefs 574-583 refocuses `#prefs` unless disabled; scrim click closes only on the backdrop itself (590-592); Escape closes (605-607); focus-trapped (601); `setBusy(true)` closes it (465-473).

## 8. askAbove / "nicht mehr fragen"

- `THRESHOLD_KEY = 'url-zu-podcast:ask-above'` app.js:83 (localStorage, outlives the tab). `MUTE_BELOW = 0.25` (88).
- `askAbove()` 784-788: `Number(localStorage.getItem(THRESHOLD_KEY))`; finite AND > 0 → that value, else 0. Default (key absent) = 0 = always ask.
- Auto-approve: `reconcile(job)` 851-861 — when `job.state === 'awaiting'`: `if (job.synthesis_eur < askAbove()) answer(true)` silently (strict `<`), `else openApproval(job)`. Guard `answeredJobId` (792) prevents re-fires per poll.
- UI 1 — approval dialog checkbox (index.html:192-195): `<input type="checkbox" id="approve-mute">` label `Unter <span id="approve-threshold"></span> nicht mehr fragen` (threshold filled with `euro(MUTE_BELOW)` = `0,25 €`, app.js:811). If checked at answer time — either answer — stores `String(MUTE_BELOW)` (833-835).
- UI 2 — prefs sheet checkbox (index.html:272-274): `<input type="checkbox" id="ask-always" checked>` label `Auch unter <span id="ask-threshold"></span> nach dem Preis fragen`. `drawAskLine()` 553-556 sets `#ask-threshold` to `euro(MUTE_BELOW)`, `checked = askAbove() === 0`, re-read each time the sheet opens (so the dialog's write and this stay in sync). Change 558-561: checked → `removeItem(THRESHOLD_KEY)`; unchecked → `setItem(THRESHOLD_KEY, String(MUTE_BELOW))`.
- Approval dialog copy (openApproval 794-816; markup index.html:173-202): title `` `Rund ${euro(job.synthesis_eur)} synthetisieren?` ``; lede `` `${count(job.chars)} Zeichen, geschätzt ${estimatedMinutes(job.words)} Audio. Der Text ist schon abgerufen und kostet nichts mehr; bezahlt wird nur die Stimme.` ``; cost rows: static `Text (Cache-Treffer)` / `0,00 €`, and `` `Sprachsynthese, ${job.voice} · ${personaLabel(personaOf(job))}` `` / `euro(job.synthesis_eur)`; buttons `Abbrechen` (ghost) / `Synthetisieren` (primary, focused). `estimatedMinutes(words)` 150-154: `` `${low}–${low + 1} Minuten` `` with `low = max(1, floor(words / WORDS_PER_MINUTE))`, `WORDS_PER_MINUTE = 135 / 1.2` (= 112.5, app.js:146).

## 9. Mini-player

- Markup index.html:150-157: `div.mini#mini[hidden]` containing `button.btn.btn-primary#mini-toggle` (aria-label `Abspielen oder anhalten`, initial `▶`), `div.ep-main` with `a.ep-title#mini-title` + `div.ep-progress > i#mini-fill`, and `span.mini-time#mini-time`. Lives outside `<main>`/every section; below 720 px only (app.css hides it wider — app.js comment 417).
- Visibility rule `miniShouldShow()` app.js:425-429: `Boolean(nowPlaying.key) && parseHash().screen !== 'folge'` — paused counts ("the pill is how playback is resumed"); hidden on the player screen. Route changes re-evaluate via `route()` → `updateMini()` (63-65).
- `updateMini()` 431-450 (in-place, runs on every playback notification): `mini.hidden = !show`; toggles class `has-mini` on `.app` (bottom padding for content clearance); title text `episode.title || episode.host || 'Ohne Titel'`; `title.href = `#folge/${nowPlaying.key}`` (keyboard path); toggle glyph `nowPlaying.playing ? '⏸' : '▶'`; bar `total = episode.duration || audio.duration || 0`, `fill.style.width = `${Math.round(Math.min(1, audio.currentTime / total) * 100)}%`` (0% if total 0); clock `clock(audio.currentTime)` (mm:ss).
- Tap targets: `#mini-toggle` click 452-457 — `event.stopPropagation()` then `togglePlay()` (no navigation); pill click 459-461 — `location.hash = `#folge/${nowPlaying.key}``. Title link lands on the same screen.

## Adjacent facts the port must not lose

- `togglePlay()` 320-323; `seekTo()` 325-331 clamps and emits; `stopEpisode()` 335-351 also clears mediaSession metadata and sets `playbackState='none'`.
- mediaSession (`describeToTheSystem` 378-397): metadata `{title: episode.title, artist: episode.host, album: 'URL zu Podcast'}`; handlers: `seekbackward` −15 s, `seekforward` +30 s (same amounts as on-screen transport), `seekto` → `details.seekTime`.
- Audio load-failure copy 404-411 (shown in `#audio-error` inside `#playbar`): `'Die Folge lässt sich nicht laden. Vermutlich liegt die Datei nicht mehr auf dem Server — ein neuer Lauf erzeugt sie wieder.'` Guard: ignores the error fired by `stopEpisode` emptying `src` (405).
- Library row play button 1499-1509: `alreadyLoaded(episode) ? togglePlay() : startEpisode(episode)` — list record has no `text`, and a row needs none. Row glyph/bar updates in `markPlayingRow` 1555-1579: playing row uses live `audio.currentTime`, others use stored positions; bar removed when neither playing nor part-heard.
- Deleting the playing episode (confirmRemoval 1651-1674): server first; then `stopEpisode()`, `forgetPosition(key)`, `forgetPlayerEpisode(key)`, reload library, and if the player hash shows it, `location.hash = '#bibliothek'`.
- "Ungehört" filter = `positionOf(key) === 0` (1453).
- All localStorage keys in the file: `'url-zu-podcast:positions'`, `'url-zu-podcast:speed'`, `'url-zu-podcast:prefs'`, `'url-zu-podcast:ask-above'`; sessionStorage: `'url-zu-podcast:job'` (app.js:80).
---

<a id="rec-expo"></a>

# REC-EXPO

# expo-app/ recon report

On-disk paths use `-tabs-`/`-key-`; README.md:18-20 instructs renaming to `app/(tabs)/` and `app/folge/[key].tsx` when copying onto a generated project. There is **no package.json, app.json, tsconfig, or assets/ directory** — this is a file drop onto `npx create-expo-app --template tabs`, not a runnable project. `app/_layout.tsx:11-13` requires `../assets/fonts/*.ttf` that do not exist, so the bundle fails until fonts are supplied.

## 1. Per-file inventory

### README.md (127 lines) — doc, STALE (see §2d)
Setup: create-expo-app tabs template, then `npx expo install expo-audio expo-clipboard expo-router react-native-gesture-handler react-native-reanimated @react-native-async-storage/async-storage` (line 12). `EXPO_PUBLIC_API_BASE=http://192.168.1.20:8000` in `.env` (line 23). Records Spike-1 findings: expo-audio plugin `"plugins": [["expo-audio", { "enableBackgroundPlayback": true }]]` (line 54); ATS exception JSON for dev over plain http (lines 101-106); Expo Go cannot test background audio — dev client required (lines 109-113); `/audio/{key}` answers Range requests with 206 (lines 115-117); artwork question open (lines 119-122). Fonts: "copy them from `frontend/fonts/` into `assets/fonts/`" (lines 124-127).

### app/_layout.tsx (30 lines) — complete, but registers two phantom routes
Default export `RootLayout()`. Loads fonts `Caprasimo_400Regular` ← `../assets/fonts/Caprasimo-Regular.ttf`, `Figtree_400Regular` ← `Figtree-Regular.ttf`, `Figtree_600SemiBold` ← `Figtree-SemiBold.ttf` (11-13). `useEffect(() => { initAudio(); usePrefs.getState().restore(); }, [])` (16). Stack screens: `(tabs)`, `folge/[key]` (slide_from_right), **`onboarding` (25) and `anmelden` (26) — no such files exist anywhere** (strip, §3). `StatusBar style="dark"`; contentStyle backgroundColor `color.bg`. No `GestureHandlerRootView` anywhere in the codebase (relevant to Swipeable in EpisodeRow).

### app/-tabs-/_layout.tsx (37 lines) — complete
Default export `TabLayout()`. Dead duplicate import line 3: `import { Tabs as _ } from 'expo-router';`. Tab bar: activeTint `color.accent700`, inactiveTint `color.neutral600`, `height: 83, paddingTop: 8`, label `fontFamily: font.body, fontSize: 10.5`. Tabs verbatim: `'Bibliothek'` (icon `library`), `'Aufnehmen'` (icon `link`), `'Einstellungen'` (icon `sliders`). `<MiniPlayer />` mounted outside the navigator (31-34) so tab switches cannot unmount it; it is inside `(tabs)`, so the pushed `folge/[key]` screen covers it (matches web: no mini on player screen).

### app/-tabs-/index.tsx (59 lines) — partial
Default export `Bibliothek()`. `FILTERS = ['Alle', 'Ungehört', 'Deutsch', 'English', 'Iapetus'] as const` (10). Loads via `api.episodes()` on every focus (`useFocusEffect`, 22); pull-to-refresh. Header verbatim: `Bibliothek`; meta line ``{episodes.length} Folgen · {Math.floor(total / 3600)} h {Math.round((total % 3600) / 60)} min · {Math.round(mb)} MB`` where total sums `e.duration`, mb sums `e.size_bytes / 1e6` (24-25, 37). **Filter chips render and hold state but the list is never filtered** — `data={episodes}` unfiltered (29); `filter` state (14) is only used for chip styling. TODO verbatim (54-55): `// TODO empty state (design 1m): keep the heading, one sentence, three` / `// dashed ghosts, one primary action. Never a blank screen.` — `ListEmptyComponent={null}` (56). `contentContainerStyle paddingBottom: 160`.

### app/-tabs-/aufnehmen.tsx (108 lines) — partial
Default export `Aufnehmen()`. **There is no submit control for the typed URL**: the `TextInput` (60-75, placeholder `https://…`, `inputMode="url"`) has no `onSubmitEditing` and no button — the only way to start a job is the clipboard card. Clipboard read on focus (`useFocusEffect`, 24-29): accepts `/^https?:\/\//` and `text !== url`. Card copy verbatim: kicker `IN DER ZWISCHENABLAGE` (52), button `Diesen Artikel aufnehmen` (55). Hero verbatim: `Ein Link.{'\n'}Fünf Minuten Hören.` (45); sub: `Artikel einfügen, zuhören. Fertige Folgen bleiben gespeichert.` (47). Footer note verbatim (89-90): `Nicht jede Seite lässt sich abrufen. Wenn nicht, gibt es eine Fehlermeldung statt eines erfundenen Artikels.` `start(target)` (33-39) calls `api.process({url, voice, language, persona, confirm: true})` then `stop.current = pollJob(job_id, setJob, () => {})` — poll failures silently swallowed; `start` has no try/catch (a rejected /process is an unhandled rejection). `busy = job?.state === 'running' || 'pending'` (41) — during `awaiting` the input is re-enabled. Poll stopped on unmount (31). TODO verbatim (83-86): `TODO job card: running (1i) / done (1j top) / error (1j bottom). The error message is job.error, shown verbatim in English, with one German line of context underneath and a recovery action per error_kind.` — **no job card is rendered at all** for running/done/error. Prefs line opens `<Sheet title="Feineinstellung">` whose body is only the comment `{/* three full-width segmented controls, 46px options — see design 1g */}` (94) — **the prefs sheet is empty**; placeholder comment `{/* chevron-right, rotates 90° when open */}` (80). CostSheet shown when `job?.state === 'awaiting'`, `onAnswer={(ok) => api.confirm(job.job_id, ok)}` (97-99) — no askAbove auto-confirm logic anywhere.

### app/-tabs-/einstellungen.tsx (30 lines) — stub
Default export `Einstellungen()`; local `Tile`. TODO verbatim (2-3): `// TODO: the seven-day bar chart, the three preference rows opening the same` / `// Sheet as Aufnehmen, the threshold row, storage, sign-out.` Renders heading `Einstellungen` and two tiles with **hardcoded fake data** (12-13): `KOSTEN AUGUST` / `1,14 €` / `2 h 51 Audio` and `CACHE SPART` / `0,38 €` / `9 Treffer` (green tone `color.a2_100`/`a2_700`). No backend route feeds these; nothing else implemented.

### app/folge/-key-.tsx (254 lines) — UI complete, two seek bugs (§2b), sleep timer inert
Default export `Folge()`; local `SkipGlyph`. Header comment (3-9): reads only fields on `backend/store.py :: Episode`; "There is no audio_id on the record — the MP3 is filed under `key`." Constants: `SPEEDS = [1, 1.25, 1.5, 2] as const` (20), `SLEEP_MINUTES = [15, 30, 45] as const` (21). Fetches `api.episode(key)` (32, no .catch). `LANG = { de: 'Deutsch', en: 'English', fr: 'Français' }` (196). Tags: language label, `episode.voice`, `clock(episode.duration)`. Sub line: `{episode.host} · {new Date(episode.created).toLocaleDateString('de-DE', { day: 'numeric', month: 'long' })}` (63). Time row: `{clock(at)}` and `−{clock(remaining)}` — the minus is U+2212 (75). Transport: skip(-15) / play-pause 66pt / skip(30); skips are 48pt boxes around 27pt glyphs (RotateCcw/RotateCw with the number inside, `skipNumber` fontSize 8.5). Speed pill cycles SPEEDS on tap, label `{String(speed).replace('.', ',')}×` (comma decimal, U+00D7). Sleep pill cycles off→15→30→45→off, label `'Timer'` or `` `${sleep} min` `` (114-121) — **client state only, no countdown, never pauses anything**. Share pill `'Teilen'`: `Share.share({ url: episode.url, message: episode.title })` (124). Segmented control (only when `chapters.length > 0`): `'Kapitel'` / `'Text zum Mitlesen'` (139); no chapters → transcript takes the whole screen, no empty chapter block (131-133). Active chapter = last with `at >= c.start` (39-42); chapter rows show `clock(c.start)` + title + play glyph on active. Transcript branch comment (164-172): NOT IN THE RECORD — no character/byte offsets, so no follow-along/highlighting without a backend change; "Do not fake it." Scrub: `onScrub={setScrub}`, `at = scrub ?? position` (35). Deferred import at line 194 (`RotateCcw as RotateCcwIcon, RotateCw as RotateCwIcon`). SkipGlyph renders the lucide icons with default size (24) — no size/color props passed (186-188).

### components/CostSheet.tsx (45 lines) — complete except threshold toggle
Default export `CostSheet({ job, onAnswer }: { job: Job; onAnswer: (proceed: boolean) => void })`; local `Row`. Sheet title verbatim: `` `Rund ${euro(job.synthesis_eur)} synthetisieren?` `` (15). Body verbatim (17-18): `Der Text steht schon und war kostenlos. Bezahlt wird jetzt nur die Sprachausgabe — {job.chars.toLocaleString('de-DE')} Zeichen.` Rows: label `'Text (Cache-Treffer)'` if `job.text_from_cache` else `'Text'`, value `euro(job.cost_eur - job.synthesis_eur)`, green when cached (21); `` `Synthese · ${job.voice}` `` / `euro(job.synthesis_eur)` (22). Buttons: `Synthetisieren` (accent pill, hit.primary), `Abbrechen` (text). Backdrop/`Fertig` close → `onAnswer(false)`. Placeholder comment verbatim (24): `{/* toggle: "Unter 0,25 € nicht mehr fragen" → prefs.set({ askAbove: 0.25 }) */}` — toggle not implemented; `usePrefs()` imported (13) but its value unused.

### components/EpisodeRow.tsx (56 lines) — complete (contains swipe-to-delete, §3)
Default export `EpisodeRow({ episode, onDeleted }: { episode: Episode; onDeleted: () => void })`. `Swipeable` (react-native-gesture-handler) with right action 88pt wide `color.error` `'Löschen'` button → `Alert.alert('Folge löschen?', 'Beim nächsten Mal muss sie wieder synthetisiert werden.', [{ text: 'Abbrechen', style: 'cancel' }, { text: 'Löschen', style: 'destructive', ... }])` → `api.remove(episode.key); onDeleted()` (16-21). Row tap → `router.push(`/folge/${episode.key}`)`; inner 46pt round play button → `isCurrent ? toggle() : load(episode)`; glyphs `'❙❙'` / `'▶'` as text (45). The play Pressable is **nested inside** the row Pressable (32/36) — MiniPlayer's own comment says the button "must not be nested in the same pressable as the row", which MiniPlayer honors and this file does not. Meta line: `{episode.host} · {episode.voice} · {clock(episode.duration)}`.

### components/Icon.tsx (11 lines) — complete
Named export `Icon({ name, color, size = 23 }: { name: keyof typeof MAP; color?: string; size?: number })`, strokeWidth 2.2. MAP: library→Library, link→Link2, sliders→SlidersHorizontal, play→Play, pause→Pause, trash→Trash2, chevron→ChevronRight (lucide-react-native). Comment line 3: `//   npx expo install lucide-react-native react-native-svg` — the install command README omits.

### components/MiniPlayer.tsx (39 lines) — complete
Default export `MiniPlayer()`. Returns null when no `episode` in player (paused episodes still show — matches web). Absolute, `left/right: space.s3, bottom: 96`, pill radius, `color.surface`, shadow (shadowColor `#2e2b25`, opacity 0.16, radius 10, offset {0,3}, elevation 4). 40pt play/pause button (`'❙❙'`/`'▶'` text glyphs) → `toggle`; separate flexed Pressable (title + 3pt progress bar `pct = min(1, position / max(1, duration))`) → `router.push(`/folge/${episode.key}`)`; right: `clock(position)` tabular-nums.

### components/Sheet.tsx (30 lines) — complete
Default export `Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode })`. RN `Modal transparent animationType="slide"`, backdrop `rgba(32,30,29,0.32)` press-to-close, top radii 39.2, grip bar 38×4, title row with `'Fertig'` (Caprasimo 14, accent) that only closes. Header comment claims "Slides up in 180ms; respects reduce-motion" — implementation is system Modal animation, no reduce-motion handling.

### components/Waveform.tsx (157 lines) — complete geometry, broken input (§2a)
Named export `resample(peaks: number[], bars: number): number[]` — more peaks than bars: bucket-MAX; fewer: nearest neighbour `src[Math.floor((i * src.length) / bars)]`; empty peaks: 64-element array of `FALLBACK_PEAK` 50. Default export `Waveform({ peaks, position, duration, onSeek, onScrub }: { peaks: number[]; position: number; duration: number; onSeek: (seconds: number) => void; onScrub?: (seconds: number | null) => void })`. Constants: `BAR = 3; GAP = 2; PITCH = 5; MIN_H = 10; MAX_H = 40; FALLBACK_PEAK = 50`. `bars = Math.max(1, Math.floor((width + GAP) / PITCH))` (89); `stripWidth = bars * PITCH - GAP` (91); `heightOf = MIN_H + round(clamp(peak,0,100) * 0.3)` (73-74). secondsAt: `x <= 0 → 0; x >= stripWidth → max(0, duration - 0.25); else (x / stripWidth) * duration` (93-98). Drag scrubs continuously via `onScrub`, commits `onSeek` on release, `onScrub(null)` on release/terminate. `playedBars = Math.round((at / duration) * bars)` (119). hitSlop `{top: 12, bottom: 12}` (131). `accessibilityLabel="Position in der Folge"` (124). Played `color.accent`, unplayed `color.neutral400`; `overflow: 'hidden'` clips the last partial bar.

### lib/api.ts (113 lines) — complete (see §4)

### lib/player.ts (115 lines) — partial (see §5; bugs §2c and extra findings)

### lib/prefs.ts (40 lines) — complete, unvalidated restore
Exports: `PERSONA_LABELS: Record<Persona, string>` = `{ voll: 'Ausführlich', kurz: 'Kurzfassung', begeistert: 'Begeistert' }` (10-12); `LANGUAGE_LABELS: Record<Language, string>` = `{ de: 'Deutsch', en: 'English', fr: 'Français' }` (13-15); `usePrefs` zustand store — state `{ voice: Voice; language: Language; persona: Persona; askAbove: number; set: (patch: Partial<State>) => void; restore: () => Promise<void> }`, defaults `voice: 'Iapetus', language: 'de', persona: 'voll', askAbove: 0` (25); `set` persists `{voice, language, persona, askAbove}` to AsyncStorage key `'url-zu-podcast:prefs'` (8, 30); `restore()` does `if (raw) set(JSON.parse(raw))` (32-35) — **no validation**: a stored value the app no longer offers is applied, unlike the web app which ignores it (CLAUDE.md). `prefsLine(s: Pick<State, 'voice' | 'language' | 'persona'>): string` = `[s.voice, LANGUAGE_LABELS[s.language], PERSONA_LABELS[s.persona]].join(' · ')` (39-40). `askAbove` is stored but nothing reads it (CostSheet threshold logic unimplemented).

### theme.ts (54 lines) — complete (see §7)

## 2. The four suspected bugs

### (a) Waveform.tsx stale PanResponder — CONFIRMED
`pan` is `useRef(PanResponder.create({...})).current` (Waveform.tsx:100-116), created once on first render. Its handlers close over that render's `secondsAt` (93-98), which closes over that render's `stripWidth` (91). On first render `width` state is 0 (85) → `bars = max(1, floor((0+2)/5)) = 1` (89) → `stripWidth = 1*5-2 = 3` (91). So every tap/release with `locationX >= 3` hits the `x >= stripWidth` branch (96) and seeks to `duration - 0.25` — the end. `widthRef` exists (87) and is written in onLayout (126) but **never read**. Additionally the closure captures the first-render `onSeek`/`onScrub` props: `onScrub={setScrub}` is stable, but `onSeek` in folge is an inline arrow over `isThisOne` (folge:71), so even with the width fixed, later taps would still see a stale `isThisOne`.
**Minimal fix:** make `secondsAt` read `widthRef.current` at call time (derive `bars`/`stripWidth` inside it from the ref), and route the props through refs updated every render (`const seekRef = useRef(onSeek); seekRef.current = onSeek;` same for `onScrub`), with the PanResponder calling `seekRef.current(...)` / `scrubRef.current?.(...)`. `duration` is fixed for the component's lifetime in the only call site (folge renders Waveform only after the episode fetch), but putting it in a ref too costs nothing.

### (b) folge seek-before-load — CONFIRMED, two sites
folge/-key-.tsx:71: `onSeek={(sec) => { if (!isThisOne) load(episode); seekTo(sec); }}` and :153: `onPress={() => { if (!isThisOne) load(episode); seekTo(c.start); }}`. `load` is async (player.ts:46-84) and not awaited; `seekTo` (player.ts:87) dereferences the module-level `player`, which at that instant is still the **old** player (or null) — the new one is assigned at player.ts:51 only after `await readPosition(...)` (47) resolves. Then load's own `if (resume > 0) player.seekTo(resume)` (53) wins. Net effect: tapping the waveform or a chapter of a not-yet-loaded episode plays from the stored resume position, and the tapped time is applied to the wrong (dying) player.
**Minimal fix:** `async (sec) => { if (!isThisOne) await load(episode); seekTo(sec); }` at both sites (await completes before seeking the new player); cleaner variant: extend `load(episode, startAt?: number)` so the tapped time replaces the resume seek and there is no double seek. Note fix (a) must carry the corrected `onSeek` through the ref, or the waveform site stays broken anyway.

### (c) speed persisted, never restored — CONFIRMED
player.ts:89: `setSpeed(rate) { if (player) player.playbackRate = rate; set({ speed: rate }); AsyncStorage.setItem(SPEED, String(rate)); }` writes key `'url-zu-podcast:speed'` (11). No `getItem(SPEED)` exists anywhere; store initializes `speed: 1` (44); `initAudio()` (23-29) does not touch it. After an app restart playback is always 1×.
**Minimal fix:** restore once at startup — e.g. in `initAudio()` or a `restore()` called from app/_layout.tsx:16: `const raw = await AsyncStorage.getItem(SPEED); if (raw) usePlayer.setState({ speed: Number(raw) });`. `load()` already applies `get().speed` to every new player (player.ts:52), so restoring the store value suffices.

### (d) README staleness — CONFIRMED, four gaps
1. Install line (README.md:12) omits **`lucide-react-native`** and **`react-native-svg`** — required by components/Icon.tsx:4 and app/folge/-key-.tsx:14,194 (Icon.tsx:3 even carries the correct command: `npx expo install lucide-react-native react-native-svg`).
2. Omits **`zustand`** — imported by lib/player.ts:7 and lib/prefs.ts:5 (player.ts:7 comment offers `useSyncExternalStore` as an alternative, but the code as written needs zustand).
3. Lists **`react-native-reanimated`**, which no file imports (the legacy `Swipeable` used in EpisodeRow.tsx:5 does not need it).
4. Fonts section (README.md:124-127) says copy "the same two files" from `frontend/fonts/` — but that directory holds only `caprasimo-latin.woff2` and `figtree-latin.woff2`. app/_layout.tsx:11-13 requires **three TTFs** (`Caprasimo-Regular.ttf`, `Figtree-Regular.ttf`, `Figtree-SemiBold.ttf`); expo-font on native does not load woff2, and Figtree-SemiBold has no source file in the repo at all. Fonts must be obtained separately (Google Fonts downloads or `@expo-google-fonts/caprasimo` + `@expo-google-fonts/figtree`).
Also unmentioned: `GestureHandlerRootView` (needed for Swipeable; appears nowhere in the code).

## 3. Design inventions to STRIP

- **Sleep timer**: app/folge/-key-.tsx:21 (`SLEEP_MINUTES`), :29 (`sleep` state), :113-122 (the pill, copy `'Timer'` / `` `${sleep} min` ``), `Clock` import :14, comment :100. Inert — no countdown exists.
- **Share button**: app/folge/-key-.tsx:124-127 (`Share.share({ url: episode.url, message: episode.title })`, label `'Teilen'`), `Share` import :12, `Share2` import :14, comments :101-102.
- **Clipboard card on Aufnehmen**: app/-tabs-/aufnehmen.tsx:1-2 (comment "variant 2b"), :6 (`expo-clipboard` import), :17 (`clip` state), :24-29 (focus-time clipboard read), :50-58 (card: `IN DER ZWISCHENABLAGE`, `Diesen Artikel aufnehmen`). Plus `expo-clipboard` in README.md:12. Note: stripping it removes the app's **only** job-start control until a submit affordance for the typed URL is added (§1 aufnehmen).
- **Swipe-to-delete**: components/EpisodeRow.tsx:5 (`Swipeable` import), :24-31 (renderRightActions, `'Löschen'`); comments EpisodeRow.tsx:1-2, index.tsx:1, README.md:42. The delete confirm Alert (:16-21) may survive under a different trigger — the copy is real behavior. Stripping Swipeable removes the only react-native-gesture-handler usage.
- **Usage tiles / seven-day chart**: app/-tabs-/einstellungen.tsx:11-14 (hardcoded `KOSTEN AUGUST`/`1,14 €`/`2 h 51 Audio`, `CACHE SPART`/`0,38 €`/`9 Treffer`), :19-30 (`Tile`), :1-3 (comment naming the seven-day bar chart). No backend route exists for any of it.
- **Onboarding**: app/_layout.tsx:25 (`<Stack.Screen name="onboarding" options={{ animation: 'fade' }} />`) — no file.
- **Sign-in**: app/_layout.tsx:26 (`<Stack.Screen name="anmelden" options={{ animation: 'fade' }} />`) — no file.
- Borderline: index.tsx:10 filter chips `['Alle', 'Ungehört', 'Deutsch', 'English', 'Iapetus']` — the web app does have an Ungehört filter, so not pure invention, but here the filter is never applied to the data.

## 4. lib/api.ts

**Base URL** (line 4): `const BASE = process.env.EXPO_PUBLIC_API_BASE ?? 'http://localhost:8000';` — env var at build time, localhost fallback (which on a phone is the phone; README warns).

**Types:**
- `Voice = 'Iapetus' | 'Umbriel'` (6); `Language = 'de' | 'en' | 'fr'` (7); `Persona = 'voll' | 'kurz' | 'begeistert'` (8)
- `JobState = 'pending' | 'running' | 'awaiting' | 'done' | 'error' | 'cancelled'` (10)
- `ErrorKind = 'retrieval' | 'auth' | 'permission' | 'synthesis' | 'too_long'` (11) — includes `'permission'`, which CLAUDE.md's list omits but the backend really emits (backend/jobs.py:53 `errors.NOT_PERMITTED: "permission"`, :99). api.ts is correct; the CLAUDE.md list is stale.
- `JobSnapshot` (17-39): `state: JobState; stage: string; progress: number; has_text: boolean; url: string; voice: Voice; language: Language; persona: Persona; title: string; host: string; words: number; chars: number; longest_seconds: number; ceiling_seconds: number; chunks_done: number; chunks_total: number; text_from_cache: boolean; queued: boolean; cost_eur: number; synthesis_eur: number; elapsed: number; audio_id?: string; error?: string; error_kind?: ErrorKind`. Doc comments: longest/ceiling "are decided server-side — quote them, never re-derive them: the too_long card states these two numbers"; `queued` is "NOT a state of its own — the card keeps the running shape and changes its words"; no job_id in the snapshot.
- `Job = JobSnapshot & { job_id: string }` (42) — pollJob/status attach it.
- `Chapter = { title: string; start: number }` (44)
- `Episode` (46-58): `key: string; url: string; host: string; title: string; created: string; voice: Voice; language: Language; persona: Persona; chars: number; words: number; duration: number; size_bytes: number; cost_eur: number; peaks: number[]; chunk_seconds: number[]; chapters: Chapter[]; text?: string` — deliberately **no audio_id**; the MP3 is filed under the store key, audio URL built from `episode.key`.

**Fetch helper** (60-72): `json<T>(path, init?)` — always sets `Content-Type: application/json`; on !ok throws `new Error(body.detail ?? 'Server not reachable. Is it still running?')` — backend detail strings shown verbatim, not translated. No auth header anywhere.

**Routes** (74-95):
- `api.audioUrl: (storeKey: string) => string` → `` `${BASE}/audio/${storeKey}` ``
- `api.process(body: { url: string; voice: Voice; language: Language; persona: Persona; confirm?: boolean; force?: boolean }): Promise<{ job_id: string }>` — POST /process
- `api.confirm(jobId: string, proceed: boolean): Promise<{ ok: true }>` — POST /confirm/{jobId}, body `{proceed}`
- `api.status(jobId: string): Promise<Job>` — GET /status/{jobId}, then `{...s, job_id: jobId}`
- `api.text(jobId: string): Promise<{ text: string | null }>` — GET /text/{jobId}
- `api.episodes(): Promise<{ episodes: Episode[] }>` — GET /episodes
- `api.episode(key: string): Promise<Episode>` — GET /episodes/{key}
- `api.remove(key: string): Promise<{ ok: true }>` — DELETE /episodes/{key}

**`pollJob(jobId: string, onJob: (job: Job) => void, onFail: (e: Error) => void): () => void`** (98-113): 1000 ms interval; stops itself on `done | error | cancelled`; on catch calls `onFail` **and keeps polling** (retries forever); returned function sets `stopped = true`.

## 5. lib/player.ts architecture

One module-level `let player: AudioPlayer | null` (13); a new `createAudioPlayer({ uri: api.audioUrl(episode.key) })` per episode (51), the old one destroyed with `player?.remove()` (48). App-facing state is a zustand store `usePlayer = create<State>(...)` (43) with `State = { episode: Episode | null; playing: boolean; position: number; speed: number; load: (e: Episode) => Promise<void>; toggle: () => void; seekTo: (seconds: number) => void; skip: (delta: number) => void; setSpeed: (rate: number) => void }` (31-41).

- `initAudio()` (23-29): `setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: 'doNotMix' })` — comment: doNotMix is "the treacherous one"; without it lock screen never binds.
- `load(episode)` (46-84): `await readPosition(key)` → remove old player → create new → `playbackRate = get().speed` → `if (resume > 0) player.seekTo(resume)` → `player.setActiveForLockScreen(true, { title: episode.title, artist: episode.host /* artworkUrl TODO */ }, { showSeekBackward: true, showSeekForward: true, isLiveStream: false })` (64-74), once per load, never in the status listener (iOS artwork-loop crash expo#44496) → `addListener('playbackStatusUpdate', s => { set({ playing: s.playing, position: s.currentTime }); writePosition(episode.key, s.currentTime); })` (76-81) → `set({ episode, position: resume }); player.play()`.
- `toggle` (86): `p.playing ? p.pause() : p.play()`. `seekTo` (87): `player?.seekTo(seconds)`. `skip(delta)` (88): `seekTo(max(0, currentTime + delta))`. `setSpeed` (89): sets rate + store + AsyncStorage (never restored — §2c).
- Storage: `POSITIONS = 'url-zu-podcast:positions'` (JSON map key→seconds), `SPEED = 'url-zu-podcast:speed'` (10-11). `readPosition` (92-95). `writePosition` (97-107): a timer throttle — if a timer is pending, the call is dropped; otherwise a 5000 ms timer writes **the `seconds` value captured when the timer was armed**, not the latest.
- Helpers: `clock(s: number)` → `MM:SS` zero-padded (109-112); `euro(n: number)` → `Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' })` (114-115).

**The track-player comment:** no wrong comment exists in this copy — both mentions correctly say it is NOT needed. player.ts:55-58 verbatim: `// The lock screen. expo-audio DOES have this since SDK 55` / `// ('setActiveForLockScreen'), confirmed working on a real iPhone against` / `// this backend — no react-native-track-player, no native module needed.` README.md:85-88 verbatim: "**So `expo-audio` alone is enough.** `react-native-track-player` was the considered fallback and is not needed. Any TODO or comment claiming expo-audio lacks a now-playing API predates SDK 55 and is wrong — `setActiveForLockScreen` is the API, and `lib/player.ts` already calls it."

**TODO verbatim** (player.ts:69-71): `// TODO: episodes carry no image. Decide what belongs here — nothing,` / `// the article site's favicon, or a generated cover.` / `// artworkUrl: …,`

**Additional confirmed defects the planner should know (position writer, the CLAUDE.md rule):**
1. The Spike-2 gate is only half honored. `load` does await `readPosition` before attaching the listener, so the naive race is avoided — but `player.seekTo(resume)` (53) is fire-and-forget: the first `playbackStatusUpdate` after attach can still report `currentTime ≈ 0` before the native seek applies, and `writePosition(key, 0)` then arms the 5 s timer with that 0 and **writes it over the stored resume**.
2. Every throttled write is up to 5 s stale by construction (it writes the arming call's value, drops all newer ones — player.ts:99-106). The final position on pause/quit is lost up to 5 s.
3. There is **no write-on-pause** at all (Spike 2: "Both the throttled write and the write-on-pause need the same gate" — the second writer doesn't exist here).
4. No `ended` handling: nothing clears or rewinds the stored position when an episode finishes, and the store's `playing/position` just reflect the last status update.

## 6. True dependency list (every non-relative import)

Actually imported by the 16 code files: `expo-audio`, `expo-clipboard`, `expo-font`, `expo-router`, `expo-status-bar`, `lucide-react-native`, `react`, `react-native`, `react-native-gesture-handler`, `@react-native-async-storage/async-storage`, `zustand`. Required but never imported directly: `react-native-svg` (mandatory peer of lucide-react-native). Listed in README.md:12 but imported nowhere: `react-native-reanimated`. Template-provided by `create-expo-app --template tabs`: react, react-native, expo, expo-font, expo-status-bar, expo-router (verify versions at scaffold time). Net additional installs for a fresh template: `expo-audio expo-clipboard react-native-gesture-handler @react-native-async-storage/async-storage lucide-react-native react-native-svg zustand` (drop `expo-clipboard` if the clipboard card is stripped, `react-native-gesture-handler` if swipe-to-delete is stripped). Fonts are a separate acquisition (§2d.4).

## 7. theme.ts tokens verbatim

```ts
export const color = {
  bg: '#f5ead8',
  surface: '#ebddc5',
  text: '#201e1d',
  accent: '#c67139',
  accent2: '#7a8a5e',
  divider: 'rgba(32,30,29,0.16)',
  neutral100: '#f9f4ed', neutral200: '#eee7db', neutral300: '#dcd3c4',
  neutral400: '#c0b6a5', neutral500: '#a19786', neutral600: '#82796a',
  neutral700: '#645c50', neutral800: '#474238', neutral900: '#2e2b25',
  accent100: '#fff2eb', accent200: '#ffe1d0', accent300: '#ffc6a5',
  accent400: '#f6a06b', accent600: '#b2622d', accent700: '#8c491a',
  accent800: '#643312',
  a2_100: '#f0fae1', a2_200: '#e1eecc', a2_500: '#8fa073',
  a2_700: '#56633f', a2_800: '#3d472b',
  error: '#c0392b',       // "The one value the design system does not define; carried over from the web frontend"
  errorInk: '#7d2018',
  errorFill: '#faeae8',
} as const;

export const space = { s1: 4.4, s2: 8.8, s3: 13.2, s4: 17.6, s6: 26.4, s8: 35.2 } as const;
export const radius = { sm: 8, md: 16, lg: 28, card: 32.2, pill: 999 } as const;
export const font = { heading: 'Caprasimo_400Regular', body: 'Figtree_400Regular', bodySemi: 'Figtree_600SemiBold' } as const;
export const type = {
  h1:     { fontFamily: font.heading, fontSize: 30, lineHeight: 33, letterSpacing: -0.45 },
  h1Hero: { fontFamily: font.heading, fontSize: 30, lineHeight: 32.4, letterSpacing: -0.45 },
  h2:     { fontFamily: font.heading, fontSize: 20, lineHeight: 22.4, letterSpacing: -0.3 },
  title:  { fontFamily: font.bodySemi, fontSize: 14.5, lineHeight: 20 },
  body:   { fontFamily: font.body, fontSize: 15, lineHeight: 23 },
  small:  { fontFamily: font.body, fontSize: 14, lineHeight: 22 },
  meta:   { fontFamily: font.body, fontSize: 11.5, lineHeight: 16 },
  note:   { fontFamily: font.body, fontSize: 12, lineHeight: 18 },
} as const;
export const hit = { min: 44, primary: 52 } as const;   // "44 is the floor, not the target."
```
Header comment: "Mirrors frontend/styles.css. Same names, same values — when the design system changes, change it here and nowhere else."

## Numeric constants index
Poll interval 1000 ms (api.ts:109); position-write throttle 5000 ms (player.ts:99-100); end-seek clamp `duration − 0.25` (Waveform.tsx:96); SPEEDS `[1, 1.25, 1.5, 2]`, SLEEP `[15, 30, 45]`, skips −15/+30 (folge:20-21,82,93); waveform BAR 3 / GAP 2 / PITCH 5 / heights 10–40 / fallback peak 50 ×64; tab bar height 83; mini-player bottom 96; play button 66; skip boxes 48 (glyph 27); tool pills 36; seg options 38; sheet radius 39.2; storage keys `url-zu-podcast:positions`, `url-zu-podcast:speed`, `url-zu-podcast:prefs`; prefs defaults `Iapetus / de / voll / askAbove 0`.
---

<a id="rec-design"></a>

# REC-DESIGN

# Design canvas recon: "Mobile app design with Expo/Podcast App.dc.html" (975 lines)

Canvas file renders 402×874 iOS frames via `x-import component-from-global-scope="IOSDevice" from="./ios-frame.jsx"`. Document order is t4, t1, t2, t3. Job cards in t4 are drawn bare at **366.8px = 402 − 2×17.6** (column width). All line refs below are into `Podcast App.dc.html` unless prefixed.

## 1. Option-id → screen-title mapping (labels verbatim)

**Turn 4** (line 32) — "Die Job-Karte, alle Zustände — Bilder, keine Verdrahtung":
- 4a (37): "pending — der Job existiert, sonst nichts. Kein Balken, weil `progress` 0 ist und bliebe"
- 4b (53): "running, Synthese — der einzige Zustand mit echtem Fortschritt"
- 4c (71): "running + `queued: true` — hinter einer anderen Folge. Andere Worte, dieselbe Form"
- 4d (91): "done — die einzige Karte in Accent-2"
- 4e (111): "error · `too_long` — die Absage nennt beide Zahlen, die der Server schickt"
- 4f (127): "Die fünf `error_kind` — eine Form, fünf Erholungen" (a reference table, not a phone screen)

**Turn 1** (line 148) — "Der Ablauf — Expo/React Native, 3 Tabs, dieselben Token wie das Web":
- 1a (153): "Onboarding, Karte 1 von 3 — kein Bild, nur die Sache"
- 1b (177): "Onboarding, Karte 3 — der Preis vor der Ausgabe, direkt zur Anmeldung"
- 1c (204): "Anmelden — dieselbe IAP-Freigabe wie im Web, nur als Screen"
- 1d (226): "Bibliothek — Startscreen. Mini-Player über der Tab-Leiste, wie im Web"
- 1e (312): "Bibliothek — Wischen zum Löschen, oben gleichzeitig Pull-to-Refresh"
- 1f (375): "Aufnehmen — die Zwischenablage wird gelesen. Ein Tipp statt Tippen"
- 1g (425): "Voreinstellungen — dasselbe Sheet wie im Web (4a), nur nativ"
- 1h (474): "Kostenfreigabe — Sheet statt Dialog, gleicher Inhalt wie 3c"
- 1i (504): "Aufnehmen läuft — Chunk-Streifen wie im Web, plus der Hinweis auf den Hintergrund"
- 1j (554): "Fertig (3a) und Fehler (3b) — Meldung aus errors.py wörtlich, Kontext auf Deutsch"
- 1k (592): "Folge — Player. Kapitel und Text unter einem Segment statt zweispaltig"
- 1l (645): "Sperrbildschirm — der Grund für die App. Titel, Kapitel, Sprung um 15/30 s"
- 1m (680): "Bibliothek leer — der erste Screen, den ein neuer Nutzer sieht (3d)"
- 1n (711): "Einstellungen — Nutzung liegt hier drin, nicht in einem eigenen Tab"

**Turn 2** (772) — "Aufnehmen — drei Varianten für den einen Screen, der zählt":
- 2a (777): "Wie heute im Web — Titel, Feld, Start, eine Zeile Voreinstellung. Nichts Neues, nichts falsch"
- 2b (801): "Zwischenablage zuerst — der übliche Weg ist ein Tipp. Das Feld bleibt für alles andere"
- 2c (840): "Nur tippen — Tastatur beim Öffnen offen, Voreinstellung und Start in der Leiste darüber" (frame has `keyboard="true"`)

**Turn 3** (869) — "Navigation — wohin mit Nutzung und Einstellungen":
- 3a (874): "Nutzung als Tab, Einstellungen über das Zahnrad im Header"
- 3b (901): "Einstellungen als Tab, Nutzung als zwei Kacheln darin — 1n"
- 3c (925): "Zwei Tabs und ein runder Knopf — Aufnehmen ist eine Handlung, kein Ort"

**Correction to the task premise: there is NO 3d.** The 26 screens are 14 (1a–1n) + 3 (2a–2c) + 3 (3a–3c) + 6 (4a–4f). The parenthetical "(3d)" in 1m's label — and "(4a)", "(3c)", "(3a)", "(3b)" in 1g/1h/1j — reference turns of the **web** design canvas (the one `frontend/` was built from), not option ids in this file.

## 2. Chosen variants

No explicit "chosen/gewählt" badge exists on any option. The selections are stated in the turn ledes as cross-references:
- Turn 2 lede (774): "**2b steckt in 1f**" — variant 2b (clipboard-first) is what turn 1's flow embodies as screen 1f.
- Turn 3 lede (871): "**3b ist das, was in Turn 1 steckt**" — variant 3b (Einstellungen as tab, Nutzung as two tiles inside it → 1n) is the one built into turn 1. The lede also records the user constraint: "Du hast drei Tabs gewählt und dabei *Nutzung* genannt; gleichzeitig soll es einen Einstellungs-Screen geben."
- Turn 1 itself is the integrated flow (tab bar = Bibliothek · Aufnehmen · Einstellungen), so **turn 1 = the de-facto chosen design**; turn 4 refines its job card. `dv-next` lines (145, 769, 866, 950) are only "Weiter probieren" prompts, not decisions.

## 3. Job-card states 4a–4f

Common card shell: `flex-direction:column; gap:13.2px; padding:17.6px; border-radius:32.2px`, width 366.8. Header row: status tag (11px, padding 3px 10px, pill) + 15px status line + right-aligned 13px `#645c50` clock. Turn-4 lede (34): only fields from `jobs.snapshot()` are read: `state · stage · progress · chunks_done · chunks_total · text_from_cache · queued · chars · words · cost_eur · synthesis_eur · error · error_kind · longest_seconds · ceiling_seconds`; "„Wartet" ist kein eigener `state`" — it is `state:"running"` with `queued:true`.

**4a — pending** (37–51). Card bg `#ebddc5`. Tag "Wird vorbereitet" (bg `#eee7db`, ink `#474238`); clock "‹1 s"; stage line "Artikel wird abgerufen …" (15px `#201e1d`); **six** placeholder chunk pills (flex:1, height 6px, pill, `#dcd3c4`) because `chunks_total` is still 0 — annotation: the card should later jump to the real count "statt von keinem Streifen auf einen zu wachsen. Zeile aus `stage`."; footer 11.5px `#645c50`: "Noch nichts bezahlt. Der Abruf ist kostenlos." No progress bar.

**4b — running, synthesis** (53–70). Bg `#ebddc5`. Tag "Läuft" (bg `#fff2eb`, ink `#643312`); line "Chunk 7 von 12"; clock "noch ca. 40 s". Progress bar: 8px pill track `#dcd3c4`, fill 58% `#c67139` (= `progress`). Chunk strip: 12 pills 6px — render script (955–959): first 6 `#8fa073` (done = `chunks_done`), next 2 `#f6a06b` (in work = next `TTS_CONCURRENCY`), rest `#dcd3c4` (waiting). Two meta lines 11.5px `#645c50`: "Abruf abgeschlossen · Text aus Cache" and "Acht Chunks gleichzeitig · geschätzt 0,19 €". Annotation: "„Text aus Cache" nur bei `text_from_cache`."

**4c — running + queued** (71–89). Bg `#ebddc5`. Tag "Wartet" (bg `#eee7db`, ink `#474238`); line "Eine Folge ist noch dran"; clock "seit 1 min". Progress bar **100% wide but grey `#c0b6a5`** (neutral-400) on `#dcd3c4` — annotation: "Der Balken ist voll, aber grau … der Text ist fertig, es passiert trotzdem nichts. Ein leerer oder kriechender Balken hier sähe aus wie Arbeit." Chunk strip: 12 all-grey pills, count from `chunks_total`. Meta lines: "Text steht · 14 200 Zeichen" / "Nichts bezahlt, bis die Synthese beginnt".

**4d — done** (91–110). **Bg `#f0fae1`** (accent-2-100, the only card in this tint). Tag "Fertig" (bg `#e1eecc`, ink `#3d472b`); line "12:41 Audio"; clock "in 1 min 52 s · 0,19 €" in `#56633f`. Solid 8px pill bar `#8fa073` (no track). Decorative waveform 34px tall — 66 bars, width 2px, all `#8fa073` at 0.85 height scale (peaks array at 961). Primary button "Anhören" with play glyph (full-width, min-height 48, Caprasimo 15px, `#c67139`/`#f5ead8`, pill). Row gap 8.8: secondary "Teilen" (flex:1, min-height 44, transparent, 1px border `rgba(32,30,29,.16)`, pill) + ghost "Neue URL" (accent text, no border). Footer 12px `#56633f`: "In der Bibliothek gespeichert". Annotation: "Die Wellenform hier ist dekorativ — `peaks` liegt auf der Folge, nicht auf dem Job. Entweder die Folge nachladen oder eine feste Form zeichnen; keinesfalls behaupten, es seien die echten Ausschläge."

**4e — error too_long** (111–126). **Bg `#f4e5dd`**. Tag "Zu lang" (bg `rgba(192,57,43,.18)`, ink `#7d2018`, self-start). English error verbatim 15px: "This article is too long to synthesize. Try a shorter one." Numbers box (bg `#f9f4ed`, radius 16, padding 13.2/17.6, 13px, tabular-nums): "Dieser Artikel" → "rund 41 min"; "Erlaubt" → "30 min" (row in `#645c50`). Explainer 12px `#645c50`: "Die Grenze kommt vom Speicher des Containers; darüber bricht die Synthese ohne Meldung ab, nachdem das Geld ausgegeben ist. Deshalb wird abgelehnt statt gewarnt — es wurde nichts berechnet." Primary "Andere URL" (48); ghost "Als Kurzfassung versuchen" (44). Annotation: "41 min = `longest_seconds`, 30 min = `ceiling_seconds`, beide gerundet auf ganze Minuten. Nie nachrechnen — die Karte zitiert die Politik, sie leitet sie nicht ab. „Kurzfassung" setzt `persona: "kurz"` und startet neu; das ist die einzige Erholung, die die Länge wirklich ändert."

**4f — the five error_kind** (127–143). Reference grid, **five** kinds (note: one more than web's four — adds `permission`):
- `retrieval`: tag "Abruf fehlgeschlagen" · Primary **Erneut versuchen**, Ghost **Andere URL**. "Zusatz: kein Ersatztext, nichts berechnet."
- `auth`: "Anmeldung abgelaufen" · message contains a command → Primary **Befehl kopieren**, Ghost **Erneut versuchen**. "Auf dem Server kann das nie erscheinen — dort ist es `permission`."
- `permission`: "Server darf nicht" · Primary **Meldung kopieren**, Ghost **Andere URL**. "Keine Wiederholung anbieten — sie schlägt garantiert wieder fehl."
- `synthesis`: "Synthese fehlgeschlagen" · "Fertige Chunks bleiben im Cache, ein neuer Lauf ist billig." Primary **Erneut versuchen**; below it a line with `chunks_done` and `cost_eur`.
- `too_long`: "Zu lang" · no retry. Primary **Andere URL**, Ghost **Als Kurzfassung versuchen**.
Universal rule (142): "`job.error` wörtlich und auf Englisch als 15px-Zeile — die Strings in `errors.py` sind der Vertrag mit dem Nutzer. Darunter eine 12px-Zeile deutscher Kontext, die die App selbst schreibt. Fläche `#f4e5dd`, Tag `rgba(192,57,43,.18)` auf `#7d2018`. `TransientError` ist keine Karte — der Lauf wiederholt still und die laufende Karte bleibt stehen."

Concrete error-card instance in 1j (576–586): tag "Abruf fehlgeschlagen", English line "Could not retrieve content from this URL.", German context "Diese Seite lässt den Abruf nicht zu. Es wurde kein Ersatztext erzeugt und nichts berechnet.", primary "Erneut versuchen" (48), ghost "Andere URL" (44). 1j note: "Zwei Karten in einem Screen, damit der Unterschied sichtbar ist — in der App erscheint immer nur eine."

## 4. Library screens

**1m — empty library** (680–709). Layout top-down: 62px status pad, 44px empty header row, H1 "Bibliothek" (Caprasimo 30px, lh 1.1, ls −0.015em), body 14px `#645c50` max-width 300: "Noch keine Folgen. Was du synthetisierst, liegt danach hier — und spielt ohne Netz." Then 3 ghost placeholder rows: height 72, `border:1.5px dashed #dcd3c4`, radius 28, gap 8.8, opacities 1 / .6 / .3. Primary button (margin-top 26.4, min-height 52, Caprasimo 16): "Erste Folge aufnehmen". Tab bar present, Bibliothek active. **No** search button, count line, or filter chips.

**1d — library with content** (226–310):
- Header row (44px): right-aligned search icon button, 36×36 pill, bg `#f9f4ed`, border `rgba(32,30,29,.16)`.
- H1 "Bibliothek" 30px + count line 12.5px `#82796a`: "14 Folgen · 2 h 51 min · 184 MB".
- Filter chips row (gap 8.8, min-height 32, 12.5px, padding 0 14px, pill): active "Alle" (bg `#c67139`, text `#f5ead8`); inactive "Ungehört", "Deutsch", "Iapetus" (bg `#f9f4ed`, text `#474238`).
- Episode rows (gap 13.2 between, padding 13.2, radius 28): playing row bg `#ebddc5` with filled 46×46 accent pause button + title 14.5px semibold single-line-ellipsis + meta 11.5px `#645c50` + 4px progress bar (track `#dcd3c4`, 33% fill `#c67139`, margin-top 8). Other rows bg `#f9f4ed`, outlined 46×46 play button (transparent, 1px divider border). Sample rows: "Patterns of Legacy Displacement" / "martinfowler.com · Iapetus · 12:41" (playing); "The Case Against Morning Routines" / "newyorker.com · Umbriel · 08:12 · English" + right badge "Neu" (10.5px, 2px 8px, pill, bg `#eee7db`, `#645c50`); "Wie Vertex AI Embeddings speichert" / "cloud.google.com · Iapetus · 19:04"; "Ein Jahr Cloud Run in Produktion" / "blog.gcp.dev · Iapetus · 06:38"; "Der Preis von Serverless" / "heise.de · Iapetus · 11:20" — whole row at `opacity:.55` (heard-out treatment).
- **Mini-player** (287–295): absolute, `left/right:13.2px; bottom:96px` (docked above tab bar), pill (999), bg `#ebddc5`, shadow `0 3px 10px rgba(46,43,37,.16)`, padding 8px 10px: 40×40 accent pause button, title 13px semibold ellipsis, 3px progress (track `#dcd3c4`, 33% `#c67139`), right clock "04:12" 11px tabular `#645c50`.
- **Tab bar** (296–309): absolute bottom, height 83, bg `rgba(245,234,216,.94)`, `backdrop-filter:blur(16px)` (1d only; other screens omit blur), border-top 1px `rgba(32,30,29,.16)`, padding-top 8. Three items: icons 23px stroke 2.2, labels 10.5px; active = `#8c491a` + font-weight 600, inactive `#82796a`. Labels: "Bibliothek", "Aufnehmen", "Einstellungen". In 1i the Aufnehmen tab carries a running-job badge: 7px dot `#c67139` at `top:0; left:calc(50% + 11px)`.

**1e — swipe-to-delete + pull-to-refresh** (312–373): refresh row 44px centered, 12.5px `#82796a`, accent spinner icon: "Aktualisiere aus der Bibliothek …". Swipe reveal: red backdrop `#c0392b` radius 28 with white trash icon + "Löschen" (10.5px, 600); the row itself offset `inset:0 88px 0 -88px` with shadow `0 3px 10px rgba(46,43,37,.16)`. Footnote (359): "Löschen entfernt die MP3 und den Eintrag. Beim nächsten Mal muss die Folge wieder bezahlt werden — deshalb fragt die App danach noch einmal nach."

## Other screen copy worth having verbatim (reused character-for-character)

- 1a: badge "1 von 3"; H1 (40px Caprasimo, lh 1.04, ls −0.015em) "Ein Link.⏎Fünf Minuten⏎Hören."; body "Artikel einfügen, Stimme wählen, zuhören. Der Text wird als Folge erzählt, nicht abgelesen."; buttons "Weiter" / "Überspringen"; page dots: active 22×5 `#c67139`, inactive 5×5 `#dcd3c4`.
- 1b: badge "3 von 3"; H1 "Nichts wird⏎zweimal⏎bezahlt."; body "Vor jeder Synthese steht der Preis. Fertige Folgen bleiben gespeichert und spielen ohne Netz."; price card (bg `#f0fae1`, radius 32.2): "Fünf Minuten Artikel" → "≈ 0,08 €"; "Schon einmal synthetisiert" → "0,00 €"; "Im Leerlauf" → "0,00 €"; button "Anmelden".
- 1c: H1 "URL zu Podcast"; body "Die App spricht mit deinem eigenen Cloud-Run-Dienst. Es kommt niemand hinein, der nicht freigegeben ist."; button "Mit Google anmelden"; note "Platzhalter für das Google-Logo — bitte das offizielle Asset einsetzen."
- 1f (= chosen Aufnehmen): H1 "Ein Link.⏎Fünf Minuten Hören."; body "Artikel einfügen, zuhören. Fertige Folgen bleiben gespeichert."; input placeholder "https://…"; clipboard card (bg `#fff2eb`, border 1px `#ffe1d0`, radius 24): kicker "In der Zwischenablage" (11px `#8c491a`), value "martinfowler.com/articles/patterns…", button "Einfügen" (36px pill accent); primary "Start" (52); prefs line "Iapetus · Deutsch · Ausführlich" + chevron (13.5px `#645c50`); divider; row "Stapel" / "Mehrere Links, eine Warteschlange"; footnote "Nicht jede Seite lässt sich abrufen. Wenn nicht, gibt es eine Fehlermeldung statt eines erfundenen Artikels."
- 1g prefs sheet: backdrop `rgba(32,30,29,.32)`; sheet bg `#f5ead8`, top radius **39.2**, shadow `0 -8px 32px rgba(46,43,37,.22)`, padding 13.2/17.6/40; grabber 38×4 `#c0b6a5`; title "Feineinstellung" (Caprasimo 20) + ghost "Fertig"; labels "Stimme" ["Iapetus"✓, "Umbriel"], "Ausgabesprache" ["Deutsch"✓, "English", "Français"], "Stil" ["Ausführlich"✓, "Kurz", "Begeistert"] — full-width segments, min-height 46, selected bg `#c67139`/text `#f5ead8`; toggle (44×27, on) "Auch unter 0,25 € nach dem Preis fragen".
- 1h cost sheet: title "Rund 0,19 € synthetisieren?" (Caprasimo 22); body "Der Text steht schon und war kostenlos. Bezahlt wird jetzt nur die Sprachausgabe — 14 200 Zeichen, etwa 12 Minuten Audio." (source has `14&nbsp;200`); breakdown (bg `#f9f4ed`, radius 16, 13px): "Text (Cache-Treffer)" → "0,00 €" (`#56633f`); "Synthese · Iapetus" → "0,19 €"; divider row "Im August bisher" → "1,14 €"; toggle (off) "Unter 0,25 € nicht mehr fragen"; primary "Synthetisieren" (52), ghost "Abbrechen" (48).
- 1i: disabled URL field (bg `#eee7db`, opacity .7); 4b card + extra line (12px `#56633f`, clock icon): "Läuft weiter, wenn du die App wegschiebst."; narration preview: H2 "Patterns of Legacy Displacement" (Caprasimo 20), tag "martinfowler.com", paragraph 14px/1.75 `#474238` "Alte Systeme zu ersetzen ist selten ein einzelner Schnitt. Wer ein Kernsystem austauscht, arbeitet über Monate parallel zum Bestand — und braucht Muster, die den Übergang tragen, nicht nur den Endzustand."
- 1k player: back chevron (44×44, `#8c491a`) + kebab; tags "Deutsch" (`#f0fae1`/`#3d472b`), "Iapetus", "12:41" (`#f9f4ed`/`#474238`); H1 26px "Patterns of Legacy Displacement"; sub "martinfowler.com · 12. August"; player card bg `#ebddc5` radius 32.2: waveform 40px (66×2px bars, played 33% `#c67139`, rest `#c0b6a5`); clocks "04:12"/"−08:29" (11.5 tabular); controls: back-15 (48×48), play/pause 66×66 accent pill, fwd-30; pills row (min-height 36): "1,25×" (Caprasimo 13), "Timer", "Teilen"; segment (track `#eee7db`, padding 3, selected thumb bg `#f5ead8` semibold): "Kapitel" | "Text zum Mitlesen"; chapter rows (14px, time tabular `#82796a`, divider bottom): "00:00 Warum Ersatz selten ein Schnitt ist", "03:48 Vier Muster für den Übergang" (active: `#8c491a`, 600, play glyph right), "07:55 Was bei Datenmigration schiefgeht", "10:32 Wann man aufhören sollte".
- 1l lock screen (bg `#1b1917`): "Freitag, 15. August" / clock "09:41" (Figtree 300, 76px); tile bg `rgba(245,234,216,.1)` blur 20, radius 32; app icon 46×46 radius 12 `#c67139`; title 15px 600; second line "Vier Muster für den Übergang · URL zu Podcast"; progress 5px, fill `#f5ead8` 33%; note: "Der Titel ist der Artikel, die zweite Zeile das laufende Kapitel. Kein Cover — es gibt keines; das Kachelquadrat trägt die Wortmarke."
- 1n Einstellungen: H1 "Einstellungen"; tiles (radius 24, padding 13.2): "Kosten August" / "1,14 €" (Caprasimo 24) / "2 h 51 Audio" on `#ebddc5`; "Cache spart" / "0,38 €" / "9 Treffer" on `#f0fae1`; 7-day chart (48px, values 22/38/14/52/30/8/44 — max bar `#c67139`, rest `#ffc6a5`, top radius 6, script 967–970) + "Letzte sieben Tage"; section headers 11px uppercase `#82796a`: "Voreinstellungen" (rows "Stimme"→"Iapetus", "Ausgabesprache"→"Deutsch", "Stil"→"Ausführlich"), "Geld und Speicher" ("Ohne Frage bis"→"0,25 €"; "Nur über WLAN laden"→toggle on), "Konto" ("a.herzberg@reply.de"; "Abmelden" in `#c0392b`). Row groups: bg `#f9f4ed`, radius 24, rows min-height 52, separators `rgba(32,30,29,.08)`.
- 2b (chosen pattern, embedded in 1f): H1 "Aufnehmen"; hero card bg `#ebddc5` radius 32.2: kicker "IN DER ZWISCHENABLAGE"; title "Patterns of Legacy Displacement" (17px 600); url line; primary "Diesen Artikel aufnehmen"; prefs line inside card; "oder" divider; input placeholder "Andere URL einfügen"; Stapel row.
- 2c: header "Abbrechen" / "Stapel"; H1 "Welcher Artikel?" (26px); underline input (2px `#c67139`); note "Kein Titel, kein Formular. Der einzige Wert, den die App braucht."; accessory bar: chip "Iapetus · DE" + primary "Start" (44).
- 3a note (920): "Nutzung bekommt Gewicht, Einstellungen sind zwei Tipps entfernt. Ein Zahnrad neben der Suche ist viel Werkzeug für einen Screen mit vier Zeilen." Tab labels there: Bibliothek / Aufnehmen / **Nutzung**.
- 3b note (944): "Ein Tab weniger Anspruch: Kosten sind eine Zahl, die man selten braucht und dann sofort sieht. Alles Steuerbare liegt an einer Stelle."
- 3c: FAB 58×58, margin-top −24, bg `#c67139`, shadow `0 6px 18px rgba(198,113,57,.4)`; note: "Der Knopf öffnet 2c als Sheet. Preis: ein Tab-Slot bleibt für das Aufnehmen ungenutzt, und ein laufender Job hat keinen Ort mehr, an dem er sichtbar wartet."

Turn-1 lede (150) — global native patterns: "Farben, Radien, Abstände und Schrift kommen unverändert aus styles.css; die Muster sind native: großer Titel im Header, Icon-Tabs statt Textlinks, Bottom Sheets statt Dialoge, Swipe zum Löschen, Pull-to-Refresh, Hintergrundwiedergabe. Neu gegenüber dem Web: die Zwischenablage wird beim Öffnen von 1f gelesen."

## 5. Design tokens (`_ds/organic-628cde5f-aa33-48f0-8ca4-3cc94087f81c/styles.css:4–63`)

Roles: `--color-bg #f5ead8`, `--color-surface #ebddc5`, `--color-text #201e1d`, `--color-accent #c67139`, `--color-accent-2 #7a8a5e`, `--color-divider = color-mix(#201e1d 16%, transparent)` ≈ rgba(32,30,29,.16).
Neutral 100–900: `#f9f4ed #eee7db #dcd3c4 #c0b6a5 #a19786 #82796a #645c50 #474238 #2e2b25`.
Accent 100–900: `#fff2eb #ffe1d0 #ffc6a5 #f6a06b #d67f48 #b2622d #8c491a #643312 #402310`.
Accent-2 100–900: `#f0fae1 #e1eecc #ccdbb2 #aebf92 #8fa073 #728157 #56633f #3d472b #272e1b`.
Fonts: `--font-heading "Caprasimo"` (weight 400 only), `--font-body "Figtree"`. Headings: lh 1.12, ls −0.015em.
Spacing (1.10× density): s1 4.4, s2 8.8, s3 13.2, s4 17.6, s6 26.4, s8 35.2 (px).
Radii: sm 8, md 16, lg 28; **`.card,.dialog { border-radius: calc(var(--radius-lg)*1.15) }` = 32.2** (styles.css:256); `.btn/.tag/.seg/.input` = 999 (pill).
Shadows: sm `0 1px 2px` @14% of `#2e2b25`, md `0 3px 10px` @16%, lg `0 12px 32px` @22%.
Icons: Lucide, readme says stroke 2.75; the canvas actually draws tab/content icons at stroke 2.2 and chevrons at 2.75.
Canvas-only values not in the token sheet: sheet top radius **39.2**, settings tiles/groups radius **24**, breakdown boxes radius **16**, error surface **`#f4e5dd`**, error tag **`rgba(192,57,43,.18)` on `#7d2018`**, delete red **`#c0392b`**, lock-screen darks `#1b1917`/`#3a3128`, sheet backdrop `rgba(32,30,29,.32)`, tab-bar bg `rgba(245,234,216,.94)`. (`#e6e2da` is the canvas page chrome, not app UI.)

## 6. Comparison with `/Users/a.herzberg/PRIVATE/text-to-speech/expo-app/theme.ts`

Matches: all role colors, divider, full neutral ramp, spacing scale, radii sm/md/lg + card 32.2 + pill 999, fonts (Caprasimo_400Regular / Figtree_400Regular / Figtree_600SemiBold), `error #c0392b` and `errorInk #7d2018`, type.h1 (30/33/−0.45 = canvas 30px, lh 1.1, −0.015em), h2 20, body 15, small 14, meta 11.5, note 12, title 14.5 semibold, hit {min:44, primary:52}.

Mismatches / gaps:
1. **`errorFill: '#faeae8'` (theme.ts:27) does not match the canvas error-card surface `#f4e5dd`** (used 3× — 4e, 4f note, 1j). Web computes it as `color-mix(#c0392b 8%, #f9f4ed)` (frontend/app.css:25), which is also not `#faeae8`. The canvas is explicit: "Fläche `#f4e5dd`".
2. Missing ramp steps in theme.ts: `accent500 #d67f48`, `accent900 #402310`, `a2_300 #ccdbb2`, `a2_400 #aebf92`, `a2_600 #728157`, `a2_900 #272e1b`. Of these, only unused ones matter little — the canvas itself uses `#ffc6a5` (accent300, chart bars) and `#f6a06b` (accent400, in-work chunks), both present in theme.ts.
3. No shadow tokens in theme.ts; canvas needs md (`0 3px 10px rgba(46,43,37,.16)` — mini-player, swiped row) and the sheet shadow `0 -8px 32px rgba(46,43,37,.22)`.
4. No tokens for canvas-specific radii 39.2 (sheet) and 24 (settings tiles/groups, clipboard card in 1f), nor for onboarding H1 (40px, lh 1.04, ls −0.6) or player H1 (26px).
5. theme.ts header comment says it mirrors `frontend/styles.css`; values are identical to the `_ds` Organic sheet, so no drift there."
---

<a id="rec-docs"></a>

# REC-DOCS

# Recon: spike plans + transition brief + worklog design

Sources (all read in full):
- S1 = docs/superpowers/plans/2026-08-15-spike-1-background-audio.md
- S2 = docs/superpowers/plans/2026-08-15-spike-2-async-storage.md
- BR = docs/superpowers/specs/2026-08-15-expo-mobile-transition-brief.md
- WL = docs/superpowers/specs/2026-08-15-agent-worklog-design.md

All paths below relative to /Users/a.herzberg/PRIVATE/text-to-speech/.

## 1. Spike 1 — background audio + lock screen (PASSED, closed; app deleted)

Verdict (S1:9-13): confirmed on the owner's physical iPhone 2026-08-15 — playback survives lock and long backgrounding; lock screen shows title/artist/artwork with working play/pause and seek; a lock-screen pause is reflected in the app on reopen; all against this project's own backend. `react-native-track-player` stays unneeded (S1:16-17).

Three load-bearing details ("Lose any of them and background audio breaks in a way that reads as a library limitation rather than a config miss", S1:23-25):

**(a) Config plugin** (S1:26-31) — puts `UIBackgroundModes: audio` into Info.plist; verified present in the generated project:
```json
"plugins": [["expo-audio", { "enableBackgroundPlayback": true }]]
```

**(b) Audio mode, set once at startup** (S1:33-44). Without `shouldPlayInBackground` audio stops on lock. Without `interruptionMode: 'doNotMix'` audio keeps playing but "iOS never binds the lock screen to us" (S1:35):
```ts
setAudioModeAsync({
  playsInSilentMode: true,
  shouldPlayInBackground: true,
  interruptionMode: 'doNotMix',
});
```

**(c) Claim lock screen ONCE per loaded episode — never in a loop** (S1:46-58). Repeatedly pushing remote artwork is an open `EXC_BAD_ACCESS` crash in expo-audio on iOS, expo#44496 (https://github.com/expo/expo/issues/44496). "A player that refreshes metadata per chapter would walk straight into it" (S1:49-50):
```ts
player.setActiveForLockScreen(
  true,
  { title, artist, artworkUrl },
  { showSeekBackward: true, showSeekForward: true, isLiveStream: false },
);
```
S2:242-250 follow-up: system log showed `Setting nowPlayingInfo artwork` firing repeatedly (on load and on playback-state changes) even with exactly one `setActiveForLockScreen` call per source — expo-audio re-pushes artwork internally. Nothing crashed on simulator or device; risk "not disproved but is not triggered by this usage either"; the real app should still avoid deliberately re-pushing artwork (e.g. per chapter).

**downloadFirst rule** (S1:60-63): "do not set `downloadFirst: true`" on the player — it buffers the whole file before playing (long wait for a 9-min episode) and "hides streaming problems rather than surfacing them."

**Other established facts** (S1:65-91):
- `/audio/{key}` feeds AVPlayer correctly; seeking produced `206 Partial Content` in the uvicorn access log; no backend change needed (S1:67-71).
- LAN plain-HTTP needs an ATS exception (S1:71-79), dev-only (deployed backend is HTTPS and needs none of it, S1:82-83):
```json
"infoPlist": {
  "NSAppTransportSecurity": { "NSAllowsLocalNetworking": true },
  "NSLocalNetworkUsageDescription": "…"
}
```
- Xcode 26.6 was missing its iOS platform component; `xcodebuild -downloadPlatform iOS` fetched 8.5 GB; now installed, "a fresh machine will need it again" (S1:84-85).
- **Expo Go cannot test this** — fixed sandbox ignores native config, background audio silently does nothing (false negative). A dev-client build required: Xcode, or `npx expo run:ios --device` (S1:86-88).
- Simulator: streams and seeks, but no Now Playing card and Control Center is a stub — "useless for the lock-screen verdict" (S1:89-91).

**Open product decision** (S1:93-98): episodes have no artwork (record has title, host, duration, chapters — no image). Spike used a placeholder. What to show on the lock screen (nothing / site favicon / generated cover) belongs to the owner.

**NOT recorded in S1**: no package versions, no Expo SDK version, no create-expo-app template name, no exact iOS deployment step list beyond the two build routes above. The versions live in S2 (below); the deployment steps live in BR:172-191 (below). The spike app is deleted (S1:19) — no code to consult beyond these quotes.

## 2. Spike 2 — AsyncStorage position + speed (PASSED, closed)

Verdict (S2:7-11): position and speed survive a full app kill; positions per-episode; unreadable data degrades instead of crashing; a lock-screen pause write survives iOS suspending the app (device-confirmed, S2:183-195 — "The write on pause is a fire-and-forget promise... It does land"). No third-party storage library needed.

**Web behaviour being ported** (S2:34-50, referencing frontend/app.js:221-283, 361-372, 296-313):
- `readPositions()` — one `JSON.parse(localStorage.getItem(...))`, returns `{}` on parse failure ("unreadable is the same as unknown").
- `rememberPosition(key, seconds)` — read-modify-write the whole blob.
- `speed()`/`setSpeed(rate)` — single number, default `1` when unset.
- Throttle (app.js:361-372): on `timeupdate`, write only when position moved **more than 5 seconds forward or has gone backward**, plus an **unconditional write on `pause`**.
- Web keys per BR:110-111: `url-zu-podcast:positions`, `url-zu-podcast:speed`. Spike used `spike:positions` / `spike:speed` (S2:105-106) — the real app should use the web-shaped names, but only the spike names are recorded.

**JSON shapes** (S2:108-136 spike code, verbatim): positions key holds `Record<string, number>` serialized via `JSON.stringify` (episode key → seconds, e.g. stored `64.712903374` for 1:04, S2:172-173); speed key holds `String(rate)`, read back via `Number(raw)` with guard `Number.isFinite(n) && n > 0 ? n : 1`. Writes swallow errors: setItem for positions wrapped in try/catch with comment `/* a full quota is not worth interrupting playback for */` (S2:120-124).

**resumeReady gating — READ gate** (S2:54-66, gotcha #1): `useAudioPlayer(source)` starts loading immediately on creation, and `seekTo(seconds)` is itself `Promise<void>` — two async hops between "player exists" and "player is at the resumed position." If play starts earlier, the episode audibly starts at 0:00 then jumps. Fix verbatim (S2:63-66): "gate `play()` (and ideally hide the transport controls) behind a `resumeReady` flag that only flips once *both* the stored position has been read and `seekTo` has resolved — read the position before or in parallel with creating the player, never after." Wiring (S2:138-146): on source change kick off `readPositions()` and `readSpeed()` in parallel (`Promise.all`); `resumeReady = false` until both resolve **and** `player.seekTo(resume)` / `player.setPlaybackRate(rate)` have been applied; while `!resumeReady`, disable the play button (or show a spinner).

**resumeReady gating — WRITE guard** (the finding the brief did not predict, S2:206-220): "the throttled position writer must also be gated. Before the resume lands, the player legitimately reports `currentTime = 0`, and an ungated writer fires during that window and overwrites the stored position with `0` — destroying the very value about to be restored." In the spike: "the `if (!resumeReady) return;` guard at the top of both write effects" (both the throttled writer AND the write-on-pause). "it is a one-line omission that silently erases listening progress and would present as 'resume just doesn't work sometimes.'" (S2:217-220). CLAUDE.md carries this as a must-not-lose rule.

**Throttle mirror rule** (S2:147-157): mirror app.js:361-372 using a ref, watching `status.currentTime` from `useAudioPlayerStatus`; write only when advanced >5 s past last remembered value or gone backward. Watch `status.playing` transition true→false and write unconditionally there (mirrors web `pause` listener) — including when triggered by the lock-screen pause. Speed: call `player.setPlaybackRate(rate)` immediately and fire-and-forget `writeSpeed(rate)`.

**API facts confirmed in practice** (S2:68-71, 227-229): `seekTo` is genuinely async; `setPlaybackRate(rate)` is synchronous (`void`) — no ordering hazard for speed, apply the moment rate is known.

**Versions** (S2:73-95):
- Package: `@react-native-async-storage/async-storage`, installed via `npx expo install @react-native-async-storage/async-storage`.
- **Expo SDK 57 / RN 0.86 (project on RN 0.86.2, library minimum 0.76)**; expo install resolved `"@react-native-async-storage/async-storage": "2.2.0"` — **not v3**. `createAsyncStorage('name')` does not exist; default singleton export (`AsyncStorage.getItem`) is the only API. No config plugin needed on iOS — `RNCAsyncStorage` pod autolinked (`@react-native-async-storage/expo-with-async-storage` addressed an Android artifact only).
- Still a native module: Expo Go can't load it; exists only after `prebuild` + `pod install` + Xcode build (S2:92-94).

**Smaller findings**:
- Two keys, not one blob: corrupting positions left speed intact; one merged settings object would let a single parse failure take both (S2:224-226).
- **`pod install` fails without a UTF-8 locale** (S2:233-238): with `LANG` unset and `LC_CTYPE=C`, CocoaPods 1.17 on Ruby 4.0 dies with `Unicode Normalization not appropriate for ASCII-8BIT (Encoding::CompatibilityError)` before reading the Podfile. Fix: prefix `LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8`. "This will bite again on the real app's first prebuild."
- Unexplained one-time LogBox banner ("Open debugger to view warnings"), never recurred, no log entry (S2:251-254).
- `spikes/` is wholly gitignored; spike apps are throwaway (S2:30-32, 258-266).

**German UI copy in S2** (spike-only test UI, quoted for completeness): "fortgesetzt bei 1:04" (S2:173), "Kaputt machen" (S2:177), "nichts gespeichert" (S2:180).

## 3. Transition brief — still valid vs superseded

The brief PREDATES both spikes and still describes them as pending (CLAUDE.md flags this); its spike sections (BR:156-215) and its understated framing of the AsyncStorage gotcha ("will show 0:00 briefly", BR:213-214) are superseded by S1/S2. Still valid:

- **Three-way split** (BR:39-123): (A) whole backend ports untouched — the Expo app is a second client on `/process`, `/confirm/{id}`, `/status/{id}`, `/text/{id}`, `/episodes`, `/episodes/{key}`, `/audio/{id}`; CORS stops being a concern (native app not bound by same-origin). Auth against the DEPLOYED backend is genuinely new work (BR:59-64; answered separately in specs/2026-08-15-mobile-auth-recommendation.md per CLAUDE.md). (B) rewritten in RN terms: hash router → Expo Router/React Navigation; `nowPlaying` + `onPlaybackChange` pub/sub → React Context or small store (Zustand named as the common lightweight choice, BR:76-82); job-state-machine card rendering (`el()`, `bar()`, `chunkStrip()` DOM helpers) → JSX conditionals; `postJson`/`getJson` + once-a-second `setInterval` poll loop "transfers almost verbatim" (BR:87-89); design tokens transfer as values, not CSS — no cascade, no pseudo-classes, `StyleSheet.create()` flexbox-only, layout is a full rewrite screen by screen (BR:90-94).
- **Decision: go directly vanilla → Expo; do NOT build an intermediate React-web version** (BR:124-141). Shareable business logic (polling hook, formatters, card-for-state decisions) is written as plain modules inside the Expo project.
- **Explicitly does NOT port / out of scope for v1** (BR:143-154 + 113-123): deep linking to one episode (`#folge/<key>` — needs URL scheme/Universal Links, confirmed low priority by owner, "Skip entirely"); true offline downloads (would need `expo-file-system`, downloads UI, storage management — "A separate future feature"); explicit local audio caching while open (nothing to build — expo-audio streams and the platform media stack buffers).
- **Project generation / iOS deployment** (BR:172-191, confirmed by S1): `npx expo prebuild` generates a real `ios/` Xcode project with the config plugin applied; never test native config in Expo Go; dev-client via `npx expo run:ios --device` or open generated `ios/*.xcworkspace` in Xcode and Run (Xcode direct preferred for live device console); no EAS Build needed; test on physical device, not simulator.
- **File naming**: the brief contains NO `app/(tabs)`-style file-layout guidance and never names a create-expo-app template. The actual expo-app/ tree exists with `app/`, `components/`, `lib/`, `theme.ts`, `README.md`.
- Recommended order (BR:217-230): Spike 1 → navigation shell + screens (category-B rework) → wire proven audio code into the real player screen last. Spikes are both done, so what remains of this ordering is: shell/screens first, audio wiring last.

## 4. Worklog protocol (WL, entire doc)

Live-status file, deliberately OUTSIDE git: `~/.claude/worklog/<project>.md` where `<project>` is the basename of the MAIN repository — for this repo `~/.claude/worklog/text-to-speech.md`, shared by every worktree. Resolve it via (WL:66-68, verbatim):
```bash
basename "$(dirname "$(git rev-parse --git-common-dir)")"
```
(never `--show-toplevel`, which in a linked worktree yields a private per-worktree log). Not under `~/.claude/projects/`.

Format spec verbatim (WL:84-104):
"One event per line, four fields, separated by **two or more** spaces — extra padding to keep columns aligned is fine, and readers must tolerate it:
```
<timestamp>  <VERB>  <slug>  <text>
```
```
2026-08-15 21:30  START  spike-2-async-storage  AsyncStorage for position + speed  (wt: spike-2-async-storage)
2026-08-15 21:52  NOTE   spike-1-background-audio  deleted spikes/audio-spike/ — spike passed, app thrown away
2026-08-15 22:10  DONE   spike-2-async-storage  → docs/superpowers/plans/2026-08-15-spike-2-async-storage.md
```
- **`<timestamp>`** — `YYYY-MM-DD HH:MM`, local time. Every entry carries one; the staleness rule below depends on it.
- **`<slug>`** — kebab-case name for the piece of work. **This is the join key**: a `DONE` matches its `START` by slug, never by session identity, so the pairing survives an agent being restarted, resumed, or continued in a different chat. Reuse the branch or worktree name when there is one.
- **`<text>`** — one line, for a human skimming. For `START`, what the work is, plus `(wt: <name>)` when it happens in a worktree, since *where* is the fact that prevents collisions.

**Nothing is ever edited or deleted.** Append-only is what makes concurrent writes from four agents safe without locking: each write is a single short `>>` append, which the OS handles atomically."

Verbs (WL:109-121): `START` = beginning substantive work ("Not for answering a question or reading code; for work another agent would be wrong to duplicate"). `NOTE` = "something happened mid-flight that another agent would be wrong to assume *hadn't*" (deleting a shared directory, changing shared state, abandoning an approach). `DONE` = finished, "**Always ends in `→ <path>`**"; if no durable doc, `→ (none)`.

Append command verbatim (WL:160-163):
```bash
printf '%s  START  %s  %s\n' "$(date '+%Y-%m-%d %H:%M')" "<slug>" "<text>" \
  >> ~/.claude/worklog/text-to-speech.md
```
No helper script.

Read side: a `SessionStart` hook prints last 72 hours, oldest first, capped at 40 lines (most recent kept), silent if file absent; a `START` >12 h old with no matching `DONE` renders `STALE` (WL:124-153). Deliberately no agent-to-agent messaging, no locking/claiming, no write enforcement, no handoff protocol (WL:169-183). Durable knowledge stays in `docs/superpowers/{specs,plans,reports}/`, committed; the `DONE` path line is the only link between layers (WL:47-51).

## 5. Backend on the LAN

- S2:258-262: spike ran against the real backend at `http://192.168.0.86:8000`; "that address is hardcoded in `App.tsx` and changes with the network."
- Actual expo-app code, expo-app/lib/api.ts:4: `const BASE = process.env.EXPO_PUBLIC_API_BASE ?? 'http://localhost:8000';` — so the real app reads `EXPO_PUBLIC_API_BASE` with a localhost:8000 fallback (fallback unusable from a phone; the LAN IP must come in via the env var).
- Port is always 8000 (matches `uvicorn backend.main:app --port 8000` in CLAUDE.md).
- Plain-HTTP LAN access requires the ATS exception quoted in section 1 (S1:71-83); dev-only, deployed backend is HTTPS.
---

<a id="rec-backend"></a>

# REC-BACKEND

# Backend HTTP contract for the Expo app

All routes defined in `/Users/a.herzberg/PRIVATE/text-to-speech/backend/main.py`; snapshot built in `/Users/a.herzberg/PRIVATE/text-to-speech/backend/jobs.py`; episode record in `/Users/a.herzberg/PRIVATE/text-to-speech/backend/store.py`.

## 1. GET /status/{job_id} (main.py:109-114 → jobs.snapshot, jobs.py:168-221)

404 `{"detail": "Unknown job"}` for unknown job_id (main.py:113). Jobs live in process memory (jobs.py:110) — a server restart makes every job_id 404.

Always-present fields (jobs.py:182-215):
- `state` (str): `pending | running | awaiting | done | error | cancelled` (jobs.py:63). `pending` exists only between create() and the thread's first lines; run() sets `running` immediately (jobs.py:487).
- `stage` (str): user-visible English string, see below.
- `progress` (float): 0.0–1.0. Fetch share = 0.1, encode share = 0.05 (jobs.py:45-46); synthesis spans 0.1 → 0.95 as `0.1 + 0.85*done/total` (jobs.py:303); encoding sets 0.95 (jobs.py:312); done sets 1.0 (jobs.py:570).
- `has_text` (bool): `job.text is not None`.
- `url`, `voice`, `language`, `persona` (str): echoed request values, set before anything else (jobs.py:483-486) so present even on immediate failure.
- `title` (str): URL-slug-derived fallback first (jobs.py:495, `_title_from_url` jobs.py:228-238), replaced by the model's `[[TITEL:]]` title if present (jobs.py:507-508, from `narration.parse` — `Narration.title`, narration.py:59-62).
- `host` (str): `urlparse(url).netloc` (jobs.py:224-225).
- `words`, `chars` (int): 0 until narration arrives; then `len(text.split())` / `len(text)` (jobs.py:505-506).
- `longest_seconds` (float): `words / 100.0 * 60.0` (pricing.py:65-71) — 0.0 until words known.
- `ceiling_seconds` (int): always `1800` (config.py:110). Both are in EVERY snapshot, not only on refusal (jobs.py:201-202).
- `chunks_done`, `chunks_total` (int): 0 until synthesis; on the already-stored path both are set to `len(episode.chunk_seconds)` at the end (jobs.py:566).
- `text_from_cache` (bool): whether narration came from cache (jobs.py:504).
- `queued` (bool): `state == "running" and waiting_since > 0` — waiting at the one-synthesis-at-a-time semaphore (jobs.py:211).
- `cost_eur` (float): 0.0 until narration; then estimated total (jobs.py:512); replaced by the episode's measured `cost_eur` on finish (jobs.py:565).
- `synthesis_eur` (float): the figure the approval dialog approves (jobs.py:513, pricing.synthesis_estimate_eur).
- `elapsed` (float): seconds of actual work, rounded to 1 decimal; queue and approval waits excluded (jobs.py:159-165, 214).

Conditional fields (jobs.py:216-220):
- `audio_id` (str): present only once the job is `done` (set jobs.py:568, immediately before state=done). This is the store key, valid for `/audio/{audio_id}` and `/episodes/{key}`.
- `error` (str) + `error_kind` (str): present together, only when `error is not None` (state `error`). `error_kind` values: `retrieval | auth | permission | synthesis | too_long` (jobs.py:50-57, 99); unknown messages fall back to `"synthesis"` (jobs.py:394). NOTE: `permission` exists server-side (maps errors.NOT_PERMITTED, the deployed-service-account 403 case) — CLAUDE.md's list of four is stale.

`text` is NEVER in the snapshot; fetch `GET /text/{job_id}` once when `has_text` turns true → `{"text": <str|null>}`; 200 with `"text": null` for a known job whose narration hasn't arrived; 404 `Unknown job` otherwise (main.py:117-129).

### Exact `stage` strings (jobs.py:35-43) — note the character is U+2026 "…", not three dots:
- queued: `Waiting for the current article…`
- fetching: `Fetching article…`
- awaiting: `Waiting for your go-ahead…`
- synthesizing: `Synthesizing, chunk {done} of {total}…` (formatted, e.g. "Synthesizing, chunk 3 of 12…")
- encoding: `Encoding audio…`
- done: `Done`
- cancelled: `Cancelled`

Order in a fresh run: fetching → (awaiting, only if confirm and no stored episode) → queued (only while the semaphore is held by another job) → synthesizing (starting at "chunk 0 of N") → encoding → Done. Already-stored path (cache hit on the episode, no `force`): fetching → Done directly — no awaiting, no queued, no synthesizing. Error path: `stage` keeps its last value; only `state/error/error_kind` change (jobs.py:390-396). The frontend must key off `state` and `error_kind`, never parse `stage` text.

### Exact `error` message strings (backend/errors.py:3-18, shown verbatim to the user):
- retrieval: `Could not retrieve content from this URL.`
- auth: `Google credentials expired. Please run: gcloud auth application-default login`
- permission: `The server is not allowed to call this Google API. Check the service account's roles and that the API is enabled.`
- synthesis: `Speech synthesis failed. Please try again.` or `ffmpeg is not installed. Please run: brew install ffmpeg` (both map to error_kind `synthesis`)
- too_long: `This article is too long to synthesize. Try a shorter one.`

## 2. POST /process (main.py:61-93)

Body (main.py:40-54): `url` (str, required), `voice` (str, default `"Iapetus"`), `language` (str, default `"de"`), `persona` (str, default is personas.DEFAULT = the `voll` style), `confirm` (bool, default `true`), `force` (bool, default `false`).

Validation, all 400 with `detail`: voice not in `("Iapetus", "Umbriel")` → `Unknown voice. Choose one of: Iapetus, Umbriel`; language not in `de|en|fr`; persona not in personas.PERSONAS (`voll|kurz|begeistert`); url (after `.strip()`) not starting `http://`/`https://` → `URL must start with http:// or https://` (main.py:80-84).

Response: `{"job_id": "<32-char uuid4 hex>"}`. Work starts immediately in a daemon thread (jobs.py:581-595).

Server-side semantics:
- `confirm=true` (jobs.py:542): after the fetch, if the episode is NOT already stored, the job parks at `state="awaiting"` until POST /confirm. If the episode IS already stored (and no force), no approval is asked — the job finishes without spending (jobs.py:516-517, 541-542).
- `force=true` (jobs.py:516, 557): skip the stored-episode short-circuit and re-synthesize; the full spend goes through the approval gate again (gate is inside the branch force steers into). The new episode overwrites the same key.
- Length ceiling: refused BEFORE the approval gate when `words/100*60 > 1800` (jobs.py:529-537) → error `too_long`. Not applied when the episode is already stored.
- The stored-episode check is repeated after the queue gate (jobs.py:557): two concurrent submissions of one URL don't buy twice.

## 3. POST /confirm/{job_id} (main.py:96-106, jobs.confirm jobs.py:406-420)

Body: `{"proceed": bool}`. Responses: `{"ok": true}` on success; 404 `Unknown job` if job_id unknown; 409 `This job is not waiting for approval` if the job exists but `state != "awaiting"` (includes already answered, already done, errored, or timed out). `proceed:false` → state becomes `cancelled`, stage `Cancelled`, immediately visible to the next poll (jobs.py:399-403, 417-418).

`CONFIRM_TIMEOUT_SECONDS = 1800` (config.py:115): an unanswered `awaiting` job self-cancels after 30 minutes (jobs.py:433-437) — after that, /confirm returns 409.

## 4. GET /episodes and GET /episodes/{key}

Episode record fields (store.Episode, store.py:41-83; serialized via `asdict`, every field always present):
- `key` (str): 16 lowercase hex chars — `sha256(f"{url}|{voice}|{language}{personas.key_part(persona)}")[:16]` (store.py:106-116, disk.py:27-33). Default persona contributes nothing to the key.
- `url`, `host`, `title` (str)
- `created` (str): RFC-3339 UTC, e.g. `"2026-08-08T21:15:03Z"`; pre-timestamp records hold plain `"2026-08-07"` (store.py:54-57). Sortable as string.
- `voice`, `language` (str); `persona` (str) — EMPTY string on records made before personas existed; empty means the `voll` / "Ausführlich" style, render it as such, not as unknown (store.py:60-63).
- `chars`, `words` (int)
- `duration` (float, seconds); `size_bytes` (int, MP3 size); `cost_eur` (float, measured)
- `peaks` (list[int]): waveform, 64 buckets (config.WAVEFORM_BUCKETS, config.py:46)
- `chunk_seconds` (list[float]): per-chunk durations in order
- `chapters` (list of `{"title": str, "start": float}`), start in seconds, exact; may be empty — never render an empty list as a chapter block (store.py:73-77)
- `text` (str): narration as spoken, markers stripped, ~10-30 KB

`GET /episodes` (main.py:152-160): `{"episodes": [...]}` newest first (sorted by `str(created)` descending, store.py:250), each record WITHOUT `text` (`_LIST_OMITS = {"text"}`, main.py:149).

`GET /episodes/{key}` (main.py:175-178): the whole record including `text`. 400 `Invalid episode id` if key fails `^[0-9a-f]{16}$` (disk.py:24, 36-42); 404 `Unknown episode` if valid-shaped but not stored (main.py:163-172).

## 5. GET /audio/{audio_id} (main.py:132-144)

Path segment IS the store key (same 16-hex key as `/episodes/{key}` and the snapshot's `audio_id`). 400 `Invalid audio id` on malformed key; 404 `Unknown audio id` if no file. Serves via Starlette `FileResponse` with `media_type="audio/mpeg"` (store.py:130) — answers Range requests with 206, so seeking works without full download. MP3 is constant-bitrate 64k mono (config.py:43), 24 kHz source. On the cloud deployment the object is fetched into instance scratch to keep a real file for Range support (store.py:176-187).

## 6. DELETE /episodes/{key} and GET /export

- `DELETE /episodes/{key}` (main.py:181-185): `{"ok": true}`; same 400/404 as GET via `_episode_or_refuse`. Removes both MP3 and JSON record.
- `GET /export` (main.py:188-196): `{"episodes": [...]}` — every record WHOLE, `text` included, newest first.

## 7. Refusal fields

`longest_seconds` computed server-side per snapshot as `words / SLOWEST_WORDS_PER_MINUTE * 60.0` (pricing.py:65-71, called jobs.py:201); `ceiling_seconds` is `config.MAX_EPISODE_SECONDS` (jobs.py:202). Both present in EVERY /status payload (0.0 / 1800 before words are known), so the too_long card can quote them without policy being mirrored client-side. The refusal itself fires in run() at jobs.py:529-537, before the approval gate, only when no stored episode exists.

## 8. Server binding / auth

- Dockerfile (repo root) CMD: `uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8080} --workers 1` — 0.0.0.0 in the container, single worker deliberately (in-memory job state).
- Local run per CLAUDE.md: `uv run uvicorn backend.main:app --port 8000` — uvicorn's default host is 127.0.0.1, so a LAN phone/simulator-on-another-machine CANNOT reach it as documented. The iOS Simulator on the same Mac CAN reach 127.0.0.1 directly; a real device on the LAN needs `--host 0.0.0.0` added. No `--host` flag appears anywhere in the repo outside the Dockerfile.
- No auth middleware anywhere in main.py — local runs are wide open. The deployed service sits behind Cloud Run IAP (`--no-allow-unauthenticated --iap`, deploy.sh), Google sign-in enforced by IAP outside the app; the app itself never sees or checks identity.
- No CORS middleware is configured. Irrelevant for a native app (no browser origin checks), but any web-based dev client on another origin would be blocked.

## 9. Zero-cost re-submission — CONFIRMED

Re-submitting an already-completed URL+voice+language+persona (`force=false`): run() computes `audio_id` (jobs.py:515), `_stored()` finds the complete episode (jobs.py:516, 444-452), and the whole confirm/queue/synthesize branch is skipped — the job goes straight to done. The approval dialog never appears (nothing to approve, jobs.py:541-542). Cost: only the narration fetch, and even that is cached — `_narration()` (jobs.py:241-275) checks `cache.read_text` first (cache key `sha256(url|language[|persona])[:16]`, cache.py:23-34) and makes no API call on a hit; `text_from_cache: true` in the snapshot. Even DECLINING an approval wastes nothing: the narration is written to cache before the gate (jobs.py:498, cache checked at 258), so decline + resubmit re-buys no text (jobs.py:426-429). Per-chunk audio is also cached (content-addressed, cache.py:37-44) but cleared after successful store (jobs.py:383), so it only matters for interrupted/resumed jobs. One caveat for verification: chunk scratch and narration cache are instance-local — on Cloud Run they vanish with the container; the stored-episode short-circuit is the durable zero-cost path (episodes in GCS/Firestore when `GCS_BUCKET` set).

## 10. Pricing/limit constants (backend/pricing.py, backend/config.py)

- `WORDS_PER_MINUTE = 135.0` (pricing.py:10)
- `ESTIMATE_MARGIN = 1.2` (pricing.py:20)
- `SLOWEST_WORDS_PER_MINUTE = 100.0` (pricing.py:27)
- `MAX_EPISODE_SECONDS = 1800` (config.py:110)
- `CONFIRM_TIMEOUT_SECONDS = 1800` (config.py:115)
- Others the app may need: `VOICES = ("Iapetus", "Umbriel")`, `DEFAULT_VOICE = "Iapetus"` (config.py:27-28); `LANGUAGES` keys `de|en|fr`, `DEFAULT_LANGUAGE = "de"` (config.py:60-87); `WAVEFORM_BUCKETS = 64` (config.py:46); `MP3_BITRATE = "64k"` (config.py:43); personas `voll|kurz|begeistert` (backend/personas.py, default `voll`).

Note: `cost_eur`/`synthesis_eur` are estimates until done (estimate = `synthesis_cost_eur(estimate_seconds(words), chars) * 1.2`, pricing.py:93-99); the finished record carries the measured figure. The web frontend's "don't ask under 0,25 €" threshold is purely client-side — the server always parks when `confirm=true` and there is something to buy; the client either shows the dialog or answers /confirm itself immediately.