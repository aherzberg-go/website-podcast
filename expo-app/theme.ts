// Mirrors frontend/styles.css. Same names, same values — when the design
// system changes, change it here and nowhere else.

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

  // The one value the design system does not define; carried over from the
  // web frontend so an error looks the same in both.
  error: '#c0392b',
  errorInk: '#7d2018',
  // The design canvas is explicit about the error-card surface: "Fläche
  // #f4e5dd" (job cards 4e/4f) — not the web's computed color-mix value.
  errorFill: '#f4e5dd',
  // color.error at 18% — the canvas's error tag.
  errorTagBg: 'rgba(192,57,43,.18)',
} as const;

export const space = { s1: 4.4, s2: 8.8, s3: 13.2, s4: 17.6, s6: 26.4, s8: 35.2 } as const;

// Print identity is rectangular; on screen we soften. Buttons, tags, inputs
// and segments are pills — 999 everywhere.
export const radius = { sm: 8, md: 16, lg: 28, card: 32.2, pill: 999 } as const;

export const font = {
  heading: 'Caprasimo_400Regular',
  body: 'Figtree_400Regular',
  bodySemi: 'Figtree_600SemiBold',
} as const;

export const type = {
  h1: { fontFamily: font.heading, fontSize: 30, lineHeight: 33, letterSpacing: -0.45 },
  h1Hero: { fontFamily: font.heading, fontSize: 30, lineHeight: 32.4, letterSpacing: -0.45 },
  h2: { fontFamily: font.heading, fontSize: 20, lineHeight: 22.4, letterSpacing: -0.3 },
  title: { fontFamily: font.bodySemi, fontSize: 14.5, lineHeight: 20 },
  body: { fontFamily: font.body, fontSize: 15, lineHeight: 23 },
  small: { fontFamily: font.body, fontSize: 14, lineHeight: 22 },
  meta: { fontFamily: font.body, fontSize: 11.5, lineHeight: 16 },
  note: { fontFamily: font.body, fontSize: 12, lineHeight: 18 },
  // The tiny group label over a settings section or a radio group. Color and
  // uppercasing stay caller-side.
  overline: { fontFamily: font.bodySemi, fontSize: 11, letterSpacing: 0.5, lineHeight: 14 },
} as const;

// Every tap target. 44 is the floor, not the target.
export const hit = { min: 44, primary: 52 } as const;

// One disabled look for every control (mini-player, transport, form).
export const opacity = { disabled: 0.45 } as const;
