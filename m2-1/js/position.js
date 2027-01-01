// Honest position confidence. Independent of Follow/Explore.
// 15 s remains the M1.3 diagnostic rule only. Navigation thresholds stay configurable.

import { AHEAD_MS, guessKind, interpret, readingAge } from "./clock.js";

export const DEFAULT_THRESHOLDS = {
  incomingCurrentMs: 5000,
  agingAfterMs: 2500,
  untrustedMovingMs: 7000,
  untrustedCrawlMs: 10000,
  heldAfterMs: 2000,
  stopMaxMps: 1,
  crawlMaxMps: 5,
};

const fin = Number.isFinite;

function motionOf(speed, crawlMax, stopMax) {
  if (!fin(speed) || speed < 0) return "unknown";
  if (speed < stopMax) return "stopped";
  if (speed < crawlMax) return "crawl";
  return "moving";
}

function headingFrom(prev, next) {
  if (!prev || !next) return null;
  const toRad = Math.PI / 180;
  const y = Math.sin((next[0] - prev[0]) * toRad) * Math.cos(next[1] * toRad);
  const x =
    Math.cos(prev[1] * toRad) * Math.sin(next[1] * toRad) -
    Math.sin(prev[1] * toRad) * Math.cos(next[1] * toRad) * Math.cos((next[0] - prev[0]) * toRad);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function realClock() {
  return {
    wall: Date.now(),
    mono: typeof performance !== "undefined" ? performance.now() : Date.now(),
  };
}

export class PositionEngine {
  constructor(thresholds = {}) {
    this.thresholds = { ...DEFAULT_THRESHOLDS, ...thresholds };
    this.clock = realClock;
    this.reset();
  }

  setClock(clock) {
    this.clock = typeof clock === "function" ? clock : realClock;
  }

  now(wall, mono) {
    if (fin(wall) && fin(mono)) return { wall, mono };
    const clock = this.clock();
    return {
      wall: fin(wall) ? wall : clock.wall,
      mono: fin(mono) ? mono : clock.mono,
    };
  }

  reset() {
    this.kind = 0;
    this.locked = false;
    this.lastRaw = null;
    this.lastAt = null;
    this.accepted = null;
    this.lastReliable = null;
    this.lastPair = null;
    this.mode = "follow";
    this.counts = { received: 0, accepted: 0, repeated: 0, staleIncoming: 0, rejected: 0 };
    this.lastEvent = "none";
    this.lastRejectReason = "none";
    this.startedAt = null;
    this.acquiredAt = null;
  }

  beginAcquisition(wall, mono) {
    ({ wall } = this.now(wall, mono));
    if (this.startedAt == null) this.startedAt = wall;
  }

  rejectReason(event) {
    const labels = {
      rejected: "invalid reading",
      clock: "unrecognized clock",
      backward: "timestamp went backward",
      ahead: "timestamp ahead of clock",
      "previous-day": "previous-day timestamp",
      "old-incoming": "stale incoming reading",
    };
    return labels[event] || event;
  }

  // Mode changes never change confidence or reset age.
  setUiMode(mode) {
    this.mode = mode === "explore" ? "explore" : "follow";
  }

  receive(reading, wall, mono) {
    ({ wall, mono } = this.now(wall, mono));
    if (this.startedAt == null) this.startedAt = wall;
    this.counts.received++;
    const t = reading?.timestamp;
    const c = reading?.coords || {};
    const valid =
      fin(c.latitude) && fin(c.longitude) && Math.abs(c.latitude) <= 90 && Math.abs(c.longitude) <= 180;
    if (!valid || !fin(t)) {
      this.counts.rejected++;
      this.lastEvent = "rejected";
      this.lastRejectReason = this.rejectReason("rejected");
      return this.snapshot(wall, mono);
    }

    if (this.lastRaw !== null && t === this.lastRaw) {
      this.counts.repeated++;
      this.lastEvent = "repeated";
      return this.snapshot(wall, mono);
    }

    const guess = guessKind(t, wall, this.kind);
    const kind = this.locked && guess !== this.kind ? 0 : guess;
    if (!kind) {
      this.counts.rejected++;
      this.lastEvent = "clock";
      this.lastRejectReason = this.rejectReason("clock");
      this.lastRaw = t;
      return this.snapshot(wall, mono);
    }
    if (kind !== this.kind) {
      this.kind = kind;
      this.lastAt = null;
    }

    const read = interpret(t, wall, kind, { kind: this.kind, lastAt: this.lastAt, lastRaw: this.lastRaw });
    const age = readingAge(read.at, wall);
    this.lastRaw = t;

    if (this.lastAt !== null && read.at < this.lastAt) {
      this.counts.rejected++;
      this.lastEvent = "backward";
      this.lastRejectReason = this.rejectReason("backward");
      return this.snapshot(wall, mono);
    }
    if (age < -AHEAD_MS) {
      this.counts.rejected++;
      this.lastEvent = "ahead";
      this.lastRejectReason = this.rejectReason("ahead");
      return this.snapshot(wall, mono);
    }

    this.lastAt = read.at;
    const incomingCurrent = age <= this.thresholds.incomingCurrentMs && age >= -AHEAD_MS;
    if (!incomingCurrent) {
      this.counts.staleIncoming++;
      this.lastEvent = read.previousDay ? "previous-day" : "old-incoming";
      this.lastRejectReason = read.previousDay
        ? this.rejectReason("previous-day")
        : read.dayUncertain
          ? "stale incoming reading; day uncertain"
          : this.rejectReason("old-incoming");
      return this.snapshot(wall, mono);
    }

    const pair = [c.longitude, c.latitude];
    const speed = fin(c.speed) ? c.speed : this.estimateSpeed(pair, read.at);
    const heading = fin(c.heading) ? c.heading : headingFrom(this.lastPair, pair);
    this.accepted = {
      pair,
      at: read.at,
      wall,
      mono,
      ageAtAccept: Math.max(0, age),
      speed,
      heading,
      accuracy: fin(c.accuracy) ? c.accuracy : null,
      previousDay: read.previousDay,
    };
    this.lastReliable = { ...this.accepted };
    this.lastPair = pair;
    this.locked = true;
    this.counts.accepted++;
    this.lastEvent = "accepted";
    if (this.acquiredAt == null) this.acquiredAt = wall;
    return this.snapshot(wall, mono);
  }

  estimateSpeed(pair, at) {
    if (!this.accepted) return null;
    const dt = Math.max((at - this.accepted.at) / 1000, 0.1);
    const latM = 111320;
    const lngM = 111320 * Math.cos((pair[1] * Math.PI) / 180);
    const d = Math.hypot((pair[0] - this.accepted.pair[0]) * lngM, (pair[1] - this.accepted.pair[1]) * latM);
    return d / dt;
  }

  snapshot(wall, mono) {
    ({ wall, mono } = this.now(wall, mono));
    const th = this.thresholds;
    if (!this.accepted) {
      return {
        state: "finding",
        label: "Finding position",
        looksCurrent: false,
        followAllowed: false,
        ageMs: null,
        pair: this.lastReliable?.pair || null,
        heading: null,
        speed: null,
        motion: "unknown",
        lastEvent: this.lastEvent,
        lastRejectReason: this.lastRejectReason,
        acquisitionMs: this.acquisitionMs(wall),
        counts: { ...this.counts },
        uiMode: this.mode,
      };
    }

    const ageMs = this.accepted.ageAtAccept + Math.max(0, mono - this.accepted.mono);
    const speed = this.accepted.speed;
    const motion = motionOf(speed, th.crawlMaxMps, th.stopMaxMps);
    const frozen = this.lastEvent === "repeated" || ageMs > th.incomingCurrentMs;
    let state = "current";

    if (motion === "stopped") {
      if (frozen || ageMs >= th.heldAfterMs) state = "held";
      else if (ageMs >= th.agingAfterMs) state = "aging";
    } else {
      // Unknown motion is treated like moving: freeze becomes untrusted, not held.
      const limit = motion === "crawl" ? th.untrustedCrawlMs : th.untrustedMovingMs;
      if (ageMs >= limit) state = "untrusted";
      else if (ageMs >= th.agingAfterMs) state = "aging";
    }

    const looksCurrent = state === "current";
    const followAllowed = state === "current" || state === "aging";
    const labels = {
      current: "Position current",
      aging: "Position aging",
      held: "Position held",
      untrusted: "Position untrusted",
      finding: "Finding position",
    };

    return {
      state,
      label: labels[state],
      looksCurrent,
      followAllowed,
      ageMs,
      pair: state === "untrusted" ? this.lastReliable.pair : this.accepted.pair,
      heading: state === "held" || state === "untrusted" ? null : this.accepted.heading,
      speed,
      motion,
      lastEvent: this.lastEvent,
      lastRejectReason: this.lastRejectReason,
      acquisitionMs: this.acquisitionMs(wall),
      counts: { ...this.counts },
      uiMode: this.mode,
      lastReliable: this.lastReliable?.pair || null,
    };
  }

  acquisitionMs(wall) {
    if (this.startedAt == null) return null;
    if (this.acquiredAt != null) return Math.max(0, this.acquiredAt - this.startedAt);
    ({ wall } = this.now(wall));
    return Math.max(0, wall - this.startedAt);
  }
}

export function formatAge(ageMs) {
  if (!fin(ageMs)) return "Age —";
  const s = ageMs / 1000;
  if (s < 120) return "Age " + s.toFixed(1) + " s";
  if (s < 7200) return "Age " + Math.floor(s / 60) + " min " + Math.floor(s % 60) + " s";
  return "Age " + (s / 3600).toFixed(1) + " h";
}
