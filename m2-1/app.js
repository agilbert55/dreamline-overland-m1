import * as maplibregl from "./vendor/maplibre-gl.mjs";
import { PositionEngine, formatAge } from "./js/position.js";
import { ReplaySource, TRACES } from "./js/replay.js";
import { TruckSource } from "./js/sources.js";
import { boundsFromMap, coverBanner, coverMask, fieldCoverage, viewportCoverage } from "./js/coverage.js";
import { openStoredPack } from "./js/pack.js";
import { buildStyle } from "./js/style.js";
import { BUILD_ID } from "./js/build.js";

maplibregl.setWorkerUrl(new URL("./vendor/maplibre-gl-worker.mjs", import.meta.url).href);

const root = new URL("./", location.href).href;
const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);

const engine = new PositionEngine();
const replay = new ReplaySource(engine, {
  onUpdate: onPosition,
  canReceive: () => ui.simulated,
});
const truck = new TruckSource(engine, {
  onUpdate: onPosition,
  canReceive: () => !ui.simulated,
  onError: (msg) => {
    if (ui.simulated) return;
    ui.activeError = msg;
    $("sourceNote").textContent = msg;
    $("statusLine").textContent = msg + ". Waiting for a current fix.";
  },
});

const ui = {
  mode: "follow",
  night: false,
  panned: false,
  followStarted: false,
  simulated: params.get("source") !== "truck",
  pack: null,
  files: null,
  map: null,
  marker: null,
  lastSnap: engine.snapshot(),
  road: "Huntington Beach",
  lastCamera: "",
  painting: false,
  mapReady: false,
  sourcesStarted: false,
  activeError: null,
};

window.__m21 = {
  ready: false,
  storedTileHits: 0,
  missingTiles: 0,
  externalAttempts: 0,
  snapshot: () => ui.lastSnap,
  coverage: () => currentCoverage(),
  roads: () => visibleRoads(),
  network: () => performance.getEntriesByType("resource").map((e) => e.name),
  display: () => ({
    label: $("confidenceLabel").textContent,
    age: $("confidenceAge").textContent,
    state: $("confidence").dataset.state,
    sub: $("instructionSub").textContent,
    title: $("instructionTitle").textContent,
    bannerHidden: $("coverBanner").hidden,
    banner: $("coverBanner").textContent,
    diagnostic: $("posDiag").textContent,
    marker: document.querySelector(".marker") ? document.querySelector(".marker").innerHTML : null,
    followAllowed: ui.lastSnap.followAllowed,
    mode: $("modeLabel").textContent,
  }),
};

function packStatusText() {
  if (!ui.pack) return "Stored pack verified.";
  return "Stored pack verified. " + ui.pack.counts.files + " files.";
}

function truckSourceText() {
  return "Truck location. Confidence uses accepted fixes, not callbacks.";
}

function clearActiveError() {
  if (!ui.activeError) return;
  ui.activeError = null;
  if (ui.simulated) {
    const trace = $("trace").value;
    $("sourceNote").textContent = "Simulated replay: " + (TRACES[trace]?.label || trace || "replay");
  } else {
    $("sourceNote").textContent = truckSourceText();
  }
  if (ui.pack) $("statusLine").textContent = packStatusText();
}

function onPosition(snap, meta) {
  if (meta?.simulated && !ui.simulated) return;
  if (meta && meta.simulated === false && ui.simulated) return;
  if ((snap?.counts?.received || 0) > 0) clearActiveError();
  ui.lastSnap = snap;
  paint();
}

function currentView() {
  if (!ui.map || !ui.pack) return "unknown";
  return viewportCoverage(boundsFromMap(ui.map), ui.pack.bounds);
}

function currentCoverage() {
  if (!ui.map || !ui.pack) return "unknown";
  const view = currentView();
  const pair = ui.lastSnap.pair;
  if (!pair) return view;
  return fieldCoverage(view, pair[0], pair[1], ui.pack.bounds);
}

function formatDiagnostic(snap) {
  const acq = Number.isFinite(snap.acquisitionMs) ? (snap.acquisitionMs / 1000).toFixed(1) + " s" : "—";
  const latest = snap.lastRejectReason && snap.lastRejectReason !== "none" ? snap.lastRejectReason : "—";
  const counts = snap.counts || {};
  return [
    "Build " + BUILD_ID,
    "Acquisition " + acq,
    "received " + (counts.received || 0),
    "accepted " + (counts.accepted || 0),
    "stale " + (counts.staleIncoming || 0),
    "repeated " + (counts.repeated || 0),
    "rejected " + (counts.rejected || 0),
    "latest " + latest,
  ].join(" · ");
}

function visibleRoads() {
  if (!ui.map) return [];
  const feats = ui.map.queryRenderedFeatures({ layers: ["road-label-major", "road-label-local"] });
  return [...new Set(feats.map((f) => f.properties?.name).filter(Boolean))];
}

function nearestRoad() {
  if (!ui.map || !ui.lastSnap.pair) return ui.road;
  const pt = ui.map.project(ui.lastSnap.pair);
  const feats = ui.map.queryRenderedFeatures([
    [pt.x - 24, pt.y - 24],
    [pt.x + 24, pt.y + 24],
  ], { layers: ["road-label-major", "road-label-local"] });
  return feats[0]?.properties?.name || ui.road;
}

