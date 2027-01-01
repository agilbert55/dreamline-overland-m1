// Pack download, verification, and keep-old updates.
// Ready only after the stored manifest is complete and every listed file verifies.
// The previous verified package stays readable until a different replacement is
// fully written, verified, and the active pointer switches.

// OpenFreeMap offline download: 50 MB is 50,000,000 bytes. 50 MiB is 52,428,800 bytes.
export const PACK_LIMITS = {
  maxTiles: 3000,
  maxBytes: 50_000_000,
  maxBytesMiB: 52_428_800,
  concurrency: 4,
};

const enc = new TextEncoder();
const HASH_RE = /^[0-9a-f]{64}$/;

export async function sha256(buf) {
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function cacheNames(root) {
  return {
    shell: "dreamline-m21-shell-v10:" + root,
    active: "dreamline-m21-pack-active:" + root,
    slotA: "dreamline-m21-pack-a:" + root,
    slotB: "dreamline-m21-pack-b:" + root,
    staging: "dreamline-m21-pack-staging:" + root,
    metaKey: "dreamline:m21:pack:" + root,
    stateKey: "dreamline:m21:state:" + root,
    slotKey: "dreamline:m21:slot:" + root,
    timingKey: "dreamline:m21:timing:" + root,
  };
}

export function assetUrl(root, name) {
  return root + "asset/" + encodeURI(name);
}

export function slotCacheName(root, slot) {
  const names = cacheNames(root);
  if (slot === "a") return names.slotA;
  if (slot === "b") return names.slotB;
  return names.active;
}

function otherSlot(slot) {
  return slot === "a" ? "b" : "a";
}

export async function mapLimit(items, limit, fn) {
  const list = [...items];
  const out = new Array(list.length);
  let next = 0;
  async function worker() {
    while (next < list.length) {
      const idx = next++;
      out[idx] = await fn(list[idx], idx);
    }
  }
  const n = Math.max(1, Math.min(limit, list.length || 1));
  await Promise.all(Array.from({ length: n }, worker));
  return out;
}

function nowMs() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function emptyTiming() {
  return {
    previousMs: 0,
    manifestMs: 0,
    packDownloadMs: 0,
    verifyMs: 0,
    stagingMs: 0,
    activationMs: 0,
    cleanupMs: 0,
    totalMs: 0,
    packBytes: 0,
    throughputBps: 0,
  };
}

function finishTiming(timing, started) {
  timing.totalMs = Math.max(0, nowMs() - started);
  if (timing.packDownloadMs > 0 && timing.packBytes > 0) {
    timing.throughputBps = timing.packBytes / (timing.packDownloadMs / 1000);
  }
  return timing;
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function inspectBounds(bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(finiteNumber)) {
    return "Manifest bounds are missing or invalid";
  }
  const [west, south, east, north] = bounds;
  if (west < -180 || east > 180 || south < -90 || north > 90 || west >= east || south >= north) {
    return "Manifest bounds are missing or invalid";
  }
  return "";
}

function inspectCenter(center, bounds) {
  if (!Array.isArray(center) || center.length !== 2 || !center.every(finiteNumber)) {
    return "Manifest center is missing or invalid";
  }
  const [lng, lat] = center;
  if (lng < bounds[0] || lng > bounds[2] || lat < bounds[1] || lat > bounds[3]) {
    return "Manifest center is outside the pack bounds";
  }
  return "";
}

function inspectAssetCoverage(manifest, names) {
  const ranges = names.map((name) => {
    const [offset, length] = manifest.assets[name];
    return { name, start: offset, end: offset + length };
  }).sort((a, b) => a.start - b.start || a.end - b.end || a.name.localeCompare(b.name));
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) return "Manifest assets leave a gap in the pack";
    if (range.start < cursor) return "Manifest assets overlap in the pack";
    cursor = range.end;
  }
  if (cursor !== manifest.bytes) return "Manifest assets do not cover the whole pack";
  return "";
}

