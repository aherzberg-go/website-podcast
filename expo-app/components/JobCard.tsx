// The job card — every non-error state of a run, in one component. The web
// renders these as five render functions over #job-slot (frontend/app.js
// renderRunning/renderAwaiting/renderDone/renderCancelled/renderUnknown);
// here the same dispatch is a switch over job.state.
//
// Pure presentation on purpose: no store, no router, no fetch. The screen
// passes the three actions in, so this file can be rendered (and tested)
// with nothing but a Job snapshot.
//
// State 'error' is NOT handled here — the screen renders ErrorCard, a
// separate component. This card returns null for it.

import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { Job } from '../lib/api';
import { count, duration, euro } from '../lib/format';
import { color, font, radius, space, type as t } from '../theme';

// mirrors config.TTS_CONCURRENCY
const CONCURRENCY = 8;

// Design 4a: before chunks_total is known the strip shows six grey
// placeholders, so the card later jumps to the real count instead of growing
// from no strip to one.
const PLACEHOLDER_PILLS = 6;

// ---------------------------------------------------------------- helpers
// Ported exactly from frontend/app.js (REC-JOB "Helpers").

const isQueued = (job: Job) => job.state === 'running' && job.queued === true;

function stageLine(job: Job): string {
  if (!job.has_text) return 'Artikel wird abgerufen';
  if (!job.chunks_total) return 'Synthese wird vorbereitet';
  if (job.chunks_done < job.chunks_total) {
    return `Synthese, Chunk ${Math.max(1, job.chunks_done)} von ${job.chunks_total}`;
  }
  return 'Audio wird kodiert';
}

function eta(job: Job): string {
  if (!job.chunks_done || !job.chunks_total) return '';
  const perChunk = job.elapsed / job.chunks_done;
  const left = perChunk * (job.chunks_total - job.chunks_done);
  return left > 1 ? `noch ca. ${duration(left)}` : '';
}

const fetchLine = (job: Job) =>
  `Abruf abgeschlossen · ${job.text_from_cache ? 'Text aus Cache' : 'Text neu erzeugt'}`;

// ---------------------------------------------------------------- pieces

function Card({ done = false, children }: { done?: boolean; children: ReactNode }) {
  return (
    <View style={{
      borderRadius: radius.card, padding: space.s4, gap: space.s3,
      backgroundColor: done ? color.a2_100 : color.surface,
    }}>
      {children}
    </View>
  );
}

function Head({ tagBg, tagInk, tag, line, meta, metaInk = color.neutral700 }: {
  tagBg: string; tagInk: string; tag: string; line: string;
  meta?: string; metaInk?: string;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.s2 }}>
      <View style={{
        borderRadius: radius.pill, paddingVertical: 3, paddingHorizontal: 10,
        backgroundColor: tagBg,
      }}>
        <Text style={{ fontFamily: font.bodySemi, fontSize: 11, color: tagInk }}>{tag}</Text>
      </View>
      <Text numberOfLines={1} style={[t.body, { flex: 1 }]}>{line}</Text>
      {meta ? (
        <Text style={{
          fontFamily: font.body, fontSize: 13, color: metaInk,
          fontVariant: ['tabular-nums'],
        }}>
          {meta}
        </Text>
      ) : null}
    </View>
  );
}

/* The progress bar. The queued variant renders the fill full-width in grey
   (design 4c: "voll, aber grau") — the text is done, nothing is moving, and
   a crawling bar here would look like work. */
function Bar({ fraction, queued = false }: { fraction: number; queued?: boolean }) {
  const pct = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  return (
    <View
      accessibilityRole="progressbar"
      style={{ height: 8, borderRadius: radius.pill, backgroundColor: color.neutral300, overflow: 'hidden' }}
    >
      <View style={{
        height: 8, borderRadius: radius.pill,
        width: queued ? '100%' : `${pct}%`,
        backgroundColor: queued ? color.neutral400 : color.accent,
      }} />
    </View>
  );
}

