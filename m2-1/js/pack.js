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
    shell: "dreamline-m21-shell-v4:" + root,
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

export async function verifyPack(packBuf, manifest) {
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
  for (const name of names) {
    const [offset, length, hash] = manifest.assets[name];
    if (offset + length > packBuf.byteLength) {
      return { ok: false, reason: "File " + name + " extends past the pack" };
    }
    const slice = packBuf.slice(offset, offset + length);
    if ((await sha256(slice)) !== hash) {
      return { ok: false, reason: "File " + name + " failed its checksum" };
    }
    files.set(name, slice);
  }
  return { ok: true, files, names };
}

async function readCacheFile(cache, url) {
  const hit = await cache.match(url);
  if (!hit) return null;
  return hit.arrayBuffer();
}

export async function verifyStoredPack(cache, root, manifest) {
  const missing = [];
  const files = new Map();
  for (const [name, [, , hash]] of Object.entries(manifest.assets)) {
    const buf = await readCacheFile(cache, assetUrl(root, name));
    if (!buf || (await sha256(buf)) !== hash) missing.push(name);
    else files.set(name, buf);
  }
  if (missing.length) {
    return { ok: false, reason: missing.length + " stored files missing or damaged", missing };
  }
  return { ok: true, files };
}

export async function storeVerifiedPack(cache, root, files) {
  for (const [name, buf] of files) {
    await cache.put(assetUrl(root, name), new Response(buf.slice(0)));
  }
}

export async function downloadPack({ manifestUrl, packUrl, fetchImpl = fetch, onProgress, signal }) {
  const manRes = await fetchImpl(manifestUrl, { cache: "no-store", signal });
  if (!manRes.ok) throw new Error("Manifest download failed");
  const manifest = await manRes.json();
  if (manifest.counts?.tiles > PACK_LIMITS.maxTiles) throw new Error("Pack exceeds the tile limit");
  if (manifest.bytes > PACK_LIMITS.maxBytes) throw new Error("Pack exceeds the 50,000,000 byte limit");
  onProgress?.("Downloading Huntington Beach pack…");
  const packRes = await fetchImpl(packUrl, { cache: "no-store", signal });
  if (!packRes.ok) throw new Error("Pack download failed");
  const packBuf = await packRes.arrayBuffer();
  onProgress?.("Verifying every file…");
  const verified = await verifyPack(packBuf, manifest);
  if (!verified.ok) throw new Error(verified.reason);
  return { manifest, packBuf, files: verified.files };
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

async function currentRecord(root, cachesImpl, storage) {
  const pointer = readPointer(storage, root);
  if (pointer) return openSlot(root, cachesImpl, pointer);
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
  const previousOpen = await currentRecord(root, cachesImpl, storage);
  const previous = previousOpen.ok ? previousOpen.manifest : await loadActiveManifest(root, cachesImpl, storage);
  const keep = (error) => ({
    ready: false,
    keptPrevious: !!previousOpen.ok,
    previous,
    error,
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
  } catch (err) {
    await cachesImpl.delete(names.staging);
    return keep(String(err.message || err));
  }

  try {
    failIf(failAt, "staging-write");
    await clearCache(cachesImpl, names.staging);
    const staging = await cachesImpl.open(names.staging);
    await storeVerifiedPack(staging, root, downloaded.files);
    await staging.put(root + "asset/manifest.json", new Response(JSON.stringify(downloaded.manifest), {
      headers: { "Content-Type": "application/json" },
    }));
    failIf(failAt, "staging-verify");
    const staged = await verifyStoredPack(staging, root, downloaded.manifest);
    if (!staged.ok) {
      await cachesImpl.delete(names.staging);
      return keep(staged.reason);
    }
    await observeStage(onStage, "staging");

    const slot = await inactiveSlot(root, cachesImpl, storage);
    incomingSlot = slot;
    const slotName = slotCacheName(root, slot);
    failIf(failAt, "slot-write");
    await clearCache(cachesImpl, slotName);
    const incoming = await cachesImpl.open(slotName);
    await storeVerifiedPack(incoming, root, staged.files);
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
    await observeStage(onStage, "activated");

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
    } catch {}
    await observeStage(onStage, "cleanup");
    return { ready: true, keptPrevious: false, manifest: downloaded.manifest, meta };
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
        return { ready: true, keptPrevious: false, manifest: committed.manifest, meta };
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