export function inspectManifest(manifest) {
  if (!manifest || manifest.version !== 1 || !manifest.assets || typeof manifest.assets !== "object" || Array.isArray(manifest.assets)) {
    return { ok: false, reason: "Manifest missing or unsupported" };
  }
  if (typeof manifest.region !== "string" || !manifest.region) {
    return { ok: false, reason: "Manifest region is missing or invalid" };
  }
  if (!Number.isFinite(manifest.bytes) || manifest.bytes <= 0) {
    return { ok: false, reason: "Manifest pack size is invalid" };
  }
  if (typeof manifest.sha256 !== "string" || !HASH_RE.test(manifest.sha256)) {
    return { ok: false, reason: "Manifest pack checksum is invalid" };
  }
  if (manifest.bytes > PACK_LIMITS.maxBytes) {
    return { ok: false, reason: "Pack exceeds the 50,000,000 byte limit" };
  }
  const boundsReason = inspectBounds(manifest.bounds);
  if (boundsReason) return { ok: false, reason: boundsReason };
  const centerReason = inspectCenter(manifest.center, manifest.bounds);
  if (centerReason) return { ok: false, reason: centerReason };
  if (!Number.isInteger(manifest.minzoom) || !Number.isInteger(manifest.maxzoom) || manifest.minzoom < 0 || manifest.maxzoom < manifest.minzoom) {
    return { ok: false, reason: "Manifest zoom range is missing or invalid" };
  }
  const names = Object.keys(manifest.assets);
  if (!names.length) return { ok: false, reason: "Manifest lists no files" };
  const counts = manifest.counts;
  if (!counts || counts.files !== names.length) {
    return { ok: false, reason: "Manifest file count does not match listed assets" };
  }
  let tiles = 0;
  let fonts = 0;
  for (const name of names) {
    const def = manifest.assets[name];
    if (!Array.isArray(def) || def.length !== 3) {
      return { ok: false, reason: "Manifest asset " + name + " is incomplete" };
    }
    const [offset, length, hash] = def;
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(length) || length < 0) {
      return { ok: false, reason: "Manifest asset " + name + " has an invalid range" };
    }
    if (typeof hash !== "string" || !HASH_RE.test(hash)) {
      return { ok: false, reason: "Manifest asset " + name + " has an invalid checksum" };
    }
    if (offset + length > manifest.bytes) {
      return { ok: false, reason: "File " + name + " extends past the pack" };
    }
    if (name.startsWith("v/")) tiles++;
    else if (name.startsWith("font/")) fonts++;
  }
  const coverageReason = inspectAssetCoverage(manifest, names);
  if (coverageReason) return { ok: false, reason: coverageReason };
  if (counts.tiles != null && counts.tiles !== tiles) {
    return { ok: false, reason: "Manifest tile count does not match listed tiles" };
  }
  if (counts.fonts != null && counts.fonts !== fonts) {
    return { ok: false, reason: "Manifest font count does not match listed fonts" };
  }
  if (counts.tiles > PACK_LIMITS.maxTiles) {
    return { ok: false, reason: "Pack exceeds the tile limit" };
  }
  return { ok: true, names, files: names.length, tiles, fonts };
}

function sameNumberList(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => value === b[i]);
}

function sameAssets(stored, remote) {
  const left = stored?.assets;
  const right = remote?.assets;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const leftNames = Object.keys(left).sort();
  const rightNames = Object.keys(right).sort();
  if (leftNames.length !== rightNames.length) return false;
  for (let i = 0; i < leftNames.length; i++) {
    if (leftNames[i] !== rightNames[i]) return false;
    const a = left[leftNames[i]];
    const b = right[rightNames[i]];
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== 3 || b.length !== 3) return false;
    if (a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2]) return false;
  }
  return true;
}

export function samePackIdentity(stored, remote) {
  return !!(
    stored && remote &&
    stored.sha256 === remote.sha256 &&
    stored.bytes === remote.bytes &&
    stored.counts?.files === remote.counts?.files &&
    stored.counts?.tiles === remote.counts?.tiles &&
    stored.counts?.fonts === remote.counts?.fonts &&
    stored.region === remote.region &&
    stored.minzoom === remote.minzoom &&
    stored.maxzoom === remote.maxzoom &&
    sameNumberList(stored.bounds, remote.bounds) &&
    sameNumberList(stored.center, remote.center) &&
    sameAssets(stored, remote)
  );
}

