import { cacheNames, installPack, loadActiveManifest, openStoredPack, PACK_LIMITS } from "./js/pack.js";
import { cacheByteTotal, formatBytes, formatMs, formatThroughput, listCaches, otherOriginBytes, readStorageEstimate } from "./js/storage.js";
import { BUILD_ID } from "./js/build.js";

const root = new URL("./", location.href).href;
const timingKey = cacheNames(root).timingKey;
const el = (id) => document.getElementById(id);
const put = (id, text, cls) => {
  el(id).textContent = text;
  if (cls) el(id).className = cls;
};

const prep = {
  readings: [],
  caches: [],
  timing: null,
  lastCheck: null,
  lastDownload: null,
  pack: null,
};
window.__m21prep = prep;

const READING_ORDER = [
  "before prepare",
  "during staging",
  "after activation",
  "after cleanup",
  "delayed",
  "later launch",
];

function renderReadings() {
  const body = el("storageRows");
  if (!prep.readings.length) {
    body.innerHTML = "<tr><td colspan=\"3\">No reading yet.</td></tr>";
    return;
  }
  body.innerHTML = prep.readings.map((row) => {
    const used = row.available ? formatBytes(row.usage) : "unavailable";
    const quota = row.available ? formatBytes(row.quota) + " estimate" : "unavailable";
    return "<tr><td>" + row.stage + "</td><td>" + used + "</td><td>" + quota + "</td></tr>";
  }).join("");
}

function renderCaches() {
  const body = el("cacheRows");
  const note = el("cacheCompare");
  if (!prep.caches.length) {
    body.innerHTML = "<tr><td colspan=\"3\">No caches listed yet.</td></tr>";
    if (note) note.textContent = "Response body bytes appear after Ready, on demand, or on a later launch.";
    return;
  }
  body.innerHTML = prep.caches.map((row) => (
    "<tr><td>" + row.short + "</td><td>" + row.keys + "</td><td>" + formatBytes(row.bytes) + "</td></tr>"
  )).join("");
  const listed = cacheByteTotal(prep.caches);
  const latest = prep.readings[prep.readings.length - 1];
  const other = latest?.available ? otherOriginBytes(latest.usage, listed) : null;
  if (note) {
    note.textContent =
      "Response body bytes " + formatBytes(listed) +
      (latest?.available ? ". Latest origin estimate " + formatBytes(latest.usage) : "") +
      (other == null ? "." : ". Difference " + formatBytes(other) + " is other origin storage or estimate lag, not pack size.") +
      " Physical storage is not measured.";
  }
}

function timingRows(timing) {
  return [
    ["resource install", timing.resourceInstallMs],
    ["previous pack check", timing.previousMs],
    ["manifest", timing.manifestMs],
    ["pack download", timing.packDownloadMs],
    ["verify", timing.verifyMs],
    ["staging", timing.stagingMs],
    ["activation", timing.activationMs],
    ["cleanup", timing.cleanupMs],
    ["total", timing.totalMs],
  ];
}

function renderTimingTable(body, timing, emptyText) {
  if (!timing) {
    body.innerHTML = "<tr><td colspan=\"2\">" + emptyText + "</td></tr>";
    return;
  }
  body.innerHTML = timingRows(timing).map(([stage, ms]) => (
    "<tr><td>" + stage + "</td><td>" + formatMs(ms) + "</td></tr>"
  )).join("");
}

function outcomeText(record) {
  if (!record) return "unknown";
  if (record.outcome) return record.outcome;
  if (record.updateUnknown) return "update availability unknown";
  if (record.reused) return "reused verified stored pack";
  if (record.downloaded) return "downloaded pack";
  if (record.ready === false) return "failed";
  return "prepare";
}

