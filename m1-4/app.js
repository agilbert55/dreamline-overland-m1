import * as C from './core.js';

const el = id => document.getElementById(id);
const put = (id, v, cls) => { el(id).textContent = v; if (cls !== undefined) el(id).className = cls; };
const receipt = document.documentElement.dataset.m14;
const field = location.pathname.endsWith('/field.html');
const root = new URL('./', location.href).href;
const ASSETS = 'dreamline-m14-assets-v1:' + root;
const KEY = 'dreamline:render:1.4:' + root;
const local = field && /^[A-F0-9]{8}$/.test(receipt);
const assetUrl = n => root + 'a/' + encodeURI(n);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = (kind, msg) => Object.assign(Error(msg), { kind });
const timeout = (p, ms, kind, msg) => { let t; return Promise.race([p, new Promise((_, no) => t = setTimeout(() => no(fail(kind, msg)), ms))]).finally(() => clearTimeout(t)); };
async function sha(buf) { return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map(b => b.toString(16).padStart(2, '0')).join(''); }
const mib = n => (n / 1048576).toFixed(1) + ' MiB';

async function quota() {
  try { const e = await navigator.storage.estimate(); return Number.isFinite(e.quota) ? e : null; } catch { return null; }
}

// ---------- Setup ----------
async function prepare() {
  el('prepare').disabled = true;
  const say = t => put('notice', t, 'warn');
  try {
    if (!isSecureContext || !navigator.serviceWorker || !window.caches) throw fail('storage', 'Secure browser storage is required.');
    say('Checking storage…');
    const q = await quota();
    if (q && q.quota - q.usage < C.MIN_FREE) throw fail('storage', 'Less than 200 MiB of browser storage appears free.');
    let manifest, pack;
    try {
      say('Downloading the sample map…');
      const m = await fetch('manifest.json', { cache: 'no-store' });
      if (!m.ok) throw Error('manifest ' + m.status);
      manifest = await m.json();
      if (manifest.bytes > C.MAX_PACK) throw Error('sample exceeds 15 MiB');
      const r = await fetch('pack.bin', { cache: 'no-store' });
      if (!r.ok) throw Error('pack ' + r.status);
      pack = await r.arrayBuffer();
    } catch (e) { throw fail('asset', 'Download failed: ' + e.message); }
    if (pack.byteLength !== manifest.bytes || await sha(pack) !== manifest.sha256) throw fail('asset', 'Downloaded sample failed its checksum.');
    say('Saving the sample map…');
    try {
      const cache = await caches.open(ASSETS);
      for (const [n, [o, len]] of Object.entries(manifest.assets)) await cache.put(assetUrl(n), new Response(pack.slice(o, o + len)));
    } catch (e) { throw fail('storage', 'Could not save the sample: ' + e.message); }
    say('Saving the app for offline use…');
    try {
      await timeout((async () => {
        const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
        if (reg.scope !== root) throw Error('Wrong worker scope.');
        const w = reg.installing;
        if (w) await new Promise((ok, no) => w.addEventListener('statechange', () => {
          if (w.state === 'activated') ok(); else if (w.state === 'redundant') no(Error('App files could not be saved.'));
        }));
        const a = await navigator.serviceWorker.ready;
        if (a.scope !== root || !a.active) throw Error('Worker unavailable.');
      })(), 60000, 'storage', 'Setup timed out.');
    } catch (e) { throw fail('storage', e.message); }
    el('prepare').hidden = true; el('open').hidden = false;
    put('notice', 'Ready. Bookmark the next page in this browser.', 'pass');
  } catch (e) {
    put('notice', (e.kind === 'asset' ? 'Map data problem: ' : 'Storage problem: ') + e.message.replace(/\.?$/, '.') + ' This does not count against MapLibre.', 'warn');
  } finally { el('prepare').disabled = false; }
}

// ---------- Results storage ----------
let runs = [], view = 0, storeError = '';
function load() {
  try { const a = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(a) ? a.filter(r => r && r.v === 14 && Array.isArray(r.phases)) : []; }
  catch (e) { storeError = 'Results unreadable'; return []; }
}
function save(run) {
  runs = [run, ...runs.filter(r => r.id !== run.id)].slice(0, C.KEEP);
  try { localStorage.setItem(KEY, JSON.stringify(runs)); } catch { storeError = 'Results could not be saved'; put('notice', storeError + '. Photograph this screen.', 'warn'); }
}