/* One pill per chunk: done, in work (the next CONCURRENCY), waiting. */
function ChunkStrip({ done, total }: { done: number; total: number }) {
  return (
    <View importantForAccessibility="no" style={{ flexDirection: 'row', gap: 3 }}>
      {Array.from({ length: total }, (_, i) => (
        <View
          key={i}
          testID="chunk-pill"
          style={{
            flex: 1, height: 6, borderRadius: radius.pill,
            backgroundColor:
              i < done ? color.a2_500
              : i < done + CONCURRENCY ? color.accent400
              : color.neutral300,
          }}
        />
      ))}
    </View>
  );
}

function PlaceholderStrip() {
  return (
    <View importantForAccessibility="no" style={{ flexDirection: 'row', gap: 3 }}>
      {Array.from({ length: PLACEHOLDER_PILLS }, (_, i) => (
        <View
          key={i}
          testID="placeholder-pill"
          style={{ flex: 1, height: 6, borderRadius: radius.pill, backgroundColor: color.neutral300 }}
        />
      ))}
    </View>
  );
}

/* Decorative only — peaks live on the episode, not on the job, so this draws
   a stable pseudo-random shape from the audio id. Same seeded LCG as the web
   (frontend/app.js decorativeWave), so the same episode gets the same wave. */
function DecorativeWave({ seed }: { seed: string }) {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  const heights: number[] = [];
  for (let i = 0; i < 32; i++) {
    h = (h * 1103515245 + 12345) & 0x7fffffff;
    heights.push(10 + (h % 25));
  }
  return (
    <View
      importantForAccessibility="no"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 2, height: 34 }}
    >
      {heights.map((height, i) => (
        <View
          key={i}
          style={{ width: 2, height, borderRadius: radius.pill, backgroundColor: color.a2_500 }}
        />
      ))}
    </View>
  );
}

function PrimaryButton({ label, onPress, testID }: {
  label: string; onPress: () => void; testID: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={{
        minHeight: 48, borderRadius: radius.pill, backgroundColor: color.accent,
        alignItems: 'center', justifyContent: 'center',
      }}
    >
      <Text style={{ fontFamily: font.heading, fontSize: 15, color: color.bg }}>{label}</Text>
    </Pressable>
  );
}

function GhostButton({ label, onPress, testID }: {
  label: string; onPress: () => void; testID: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={{
        minHeight: 44, backgroundColor: 'transparent',
        alignItems: 'center', justifyContent: 'center',
      }}
    >
      <Text style={{ fontFamily: font.heading, fontSize: 15, color: color.accent700 }}>{label}</Text>
    </Pressable>
  );
}

const footText = { fontFamily: font.body, fontSize: 11.5, color: color.neutral700 } as const;

// ---------------------------------------------------------------- states

function Running({ job }: { job: Job }) {
  const queued = isQueued(job);
  const foot = queued
    ? ['Startet von selbst, sobald der laufende Artikel fertig ist']
    : [
        job.has_text ? fetchLine(job) : 'Abruf läuft',
        'Acht Chunks gleichzeitig',
        ...(job.cost_eur ? [`geschätzt ${euro(job.cost_eur)}`] : []),
      ];
  return (
    <Card>
      {queued ? (
        <Head
          tagBg={color.neutral200} tagInk={color.neutral800}
          tag="Wartet" line="Ein anderer Artikel läuft noch"
        />
      ) : (
        <Head
          tagBg={color.accent100} tagInk={color.accent800}
          tag="Läuft" line={stageLine(job)} meta={eta(job) || undefined}
        />
      )}
      <Bar fraction={job.progress || 0} queued={queued} />
      {job.chunks_total ? (
        <ChunkStrip done={job.chunks_done} total={job.chunks_total} />
      ) : (
        <PlaceholderStrip />
      )}
      <View style={{ gap: 2 }}>
        {foot.map((line) => (
          <Text key={line} style={footText}>{line}</Text>
        ))}
      </View>
      {/* Design 1i: the one line the web does not have — the phone gets
          backgrounded, and the job keeps running server-side regardless. */}
      <Text style={{ fontFamily: font.body, fontSize: 12, color: color.a2_700 }}>
        Läuft weiter, wenn du die App wegschiebst.
      </Text>
    </Card>
  );
}

