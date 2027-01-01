// Truck clock interpretation from the M1.3 findings.
// Microseconds since local midnight, including previous-day first fixes.
// A repeated timestamp is not a new reading. Age is measured from the interpreted fix time.

export const DAY_MS = 86400000;
export const AHEAD_MS = 2000;
export const WRAP_MS = 60000;
export const KINDS = {
  1: "unix-ms",
  2: "unix-s",
  3: "unix-us",
  4: "midnight-us",
};
const SCALE = { 1: 1, 2: 1000, 3: 0.001, 4: 0.001 };

const fin = Number.isFinite;

function dayStart(wall, shift = 0) {
  const d = new Date(wall);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + shift).getTime();
}

function onDay(wall, ms, shift = 0) {
  const d = new Date(wall);
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + shift, h, m, 0, Math.round(ms % 60000)).getTime();
}

export function guessKind(t, wall, known) {
  if (known === 4 && t === 0) return 4;
  if (!fin(t) || t < 0) return 0;
  for (const k of [1, 2, 3]) if (Math.abs(wall - t * SCALE[k]) <= 30 * DAY_MS) return k;
  return t / 1000 < DAY_MS ? 4 : 0;
}

export function interpret(t, wall, kind, prior) {
  if (kind !== 4) {
    const at = t * SCALE[kind];
    return { at, previousDay: at < dayStart(wall), dayUncertain: false };
  }
  const ms = t / 1000;
  const today = onDay(wall, ms);
  if (prior && prior.kind === 4 && fin(prior.lastAt) && prior.lastAt < dayStart(wall)) {
    const d = ms - prior.lastRaw / 1000;
    if (d >= 0 && d <= 120000) return { at: onDay(prior.lastAt, ms), previousDay: true, dayUncertain: false };
  }
  if (today - wall > WRAP_MS) return { at: onDay(wall, ms, -1), previousDay: true, dayUncertain: false };
  // Kind 4 is time of day only. Age above the 5 s incoming rule is stale.
  // The 15 s M1.3 diagnostic must not mark that reading previous-day.
  // A later same-looking clock time can still be an earlier day, so report uncertainty.
  return { at: today, previousDay: false, dayUncertain: true };
}

export function readingAge(interpretedAt, wall) {
  return wall - interpretedAt;
}