export async function verifyPack(packBuf, manifest, onProgress) {
  const inspected = inspectManifest(manifest);
  if (!inspected.ok) return inspected;
  if (packBuf.byteLength !== manifest.bytes) {
    return { ok: false, reason: "Pack size does not match the manifest" };
  }
  if ((await sha256(packBuf)) !== manifest.sha256) {
    return { ok: false, reason: "Pack checksum failed" };
  }
  const names = inspected.names;
  const files = new Map();
  let failed = null;
  let done = 0;
  await mapLimit(names, PACK_LIMITS.concurrency, async (name) => {
    if (failed) return;
    const [offset, length, hash] = manifest.assets[name];
    const slice = packBuf.slice(offset, offset + length);
    if ((await sha256(slice)) !== hash) {
      failed = "File " + name + " failed its checksum";
      return;
    }
    files.set(name, slice);
    done++;
    onProgress?.({
      stage: "verify",
      message: "Verifying every file… " + done + "/" + names.length,
      done,
      total: names.length,
    });
  });
  if (failed) return { ok: false, reason: failed };
  if (files.size !== names.length || files.size !== manifest.counts.files) {
    return { ok: false, reason: "Pack file verification was incomplete" };
  }
  return { ok: true, files, names };
}

async function readCacheFile(cache, url) {
  try {
    const hit = await cache.match(url);
    if (!hit) return null;
    return await hit.arrayBuffer();
  } catch {
    return null;
  }
}

export async function verifyStoredPack(cache, root, manifest, onProgress) {
  const inspected = inspectManifest(manifest);
  if (!inspected.ok) return { ...inspected, damaged: true };
  const entries = Object.entries(manifest.assets);
  const missing = [];
  const files = new Map();
  let done = 0;
  await mapLimit(entries, PACK_LIMITS.concurrency, async ([name, [, length, hash]]) => {
    const buf = await readCacheFile(cache, assetUrl(root, name));
    if (!buf || buf.byteLength !== length || (await sha256(buf)) !== hash) missing.push(name);
    else files.set(name, buf);
    done++;
    onProgress?.({
      stage: "verify-stored",
      message: "Verifying stored files… " + done + "/" + entries.length,
      done,
      total: entries.length,
    });
  });
  if (missing.length) {
    return { ok: false, reason: missing.length + " stored files missing or damaged", missing };
  }
  if (files.size !== manifest.counts.files) {
    return { ok: false, reason: "Stored file coverage does not match the manifest" };
  }
  return { ok: true, files };
}

export async function storeVerifiedPack(cache, root, files, onProgress) {
  const entries = [...files];
  let done = 0;
  await mapLimit(entries, PACK_LIMITS.concurrency, async ([name, buf]) => {
    await cache.put(assetUrl(root, name), new Response(buf.slice(0)));
    done++;
    onProgress?.({
      stage: "store",
      message: "Storing files… " + done + "/" + entries.length,
      done,
      total: entries.length,
    });
  });
}

async function readPackBody(packRes, onProgress) {
  const totalHeader = packRes.headers && typeof packRes.headers.get === "function"
    ? Number(packRes.headers.get("content-length"))
    : NaN;
  const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : 0;
  if (packRes.body && typeof packRes.body.getReader === "function") {
    const reader = packRes.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      onProgress?.({
        stage: "download",
        message: "Downloading Huntington Beach pack… " + received + (total ? "/" + total : "") + " bytes",
        done: received,
        total: total || received,
        bytes: received,
      });
    }
    const out = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out.buffer;
  }
  const packBuf = await packRes.arrayBuffer();
  onProgress?.({
    stage: "download",
    message: "Downloading Huntington Beach pack… " + packBuf.byteLength + " bytes",
    done: packBuf.byteLength,
    total: packBuf.byteLength,
    bytes: packBuf.byteLength,
  });
  return packBuf;
}

export async function fetchRemoteManifest({ manifestUrl, fetchImpl = fetch, signal }) {
  const manRes = await fetchImpl(manifestUrl, { cache: "no-store", signal });
  if (!manRes.ok) throw new Error("Manifest download failed");
  let manifest;
  try {
    manifest = await manRes.json();
  } catch {
    throw new Error("Manifest download failed");
  }
  const inspected = inspectManifest(manifest);
  if (!inspected.ok) throw new Error(inspected.reason);
  return manifest;
}

