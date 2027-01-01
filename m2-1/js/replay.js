// Lightweight replay on the same interface as truck readings.
// Public Huntington Beach geometry only. Every trace is labeled simulated.

const HB = {
  start: [-118.0064978, 33.7124259],
  mid: [-118.0065117, 33.7136923],
  turn: [-118.0043273, 33.7155204],
  east: [-118.0028298, 33.7155413],
  edge: [-117.9772593, 33.7157166],
  nearEdge: [-117.9692, 33.7157166],
  outside: [-117.9664539, 33.7159362],
  side: [-118.0102, 33.7104],
};

function midnightUs(wall, offsetMs = 0) {
  const d = new Date(wall + offsetMs);
  const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((wall + offsetMs - midnight) * 1000);
}

function reading(wall, lng, lat, speed, heading, timestamp) {
  return {
    timestamp: timestamp ?? midnightUs(wall),
    coords: {
      longitude: lng,
      latitude: lat,
      speed,
      heading,
      accuracy: 6,
    },
  };
}

function lerp(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export const TRACES = {
  "urban-current": {
    label: "Current urban motion",
    simulated: true,
    steps: Array.from({ length: 12 }, (_, i) => {
      const p = lerp(HB.start, HB.mid, i / 11);
      return { waitMs: 400, lng: p[0], lat: p[1], speed: 12, heading: 0 };
    }),
  },
  crawl: {
    label: "Crawl with current fixes",
    simulated: true,
    steps: Array.from({ length: 8 }, (_, i) => {
      const p = lerp(HB.mid, HB.turn, i / 7);
      return { waitMs: 500, lng: p[0], lat: p[1], speed: 2.2, heading: 40 };
    }),
  },
  "stable-stop": {
    label: "Stable stop with advancing timestamps",
    simulated: true,
    steps: Array.from({ length: 10 }, (_, i) => ({
      waitMs: 700,
      lng: HB.turn[0],
      lat: HB.turn[1],
      speed: 0,
      heading: 90,
      note: i,
    })),
  },
  "repeated-timestamps": {
    label: "Repeated timestamps",
    simulated: true,
    steps: [
      { waitMs: 200, lng: HB.start[0], lat: HB.start[1], speed: 11, heading: 0 },
      { waitMs: 200, lng: HB.start[0], lat: HB.start[1], speed: 11, heading: 0, repeat: true },
      { waitMs: 200, lng: HB.start[0], lat: HB.start[1], speed: 11, heading: 0, repeat: true },
      { waitMs: 400, lng: HB.mid[0], lat: HB.mid[1], speed: 11, heading: 0 },
    ],
  },
  "stall-74s": {
    label: "74 s stationary timestamp stall",
    simulated: true,
    steps: [
      { waitMs: 200, lng: HB.turn[0], lat: HB.turn[1], speed: 0, heading: 90 },
      ...Array.from({ length: 16 }, () => ({
        waitMs: 4600,
        lng: HB.turn[0],
        lat: HB.turn[1],
        speed: 0,
        heading: 90,
        repeat: true,
      })),
    ],
  },
  "moving-freeze": {
    label: "Frozen moving position",
    simulated: true,
    steps: [
      { waitMs: 200, lng: HB.start[0], lat: HB.start[1], speed: 14, heading: 0 },
      ...Array.from({ length: 8 }, () => ({
        waitMs: 1000,
        lng: HB.start[0],
        lat: HB.start[1],
        speed: 14,
        heading: 0,
        repeat: true,
      })),
    ],
  },
  "previous-day-first": {
    label: "Previous-day first fix",
    simulated: true,
    steps: [
      { waitMs: 200, lng: HB.start[0], lat: HB.start[1], speed: 0, heading: 0, previousDay: true },
      { waitMs: 800, lng: HB.start[0], lat: HB.start[1], speed: 0, heading: 0, previousDay: true },
      { waitMs: 400, lng: HB.start[0], lat: HB.start[1], speed: 0, heading: 0 },
    ],
  },
  "hours-old-first": {
    label: "Hours-old first fix",
    simulated: true,
    steps: [
      { waitMs: 200, lng: HB.start[0], lat: HB.start[1], speed: 0, heading: 0, ageMs: 8 * 3600000 },
      { waitMs: 600, lng: HB.mid[0], lat: HB.mid[1], speed: 10, heading: 0 },
    ],
  },
  "delayed-current": {
    label: "Delayed initial current fix",
    simulated: true,
    steps: [
      { waitMs: 200, lng: HB.start[0], lat: HB.start[1], speed: 0, heading: 0, ageMs: 35 * 60000 },
      { waitMs: 1200, lng: HB.start[0], lat: HB.start[1], speed: 0, heading: 0, ageMs: 35 * 60000, repeat: false },
      { waitMs: 400, lng: HB.start[0], lat: HB.start[1], speed: 0, heading: 0 },
    ],
  },
  "loss-recovery": {
    label: "Temporary loss and recovery",
    simulated: true,
    steps: [
      { waitMs: 200, lng: HB.start[0], lat: HB.start[1], speed: 12, heading: 0 },
      { waitMs: 400, lng: HB.mid[0], lat: HB.mid[1], speed: 12, heading: 0 },
      { waitMs: 8000, silent: true },
      { waitMs: 300, lng: HB.turn[0], lat: HB.turn[1], speed: 10, heading: 80 },
    ],
  },
  coverage: {
    label: "Leave and re-enter coverage",
    simulated: true,
    steps: [
      { waitMs: 900, lng: HB.nearEdge[0], lat: HB.nearEdge[1], speed: 11, heading: 90 },
      { waitMs: 900, lng: HB.outside[0], lat: HB.outside[1], speed: 11, heading: 90 },
      { waitMs: 900, lng: HB.nearEdge[0], lat: HB.nearEdge[1], speed: 11, heading: 270 },
      { waitMs: 700, lng: HB.side[0], lat: HB.side[1], speed: 8, heading: 250 },
    ],
  },
};

export class ReplaySource {
  constructor(engine, { onUpdate, canReceive } = {}) {
    this.engine = engine;
    this.onUpdate = onUpdate;
    this.canReceive = canReceive;
    this.timer = null;
    this.running = false;
    this.traceId = null;
    this.frozenTs = null;
    this.sim = null;
    this.simReal = 0;
    this.nextWaitMs = 0;
  }

  nowClocks() {
    const real = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (!this.sim) {
      return { wall: Date.now(), mono: real };
    }
    let wall = this.sim.wall;
    let mono = this.sim.mono;
    const elapsed = Math.max(0, real - this.simReal);
    if (this.running && this.nextWaitMs) {
      const play = Math.min(this.nextWaitMs, 50);
      const frac = play > 0 ? Math.min(1, elapsed / play) : 1;
      wall += frac * this.nextWaitMs;
      mono += frac * this.nextWaitMs;
    } else if (!this.running) {
      wall += elapsed;
      mono += elapsed;
    }
    return { wall, mono };
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.nextWaitMs = 0;
    if (this.sim) this.simReal = typeof performance !== "undefined" ? performance.now() : Date.now();
  }

  start(traceId, wall0 = Date.now()) {
    const trace = TRACES[traceId];
    if (!trace) throw new Error("Unknown replay trace " + traceId);
    this.stop();
    this.running = true;
    this.traceId = traceId;
    this.frozenTs = null;
    this.wall0 = wall0;
    this.mono0 = typeof performance !== "undefined" ? performance.now() : wall0;
    this.sim = { wall: wall0, mono: this.mono0 };
    this.simReal = this.mono0;
    this.nextWaitMs = trace.steps[0]?.waitMs || 0;
    this.engine.setClock(() => this.nowClocks());
    this.engine.beginAcquisition(wall0, this.mono0);
    let i = 0;
    let wall = wall0;
    const step = () => {
      if (!this.running) return;
      const item = trace.steps[i++];
      if (!item) {
        this.running = false;
        this.nextWaitMs = 0;
        this.simReal = typeof performance !== "undefined" ? performance.now() : Date.now();
        return;
      }
      wall += item.waitMs;
      const mono = this.mono0 + (wall - this.wall0);
      this.sim = { wall, mono };
      this.simReal = typeof performance !== "undefined" ? performance.now() : Date.now();
      this.nextWaitMs = trace.steps[i]?.waitMs || 0;
      if (!item.silent) {
        let ts;
        if (item.repeat && this.frozenTs !== null) ts = this.frozenTs;
        else if (item.previousDay) {
          const d = new Date(wall);
          const ahead = new Date(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() + 3, d.getMinutes(), d.getSeconds());
          ts = midnightUs(ahead.getTime());
        }
        else if (item.ageMs) ts = midnightUs(wall - item.ageMs);
        else ts = midnightUs(wall);
        if (!item.repeat) this.frozenTs = ts;
        const readingObj = reading(wall, item.lng, item.lat, item.speed, item.heading, ts);
        if (!this.canReceive || this.canReceive()) {
          const snap = this.engine.receive(readingObj, wall, mono);
          this.onUpdate?.(snap, { simulated: true, traceId, reading: readingObj, wall });
        }
      } else {
        const snap = this.engine.snapshot(wall, mono);
        this.onUpdate?.(snap, { simulated: true, traceId, silent: true, wall });
      }
      if (!this.running) return;
      if (!trace.steps[i]) {
        this.running = false;
        this.nextWaitMs = 0;
        this.simReal = typeof performance !== "undefined" ? performance.now() : Date.now();
        return;
      }
      this.timer = setTimeout(step, Math.min(item.waitMs, 50));
    };
    step();
  }
}

export { HB as REPLAY_POINTS };