function renderTiming() {
  const body = el("timingRows");
  const timing = prep.timing || prep.lastCheck;
  renderTimingTable(body, timing, "No prepare timing yet.");
  if (!timing) {
    el("timingSummary").textContent = "Elapsed time, throughput, and progress appear during prepare. A later launch keeps the last update check and the last pack download.";
  } else {
    const check = prep.lastCheck || timing;
    const throughput = formatThroughput(timing.throughputBps);
    el("timingSummary").textContent =
      "Last update check, build " + (check.build || BUILD_ID) +
      ", " + outcomeText(check) +
      ". Total " + formatMs(timing.totalMs) +
      ". Pack download throughput " + throughput +
      ". Verify and keep-previous recovery stay in place.";
  }
  const download = prep.lastDownload;
  const downloadNote = el("lastDownloadSummary");
  const downloadTable = el("lastDownloadTable");
  if (!download) {
    if (downloadNote) downloadNote.hidden = true;
    if (downloadTable) downloadTable.hidden = true;
    return;
  }
  if (downloadNote) {
    downloadNote.hidden = false;
    downloadNote.textContent =
      "Last pack download, build " + (download.build || BUILD_ID) +
      ", " + outcomeText(download) +
      ". Total " + formatMs(download.totalMs) +
      ". Pack download " + formatMs(download.packDownloadMs) +
      ", " + formatBytes(download.packBytes) +
      ", verify " + formatMs(download.verifyMs) + ".";
  }
  if (downloadTable) downloadTable.hidden = false;
  renderTimingTable(el("lastDownloadRows"), download, "No pack download measurement yet.");
}

function readTimingRecord() {
  try {
    return JSON.parse(localStorage.getItem(timingKey) || "null");
  } catch {
    return null;
  }
}

function saveTimingRecord(check, download) {
  const record = {
    build: BUILD_ID,
    lastCheck: check,
    lastDownload: download || null,
  };
  try { localStorage.setItem(timingKey, JSON.stringify(record)); } catch {}
  prep.lastCheck = check;
  prep.lastDownload = download || null;
}

function restoreTiming() {
  const record = readTimingRecord();
  if (!record) return;
  prep.lastCheck = record.lastCheck || null;
  prep.lastDownload = record.lastDownload || null;
  prep.timing = prep.lastCheck;
  renderTiming();
}

function renderProgress(info) {
  const bar = el("progress");
  const text = el("progressText");
  if (!info) {
    bar.value = 0;
    text.textContent = "Progress appears during prepare.";
    return;
  }
  const total = Number(info.total) || 0;
  const done = Number(info.done) || 0;
  bar.max = total > 0 ? total : 1;
  bar.value = total > 0 ? Math.min(done, total) : 0;
  text.textContent = info.message || "Preparing…";
}

async function recordCaches() {
  try {
    prep.caches = await listCaches();
  } catch {
    prep.caches = [];
  }
  renderCaches();
  return prep.caches;
}

async function recordStage(stage) {
  let reading;
  try {
    reading = await readStorageEstimate();
  } catch {
    reading = { available: false, usage: null, quota: null, estimate: true, persisted: null };
  }
  const row = { stage, ...reading, at: Date.now() };
  prep.readings = prep.readings.filter((item) => item.stage !== stage).concat(row);
  prep.readings.sort((a, b) => READING_ORDER.indexOf(a.stage) - READING_ORDER.indexOf(b.stage));
  renderReadings();
  return row;
}

async function showPackFacts() {
  try {
    const res = await fetch("./packs/huntington-beach/manifest.json", { cache: "no-store" });
    if (!res.ok) throw new Error("Manifest unavailable");
    const manifest = await res.json();
    prep.pack = {
      bytes: manifest.bytes,
      files: manifest.counts.files,
      tiles: manifest.counts.tiles,
      sha256: manifest.sha256,
      bounds: manifest.bounds,
    };
    el("packFacts").textContent =
      "Current pack: " + formatBytes(manifest.bytes) + ", " +
      manifest.counts.tiles + " tiles, " + manifest.counts.files +
      " files. Inside " + PACK_LIMITS.maxBytes + " bytes and " +
      PACK_LIMITS.maxBytesMiB + " bytes (50 MiB comparison).";
  } catch (err) {
    el("packFacts").textContent = "Pack facts unavailable while offline. A stored pack can still open from the field page.";
  }
}

async function registerWorker() {
  if (!isSecureContext || !navigator.serviceWorker || !window.caches) {
    throw new Error("Secure browser storage is required.");
  }
  const reg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
  if (reg.scope !== root) throw new Error("Wrong worker scope.");
  const ready = await navigator.serviceWorker.ready;
  if (ready.scope !== root || !ready.active) throw new Error("Worker unavailable.");
}