function Awaiting({ job }: { job: Job }) {
  return (
    <Card>
      <Head
        tagBg={color.neutral200} tagInk={color.neutral800}
        tag="Freigabe" line="Wartet auf deine Freigabe"
        meta={`Sprachsynthese ${euro(job.synthesis_eur)}`}
      />
      <Bar fraction={job.progress || 0} />
      <View style={{ gap: 2 }}>
        <Text style={footText}>{fetchLine(job)}</Text>
        <Text style={footText}>{`${count(job.chars)} Zeichen`}</Text>
      </View>
    </Card>
  );
}

function Done({ job, onListen, onClear }: {
  job: Job; onListen: (audioId: string) => void; onClear: () => void;
}) {
  const line = job.chunks_total
    ? `${job.chunks_total} von ${job.chunks_total} Chunks synthetisiert`
    : 'Folge liegt bereit';
  return (
    <Card done>
      <Head
        tagBg={color.a2_200} tagInk={color.a2_800}
        tag="Fertig" line={line}
        meta={`in ${duration(job.elapsed)} · ${euro(job.cost_eur)}`} metaInk={color.a2_700}
      />
      {/* Full bar, no track — the run is over. */}
      <View style={{ height: 8, borderRadius: radius.pill, backgroundColor: color.a2_500 }} />
      <DecorativeWave seed={job.audio_id || 'x'} />
      <PrimaryButton testID="job-listen" label="Anhören" onPress={() => onListen(job.audio_id!)} />
      <GhostButton testID="job-clear" label="Neue URL" onPress={onClear} />
      <Text style={{ fontFamily: font.body, fontSize: 12, color: color.a2_700 }}>
        In der Bibliothek gespeichert
      </Text>
    </Card>
  );
}

function Cancelled({ job, onRestart, onClear }: {
  job: Job; onRestart: (job: Job) => void; onClear: () => void;
}) {
  return (
    <Card>
      <Head
        tagBg={color.neutral200} tagInk={color.neutral800}
        tag="Abgebrochen" line="Es wurde keine Sprachsynthese gekauft"
      />
      <Text style={[t.note, { color: color.neutral700 }]}>
        Der abgerufene Text bleibt im Cache. Dieselbe URL noch einmal zu
        starten kostet nichts für den Text — nur die Stimme wäre neu.
      </Text>
      <PrimaryButton testID="job-restart" label="Doch synthetisieren" onPress={() => onRestart(job)} />
      <GhostButton testID="job-clear" label="Andere URL" onPress={onClear} />
    </Card>
  );
}

/* A state this app has no card for — the server is probably newer. The web's
   copy says "reload the page"; an app cannot, so the recovery is an update
   (logged deviation from the web copy). */
function Unknown({ job }: { job: Job }) {
  return (
    <Card>
      <Head
        tagBg={color.neutral200} tagInk={color.neutral800}
        tag="Unklarer Zustand" line={`Der Server meldet „${job.state}“.`}
      />
      <Text style={[t.note, { color: color.neutral700 }]}>
        Diese App kennt diesen Zustand nicht. Wahrscheinlich ist der Server
        neuer als die App — ein Update der App holt die passende Version.
      </Text>
    </Card>
  );
}

// ---------------------------------------------------------------- dispatch

export default function JobCard({ job, onRestart, onClear, onListen }: {
  job: Job;
  /** Unforced restart with the job's own params. */
  onRestart: (job: Job) => void;
  /** Web clearJob + resetUrl. */
  onClear: () => void;
  /** The done card's Anhören. */
  onListen: (audioId: string) => void;
}) {
  switch (job.state) {
    case 'running':
    case 'pending':
      return <Running job={job} />;
    case 'awaiting':
      return <Awaiting job={job} />;
    case 'done':
      return <Done job={job} onListen={onListen} onClear={onClear} />;
    case 'cancelled':
      return <Cancelled job={job} onRestart={onRestart} onClear={onClear} />;
    case 'error':
      return null; // the screen renders ErrorCard for this
    default:
      // A state the type does not know can still arrive over the wire.
      return <Unknown job={job} />;
  }
}
