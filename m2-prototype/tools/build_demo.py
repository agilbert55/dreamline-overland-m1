#!/usr/bin/env python3
"""Build simulated demo geometry from OpenStreetMap extracts.

Routes follow connected OSM highway nodes. The builder does not invent roads,
close gaps, or draw chords across unmapped ground.
"""

from __future__ import annotations

import json
import math
import os
import urllib.request
import xml.etree.ElementTree as ET
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
CACHE = "/tmp/m2-investigate"
UA = "DreamlineOverlandPrototype/2.0 (visual review; OSM extract)"

IC_BBOX = (-116.190, 34.085, -116.130, 34.160)
HB_BBOX = (-118.012, 33.705, -117.995, 33.722)
HB_EAST_BBOX = (-117.978, 33.708, -117.960, 33.724)

VEHICLE = {
    "motorway",
    "trunk",
    "primary",
    "secondary",
    "tertiary",
    "unclassified",
    "residential",
    "service",
    "track",
    "living_street",
}


def fetch_osm(bbox, path):
    if os.path.exists(path) and os.path.getsize(path) > 1000:
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    url = "https://api.openstreetmap.org/api/0.6/map?bbox={},{},{},{}".format(*bbox)
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=90) as resp:
        body = resp.read()
    if not body.startswith(b"<?xml"):
        raise SystemExit("OSM download failed for " + path)
    with open(path, "wb") as fh:
        fh.write(body)


def load_osm(path):
    root = ET.parse(path).getroot()
    nodes = {
        n.get("id"): (float(n.get("lon")), float(n.get("lat")))
        for n in root.findall("node")
    }
    ways = []
    for way in root.findall("way"):
        tags = {t.get("k"): t.get("v") for t in way.findall("tag")}
        if "highway" not in tags:
            continue
        ways.append(
            {
                "id": way.get("id"),
                "tags": tags,
                "nds": [nd.get("ref") for nd in way.findall("nd")],
            }
        )
    return nodes, ways


def meters(a, b):
    lon1, lat1 = a
    lon2, lat2 = b
    return math.hypot(
        (lon2 - lon1) * math.cos(math.radians((lat1 + lat2) / 2.0)) * 111320.0,
        (lat2 - lat1) * 110540.0,
    )


def line_length(coords):
    return sum(meters(a, b) for a, b in zip(coords, coords[1:]))


def bearing(a, b):
    lon1, lat1 = map(math.radians, a)
    lon2, lat2 = map(math.radians, b)
    dlon = lon2 - lon1
    x = math.sin(dlon) * math.cos(lat2)
    y = math.cos(lat1) * math.sin(lat2) - math.sin(lat1) * math.cos(lat2) * math.cos(dlon)
    return (math.degrees(math.atan2(x, y)) + 360.0) % 360.0


def build_graph(nodes, ways, allow):
    adj = defaultdict(list)
    for way in ways:
        if way["id"] not in allow:
            continue
        tags = way["tags"]
        nds = way["nds"]
        oneway = tags.get("oneway") in ("yes", "1", "true")
        reverse = tags.get("oneway") == "-1"
        for a, b in zip(nds, nds[1:]):
            if a not in nodes or b not in nodes:
                continue
            dist = meters(nodes[a], nodes[b])
            if reverse:
                adj[b].append((a, dist, way["id"]))
            elif oneway:
                adj[a].append((b, dist, way["id"]))
            else:
                adj[a].append((b, dist, way["id"]))
                adj[b].append((a, dist, way["id"]))
    return adj


def shortest(adj, src, dst):
    import heapq

    pq = [(0.0, src)]
    dist = {src: 0.0}
    prev = {src: None}
    while pq:
        cost, node = heapq.heappop(pq)
        if node == dst:
            break
        if cost != dist.get(node):
            continue
        for nxt, step, wid in adj.get(node, []):
            nxt_cost = cost + step
            if nxt_cost < dist.get(nxt, 1e18):
                dist[nxt] = nxt_cost
                prev[nxt] = (node, wid)
                heapq.heappush(pq, (nxt_cost, nxt))
    if dst not in dist:
        return None
    path = [dst]
    used = []
    cur = dst
    while prev[cur] is not None:
        parent, wid = prev[cur]
        used.append(wid)
        path.append(parent)
        cur = parent
    path.reverse()
    used.reverse()
    return path, dist[dst], used


def coords_of(nodes, path):
    return [list(nodes[n]) for n in path]


def point_along(coords, dist_m):
    if dist_m <= 0:
        return coords[0], 0
    walked = 0.0
    for i, (a, b) in enumerate(zip(coords, coords[1:])):
        step = meters(a, b)
        if walked + step >= dist_m:
            t = 0 if step == 0 else (dist_m - walked) / step
            return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], i
        walked += step
    return coords[-1], len(coords) - 2


