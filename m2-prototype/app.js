import * as maplibregl from "./vendor/maplibre-gl.mjs";

maplibregl.setWorkerUrl(new URL("./vendor/maplibre-gl-worker.mjs", import.meta.url).href);

const params = new URLSearchParams(location.search);
const capture = params.get("capture") === "1";
const presentStart = params.get("controls") !== "1" || capture;

const SCENES = [
  { id: "hb-m21-day", label: "HB day", area: "hb", mode: "follow", palette: "day", confidence: "current", m21: true },
  { id: "hb-m21-night", label: "HB night", area: "hb", mode: "follow", palette: "night", confidence: "current", m21: true },
  { id: "hb-m21-junction", label: "HB junction", area: "hb", mode: "follow", palette: "day", confidence: "current", pose: "junction", m21: true },
  { id: "hb-m21-explore", label: "HB explore", area: "hb", mode: "explore", palette: "day", confidence: "stopped", m21: true },
  { id: "hb-finding", label: "Finding", area: "hb", mode: "follow", palette: "day", confidence: "finding", m21: true },
  { id: "hb-aging", label: "Aging", area: "hb", mode: "follow", palette: "day", confidence: "aging", m21: true },
  { id: "hb-held", label: "Held", area: "hb", mode: "follow", palette: "day", confidence: "held", pose: "junction", m21: true },
  { id: "hb-untrusted", label: "Untrusted", area: "hb", mode: "follow", palette: "day", confidence: "untrusted", m21: true },
  { id: "hb-recovery", label: "Recovery", area: "hb", mode: "follow", palette: "day", confidence: "recovery", m21: true },
  { id: "hb-cov-in", label: "Cover in", area: "hb", mode: "follow", palette: "day", confidence: "current", coverage: "inside", zoom: 13.05, m21: true },
  { id: "hb-cov-approach", label: "Cover edge", area: "hb", mode: "follow", palette: "day", confidence: "current", coverage: "approaching", zoom: 15.2, m21: true },
  { id: "hb-cov-partial", label: "Cover partial", area: "hb", mode: "explore", palette: "day", confidence: "stopped", coverage: "partial", zoom: 14.8, m21: true },
  { id: "hb-cov-out", label: "Cover out", area: "hb", mode: "explore", palette: "day", confidence: "stopped", coverage: "outside", zoom: 14.8, m21: true },
  { id: "hb-cov-return", label: "Cover return", area: "hb", mode: "follow", palette: "day", confidence: "current", coverage: "returning", zoom: 15.2, m21: true },
  { id: "ic-day", label: "IC day", area: "ic", mode: "follow", palette: "day", confidence: "current", route: true, breadcrumb: true },
  { id: "ic-night", label: "IC night", area: "ic", mode: "follow", palette: "night", confidence: "current", route: true, breadcrumb: true },
  { id: "ic-explore", label: "IC explore", area: "ic", mode: "explore", palette: "day", confidence: "stopped", basemap: "vector" },
  { id: "ic-topo", label: "IC topo", area: "ic", mode: "explore", palette: "day", confidence: "stopped", basemap: "topo" },
  { id: "ic-approach", label: "IC approach", area: "ic", mode: "follow", palette: "day", confidence: "current", pose: "approach", route: true, breadcrumb: true },
  { id: "ic-route-off", label: "IC route off", area: "ic", mode: "explore", palette: "day", confidence: "stopped", pose: "camp", route: false, zoom: 15.2 },
  { id: "ic-route-on", label: "IC route on", area: "ic", mode: "explore", palette: "day", confidence: "stopped", pose: "camp", route: true, zoom: 15.2 },
  { id: "ic-chord", label: "IC chord", area: "ic", mode: "explore", palette: "day", confidence: "stopped", pose: "camp", route: true, chord: true, zoom: 15.2 },
  { id: "ic-surface", label: "IC surface", area: "ic", mode: "explore", palette: "day", confidence: "stopped", pose: "camp", zoom: 15.1 },
  { id: "hb-route", label: "HB route", area: "hb", mode: "follow", palette: "day", confidence: "current", pose: "junction", route: true, breadcrumb: true },
];