async function refreshStatus() {
  let stored;
  try {
    stored = await openStoredPack(root);
  } catch (err) {
    stored = { ok: false, reason: String(err.message || err), damaged: true };
  }
  if (stored.ok) {
    put("status", "Ready. " + stored.manifest.counts.files + " files verified. Bookmark the field page.", "good");
    el("open").hidden = false;
    el("prepare").textContent = "Update pack";
  } else {
    const meta = await loadActiveManifest(root);
    put("status", meta || stored.damaged ? "A previous pack record exists, but verification failed. Prepare again while connected." : "Prepare while connected. Ready appears only after every file verifies.", "warn");
    el("open").hidden = true;
  }
  return stored;
}

function scheduleDelayedReading() {
  setTimeout(async () => {
    await recordStage("delayed");
    await recordCaches();
  }, 1500);
}

async function prepare(interrupt) {
  el("prepare").disabled = true;
  el("interrupt").disabled = true;
  prep.readings = [];
  prep.timing = null;
  renderReadings();
  renderTiming();
  renderProgress(null);
  const started = performance.now();
  const timing = {
    resourceInstallMs: 0,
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
  try {
    await recordStage("before prepare");
    put("status", "Saving the app for later reopen…", "warn");
    renderProgress({ message: "Saving the app for later reopen…", done: 0, total: 1 });
    const resourceStart = performance.now();
    await registerWorker();
    timing.resourceInstallMs = performance.now() - resourceStart;
    const result = await installPack({
      root,
      manifestUrl: "./packs/huntington-beach/manifest.json",
      packUrl: "./packs/huntington-beach/pack.bin",
      interruptAfterBytes: interrupt ? 4096 : 0,
      onProgress: (info) => {
        if (typeof info === "string") {
          put("status", info, "warn");
          renderProgress({ message: info, done: 0, total: 1 });
          return;
        }
        put("status", info.message, "warn");
        renderProgress(info);
      },
      onStage: async (stage) => {
        if (stage === "staging") await recordStage("during staging");
        if (stage === "activated") await recordStage("after activation");
        if (stage === "cleanup") await recordStage("after cleanup");
      },
    });
    Object.assign(timing, result.timing || {}, { resourceInstallMs: timing.resourceInstallMs });
    timing.totalMs = performance.now() - started;
    const check = {
      ...timing,
      build: BUILD_ID,
      ready: !!result.ready,
      reused: !!result.reused,
      downloaded: !!result.downloaded,
      updateUnknown: !!result.updateUnknown,
      outcome: !result.ready ? (interrupt ? "interrupted" : "failed")
        : result.updateUnknown ? "update availability unknown"
        : result.reused ? "reused verified stored pack"
        : "downloaded pack",
      at: Date.now(),
    };
    const download = result.downloaded ? check : (prep.lastDownload || readTimingRecord()?.lastDownload || null);
    saveTimingRecord(check, download);
    prep.timing = check;
    renderTiming();
    if (!result.ready) {
      const keep = result.keptPrevious ? " The previous package is still stored." : "";
      put("status", "Not ready. " + result.error + "." + keep, "warn");
      if (result.keptPrevious) el("open").hidden = false;
      return;
    }
    const files = result.meta?.files ?? result.manifest?.counts?.files;
    let status = "Ready. " + files + " files verified.";
    if (result.updateUnknown) status += " Update availability could not be determined.";
    else if (result.remoteRejected) status += " " + result.message;
    else if (result.reused) status += " Stored pack already matches. No pack download.";
    else status += " Bookmark field.html in this browser.";
    put("status", status, "good");
    renderProgress({ message: "Ready. " + files + " files verified.", done: 1, total: 1 });
    el("open").hidden = false;
    el("prepare").textContent = "Update pack";
    scheduleDelayedReading();
  } catch (err) {
    timing.totalMs = performance.now() - started;
    prep.timing = timing;
    renderTiming();
    put("status", String(err.message || err), "warn");
  } finally {
    el("prepare").disabled = false;
    el("interrupt").disabled = false;
  }
}

el("prepare").onclick = () => prepare(false);
el("interrupt").onclick = () => prepare(true);
el("readCaches").onclick = () => recordCaches();
el("buildId").textContent = "Dreamline Overland · M2.1 candidate · " + BUILD_ID;
showPackFacts();
recordStage("before prepare");
restoreTiming();
renderTiming();
el("prepare").disabled = true;
el("interrupt").disabled = true;
refreshStatus().then(async (stored) => {
  if (stored?.ok) {
    await recordStage("later launch");
    await recordCaches();
    restoreTiming();
  }
}).finally(() => {
  el("prepare").disabled = false;
  el("interrupt").disabled = false;
});
