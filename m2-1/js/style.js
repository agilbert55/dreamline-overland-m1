// Concept C Adaptive Overland palettes. No route, breadcrumb, or Indian Cove layers.

export function palette(night) {
  if (night) {
    return {
      bg: "#1b2420",
      land: "#24302a",
      park: "#1e3a2c",
      water: "#163044",
      road: "#d5ddd6",
      roadCase: "#0d1210",
      local: "#8b9890",
      label: "#e7eee8",
      halo: "#121816",
      trail: "#7dcea0",
      cover: "#101614",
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
    cover: "#cfd6cc",
  };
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

export function buildStyle({ night, follow, bounds, cover }) {
  const p = palette(night);
  return {
    version: 8,
    glyphs: "m21://font/{fontstack}/{range}",
    sources: {
      openmaptiles: {
        type: "vector",
        tiles: ["m21://v/{z}/{x}/{y}"],
        minzoom: 0,
        maxzoom: 14,
        bounds,
        attribution: "OpenFreeMap © OpenMapTiles © OpenStreetMap",
      },
      cover: { type: "geojson", data: cover },
    },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": p.bg } },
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
      roadLayer("road-primary-case", ["primary", "secondary", "trunk", "motorway"], p.roadCase, follow ? 8 : 9),
      roadLayer("road-local-case", ["minor", "tertiary", "street", "service"], p.roadCase, follow ? (night ? 1.8 : 5.2) : 5.4),
      roadLayer("road-primary", ["primary", "secondary", "trunk", "motorway"], p.road, follow ? 5.5 : 6),
      roadLayer("road-local", ["minor", "tertiary", "street", "service"], night && follow ? "#8b9890" : p.local, follow ? (night ? 1.0 : 3.1) : 3.2),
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
      labelLayer("road-label-major", ["primary", "secondary", "trunk"], follow ? 13 : 12, p),
      labelLayer("road-label-local", ["minor", "tertiary", "street"], follow ? 11 : 12, p, follow ? 16.1 : 15.6),
      {
        id: "cover-fill",
        type: "fill",
        source: "cover",
        paint: { "fill-color": p.cover, "fill-opacity": 1 },
      },
      {
        id: "cover-line",
        type: "line",
        source: "cover",
        paint: { "line-color": night ? "#d5ddd6" : "#12352c", "line-width": 4 },
      },
    ],
  };
}