const state = {
  area: "hb",
  mode: "follow",
  palette: "day",
  basemap: "vector",
  confidence: "current",
  route: false,
  breadcrumb: false,
  coverage: null,
  chord: false,
  pose: "follow",
  zoom: null,
  scene: "hb-m21-day",
  panned: false,
  livePose: null,
  legendOpen: false,
};

let demo = null;
let map = null;
let markers = [];
let playTimer = null;

const AGE = {
  finding: "Waiting 35 s",
  current: "Age 0.4 s",
  aging: "Age 4 s",
  held: "Age 74 s",
  untrusted: "Age 8 s",
  recovery: "Age 0.4 s",
  stopped: "Age 1 s",
};

function $(id) { return document.getElementById(id); }

function areaData() { return demo[state.area]; }

function pose() {
  if (state.livePose) return state.livePose;
  const data = areaData();
  if (state.coverage === "approaching") return { coord: data.edge_inside || data.follow.coord, bearing: 90, road: "Warner Avenue" };
  if (state.coverage === "outside") return { coord: data.edge_far || data.edge_outside || data.center, bearing: 90, road: "Warner Avenue" };
  if (state.coverage === "partial") return { coord: data.edge_outside || data.center, bearing: 90, road: "Warner Avenue" };
  if (state.coverage === "returning") return { coord: data.edge_outside || data.follow.coord, bearing: 270, road: "Warner Avenue" };
  if (state.coverage === "inside") return { coord: data.follow.coord, bearing: data.follow.bearing, road: data.follow.road };
  if (state.pose === "junction") return data.junction;
  if (state.pose === "approach") return data.approach;
  if (state.pose === "camp") return data.camp;
  return data.follow;
}

function palette() {
  if (state.palette === "night") {
    return {
      bg: "#1b2420",
      land: "#24302a",
      park: "#1e3a2c",
      water: "#163044",
      road: "#d5ddd6",
      roadCase: "#0d1210",
      local: "#6e7c74",
      label: "#e7eee8",
      halo: "#121816",
      trail: "#7dcea0",
    };
  }
  return {
    bg: "#e7efe4",
    land: "#e7efe4",
    park: "#cfe0c4",
    water: "#9ec4de",
    road: "#ffffff",
    roadCase: "#24302a",
    local: "#fffdf8",
    label: "#1b2420",
    halo: "#f4f7f2",
    trail: "#2f7d4a",
  };
}

