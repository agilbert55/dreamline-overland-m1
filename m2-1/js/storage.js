// Browser storage readings. Quota is an estimate. Do not request persistence.

const fin = Number.isFinite;

export function formatBytes(bytes) {
  if (!fin(bytes)) return "unavailable";
  const mib = bytes / 1048576;
  const mb = bytes / 1e6;
  return bytes + " bytes (" + mib.toFixed(2) + " MiB, " + mb.toFixed(2) + " MB)";
}

export async function readStorageEstimate(storageManager = globalThis.navigator?.storage) {
  if (!storageManager || typeof storageManager.estimate !== "function") {
    return {
      available: false,
      usage: null,
      quota: null,
      estimate: true,
      persisted: null,
    };
  }
  try {
    const estimate = await storageManager.estimate();
    let persisted = null;
    if (typeof storageManager.persisted === "function") {
      try { persisted = await storageManager.persisted(); } catch { persisted = null; }
    }
    return {
      available: true,
      usage: fin(estimate?.usage) ? estimate.usage : null,
      quota: fin(estimate?.quota) ? estimate.quota : null,
      estimate: true,
      persisted,
    };
  } catch {
    return {
      available: false,
      usage: null,
      quota: null,
      estimate: true,
      persisted: null,
    };
  }
}

export function describeReading(stage, reading) {
  const used = reading?.available ? formatBytes(reading.usage) : "unavailable";
  const quota = reading?.available ? formatBytes(reading.quota) + " estimate" : "unavailable";
  return stage + ": used " + used + "; quota " + quota;
}

export function cacheShortName(name) {
  return String(name || "").split(":")[0] || String(name || "");
}

async function responseBytes(response) {
  if (!response) return 0;
  try {
    const buf = await response.clone().arrayBuffer();
    return buf.byteLength;
  } catch {
    return 0;
  }
}

export async function listCaches(cachesImpl = globalThis.caches) {
  if (!cachesImpl || typeof cachesImpl.keys !== "function") return [];
  const names = await cachesImpl.keys();
  const rows = [];
  for (const name of names) {
    const cache = await cachesImpl.open(name);
    const keys = await cache.keys();
    let bytes = 0;
    for (const req of keys) {
      const key = typeof req === "string" ? req : req.url;
      bytes += await responseBytes(await cache.match(key));
    }
    rows.push({ name, short: cacheShortName(name), keys: keys.length, bytes });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return rows;
}

export function cacheByteTotal(rows) {
  return (rows || []).reduce((sum, row) => sum + (Number.isFinite(row?.bytes) ? row.bytes : 0), 0);
}

export function otherOriginBytes(usage, cacheBytes) {
  if (!Number.isFinite(usage) || !Number.isFinite(cacheBytes)) return null;
  return usage - cacheBytes;
}

export function formatMs(ms) {
  if (!Number.isFinite(ms)) return "unavailable";
  if (ms < 1000) return Math.round(ms) + " ms";
  return (ms / 1000).toFixed(2) + " s";
}

export function formatThroughput(bytesPerSec) {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "unavailable";
  const mib = bytesPerSec / 1048576;
  const mb = bytesPerSec / 1e6;
  return mib.toFixed(2) + " MiB/s (" + mb.toFixed(2) + " MB/s)";
}
