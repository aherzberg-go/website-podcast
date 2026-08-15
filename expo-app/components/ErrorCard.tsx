// The error card — the terminal state of a failed job, one card shape for
// every kind. WHAT failed and which ways out exist come from lib/errors'
// table; what the buttons then do is the screen's business, handed in as
// props. Ported from the web's renderError (frontend/app.js:1332-1392),
// skinned per design canvas 4e/4f.

import { useState } from 'react';
import { Pressable, Text, View, type TextStyle } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type { Job } from '../lib/api';
import { specFor } from '../lib/errors';
import { color, font, radius, space, type as t } from '../theme';

// The 13px tabular line the head's meta and the numbers box share.
const num: TextStyle = { fontFamily: font.body, fontSize: 13, fontVariant: ['tabular-nums'] };

export default function ErrorCard({ job, onRestart, onClear }: {
  job: Job;                          // state === 'error'
  onRestart: (job: Job) => void;     // unforced retry with the job's own params
  onClear: (clearsUrl: boolean) => void;  // dismiss; true → screen also empties the URL field
}) {
  const { kind, spec } = specFor(job.error_kind);
  const resuming = kind === 'synthesis' && (job.chunks_done ?? 0) > 0;
  const message = job.error || 'Something went wrong.';
  const meta = spec.meta?.(job) ?? '';

  return (
    <View style={{
      borderRadius: radius.card, padding: space.s4, gap: space.s3,
      backgroundColor: color.errorFill,
    }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: space.s2 }}>
        <View style={{
          alignSelf: 'flex-start', borderRadius: radius.pill,
          paddingVertical: 3, paddingHorizontal: 10,
          backgroundColor: 'rgba(192,57,43,.18)',
        }}>
          <Text style={{ fontFamily: font.bodySemi, fontSize: 11, color: color.errorInk }}>{spec.tag}</Text>
        </View>
        {meta !== '' && (
          <Text style={[num, { color: color.neutral700, textAlign: 'right', flexShrink: 1 }]}>{meta}</Text>
        )}
      </View>

      {/* Verbatim from backend/errors.py, in English. Do not translate —
          "die Strings in errors.py sind der Vertrag mit dem Nutzer" (4f). */}
      <Text style={[t.body, { color: color.text }]}>{message}</Text>

      {kind === 'too_long' && (
        // Both numbers quoted from the snapshot, never re-derived: the length
        // policy is the server's, the card only states it.
        <View style={{
          gap: 10, borderRadius: radius.md, backgroundColor: color.neutral100,
          paddingVertical: space.s3, paddingHorizontal: space.s4,
        }}>
          <NumberRow label="Dieser Artikel" value={`rund ${Math.ceil(job.longest_seconds / 60)} min`} />
          <NumberRow label="Erlaubt" value={`${Math.round(job.ceiling_seconds / 60)} min`} muted />
        </View>
      )}

      {spec.hint !== '' && (
        <Text style={[t.note, { color: color.neutral700 }]}>{spec.hint}</Text>
      )}

      <View style={{ gap: space.s2 }}>
        {spec.copy && <CopyButton message={message} />}
        {!spec.noRetry && (
          <Btn
            kind={resuming ? 'primary' : spec.copy ? 'ghost' : 'secondary'}
            label={resuming ? `Ab Chunk ${(job.chunks_done ?? 0) + 1} fortsetzen` : 'Erneut versuchen'}
            onPress={() => onRestart(job)}
          />
        )}
        {spec.dismiss !== '' && (
          // Promoted to primary when there is no retry beside it: a card whose
          // only action is a ghost button reads as having no way forward.
          <Btn
            kind={spec.noRetry ? 'primary' : 'ghost'}
            label={spec.dismiss}
            onPress={() => onClear(!!spec.clearsUrl)}
          />
        )}
      </View>
    </View>
  );
}

// auth only: the message carries the literal gcloud command, and the fastest
// way out is pasting it into a terminal. On clipboard failure the button
// itself becomes the command to read and retype (the web's fallback,
// app.js:1347-1356).
function CopyButton({ message }: { message: string }) {
  const [label, setLabel] = useState('Befehl kopieren');
  return (
    <Btn
      kind="primary"
      label={label}
      onPress={async () => {
        const command = (message.match(/gcloud .*/) || [''])[0];
        try {
          await Clipboard.setStringAsync(command);
          setLabel('Kopiert');
        } catch {
          setLabel(command);
        }
      }}
    />
  );
}

function NumberRow({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  const ink = muted ? color.neutral700 : color.text;
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.s2 }}>
      <Text style={[num, { color: ink }]}>{label}</Text>
      <Text style={[num, { color: ink }]}>{value}</Text>
    </View>
  );
}

function Btn({ kind, label, onPress }: {
  kind: 'primary' | 'secondary' | 'ghost';
  label: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        minHeight: kind === 'primary' ? 48 : 44,
        borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center',
        backgroundColor: kind === 'primary' ? color.accent : 'transparent',
        borderWidth: kind === 'secondary' ? 1 : 0,
        borderColor: kind === 'secondary' ? color.divider : 'transparent',
      }}
    >
      <Text style={{
        fontFamily: font.heading, fontSize: 15,
        color: kind === 'primary' ? color.bg : kind === 'ghost' ? color.accent700 : color.text,
      }}>
        {label}
      </Text>
    </Pressable>
  );
}