function style() {
  const p = palette();
  const follow = state.mode === "follow";
  const ic = state.area === "ic";
  const spec = {
    version: 8,
    glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
    sources: {
      openmaptiles: {
        type: "vector",
        url: "https://tiles.openfreemap.org/planet",
        attribution: "OpenFreeMap © OpenMapTiles © OpenStreetMap",
      },
      relief: {
        type: "raster",
        tiles: [demo.sources.usgs_relief],
        tileSize: 256,
        maxzoom: 16,
        attribution: "USGS The National Map",
      },
      topo: {
        type: "raster",
        tiles: [demo.sources.usgs_topo],
        tileSize: 256,
        maxzoom: 16,
        attribution: "USGS The National Map",
      },
      overlay: { type: "geojson", data: demo.overlays[state.area] },
      route: { type: "geojson", data: lineFeature(areaData().route) },
      breadcrumb: { type: "geojson", data: lineFeature(areaData().breadcrumb) },
      chord: { type: "geojson", data: lineFeature(demo.ic.chord) },
      cover: { type: "geojson", data: coverMask(areaData().coverage) },
    },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": p.bg } },
      {
        id: "relief",
        type: "raster",
        source: "relief",
        paint: {
          "raster-opacity": state.basemap === "topo" ? 0 : ic ? (follow ? 0.28 : 0.55) : follow ? 0.08 : 0.18,
        },
      },
      {
        id: "landcover",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "landcover",
        paint: { "fill-color": p.park, "fill-opacity": follow ? 0.35 : 0.28 },
      },
      {
        id: "park",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "park",
        paint: { "fill-color": p.park, "fill-opacity": follow ? 0.32 : 0.26 },
      },
      {
        id: "water",
        type: "fill",
        source: "openmaptiles",
        "source-layer": "water",
        paint: { "fill-color": p.water },
      },
      {
        id: "waterway",
        type: "line",
        source: "openmaptiles",
        "source-layer": "waterway",
        paint: { "line-color": p.water, "line-width": 2 },
      },
      {
        id: "route-casing",
        type: "line",
        source: "route",
        layout: { "line-cap": "round", "line-join": "round", visibility: state.route ? "visible" : "none" },
        paint: { "line-color": "#1d6fe0", "line-width": follow ? 13 : 15, "line-opacity": 1 },
      },
      roadLayer("road-primary-case", state.area === "ic" ? ["primary", "secondary", "tertiary", "trunk", "motorway"] : ["primary", "secondary", "trunk", "motorway"], p.roadCase, follow ? 8 : 9),
      roadLayer("road-local-case", state.area === "ic" ? ["minor", "street", "service"] : ["minor", "tertiary", "street", "service"], p.roadCase, follow ? (state.palette === "day" ? 5.2 : 1.8) : 5.4),
      roadLayer("road-primary", state.area === "ic" ? ["primary", "secondary", "tertiary", "trunk", "motorway"] : ["primary", "secondary", "trunk", "motorway"], p.road, follow ? 5.5 : 6),
      roadLayer("road-local", state.area === "ic" ? ["minor", "street", "service"] : ["minor", "tertiary", "street", "service"], state.palette === "night" && follow ? "#8b9890" : p.local, follow ? (state.palette === "day" ? 3.1 : 1.0) : 3.2),
      {
        id: "trail",
        type: "line",
        source: "openmaptiles",
        "source-layer": "transportation",
        filter: ["in", ["get", "class"], ["literal", ["path", "track"]]],
        paint: {
          "line-color": p.trail,
          "line-width": follow ? 1.2 : 2,
          "line-dasharray": [1.2, 1.4],
          "line-opacity": follow ? 0.55 : 0.95,
        },
      },
      {
        id: "surface-unpaved",
        type: "line",
        source: "overlay",
        filter: ["==", ["get", "surface"], "unpaved"],
        paint: {
          "line-color": state.palette === "night" ? "#e0b15a" : "#8a5a12",
          "line-width": follow ? 1.4 : 2.4,
          "line-dasharray": [2, 1.2],
          "line-opacity": follow ? 0.28 : 0.72,
        },
      },
      {
        id: "access-unknown",
        type: "line",
        source: "overlay",
        filter: ["==", ["get", "access_known"], "no"],
        layout: { visibility: state.mode === "explore" && state.legendOpen ? "visible" : "none" },
        paint: {
          "line-color": "#8a6230",
          "line-width": 1.2,
          "line-dasharray": [1.1, 2.2],
          "line-opacity": 0.55,
        },
      },
      {
        id: "breadcrumb",
        type: "line",
        source: "breadcrumb",
        layout: { "line-cap": "round", visibility: state.breadcrumb ? "visible" : "none" },
        paint: {
          "line-color": "#f08a22",
          "line-width": 4.2,
          "line-dasharray": [0.4, 1.3],
          "line-opacity": 1,
        },
      },
      {
        id: "chord",
        type: "line",
        source: "chord",
        layout: { visibility: state.chord ? "visible" : "none" },
        paint: { "line-color": "#9d2b2b", "line-width": 3, "line-dasharray": [2, 2] },
      },
      {
        id: "cover-fill",
        type: "fill",
        source: "cover",
        layout: { visibility: state.coverage ? "visible" : "none" },
        paint: { "fill-color": state.palette === "night" ? "#101614" : "#cfd6cc", "fill-opacity": 1 },
      },
      {
        id: "cover-line",
        type: "line",
        source: "cover",
        layout: { visibility: state.coverage ? "visible" : "none" },
        paint: { "line-color": "#12352c", "line-width": 4 },
      },
      {
        id: "topo",
        type: "raster",
        source: "topo",
        layout: { visibility: state.basemap === "topo" ? "visible" : "none" },
        paint: { "raster-opacity": 1 },
      },
      labelLayer("road-label-major", state.area === "ic" ? ["primary", "secondary", "tertiary", "trunk"] : ["primary", "secondary", "trunk"], follow ? 13 : 12, p),
      labelLayer("road-label-local", state.area === "ic" ? ["minor", "street"] : ["minor", "tertiary", "street"], follow ? 11 : 12, p, follow ? 16.1 : state.area === "hb" ? 15.6 : 14.6),
    ],
  };
  if (state.mode === "explore") {
    spec.layers.push({
      id: "park-label",
      type: "symbol",
      source: "openmaptiles",
      "source-layer": "park",
      filter: ["==", ["get", "name"], state.area === "ic" ? "Indian Cove Campground" : "Central Park"],
      layout: {
        "text-field": ["get", "name"],
        "text-font": ["Noto Sans Regular"],
        "text-size": 13,
        "text-max-width": 8,
        "text-padding": 24,
        "text-allow-overlap": false,
      },
      paint: { "text-color": p.label, "text-halo-color": p.halo, "text-halo-width": 1.4 },
    });
  }
  if (state.coverage) {
    spec.layers.push(
      {
        id: "cover-fill-top",
        type: "fill",
        source: "cover",
        paint: { "fill-color": state.palette === "night" ? "#101614" : "#cfd6cc", "fill-opacity": 1 },
      },
      {
        id: "cover-line-top",
        type: "line",
        source: "cover",
        paint: { "line-color": "#12352c", "line-width": 5 },
      },
    );
  }
  return spec;
}