function markerElement(snap) {
  const wrap = document.createElement("div");
  wrap.className = "marker";
  if (snap.state === "finding") return null;
  if (snap.state === "untrusted") {
    wrap.innerHTML = '<div class="untrusted"></div>';
    return wrap;
  }
  if (snap.state === "held" || snap.motion === "stopped" || ui.mode === "explore") {
    wrap.innerHTML = (snap.state === "held" ? '<div class="hold-ring"></div>' : "") + '<div class="stopped"></div>';
    return wrap;
  }
  wrap.innerHTML = (snap.state === "aging" ? '<div class="ring"></div>' : "") + '<div class="chevron"></div>';
  return wrap;
}

function drawMarker(snap) {
  if (ui.marker) {
    ui.marker.remove();
    ui.marker = null;
  }
  if (!ui.map || !snap.pair || snap.state === "finding") return;
  const el = markerElement(snap);
  if (!el) return;
  ui.marker = new maplibregl.Marker({ element: el, rotationAlignment: "map" }).setLngLat(snap.pair).addTo(ui.map);
  if (ui.mode === "follow" && snap.heading != null && snap.looksCurrent) ui.marker.setRotation(snap.heading);
}

function cameraKey(snap) {
  return [
    ui.mode,
    ui.panned ? 1 : 0,
    snap.state,
    snap.pair ? snap.pair.map((n) => n.toFixed(6)).join(",") : "",
    snap.heading == null ? "" : Math.round(snap.heading),
    snap.followAllowed ? 1 : 0,
  ].join("|");
}

function camera(snap) {
  if (!ui.map) return;
  const key = cameraKey(snap);
  if (key === ui.lastCamera) return;
  ui.lastCamera = key;
  const follow = ui.mode === "follow" && !ui.panned;
  const h = ui.map.getContainer().clientHeight || 924;
  if (follow && snap.followAllowed && snap.pair) {
    ui.followStarted = true;
    ui.map.setPadding({ top: Math.round(h * 0.34), bottom: 72, left: 0, right: 0 });
    const headingUp = snap.motion !== "stopped" && snap.heading != null && snap.looksCurrent;
    ui.map.jumpTo({
      center: snap.pair,
      zoom: 15.4,
      bearing: headingUp ? snap.heading : ui.map.getBearing(),
      pitch: 0,
    });
  } else if (ui.mode === "explore") {
    ui.map.setPadding({ top: 0, bottom: 88, left: 0, right: 0 });
    if (!ui.panned && snap.pair) ui.map.jumpTo({ center: snap.pair, zoom: 14.6, bearing: 0, pitch: 0 });
    else if (ui.map.getBearing() !== 0) ui.map.jumpTo({ bearing: 0 });
  } else if (!ui.followStarted) {
    ui.map.setPadding({ top: 0, bottom: 72, left: 0, right: 0 });
    ui.map.jumpTo({ center: ui.pack.center, zoom: 13.4, bearing: 0, pitch: 0 });
  } else if (snap.pair && (snap.state === "held" || snap.state === "untrusted")) {
    ui.map.jumpTo({ center: snap.pair, pitch: 0 });
  }
}

function paint() {
  if (ui.painting) return;
  ui.painting = true;
  try {
    const snap = engine.snapshot();
    ui.lastSnap = snap;
    ui.road = nearestRoad();
    const cover = currentCoverage();
    const pair = snap.pair;
    const banner = ui.map && ui.pack
      ? coverBanner({
        view: currentView(),
        lng: pair ? pair[0] : NaN,
        lat: pair ? pair[1] : NaN,
        packBounds: ui.pack.bounds,
      })
      : { show: false, text: "" };
    $("coverBanner").hidden = !banner.show;
    $("coverBanner").textContent = banner.text;
    $("posDiag").textContent = formatDiagnostic(snap);
    $("sim").hidden = !ui.simulated;
    $("confidenceLabel").textContent = snap.label;
    $("confidenceAge").textContent = formatAge(snap.ageMs);
    $("confidence").dataset.state = snap.state;
    $("modeLabel").textContent = ui.mode === "explore" ? "Explore" : snap.state === "untrusted" ? "Follow paused" : snap.state === "held" ? "Stopped" : "Follow";
    if (snap.state === "finding") {
      $("instructionTitle").textContent = "Finding position";
      $("instructionSub").textContent = "Waiting for a current fix";
    } else if (snap.state === "untrusted") {
      $("instructionTitle").textContent = "Last reliable point";
      $("instructionSub").textContent = "Not live";
    } else if (snap.state === "held") {
      $("instructionTitle").textContent = "Position held";
      $("instructionSub").textContent = "Not live";
    } else if (ui.mode === "explore") {
      $("instructionTitle").textContent = "Huntington Beach";
      $("instructionSub").textContent = "North up";
    } else {
      $("instructionTitle").textContent = ui.road;
      $("instructionSub").textContent = cover === "edge" ? "Saved map edge ahead" : "Continue";
    }
    $("recenter").hidden = !(ui.mode === "explore" || ui.panned);
    $("compass").hidden = ui.mode !== "explore";
    $("followBtn").classList.toggle("on", ui.mode === "follow");
    $("exploreBtn").classList.toggle("on", ui.mode === "explore");
    document.body.classList.toggle("night", ui.night);
    drawMarker(snap);
    camera(snap);
    if (ui.mapReady) window.__m21.ready = true;
  } finally {
    ui.painting = false;
  }
}

