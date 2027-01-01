// Pack download, verification, and keep-old updates.
// Ready only after every file in the package verifies.
// The previous verified package stays readable until the replacement is fully
// written, verified, and the active pointer switches.

// OpenFreeMap offline download: 50 MB is 50,000,000 bytes. 50 MiB is 52,428,800 bytes.
export const PACK_LIMITS = {
  maxTiles: 3000,
  maxBytes: 50_000_000,
  maxBytesMiB: 52_428_800,
  concurrency: 4,
};

const enc = new TextEncoder();

export async function sha256(buf) {
  const hash = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function cacheNames(root) {
  return {
    shell: "dreamline-m21-shell-v7:" + root,
    active: "dreamline-m21-pack-active:" + root,
    slotA: "dreamline-m21-pack-a:" + root,
    slotB: "dreamline-m21-pack-b:" + root,
    staging: "dreamline-m21-pack-staging:" + root,
    metaKey: "dreamline:m21:pack:" + root,
    stateKey: "dreamline:m21:state:" + root,
    slotKey: "dreamline:m21:slot:" + root,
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

export async function verifyPack(packBuf, manifest, onProgress) {
  if (!manifest || manifest.version !== 1 || !manifest.assets) {
    return { ok: false, reason: "Manifest missing or unsupported" };
  }
  if (packBuf.byteLength !== manifest.bytes) {
    return { ok: false, reason: "Pack size does not match the manifest" };
  }
  if ((await sha256(packBuf)) !== manifest.sha256) {
    return { ok: false, reason: "Pack checksum failed" };
  }
  const names = Object.keys(manifest.assets);
  if (!names.length) return { ok: false, reason: "Manifest lists no files" };
  const files = new Map();
  let failed = null;
  let done = 0;
  await mapLimit(names, PACK_LIMITS.concurrency, async (name) => {
    if (failed) return;
    const [offset, length, hash] = manifest.assets[name];
    if (offset + length > packBuf.byteLength) {
      failed = "File " + name + " extends past the pack";
      return;
    }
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
  if (files.size !== names.length) return { ok: false, reason: "Pack file verification was incomplete" };
  return { ok: true, files, names };
}

async function readCacheFile(cache, url) {
  const hit = await cache.match(url);
  if (!hit) return null;
  return hit.arrayBuffer();
}

export async function verifyStoredPack(cache, root, manifest, onProgress) {
  const entries = Object.entries(manifest.assets);
  const missing = [];
  const files = new Map();
  let done = 0;
  await mapLimit(entries, PACK_LIMITS.concurrency, async ([name, [, , hash]]) => {
    const buf = await readCacheFile(cache, assetUrl(root, name));
    if (!buf || (await sha256(buf)) !== hash) missing.push(name);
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

export async function downloadPack({ manifestUrl, packUrl, fetchImpl = fetch, onProgress, signal }) {
  const timing = emptyTiming();
  const manStart = nowMs();
  const manRes = await fetchImpl(manifestUrl, { cache: "no-store", signal });
  if (!manRes.ok) throw new Error("Manifest download failed");
  const manifest = await manRes.json();
  timing.manifestMs = nowMs() - manStart;
  if (manifest.counts?.tiles > PACK_LIMITS.maxTiles) throw new Error("Pack exceeds the tile limit");
  if (manifest.bytes > PACK_LIMITS.maxBytes) throw new Error("Pack exceeds the 50,000,000 byte limit");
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
  if (!verified.ok) throw new Error(verified.reason);
  return { manifest, packBuf, files: verified.files, timing };
}

async function readManifest(cache, root) {
  const hit = await cache.match(root + "asset/manifest.json");
  if (!hit) return null;
  return hit.json();
}

async function openSlot(root, cachesImpl, slot) {
  const cache = await cachesImpl.open(slotCacheName(root, slot));
  const manifest = await readManifest(cache, root);
  if (!manifest) return { ok: false, reason: "No stored Huntington Beach pack", cache, manifest: null, slot };
  const verified = await verifyStoredPack(cache, root, manifest);
  if (!verified.ok) return { ...verified, cache, manifest, slot };
  return { ok: true, manifest, files: verified.files, cache, slot };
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
    files: Object.keys(manifest.assets).length,
    slot,
  };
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
  const pointer = readPointer(storage, root);
  if (pointer) return openSlot(root, cachesImpl, pointer);
  const names = cacheNames(root);
  if (!(await cacheHas(cachesImpl, names.active))) {
    return { ok: false, reason: "No stored Huntington Beach pack" };
  }
  const legacy = await openSlot(root, cachesImpl, null);
  if (legacy.ok || legacy.manifest) return legacy;
  return { ok: false, reason: "No stored Huntington Beach pack" };
}

async function inactiveSlot(root, cachesImpl, storage) {
  const current = await currentRecord(root, cachesImpl, storage);
  if (current.ok && (current.slot === "a" || current.slot === "b")) return otherSlot(current.slot);
  if (current.ok && !current.slot) return "a";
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

export async function installPack({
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
  const previous = previousOpen.ok ? previousOpen.manifest : await loadActiveManifest(root, cachesImpl, storage);
  timing.previousMs = nowMs() - prevStart;
  const keep = (error) => ({
    ready: false,
    keptPrevious: !!previousOpen.ok,
    previous,
    error,
    timing: finishTiming(timing, started),
  });
  let incomingSlot = null;

  let downloaded;
  try {
    if (interruptAfterBytes > 0) {
      const manRes = await fetchImpl(manifestUrl, { cache: "no-store", signal });
      if (!manRes.ok) throw new Error("Manifest download failed");
      const manifest = await manRes.json();
      const packRes = await fetchImpl(packUrl, { cache: "no-store", signal });
      if (!packRes.ok) throw new Error("Pack download failed");
      const full = await packRes.arrayBuffer();
      const partial = full.slice(0, Math.min(interruptAfterBytes, full.byteLength - 1));
      const verified = await verifyPack(partial, manifest);
      if (!verified.ok) throw new Error("Interrupted download: " + verified.reason);
    }
    downloaded = await downloadPack({ manifestUrl, packUrl, fetchImpl, onProgress, signal });
    timing.manifestMs = downloaded.timing.manifestMs;
    timing.packDownloadMs = downloaded.timing.packDownloadMs;
    timing.verifyMs = downloaded.timing.verifyMs;
    timing.packBytes = downloaded.timing.packBytes;
    timing.throughputBps = downloaded.timing.throughputBps;
  } catch (err) {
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
    const slot = await inactiveSlot(root, cachesImpl, storage);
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
    try { storage.setItem(names.metaKey, JSON.stringify(meta)); } catch {}
    try { await cachesImpl.delete(names.staging); } catch {}
    try {
      if (previousOpen.ok && previousOpen.slot && previousOpen.slot !== slot) {
        await cachesImpl.delete(slotCacheName(root, previousOpen.slot));
      }
      if (previousOpen.ok && !previousOpen.slot) {
        await cachesImpl.delete(names.active);
      }
      await deleteEmptyLegacy(cachesImpl, root);
    } catch {}
    timing.cleanupMs = nowMs() - cleanupStart;
    await observeStage(onStage, "cleanup");
    return { ready: true, keptPrevious: false, manifest: downloaded.manifest, meta, timing: finishTiming(timing, started) };
  } catch (err) {
    try { await cachesImpl.delete(names.staging); } catch {}
    const pointer = readPointer(storage, root);
    if (incomingSlot && pointer === incomingSlot) {
      const committed = await openSlot(root, cachesImpl, incomingSlot);
      if (committed.ok) {
        let meta = null;
        try { meta = JSON.parse(storage.getItem(names.metaKey) || "null"); } catch { meta = null; }
        if (!meta || !Number.isFinite(meta.files)) meta = packMeta(committed.manifest, incomingSlot);
        try { storage.setItem(names.metaKey, JSON.stringify(meta)); } catch {}
        return { ready: true, keptPrevious: false, manifest: committed.manifest, meta, timing: finishTiming(timing, started) };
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
  try {
    const meta = JSON.parse(storage.getItem(cacheNames(root).metaKey) || "null");
    return meta?.ready ? meta : null;
  } catch {
    return null;
  }
}

export async function openStoredPack(root, cachesImpl = caches, storage = typeof localStorage === "undefined" ? null : localStorage) {
  if (storage) return currentRecord(root, cachesImpl, storage);
  const legacy = await openSlot(root, cachesImpl, null);
  if (legacy.ok) return legacy;
  const a = await openSlot(root, cachesImpl, "a");
  if (a.ok) return a;
  return openSlot(root, cachesImpl, "b");
}

export function fakeResponse(buf) {
  return new Response(buf);
}

export { enc };