export async function downloadPack({ manifestUrl, packUrl, fetchImpl = fetch, onProgress, signal, manifest: given }) {
  const timing = emptyTiming();
  const manStart = nowMs();
  const manifest = given || await fetchRemoteManifest({ manifestUrl, fetchImpl, signal });
  timing.manifestMs = given ? 0 : nowMs() - manStart;
  onProgress?.({ stage: "download", message: "Downloading Huntington Beach pack…", done: 0, total: manifest.bytes || 0 });
  const packStart = nowMs();
  const packRes = await fetchImpl(packUrl, { cache: "no-store", signal });
  if (!packRes.ok) throw new Error("Pack download failed");
  const packBuf = await readPackBody(packRes, onProgress);
  timing.packDownloadMs = nowMs() - packStart;
  timing.packBytes = packBuf.byteLength;
  if (timing.packDownloadMs > 0) timing.throughputBps = timing.packBytes / (timing.packDownloadMs / 1000);
  onProgress?.({ stage: "verify", message: "Verifying every file…", done: 0, total: Object.keys(manifest.assets || {}).length });
  const verifyStart = nowMs();
  const verified = await verifyPack(packBuf, manifest, onProgress);
  timing.verifyMs = nowMs() - verifyStart;
  if (!verified.ok) {
    const err = new Error(verified.reason);
    err.timing = timing;
    throw err;
  }
  return { manifest, packBuf, files: verified.files, timing };
}

async function readManifest(cache, root) {
  let hit;
  try {
    hit = await cache.match(root + "asset/manifest.json");
  } catch (err) {
    return { ok: false, damaged: true, manifest: null, reason: String(err.message || err) };
  }
  if (!hit) return { ok: false, missing: true, manifest: null, reason: "No stored Huntington Beach pack" };
  try {
    return { ok: true, manifest: await hit.json() };
  } catch {
    return { ok: false, damaged: true, manifest: null, reason: "Stored manifest is damaged" };
  }
}

async function openSlot(root, cachesImpl, slot) {
  try {
    const cache = await cachesImpl.open(slotCacheName(root, slot));
    const read = await readManifest(cache, root);
    if (!read.ok) return { ...read, cache, slot };
    const verified = await verifyStoredPack(cache, root, read.manifest);
    if (!verified.ok) return { ...verified, cache, manifest: read.manifest, slot };
    return { ok: true, manifest: read.manifest, files: verified.files, cache, slot };
  } catch (err) {
    return { ok: false, damaged: true, manifest: null, reason: String(err.message || err), slot };
  }
}

function readPointer(storage, root) {
  try {
    const slot = storage.getItem(cacheNames(root).slotKey);
    return slot === "a" || slot === "b" ? slot : null;
  } catch {
    return null;
  }
}

function packMeta(manifest, slot) {
  return {
    ready: true,
    region: manifest.region,
    sha256: manifest.sha256,
    bytes: manifest.bytes,
    bounds: manifest.bounds,
    storedAt: Date.now(),
    files: manifest.counts.files,
    slot,
  };
}

function readMeta(storage, root) {
  try {
    return JSON.parse(storage.getItem(cacheNames(root).metaKey) || "null");
  } catch {
    return null;
  }
}

function writeMeta(storage, root, meta) {
  try { storage.setItem(cacheNames(root).metaKey, JSON.stringify(meta)); } catch {}
}

async function observeStage(onStage, stage) {
  if (!onStage) return;
  try { await onStage(stage); } catch {}
}

async function cacheHas(cachesImpl, name) {
  if (!cachesImpl) return false;
  if (typeof cachesImpl.has === "function") return cachesImpl.has(name);
  if (cachesImpl.stores instanceof Map) return cachesImpl.stores.has(name);
  try {
    await cachesImpl.open(name);
    return true;
  } catch {
    return false;
  }
}

async function currentRecord(root, cachesImpl, storage) {
  try {
    const pointer = readPointer(storage, root);
    if (pointer) return await openSlot(root, cachesImpl, pointer);
    const names = cacheNames(root);
    if (!(await cacheHas(cachesImpl, names.active))) {
      return { ok: false, reason: "No stored Huntington Beach pack" };
    }
    const legacy = await openSlot(root, cachesImpl, null);
    if (legacy.ok || legacy.manifest || legacy.damaged) return legacy;
    return { ok: false, reason: "No stored Huntington Beach pack" };
  } catch (err) {
    return { ok: false, damaged: true, reason: String(err.message || err) };
  }
}

function metaMatches(meta, manifest, slot) {
  return !!(
    meta &&
    meta.ready &&
    meta.sha256 === manifest.sha256 &&
    meta.bytes === manifest.bytes &&
    meta.files === manifest.counts.files &&
    meta.region === manifest.region &&
    meta.slot === slot &&
    sameNumberList(meta.bounds, manifest.bounds)
  );
}

