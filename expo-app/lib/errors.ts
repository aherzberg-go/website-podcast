// The web app's error-card table, ported verbatim from frontend/app.js:1246-1392.
// Every German string is character-for-character the web's, including `—` and
// `·` — the two apps must show the same words for the same failure. The first
// five kinds arrive as error_kind on a /status snapshot (backend/errors.py);
// offline, gone and server are made on this side, for failures the server
// cannot report about itself.

import type { ErrorKind, JobSnapshot } from './api';
import { duration, euro } from './format';

export type CardErrorKind = ErrorKind | 'offline' | 'gone' | 'server';

export type ErrorSpec = {
  tag: string;
  hint: string;
  dismiss: string;                 // '' = no dismiss button
  noRetry?: boolean;
  copy?: boolean;                  // auth: offer "Befehl kopieren"
  blamesUrl?: boolean;             // mark the URL field
  clearsUrl?: boolean;             // dismissing also empties the URL field
  meta?: (job: JobSnapshot) => string;
};

// The message shown when a request never reached the server at all — English
// on purpose, like every error message: the backend's detail strings are
// English and shown verbatim, so the one app-made message matches them.
// Defined in lib/api.ts (the layer that throws it), re-exported here next to
// the card that shows it, so both spellings are the same constant.
export { OFFLINE } from './api';

/** The two numbers the too_long refusal states, from the snapshot's own
 *  policy fields. Longest is CEILed and the limit is ROUNDed, deliberately
 *  and asymmetrically: an article refused by a hair would otherwise read
 *  "bis zu 30 Minuten · Grenze 30 Minuten" and look wrongly refused. Used by
 *  the meta line below AND the ErrorCard numbers box — one arithmetic. */
export const refusalMinutes = (job: Pick<JobSnapshot, 'longest_seconds' | 'ceiling_seconds'>) => ({
  longest: Math.ceil(job.longest_seconds / 60),
  limit: Math.round(job.ceiling_seconds / 60),
});

export const ERRORS: Record<CardErrorKind, ErrorSpec> = {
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
    // decided by the server and handed over in the snapshot (see
    // refusalMinutes for the deliberate ceil-vs-round).
    meta: (job) => {
      const { longest, limit } = refusalMinutes(job);
      return `bis zu ${longest} Minuten · Grenze ${limit} Minuten`;
    },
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
  // and so does a Start that never left the app, so the wording has to hold
  // with a job behind it and without one. It promises no reconnection: the web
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
  // app's own and carries no url, voice, language or persona — the button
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

/** The web's `ERRORS[job.error_kind] ? job.error_kind : 'synthesis'` (app.js
 *  :1334): an unknown or missing kind falls back to the synthesis card, whose
 *  wording holds for any mid-run failure. hasOwnProperty rather than a plain
 *  lookup so an inherited name like 'toString' cannot smuggle in a non-spec. */
export function specFor(kind: string | undefined): { kind: CardErrorKind; spec: ErrorSpec } {
  const known = kind !== undefined
    && Object.prototype.hasOwnProperty.call(ERRORS, kind);
  const k = (known ? kind : 'synthesis') as CardErrorKind;
  return { kind: k, spec: ERRORS[k] };
}
