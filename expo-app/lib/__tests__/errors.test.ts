// Pins the error-card table against the web app (frontend/app.js:1246-1392):
// the fallback kind, each card's buttons, and the two meta lines whose
// arithmetic is deliberate (ceil-vs-round on too_long, scaled spend on
// synthesis). Partial snapshots are cast — each meta reads only the fields
// its card is documented to use.

import { describe, expect, it } from '@jest/globals';

import type { JobSnapshot } from '../api';
import { ERRORS, OFFLINE, specFor } from '../errors';

describe('specFor', () => {
  it('falls back to synthesis for a missing kind', () => {
    const { kind, spec } = specFor(undefined);
    expect(kind).toBe('synthesis');
    expect(spec.tag).toBe('Synthese fehlgeschlagen');
  });

  it('falls back to synthesis for an unknown kind', () => {
    const { kind, spec } = specFor('nonsense');
    expect(kind).toBe('synthesis');
    expect(spec).toBe(ERRORS.synthesis);
  });

  it('returns the matching spec for a known kind', () => {
    const { kind, spec } = specFor('gone');
    expect(kind).toBe('gone');
    expect(spec).toBe(ERRORS.gone);
  });

  it('does not treat inherited object properties as kinds', () => {
    expect(specFor('toString').kind).toBe('synthesis');
  });
});

describe('the table', () => {
  it('holds exactly the eight kinds with their verbatim tags', () => {
    expect(Object.keys(ERRORS).sort()).toEqual([
      'auth', 'gone', 'offline', 'permission',
      'retrieval', 'server', 'synthesis', 'too_long',
    ]);
    expect(ERRORS.retrieval.tag).toBe('Abruf fehlgeschlagen');
    expect(ERRORS.auth.tag).toBe('Anmeldung abgelaufen');
    expect(ERRORS.permission.tag).toBe('Keine Berechtigung');
    expect(ERRORS.too_long.tag).toBe('Artikel zu lang');
    expect(ERRORS.synthesis.tag).toBe('Synthese fehlgeschlagen');
    expect(ERRORS.offline.tag).toBe('Server nicht erreichbar');
    expect(ERRORS.gone.tag).toBe('Auftrag nicht mehr bekannt');
    expect(ERRORS.server.tag).toBe('Server-Fehler');
  });

  it('too_long refuses a retry and offers only another URL', () => {
    const { spec } = specFor('too_long');
    expect(spec.noRetry).toBe(true);
    expect(spec.dismiss).toBe('Andere URL');
    expect(spec.blamesUrl).toBe(true);
    expect(spec.clearsUrl).toBe(true);
  });

  it('auth offers the copy button and no dismiss', () => {
    expect(ERRORS.auth.copy).toBe(true);
    expect(ERRORS.auth.dismiss).toBe('');
    expect(ERRORS.auth.hint).toBe('');
  });

  it('gone has no retry, offline and server keep theirs', () => {
    expect(ERRORS.gone.noRetry).toBe(true);
    expect(ERRORS.offline.noRetry).toBeUndefined();
    expect(ERRORS.server.noRetry).toBeUndefined();
  });

  it('keeps the English offline message the API layer also uses', () => {
    expect(OFFLINE).toBe('Server not reachable. Is it still running?');
  });
});

describe('too_long meta', () => {
  it('states both minutes with the middle dot', () => {
    const job = { longest_seconds: 2460, ceiling_seconds: 1800 } as JobSnapshot;
    expect(ERRORS.too_long.meta!(job)).toBe('bis zu 41 Minuten · Grenze 30 Minuten');
  });

  it('ceils the article but rounds the limit, so a hair-over refusal never reads 30 · Grenze 30', () => {
    const job = { longest_seconds: 1801, ceiling_seconds: 1800 } as JobSnapshot;
    expect(ERRORS.too_long.meta!(job)).toBe('bis zu 31 Minuten · Grenze 30 Minuten');
  });
});

describe('synthesis meta', () => {
  it('scales the spend to the chunks actually bought', () => {
    const job = { chunks_done: 3, chunks_total: 12, cost_eur: 0.24 } as JobSnapshot;
    const meta = ERRORS.synthesis.meta!(job);
    expect(meta).toContain('bei Chunk 4 von 12');
    expect(meta).toContain('0,06');
    expect(meta).toContain('bereits verbraucht');
  });

  it('says nothing before any chunk is paid for', () => {
    const job = { chunks_done: 0, chunks_total: 12, cost_eur: 0.24 } as JobSnapshot;
    expect(ERRORS.synthesis.meta!(job) ?? '').toBe('');
  });
});

describe('retrieval meta', () => {
  it('names the elapsed time and the absence of cost', () => {
    const job = { elapsed: 192 } as JobSnapshot;
    expect(ERRORS.retrieval.meta!(job)).toBe('nach 3 min 12 s abgebrochen · keine Kosten');
  });
});