const packQueues = new Map();

function sameActiveSlot(pointer, slot) {
  if (slot === "a" || slot === "b") return pointer === slot;
  return !pointer;
}

async function withPackLock(root, fn) {
  const run = async () => {
    if (typeof navigator !== "undefined" && navigator.locks && typeof navigator.locks.request === "function") {
      return navigator.locks.request("dreamline-m21-pack:" + root, fn);
    }
    return fn();
  };
  const previous = packQueues.get(root) || Promise.resolve();
  const next = previous.then(run, run);
  packQueues.set(root, next.then(() => {}, () => {}));
  return next;
}

async function activeSlotStillCurrent(root, cachesImpl, storage, opened) {
  if (!opened?.ok || !storage) return false;
  const slot = opened.slot || null;
  if (!sameActiveSlot(readPointer(storage, root), slot)) return false;
  const fresh = await openSlot(root, cachesImpl, slot);
  if (!fresh.ok || fresh.manifest?.sha256 !== opened.manifest.sha256) return false;
  return sameActiveSlot(readPointer(storage, root), slot);
}

async function reconcileVerified(root, cachesImpl, storage, opened) {
  if (!opened?.ok || !storage) return;
  if (!(await activeSlotStillCurrent(root, cachesImpl, storage, opened))) return;
  const names = cacheNames(root);
  const slot = opened.slot || null;
  const meta = readMeta(storage, root);
  if (!metaMatches(meta, opened.manifest, slot)) {
    if (!sameActiveSlot(readPointer(storage, root), slot)) return;
    writeMeta(storage, root, packMeta(opened.manifest, slot));
  }
  if (!(await activeSlotStillCurrent(root, cachesImpl, storage, opened))) return;
  try { await cachesImpl.delete(names.staging); } catch {}
  try {
    if (!(await activeSlotStillCurrent(root, cachesImpl, storage, opened))) return;
    if (slot === "a" || slot === "b") {
      const other = otherSlot(slot);
      if (readPointer(storage, root) !== other) {
        await cachesImpl.delete(slotCacheName(root, other));
      }
      if (await cacheHas(cachesImpl, names.active)) await cachesImpl.delete(names.active);
    } else {
      if (readPointer(storage, root) !== "a") await cachesImpl.delete(names.slotA);
      if (readPointer(storage, root) !== "b") await cachesImpl.delete(names.slotB);
      await deleteEmptyLegacy(cachesImpl, root);
    }
  } catch {}
}

function inactiveSlot(previousOpen, storage, root) {
  if (previousOpen.ok && (previousOpen.slot === "a" || previousOpen.slot === "b")) return otherSlot(previousOpen.slot);
  if (previousOpen.ok && !previousOpen.slot) return "a";
  return readPointer(storage, root) === "a" ? "b" : "a";
}

async function clearCache(cachesImpl, name) {
  await cachesImpl.delete(name);
}

async function deleteEmptyLegacy(cachesImpl, root) {
  const names = cacheNames(root);
  if (!(await cacheHas(cachesImpl, names.active))) return;
  const cache = await cachesImpl.open(names.active);
  const keys = await cache.keys();
  if (!keys.length) await cachesImpl.delete(names.active);
}

function failIf(failAt, stage) {
  if (failAt === stage) throw new Error("Simulated failure at " + stage);
}

function readyReuse(previousOpen, timing, started, extra = {}) {
  const slot = previousOpen.slot || null;
  const meta = packMeta(previousOpen.manifest, slot);
  return {
    ready: true,
    reused: true,
    downloaded: false,
    keptPrevious: true,
    previous: previousOpen.manifest,
    manifest: previousOpen.manifest,
    meta,
    timing: finishTiming(timing, started),
    ...extra,
  };
}