def slice_until(coords, dist_m):
    out = [coords[0]]
    walked = 0.0
    for a, b in zip(coords, coords[1:]):
        step = meters(a, b)
        if walked + step >= dist_m:
            t = 0 if step == 0 else (dist_m - walked) / step
            out.append([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
            return out
        out.append(b)
        walked += step
    return out


def nearest_node(nodes, candidates, lon, lat):
    best = None
    for nid in candidates:
        d = meters(nodes[nid], (lon, lat))
        if best is None or d < best[0]:
            best = (d, nid)
    return best[1]


def feature_line(coords, props):
    return {
        "type": "Feature",
        "properties": props,
        "geometry": {"type": "LineString", "coordinates": coords},
    }


def feature_point(coord, props):
    return {
        "type": "Feature",
        "properties": props,
        "geometry": {"type": "Point", "coordinates": coord},
    }


def road_class(tags):
    hw = tags.get("highway")
    if hw in ("path", "footway", "steps", "bridleway", "cycleway"):
        return "trail"
    if hw == "track":
        return "track"
    if hw in ("motorway", "trunk", "primary"):
        return "primary"
    if hw in ("secondary", "tertiary"):
        return "secondary"
    if hw in ("residential", "unclassified", "living_street"):
        return "local"
    if tags.get("service") == "driveway":
        return "driveway"
    return "service"


def surface_class(tags):
    surface = (tags.get("surface") or "").lower()
    if not surface:
        return "untagged"
    if surface in ("asphalt", "paved", "concrete", "paving_stones", "chipseal"):
        return "paved"
    if surface in (
        "unpaved",
        "dirt",
        "ground",
        "sand",
        "gravel",
        "compacted",
        "pebblestone",
        "fine_gravel",
        "earth",
    ):
        return "unpaved"
    return "untagged"


def overlay_collection(nodes, ways, bbox):
    west, south, east, north = bbox
    feats = []
    for way in ways:
        tags = way["tags"]
        if tags.get("service") == "driveway":
            continue
        coords = [list(nodes[n]) for n in way["nds"] if n in nodes]
        if len(coords) < 2:
            continue
        if not any(west <= c[0] <= east and south <= c[1] <= north for c in coords):
            continue
        feats.append(
            feature_line(
                coords,
                {
                    "name": tags.get("name") or "",
                    "highway": tags.get("highway"),
                    "class": road_class(tags),
                    "surface": surface_class(tags),
                    "surface_raw": tags.get("surface") or "",
                    "access": tags.get("access") or "",
                    "access_known": "yes" if tags.get("access") else "no",
                },
            )
        )
    return {"type": "FeatureCollection", "features": feats}


def names_along(ways_by_id, used):
    names = []
    for wid in used:
        name = ways_by_id[wid]["tags"].get("name") or ways_by_id[wid]["tags"].get("highway")
        if not names or names[-1] != name:
            names.append(name)
    return names


def main():
    os.makedirs(DATA, exist_ok=True)
    os.makedirs(CACHE, exist_ok=True)
    ic_path = os.path.join(CACHE, "ic-approach.osm")
    hb_path = os.path.join(CACHE, "hb-map.osm")
    hb_east_path = os.path.join(CACHE, "hb-east.osm")
    fetch_osm(IC_BBOX, ic_path)
    fetch_osm(HB_BBOX, hb_path)
    fetch_osm(HB_EAST_BBOX, hb_east_path)

    ic_nodes, ic_ways = load_osm(ic_path)
    hb_nodes, hb_ways = load_osm(hb_path)
    east_nodes, east_ways = load_osm(hb_east_path)
    hb_nodes.update(east_nodes)
    # keep ways unique by id
    seen = {w["id"] for w in hb_ways}
    for way in east_ways:
        if way["id"] not in seen:
            hb_ways.append(way)

    ic_by_id = {w["id"]: w for w in ic_ways}
    hb_by_id = {w["id"]: w for w in hb_ways}

    # --- Indian Cove gap measurement ---
    gap_a, gap_b = "54627282", "54965164"
    gap_m = meters(ic_nodes[gap_a], ic_nodes[gap_b])

    # Continuous southern Indian Cove Road: asphalt tertiary into the camp.
    ic_route_ids = {
        "7500900",  # Indian Cove Road tertiary
        "7198429",
        "458206858",  # Indian Cove Mountain Road
        "458206857",
        "7282069",
        "7282077",  # Indian Cove Circle
    }
    ic_adj = build_graph(ic_nodes, ic_ways, ic_route_ids)
    # Start on the continuous asphalt, north of the camp junction, south of the named-road gap.
    start_candidates = [
        n
        for n in ic_by_id["7500900"]["nds"]
        if ic_nodes[n][1] > 34.112
    ]
    ic_start = max(start_candidates, key=lambda n: ic_nodes[n][1])
    ic_junction = "54492417"
    ic_waypoint_node = "1824629942"  # on Indian Cove Circle
    ic_path = shortest(ic_adj, ic_start, ic_waypoint_node)
    if not ic_path:
        raise SystemExit("Indian Cove route is not connected on the selected OSM ways")
    ic_nodes_path, ic_len, ic_used = ic_path
    ic_coords = coords_of(ic_nodes, ic_nodes_path)

    # Approach pose: about 420 m before the camp junction, still on Indian Cove Road.
    junc_coord = ic_nodes[ic_junction]
    # distance from start to junction along route
    junc_index = ic_nodes_path.index(ic_junction)
    dist_to_junc = line_length(ic_coords[: junc_index + 1])
    approach_dist = max(80.0, dist_to_junc - 420.0)
    approach_pt, approach_i = point_along(ic_coords, approach_dist)
    approach_brg = bearing(ic_coords[approach_i], ic_coords[min(approach_i + 1, len(ic_coords) - 1)])

    follow_dist = max(40.0, dist_to_junc - 780.0)
    follow_pt, follow_i = point_along(ic_coords, follow_dist)
    follow_brg = bearing(ic_coords[follow_i], ic_coords[min(follow_i + 1, len(ic_coords) - 1)])

    camp_dist = min(ic_len - 30.0, dist_to_junc + 180.0)
    camp_pt, camp_i = point_along(ic_coords, camp_dist)
    camp_brg = bearing(ic_coords[camp_i], ic_coords[min(camp_i + 1, len(ic_coords) - 1)])

    # Chord used only as investigation evidence. Not a route.
    chord = [list(ic_nodes[ic_junction]), list(ic_nodes[ic_waypoint_node])]

    # --- Huntington Beach northbound Goldenwest, right onto eastbound Warner ---
    hb_route_names = {"Goldenwest Street", "Warner Avenue"}
    hb_ids = {
        w["id"]
        for w in hb_ways
        if w["tags"].get("name") in hb_route_names and w["tags"].get("highway")
    }
    hb_adj = build_graph(hb_nodes, hb_ways, hb_ids)
    # Northbound carriageway node south of the junction, and a Warner node east of it.
    hb_start = nearest_node(
        hb_nodes,
        [n for w in hb_ways if w["tags"].get("name") == "Goldenwest Street" for n in w["nds"] if n in hb_nodes],
        -118.00651,
        33.7116,
    )
    hb_junction = "3883271726"
    hb_via = shortest(hb_adj, hb_start, hb_junction)
    if not hb_via:
        raise SystemExit("Goldenwest approach is not connected")
    # Eastbound Warner sits on the south carriageway. The north carriageway is westbound.
    eastbound_warner = [
        n
        for w in hb_ways
        if w["tags"].get("name") == "Warner Avenue"
        for n in w["nds"]
        if n in hb_nodes and hb_nodes[n][1] < 33.71562 and hb_nodes[n][0] > -118.0064
    ]
    warner_goal = nearest_node(hb_nodes, eastbound_warner, -118.00283, 33.71554)
    hb_rest = shortest(hb_adj, hb_junction, warner_goal)
    if not hb_rest:
        raise SystemExit("Warner turn is not connected")
    hb_path_nodes = hb_via[0] + hb_rest[0][1:]
    hb_used = hb_via[2] + hb_rest[2]
    hb_coords = coords_of(hb_nodes, hb_path_nodes)
    hb_len = line_length(hb_coords)
    hb_junc_index = hb_path_nodes.index(hb_junction)
    hb_to_junc = line_length(hb_coords[: hb_junc_index + 1])

    hb_follow_pt, hb_follow_i = point_along(hb_coords, max(40.0, hb_to_junc - 340.0))
    hb_follow_brg = bearing(
        hb_coords[hb_follow_i], hb_coords[min(hb_follow_i + 1, len(hb_coords) - 1)]
    )
    hb_junc_pt, hb_junc_i = point_along(hb_coords, max(30.0, hb_to_junc - 200.0))
    hb_junc_brg = bearing(hb_coords[hb_junc_i], hb_coords[min(hb_junc_i + 1, len(hb_coords) - 1)])

    # Breadcrumb is the driven portion behind the follow pose, same OSM geometry.
    hb_bread = slice_until(hb_coords, max(40.0, hb_to_junc - 340.0))
    ic_bread = slice_until(ic_coords, follow_dist)

    hb_waypoint = list(hb_nodes[nearest_node(hb_nodes, eastbound_warner, -118.00420, 33.71552)])
    ic_dest = list(ic_nodes[ic_waypoint_node])
    # Saved waypoint is a different mapped node on the same camp loop.
    saved_wp_node = ic_by_id["7282077"]["nds"][8]
    ic_waypoint = list(ic_nodes[saved_wp_node])
    hb_dest = hb_coords[-1]

    # Huntington Beach coverage reuses the measured M1.4 vector-pack bounds.
    # The prototype still loads live tiles. The mask is a labeled simulation.
    hb_cover = [-118.03809, 33.66972, -117.96891, 33.72728]
    ic_cover = [-116.172, 34.088, -116.142, 34.124]

    east_warner = [
        n
        for w in hb_ways
        if w["tags"].get("name") == "Warner Avenue"
        for n in w["nds"]
        if n in hb_nodes and 33.7152 < hb_nodes[n][1] < 33.7160
    ]
    # Eastbound Warner just inside and just outside the M1.4 east edge.
    edge_inside = nearest_node(hb_nodes, east_warner, -117.9774, 33.71555)
    edge_outside = nearest_node(hb_nodes, east_warner, -117.9664, 33.71555)
    edge_far = nearest_node(hb_nodes, east_warner, -117.9634, 33.71555)

    demo = {
        "attribution": "OpenFreeMap © OpenMapTiles © OpenStreetMap contributors · USGS The National Map",
        "sources": {
            "osm_api": "https://api.openstreetmap.org/api/0.6/map",
            "openfreemap": "https://tiles.openfreemap.org/planet/20261227_080001_pt/{z}/{x}/{y}.pbf",
            "usgs_topo": "https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}",
            "usgs_relief": "https://basemap.nationalmap.gov/arcgis/rest/services/USGSShadedReliefOnly/MapServer/tile/{z}/{y}/{x}",
        },
        "investigation": {
            "camp_junction": list(ic_nodes[ic_junction]),
            "circle_waypoint": ic_waypoint,
            "chord_m": round(meters(chord[0], chord[1]), 1),
            "named_road_gap_m": round(gap_m, 1),
            "named_road_gap": [list(ic_nodes[gap_a]), list(ic_nodes[gap_b])],
            "route_length_m": round(ic_len, 1),
            "route_names": names_along(ic_by_id, ic_used),
            "hb_route_names": names_along(hb_by_id, hb_used),
            "hb_route_length_m": round(hb_len, 1),
        },
        "hb": {
            "route": hb_coords,
            "breadcrumb": hb_bread,
            "waypoint": hb_waypoint,
            "destination": hb_dest,
            "follow": {"coord": hb_follow_pt, "bearing": hb_follow_brg, "road": "Goldenwest Street"},
            "junction": {"coord": hb_junc_pt, "bearing": hb_junc_brg, "road": "Goldenwest Street"},
            "coverage": hb_cover,
            "edge_inside": list(hb_nodes[edge_inside]),
            "edge_outside": list(hb_nodes[edge_outside]),
            "edge_far": list(hb_nodes[edge_far]),
            "center": [-118.0048, 33.7142],
        },
        "ic": {
            "route": ic_coords,
            "breadcrumb": ic_bread,
            "waypoint": ic_waypoint,
            "destination": ic_dest,
            "follow": {"coord": follow_pt, "bearing": follow_brg, "road": "Indian Cove Road"},
            "approach": {"coord": approach_pt, "bearing": approach_brg, "road": "Indian Cove Road"},
            "camp": {"coord": camp_pt, "bearing": camp_brg, "road": "Indian Cove Mountain Road"},
            "coverage": ic_cover,
            "center": [-116.1575, 34.0945],
            "chord": chord,
        },
        "overlays": {
            "hb": overlay_collection(hb_nodes, hb_ways, HB_BBOX),
            "ic": overlay_collection(ic_nodes, ic_ways, (-116.175, 34.088, -116.140, 34.125)),
        },
    }

    out = os.path.join(DATA, "demo.json")
    with open(out, "w", encoding="utf-8") as fh:
        json.dump(demo, fh, separators=(",", ":"))
    print("wrote", out, "bytes", os.path.getsize(out))
    print("IC route", demo["investigation"]["route_names"], "m", demo["investigation"]["route_length_m"])
    print("HB route", demo["investigation"]["hb_route_names"], "m", demo["investigation"]["hb_route_length_m"])
    print("IC gap m", demo["investigation"]["named_road_gap_m"], "chord m", demo["investigation"]["chord_m"])
    print("IC follow", demo["ic"]["follow"])
    print("HB follow", demo["hb"]["follow"])
    print("HB edge", demo["hb"]["edge_inside"], demo["hb"]["edge_outside"], demo["hb"]["edge_far"])


if __name__ == "__main__":
    main()