// ---------- Assets ----------
const assets = new Map();
let manifest, route, past;
async function loadAssets() {
  let r;
  try { r = await fetch('manifest.json'); } catch { r = null; }
  if (!r || !r.ok) throw fail('asset', 'Manifest missing');
  manifest = await r.json();
  let cache;
  try { cache = await caches.open(ASSETS); } catch (e) { throw fail('storage', 'Cache unavailable'); }
  const names = Object.keys(manifest.assets);
  const missing = [];
  await Promise.all(names.map(async n => {
    let hit, buf;
    try { hit = await cache.match(assetUrl(n)); buf = hit && await hit.arrayBuffer(); } catch { throw fail('storage', 'Cache read failed'); }
    if (!buf || await sha(buf) !== manifest.assets[n][2]) missing.push(n); else assets.set(n, buf);
  }));
  if (missing.length) throw fail('asset', `${missing.length} of ${names.length} map files missing or damaged`);
  const data = json('route.json');
  route = C.line(data.route); past = C.history(data.history);
}
const json = n => JSON.parse(new TextDecoder().decode(assets.get(n)));

// ---------- Graphics ----------
const launch = { gl: 'Checking', accel: 'Unknown', gpu: '', ready: null, assets: 'Checking', fatal: null, prev: null, hidden: false };
let ml, map, marker, reduced = false, cur = null, run = null, track = [];

function probe() {
  const c = document.createElement('canvas');
  let gl = null;
  try { gl = c.getContext('webgl2'); } catch {}
  if (!gl) return false;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  launch.gpu = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '').slice(0, 80);
  let caveat = false;
  try {
    const g2 = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    caveat = !g2; g2?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {}
  launch.accel = C.acceleration(launch.gpu, caveat);
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return true;
}

const fc = features => ({ type: 'FeatureCollection', features });
const feat = (type, coordinates, properties = {}) => ({ type: 'Feature', properties, geometry: { type, coordinates } });

function buildStyle() {
  const s = json('style.json');
  for (const l of s.layers) if (l.type !== 'background') l.metadata = { base: 'vector' };
  s.sources.topo = { type: 'raster', tiles: ['m14://r/{z}/{x}/{y}'], tileSize: 256, minzoom: 12, maxzoom: 16, bounds: manifest.topoBounds };
  const wp = [[60, 'Start'], [208, 'Turn'], [390, 'Camp'], [806, 'Fuel']].map(([d, name]) => feat('Point', route.at(d), { name }));
  s.sources.plan = { type: 'geojson', data: fc([feat('LineString', route.points)]) };
  s.sources.past = { type: 'geojson', data: fc([feat('LineString', past)]), tolerance: 0 };
  s.sources.track = { type: 'geojson', data: fc([]) };
  s.sources.wp = { type: 'geojson', data: fc(wp) };
  const round = { 'line-cap': 'round', 'line-join': 'round' };
  s.layers.push(
    { id: 'topo', type: 'raster', source: 'topo', layout: { visibility: 'none' }, paint: { 'raster-fade-duration': 0 }, metadata: { base: 'topo' } },
    { id: 'past', type: 'line', source: 'past', layout: round, paint: { 'line-color': '#f07c00', 'line-width': 3, 'line-opacity': 0.6 } },
    { id: 'plan', type: 'line', source: 'plan', layout: round, paint: { 'line-color': '#1565ff', 'line-width': 10, 'line-opacity': 0.7 } },
    { id: 'track', type: 'line', source: 'track', layout: round, paint: { 'line-color': '#f07c00', 'line-width': 5 } },
    { id: 'wp', type: 'circle', source: 'wp', paint: { 'circle-radius': 8, 'circle-color': '#7b2cbf', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } },
    { id: 'wp-label', type: 'symbol', source: 'wp', layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 16, 'text-offset': [0, 1.3] }, paint: { 'text-color': '#3c096c', 'text-halo-color': '#fff', 'text-halo-width': 2 } },
  );
  return s;
}

let baseLayers = [], shown = 'vector';
function showBase(which) {
  if (which === shown) return;
  for (const l of baseLayers) map.setLayoutProperty(l.id, 'visibility', l.base === which ? 'visible' : 'none');
  shown = which;
}
const idle = ms => new Promise(res => {
  const t = setTimeout(() => { map.off('idle', done); res(false); }, ms);
  const done = () => { clearTimeout(t); res(true); };
  map.once('idle', done); map.triggerRepaint();
});
const camera = s => map.jumpTo({ center: s.pos, bearing: s.bearing, zoom: s.zoom, pitch: s.pitch });