async function installPackUnlocked({
  root,
  cachesImpl = caches,
  storage = localStorage,
  fetchImpl = fetch,
  manifestUrl,
  packUrl,
  onProgress,
  signal,
  interruptAfterBytes = 0,
  failAt = "",
  onStage,
}) {
  const names = cacheNames(root);
  const timing = emptyTiming();
  const started = nowMs();
  const prevStart = nowMs();
  const previousOpen = await currentRecord(root, cachesImpl, storage);
  if (previousOpen.ok) await reconcileVerified(root, cachesImpl, storage, previousOpen);
  const previous = previousOpen.ok ? previousOpen.manifest : (previousOpen.manifest || readMeta(storage, root));
  timing.previousMs = nowMs() - prevStart;
  const keep = (error) => ({
    ready: false,
    reused: false,
    downloaded: timing.packBytes > 0,
    keptPrevious: !!previousOpen.ok,
    previous,
    error,
    timing: finishTiming(timing, started),
  });
  let incomingSlot = null;

  let remote = null;
  const manStart = nowMs();
  try {
    remote = await fetchRemoteManifest({ manifestUrl, fetchImpl, signal });
    timing.manifestMs = nowMs() - manStart;
  } catch (err) {
    timing.manifestMs = nowMs() - manStart;
    const reason = String(err.message || err);
    if (previousOpen.ok && interruptAfterBytes <= 0) {
      writeMeta(storage, root, packMeta(previousOpen.manifest, previousOpen.slot || null));
      if (reason !== "Manifest download failed") {
        return readyReuse(previousOpen, timing, started, {
          remoteRejected: true,
          message: "Remote manifest was rejected. " + reason + ".",
        });
      }
      return readyReuse(previousOpen, timing, started, {
        updateUnknown: true,
        message: "Update availability could not be determined.",
      });
    }
    return keep(reason);
  }

  if (previousOpen.ok && interruptAfterBytes <= 0 && samePackIdentity(previousOpen.manifest, remote)) {
    writeMeta(storage, root, packMeta(previousOpen.manifest, previousOpen.slot || null));
    return readyReuse(previousOpen, timing, started, {
      message: "Stored pack already matches. No pack download.",
    });
  }

  let downloaded;
  try {
    if (interruptAfterBytes > 0) {
      const packRes = await fetchImpl(packUrl, { cache: "no-store", signal });
      if (!packRes.ok) throw new Error("Pack download failed");
      const full = await packRes.arrayBuffer();
      const partial = full.slice(0, Math.min(interruptAfterBytes, full.byteLength - 1));
      const verified = await verifyPack(partial, remote);
      if (!verified.ok) throw new Error("Interrupted download: " + verified.reason);
    }
    downloaded = await downloadPack({
      manifestUrl,
      packUrl,
      fetchImpl,
      onProgress,
      signal,
      manifest: remote,
    });
    timing.packDownloadMs = downloaded.timing.packDownloadMs;
    timing.verifyMs = downloaded.timing.verifyMs;
    timing.packBytes = downloaded.timing.packBytes;
    timing.throughputBps = downloaded.timing.throughputBps;
  } catch (err) {
    if (err?.timing) {
      timing.packDownloadMs = err.timing.packDownloadMs;
      timing.verifyMs = err.timing.verifyMs;
      timing.packBytes = err.timing.packBytes;
      timing.throughputBps = err.timing.throughputBps;
    }
    await cachesImpl.delete(names.staging);
    return keep(String(err.message || err));
  }

  try {
    failIf(failAt, "staging-write");
    const stagingStart = nowMs();
    await clearCache(cachesImpl, names.staging);
    const staging = await cachesImpl.open(names.staging);
    onProgress?.({ stage: "staging", message: "Writing staging pack…", done: 0, total: downloaded.files.size });
    await storeVerifiedPack(staging, root, downloaded.files, onProgress);
    await staging.put(root + "asset/manifest.json", new Response(JSON.stringify(downloaded.manifest), {
      headers: { "Content-Type": "application/json" },
    }));
    failIf(failAt, "staging-verify");
    const staged = await verifyStoredPack(staging, root, downloaded.manifest, onProgress);
    timing.stagingMs = nowMs() - stagingStart;
    if (!staged.ok) {
      await cachesImpl.delete(names.staging);
      return keep(staged.reason);
    }
    await observeStage(onStage, "staging");

    const activationStart = nowMs();
    const slot = inactiveSlot(previousOpen, storage, root);
    incomingSlot = slot;
    const slotName = slotCacheName(root, slot);
    failIf(failAt, "slot-write");
    await clearCache(cachesImpl, slotName);
    const incoming = await cachesImpl.open(slotName);
    onProgress?.({ stage: "activation", message: "Writing the active pack…", done: 0, total: staged.files.size });
    await storeVerifiedPack(incoming, root, staged.files, onProgress);
    await incoming.put(root + "asset/manifest.json", new Response(JSON.stringify(downloaded.manifest), {
      headers: { "Content-Type": "application/json" },
    }));
    failIf(failAt, "slot-verify");
    const incomingCheck = await openSlot(root, cachesImpl, slot);
    if (!incomingCheck.ok) {
      await cachesImpl.delete(slotName);
      await cachesImpl.delete(names.staging);
      return keep(incomingCheck.reason);
    }

    failIf(failAt, "before-activate");
    storage.setItem(names.slotKey, slot);
    failIf(failAt, "after-activate");
    timing.activationMs = nowMs() - activationStart;
    await observeStage(onStage, "activated");

    const cleanupStart = nowMs();
    const meta = packMeta(downloaded.manifest, slot);
    if (readPointer(storage, root) === slot) writeMeta(storage, root, meta);
    const committed = { ok: true, manifest: downloaded.manifest, slot };
    if (await activeSlotStillCurrent(root, cachesImpl, storage, committed)) {
      try { await cachesImpl.delete(names.staging); } catch {}
      try {
        if (!(await activeSlotStillCurrent(root, cachesImpl, storage, committed))) {
          timing.cleanupMs = nowMs() - cleanupStart;
        } else {
          if (previousOpen.ok && previousOpen.slot && previousOpen.slot !== slot && readPointer(storage, root) !== previousOpen.slot) {
            await cachesImpl.delete(slotCacheName(root, previousOpen.slot));
          }
          if (previousOpen.ok && !previousOpen.slot) {
            await cachesImpl.delete(names.active);
          }
          if (!previousOpen.ok) {
            const pointerWas = previousOpen.slot || readPointer(storage, root);
            if (pointerWas && pointerWas !== slot && readPointer(storage, root) !== pointerWas) {
              await cachesImpl.delete(slotCacheName(root, pointerWas));
            }
          }
          await deleteEmptyLegacy(cachesImpl, root);
        }
      } catch {}
    }
    timing.cleanupMs = nowMs() - cleanupStart;
    await observeStage(onStage, "cleanup");
    return {
      ready: true,
      reused: false,
      downloaded: true,
      keptPrevious: false,
      manifest: downloaded.manifest,
      meta,
      timing: finishTiming(timing, started),
    };
  } catch (err) {
    try { await cachesImpl.delete(names.staging); } catch {}
    const pointer = readPointer(storage, root);
    if (incomingSlot && pointer === incomingSlot) {
      const committed = await openSlot(root, cachesImpl, incomingSlot);
      if (committed.ok) {
        await reconcileVerified(root, cachesImpl, storage, committed);
        const meta = packMeta(committed.manifest, incomingSlot);
        if (readPointer(storage, root) === incomingSlot) writeMeta(storage, root, meta);
        return {
          ready: true,
          reused: false,
          downloaded: true,
          keptPrevious: false,
          manifest: committed.manifest,
          meta,
          timing: finishTiming(timing, started),
        };
      }
    }
    if (incomingSlot && pointer !== incomingSlot) {
      try { await cachesImpl.delete(slotCacheName(root, incomingSlot)); } catch {}
    }
    return keep(String(err.message || err));
  }
}

