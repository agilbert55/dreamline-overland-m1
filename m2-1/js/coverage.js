// Coverage is the stored pack rectangle. The prototype mask is not used.

export function pointInBounds(lng, lat, bounds) {
  const [w, s, e, n] = bounds;
  return lng >= w && lng <= e && lat >= s && lat <= n;
}

export function viewportCoverage(viewBounds, packBounds) {
  const [vw, vs, ve, vn] = viewBounds;
  const [pw, ps, pe, pn] = packBounds;
  const overlapW = Math.max(vw, pw);
  const overlapS = Math.max(vs, ps);
  const overlapE = Math.min(ve, pe);
  const overlapN = Math.min(vn, pn);
  const overlaps = overlapW < overlapE && overlapS < overlapN;
  const viewInside = vw >= pw && vs >= ps && ve <= pe && vn <= pn;
  const viewOutside = !overlaps;
  if (viewInside) return "inside";
  if (viewOutside) return "outside";
  return "partial";
}

export function positionCoverage(lng, lat, packBounds, edgeMeters = 80) {
  if (!pointInBounds(lng, lat, packBounds)) return "outside";
  const [w, s, e, n] = packBounds;
  const latM = 111320;
  const lngM = 111320 * Math.cos((lat * Math.PI) / 180);
  const dist = Math.min(
    (lng - w) * lngM,
    (e - lng) * lngM,
    (lat - s) * latM,
    (n - lat) * latM,
  );
  return dist <= edgeMeters ? "edge" : "inside";
}

export function fieldCoverage(view, lng, lat, packBounds) {
  const viewState = view || "unknown";
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return viewState;
  const pos = positionCoverage(lng, lat, packBounds);
  if (pos === "outside") return viewState === "outside" ? "outside" : "partial";
  if (pos === "edge") return "edge";
  if (viewState === "outside" || viewState === "partial") return viewState;
  return "inside";
}

// Banner wording. Unknown position must not claim the truck is outside the pack.
export function coverBanner({ view, lng, lat, packBounds }) {
  const hasPos = Number.isFinite(lng) && Number.isFinite(lat);
  if (hasPos && positionCoverage(lng, lat, packBounds) === "outside") {
    return { show: true, kind: "position-outside", text: "Outside saved map" };
  }
  if (view === "partial" || view === "outside") {
    return { show: true, kind: "viewport", text: "View extends beyond saved map" };
  }
  return { show: false, kind: hasPos ? "inside" : "unknown", text: "" };
}

export function coverMask(bounds) {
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

export function boundsFromMap(map) {
  const b = map.getBounds();
  return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
}