function roadLayer(id, classes, color, width) {
  return {
    id,
    type: "line",
    source: "openmaptiles",
    "source-layer": "transportation",
    filter: ["in", ["get", "class"], ["literal", classes]],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": color, "line-width": width },
  };
}

function labelLayer(id, classes, size, p, minzoom) {
  const layer = {
    id,
    type: "symbol",
    source: "openmaptiles",
    "source-layer": "transportation_name",
    filter: ["in", ["get", "class"], ["literal", classes]],
    layout: {
      "text-field": ["get", "name"],
      "text-font": ["Noto Sans Regular"],
      "text-size": size,
      "symbol-placement": "line",
      "text-max-angle": 30,
      "text-padding": 8,
      "text-optional": true,
    },
    paint: { "text-color": p.label, "text-halo-color": p.halo, "text-halo-width": 1.6 },
  };
  if (minzoom) layer.minzoom = minzoom;
  return layer;
}

function lineFeature(coords) {
  return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } };
}

function coverMask(bounds) {
  const [w, s, e, n] = bounds;
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "Polygon",
      coordinates: [
        [[-180, -80], [180, -80], [180, 80], [-180, 80], [-180, -80]],
        [[w, s], [e, s], [e, n], [w, n], [w, s]],
      ],
    },
  };
}

function clearMarkers() {
  markers.forEach((m) => m.remove());
  markers = [];
}

function addMarker(coord, el) {
  const marker = new maplibregl.Marker({ element: el, rotationAlignment: "map" }).setLngLat(coord).addTo(map);
  markers.push(marker);
  return marker;
}

function vehicleElement() {
  const wrap = document.createElement("div");
  wrap.className = "marker";
  const c = state.confidence;
  if (c === "finding") return null;
  if (c === "untrusted") {
    wrap.innerHTML = '<div class="untrusted"></div>';
    return wrap;
  }
  if (c === "held") {
    wrap.innerHTML = '<div class="hold-ring"></div><div class="stopped"></div>';
    return wrap;
  }
  if (c === "stopped" || state.mode === "explore") {
    wrap.innerHTML = '<div class="stopped"></div>';
    return wrap;
  }
  wrap.innerHTML = (c === "aging" ? '<div class="ring"></div>' : "") + '<div class="chevron"></div>';
  return wrap;
}

function drawMarkers() {
  clearMarkers();
  if (state.confidence === "finding") return;
  const here = pose().coord;
  const el = vehicleElement();
  if (el) {
    const marker = addMarker(here, el);
    const directional = state.mode === "follow" && !["held", "stopped", "untrusted", "finding"].includes(state.confidence);
    if (directional) marker.setRotation(pose().bearing || 0);
  }
  if (!state.m21 && state.route) {
    const wp = document.createElement("div");
    wp.className = "wp";
    wp.textContent = "W";
    addMarker(areaData().waypoint, wp);
    const dest = document.createElement("div");
    dest.className = "dest";
    dest.innerHTML = "<span>D</span>";
    addMarker(areaData().destination, dest);
  }
}