export async function loadActiveManifest(root, cachesImpl = caches, storage = localStorage) {
  const opened = await currentRecord(root, cachesImpl, storage);
  if (opened.ok) return opened.manifest;
  const meta = readMeta(storage, root);
  return meta?.ready ? meta : null;
}

export async function installPack(options) {
  return withPackLock(options.root, () => installPackUnlocked(options));
}

async function openStoredPackUnlocked(root, cachesImpl, storage) {
  try {
    if (storage) {
      const opened = await currentRecord(root, cachesImpl, storage);
      if (opened.ok) await reconcileVerified(root, cachesImpl, storage, opened);
      return opened;
    }
    const legacy = await openSlot(root, cachesImpl, null);
    if (legacy.ok) return legacy;
    const a = await openSlot(root, cachesImpl, "a");
    if (a.ok) return a;
    return await openSlot(root, cachesImpl, "b");
  } catch (err) {
    return { ok: false, damaged: true, reason: String(err.message || err) };
  }
}

export async function openStoredPack(root, cachesImpl = caches, storage = typeof localStorage === "undefined" ? null : localStorage) {
  return withPackLock(root, () => openStoredPackUnlocked(root, cachesImpl, storage));
}

export function fakeResponse(buf) {
  return new Response(buf);
}

export { enc };