// Samples a few rows inside a render callback, before the buffer is cleared.
function sampleBlank() {
  return new Promise(res => {
    const t = setTimeout(() => res(null), 3000);
    map.once('render', () => {
      clearTimeout(t);
      try {
        const gl = map.getCanvas().getContext('webgl2'), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
        const out = new Uint8Array(w * 4 * 8);
        for (let i = 0; i < 8; i++) gl.readPixels(0, Math.floor(h * (i + 0.5) / 8), w, 1, gl.RGBA, gl.UNSIGNED_BYTE, out.subarray(i * w * 4, (i + 1) * w * 4));
        res(C.isBlank(out));
      } catch { res(null); }
    });
    map.triggerRepaint();
  });
}

function destroy() {
  try { map?.remove(); } catch {}
  map = marker = null; shown = 'vector';
}

async function createMap(low) {
  destroy();
  reduced = low;
  if (!ml) {
    try { ml = await import('./maplibre-gl.js'); } catch { throw fail('asset', 'MapLibre library missing'); }
    ml.setWorkerUrl(new URL('maplibre-gl-worker.js', root).href);
    ml.addProtocol('m14', async req => {
      const n = decodeURIComponent(req.url.slice(6));
      const b = assets.get(n);
      if (b) return { data: b.slice(0) };
      if (n.startsWith('font/')) { if (cur) cur.glyphs++; return { data: new ArrayBuffer(0) }; }
      if (cur) cur.missing++;
      throw Error('M14 asset missing ' + n);
    });
  }
  const style = buildStyle();
  baseLayers = style.layers.filter(l => l.metadata).map(l => ({ id: l.id, base: l.metadata.base }));
  const s = C.navAt(route, 0);
  try {
    map = new ml.Map({ container: 'map', style, center: s.pos, zoom: s.zoom, bearing: s.bearing, interactive: false,
      attributionControl: false, refreshExpiredTiles: false, pixelRatio: low ? Math.min(1, devicePixelRatio * 0.75) : devicePixelRatio });
  } catch (e) { throw fail('render', 'MapLibre could not start: ' + e.message); }
  map.on('render', () => cur?.gl.frame(performance.now()));
  map.on('error', e => {
    const msg = String(e?.error?.message || e?.error || 'error');
    if (!cur) { launch.lastError = msg; return; }
    if (C.classify(msg) === 'render') { cur.errors++; cur.lastError = msg.slice(0, 80); }
  });
  map.on('webglcontextlost', () => { if (cur) { cur.lost++; cur.restored = false; } });
  map.on('webglcontextrestored', () => { if (cur) cur.restored = true; });
  const arrow = document.createElement('div');
  arrow.innerHTML = '<svg width="44" height="44" viewBox="0 0 44 44"><path d="M22 3 38 39 22 31 6 39Z" fill="#e0201b" stroke="#fff" stroke-width="3" stroke-linejoin="round"/></svg>';
  marker = new ml.Marker({ element: arrow, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat(s.pos).setRotation(s.heading).addTo(map);
  const ok = await idle(30000);
  if (!ok) throw fail(launch.lastError && C.classify(launch.lastError) !== 'render' ? 'asset' : 'render', 'Map did not finish loading in 30 s');
}

// ---------- Running ----------
function drive(phase) {
  return new Promise(resolve => {
    const t0 = performance.now();
    let lastTrack = -1, lastHud = -1, lastStep = t0, over = false;
    track = [];
    const end = now => {
      if (over) return;
      over = true; clearInterval(guard);
      cur.gl.setMoving(false, now); cur.raf.setMoving(false, now); resolve();
    };
    // Ends the phase even if the browser stops delivering animation callbacks.
    const guard = setInterval(() => {
      const now = performance.now();
      if (run.abort) return end(now);
      if (now - lastStep > 5000) {
        cur.gl.setMoving(true, lastStep); cur.raf.setMoving(true, lastStep);
        cur.stalled = true; end(now);
      }
    }, 500);
    const step = () => {
      if (over) return;
      const now = performance.now(), t = (now - t0) / 1000;
      lastStep = now;
      if (run.abort || t >= phase.seconds) return end(now);
      const s = phase.id === 'stress' ? C.stressAt(manifest.center, t) : C.navAt(route, t);
      cur.raf.frame(now);
      cur.gl.setMoving(s.moving, now); cur.raf.setMoving(s.moving, now);
      if (s.moving) {
        camera(s);
        if (phase.scored) {
          marker.setLngLat(s.pos).setRotation(s.heading);
          if (t - lastTrack >= 0.5) {
            lastTrack = t; track.push(s.pos);
            if (track.length > 1) map.getSource('track')?.setData(fc([feat('LineString', track)]));
          }
        }
      }
      if (t - lastHud >= 1) {
        lastHud = t;
        put('hudText', `${phase.label} · ${s.label}${s.speed ? ' · ' + Math.round(s.speed * 2.237) + ' mph' : ''} · ${Math.ceil(phase.seconds - t)} s`);
      }
      run.t = Math.round(t);
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

async function runPhase(phase) {
  run.phase = phase.label; run.t = 0;
  put('hudText', phase.label + ' · loading');
  cur = { gl: new C.Frames(), raf: new C.Frames(), errors: 0, missing: 0, glyphs: 0, lost: 0, restored: true, lastError: '' };
  showBase(phase.map);
  map.getSource('track')?.setData(fc([]));
  const s0 = phase.id === 'stress' ? C.stressAt(manifest.center, 0) : C.navAt(route, 0);
  marker.getElement().style.visibility = phase.scored ? 'visible' : 'hidden';
  marker.setLngLat(s0.pos).setRotation(s0.heading);
  camera(s0);
  const w0 = performance.now();
  const settled = await idle(10000);
  const loadMs = performance.now() - w0;
  if (!run.abort) await drive(phase);
  if (cur.lost && !cur.restored) for (let i = 0; i < 50 && !cur.restored; i++) await sleep(100);
  const blank = cur.restored ? await sampleBlank() : null;
  const g = cur.gl.stats(), r = cur.raf.stats();
  const p = { id: phase.id, label: phase.label, scored: phase.scored, ...g, rafFps: r.fps, rafP95: r.p95, loadMs, settled,
    errors: cur.errors, lastError: cur.lastError, missing: cur.missing, glyphs: cur.glyphs, lost: cur.lost, restored: cur.restored, blank, stalled: !!cur.stalled };
  if (run.abort) p.issue = run.abort;
  else if (launch.hidden && run.mode === 'full') p.issue = 'Hidden during launch';
  else if (cur.missing) p.issue = cur.missing + ' map tiles missing';
  else if (!g.frames) p.issue = 'no frames recorded';
  if (phase.scored) Object.assign(p, C.score(p, run.readyMs));
  cur = null;
  return p;
}

function newRun(mode, low) {
  return { v: 14, id: Date.now(), mode, reduced: low, start: Date.now(), beat: Date.now(), end: null, ended: '',
    readyMs: launch.ready, base: launch.base || null, accel: launch.accel, dpr: devicePixelRatio, size: innerWidth + '×' + innerHeight,
    phase: '', t: 0, phases: [], loops: 0, hidden: 0, resumes: [], totals: { errors: 0, lost: 0, missing: 0, lastError: '' }, verdict: null, fatal: null };
}

async function start(mode, low) {
  if (run || !map) return;
  run = newRun(mode, low); view = 0;
  save(run);
  el('stage').classList.add('on');
  const beat = setInterval(() => { run.beat = Date.now(); save(run); }, 5000);
  try {
    if (low !== reduced) { put('hudText', 'Restarting map'); await createMap(low); }
    map.resize();
    if (mode === 'full') {
      for (const ph of C.PHASES) { const p = await runPhase(ph); run.phases.push(p); save(run); if (run.abort || p.stalled) break; }
    } else {
      while (!run.stop) {
        const ph = C.PHASES[run.loops % 2];
        const p = await runPhase(ph);
        for (const k of ['errors', 'lost', 'missing']) run.totals[k] += p[k];
        if (p.lastError) run.totals.lastError = p.lastError;
        const old = run.phases.find(x => x.id === p.id);
        if (!p.issue || !old || old.issue) run.phases = [...run.phases.filter(x => x.id !== p.id), p];
        if (!p.issue && !p.stalled) run.loops++;
        if (p.stalled) { run.abort = 'Drawing stopped'; break; }
        if (run.abort === HIDDEN) {
          while (document.hidden && !run.stop) await sleep(250);
          run.abort = '';
          const t0 = performance.now(); await idle(15000);
          run.resumes = [...run.resumes, Math.round(performance.now() - t0)].slice(-5);
        }
        save(run);
      }
    }
  } catch (e) {
    run.fatal = { kind: e.kind || 'render', msg: String(e.message).slice(0, 120) };
  }
  clearInterval(beat);
  finish(run, run.stop ? 'Stopped by user' : run.abort || 'Completed');
  run = null; cur = null;
  el('stage').classList.remove('on');
  if (!map) { try { await createMap(false); } catch (e) { fatal(e); } }
  render();
}
const HIDDEN = 'Page was hidden';
function finish(r, why) {
  r.end = r.beat = Date.now(); r.ended = why; r.verdict = C.overall(r); delete r.abort; delete r.stop; save(r);
}
function fatal(e) {
  launch.fatal = { kind: e.kind || 'render', msg: String(e.message || e).slice(0, 120) };
  destroy();
  const r = newRun('full', false); r.fatal = launch.fatal; finish(r, 'Could not start');
  view = 0;
}

// ---------- Display ----------
const NAMES = { pass: 'Pass', marginal: 'Marginal', fail: 'Fail', inconclusive: 'Inconclusive', unscored: 'Loop (not scored)' };
const KINDS = { render: 'Rendering failure', asset: 'Missing map assets', storage: 'Storage failure' };
const ms = v => v == null ? '–' : Math.round(v) + ' ms';
const sec = v => v == null ? '–' : (v / 1000).toFixed(1) + ' s';
const ago = v => v < 120000 ? Math.round(v / 1000) + ' s' : v < 7200000 ? Math.round(v / 60000) + ' min' : (v / 3600000).toFixed(1) + ' h';
const when = v => new Date(v).toLocaleString([], { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
function cell(tag, text, cls) { const c = document.createElement(tag); c.textContent = text; if (cls) c.className = cls; return c; }
function list(id, rows) { el(id).replaceChildren(...rows.map(([k, v, c]) => [cell('dt', k), cell('dd', v, c)]).flat()); }

function render() {
  const r = runs[view], busy = !map;
  for (const id of ['run', 'loop', 'reduced']) el(id).disabled = busy;
  el('older').hidden = runs.length < 2; el('erase').hidden = !runs.length;
  list('launch', [
    ['WebGL 2', launch.gl, launch.gl === 'Unavailable' ? 'fail' : ''],
    ['Hardware acceleration', launch.accel],
    ['Graphics', launch.gpu || 'Unknown'],
    ['Screen', `${innerWidth}×${innerHeight} @ ${devicePixelRatio.toFixed(2)}×`],
    ['Browser rate without map', launch.base ? launch.base.toFixed(0) + ' fps' : '–', launch.base && launch.base < C.LIMITS.fps ? 'warn' : ''],
    ['Usable map after', sec(launch.ready), launch.ready > C.LIMITS.hardReady ? 'fail' : launch.ready > C.LIMITS.ready ? 'warn' : ''],
    ['Map assets', launch.assets, launch.fatal && launch.fatal.kind !== 'render' ? 'warn' : ''],
    ['Network', 'Local assets only'],
    ['Page code', receipt, 'pass'],
  ]);
  const prev = launch.prev;
  const rows = [['Previous run', !prev ? 'None' : prev.end ? prev.ended : `Interrupted in ${prev.phase || 'startup'} at ${prev.t} s`, prev && !prev.end ? 'warn' : ''],
    ['Ended', prev ? ago(launch.opened - prev.beat) + ' before this launch' : '–']];
  if (r) {
    const looped = r.mode === 'loop';
    const sum = k => looped ? r.totals[k] : r.phases.reduce((a, p) => a + (p[k] || 0), 0);
    const lastError = looped ? r.totals.lastError : r.phases.find(p => p.lastError)?.lastError;
    if (r.fatal) rows.push([KINDS[r.fatal.kind] || 'Failure', r.fatal.msg, r.fatal.kind === 'render' ? 'fail' : 'warn']);
    rows.push(['Rendering errors', String(sum('errors')) + (sum('errors') ? ' · ' + lastError : ''), sum('errors') ? 'warn' : ''],
      ['Graphics lost', String(sum('lost')), sum('lost') ? 'warn' : ''],
      ['Missing tiles', String(sum('missing')), sum('missing') ? 'warn' : ''],
      ['Times hidden', String(r.hidden)]);
    if (r.mode === 'loop') rows.push(['Loops completed', String(r.loops)], ['Resume after hiding', r.resumes.map(sec).join(', ') || '–']);
  }
  if (storeError) rows.push(['Storage', storeError, 'warn']);
  list('faults', rows);

  put('runTitle', r ? `${view ? 'Earlier run' : 'Latest run'} · ${when(r.start)}${r.reduced ? ' · reduced resolution' : ''}` : 'Result');
  const v = r ? r.verdict || 'inconclusive' : '';
  put('verdict', r ? (NAMES[v] || v) + (r.verdict ? '' : ' (interrupted)') : 'No runs yet', v);
  put('advice', C.advice(runs));
  const ph = r ? r.phases : [];
  const table = el('table');
  if (!ph.length) return table.replaceChildren();
  const line = (k, f, cls) => { const tr = document.createElement('tr'); tr.append(cell('td', k), ...ph.map(p => cell('td', f(p), cls && cls(p)))); return tr; };
  const head = document.createElement('tr'); head.append(cell('th', ''), ...ph.map(p => cell('th', p.label)));
  table.replaceChildren(head,
    line('Verdict', p => p.scored && r.mode === 'full' ? NAMES[p.verdict] : 'Not scored', p => r.mode === 'full' ? p.verdict : ''),
    line('Reason', p => (p.scored ? p.why : p.issue) || '–'),
    line('Map fps', p => p.fps.toFixed(1)),
    line('Median frame', p => ms(p.median)),
    line('95th percentile', p => ms(p.p95)),
    line('Longest freeze', p => ms(p.max)),
    line('Browser fps', p => p.rafFps.toFixed(1)),
    line('Load before phase', p => sec(p.loadMs) + (p.settled ? '' : '+')),
    line('Blank check', p => p.blank === null ? 'Unknown' : p.blank ? 'Blank' : 'Drawn', p => p.blank ? 'fail' : ''));
}

async function boot() {
  el('setup').hidden = true; el('panel').hidden = false;
  put('title', 'Rendering test'); put('intro', 'Loading the stored sample map…');
  launch.opened = Date.now(); launch.hidden = document.hidden;
  runs = load(); launch.prev = runs[0] ? { ...runs[0] } : null;
  render();
  try {
    const ok = probe();
    launch.gl = ok ? 'Available' : 'Unavailable';
    try { await loadAssets(); launch.assets = `All ${assets.size} verified (${mib(manifest.bytes)})`; }
    catch (e) { launch.assets = e.message; throw e; }
    if (!ok) throw fail('render', 'WebGL 2 unavailable');
    await createMap(false);
    launch.ready = performance.now();
    if (await sampleBlank()) throw fail('render', 'Map was blank at startup');
    if (launch.hidden) put('notice', 'The page was hidden during launch. Reload before a scored run.', 'warn');
    put('intro', 'Start while parked. The test runs by itself and saves the result.');
    render();
    // Context for interpreting low frame rates. Not part of scoring.
    launch.base = await new Promise(res => {
      let n = 0; const t0 = performance.now();
      const f = t => { n++; if (t - t0 < 1000) requestAnimationFrame(f); else res(n * 1000 / (t - t0)); };
      requestAnimationFrame(f);
    });
  } catch (e) {
    fatal(e);
    put('intro', launch.fatal.kind === 'render' ? 'The map could not be drawn. Reload this page once to confirm.' : 'The stored test data is incomplete. This does not count against MapLibre. Prepare again online after recording this.');
  }
  render();
}

el('run').onclick = () => start('full', false);
el('loop').onclick = () => start('loop', false);
el('reduced').onclick = () => start('full', true);
el('stop').onclick = () => { if (run) { run.stop = true; run.abort = run.abort || 'Stopped by user'; } };
el('older').onclick = () => { view = (view + 1) % runs.length; render(); };
el('erase').onclick = () => { try { localStorage.removeItem(KEY); } catch {} runs = []; view = 0; render(); };
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  if (launch.ready === null) launch.hidden = true;
  if (run) { run.hidden++; run.abort = run.abort || HIDDEN; run.beat = Date.now(); save(run); }
});
addEventListener('pagehide', () => { if (run) { run.beat = Date.now(); save(run); } });

if (local) boot();
else if (field) { el('setup').hidden = true; put('title', 'Missing local page code'); put('intro', 'Record the result and check the hosting path.'); }
else el('prepare').onclick = prepare;