function instructionText() {
  const c = state.confidence;
  if (c === "finding") return ["Map", "Finding position", "No current position"];
  if (c === "untrusted") return ["Follow paused", "Last reliable point", "Not live"];
  if (c === "held") return ["Stopped", "Position held", "Not live"];
  if (state.chord) return ["Explore", "Indian Cove", "Red chord is not a road"];
  if (state.mode === "explore") return ["Explore", state.area === "ic" ? "Indian Cove" : "Huntington Beach", "North up"];
  if ((state.pose === "junction" || state.scene === "hb-m21-junction") && state.route) return ["Follow", "Warner Ave", "Right turn ahead"];
  if (state.pose === "junction" || state.scene === "hb-m21-junction") return ["Follow", "Goldenwest Street", "Warner Ave ahead"];
  if (state.area === "ic" && state.pose === "approach") return ["Follow", "Indian Cove Road", "Camp roads ahead"];
  if (state.coverage === "returning") return ["Follow", "Warner Avenue", "Returning to saved map"];
  if (state.coverage === "approaching") return ["Follow", "Warner Avenue", "Saved map edge ahead"];
  return ["Follow", pose().road || "Continue", "Continue"];
}

function confidenceText() {
  const c = state.confidence;
  if (c === "finding") return ["Finding position", AGE.finding];
  if (c === "aging") return ["Position aging", AGE.aging];
  if (c === "held") return ["Position held", AGE.held];
  if (c === "untrusted") return ["Position untrusted", AGE.untrusted];
  if (c === "recovery") return ["Position recovered", AGE.recovery];
  if (c === "stopped" || state.mode === "explore") return ["Stopped", AGE.stopped];
  return ["Position current", AGE.current];
}

function updateHud() {
  const [kicker, title, sub] = instructionText();
  $("modeLabel").textContent = kicker;
  $("instructionTitle").textContent = title;
  $("instructionSub").textContent = sub;
  const [ck, age] = confidenceText();
  $("confidenceLabel").textContent = ck;
  $("confidenceAge").textContent = age;
  $("roadChip").hidden = true;
  const outside = state.coverage === "outside" || state.coverage === "partial" || state.coverage === "returning";
  $("coverBanner").hidden = !outside;
  $("coverBanner").textContent = state.coverage === "returning" ? "Returning to saved map" : state.coverage === "partial" ? "Outside saved map" : "Outside saved map";
  $("compass").hidden = state.mode !== "explore";
  $("scale").hidden = state.mode !== "explore";
  $("legendToggle").hidden = state.mode !== "explore";
  $("legend").hidden = !(state.mode === "explore" && state.legendOpen);
  $("recenter").hidden = state.mode !== "explore";
  $("basemapToggle").hidden = state.mode !== "explore";
  $("basemapToggle").textContent = state.basemap === "topo" ? "Styled vector" : "USGS topo";
  $("reviewBar").hidden = capture || !document.body.classList.contains("present");
  document.body.classList.toggle("night", state.palette === "night");
  document.body.classList.toggle("capture", capture);
  updateScale();
  syncButtons();
}

function updateScale() {
  if (!map || state.mode !== "explore") return;
  const y = map.getContainer().clientHeight / 2;
  const a = map.unproject([80, y]);
  const b = map.unproject([180, y]);
  const meters = a.distanceTo(b);
  const feet = meters * 3.28084;
  let label;
  let width = 100;
  if (feet > 2000) {
    const miles = feet / 5280;
    const nice = miles > 2 ? 2 : miles > 1 ? 1 : 0.5;
    width = Math.max(48, (nice * 5280 / feet) * 100);
    label = nice + " mi";
  } else {
    const nice = feet > 800 ? 1000 : feet > 400 ? 500 : 200;
    width = Math.max(48, (nice / feet) * 100);
    label = nice + " ft";
  }
  $("scale").querySelector("i").style.width = width + "px";
  $("scale").querySelector("span").textContent = label;
}

