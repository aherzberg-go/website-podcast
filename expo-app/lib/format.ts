// German formatting, ported verbatim in behavior from frontend/app.js:135-205.
// One formatter each, built once at module level: constructing an Intl
// formatter costs far more than using one, and the running card formats a
// euro amount every second.

const EUR = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
export const euro = (n: number): string => EUR.format(n);

const COUNT = new Intl.NumberFormat('de-DE');
export const count = (n: number): string => COUNT.format(n);

// The dialog states a length and a price in the same breath, and they have to
// describe the same episode — so this is the rate the quoted price implies,
// not the raw one. Written as the division rather than as 112.5 so that both
// Python names remain greppable from here.
const WORDS_PER_MINUTE = 135 / 1.2;   // pricing.WORDS_PER_MINUTE / ESTIMATE_MARGIN

/* A span rather than a single number, because it is an estimate and a single
   number reads as a promise. */
export const estimatedMinutes = (words: number): string => {
  const minutes = (words || 0) / WORDS_PER_MINUTE;
  const low = Math.max(1, Math.floor(minutes));
  return `${low}–${low + 1} Minuten`;
};

export const duration = (seconds: number): string => {
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m ? `${m} min ${s} s` : `${s} s`;
};

/* mm:ss, the player's and the library's clock. Hours roll into the minutes
   rather than adding a third field: nothing here can exceed 30 minutes. */
export const clock = (seconds: number): string => {
  const total = Math.max(0, Math.floor(seconds || 0));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}`
       + `:${String(total % 60).padStart(2, '0')}`;
};

/* "2 h 51 min" for the library summary; minutes alone below the hour. */
export const hoursAndMinutes = (seconds: number): string => {
  const minutes = Math.round((seconds || 0) / 60);
  const h = Math.floor(minutes / 60);
  return h ? `${h} h ${minutes % 60} min` : `${minutes} min`;
};

export const megabytes = (bytes: number): string =>
  `${COUNT.format(Math.round((bytes || 0) / 1e6))} MB`;

// "heute", "gestern", then a real date — the shape the library's meta line shows.
const DAY = new Intl.DateTimeFormat('de-DE', { day: 'numeric', month: 'long' });
const FULL_DAY = new Intl.DateTimeFormat('de-DE',
  { day: 'numeric', month: 'long', year: 'numeric' });

// Day difference between LOCAL midnights, so 23:50 yesterday is "gestern"
// even ten minutes later. Math.round absorbs DST's 23- and 25-hour days.
function daysAgo(created: string): number | null {
  const then = new Date(created);
  if (Number.isNaN(then.getTime())) return null;
  const midnight = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((midnight(new Date()) - midnight(then)) / 86400000);
}

export const shortDate = (created: string): string => {
  const days = daysAgo(created);
  if (days === null) return '';
  if (days === 0) return 'heute';
  if (days === 1) return 'gestern';
  return DAY.format(new Date(created));
};

export const longDate = (created: string): string => {
  const then = new Date(created);
  return Number.isNaN(then.getTime()) ? '' : FULL_DAY.format(then);
};
