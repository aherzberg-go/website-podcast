// The waveform. Everything here is geometry — no state, no animation
// (the design system forbids ambient motion: the bars change colour as the
// position moves and do nothing else).
//
// DATA: episode.peaks — number[], each 0…100, produced server-side from the
// WAV. Length is whatever the encoder produced; it is NOT the bar count.
// If peaks is empty (older records predate the field) we draw a flat strip at
// peak 50 rather than nothing, exactly as the web app does.
//
// GEOMETRY (matches frontend/app.css .wf and the 1k mockup):
//   bar width      3
//   gap            2      → pitch 5
//   height         10 + peak * 0.3   → 10…40, so the strip is 40 tall
//   strip height   40, bars centred on the middle line
//   bar count      floor((measuredWidth + GAP) / PITCH)
//                  402pt phone → 402 − 2×17.6 (screen) − 2×17.6 (card) = 331.6
//                  → 66 bars. Never hard-code 66: measure with onLayout, the
//                  card is the same component on a 320pt SE and a 430pt Max.
//   played         color.accent   #c67139
//   unplayed       color.neutral400 #c0b6a5
//
// RESAMPLING — both directions, because peaks.length is not bar count:
//   more peaks than bars  → bucket, take the MAX of each bucket. Not the mean:
//                           the mean of a speech envelope flattens into a grey
//                           sausage, the max keeps the syllable structure that
//                           makes the strip readable as speech.
//   fewer peaks than bars → nearest neighbour (index * peaks.length / bars).
//                           No interpolation; a smoothed ramp between two real
//                           peaks is a drawing of data that does not exist.
//
// TAP / SCRUB:
//   The mapping is measured across the BARS, not across the card: the strip is
//   inset by the card padding, and using the container's width would put a tap
//   at the left edge somewhere after the start.
//   x <= 0            → 0
//   x >= stripWidth   → duration − 0.25  (never exactly duration: seeking to
//                       the very end fires "ended" and the episode stops,
//                       which is not what a tap on the right edge means)
//   between           → (x / stripWidth) * duration
//   A drag scrubs continuously and only commits on release, so the position
//   label follows the finger but the audio does not stutter.

import { useRef, useState } from 'react';
import { PanResponder, View, type LayoutChangeEvent } from 'react-native';
import { color, radius } from '../theme';

const BAR = 3;
const GAP = 2;
const PITCH = BAR + GAP;
// One formula for the strip geometry: render and the gesture handlers must
// never disagree about where a bar sits.
const barsFor = (w: number) => Math.max(1, Math.floor((w + GAP) / PITCH));
const stripWidthFor = (w: number) => barsFor(w) * PITCH - GAP;
const MIN_H = 10;
const MAX_H = 40;
const FALLBACK_PEAK = 50;

export function resample(peaks: number[], bars: number): number[] {
  if (bars <= 0) return [];
  const src = peaks.length ? peaks : new Array(64).fill(FALLBACK_PEAK);
  if (src.length === bars) return src;

  if (src.length > bars) {
    const out: number[] = [];
    for (let i = 0; i < bars; i++) {
      const from = Math.floor((i * src.length) / bars);
      const to = Math.max(from + 1, Math.floor(((i + 1) * src.length) / bars));
      let max = 0;
      for (let j = from; j < to; j++) if (src[j] > max) max = src[j];
      out.push(max);
    }
    return out;
  }
  return Array.from({ length: bars }, (_, i) => src[Math.floor((i * src.length) / bars)]);
}

const heightOf = (peak: number) =>
  MIN_H + Math.round(Math.min(100, Math.max(0, peak)) * ((MAX_H - MIN_H) / 100));

export default function Waveform({
  peaks, position, duration, onSeek, onScrub,
}: {
  peaks: number[];
  position: number;              // seconds
  duration: number;              // episode.duration, seconds
  onSeek: (seconds: number) => void;
  onScrub?: (seconds: number | null) => void;   // null = scrub ended
}) {
  const [width, setWidth] = useState(0);
  const [dragAt, setDragAt] = useState<number | null>(null);
  const widthRef = useRef(0);

  const bars = barsFor(width);
  const values = resample(peaks, bars);

  // The PanResponder is created ONCE (useRef below), so its handlers close
  // over the first render forever — when width was still 0 and every tap
  // mapped past the 3pt strip and seeked to the end. Everything the handlers
  // need therefore goes through refs, refreshed on every render, and is read
  // at CALL time, never captured.
  const durationRef = useRef(duration);
  const seekRef = useRef(onSeek);
  const scrubRef = useRef(onScrub);
  durationRef.current = duration;
  seekRef.current = onSeek;
  scrubRef.current = onScrub;

  const secondsAt = (x: number) => {
    const d = durationRef.current;
    if (!d) return 0;
    const stripWidth = stripWidthFor(widthRef.current);
    if (x <= 0) return 0;
    if (x >= stripWidth) return Math.max(0, d - 0.25);
    return (x / stripWidth) * d;
  };

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderMove: (e) => {
        const s = secondsAt(e.nativeEvent.locationX);
        setDragAt(s);
        scrubRef.current?.(s);
      },
      onPanResponderRelease: (e) => {
        seekRef.current(secondsAt(e.nativeEvent.locationX));
        setDragAt(null);
        scrubRef.current?.(null);
      },
      onPanResponderTerminate: () => { setDragAt(null); scrubRef.current?.(null); },
    }),
  ).current;

  const at = dragAt ?? position;
  const playedBars = duration > 0 ? Math.round((at / duration) * bars) : 0;

  return (
    <View
      accessibilityRole="adjustable"
      accessibilityLabel="Position in der Folge"
      onLayout={(e: LayoutChangeEvent) => {
        widthRef.current = e.nativeEvent.layout.width;
        setWidth(e.nativeEvent.layout.width);
      }}
      // 12pt of invisible vertical slop: the bars are 10pt tall at their
      // quietest and a 10pt tap target is not one.
      hitSlop={{ top: 12, bottom: 12, left: 0, right: 0 }}
      style={styles.strip}
      {...pan.panHandlers}
    >
      {values.map((p, i) => (
        <View
          key={i}
          style={[
            styles.bar,
            { height: heightOf(p), backgroundColor: i < playedBars ? color.accent : color.neutral400 },
          ]}
        />
      ))}
    </View>
  );
}

const styles = {
  strip: {
    height: MAX_H,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: GAP,
    overflow: 'hidden' as const,   // clips the last partial bar
  },
  bar: { width: BAR, borderRadius: radius.pill },
};