function camera() {
  const follow = state.mode === "follow";
  const moving = follow && !["finding", "held", "stopped", "untrusted"].includes(state.confidence);
  const zoom = state.zoom || (state.area === "ic" ? (state.mode === "explore" ? 14.4 : 15.1) : state.mode === "explore" ? 14.6 : 15.4);
  const cover = areaData().coverage;
  const insideCover = state.coverage === "inside" && cover;
  const center = insideCover
    ? [(cover[0] + cover[2]) / 2, (cover[1] + cover[3]) / 2]
    : state.confidence === "finding" ? areaData().center : pose().coord;
  const bearing = moving && !insideCover ? pose().bearing || 0 : 0;
  const h = map.getContainer().clientHeight || 924;
  map.setPadding(follow && !insideCover && state.confidence !== "finding" ? { top: Math.round(h * 0.34), bottom: 0, left: 0, right: 0 } : { top: 0, bottom: 0, left: 0, right: 0 });
  map.jumpTo({ center, zoom: insideCover ? (state.zoom || 13.05) : zoom, bearing, pitch: 0 });
}

function applyScene(id) {
  const scene = SCENES.find((s) => s.id === id) || SCENES[0];
  state.scene = scene.id;
  state.area = scene.area;
  state.mode = scene.mode;
  state.palette = scene.palette;
  state.basemap = scene.basemap || "vector";
  state.confidence = scene.confidence;
  state.route = !!scene.route;
  state.breadcrumb = !!scene.breadcrumb;
  state.coverage = scene.coverage || null;
  state.chord = !!scene.chord;
  state.pose = scene.pose || "follow";
  state.zoom = scene.zoom || null;
  state.m21 = !!scene.m21;
  state.panned = false;
  state.livePose = null;
  state.legendOpen = false;
  if (state.m21) {
    state.route = false;
    state.breadcrumb = false;
  }
  render();
}

function render() {
  if (!map) return;
  map.setStyle(style());
  map.once("idle", () => {
    camera();
    drawMarkers();
    updateHud();
    window.__m2ready = true;
  });
}

function syncButtons() {
  document.querySelectorAll("[data-area]").forEach((b) => b.classList.toggle("on", b.dataset.area === state.area));
  document.querySelectorAll("[data-palette]").forEach((b) => b.classList.toggle("on", b.dataset.palette === state.palette));
  document.querySelectorAll("[data-mode]").forEach((b) => b.classList.toggle("on", b.dataset.mode === state.mode));
  document.querySelectorAll("[data-basemap]").forEach((b) => b.classList.toggle("on", b.dataset.basemap === state.basemap));
  document.querySelectorAll("[data-flag]").forEach((b) => b.classList.toggle("on", !!state[b.dataset.flag]));
  document.querySelectorAll("[data-scene]").forEach((b) => b.classList.toggle("on", b.dataset.scene === state.scene));
}

function fillLegend() {
  $("legend").innerHTML = [
    ["#ffffff", "Road, surface not tagged"],
    ["#8a5a12", "Unpaved where tagged"],
    ["#2f7d4a", "Trail"],
    ["#3d8dff", "Simulated route"],
    ["#e07a1f", "Simulated breadcrumb"],
    ["#12352c", "Simulated saved-map edge"],
  ].map(([color, text]) => `<div><b style="border-color:${color}"></b>${text}</div>`).join("")
    + "<div>Missing access is unknown. It is not permission or a closure. Those roads are marked only while this legend is open.</div>";
}

function fillScenes() {
  $("sceneRow").innerHTML = SCENES.map((s) => `<button type="button" data-scene="${s.id}">${s.label}</button>`).join("");
}

