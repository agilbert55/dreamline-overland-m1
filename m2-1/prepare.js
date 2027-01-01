import { cacheNames, installPack, loadActiveManifest, openStoredPack, PACK_LIMITS } from "./js/pack.js";
import { formatBytes, readStorageEstimate } from "./js/storage.js";

const root = new URL("./", location.href).href;
const names = cacheNames(root);
const el = (id) => document.getElementById(id);
const put = (id, text, cls) => {
  el(id).textContent = text;
  if (cls) el(id).className = cls;
};

const prep = {
  readings: [],
  pack: null,
};
window.__m21prep = prep;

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

async function recordStage(stage) {
  let reading;
  try {
    reading = await readStorageEstimate();
  } catch {
    reading = { available: false, usage: null, quota: null, estimate: true, persisted: null };
  }
  const row = { stage, ...reading, at: Date.now() };
  prep.readings = prep.readings.filter((item) => item.stage !== stage).concat(row);
  const order = ["before prepare", "during staging", "after activation", "after cleanup"];
  prep.readings.sort((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage));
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
  const stored = await openStoredPack(root);
  if (stored.ok) {
    put("status", "Ready. " + stored.manifest.counts.files + " files verified. Bookmark the field page.", "good");
    el("open").hidden = false;
    el("prepare").textContent = "Update pack";
  } else {
    const meta = await loadActiveManifest(root);
    put("status", meta ? "A previous pack record exists, but verification failed. Prepare again while connected." : "Prepare while connected. Ready appears only after every file verifies.", "warn");
    el("open").hidden = true;
  }
}

async function prepare(interrupt) {
  el("prepare").disabled = true;
  el("interrupt").disabled = true;
  prep.readings = [];
  renderReadings();
  try {
    await recordStage("before prepare");
    put("status", "Saving the app for later reopen…", "warn");
    await registerWorker();
    const result = await installPack({
      root,
      manifestUrl: "./packs/huntington-beach/manifest.json",
      packUrl: "./packs/huntington-beach/pack.bin",
      interruptAfterBytes: interrupt ? 4096 : 0,
      onProgress: (t) => put("status", t, "warn"),
      onStage: async (stage) => {
        if (stage === "staging") await recordStage("during staging");
        if (stage === "activated") await recordStage("after activation");
        if (stage === "cleanup") {
          await recordStage("after cleanup");
          await new Promise((resolve) => setTimeout(resolve, 1500));
          await recordStage("after cleanup");
        }
      },
    });
    if (!result.ready) {
      const keep = result.keptPrevious ? " The previous package is still stored." : "";
      put("status", "Not ready. " + result.error + "." + keep, "warn");
      if (result.keptPrevious) el("open").hidden = false;
      return;
    }
    const files = result.meta?.files ?? result.manifest?.counts?.files;
    put("status", "Ready. " + files + " files verified. Bookmark field.html in this browser.", "good");
    el("open").hidden = false;
    el("prepare").textContent = "Update pack";
  } catch (err) {
    put("status", String(err.message || err), "warn");
  } finally {
    el("prepare").disabled = false;
    el("interrupt").disabled = false;
  }
}

el("prepare").onclick = () => prepare(false);
el("interrupt").onclick = () => prepare(true);
showPackFacts();
recordStage("before prepare");
refreshStatus();
