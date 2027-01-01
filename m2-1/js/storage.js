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
