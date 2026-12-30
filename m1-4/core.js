// M1.4 movement profile, frame statistics and scoring. No DOM or MapLibre access.
export const NAV_SECONDS = 60, STRESS_SECONDS = 30, KEEP = 5;
export const PHASES = [
  { id: 'vector', label: 'Vector', map: 'vector', seconds: NAV_SECONDS, scored: true },
  { id: 'topo', label: 'USGS topo', map: 'topo', seconds: NAV_SECONDS, scored: true },
  { id: 'stress', label: 'Stress', map: 'vector', seconds: STRESS_SECONDS, scored: false },
];
export const LIMITS = { fps: 30, minFps: 20, p95: 100, freeze: 1000, hardFreeze: 2000, ready: 10000, hardReady: 15000 };
export const MIN_FREE = 200 * 1048576, MAX_PACK = 15 * 1048576;

// [seconds, metres per second (negative retraces), zoom, label]
export const START = 150;
export const PROFILE = [
  [12, 16, 15.2, 'Urban driving'],
  [4, 0, 15.2, 'Stopped'],
  [12, 4, 16.6, 'Slow driving'],
  [3, 0, 16.6, 'Stopped'],
  [17, -14, 15.8, 'Retracing'],
  [12, 16, 15.2, 'Urban driving'],
];

const R = Math.PI / 180;
export function metres(a, b) {
  const x = (b[0] - a[0]) * R * Math.cos((a[1] + b[1]) / 2 * R), y = (b[1] - a[1]) * R;
  return Math.hypot(x, y) * 6371000;
}
export function bearing(a, b) {
  const x = (b[0] - a[0]) * Math.cos((a[1] + b[1]) / 2 * R), y = b[1] - a[1];
  return (Math.atan2(x, y) / R + 360) % 360;
}
const turn = (a, b) => ((b - a + 540) % 360) - 180;
const mix = (a, b, f) => (a + turn(a, b) * f + 360) % 360;
const ease = f => { f = Math.min(1, Math.max(0, f)); return f * f * (3 - 2 * f); };

export function line(points) {
  const cum = [0];
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + metres(points[i - 1], points[i]));
  const length = cum[cum.length - 1];
  const at = d => {
    d = Math.min(length, Math.max(0, d));
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const f = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1), a = points[i - 1], b = points[i];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  };
  const heading = d => {
    const c = Math.min(length - 15, Math.max(15, d));
    return bearing(at(c - 15), at(c + 15));
  };
  return { points, length, at, heading };
}

// About two hours of earlier travel, one point per second, ending at the start.
export function history(points, n = 7200) {
  const l = line(points), out = [];
  for (let i = n; i >= 0; i--) {
    const back = (i * 8) % (2 * l.length);
    out.push(l.at(back <= l.length ? l.length - back : back - l.length));
  }
  return out;
}

// Precompute segment starts so any time maps to the same state.
const SEGMENTS = [];
{
  let t = 0, d = START, dir = 1, zoom = PROFILE[0][2];
  for (const [len, v, z, label] of PROFILE) {
    const next = v ? Math.sign(v) : dir;
    SEGMENTS.push({ t, len, v, d, z, z0: zoom, dir: next, dir0: dir, label });
    t += len; d += v * len; dir = next; zoom = z;
  }
}
export const profileLength = () => SEGMENTS.reduce((s, g) => s + g.len, 0);
export const segmentAt = t => SEGMENTS.find(g => t < g.t + g.len) || SEGMENTS[SEGMENTS.length - 1];

export function navAt(route, t) {
  t = Math.min(NAV_SECONDS, Math.max(0, t));
  const g = segmentAt(t), e = t - g.t, d = g.d + g.v * e;
  const base = route.heading(d), face = dir => dir > 0 ? base : (base + 180) % 360;
  const heading = g.dir !== g.dir0 ? mix(face(g.dir0), face(g.dir), ease(e / 2.5)) : face(g.dir);
  return { pos: route.at(d), heading, bearing: heading, zoom: g.z0 + (g.z - g.z0) * ease(e / 4), pitch: 0,
    speed: Math.abs(g.v), moving: g.v !== 0, label: g.label, d };
}