function setMode(mode) {
  ui.mode = mode;
  engine.setUiMode(mode);
  ui.panned = false;
  ui.lastCamera = "";
  paint();
}

async function startMap(pack) {
  const files = pack.files;
  ui.files = files;
  ui.pack = pack.manifest;
  maplibregl.addProtocol("m21", async (req) => {
    const name = decodeURIComponent(req.url.replace(/^m21:\/\//, ""));
    const buf = files.get(name);
    if (buf) {
      window.__m21.storedTileHits++;
      return { data: buf.slice(0) };
    }
    window.__m21.missingTiles++;
    throw new Error("M2.1 stored asset missing " + name);
  });

  const style = buildStyle({
    night: ui.night,
    follow: ui.mode === "follow",
    bounds: pack.manifest.bounds,
    cover: coverMask(pack.manifest.bounds),
  });
  ui.map = new maplibregl.Map({
    container: "map",
    style,
    center: pack.manifest.center,
    zoom: 13.4,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    refreshExpiredTiles: false,
  });
  ui.map.on("dragstart", () => {
    ui.panned = true;
    $("recenter").hidden = false;
  });
  ui.map.on("moveend", () => paint());
  ui.map.on("error", (e) => {
    const msg = e?.error?.message || e?.message || "Map render error";
    $("statusLine").textContent = "Map render error: " + msg;
  });
  await new Promise((res, rej) => {
    ui.map.once("load", res);
    ui.map.once("error", (e) => {
      if (!ui.map.loaded()) rej(e.error || e);
    });
  });
  ui.mapReady = true;
}

async function applyNight(night) {
  ui.night = night;
  if (!ui.map) return;
  const style = buildStyle({
    night,
    follow: ui.mode === "follow",
    bounds: ui.pack.bounds,
    cover: coverMask(ui.pack.bounds),
  });
  ui.map.setStyle(style);
  await new Promise((res) => ui.map.once("idle", res));
  paint();
}

function bind() {
  $("followBtn").onclick = () => setMode("follow");
  $("exploreBtn").onclick = () => setMode("explore");
  $("recenter").onclick = () => {
    ui.panned = false;
    ui.lastCamera = "";
    paint();
  };
  $("nightBtn").onclick = () => applyNight(!ui.night);
  $("replayBtn").onclick = () => selectReplay($("trace").value);
  $("truckBtn").onclick = () => selectTruck();
  for (const [id, trace] of Object.entries(TRACES)) {
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = trace.label;
    $("trace").append(opt);
  }
}

function selectReplay(id) {
  truck.stop();
  ui.simulated = true;
  ui.activeError = null;
  engine.reset();
  ui.followStarted = false;
  ui.lastCamera = "";
  if (ui.mapReady) replay.start(id);
  $("sourceNote").textContent = "Simulated replay: " + (TRACES[id]?.label || id);
  if (ui.pack) $("statusLine").textContent = packStatusText();
  $("sim").hidden = false;
  paint();
}

function selectTruck() {
  replay.stop();
  ui.simulated = false;
  ui.activeError = null;
  engine.reset();
  engine.setClock(() => ({ wall: Date.now(), mono: performance.now() }));
  ui.followStarted = false;
  ui.lastCamera = "";
  if (ui.mapReady || ui.sourcesStarted) truck.start();
  $("sim").hidden = true;
  $("sourceNote").textContent = truckSourceText();
  if (ui.pack) $("statusLine").textContent = packStatusText();
  paint();
}

function startSelectedSource() {
  ui.sourcesStarted = true;
  if (!ui.simulated) {
    truck.start();
    if (!$("sourceNote").textContent) {
      $("sourceNote").textContent = truckSourceText();
    }
    return;
  }
  const trace = $("trace").value || params.get("trace") || "urban-current";
  $("trace").value = trace;
  replay.start(trace);
  $("sourceNote").textContent = "Simulated replay: " + (TRACES[trace]?.label || trace);
}

async function main() {
  bind();
  if (params.get("source") !== "truck") {
    $("trace").value = params.get("trace") || "urban-current";
  }
  $("statusLine").textContent = "Opening the stored Huntington Beach pack…";
  const pack = await openStoredPack(root);
  if (!pack.ok) {
    $("statusLine").textContent = pack.reason + ". Return to Prepare while connected.";
    return;
  }
  $("statusLine").textContent = "Stored pack verified. " + pack.manifest.counts.files + " files.";
  await startMap(pack);
  startSelectedSource();
  setInterval(() => paint(), 250);
}

main().catch((err) => {
  $("statusLine").textContent = String(err.message || err);
});