function bind() {
  document.querySelectorAll("[data-area]").forEach((b) => b.addEventListener("click", () => {
    state.area = b.dataset.area;
    state.coverage = null;
    state.pose = "follow";
    state.m21 = false;
    render();
  }));
  document.querySelectorAll("[data-palette]").forEach((b) => b.addEventListener("click", () => { state.palette = b.dataset.palette; render(); }));
  document.querySelectorAll("[data-mode]").forEach((b) => b.addEventListener("click", () => {
    state.mode = b.dataset.mode;
    if (state.mode === "explore") state.confidence = "stopped";
    state.panned = false;
    render();
  }));
  document.querySelectorAll("[data-basemap]").forEach((b) => b.addEventListener("click", () => { state.basemap = b.dataset.basemap; render(); }));
  document.querySelectorAll("[data-flag]").forEach((b) => b.addEventListener("click", () => {
    state[b.dataset.flag] = !state[b.dataset.flag];
    state.m21 = false;
    render();
  }));
  $("sceneRow").addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-scene]");
    if (btn) applyScene(btn.dataset.scene);
  });
  $("prevScene").addEventListener("click", () => stepScene(-1));
  $("nextScene").addEventListener("click", () => stepScene(1));
  $("presentBtn").addEventListener("click", () => {
    document.body.classList.toggle("present");
    updateHud();
  });
  $("reviewControls").addEventListener("click", () => {
    document.body.classList.remove("present");
    updateHud();
  });
  $("reviewPlay").addEventListener("click", playSequence);
  $("reviewPrev").addEventListener("click", () => stepScene(-1));
  $("reviewNext").addEventListener("click", () => stepScene(1));
  $("legendToggle").addEventListener("click", () => {
    state.legendOpen = !state.legendOpen;
    render();
  });
  $("basemapToggle").addEventListener("click", () => {
    state.basemap = state.basemap === "topo" ? "vector" : "topo";
    render();
  });
  $("recenter").addEventListener("click", () => { state.panned = false; camera(); updateHud(); });
  $("playSeq").addEventListener("click", playSequence);
}

function stepScene(dir) {
  const i = SCENES.findIndex((s) => s.id === state.scene);
  const next = SCENES[(i + dir + SCENES.length) % SCENES.length];
  applyScene(next.id);
}

function playSequence() {
  if (playTimer) clearInterval(playTimer);
  document.body.classList.add("present");
  applyScene("hb-route");
  const coords = demo.hb.route;
  let i = 0;
  const startWhenReady = () => {
    if (!window.__m2ready) {
      setTimeout(startWhenReady, 120);
      return;
    }
    playTimer = setInterval(() => {
      if (i >= coords.length) {
        clearInterval(playTimer);
        playTimer = null;
        state.confidence = "held";
        state.livePose = { coord: coords[coords.length - 1], bearing: 90, road: "Warner Avenue" };
        drawMarkers();
        updateHud();
        camera();
        setTimeout(() => {
          state.confidence = "untrusted";
          drawMarkers();
          updateHud();
          camera();
          setTimeout(() => {
            state.confidence = "recovery";
            state.livePose = null;
            state.mode = "follow";
            drawMarkers();
            updateHud();
            camera();
          }, 1800);
        }, 1800);
        return;
      }
      const idx = i++;
      const prev = coords[Math.max(0, idx - 1)];
      const next = coords[Math.min(coords.length - 1, idx + 1)];
      const brg = Math.atan2(next[0] - prev[0], next[1] - prev[1]) * 180 / Math.PI;
      state.confidence = "current";
      state.mode = "follow";
      state.livePose = {
        coord: coords[idx],
        bearing: (brg + 360) % 360,
        road: idx > coords.length * 0.55 ? "Warner Avenue" : "Goldenwest Street",
      };
      camera();
      drawMarkers();
      updateHud();
    }, 320);
  };
  startWhenReady();
}

async function main() {
  demo = await fetch("data/demo.json").then((r) => r.json());
  fillScenes();
  fillLegend();
  bind();
  if (capture) document.body.classList.add("capture", "present");
  else if (presentStart) document.body.classList.add("present");
  map = new maplibregl.Map({
    container: "map",
    style: { version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": "#e7efe4" } }] },
    center: [-118.0065, 33.7124],
    zoom: 14,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
  });
  map.on("dragstart", () => {
    if (state.mode === "explore") {
      state.panned = true;
      updateHud();
    }
  });
  map.on("move", updateScale);
  map.on("load", () => {
    applyScene(params.get("scene") || "hb-m21-day");
    window.__m2ready = false;
    map.on("idle", () => { window.__m2ready = true; });
  });
}

main();