export function stressAt(center, t) {
  const a = t / STRESS_SECONDS * Math.PI * 6;
  return { pos: [center[0] + 0.008 * Math.sin(a), center[1] + 0.006 * Math.sin(a * 1.5)],
    heading: 0, bearing: (t * 60) % 360, zoom: 14.5 + 1.5 * Math.sin(t / 2.5), pitch: 30 + 20 * Math.sin(t / 4),
    speed: 0, moving: true, label: 'Stress', d: 0 };
}

// Collects intervals only while movement is expected.
export class Frames {
  constructor() { this.iv = []; this.last = null; this.moving = false; }
  setMoving(on, now) {
    if (on === this.moving) return;
    if (!on && this.last !== null) this.iv.push(now - this.last);
    this.moving = on; this.last = on ? now : null;
  }
  frame(now) {
    if (!this.moving) return;
    this.iv.push(now - this.last); this.last = now;
  }
  stats() {
    const n = this.iv.length;
    if (!n) return { frames: 0, fps: 0, median: null, p95: null, max: null };
    const s = [...this.iv].sort((a, b) => a - b), total = s.reduce((x, y) => x + y, 0);
    const q = p => s[Math.min(n - 1, Math.ceil(p * n) - 1)];
    return { frames: n, fps: total > 0 ? n * 1000 / total : 0, median: q(0.5), p95: q(0.95), max: s[n - 1] };
  }
}

export function score(p, readyMs) {
  const L = LIMITS;
  if (p.issue) return { verdict: 'inconclusive', why: p.issue };
  const hard = [], soft = [];
  if (p.blank) hard.push('blank map');
  if (p.lost && !p.restored) hard.push('graphics not restored');
  if (readyMs > L.hardReady) hard.push('recovery over 15 s');
  else if (readyMs > L.ready) soft.push('recovery over 10 s');
  if (p.max > L.hardFreeze) hard.push('freeze over 2 s');
  else if (p.max > L.freeze) soft.push('freeze over 1 s');
  if (p.fps < L.minFps) hard.push('under 20 fps');
  else if (p.fps < L.fps) soft.push('under 30 fps');
  if (p.p95 > L.p95) soft.push('95th percentile over 100 ms');
  if (hard.length) return { verdict: 'fail', why: hard.join(', ') };
  if (soft.length) return { verdict: 'marginal', why: soft.join(', ') };
  return { verdict: 'pass', why: '' };
}

const RANK = { pass: 0, marginal: 1, fail: 2 };
export function overall(run) {
  if (run.mode !== 'full') return 'unscored';
  if (run.fatal) return run.fatal.kind === 'render' ? 'fail' : 'inconclusive';
  const s = run.phases.filter(p => p.scored);
  if (s.some(p => p.verdict === 'fail')) return 'fail';
  if (s.length < 2 || s.some(p => p.verdict === 'inconclusive')) return 'inconclusive';
  return s.reduce((w, p) => RANK[p.verdict] > RANK[w] ? p.verdict : w, 'pass');
}

// runs: newest first. Only completed full runs at normal resolution count.
export function advice(runs) {
  const done = runs.filter(r => r.mode === 'full' && !r.reduced && r.verdict && r.verdict !== 'inconclusive');
  if (!done.length) return 'No conclusive run yet.';
  if (done[0].verdict === 'fail')
    return done[1]?.verdict === 'fail' ? 'Failure confirmed by two runs. Consider the Leaflet fallback.' : 'Failed once. Run again to confirm.';
  if (done[0].verdict === 'marginal') return 'Marginal. Try one reduced-resolution run.';
  return 'MapLibre met the navigation targets.';
}

export function acceleration(renderer, caveat) {
  const r = String(renderer || '');
  if (/swiftshader|llvmpipe|softpipe|software|basic render/i.test(r)) return 'No (software)';
  if (caveat === true) return 'No (performance caveat)';
  if (/nvidia|geforce|radeon|amd|intel|apple|adreno|mali|powervr|qualcomm|tegra/i.test(r)) return 'Yes';
  return 'Unknown';
}

// True when sampled pixels are nearly uniform.
export function isBlank(px) {
  const seen = new Set();
  for (let i = 0; i < px.length; i += 4) seen.add((px[i] >> 3) << 10 | (px[i + 1] >> 3) << 5 | px[i + 2] >> 3);
  return seen.size < 4;
}

export function classify(message) {
  const m = String(message || '');
  if (/M14 asset/.test(m)) return 'asset';
  if (/M14 storage/.test(m)) return 'storage';
  return 'render';
}
