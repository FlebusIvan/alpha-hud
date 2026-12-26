import { Route, hav } from './route.js';
import { Sensor } from './ble.js';
import { MapView, corridorTiles, TILEJSON } from './map.js';
import { BikeCheck, fetchWeather, headComp, windWatts, compass, BIKE, CRR, G, KSH } from './physics.js';

const VERSION = '1.24';
const $ = id => document.getElementById(id);
const stage = $('stage');
const qs = new URLSearchParams(location.search);

/* ---------------- settings ---------------- */
const DEF = { bandLo: 195, bandHi: 205, cadLo: 85, cadHi: 92, autolapKm: 5, aLat: 2.0, circ: 0, weight: 101.9, chainKm: 500,
  wk: { name: 'VO2 max', reps: 5, work: 180, rest: 180, lo: 315, hi: 330, restW: 150, smooth: 10 }, demoSpeed: 10 };
function loadJSON(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
const S = Object.assign({}, DEF, loadJSON('hud.settings', {})); S.wk = Object.assign({}, DEF.wk, S.wk || {});
const saveS = () => saveJSON('hud.settings', S);
// 1.15: three interval sessions instead of one. 'route' blocks follow the push stretches of the ride; 'timed' sets run on the clock.
const PRESETS = {
  thr: { name: 'Threshold', type: 'route', lo: 285, hi: 295, restW: 160, smooth: 10, goal: 1320, slack: 20,
    blocks: { AM: ['Netekanaal push', 'Albertkanaal push 1', 'Albertkanaal push 2', 'Albertkanaal push 5', 'Haven push'], PM: ['Haven push', 'Albertkanaal push 3', 'Albertkanaal push 4', 'Netekanaal push'] } },
  vo2: { name: 'VO2 max', type: 'timed', reps: 5, sets: 1, work: 180, rest: 180, setRest: 300, lo: 315, hi: 330, restW: 150, smooth: 10, onTap: true },
  s3015: { name: '30/15', type: 'timed', reps: 13, sets: 3, work: 30, rest: 15, setRest: 180, lo: 330, hi: 370, restW: 150, smooth: 3, onTap: false },
};
const PKEYS = ['thr', 'vo2', 's3015'];
S.wks = S.wks || { sel: 'thr' };
for (const k of PKEYS) S.wks[k] = Object.assign({}, PRESETS[k], S.wks[k] || {});
if (!S.wks.migrated) { for (const f of ['reps', 'work', 'rest', 'lo', 'hi', 'restW', 'smooth']) if (S.wk[f] != null) S.wks.vo2[f] = S.wk[f]; S.wks.migrated = 1; saveS(); }
const WK = () => S.wks[S.wks.sel] || S.wks.thr;
if (S.cadLo === 78 && S.cadHi === 82) { S.cadLo = 85; S.cadHi = 92; saveS(); }   // 1.12: new cadence default

/* ---------------- chain log ---------------- */
// distances in metres; m = total on the bike, mw = since the last wax
const newChain = name => ({ name, m: 0, mw: 0, waxed: null, log: [] });
const CH = loadJSON('hud.chains', null) || { fitted: 0, list: [newChain('Chain A'), newChain('Chain B')] };
const saveCH = () => saveJSON('hud.chains', CH);
const chainNow = () => CH.list[CH.fitted] || CH.list[0];
const chainState = c => { const f = c.mw / (S.chainKm * 1000); return f >= 1 ? 'bad' : f >= 0.8 ? 'warn' : 'good'; };
const chainWord = c => ({ good: 'Fresh enough', warn: 'Re-wax soon', bad: 'Re-wax due' })[chainState(c)];
const dayStr = ts => { const d = new Date(ts); return d.getDate() + '/' + (d.getMonth() + 1); };
let chainSaved = 0;
// credit the ride distance to the fitted chain (real rides only, never the demo)
function chainCredit(force) {
  if (demo || !ride || !ride.started) return;
  const dd = ride.dist - (ride.chainCred || 0);
  if (dd > 0) { const c = chainNow(); c.m += dd; c.mw += dd; ride.chainCred = ride.dist; }
  if (force || now() - chainSaved > 15000) { saveCH(); chainSaved = now(); }
}

/* ---------------- formatting ---------------- */
const pad = n => String(n).padStart(2, '0');
const fmtT = sec => { sec = Math.max(0, Math.round(sec)); return Math.floor(sec / 60) + ':' + pad(sec % 60); };
const fmtD = sec => { const a = Math.abs(Math.round(sec)); return (sec < 0 ? '−' : '+') + Math.floor(a / 60) + ':' + pad(a % 60); };
const clock = () => { const d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const km = m => (m / 1000).toFixed(m < 9950 ? 1 : 0);
const set = (el, txt) => { if (typeof el === 'string') el = $(el); if (el && el.textContent !== String(txt)) el.textContent = txt; };
const pstate = (p, lo, hi) => p == null ? 's-off' : p < lo ? 's-low' : p > hi ? 's-high' : 's-on';

/* ---------------- stage scaling ---------------- */
let scale = 1;
function fit() {
  scale = Math.min(innerWidth / 832, innerHeight / 384);
  stage.style.left = ((innerWidth - 832 * scale) / 2) + 'px'; stage.style.top = ((innerHeight - 384 * scale) / 2) + 'px';
  stage.style.transform = `scale(${scale})`;
  if (mapv) mapv.resize(scale);
}
// Android can leave the status-bar strip empty after a notification: re-fit several times after any size change,
// keep a light watchdog, and on the next tap during a ride ask for fullscreen again so the strip is given back
const refit = () => { fit(); setTimeout(fit, 120); setTimeout(fit, 500); setTimeout(fit, 1500); };
addEventListener('resize', refit);
addEventListener('orientationchange', refit);
document.addEventListener('fullscreenchange', refit);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refit(); });
if (window.visualViewport) visualViewport.addEventListener('resize', refit);
let fitWH = '';
setInterval(() => { const k = innerWidth + 'x' + innerHeight; if (k !== fitWH) { fitWH = k; fit(); } }, 1000);
const lostSpace = () => Math.abs(Math.max(screen.width, screen.height) - Math.max(innerWidth, innerHeight)) > 8 || Math.abs(Math.min(screen.width, screen.height) - Math.min(innerWidth, innerHeight)) > 8;
document.addEventListener('pointerdown', () => {
  if (typeof ride !== 'undefined' && ride && !ride.done && lostSpace() && document.documentElement.requestFullscreen)
    document.documentElement.requestFullscreen({ navigationUI: 'hide' }).then(refit).catch(() => {});
}, { capture: true });

/* ---------------- time base (live or demo) ---------------- */
let demo = null;                               // {data, i, speed, timer}
const now = () => demo ? demo.t : Date.now();

/* ---------------- data ---------------- */
let routes = {}, mapv = null;
const live = { p: null, pT: 0, hr: null, hrT: 0, cad: null, cadT: 0, wv: null, wT: 0, gps: null, gpsT: 0, gv: null, v: null, vsrc: 'GPS' };
const buf = [];                                 // last 30 s of 1 Hz power
let ride = null;                                // current ride (created on Start)
const ivIdle = () => ({ state: 'idle', key: null, rep: 0, el: 0, dur: 0, avgs: [], sum: 0, n: 0, blocks: [], cur: null, onSec: 0, still: 0, push: 0, confirm: 0, warned: -1, goalHit: false });
let iv = ivIdle();
let screen = 'garage';

/* ---------------- weather & wind ---------------- */
let wx = loadJSON('hud.wx', null);              // last live weather {T, p, ws, wd, gust, t, src}
const DEMO_WX = { AM: { T: 6.4, p: 1037, ws: 0.8, wd: 45, t: 0, src: 'Strava weather, 4 Dec morning' }, PM: { T: 9.0, p: 1037, ws: 1.7, wd: 90, t: 0, src: 'Strava weather, 4 Dec evening' } };
const W = () => demo ? demo.wx : wx;
const wxFresh = () => wx && Date.now() - wx.t < 3 * 3600e3;
async function refreshWeather() {
  if (demo) return;
  const g = live.gps, lat = g ? g.lat : 51.2, lon = g ? g.lon : 4.5;
  try { wx = await fetchWeather(lat, lon); saveJSON('hud.wx', wx); if (match.route) buildTrack(match.route); renderGarage(); }
  catch (e) { /* keep the last reading; offline is fine */ }
}
// travel heading in degrees: along the route when on it, else the GPS course
function travelHead() {
  const r = match.route;
  if (r && match.s != null) return ((r.headingAt(match.s) * 180 / Math.PI) % 360 + 360) % 360;
  if (live.gps && live.gps.head != null) return ((live.gps.head * 180 / Math.PI) % 360 + 360) % 360;
  return null;
}

/* ---------------- sensors ---------------- */
const sink = {
  power(w, t) { live.p = w; live.pT = now(); },
  hr(b) { live.hr = b; live.hrT = now(); },
  cadence(c) { live.cad = c; live.cadT = now(); },
  wheel(revs, dt) {
    const circ = (S.circ || 2105) / 1000;
    live.wv = dt > 0 ? revs * circ / dt : 0; live.wT = now();
    calib.pend += revs;
  },
  status() { renderSensors(); },
};
const sensors = { power: new Sensor('power', sink), hr: new Sensor('hr', sink), speed: new Sensor('speed', sink) };
const calib = { revs: 0, dist: 0, pend: 0 };  // wheel circumference auto calibration against GPS (only clean stretches count; slow bits are skipped, not reset)

/* ---------------- GPS ---------------- */
let watchId = null, lastFix = null;
function startGPS() {
  if (watchId != null || !navigator.geolocation) return;
  watchId = navigator.geolocation.watchPosition(p => {
    const c = p.coords;
    onPos(c.latitude, c.longitude, c.accuracy, c.speed, c.heading, now());
  }, e => { if (e.code === 1) toast('Location is blocked · allow it in Chrome', 'err'); }, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
}

function onPos(lat, lon, acc, spd, head, t) {
  const prev = lastFix;
  lastFix = { lat, lon, acc: acc || 5, t, head: null };
  if (prev) {
    const d = hav(prev.lat, prev.lon, lat, lon), dt = (t - prev.t) / 1000;
    if (spd == null || isNaN(spd)) spd = dt > 0 ? d / dt : 0;
    if (d > 2) lastFix.head = Math.atan2((lon - prev.lon) * Math.cos(lat * Math.PI / 180), lat - prev.lat);
    else lastFix.head = prev.head;
    if (ride && ride.started && (acc || 5) < 30 && d < 200) ride.dist += d;
    if ((acc || 5) < 15 && spd > 5.5 && d < 200 && live.wv != null && now() - live.wT < 2000) { calib.dist += d; calib.revs += calib.pend; }
    calib.pend = 0;
  }
  if (head != null && !isNaN(head) && spd > 2) lastFix.head = head * Math.PI / 180;
  live.gps = lastFix; live.gpsT = t; live.gv = spd || 0;
  if (mapv) mapv.pushTrail(lat, lon);
  matchRoute(lat, lon, t);
  if (!gpsSeen) { gpsSeen = true; renderGarage(); if (!demo && !wxFresh()) refreshWeather(); }
}
let gpsSeen = false;

/* ---------------- own routes from GPX files ----------------
   kept on this phone; resampled to a point every 10 m like the commute, cut into 5-km laps, no record until you have ridden it once */
const NO_BEST = 99999, noBest = t => t == null || t >= NO_BEST;
const MAX_GPX = 12;
function parseGpx(text) {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('This is not a readable GPX file');
  const get = tag => [...doc.getElementsByTagNameNS('*', tag)];
  let raw = get('trkpt'); if (raw.length < 2) raw = get('rtept');
  const P = raw.map(e => [parseFloat(e.getAttribute('lat')), parseFloat(e.getAttribute('lon'))]).filter(p => Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180);
  if (P.length < 2) throw new Error('No route found in this file');
  const nameEl = get('name').find(e => e.textContent.trim());
  const pts = [P[0]]; let left = 10, tot = 0;                       // distance to the next 10-m point
  for (let i = 1; i < P.length; i++) {
    const [a, b] = P[i - 1], [c, d] = P[i], L = hav(a, b, c, d); tot += L; if (tot > 400e3) throw new Error('Route is longer than 400 km');
    let x = left; while (x <= L) { const f = x / L; pts.push([a + (c - a) * f, b + (d - b) * f]); x += 10; } left = x - L;
  }
  if (pts.length < 30) throw new Error('Route is shorter than 300 m');
  return { name: nameEl ? nameEl.textContent.trim() : '', pts: pts.map(q => [+q[0].toFixed(6), +q[1].toFixed(6)]) };
}
function gpxRoute(g) {
  const total = (g.pts.length - 1) * 10, n = Math.max(1, Math.round(total / 5000)), sections = [];
  for (let k = 0; k < n; k++) {
    const s0 = Math.round(total * k / n / 10) * 10, s1 = k === n - 1 ? total : Math.round(total * (k + 1) / n / 10) * 10;
    sections.push({ name: `Km ${Math.round(s0 / 1000)}–${Math.round(s1 / 1000)}`, kind: 'easy', s0, s1, best: NO_BEST, profile: [0, 0] });
  }
  const r = new Route(g.id, { pts: g.pts, total, sections, record: { time: NO_BEST, profile: [0, 0] }, from: 'Start', to: 'Finish', label: g.name }, g.pts[0][0]);
  r.gpx = true; r.stops = []; return r;
}
const gpxList = () => loadJSON('hud.gpx', []);
function storeGpx(list) { try { localStorage.setItem('hud.gpx', JSON.stringify(list)); return true; } catch (e) { return false; } }
function loadGpxRoutes() { for (const g of gpxList()) { try { routes[g.id] = gpxRoute(g); } catch (e) {} } }
function dropRoute() { match.route = null; match.s = null; match.i = -1; match.li = -1; match.off = 0; renderGarage(); }
async function importGpx(file) {
  const g = parseGpx(await file.text()), list = gpxList();
  if (list.length >= MAX_GPX) throw new Error(`You have ${MAX_GPX} routes · delete one first`);
  g.name = (g.name || file.name.replace(/\.gpx$/i, '').replace(/^[0-9a-f]{8}-/, '').replace(/_/g, ' ')).trim().slice(0, 40) || 'My route';
  g.id = 'GPX_' + Date.now(); const r = gpxRoute(g);
  if (!storeGpx([...list, g])) throw new Error('No storage left on this phone · delete a route first');
  routes[g.id] = r;
  if (!ride || !ride.started || ride.done) { S.routeSel = g.id; saveS(); if (match.route) dropRoute(); }
  return r;
}
function deleteGpx(id) {
  storeGpx(gpxList().filter(g => g.id !== id)); if (match.route === routes[id]) dropRoute();
  delete routes[id]; const all = loadJSON('hud.bests', {}); delete all[id]; saveJSON('hud.bests', all);
  if (S.routeSel === id) S.routeSel = 'auto'; saveS();
}
// position on an own route: these can loop or go out and back over the same road, so look close by first, then ahead, never just "nearest"
function projectOwn(r, lat, lon) {
  const on = ride && ride.started && !ride.done, li = match.li ?? -1; let p;
  if (!on) { p = r.project(lat, lon, 0, 0, 40); return p.d < 60 ? p : null; }                 // before the start: only the start counts, also on a loop
  if (match.i >= 0) {
    p = r.project(lat, lon, match.i, 1, 8); if (p.d < 20) return p;                          // mostly forward: at a turnaround both directions are equally near
    p = r.project(lat, lon, match.i, 6, 25); if (p.d < 25) return p;
    p = r.project(lat, lon, match.i, 15, 90); if (p.d < 60) return p;
  }
  if (li >= 0) { p = r.project(lat, lon, li, 30, 600); if (p.d < 40) return p; p = r.project(lat, lon, li, 30, r.n); if (p.d < 40) return p; }
  else { p = r.project(lat, lon, 0, 0, Math.floor(r.n / 2)); if (p.d < 40) return p; }         // joining late: first half first
  p = r.project(lat, lon, -1); return p.d < 40 && p.s < r.total - 500 ? p : null;             // never jump straight to the finish
}

/* ---------------- route matching ---------------- */
const match = { route: null, s: null, i: -1, off: 0, sT: 0, sPrev: null, sPrevT: 0 };
function matchRoute(lat, lon, t) {
  const r = match.route;
  if (r && r.gpx) {
    const p = projectOwn(r, lat, lon);
    if (p) { match.s = p.s; match.i = match.li = p.i; match.sT = t; match.off = 0; match.d = p.d; return; }
    if (++match.off >= 8) { match.s = null; match.i = -1; }
    return;
  }
  if (r) {
    if (match.i >= 0) {
      const p = r.project(lat, lon, match.i);
      if (p.d < 60 && p.s > match.s - 150) { match.s = p.s; match.i = p.i; match.sT = t; match.off = 0; match.d = p.d; return; }
    }
    const g = r.project(lat, lon, -1);
    if (g.d < 40 && (!ride || !ride.started || match.s == null || g.s > match.s - 300)) { match.s = g.s; match.i = g.i; match.sT = t; match.off = 0; match.d = g.d; return; }
    if (++match.off >= 8) { match.s = null; match.i = -1; }
    if (ride && ride.started) return;
  }
  // choose a route: near its start, else by heading, else by time of day
  let best = null;
  const cands = S.routeSel && S.routeSel !== 'auto' && routes[S.routeSel] ? [S.routeSel] : ['AM', 'PM'];   // a picked route overrides the commute auto-match
  for (const dir of cands) {
    const r = routes[dir]; if (!r) continue;
    if (r.gpx) { const p = projectOwn(r, lat, lon); if (p) { match.li = p.i; best = { dir, p, score: 0 }; } continue; }
    const p = r.project(lat, lon, -1); if (p.d > 50) continue;
    let score = p.s;                               // prefer being near a route's start
    if (lastFix && lastFix.head != null && live.gv > 2) {
      let dh = Math.abs(((r.headingAt(p.s) - lastFix.head) * 180 / Math.PI) % 360); if (dh > 180) dh = 360 - dh;
      score = dh < 60 ? -1e6 + p.s : 1e6;
    } else if (p.s > 400) score = !r.commute ? 1e5 : (new Date().getHours() < 12) === (dir === 'AM') ? 1e5 : 2e5;
    if (!best || score < best.score) best = { dir, p, score };
  }
  if (best && (best.score < 1e6)) setRoute(routes[best.dir], best.p, t);
}
function setRoute(r, p, t) {
  if (match.route !== r) { match.route = r; buildTrack(r); mapv && mapv.setRoute(r); renderGarage(); }
  match.s = p.s; match.i = p.i; match.sT = t; match.off = 0;
}


/* ---------------- known stops on the commute: where you stopped or slowed on 7 of 7 recent rides each way ---------------- */
const STOPS = {
  AM: [[10530, 'Crossing', 'x'], [28970, 'Lock gate · ease off', 'lock'], [30230, 'Traffic light', 'light'], [30500, 'Traffic light', 'light'], [31630, 'Traffic light', 'light'], [32090, 'Traffic light', 'light'], [37880, 'Traffic light', 'light']],
  PM: [[880, 'Traffic light', 'light'], [6690, 'Traffic light', 'light'], [7110, 'Traffic light', 'light'], [8280, 'Traffic light', 'light'], [8520, 'Traffic light', 'light'], [9810, 'Lock gate · ease off', 'lock'], [28270, 'Crossing', 'x']],
};
function nextStop(r, s, within) { const L = r && r.stops || []; for (const p of L) if (p.s >= s - 5 && p.s - s <= within) return p; return null; }

/* ---------------- coast to a stop: where to stop pedalling and roll up to the light ---------------- */
if (S.coastV == null) S.coastV = 15;                // km/h you want to arrive at, then brake lightly
const CDA_COAST = 0.083, COAST_FUDGE = 1.2;         // best-bike CdA; real roll-outs on your rides slow ~20 % faster than the bare model
function coastDist(v0, vEnd, headwind) {
  const M = S.weight + BIKE, k = 0.5 * 1.25 * CDA_COAST / M; let v = v0, x = 0;
  for (let i = 0; i < 4000 && v > vEnd; i++) { const va = v + headwind; const a = COAST_FUDGE * (CRR * G + k * va * Math.abs(va)); v -= a * 0.25; x += Math.max(v, 0) * 0.25; }
  return x;
}
/* ---------------- ride ---------------- */
function newRide() {
  ride = { started: false, t0: null, sStart: null, dist: 0, laps: [], secs: [], pwSum: 0, pwN: 0, hrSum: 0, hrN: 0, still: 0, done: false, bike: null, windSum: 0, windN: 0 };
}
function startRide(t) {
  ride.started = true; ride.t0 = t; ride.sStart = match.s;
  if (!demo) recStart(t);
  openLap(t, match.s);
}
function openLap(t, s) {
  const r = match.route;
  let lap;
  if (r && s != null) {
    const k = r.sectionAt(s), sec = r.sections[k];
    const into = Math.max(0, s - sec.s0);
    lap = { k, name: sec.name, kind: sec.kind, s0: sec.s0, s1: sec.s1, tStart: t, sStart: s, partial: into > 400, off: into > 0 ? r.bestLapAt(k, into) : 0, best: sec.best };
  } else lap = { k: null, name: 'Free ride', tStart: t, distStart: ride.dist, partial: true };
  lap.pw = 0; lap.n = 0; lap.hr = 0; lap.hn = 0; lap.no = ride.laps.length + 1; lap.distStart = ride.dist;
  ride.laps.push(lap); return lap;
}
function closeLap(t, sEnd) {
  const lap = ride.laps[ride.laps.length - 1]; if (!lap || lap.tEnd) return;
  lap.tEnd = t; lap.time = (t - lap.tStart) / 1000; lap.dist = ride.dist - lap.distStart;
  if (lap.k != null && sEnd != null) lap.dist = sEnd - lap.sStart;
  lap.avgW = lap.n ? Math.round(lap.pw / lap.n) : null;
  const r = match.route;
  if (lap.k != null && !lap.partial && r) {
    if (noBest(r.sections[lap.k].best)) { if (!demo) saveBestLap(r, lap); }   // first time on an own route: nothing to compare with
    else {
      lap.delta = lap.time + (lap.off || 0) - r.sections[lap.k].best;
      if (lap.delta < 0) { if (!demo) saveBestLap(r, lap); lap.newBest = true; }
    }
  }
  const cmp = screen !== 'scr-map';   // the map screen keeps best-lap comparisons out of sight
  if (!lap.final) toast(`${lap.name} ${fmtT(lap.time)}${cmp && lap.delta != null ? ' · ' + fmtD(lap.delta) : ''}${lap.avgW != null ? ' · ' + lap.avgW + ' W' : ''}${cmp && lap.newBest ? ' · best lap!' : ''}`, cmp && (lap.newBest || (lap.delta != null && lap.delta < 0)) ? 'ok' : '');
}
let lastManual = -1e12;
function manualLap() {
  if (!ride || !ride.started || ride.done) { toast('Laps start once you are rolling'); return; }
  if (Date.now() - lastManual < 3000) return; lastManual = Date.now();   // ignore a double tap
  const t = now();
  const cur = ride.laps[ride.laps.length - 1], s = match.route && match.s != null ? match.s : null;
  if (cur && cur.k != null) cur.partial = true;   // a canal section cut short is never a best lap
  closeLap(t, s); openLap(t, s);
}
function finishRide(auto) {
  if (!ride || !ride.started || ride.done) return;
  const t = now(); const last = ride.laps[ride.laps.length - 1]; if (last) last.final = true;
  if (last && last.k != null && (match.s == null || match.s < last.s1 - 150)) last.partial = true;   // finished mid-section: not a best lap
  closeLap(t, match.s); ride.done = true; ride.tEnd = t;
  if (ivOn()) ivFinish(true);
  if (ftpOn()) ftpEnd(true);
  const r = match.route; ride.total = (t - ride.t0) / 1000;
  if (r && ride.sStart != null && ride.sStart < 400 && match.s != null && match.s > r.total - 150) {
    if (noBest(r.record.time)) { ride.full = ride.firstRec = true; if (!demo) saveRecord(r); }
    else { ride.full = true; ride.recDelta = ride.total + r.recordAt(ride.sStart) - r.record.time;
    if (ride.recDelta < 0) { if (!demo) saveRecord(r); ride.newRecord = true; } }
  }
  chainCredit(true);
  if (REC.id) recFinish();
  if (S.routeSel && S.routeSel !== 'auto') { S.routeSel = 'auto'; saveS(); if (r && r.gpx) match.li = -1; }   // a picked route is for one ride; next ride matches the commute again
  showSummary();
  const c = chainNow();
  if (!demo && chainState(c) !== 'good') setTimeout(() => toast(`${c.name}: ${Math.round(c.mw / 1000)} km since wax · ${chainWord(c).toLowerCase()}`, chainState(c) === 'bad' ? 'err' : ''), 1500);
}
// profile of time vs distance from the per-second samples, for new bests
function profileFrom(s0, s1, tStart) {
  const out = [], X = ride.secs; let j = 0;
  for (let s = s0; s <= s1 + 0.1; s += 10) {
    while (j < X.length - 1 && !(X[j].s != null && X[j + 1].s != null && X[j + 1].s >= s)) j++;
    const a = X[j], b = X[j + 1] || a;
    if (!a || a.s == null || b.s == null) { out.push(out.length ? out[out.length - 1] : 0); continue; }
    const f = b.s > a.s ? Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s))) : 0;
    out.push(Math.round(((a.t + (b.t - a.t) * f) - tStart) / 100) / 10);
  }
  return out;
}
function saveBestLap(r, lap) {
  const prof = profileFrom(lap.s0, lap.s1, lap.tStart); prof[prof.length - 1] = Math.round(lap.time * 10) / 10;
  const sec = r.sections[lap.k]; sec.best = lap.time; sec.profile = prof;
  const all = loadJSON('hud.bests', {}); all[r.dir] = all[r.dir] || { sections: {} };
  all[r.dir].sections[sec.s0 + '-' + sec.s1] = { best: lap.time, profile: prof }; saveJSON('hud.bests', all);
}
function saveRecord(r) {
  const prof = profileFrom(0, r.total, ride.t0); prof[prof.length - 1] = Math.round(ride.total);
  r.record = { time: ride.total, profile: prof };
  const all = loadJSON('hud.bests', {}); all[r.dir] = all[r.dir] || { sections: {} }; all[r.dir].record = r.record; saveJSON('hud.bests', all);
}
function applySavedBests() {
  const all = loadJSON('hud.bests', {});
  for (const dir in all) { const r = routes[dir]; if (!r) continue;
    for (const sec of r.sections) { const v = (all[dir].sections || {})[sec.s0 + '-' + sec.s1]; if (v && v.best < sec.best) Object.assign(sec, v); }
    if (all[dir].record && all[dir].record.time < r.record.time) r.record = all[dir].record; }
}

/* ---------------- 1 Hz engine ---------------- */
function second() {
  const t = now();
  // power & sensors freshness
  const pFresh = live.p != null && t - live.pT < 3000;
  const p1 = live.p == null ? null : pFresh ? live.p : 0;
  if (live.cad != null && t - live.cadT > 3500) live.cad = 0;
  if (live.wv != null && t - live.wT > 3000) live.wv = 0;
  if (p1 != null) { buf.push(p1); if (buf.length > 30) buf.shift(); }
  // speed source
  const wheelOk = sensors.speed.state === 'on' && live.wv != null && S.circ > 0;   // until the wheel size is known, GPS stays the speed source
  if (demo) { live.v = demo.v; live.vsrc = 'demo'; }
  else if (wheelOk) { live.v = live.wv; live.vsrc = 'wheel'; }
  else { live.v = live.gps && t - live.gpsT < 5000 ? live.gv : (live.gps ? 0 : null); live.vsrc = 'GPS'; }
  // wheel calibration: first value after 800 m of clean GPS + wheel data, then refined every 1.5 km; a jump over 10 % means the sensor moved wheels
  if (calib.dist > (S.circ ? 1500 : 800) && calib.revs > 0) { const c = calib.dist / calib.revs * 1000;
    if (c > 1200 && c < 2400) { const first = !S.circ; S.circ = !S.circ || Math.abs(c - S.circ) / S.circ > 0.1 ? Math.round(c) : Math.round(S.circ * 0.7 + c * 0.3); saveS(); if (first) toast('Wheel size learned · ' + S.circ + ' mm · speed now from the sensor', 'ok'); }
    calib.dist = calib.revs = 0; }
  if (!ride) return;
  const v = live.v || 0;
  if (!ride.started && !ride.done && v > 1.7) startRide(t);
  if (!ride.started || ride.done) return;
  chainCredit(false);
  const s = match.route ? match.s : null;
  if (!demo && REC.id) recRow(t, s, p1);
  ride.secs.push({ t, s });
  if (ride.secs.length > 8000) ride.secs.shift();
  if (p1 != null) { ride.pwSum += p1; ride.pwN++; }
  if (live.hr != null && t - live.hrT < 5000) { ride.hrSum += live.hr; ride.hrN++; }
  // live bike check (same method as the ride reports) and wind along the way
  const hdeg = travelHead();
  if (match.route && match.route.commute && !ride.bike) ride.bike = new BikeCheck(match.route.dir, W(), S.weight + BIKE);
  if (ride.bike) { ride.bike.wx = W(); ride.bike.M = S.weight + BIKE; ride.bike.push(t, live.v, p1, match.s != null ? hdeg : null); }
  if (W() && hdeg != null && v > 3) { ride.windSum += headComp(W(), hdeg); ride.windN++; }
  let lap = ride.laps[ride.laps.length - 1];
  // section laps
  if (match.route && s != null) {
    if (lap.k == null) { closeLap(t, s); lap = openLap(t, s); }
    while (lap.k != null && s >= lap.s1 && lap.k < match.route.sections.length - 1) {
      // interpolate the crossing time between the previous and this sample
      const prev = ride.secs[ride.secs.length - 2]; let tc = t;
      if (prev && prev.s != null && s > prev.s) tc = prev.t + (t - prev.t) * Math.max(0, Math.min(1, (lap.s1 - prev.s) / (s - prev.s)));
      const k = lap.k + 1; closeLap(tc, lap.s1);
      const sec = match.route.sections[k];
      lap = { k, name: sec.name, kind: sec.kind, s0: sec.s0, s1: sec.s1, tStart: tc, sStart: sec.s0, partial: false, best: sec.best, pw: 0, n: 0, hr: 0, hn: 0, no: ride.laps.length + 1, distStart: ride.dist };
      ride.laps.push(lap);
    }
    // arrival
    if (s > match.route.total - 90 && v < 1.0) { if (++ride.still >= 8) finishRide(true); } else ride.still = 0;
  } else if (!match.route || s == null) {
    if (lap.k != null && match.off >= 30) { closeLap(t, null); lap = openLap(t, null); }
    if (lap.k == null && S.autolapKm > 0 && ride.dist - lap.distStart >= S.autolapKm * 1000) { closeLap(t, null); lap = openLap(t, null); }
  }
  if (p1 != null) { lap.pw += p1; lap.n++; }
  if (live.hr != null) { lap.hr += live.hr; lap.hn++; }
  // intervals
  ivTick(t, p1);
  ftpTick(t, p1);
}

/* ---------------- intervals: timed sets and route blocks ----------------
   timed (VO2 max, 30/15): lead -> work -> rest -> (hold: waits until you push or tap) -> work ... -> done; a tap pauses a rep, a stop pauses it by itself
   route (threshold): armed -> work (a block) -> armed ...; blocks start and end on the ticked push stretches of the ride,
   a tap starts a free block anywhere (it joins a ticked stretch that begins while it runs), only seconds near the target count towards the goal */
const avgArr = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
const ivOn = () => iv.state !== 'idle' && iv.state !== 'done';
const ivWork = () => iv.state === 'work';
const P_ = () => S.wks[iv.key] || WK();                    // preset of the running session
const isRoute = () => P_().type === 'route';
const ivTotal = () => { const w = P_(); return w.reps * (w.sets || 1); };
function ivPlan(r, w = P_()) {                            // ticked blocks on this route, in route order
  if (w.type !== 'route' || !r) return [];
  const names = (w.blocks || {})[r.dir] || [];
  return r.sections.map((sec, k) => ({ sec, k })).filter(x => x.sec.kind === 'push' && names.includes(x.sec.name));
}
const ivDone = k => iv.blocks.some(b => b.k === k) || (iv.cur && iv.cur.k === k);
function ivNext(r, s) { return s == null ? null : ivPlan(r).find(x => !ivDone(x.k) && s < x.sec.s1 - 200) || null; }
function ivStart(key) {
  if (ivOn()) return;
  if (key && S.wks[key]) { S.wks.sel = key; saveS(); }
  const w = WK(); iv = ivIdle(); iv.key = S.wks.sel;
  if (w.type === 'route') {
    iv.state = 'armed'; const n = ivPlan(match.route).length;
    toast(n ? `${w.name} on · ${n} blocks on this route · tap for a block anywhere` : `${w.name} on · tap to start a block`, 'ok');
  } else { iv.state = 'lead'; iv.dur = 5; toast(`${w.name} starts in 5 s`, 'ok'); }
  render(true);
}
function ivFinish(quiet) {                                // end of the session, results stay on screen
  if (iv.cur) ivEndBlock(now(), true);
  if (!iv.key) { iv = ivIdle(); return; }
  const st = ivStats(); iv.state = st.n ? 'done' : 'idle'; if (!st.n) iv = ivIdle();
  if (!quiet && st.n) toast(isRoute() ? `Session done · ${fmtT(st.on)} at threshold · ${st.avg} W` : `Set done · ${st.n} reps · ${st.avg} W`, 'ok');
  render(true);
}
function ivReset() { iv = ivIdle(); render(true); }
function ivStats() {
  if (isRoute()) {
    const bs = iv.blocks.filter(b => !b.skipped).concat(iv.cur ? [iv.cur] : []);
    const sec = bs.reduce((a, b) => a + b.el, 0), sum = bs.reduce((a, b) => a + b.sum, 0), n = bs.reduce((a, b) => a + b.n, 0), inb = bs.reduce((a, b) => a + b.inb, 0);
    return { n: bs.length, sec, on: iv.onSec, avg: n ? Math.round(sum / n) : null, inb: sec ? Math.round(inb / sec * 100) : null };
  }
  return { n: iv.avgs.length, avg: iv.avgs.length ? Math.round(avgArr(iv.avgs)) : null };
}
function ivTick(t, p) {
  if (!ivOn() || !iv.key) return;
  const v = live.v || 0;
  if (isRoute()) ivRouteTick(t, p, v); else ivTimedTick(t, p, v);
}
function ivTimedTick(t, p, v) {
  const w = P_();
  if (iv.state === 'paused') {   // a stop pauses by itself and goes on once you roll and push again; a tapped pause waits for a tap
    if (iv.autoP && v > 4 && p != null && p > w.lo - 60) { if (++iv.push >= 2) { iv.state = 'work'; iv.push = 0; iv.autoP = false; toast('Going on · rep ' + iv.rep, 'ok'); } } else iv.push = 0;
    return;
  }
  if (iv.state === 'hold') {     // recovery is over: go when it is safe; pushing starts the rep by itself
    iv.el++;
    if (p != null && p >= w.lo - 20) { if (++iv.push >= 3) ivNextRep(3); } else iv.push = 0;
    return;
  }
  if (iv.state === 'work') {
    if (v < 1.5) { if (++iv.still >= 3) { iv.state = 'paused'; iv.autoP = true; iv.still = 0; toast('Paused · you stopped'); return; } } else iv.still = 0;
    if (p != null) { iv.sum += p; iv.n++; }
  }
  if (++iv.el < iv.dur) return;
  if (iv.state === 'lead') ivNextRep(0);
  else if (iv.state === 'work') {
    const a = iv.n ? Math.round(iv.sum / iv.n) : 0; iv.avgs.push(a);
    if (iv.rep >= ivTotal()) { ivFinish(); return; }
    const setEnd = iv.rep % w.reps === 0; iv.state = 'rest'; iv.el = 0; iv.dur = setEnd ? w.setRest : w.rest;
    if (w.work >= 60) toast(`Rep ${iv.rep} · ${a} W · recover`, 'ok');
    else if (setEnd) toast(`Set ${iv.rep / w.reps} done · ${Math.round(avgArr(iv.avgs.slice(-w.reps)))} W · recover`, 'ok');
  } else if (iv.state === 'rest') {
    const setEnd = iv.rep % w.reps === 0;
    if (w.onTap || (setEnd && w.sets > 1)) { iv.state = 'hold'; iv.el = 0; iv.push = 0; toast(`Ready for ${setEnd ? 'the next set' : 'rep ' + (iv.rep + 1)} · go when it is safe`, 'ok'); }
    else ivNextRep(0);
  }
}
function ivNextRep(head) {
  iv.rep++; iv.state = 'work'; iv.el = head || 0; iv.dur = P_().work; iv.sum = iv.n = 0; iv.still = iv.push = 0;
  const w = P_(); if (w.work >= 60 || (iv.rep - 1) % w.reps === 0) toast(`Go · rep ${iv.rep} · ${w.lo}–${w.hi} W`, 'ok');
}
function ivRouteTick(t, p, v) {
  const w = P_(), r = match.route, s = match.s;
  if (iv.state === 'armed') {
    const nx = r ? ivNext(r, s) : null;
    if (nx) {
      if (s >= nx.sec.s0) ivStartBlock(t, nx, false);
      else if (nx.sec.s0 - s < 300 && iv.warned !== nx.k) { iv.warned = nx.k; toast(`Block in ${Math.max(50, Math.round((nx.sec.s0 - s) / 50) * 50)} m · ${nx.sec.name} · ${w.lo}–${w.hi} W`, 'ok'); }
    }
    return;
  }
  const b = iv.cur; if (!b) { iv.state = 'armed'; return; }
  // a ticked stretch that begins while a free block runs joins it, and ends it at its own end
  if (b.k == null && r && s != null) { const x = ivPlan(r).find(x => !ivDone(x.k) && s >= x.sec.s0 && s < x.sec.s1); if (x) { b.k = x.k; b.name = x.sec.name; b.s1 = x.sec.s1; } }
  const p10 = avg(w.smooth || 10);
  if (v < 1.5) b.stopped++;
  else {
    b.el++; if (s != null) b.sNow = s;
    if (p != null) { b.sum += p; b.n++; b.pw.push(p); }
    if (p10 != null && p10 >= w.lo - w.slack) { b.on++; iv.onSec++; }
    if (p10 != null && p10 >= w.lo && p10 <= w.hi) b.inb++;
  }
  if (!iv.goalHit && iv.onSec >= w.goal) { iv.goalHit = true; toast(`Goal reached · ${fmtT(iv.onSec)} at threshold · well done`, 'ok'); }
  // a ticked stretch you did not ride hard (traffic, an easy day) drops out quietly after 45 s
  if (!b.manual && b.el >= 45 && b.n && b.sum / b.n < w.lo - 80) { iv.onSec -= b.on; ivEndBlock(t, true, true); toast(`${b.name} skipped · easy riding`); return; }
  if (b.s1 != null && s != null && s >= b.s1) ivEndBlock(t);
}
function ivStartBlock(t, x, manual) {
  const w = P_();
  iv.cur = { no: iv.blocks.filter(b => !b.skipped).length + 1, k: x ? x.k : null, name: x ? x.sec.name : 'Free block', s0: match.s, sNow: match.s, s1: x ? x.sec.s1 : null,
    manual: !!manual, tStart: t, el: 0, stopped: 0, sum: 0, n: 0, on: 0, inb: 0, pw: [] };
  iv.state = 'work'; iv.confirm = 0;
  toast(`Go · block ${iv.cur.no}${x ? ' · ' + x.sec.name : ''} · ${w.lo}–${w.hi} W`, 'ok');
}
function ivEndBlock(t, quiet, skipped) {
  const b = iv.cur; if (!b) return; iv.cur = null; iv.state = 'armed'; iv.confirm = 0;
  b.avg = b.n ? Math.round(b.sum / b.n) : null;
  const h = Math.floor(b.pw.length / 2), a1 = avgArr(b.pw.slice(0, h)), a2 = avgArr(b.pw.slice(h));
  b.h1 = Math.round(a1); b.h2 = Math.round(a2);
  b.pace = b.pw.length < 90 ? null : a2 < a1 * 0.97 ? 'faded' : a2 > a1 * 1.03 ? 'built' : 'even';
  b.pw = null; b.skipped = !!skipped || b.el < 20;
  if (b.skipped && b.el < 20) iv.onSec -= b.on;
  iv.blocks.push(b);
  if (quiet || b.skipped) return;
  const w = P_(), q = b.avg < w.lo - 5 ? '' : b.avg > w.hi + 5 ? 'err' : 'ok';
  toast(`Block ${b.no} · ${fmtT(b.el)} · ${b.avg} W${b.pace === 'faded' ? ` · faded ${b.h1}→${b.h2}, start calmer` : b.pace === 'even' ? ' · evenly paced' : b.pace === 'built' ? ' · built up' : ''}`, q);
}
function ivTap() {
  if (iv.state === 'done') { ivReset(); return; }
  if (!ivOn()) { ivStart(); return; }
  const t = now();
  if (isRoute()) {
    if (iv.state === 'armed') { const r = match.route, s = match.s; const x = r && s != null ? ivPlan(r).find(x => !ivDone(x.k) && s >= x.sec.s0 - 5 && s < x.sec.s1) : null; ivStartBlock(t, x || null, true); }
    else if (iv.cur) {
      if (iv.cur.k == null || Date.now() - iv.confirm < 3500) ivEndBlock(t);
      else { iv.confirm = Date.now(); toast('Tap again to end this block'); }
    }
  } else {
    if (iv.state === 'work') { iv.state = 'paused'; iv.autoP = false; toast('Paused · tap to go on'); }
    else if (iv.state === 'paused') { iv.state = 'work'; iv.autoP = false; toast('Going on · rep ' + iv.rep, 'ok'); }
    else if (iv.state === 'rest' || iv.state === 'hold' || iv.state === 'lead') ivNextRep(0);
  }
  render(true);
}
// the power band that counts right now: the interval target during a block or rep, else the commute band
function bandNow() { if (ftpOn()) { const b = ftpBand(ftpPhase(ftp.el)); return { lo: b.lo, hi: b.hi, sm: ftpWin(), iv: true }; } if (ivWork()) { const w = P_(); return { lo: w.lo, hi: w.hi, sm: Math.max(1, Math.min(30, w.smooth || 10)), iv: true }; } return { lo: S.bandLo, hi: S.bandHi, sm: 30, iv: false }; }
// one estimate of the time left in a route block: distance left over the speed of this block so far
function blockLeft(b) {
  const s = match.s; if (!b || b.s1 == null || s == null) return null;
  const dLeft = Math.max(0, b.s1 - s), ran = b.sNow != null && b.s0 != null ? b.sNow - b.s0 : 0;
  const vb = b.el > 20 && ran > 100 ? ran / b.el : Math.max(live.v || 0, 8);
  return { d: dLeft, t: dLeft / vb, f: b.s0 != null && b.s1 > b.s0 ? Math.min(1, Math.max(0, (s - b.s0) / (b.s1 - b.s0))) : 0 };
}
const ivCode = () => !iv.key ? '' : iv.state === 'armed' ? 'A' : iv.state === 'work' ? (isRoute() ? 'B' + (iv.cur ? iv.cur.no : '') : 'W' + iv.rep) : iv.state === 'rest' ? 'R' + iv.rep : iv.state === 'hold' ? 'H' : iv.state === 'paused' ? 'P' : iv.state === 'lead' ? 'L' : iv.state === 'done' ? 'D' : '';


/* ---------------- beeps ----------------
   sharp 3 kHz tones at full level (phone media volume decides the rest); any sound failure is swallowed so it can never touch the ride */
if (S.beep == null) S.beep = 1;
let actx = null; const beepLog = [];
function audioOn() { try { if (!actx) { const A = window.AudioContext || window.webkitAudioContext; if (!A) return null; actx = new A(); } if (actx.state !== 'running') actx.resume().catch(() => {}); return actx; } catch (e) { return null; } }
document.addEventListener('pointerdown', () => { if (S.beep) audioOn(); }, { capture: true });   // Chrome only allows sound after a touch
document.addEventListener('visibilitychange', () => { if (!document.hidden && actx && S.beep) audioOn(); });
const BEEPS = { phase: [[3000, .28]], check: [[3000, .2], [3000, .2]], last: [[3000, .15], [3000, .15], [3000, .15]], done: [[3000, 1.3]], pause: [[2200, .35]], go: [[2600, .14], [3300, .3]] };
function beep(kind, force) {
  if (!S.beep && !force) return;
  beepLog.push(kind);
  try {
    const a = audioOn(); if (!a) return;
    const play = () => { let t = a.currentTime + 0.03;
      for (const [f, d] of BEEPS[kind]) {
        const o = a.createOscillator(), g = a.createGain(); o.type = 'square'; o.frequency.value = f;
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(1, t + 0.006); g.gain.setValueAtTime(1, t + d - 0.01); g.gain.linearRampToValueAtTime(0, t + d);
        o.connect(g); g.connect(a.destination); o.start(t); o.stop(t + d + 0.02); t += d + 0.12;
      } };
    if (a.state === 'running') play(); else a.resume().then(play).catch(() => {});
  } catch (e) { /* no sound, ride goes on */ }
}

/* ---------------- FTP test: 20 minutes, paced in phases ----------------
   The screen works only in watts: a target average for the 20 minutes, with each phase as a band around it. No FTP is shown;
   that is worked out afterwards from the ride file, so it cannot steer the effort.
   A checkpoint at 10:00 keeps plan A when the average is within 3 W of target, else switches to plan B (goal − 5 W). */
if (S.ftpSet == null) S.ftpSet = 300;                                  // FTP goal: only shown in menu > Targets
const FTP_TOL = 4;                                                       // watts either side of a phase band that still count as on target
const ftpA = () => ftp.T || Math.round(S.ftpSet / 0.95);                 // target 20-min average; fixed once a test starts
const FTP_LEN = 1200;
const FTP_PH = [   // [from s, to s, name, low offset, high offset from the target average, hint]
  [0, 120, 'Start calm', -6, -3, 'It feels easy · hold back'],
  [120, 360, 'Settle in', -1, 1, 'Calm, steady breathing'],
  [360, 480, 'Loop zone', -1, 1, 'Ride it smooth · the clock waits for you'],
  [480, 600, 'Find your rhythm', -1, 1, 'Steady again · nothing to win back'],
  [600, 900, 'Hold on', -1, 4, 'The hard part · count down the kilometres'],
  [900, 1080, 'Build', 4, 9, 'Only if there is room left'],
  [1080, 1200, 'Empty the tank', 9, 60, 'Everything · last minute flat out'],
];
const ftpIdle = () => ({ state: 'idle', T: 0, since: 0, loop: false, loopSec: 0, loopSum: 0, el: 0, sum: 0, n: 0, win: [], ph: FTP_PH.map(() => ({ sum: 0, n: 0 })), planB: false, chk: null, hrMax: 0, hrSum: 0, hrN: 0, h1: 0, h1n: 0, confirm: 0, res: null });
let ftp = ftpIdle();
const ftpOn = () => ftp.state === 'run';
const ftpT = () => ftp.planB ? ftpA() - 5 : ftpA();                 // target 20-min average (plan B: 5 W lower)
const ftpPhase = el => { for (let k = 0; k < FTP_PH.length; k++) if (el < FTP_PH[k][1]) return k; return FTP_PH.length - 1; };
function ftpBand(k) { const T = k >= 4 ? ftpT() : ftpA(), f = FTP_PH[k]; return { lo: T + f[3], hi: T + f[4], T }; }
function ftpStart() {
  if (ftpOn()) return;
  if (!ride) newRide();
  if (ivOn()) ivFinish(true);
  ftp = ftpIdle(); ftp.T = ftpA(); ftp.state = 'run';
  const b = ftpBand(0); toast(`20-min test · go · start calm ${b.lo}–${b.hi} W`, 'ok');
  render(true);
}
function ftpStats() {
  const avg = ftp.n ? ftp.sum / ftp.n : null, h2n = ftp.n - ftp.h1n;
  return { avg: avg == null ? null : Math.round(avg), hrAvg: ftp.hrN ? Math.round(ftp.hrSum / ftp.hrN) : null, hrMax: ftp.hrMax || null,
    h1: ftp.h1n ? Math.round(ftp.h1 / ftp.h1n) : null, h2: h2n > 0 ? Math.round((ftp.sum - ftp.h1) / h2n) : null };
}
function ftpEnd(early) {
  if (!ftpOn()) return;
  ftp.state = 'done'; ftp.res = ftpStats(); ftp.res.early = !!early; ftp.res.el = ftp.el;
  const r = ftp.res;
  if (early) toast(`Test stopped at ${fmtT(ftp.el)} · ${r.avg ?? '–'} W avg`, '');
  else toast(`20-min test done · ${r.avg} W average`, 'ok');
  render(true);
}
// the loop at the canal junction near Oelegem: when power drops there the test clock waits, so 20 full minutes of work remain
const LOOP = { lat: 51.2053, lon: 4.6135, r: 300, max: 90 };
function inLoop(t) {
  const g = live.gps && t - live.gpsT < 5000 ? live.gps : null;
  return g ? hav(g.lat, g.lon, LOOP.lat, LOOP.lon) < LOOP.r : ftp.el >= 330 && ftp.el < 510;   // without GPS: by the clock
}
function ftpLoop(t, p) {                                  // true while the clock waits
  const T = ftpT();
  if (!ftp.loop) {
    const p3 = avg(3);
    if (ftp.loopSec < LOOP.max && p3 != null && p3 < T - 30 && inLoop(t)) { ftp.loop = true; beep('pause'); toast('Loop · clock paused · ride it safely', 'ok'); }
  } else {
    const p5 = avg(5);
    if (p5 >= T - 12 || ftp.loopSec >= LOOP.max) { ftp.loop = false; beep('go'); toast(`Clock running · steady ${ftpBand(ftpPhase(ftp.el)).lo}–${ftpBand(ftpPhase(ftp.el)).hi} W`, 'ok'); }
  }
  if (ftp.loop) { ftp.loopSec++; ftp.loopSum += p || 0; }
  return ftp.loop;
}
// pacing number: 30-s average, but never reaching back past the start or the loop, so it is honest straight away
const ftpWin = () => !ftpOn() ? 30 : ftp.loop ? 5 : Math.max(5, Math.min(30, ftp.since));
function ftpTick(t, p) {
  if (!ftpOn()) return;
  ftp.since = ftp.loop ? 0 : ftp.since + 1;
  if (ftpLoop(t, p)) { const h = live.hr != null && t - live.hrT < 5000 ? live.hr : null; if (h != null) ftp.hrMax = Math.max(ftp.hrMax, h); return; }
  const k = ftpPhase(ftp.el);
  if (p != null) { ftp.win.push(p); if (ftp.win.length > 300) ftp.win.shift(); ftp.sum += p; ftp.n++; ftp.ph[k].sum += p; ftp.ph[k].n++; if (ftp.el < FTP_LEN / 2) { ftp.h1 += p; ftp.h1n++; } }
  const hr = live.hr != null && t - live.hrT < 5000 ? live.hr : null;
  if (hr != null) { ftp.hrSum += hr; ftp.hrN++; ftp.hrMax = Math.max(ftp.hrMax, hr); }
  ftp.el++;
  if (ftp.el === 600) {                                   // checkpoint
    beep('check');
    const a = ftp.n ? ftp.sum / ftp.n : 0, T = ftpA();
    if (a >= T - 3) { ftp.chk = { ok: true, a: Math.round(a) }; toast(`Checkpoint · ${Math.round(a)} W avg · on track · hold on`, 'ok'); }
    else { ftp.planB = true; ftp.chk = { ok: false, a: Math.round(a) }; toast(`Checkpoint · ${Math.round(a)} W avg · plan B · aim for ${ftpT()} W avg`, ''); }
  }
  if (ftp.el >= FTP_LEN) { beep('done'); ftpEnd(false); return; }
  if (ftp.el === FTP_LEN - 60) { beep('last'); toast('Last minute · everything', 'ok'); }
  const k2 = ftpPhase(ftp.el);
  if (k2 !== k && ftp.el !== 600) { beep('phase'); const b = ftpBand(k2); toast(`${FTP_PH[k2][2]} · ${k2 === 6 ? b.lo + '+ W' : b.lo + '–' + b.hi + ' W'}`, 'ok'); }
}
function ftpTap() {
  if (ftp.state === 'idle') { ftpStart(); return; }
  if (ftp.state === 'done') { ftp = ftpIdle(); render(true); return; }
  if (Date.now() - ftp.confirm < 3500) { ftpEnd(true); return; }
  ftp.confirm = Date.now(); toast('Tap again to stop the test'); render(true);
}
const ftpCode = () => ftpOn() ? ftp.loop ? 'FL' : 'F' + (ftpPhase(ftp.el) + 1) : '';
// what the test needs from here: the average for the time left, and the last 5 minutes
function ftpNeed() {
  const left = FTP_LEN - ftp.el, T = ftpT();
  const need = left > 0 ? (T * (ftp.n + left) - ftp.sum) / left : null;
  return { left, need: need == null ? null : Math.round(need), last5: ftp.win.length >= 30 ? Math.round(avgArr(ftp.win)) : null };
}
let ftpTrackKey = '';
function renderFtp(t, cadTxt, hrTxt, vk) {
  const on = ftpOn(), done = ftp.state === 'done', idle = ftp.state === 'idle';
  const k = on ? ftpPhase(ftp.el) : 0, B = ftpBand(k), T = ftpT();
  set('f-clock', clock());
  set('f-name', `20-min test · ${T} W avg${ftp.planB ? ' · plan B' : ''}`);
  // phase chips: average of each phase, coloured against its own band
  const bl = $('f-blocks'), chips = FTP_PH.map((f, i) => {
    const ph = ftp.ph[i], a = ph.n ? Math.round(ph.sum / ph.n) : null, b = ftpBand(i);
    if (on && i === k) return ['now', a ?? '…'];
    if (a == null) return ['fut', i + 1];
    return [a < b.lo - 3 ? 'lo' : i < 6 && a > b.hi + 5 ? 'hi' : 'on', a];
  });
  const ck = chips.map(c => c.join(':')).join(',');
  if (bl._k !== ck) { bl._k = ck; bl.innerHTML = chips.map(([c, x]) => `<i class="${c}">${x}</i>`).join(''); }
  // left card: time left, phase and its hint
  const tc = $('f-tcard'); tc.className = 'card tcard ' + (idle ? 'fidle' : done ? 'done' : '');
  $('f-progw').hidden = idle;
  const tag = $('f-tag'), sub = $('f-sub'); let hd, cd, cdu = '', sb, tg = '', tgc = '', prog = 0, warn = false;
  if (idle) { hd = 'Target average'; cd = ftpA(); cdu = 'W'; sb = 'Tap the power side to start, once up to speed'; }
  else if (done) {
    const r = ftp.res; hd = r.early ? `Stopped at ${fmtT(r.el)}` : '<b>Test done</b> · 20-min average';
    cd = r.avg ?? '–'; cdu = 'W';
    sb = `Halves ${r.h1 ?? '–'} → ${r.h2 ?? '–'} W${ftp.loopSec ? ` · loop ${ftp.loopSec} s left out` : ''}`;
    prog = 100; tg = 'done'; tgc = 'green';
  } else {
    hd = `<b>${k + 1}/7 · ${FTP_PH[k][2]}</b>`;
    cd = fmtT(FTP_LEN - ftp.el); cdu = ''; prog = ftp.el / FTP_LEN * 100;
    const toNext = FTP_PH[k][1] - ftp.el, nb = k < 6 ? ftpBand(k + 1) : null;
    sb = FTP_PH[k][5] + (nb && toNext <= 20 ? ` · next ${FTP_PH[k + 1][2].toLowerCase()} in ${toNext} s` : '');
    if (ftp.chk && ftp.el < 640) { sb = ftp.chk.ok ? `Checkpoint · ${ftp.chk.a} W · on track · hold on` : `Checkpoint · ${ftp.chk.a} W · plan B · ${ftpT()} W avg`; warn = !ftp.chk.ok; }
    if (ftp.loop) sb = `Loop · build back up calmly · ${ftp.loopSec} s waited`;
    if (Date.now() - ftp.confirm < 3500) { sb = 'Tap again to stop the test'; warn = true; }
    tg = ftp.loop ? 'clock paused' : k === 6 ? 'all out' : ftp.el >= 540 && ftp.el < 600 ? 'checkpoint' : 'time left'; tgc = k === 6 ? 'green' : 'amber';
  }
  const hdEl = $('f-hd'); if (hdEl._h !== hd) { hdEl._h = hd; hdEl.innerHTML = hd; }
  set('f-cd', cd); set('f-cdu', cdu); set(sub, sb); sub.className = 'sub' + (warn ? ' warn' : '');
  tag.hidden = !tg; set(tag, tg); tag.className = 'tag ' + tgc; $('f-prog').style.width = prog + '%';
  $('f-cd').style.color = ftp.loop && on ? 'var(--cyan)' : done ? 'var(--green)' : idle ? 'var(--amber)' : '';
  // power card: 10 s power against the phase band
  const win = ftpWin(), p10 = avg(win), hi = B.hi;       // the main pacing number
  set('f-pwl', `Power · ${win} s · watts`);
  set('f-pw', p10 == null ? '–' : p10);
  const st = bandUI('f-pw', null, on ? p10 : null, B.lo - FTP_TOL, hi + FTP_TOL);
  const p5 = avg(5); barUI('f', p10, p5, B.lo - FTP_TOL, hi + FTP_TOL);   // bar = the pacing number, white tick = 5 s
  set('f-p5', p5 == null ? '–' : p5); $('f-p5').className = '';
  const be = $('f-band');
  if (on) { set(be, (p10 == null ? 'Target' : st === 's-on' ? 'On target' : st === 's-low' ? 'Below' : p10 > hi + 15 ? 'Too hard · ease off' : 'Above') + ' · ' + (k === 6 ? B.lo + '+' : B.lo + '–' + B.hi)); be.className = 'band ' + (p10 == null ? 'ivon' : st); be.style.color = ''; }
  else { set(be, done ? 'Test done · upload the ride file' : `Hold ${T} W for 20 min`); be.className = 'band'; be.style.color = done ? 'var(--green)' : 'var(--amber)'; }
  $('f-start').hidden = !idle; $('f-hrbox').hidden = idle;
  // bottom: average so far, what the rest needs, where the pace leads
  if (on || done) {
    const st2 = ftpStats(), N = on ? ftpNeed() : null;
    set('f-avg', st2.avg ?? '–'); $('f-avg').style.color = st2.avg == null ? '' : st2.avg >= T - 3 ? 'var(--green)' : st2.avg >= T - 8 ? 'var(--amber)' : 'var(--blue)';
    set('f-needl', on ? 'Need' : 'Max HR'); set('f-need', on ? (N.need ?? '–') : (st2.hrMax ?? '–'));
    $('f-need').style.color = !on ? '' : N.need == null ? '' : N.need <= T + 3 ? 'var(--green)' : N.need <= T + 10 ? 'var(--amber)' : 'var(--rose)';
    set('f-pacel', on ? 'Last 5 min' : 'Avg HR'); set('f-pace', on ? (N.last5 ?? '–') : (st2.hrAvg ?? '–'));
    $('f-pace').style.color = on && N.last5 != null ? (N.last5 >= T - 3 ? 'var(--green)' : N.last5 >= T - 8 ? 'var(--amber)' : 'var(--blue)') : '';
  } else { set('f-avg', '–'); $('f-avg').style.color = ''; set('f-needl', 'Need'); set('f-need', T); $('f-need').style.color = ''; set('f-pacel', 'Last 5 min'); set('f-pace', '–'); $('f-pace').style.color = ''; }
  set('f-cad', cadTxt); set('f-hr', hrTxt); set('f-v', vk);
  // footer: 20-min bar split into the phases, done part coloured by how the average stands
  const tr = $('f-track');
  if (ftpTrackKey !== 'x') {
    ftpTrackKey = 'x'; tr.innerHTML = '';
    for (const f of FTP_PH) { const i = document.createElement('i'); i.className = 'seg'; i.style.left = (f[0] / FTP_LEN * 100) + '%'; i.style.width = ((f[1] - f[0]) / FTP_LEN * 100) + '%'; tr.appendChild(i); }
    const cp = document.createElement('i'); cp.className = 'chk'; cp.style.left = '50%'; tr.appendChild(cp);
    tr._d = document.createElement('i'); tr._d.className = 'done'; tr._d.style.left = 0; tr.appendChild(tr._d);
    for (const f of FTP_PH.slice(1)) { const i = document.createElement('i'); i.className = 'cut'; i.style.left = (f[0] / FTP_LEN * 100) + '%'; tr.appendChild(i); }
  }
  tr._d.style.width = (on || done ? Math.min(FTP_LEN, ftp.el) / FTP_LEN * 100 : 0) + '%';
  const sa = ftpStats().avg; tr._d.style.background = sa == null ? '' : sa >= T - 3 ? 'var(--green)' : sa >= T - 8 ? 'var(--amber)' : 'var(--blue)';
  set('f-l', on ? `${fmtT(ftp.el)} in` : done ? 'Tap to reset' : 'Ready');
  set('f-r', on ? (ftp.el < 600 ? `Checkpoint in ${fmtT(600 - ftp.el)}` : ftp.chk ? (ftp.chk.ok ? 'Plan A · checkpoint passed' : `Plan B · ${ftpT()} W avg`) : '') : done ? `Target was ${ftpA()} W` : 'Checkpoint at 10:00');
}

/* ---------------- demo player ---------------- */
async function startDemo(speed, seek = 0) {
  const df = qs.get('demofile'), data = await (await fetch(df ? `data/demo_${df.replace(/[^a-z0-9]/g, '')}.json` : 'data/demo.json')).json();
  const sh = +(qs.get('shift') || 0); if (sh) data.location = data.location.map(([a, b]) => [a + sh, b]);
  stopDemo(); match.route = null; match.s = null; match.i = -1;
  const pm = !!df && df !== 'am';
  demo = { data, i: 0, speed, t: Date.UTC(2026, 11, 4, pm ? 16 : 5, pm ? 5 : 32), v: 0, timer: null, wx: DEMO_WX[pm ? 'PM' : 'AM'] };
  $('demo-badge').hidden = false; set('demo-badge', 'DEMO ' + speed + '×');
  live.p = live.hr = live.cad = null;
  newRide(); enterRide();
  for (let k = 0; k < seek && demo.i < data.time.length; k++) demoStep(true);
  demo.timer = setInterval(() => demoStep(false), 1000 / speed);
}
function demoStep(fast) {
  const d = demo.data, i = demo.i; if (i >= d.time.length) { stopDemo(true); return; }
  demo.t += 1000; demo.i++;
  const [la, lo] = d.location[i];
  live.p = d.watts[i]; live.pT = demo.t; live.hr = d.heart_rate[i]; live.hrT = demo.t; live.cad = d.cadence[i]; live.cadT = demo.t;
  demo.v = d.velocity_smooth[i];
  onPos(la, lo, 4, demo.v, null, demo.t);
  second();
  if (!fast) render();
}
function stopDemo(ended) {
  if (!demo) return; clearInterval(demo.timer);
  if (ended) { if (ride && ride.started && !ride.done) finishRide(true); }
  demo = null; $('demo-badge').hidden = true;
}

/* ---------------- screens & gestures ---------------- */
const ORDER = ['scr-main', 'scr-map', 'scr-int', 'scr-ftp'];
function show(id) {
  screen = id;
  for (const el of document.querySelectorAll('.screen')) {
    const on = el.id === id; el.classList.toggle('off', !on);
    el.classList.toggle('left', !on && ORDER.indexOf(el.id) < ORDER.indexOf(id));
  }
  if (id === 'scr-map') requestAnimationFrame(() => mapv.resize(scale));
  saveJSON('hud.screen', id === 'garage' ? 'scr-main' : id);
  render(true);
}
async function enterRide() {
  try { if (!document.fullscreenElement && document.documentElement.requestFullscreen) await document.documentElement.requestFullscreen({ navigationUI: 'hide' }); } catch (e) {}
  try { if (window.screen.orientation && window.screen.orientation.lock) await window.screen.orientation.lock('landscape'); } catch (e) {}
  wake();
  if (!ride) newRide();
  show(loadJSON('hud.screen', 'scr-main'));
}
let wl = null;
async function wake() { try { if ('wakeLock' in navigator && document.visibilityState === 'visible') { wl = await navigator.wakeLock.request('screen'); } } catch (e) {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && screen !== 'garage') wake(); });

let press = null;
stage.addEventListener('pointerdown', e => {
  if (e.target.closest('.sheet,#summary,button,.stile')) return;
  press = { x: e.clientX, y: e.clientY, t: performance.now(), el: e.target, long: setTimeout(() => { press && (press.fired = true); openMenu(); }, 650) };
});
stage.addEventListener('pointermove', e => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 14) { clearTimeout(press.long); press.moved = true; } });
stage.addEventListener('pointerup', e => {
  if (!press) return; clearTimeout(press.long); const p = press; press = null; if (p.fired) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y;
  if (screen === 'garage') return;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.3) {
    const i = ORDER.indexOf(screen); show(ORDER[(i + (dx < 0 ? 1 : ORDER.length - 1)) % ORDER.length]); return;
  }
  if (!p.moved) {
    if (screen === 'scr-int') ivTap();
    else if (screen === 'scr-ftp') ftpTap();
    else if (p.el.closest('.lapcard,.lapmini')) manualLap();
  }
});
stage.addEventListener('pointercancel', () => { if (press) clearTimeout(press.long); press = null; });

/* ---------------- toast ---------------- */
let toastTimer = null;
function toast(msg, kind = '') {
  const t = $('toast'); t.style.left = screen === 'scr-map' ? '242px' : ''; set('toast-t', msg); t.className = 'show ' + kind;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.className = kind, 4200);
}

/* ---------------- route bar ---------------- */
function buildTrack(r) {
  const tr = $('m-track'); tr.innerHTML = '';
  const add = (cls, l, w) => { const i = document.createElement('i'); i.className = cls; i.style.left = (l * 100) + '%'; if (w != null) i.style.width = (w * 100) + '%'; tr.appendChild(i); return i; };
  r.sections.forEach(s => add('seg', s.s0 / r.total, (s.s1 - s.s0) / r.total));
  // tint the road ahead by wind: rose where it blows against you, green where it pushes
  const w = W();
  if (w && w.ws > 0.5) {
    const CH = 400;
    for (let a = 0; a < r.total; a += CH) {
      const b = Math.min(r.total, a + CH), pa = r.at(a), pb = r.at(b);
      const h = (Math.atan2(pb.x - pa.x, pb.y - pa.y) * 180 / Math.PI + 360) % 360, hc = headComp(w, h);
      const k = Math.min(1, Math.abs(hc) / 5); if (k < 0.15) continue;
      const i = add('wseg', a / r.total, (b - a) / r.total);
      i.style.background = hc > 0 ? `rgba(251,113,133,${(0.18 + 0.5 * k).toFixed(2)})` : `rgba(74,222,128,${(0.15 + 0.45 * k).toFixed(2)})`;
    }
  }
  trackDone = add('done', 0, 0);
  r.sections.slice(1).forEach(s => add('cut', s.s0 / r.total));
  trackCur = add('cur', 0, 0);
  set('m-from', r.from);
}
let trackDone = null, trackCur = null;

/* ---------------- render ---------------- */
let lastRender = 0;
function avg(n) { if (!buf.length) return null; const a = buf.slice(-n); return Math.round(a.reduce((x, y) => x + y, 0) / a.length); }
if (S.hrGreen == null) S.hrGreen = 150; if (S.hrRed == null) S.hrRed = 157; if (S.overW == null) S.overW = 25;
// 5-s bar: scale from 80 W under the band to 80 W over it
function barUI(pre, p5, p30, lo = S.bandLo, hi = S.bandHi) {
  // piecewise scale so the band always sits in the middle fifth: 80 W under -> 0-40 %, band -> 40-60 %, amber zone -> 60-78 %, up to 80 W over -> 78-100 %
  const min = lo - 80, max = hi + 80, ho = hi + S.overW;
  const X = w => { const k = [[min, 0], [lo, 40], [hi, 60], [ho, 78], [max, 100]]; if (w <= min) return 0; if (w >= max) return 100;
    for (let i = 1; i < k.length; i++) if (w <= k[i][0]) { const [a, xa] = k[i - 1], [b, xb] = k[i]; return xa + (w - a) / Math.max(1, b - a) * (xb - xa); } return 100; };
  const z = $(pre + '-trk').children;
  const seg = (el, a, b) => { el.style.left = X(a) + '%'; el.style.width = (X(b) - X(a)) + '%'; };
  seg(z[0], min, lo); seg(z[1], lo, hi); seg(z[2], hi, ho); seg(z[3], ho, max);
  const k = p5 == null ? '' : p5 < lo ? 'lo' : p5 <= hi ? 'on' : p5 <= hi + S.overW ? 'hi' : 'xx';
  const f = $(pre + '-fill'); f.style.width = (p5 == null ? 0 : X(p5)) + '%'; f.className = 'fill ' + k;
  $(pre + '-tk').style.left = (p30 == null ? 50 : X(p30)) + '%';
  const b = $(pre + '-p5'); set(b, p5 == null ? '–' : p5); b.className = k;
}
// heart rate as a guardrail on easy riding: green below hrGreen, amber up to hrRed, red above; neutral during a set
function hrColor(id, hr) {
  const el = $(id); if (!el) return;
  const set_ = ivOn() && iv.state !== 'armed';
  el.style.color = hr == null || set_ ? 'var(--hr)' : hr < S.hrGreen ? 'var(--green)' : hr <= S.hrRed ? 'var(--amber)' : 'var(--rose)';
}
function bandUI(id, tk, p, lo, hi) {
  const el = $(id); const st = pstate(p, lo, hi);
  el.classList.remove('s-low', 's-on', 's-high', 's-off'); el.classList.add(st);
  if (tk) { const min = lo - 50, max = hi + 50; const x = p == null ? 50 : Math.max(0, Math.min(100, (p - min) / (max - min) * 100)); $(tk).style.left = x + '%'; }
  return st;
}
function lapInfo(t) {
  if (!ride || !ride.started || ride.done) return null;
  const lap = ride.laps[ride.laps.length - 1]; const r = match.route; const s = match.s;
  const el = (t - lap.tStart) / 1000;
  let delta = null;
  if (lap.k != null && !lap.partial && r && s != null && s - lap.s0 > 50 && !noBest(r.sections[lap.k].best)) delta = el + (lap.off || 0) - r.bestLapAt(lap.k, s - lap.s0);
  return { lap, el, delta, avgW: lap.n ? Math.round(lap.pw / lap.n) : null, left: lap.k != null && s != null ? lap.s1 - s : null };
}
function pill(el, d, words) {
  el = $(el); if (d == null) { el.hidden = true; return; }
  el.hidden = false; const ahead = d < 0, a = Math.abs(d);
  el.className = 'pill ' + (a < 1 ? 'neutral' : ahead ? 'good' : 'bad');
  set(el, words ? (a < 1 ? 'level' : fmtT(a) + (ahead ? ' ahead' : ' behind')) : (a < 1 ? '±0:00' : fmtD(d)));
}
/* ---------------- interval display helpers ---------------- */
const shortSec = n => n === 'Free block' ? 'Free' : n.replace('Albertkanaal push ', 'Alb ').replace('Netekanaal push', 'Nete').replace('Haven push', 'Haven').replace(/ push$/, '');
const qCls = (a, w) => a == null ? '' : a < w.lo - 5 ? 'lo' : a > w.hi + 5 ? 'hi' : 'on';
function ivMode() {                                       // one line for the strip on the commute screen
  if (ftpOn()) return `20-min test · ${FTP_PH[ftpPhase(ftp.el)][2]} · ${fmtT(FTP_LEN - ftp.el)} left`;
  if (!ivOn()) return '';
  const w = P_();
  if (isRoute()) {
    if (iv.cur) { const L = blockLeft(iv.cur); return `Block ${iv.cur.no}` + (L ? ` · ${fmtT(L.t)} left` : ' · free'); }
    const nx = ivNext(match.route, match.s); return nx ? `${w.name} · next block in ${km(nx.sec.s0 - match.s)} km` : `${w.name} on`;
  }
  return `${w.name} · rep ${Math.max(1, iv.rep)}/${ivTotal()}${iv.state === 'paused' ? ' · paused' : iv.state === 'hold' ? ' · ready' : iv.state === 'rest' ? ' · recover' : ''}`;
}
function ivLapCard(pre, B) {                              // the lap card shows the block or rep while one runs
  if (!ivWork() && iv.state !== 'paused') return false;
  const w = P_(), route = isRoute(), b = iv.cur;
  if (route && !b) return false;
  const a = route ? (b.n ? Math.round(b.sum / b.n) : null) : (iv.n ? Math.round(iv.sum / iv.n) : null);
  const L = route ? blockLeft(b) : null;
  if (pre === 'm') {
    set('m-lapno', route ? `Block ${b.no} · ${w.name}` : `Rep ${iv.rep} of ${ivTotal()} · ${w.name}`);
    set('m-lapnm', route ? b.name : `${w.lo}–${w.hi} W`);
    set('m-lapleft', route ? (L ? km(L.d) + ' km to go' : 'free block') : iv.state === 'paused' ? 'paused' : 'time left');
    set('m-lapt', route ? fmtT(b.el) : fmtT(Math.max(0, iv.dur - iv.el)));
    const pl = $('m-lapd'); if (route && L) { pl.hidden = false; pl.className = 'pill neutral'; set(pl, fmtT(L.t) + ' left'); } else pl.hidden = true;
    set('m-lapw', a == null ? '–' : a); bandUI('m-lapw', null, a, w.lo - 5, w.hi + 5); set('m-lapl1', route ? 'Block time' : 'Time left'); set('m-lapl2', route ? 'Block avg' : 'Rep avg');
  } else {
    set('p-lapno', route ? `Block ${b.no}` : `Rep ${iv.rep}/${ivTotal()}`); set('p-lapnm', route ? b.name : w.name);
    if (route && L) { set('p-lapt', fmtT(L.t)); set('p-laptl', 'left · ' + km(L.d) + ' km'); }
    else { set('p-lapt', route ? fmtT(b.el) : fmtT(Math.max(0, iv.dur - iv.el))); set('p-laptl', route ? 'block time' : 'left'); }
    set('p-lapw', a == null ? '–' : a); bandUI('p-lapw', null, a, w.lo - 5, w.hi + 5); $('p-lapd').hidden = true;
  }
  return true;
}
let ivTrackKey = '';
function ivFooter(t) {                                    // route bar: ticked blocks on the route, done ones coloured; timed sets keep the clear-stretch bar
  const tr = $('i-track'), r = match.route, s = match.s, w = ivOn() || iv.state === 'done' ? P_() : WK();
  if (w.type === 'route' && r) {
    const plan = ivPlan(r, w), passed = x => s != null && s >= x.sec.s1 - 200;
    const key = r.dir + '|' + plan.map(x => x.k + (passed(x) ? 'p' : '')).join(',') + '|' + iv.blocks.length + (iv.cur ? 'c' : '');
    if (key !== ivTrackKey) {
      ivTrackKey = key; tr.innerHTML = '';
      const add = (cls, a, b) => { const i = document.createElement('i'); i.className = cls; i.style.left = (a / r.total * 100) + '%'; if (b != null) i.style.width = Math.max(0.4, (b - a) / r.total * 100) + '%'; tr.appendChild(i); return i; };
      add('seg', 0, r.total);
      for (const x of plan) if (!ivDone(x.k)) add(passed(x) ? 'db skip' : 'pb', x.sec.s0, x.sec.s1);
      for (const b of iv.blocks) if (b.s0 != null && b.sNow != null) add('db ' + (b.skipped ? 'skip' : qCls(b.avg, w)), b.s0, Math.max(b.sNow, b.s0 + 50));
      tr._cb = iv.cur ? add('cb', iv.cur.s0 || 0, iv.cur.s0 || 0) : null;
      tr._pos = add('pos', 0);
    }
    if (tr._cb && iv.cur && iv.cur.s0 != null && s != null) tr._cb.style.width = Math.max(0, (s - iv.cur.s0) / r.total * 100) + '%';
    if (tr._pos) { tr._pos.hidden = s == null; if (s != null) tr._pos.style.left = (s / r.total * 100) + '%'; }
    set('i-sec', s != null ? r.sections[r.sectionAt(s)].name : 'Off route');
    const nx = ivNext(r, s);
    set('i-clr', !ivOn() ? `${plan.length} block${plan.length === 1 ? '' : 's'} ticked on this route` : iv.cur ? (blockLeft(iv.cur) ? km(blockLeft(iv.cur).d) + ' km to go' : 'free block') : nx && s != null ? (nx.sec.s0 - s > 50 ? `next block in ${km(nx.sec.s0 - s)} km` : 'block starts now') : s != null ? `${r.to} in ${km(r.total - s)} km` : '');
    return;
  }
  if (ivTrackKey !== 'timed') { ivTrackKey = 'timed'; tr.innerHTML = '<i class="clear" id="i-clear"></i>'; }
  if (r && s != null) {
    const clr = r.clearAhead(s), sp = nextStop(r, s, 600);
    set('i-sec', r.sections[r.sectionAt(s)].name);
    set('i-clr', sp && sp.s - s < 500 ? `${sp.label.split(' ·')[0].toLowerCase()} in ${Math.round((sp.s - s) / 50) * 50} m` : clr > 150 ? `clear stretch · ${km(clr)} km` : 'bend ahead');
    $('i-clear').style.width = Math.min(100, clr / 3000 * 100) + '%'; $('i-clear').style.background = clr > 600 && !(sp && sp.s - s < 500) ? 'var(--route)' : 'var(--amber)';
  } else { set('i-sec', gpsSeen ? 'Off route' : '–'); set('i-clr', ''); $('i-clear').style.width = '0%'; }
}
let presetsKey = '';
function renderPresets() {
  const el = $('i-presets'), r = match.route;
  const desc = k => { const w = S.wks[k];
    if (w.type === 'route') { const n = ivPlan(r, w).length; return `${w.lo}–${w.hi} W · goal ${fmtT(w.goal)}${r ? ` · ${n} block${n === 1 ? '' : 's'}` : ' · route blocks'}`; }
    return `${w.sets > 1 ? w.sets + ' × ' : ''}${w.reps} × ${w.work < 60 ? w.work + ' s' : fmtT(w.work)} · ${w.lo}–${w.hi} W · rest ${w.rest < 60 ? w.rest + ' s' : fmtT(w.rest)}`; };
  const key = S.wks.sel + '|' + PKEYS.map(desc).join('|');
  if (key === presetsKey) return; presetsKey = key;
  el.innerHTML = PKEYS.map(k => `<button class="preset${S.wks.sel === k ? ' sel' : ''}" data-pk="${k}"><span class="pi"></span><span class="pt"><b>${S.wks[k].name}</b><span>${desc(k)}</span></span></button>`).join('');
  el.querySelectorAll('[data-pk]').forEach(b => b.addEventListener('click', () => { S.wks.sel = b.dataset.pk; saveS(); presetsKey = ''; ivTrackKey = ''; render(true); }));
}
function renderInt(t, L, cadTxt, hrTxt, vk) {
  const on = ivOn(), done = iv.state === 'done', w = on || done ? P_() : WK(), route = w.type === 'route', r = match.route, s = match.s;
  set('i-clock', clock());
  set('i-name', route ? `${w.name} · ${w.lo}–${w.hi} W` : `${w.name} · ${w.sets > 1 ? w.sets + ' × ' : ''}${w.reps} × ${w.work < 60 ? w.work + ' s' : fmtT(w.work)}`);
  // goal pill (route sessions)
  const gp = $('i-goal');
  if (route && (on || done)) { gp.hidden = false; gp.classList.toggle('hit', iv.onSec >= w.goal); gp.style.setProperty('--f', Math.min(100, iv.onSec / w.goal * 100) + '%'); set('i-goalt', `${fmtT(iv.onSec)} / ${fmtT(w.goal)}`); }
  else gp.hidden = true;
  // block / rep chips
  const bl = $('i-blocks'); let chips = [], tail = '';
  if (route) {
    const items = [];                                    // in route order: ridden blocks, the one running, ticked ones ahead (passed ones struck out)
    for (const b of iv.blocks) items.push([b.s0 ?? 0, b.skipped ? 'skip' : qCls(b.avg, w) || 'done', b.skipped ? shortSec(b.name) : b.avg]);
    if (iv.cur) items.push([iv.cur.s0 ?? 0, 'now', iv.cur.n ? Math.round(iv.cur.sum / iv.cur.n) : '…']);
    for (const x of ivPlan(r, w)) if (!ivDone(x.k)) items.push([x.sec.s0, s != null && s >= x.sec.s1 - 200 ? 'skip' : 'fut', shortSec(x.sec.name)]);
    chips = items.sort((a, b) => a[0] - b[0]).map(x => [x[1], x[2]]);
    if (chips.length > 8) chips = chips.slice(chips.length - 8);
  } else {
    const tot = w.reps * (w.sets || 1);
    if (tot <= 8) { for (let i = 0; i < tot; i++) chips.push(i < iv.avgs.length ? [qCls(iv.avgs[i], w) || 'done', iv.avgs[i]] : on && i === iv.rep - 1 && iv.state === 'work' ? ['now', iv.n ? Math.round(iv.sum / iv.n) : '…'] : ['fut', '']); }
    tail = on ? `Rep ${Math.max(1, iv.rep)} of ${tot}${w.sets > 1 ? ' · set ' + Math.max(1, Math.ceil(iv.rep / w.reps)) + '/' + w.sets : ''}` : done ? 'Done' : '';
  }
  const ck = chips.map(c => c.join(':')).join(',') + tail;
  if (bl._k !== ck) { bl._k = ck; bl.innerHTML = chips.map(([c, x]) => `<i class="${c}">${x}</i>`).join('') + (tail ? `<b>${tail}</b>` : ''); }
  // left card
  const tc = $('i-tcard'); const mode = !on && !done ? 'pick' : done ? 'done' : iv.state;
  tc.className = 'card tcard ' + (mode === 'rest' ? 'rest' : mode === 'hold' ? 'hold' : mode === 'paused' ? 'paused' : mode === 'pick' ? 'pick' : mode === 'done' ? 'done' : '');
  $('i-presets').hidden = mode !== 'pick';
  const tag = $('i-tag'), sub = $('i-sub'); let hd = '', cd = '', cdu = '', sb = '', tg = '', tgc = '', prog = 0, warn = false;
  if (mode === 'pick') { renderPresets(); hd = 'Pick a session · then tap the power side'; }
  else if (mode === 'done') {
    const st = ivStats(); hd = 'Session done';
    if (route) { cd = fmtT(st.on); cdu = 'at threshold'; sb = `${st.n} block${st.n === 1 ? '' : 's'} · ${st.avg ?? '–'} W · ${st.inb ?? '–'} % in band · tap for a new one`; }
    else { cd = st.avg ?? '–'; cdu = 'W avg'; sb = `${st.n} reps · ${iv.avgs.join(' · ')} · tap for a new one`; }
    prog = 100; tg = 'done'; tgc = 'green';
  } else if (route) {
    const b = iv.cur;
    if (b) {
      const Lb = blockLeft(b);
      hd = `<b>Block ${b.no}</b> · ${b.name}`;
      if (Lb) { cd = fmtT(Lb.t); tg = 'time left'; prog = Lb.f * 100; sb = `${km(Lb.d)} km to go · ${fmtT(b.el)} in`; }
      else { cd = fmtT(b.el); tg = 'free block'; prog = 0; sb = 'Tap to end the block'; }
      tgc = 'amber';
      if (Date.now() - iv.confirm < 3500) { sb = 'Tap again to end this block'; warn = true; }
      else if (v_(t) < 1.5) { sb = 'Stopped · the clock waits for you'; warn = true; }
    } else {
      const nx = ivNext(r, s);
      if (nx) { const d = Math.max(0, nx.sec.s0 - s); hd = `Next · <b>${nx.sec.name}</b>`; cd = (d / 1000).toFixed(d < 9950 ? 1 : 0); cdu = 'km';
        sb = `${km(nx.sec.s1 - nx.sec.s0)} km block · easy ~${w.restW} W · tap = go now`; tg = 'recover'; tgc = 'cyan'; prog = 0; }
      else { hd = r && s != null ? 'No more ticked blocks on this route' : 'Off the route'; cd = 'Tap'; cdu = 'for a block'; sb = 'Starts a free block here · tap again to end it'; tg = 'free'; }
      tc.classList.add('rest');
    }
  } else {
    const left = Math.max(0, iv.dur - iv.el), tot = ivTotal();
    if (iv.state === 'lead') { hd = 'Get ready'; cd = fmtT(left); prog = iv.el / iv.dur * 100; sb = `${w.work < 60 ? w.work + ' s' : fmtT(w.work)} at ${w.lo}–${w.hi} W · tap to go now`; tg = 'starting'; tgc = 'amber'; }
    else if (iv.state === 'work') { hd = `<b>Rep ${iv.rep}</b> of ${tot} · time left`; cd = fmtT(left); prog = iv.el / iv.dur * 100; sb = iv.rep < tot ? `Then ${iv.rep % w.reps === 0 ? fmtT(w.setRest) + ' set break' : (w.rest < 60 ? w.rest + ' s' : fmtT(w.rest)) + ' easy'} · tap to pause` : 'Last rep · empty the tank'; tg = 'work'; tgc = 'amber'; }
    else if (iv.state === 'paused') { hd = `Paused · rep ${iv.rep}`; cd = fmtT(left); prog = iv.el / iv.dur * 100; sb = iv.autoP ? 'Goes on by itself when you roll and push' : 'Tap to go on'; tg = 'paused'; tgc = 'amber'; warn = true; }
    else if (iv.state === 'rest') { hd = `Recover · rep ${iv.rep + 1} next`; cd = fmtT(left); prog = iv.el / iv.dur * 100; sb = `Easy ~${w.restW} W · ${w.onTap ? 'then the HUD waits for you' : 'tap to go now'}`; tg = 'recover'; tgc = 'cyan'; }
    else if (iv.state === 'hold') { hd = `Ready for rep ${iv.rep + 1}`; cd = 'Go'; cdu = 'when safe'; prog = 100; sb = `Starts when you push or tap · resting ${fmtT(iv.el + (iv.dur || 0))}`; tg = 'your call'; tgc = 'green'; }
  }
  const hdEl = $('i-hd'); if (hdEl._h !== hd) { hdEl._h = hd; hdEl.innerHTML = hd; }
  set('i-cd', cd); set('i-cdu', cdu); set(sub, sb); sub.className = 'sub' + (warn ? ' warn' : '');
  tag.hidden = !tg; set(tag, tg); tag.className = 'tag ' + tgc; $('i-prog').style.width = prog + '%';
  $('i-cd').style.color = mode === 'rest' || (route && on && !iv.cur) ? 'var(--cyan)' : mode === 'lead' ? 'var(--amber)' : mode === 'done' ? 'var(--green)' : '';
  // power card
  const work = ivWork(), sm = Math.max(1, Math.min(30, w.smooth || 10)), pI = avg(sm);
  set('i-pwl', `Power · ${sm} s`); set('i-pw', pI == null ? '–' : pI);
  const rest = on && !work && iv.state !== 'lead';
  const st = bandUI('i-pw', null, work ? pI : null, w.lo, w.hi);
  barUI('i', avg(Math.min(5, sm)), pI, rest ? w.restW - 20 : w.lo, rest ? w.restW + 20 : w.hi);
  const be = $('i-band');
  if (work) { set(be, (pI == null ? 'Target' : st === 's-on' ? 'On target' : st === 's-low' ? 'Below' : pI > w.hi + 10 ? 'Above · ease off' : 'Above') + ' · ' + w.lo + '–' + w.hi); be.className = 'band ' + (pI == null ? 'ivon' : st); be.style.color = ''; }
  else { set(be, rest ? `Easy ~${w.restW}` : `Target ${w.lo}–${w.hi}`); be.className = 'band'; be.style.color = rest ? 'var(--cyan)' : 'var(--amber)'; }
  $('i-start').hidden = on || done;
  // bottom: block / rep average
  let lapl = 'Lap avg', lapw = L ? L.avgW : null, lo = S.bandLo, hi = S.bandHi;
  if (route && iv.cur) { lapl = 'Block avg'; lapw = iv.cur.n ? Math.round(iv.cur.sum / iv.cur.n) : null; lo = w.lo; hi = w.hi; }
  else if (route && (on || done) && iv.blocks.length) { const lb = [...iv.blocks].reverse().find(b => !b.skipped); if (lb) { lapl = 'Last block'; lapw = lb.avg; lo = w.lo; hi = w.hi; } }
  else if (!route && (work || iv.state === 'paused')) { lapl = 'Rep avg'; lapw = iv.n ? Math.round(iv.sum / iv.n) : null; lo = w.lo; hi = w.hi; }
  else if (!route && iv.avgs.length) { lapl = 'Last rep'; lapw = iv.avgs[iv.avgs.length - 1]; lo = w.lo; hi = w.hi; }
  const tol = lo === S.bandLo ? 0 : 5;                  // block and rep averages count as on target within 5 W, like the chips
  set('i-lapl', lapl); set('i-lapw', lapw == null ? '–' : lapw); bandUI('i-lapw', null, lapw, lo - tol, hi + tol);
  set('i-cad', cadTxt); set('i-hr', hrTxt); set('i-v', vk);
  ivFooter(t);
}
const v_ = () => live.v || 0;
function render(force) {
  const t = now(); const real = performance.now();
  if (!force && real - lastRender < 240) return; lastRender = real;
  if (screen === 'garage') { renderGarage(); return; }
  const p30 = avg(30), p3 = avg(3), v = live.v, cad = live.cad, hr = live.hr != null && t - live.hrT < 5000 ? live.hr : null;
  const L = lapInfo(t); const r = match.route; const s = match.s;
  const rideTime = ride && ride.started ? (ride.done ? ride.total : (t - ride.t0) / 1000) : null;
  const vk = v == null ? '–' : (v * 3.6).toFixed(1);
  const cadTxt = cad == null ? '–' : cad, hrTxt = hr == null ? '–' : hr;
  const recD = r && !noBest(r.record.time) && ride && ride.started && !ride.done && s != null && ride.sStart != null ? ((t - ride.t0) / 1000 - (r.recordAt(s) - r.recordAt(ride.sStart))) : null;

  if (screen === 'scr-main') {
    set('m-clock', clock()); set('m-ride', rideTime == null ? 'Ready · starts when you roll' : 'Ride ' + fmtT(rideTime));
    set('m-mode', ivMode()); $('m-mode').className = ivWork() || ftpOn() ? 'ivm on' : ivOn() ? 'ivm' : '';
    if (r && recD != null) { set('m-rec-lbl', 'vs record ' + fmtT(r.record.time)); pill('m-rec', recD, true); } else { set('m-rec-lbl', r ? r.label + (noBest(r.record.time) ? '' : ' · record ' + fmtT(r.record.time)) : ''); $('m-rec').hidden = true; }
    const B = bandNow(), pB = avg(B.sm); set('m-pwl', (B.iv ? 'Interval power · ' : 'Power · ') + B.sm + ' s');
    set('m-pw', pB == null ? '–' : pB); const st = bandUI('m-pw', null, pB, B.lo, B.hi); barUI('m', avg(5), pB, B.lo, B.hi);
    const bandEl = $('m-band'); set(bandEl, (pB == null ? 'Target' : st === 's-on' ? 'On target' : st === 's-low' ? 'Below' : 'Above') + ' · ' + B.lo + '–' + B.hi);
    bandEl.className = 'band ' + (pB == null ? '' : st);
    if (ivLapCard('m', B)) {}
    else if ((set('m-lapl1', 'Lap time'), set('m-lapl2', 'Lap avg'), L)) {
      const lp = L.lap; set('m-lapno', lp.k != null ? `Lap ${lp.k + 1} of ${r.sections.length}` : 'Lap ' + lp.no);
      set('m-lapnm', lp.name); set('m-lapleft', L.left != null ? km(L.left) + ' km to go' : km(ride.dist - lp.distStart) + ' km');
      set('m-lapt', fmtT(L.el)); pill('m-lapd', L.delta); set('m-lapw', L.avgW == null ? '–' : L.avgW); bandUI('m-lapw', null, L.lap.kind === 'easy' ? null : L.avgW, S.bandLo, S.bandHi);
    } else {
      const k = r && s != null ? r.sectionAt(s) : null;
      set('m-lapno', k != null ? `Lap ${k + 1} of ${r.sections.length}` : 'Lap 1'); set('m-lapnm', k != null ? r.sections[k].name : (ride && ride.done ? 'Finished' : 'Waiting')); set('m-lapleft', k != null && !noBest(r.sections[k].best) ? 'best ' + fmtT(r.sections[k].best) : '');
      set('m-lapt', '0:00'); $('m-lapd').hidden = true; set('m-lapw', '–');
    }
    renderWindBike(t, v);
    set('m-v', vk); set('m-vsrc', live.vsrc === 'wheel' ? 'wheel sensor' : live.vsrc === 'demo' ? 'demo' : 'GPS');
    set('m-cad', cadTxt); $('m-cad').style.color = cad == null || cad === 0 || (cad >= S.cadLo && cad <= S.cadHi) ? '' : 'var(--amber)'; set('m-cadt', S.cadLo + '–' + S.cadHi);
    set('m-hr', hrTxt); hrColor('m-hr', hr);
    if (r && s != null && trackDone) {
      trackDone.style.width = (s / r.total * 100) + '%';
      const k = r.sectionAt(s); trackCur.style.left = (r.sections[k].s0 / r.total * 100) + '%'; trackCur.style.width = ((r.sections[k].s1 - r.sections[k].s0) / r.total * 100) + '%';
      set('m-to', r.to + ' · ' + km(r.total - s) + ' km');
      $('m-track').style.opacity = 1;
    } else { set('m-to', ride && ride.started ? 'Free ride · ' + km(ride.dist) + ' km' : (gpsSeen ? 'Off route' : 'Waiting for GPS')); $('m-track').style.opacity = r ? .5 : .25; set('m-from', r ? r.from : ''); }
  }
  if (screen === 'scr-map') {
    const B = bandNow(), pB = avg(B.sm); set('p-pwl', (B.iv ? 'Interval · ' : 'Power · ') + B.sm + ' s');
    set('p-pw', pB == null ? '–' : pB); const st = bandUI('p-pw', null, pB, B.lo, B.hi); barUI('p', avg(5), pB, B.lo, B.hi);
    const be = $('p-band'); set(be, B.lo + '–' + B.hi); be.className = 'band ' + (B.iv ? 'ivb' : 's-on');
    set('p-laptl', 'lap time');
    if (ivLapCard('p', B)) {}
    else if (L) { const lp = L.lap; set('p-lapno', 'Lap ' + (lp.k != null ? lp.k + 1 : lp.no)); set('p-lapnm', lp.name); set('p-lapt', fmtT(L.el)); set('p-lapw', L.avgW == null ? '–' : L.avgW); bandUI('p-lapw', null, lp.kind === 'easy' ? null : L.avgW, S.bandLo, S.bandHi);
      $('p-lapd').hidden = true; }   // map screen: no best-lap comparison, ride the power
    else { set('p-lapno', 'Lap 1'); set('p-lapnm', r && s != null ? r.sections[r.sectionAt(s)].name : 'Waiting'); set('p-lapt', '0:00'); set('p-lapw', '–'); $('p-lapd').hidden = true; }
    set('p-v', vk); set('p-cad', cadTxt); set('p-hr', hrTxt); hrColor('p-hr', hr);
    // bend chip & lap end
    const chip = $('chip');
    if (r && s != null) {
      const b = r.nextBend(s, 650);
      if (b) {
        const d = b.s0 - s, vv = v || 0, warn = vv * vv / Math.max(8, b.rmin) > S.aLat && d < 450;
        chip.hidden = false; chip.className = 'chip' + (warn ? ' warn' : b.sev === 0 ? ' mild' : '');
        set('chip-d', d <= 5 ? 'Now' : (Math.round(d / 10) * 10) + ' m'); set('chip-t', warn ? b.kind + ' · ease off' : b.kind);
        $('chip-ic').style.transform = b.side === 'right' ? 'scaleX(-1)' : '';
        mapState.next = b; mapState.warn = warn;
      } else { chip.hidden = true; mapState.next = null; mapState.warn = false; }
      const sp = nextStop(r, s, 1100), sc = $('stopchip');
      let coastS = null;
      if (sp) {
        const vv = v || 0, hd = travelHead(), hw = W() && hd != null ? KSH * headComp(W(), hd) : 0;
        if (vv * 3.6 > S.coastV + 4) coastS = sp.s - coastDist(vv, S.coastV / 3.6, hw);
        if (mapState.coastFor !== sp && coastS != null && s >= coastS - 15) mapState.coastFor = sp;   // latch until this stop is passed
      }
      if (!sp || (mapState.coastFor && mapState.coastFor !== sp)) mapState.coastFor = null;
      const d = sp ? sp.s - s : 1e9, coasting = sp && mapState.coastFor === sp;
      if (sp && (d < 450 || coasting || (coastS != null && coastS - s < 300))) {
        sc.hidden = false; sc.className = 'chip stop' + (coasting ? ' coast' : d < 150 ? ' warn' : '') + (sp.kind === 'light' ? '' : ' lock');
        set('stop-d', coasting ? 'Coast now' : d <= 5 ? 'Now' : (Math.round(d / 10) * 10) + ' m');
        set('stop-t', coasting ? `${sp.label} in ${Math.round(d / 10) * 10} m` : coastS != null && coastS > s ? `${sp.label} · coast in ${Math.max(0, Math.round((coastS - s) / 10) * 10)} m` : sp.label);
        mapState.stop = sp;
      } else { sc.hidden = true; mapState.stop = null; }
      mapState.coast = coastS != null && coastS > s - 5 && !coasting ? coastS : null;
      const k = r.sectionAt(s), last = k === r.sections.length - 1;
      set('m-lapend', last ? `${r.to} in ${km(r.total - s)} km` : `Lap ends in ${km(r.sections[k].s1 - s)} km`); $('m-lapend').hidden = false;
    } else { chip.hidden = true; $('stopchip').hidden = true; mapState.next = null; mapState.stop = null; $('m-lapend').hidden = !gpsSeen; set('m-lapend', gpsSeen ? 'Off route' : ''); }
  }
  if (screen === 'scr-int') renderInt(t, L, cadTxt, hrTxt, vk);
  if (screen === 'scr-ftp') renderFtp(t, cadTxt, hrTxt, vk);
}

function renderWindBike(t, v) {
  const w = W(), hd = travelHead(), pm = match.route ? match.route.dir === 'PM' : new Date().getHours() >= 12;
  const wc = $('m-wind');
  if (w && hd != null) {
    const hc = headComp(w, hd), kmh = Math.round(Math.abs(hc) * 3.6), cross = Math.abs(w.ws * Math.sin((w.wd - hd) * Math.PI / 180));
    const kind = Math.abs(hc) < 1 ? (cross > 1.5 ? 'Crosswind' : 'Calm') : hc > 0 ? 'Headwind' : 'Tailwind';
    const ww = windWatts(w, v || 0, hd, pm);
    wc.hidden = false; wc.className = 'wchip ' + (kind === 'Headwind' ? 'head' : kind === 'Tailwind' ? 'tail' : '');
    $('m-warr').setAttribute('transform', `rotate(${(w.wd + 180 - hd).toFixed(0)})`);
    set('m-windt', kind === 'Calm' ? 'Calm' : kind === 'Crosswind' ? `Cross ${Math.round(cross * 3.6)} km/h` : `${kind === 'Headwind' ? 'Head' : 'Tail'} ${kmh} km/h`);
    set('m-windw', '');   // 1.11: no modelled wind watts on screen
  } else wc.hidden = true;
  const bp = $('m-bike'), bc = ride && ride.bike;
  if (!match.route || !ride || !ride.started) { bp.hidden = true; return; }
  bp.hidden = false;
  if (!w) { bp.className = 'pill neutral'; set(bp, 'Bike check · no weather'); return; }
  if (!bc || bc.n < 90) { bp.className = 'pill neutral'; set(bp, `Bike check · ${bc ? bc.n : 0}/90 s`); return; }
  const ex = bc.excess; bp.className = 'pill ' + BikeCheck.cls(ex);
  set(bp, `Bike ${ex >= 0 ? '+' : '−'}${Math.abs(ex).toFixed(0)} W`);
}

/* ---------------- map animation loop ---------------- */
const mapState = { s: null, lat: null, lon: null, head: 0, next: null, warn: false, lastT: 0 };
function loop(ts) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.25, (ts - (mapState.lastT || ts)) / 1000); mapState.lastT = ts;
  render();
  if (screen !== 'scr-map' || !mapv) return;
  if (loop.skip = !loop.skip) return;          // ~30 fps is plenty and saves battery
  const r = match.route, v = live.v || 0;
  if (r && match.s != null) {
    const target = match.s + (demo ? 0 : v * Math.min(1.5, (Date.now() - match.sT) / 1000));
    if (mapState.s == null || Math.abs(target - mapState.s) > 200) mapState.s = target;
    mapState.s += (target - mapState.s) * Math.min(1, dt * (demo ? 2.5 * Math.sqrt(demo.speed) : 3));
    const q = r.at(mapState.s); mapState.lat = q.lat; mapState.lon = q.lon; mapState.head = r.headingAt(mapState.s);
  } else if (live.gps) {
    const g = live.gps; if (mapState.lat == null) { mapState.lat = g.lat; mapState.lon = g.lon; }
    mapState.lat += (g.lat - mapState.lat) * Math.min(1, dt * 3); mapState.lon += (g.lon - mapState.lon) * Math.min(1, dt * 3);
    if (g.head != null) mapState.head = g.head; mapState.s = null;
  } else return;
  const sec = r && match.s != null ? r.sections[r.sectionAt(match.s)] : null;
  const w = W(); const wb = $('windb');
  if (w && w.ws > 0.2) { wb.hidden = false; $('windb-a').setAttribute('transform', `rotate(${(w.wd + 180 - mapv.bear).toFixed(1)})`);
    const hd = travelHead(), hc = hd != null ? headComp(w, hd) : 0; set('windb-t', Math.round(w.ws * 3.6) + ' km/h'); wb.className = hc > 1 ? 'head' : hc < -1 ? 'tail' : ''; }
  else wb.hidden = true;
  mapv.frame({ lat: mapState.lat, lon: mapState.lon, head: mapState.head, s: r && match.s != null ? mapState.s : null, v, lapEnd: sec ? sec.s1 : null, next: mapState.next, warn: mapState.warn, coast: mapState.coast }, dt * 2);
  if (!(loop.n = ((loop.n || 0) + 1) % 4)) mapv.drawAhead(r && match.s != null ? r : null, mapState.s, mapState.next, sec ? sec.s1 : null, mapState.warn);
}

/* ---------------- garage ---------------- */
function renderGarage() {
  const r = match.route;
  $('g-gps').className = gpsSeen ? 'ok' : '';
  set('g-route', r ? (r.commute ? `On the commute · ${r.label.toLowerCase()}, ${r.from} → ${r.to}` : `${r.label} · ${r.from} → ${r.to}`) : S.routeSel && S.routeSel !== 'auto' && routes[S.routeSel] ? `Route picked · ${routes[S.routeSel].label}, waiting for its start` : gpsSeen ? 'GPS ready · free ride, off the commute' : 'Waiting for GPS…');
  const w = W();
  set('g-wx', w ? `${w.T.toFixed(1)} °C · wind ${compass(w.wd)} ${Math.round(w.ws * 3.6)} km/h${w.gust ? ', gusts ' + Math.round(w.gust * 3.6) : ''}` : 'No weather yet · needs a connection once');
  set('g-wxs', w ? (demo ? w.src : `${w.src}, ${new Date(w.t).getHours()}:${pad(new Date(w.t).getMinutes())}`) : '');
  if (routes.AM) { set('g-recam', fmtT(routes.AM.record.time)); set('g-recpm', fmtT(routes.PM.record.time)); }
  const c = chainNow(), cs = chainState(c);
  set('g-chn', c.name); set('g-chs', `${Math.round(c.mw / 1000)} / ${S.chainKm} km${cs === 'good' ? ' since wax' : ' · ' + chainWord(c).toLowerCase()}`);
  $('g-chm').style.width = Math.min(100, c.mw / (S.chainKm * 10)) + '%'; $('g-chain').className = 'chainline ' + cs;
  const t = now();
  for (const k of ['power', 'hr', 'speed']) {
    const se = sensors[k], tile = document.querySelector(`.stile[data-s="${k}"]`);
    tile.className = 'card stile ' + se.state;
    const val = k === 'power' ? (live.p != null && t - live.pT < 4000 ? live.p : '–') : k === 'hr' ? (live.hr != null && t - live.hrT < 5000 ? live.hr : '–') : (live.wv != null ? (live.wv * 3.6).toFixed(1) : '–');
    $('g-' + k).firstChild.nodeValue = val; $('g-' + k).hidden = se.state !== 'on'; tile.querySelector('.ic').hidden = se.state === 'on';
    set('g-' + k + '-nm', se.state === 'off' ? (k === 'speed' ? 'Optional · GPS speed is used without it' : se.supported ? 'Not connected · tap to pair' : 'Bluetooth needs Chrome on Android') : se.name + (se.battery != null ? ' · ' + se.battery + '%' : ''));
    set('g-' + k + '-act', se.state === 'on' ? 'Connected' : se.state === 'connecting' ? 'Connecting…' : se.state === 'lost' ? 'Reconnecting…' : 'Connect');
  }
}
let lastStates = {};
function renderSensors() {
  for (const k in sensors) { const se = sensors[k]; const was = lastStates[k]; lastStates[k] = se.state;
    if (was && was !== se.state && screen !== 'garage') { if (se.state === 'on') toast(se.spec.label + ' connected', 'ok'); else if (se.state === 'lost') toast(se.spec.label + ' lost · reconnecting', 'err'); } }
  if (screen === 'garage') renderGarage();
  if (menuPane === 'sensors' && !$('menu').hidden) paneSensors();
}
document.querySelectorAll('.stile').forEach(el => el.addEventListener('click', async () => {
  const se = sensors[el.dataset.s]; if (!se.supported) { toast('Use Chrome on Android for Bluetooth', 'err'); return; }
  try { await se.pick(); } catch (e) { if (e && e.name !== 'NotFoundError') toast(se.spec.label + ': ' + (e.message || e), 'err'); }
}));
$('b-ride').addEventListener('click', () => { openMenu(); pane('check'); });
function goRide() { closeMenu(); stopDemo(); newRide(); enterRide(); }
$('b-demo').addEventListener('click', () => startDemo(S.demoSpeed));
$('g-chain').addEventListener('click', () => { menuPane = 'chain'; openMenu(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) chainCredit(true); });

/* ---------------- menu ---------------- */
let menuPane = 'screens';
function openMenu() { $('menu').hidden = false; pane(menuPane); }
function closeMenu() { $('menu').hidden = true; }
$('menu-close').addEventListener('click', closeMenu);
document.querySelectorAll('.sheet nav button[data-p]').forEach(b => b.addEventListener('click', () => pane(b.dataset.p)));
function stepper(label, sub, key, stepv, min, max, fmt = v => v, obj = S) {
  const id = 'st-' + key;
  return `<div class="field"><div class="fl"><b>${label}</b>${sub}</div><div class="step"><button data-k="${key}" data-d="${-stepv}" data-min="${min}" data-max="${max}" data-o="${obj === S ? 's' : PKEYS.find(k => S.wks[k] === obj) || 'w'}">−</button><output id="${id}">${fmt(obj[key])}</output><button data-k="${key}" data-d="${stepv}" data-min="${min}" data-max="${max}" data-o="${obj === S ? 's' : PKEYS.find(k => S.wks[k] === obj) || 'w'}">+</button></div></div>`;
}
function bindSteppers(fmts = {}) {
  $('pane').querySelectorAll('.step button').forEach(b => b.addEventListener('click', () => {
    const o = b.dataset.o === 's' ? S : S.wks[b.dataset.o] || WK(), k = b.dataset.k; o[k] = Math.max(+b.dataset.min, Math.min(+b.dataset.max, Math.round((o[k] + +b.dataset.d) * 100) / 100));
    if (k === 'bandLo' && S.bandHi < S.bandLo) S.bandHi = S.bandLo; if (k === 'bandHi' && S.bandLo > S.bandHi) S.bandLo = S.bandHi;
    if (o !== S) { if (k === 'lo' && o.hi < o.lo) o.hi = o.lo; if (k === 'hi' && o.lo > o.hi) o.lo = o.hi; presetsKey = ''; ivTrackKey = ''; }
    if (k === 'pFront' || k === 'pRear') S.pAt = Date.now();
    saveS(); pane(menuPane); render(true);
  }));
}
function pane(p) {
  menuPane = p;
  document.querySelectorAll('.sheet nav button[data-p]').forEach(b => b.classList.toggle('on', b.dataset.p === p));
  const el = $('pane');
  if (p === 'screens') {
    el.innerHTML = `<h2>Go to</h2><div class="rowset" style="grid-template-columns:repeat(4,minmax(0,1fr))">
      <button class="btn" data-go="scr-main">Commute</button><button class="btn" data-go="scr-map">Map</button><button class="btn" data-go="scr-int">Intervals</button><button class="btn" data-go="scr-ftp">20-min test</button></div>
      <h2>Ride</h2><div class="rowset"><button class="btn" id="mm-lap">Manual lap</button><button class="btn warn" id="mm-fin">Finish ride</button></div>
      <p class="note">Swipe left or right for the next screen. Laps split automatically at the canal sections on the commute, and every ${S.autolapKm} km elsewhere. The LAP button on the map (or a tap on the lap card) splits a lap anywhere; on the commute the canal laps still split by themselves.</p>`;
    el.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => { closeMenu(); if (!ride) newRide(); show(b.dataset.go); }));
    $('mm-lap').addEventListener('click', () => { closeMenu(); manualLap(); });
    $('mm-fin').addEventListener('click', () => { closeMenu(); if (ride && ride.started) finishRide(false); else toast('No ride running'); });
  }
  if (p === 'sensors') paneSensors();
  if (p === 'bike') paneBike();
  if (p === 'chain') paneChain();
  if (p === 'notes') paneNotes();
  if (p === 'rides') paneRides();
  if (p === 'check') paneCheck();
  if (p === 'targets') {
    el.innerHTML = `<h2>Commute power band</h2><div class="rowset">${stepper('Lower limit', 'watts, 30 s average', 'bandLo', 5, 50, 600)}${stepper('Upper limit', 'watts, 30 s average', 'bandHi', 5, 50, 600)}</div>
      <h2>20-min test</h2><div class="rowset">${stepper('FTP goal', 'watts · test target ' + Math.round(S.ftpSet / 0.95) + ' W average', 'ftpSet', 5, 200, 450)}<div class="field"><div class="fl"><b>Beeps</b>set media volume to max</div><div style="display:flex;gap:8px"><button class="btn small" id="bp-on">${S.beep ? 'On' : 'Off'}</button><button class="btn small" id="bp-test">Test beep</button></div></div></div>
      <h2>Cadence</h2><div class="rowset">${stepper('Lower', 'rpm', 'cadLo', 1, 50, 120)}${stepper('Upper', 'rpm', 'cadHi', 1, 50, 130)}</div>
      <h2>Power bar</h2><div class="rowset">${stepper('Amber zone', 'watts above the band before the bar turns red', 'overW', 5, 5, 80)}</div>
      <h2>Coast to stops</h2><div class="rowset">${stepper('Arrive at', 'km/h, then brake lightly', 'coastV', 1, 5, 30)}</div>
      <h2>Heart rate guardrail</h2><div class="rowset">${stepper('Green below', 'bpm', 'hrGreen', 1, 100, 200)}${stepper('Red above', 'bpm', 'hrRed', 1, 100, 210)}</div>
      <p class="note">The bar under the power number shows your 5-second power, the white tick your 30-second average. Heart rate turns amber, then red, when you go past these limits; it stays neutral during an interval set.</p>
      <h2>Laps off the commute</h2><div class="rowset">${stepper('Auto lap', 'km, 0 = off', 'autolapKm', 1, 0, 50)}</div>`;
    bindSteppers();
    $('bp-on').addEventListener('click', () => { S.beep = S.beep ? 0 : 1; saveS(); pane('targets'); });
    $('bp-test').addEventListener('click', () => { beep('last', true); setTimeout(() => toast(actx && actx.state === 'running' ? 'Beep played · not heard? Turn up the media volume' : 'Sound is blocked by the browser', actx && actx.state === 'running' ? 'ok' : 'err'), 300); });
  }
  if (p === 'workout') paneWorkout();
  if (p === 'map') {
    el.innerHTML = `<h2>Offline map for the commute</h2><p class="note">Downloads the map along both commute directions (about ${tilesNeeded()} small tiles) so the map keeps working without mobile data. Map data: OpenFreeMap © OpenMapTiles, data from OpenStreetMap.</p>
      <div class="rowset"><button class="btn" id="dl">Download map</button><div class="field"><div class="fl"><b id="dl-st">${loadJSON('hud.offline', null) ? 'Saved ' + loadJSON('hud.offline', '') : 'Not downloaded yet'}</b><span id="dl-n"></span></div></div></div><div class="meter"><i id="dl-m"></i></div>
      <h2>Bend warnings</h2><div class="rowset">${stepper('Warn above', 'm/s² sideways at the bend', 'aLat', 0.25, 1, 4, v => v.toFixed(2))}</div><p class="note">The bend card turns red with "ease off" when your speed would need more sideways grip than this in the next bend. Lower it for earlier warnings. Bends are worked out from your own GPS tracks, so treat them as a guide.</p>`;
    $('dl').addEventListener('click', downloadMap); bindSteppers();
  }
  if (p === 'ride') {
    el.innerHTML = `<h2>Demo</h2><div class="rowset" style="grid-template-columns:repeat(4,minmax(0,1fr))">${[1, 5, 10, 30].map(x => `<button class="btn small" data-demo="${x}" style="${S.demoSpeed === x ? 'border-color:var(--cyan)' : ''}">${x}×</button>`).join('')}</div>
      <p class="note">Plays back your morning ride of 4 December through the whole app.</p>
      <h2>Ride</h2><div class="rowset"><button class="btn" id="r-garage">Back to start screen</button><button class="btn warn" id="r-reset">Reset my saved bests</button></div>
      <p class="note">Best laps and records start from your rides of 19 October to 4 December and update by themselves when you beat them. Version ${VERSION}.</p>`;
    el.querySelectorAll('[data-demo]').forEach(b => b.addEventListener('click', () => { S.demoSpeed = +b.dataset.demo; saveS(); closeMenu(); startDemo(S.demoSpeed); }));
    $('r-garage').addEventListener('click', () => { closeMenu(); stopDemo(); ride = null; ivReset(); show('garage'); });
    $('r-reset').addEventListener('click', () => { localStorage.removeItem('hud.bests'); toast('Saved bests cleared · reloads with built-in bests'); setTimeout(() => location.reload(), 1200); });
  }
}
function paneWorkout() {
  const el = $('pane'), k = S.wks.sel, w = WK(), mm = v => fmtT(v), running = ivOn(), sx = v => v < 60 ? v + ' s' : mm(v);
  const seg = `<div class="rowset seg3">${PKEYS.map(x => `<button class="btn small${x === k ? ' go' : ''}" data-ws="${x}">${S.wks[x].name}</button>`).join('')}</div>`;
  let body = '';
  if (w.type === 'route') {
    const blk = dir => { const r = routes[dir]; if (!r) return ''; const names = (w.blocks || {})[dir] || [];
      return `<h2>Blocks · ${r.label.toLowerCase()}, ${r.from} → ${r.to}</h2><div class="chips">${r.sections.filter(x => x.kind === 'push').map(x => `<button class="chipb${names.includes(x.name) ? ' on' : ''}" data-bd="${dir}" data-bn="${x.name}"><i></i>${shortSec(x.name)}<small>${km(x.s1 - x.s0)} km</small></button>`).join('')}</div>`; };
    const est = dir => routes[dir] ? ivPlan(routes[dir], w).reduce((a, x) => a + (x.sec.s1 - x.sec.s0), 0) : 0;
    body = `<div class="rowset">${stepper('Target low', 'watts', 'lo', 5, 100, 600, v => v, w)}${stepper('Target high', 'watts', 'hi', 5, 100, 600, v => v, w)}${stepper('Goal', 'min:s at threshold', 'goal', 60, 300, 3600, mm, w)}${stepper('Counts from', 'watts under the target', 'slack', 5, 0, 60, v => '−' + v, w)}${stepper('Power average', 'seconds', 'smooth', 1, 1, 30, v => v + ' s', w)}${stepper('Easy between', 'watts', 'restW', 10, 0, 300, v => v, w)}</div>
      ${blk('AM')}${blk('PM')}
      <p class="note">Ticked stretches start and end a block by themselves: ${km(est('AM'))} km of blocks in the morning, about ${fmtT(est('AM') / 12.5)} at threshold, and ${km(est('PM'))} km in the evening, about ${fmtT(est('PM') / 13.2)}. A tap on the interval screen starts a free block anywhere, on Kastelweg or early before a canal stretch, and a ticked stretch that begins while it runs joins it. Only seconds within ${w.slack} W of the target count towards the goal, so easing off at a crossing doesn't. A ticked stretch you don't push (traffic, an easy day) drops out after 45 s.</p>`;
  } else {
    body = `<div class="rowset">${stepper('Reps', 'per set', 'reps', 1, 1, 30, v => v, w)}${stepper('Sets', '', 'sets', 1, 1, 6, v => v, w)}${stepper('Work', 'min:s', 'work', w.work <= 60 ? 5 : 15, 10, 1800, sx, w)}${stepper('Recovery', 'between reps', 'rest', w.rest <= 60 ? 5 : 15, 5, 1800, sx, w)}${w.sets > 1 ? stepper('Set break', 'min:s', 'setRest', 15, 30, 1800, mm, w) : ''}${stepper('Target low', 'watts', 'lo', 5, 100, 900, v => v, w)}${stepper('Target high', 'watts', 'hi', 5, 100, 900, v => v, w)}${stepper('Power average', 'seconds', 'smooth', 1, 1, 30, v => v + ' s', w)}${stepper('Recovery power', 'watts', 'restW', 10, 0, 400, v => v, w)}</div>
      <h2>Next rep</h2><div class="rowset"><button class="btn small${!w.onTap ? ' go' : ''}" data-tap="0">On the clock</button><button class="btn small${w.onTap ? ' go' : ''}" data-tap="1">When I'm ready</button></div>
      <p class="note">"When I'm ready" waits after each recovery until you push (3 s over ${w.lo - 20} W) or tap, so a rep never starts at a crossing. A tap during a rep pauses it; stopping pauses it by itself, and it goes on when you roll and push again.</p>`;
  }
  el.innerHTML = `<h2>Session</h2>${seg}<h2>${w.name} · settings</h2>${body}<div class="rowset"><button class="btn go" id="w-go">${running ? 'Running · show it' : 'Start ' + w.name}</button><button class="btn warn" id="w-stop">Stop the session</button></div>`;
  bindSteppers();
  el.querySelectorAll('[data-ws]').forEach(b => b.addEventListener('click', () => { if (ivOn()) { toast('Stop the running session first'); return; } S.wks.sel = b.dataset.ws; if (iv.state === 'done') ivReset(); saveS(); presetsKey = ''; ivTrackKey = ''; paneWorkout(); }));
  el.querySelectorAll('[data-bd]').forEach(b => b.addEventListener('click', () => { w.blocks = w.blocks || {}; const L = w.blocks[b.dataset.bd] = w.blocks[b.dataset.bd] || [], n = b.dataset.bn, i = L.indexOf(n); if (i >= 0) L.splice(i, 1); else L.push(n); saveS(); presetsKey = ''; ivTrackKey = ''; paneWorkout(); }));
  el.querySelectorAll('[data-tap]').forEach(b => b.addEventListener('click', () => { w.onTap = b.dataset.tap === '1'; saveS(); paneWorkout(); }));
  $('w-go').addEventListener('click', () => { closeMenu(); if (!ride) newRide(); show('scr-int'); if (!ivOn()) { if (iv.state === 'done') ivReset(); ivStart(); } });
  $('w-stop').addEventListener('click', () => { if (ivOn()) { ivFinish(); toast('Session stopped'); } else ivReset(); paneWorkout(); });
}
function paneBike() {
  const el = $('pane'), bc = ride && ride.bike, w = W(), ex = bc && bc.n >= 90 ? bc.excess : null;
  const f1 = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1) + ' W';
  const cn = c => { const x = bc && bc.canalExcess(c); return x ? `${f1(x.ex)} <span class="lbl">(${x.n} s)</span>` : '–'; };
  el.innerHTML = `<h2>Live bike check</h2>
    <div class="bikehero"><div><span class="num ${ex == null ? '' : ex < 6 ? 's-on' : ex < 12 ? 'c-amber' : 's-high'}">${ex == null ? '–' : f1(ex).replace(' W', '')}</span><span class="unit">W</span></div>
      <div class="fl"><b>${ex == null ? 'Collecting' : (v => v[0].toUpperCase() + v.slice(1))(BikeCheck.verdict(ex))}</b>${bc ? bc.n + ' steady canal seconds' : 'Starts on the commute canals'}${ex != null && bc.recentExcess != null ? ' · last 5 min ' + f1(bc.recentExcess) : ''}</div></div>
    <div class="rowset">
      <div class="field"><div class="fl"><b>Netekanaal</b>vs best bike</div><div>${cn('Nete')}</div></div>
      <div class="field"><div class="fl"><b>Albertkanaal</b>vs best bike</div><div>${cn('Albert')}</div></div>
      <div class="field"><div class="fl"><b>P@45 this ride</b>8 °C morning-equivalent</div><div class="num" style="font-size:26px">${bc && bc.p45n != null && bc.n >= 90 ? Math.round(bc.p45n) + ' W' : '–'}</div></div>
      <div class="field"><div class="fl"><b>References</b>best 24–26 Nov · 1–4 Dec · 4–10 Nov</div><div class="num" style="font-size:20px;color:var(--dim)">202 · 215 · 223</div></div>
    </div>
    <h2>Conditions used</h2>
    <p class="note">${w ? `${w.T.toFixed(1)} °C, ${Math.round(w.p)} hPa, wind ${w.ws.toFixed(1)} m/s from ${compass(w.wd)} (${w.src}${demo ? '' : ', ' + new Date(w.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})` : 'No weather yet: the check needs one weather reading, which the app fetches when it has a connection.'}</p>
    <div class="rowset">${stepper('Rider weight', 'kg, without the bike (26.2 kg)', 'weight', 0.5, 50, 150, v => v.toFixed(1))}<button class="btn" id="b-wx">Update weather now</button></div>
    <p class="note">Same model as your ride reports: only steady canal seconds count (over 32 km/h, over 120 W, steady speed and heading), with the wind at 0.2 × the open wind and air density from the weather. Positive means more watts than the best bike of 24–26 November needed in these conditions. Scatter is about ±6 W per ride, so one ride is a hint and three rides are a verdict.</p>`;
  bindSteppers();
  $('b-wx').addEventListener('click', async () => { set('b-wx', 'Fetching…'); await refreshWeather(); paneBike(); });
}
let chainArm = null; // two-tap confirm for "Waxed" and "Fit"
function paneChain() {
  const el = $('pane'), c = chainNow(), cs = chainState(c), kmS = m => Math.round(m / 1000).toLocaleString('nl-BE');
  const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const arm = (k, i) => chainArm && chainArm.k === k && chainArm.i === i && now() - chainArm.t < 4000;
  el.innerHTML = `<h2>Fitted now</h2>
    <div class="chero ${cs}"><div class="ch-l"><span class="num">${kmS(c.mw)}</span><span class="unit">km</span></div>
      <div class="ch-m"><b>${esc(c.name)} · ${chainWord(c)}</b><span>${c.waxed ? 'Waxed ' + dayStr(c.waxed) : 'No wax logged yet'} · re-wax every ${S.chainKm} km · ${kmS(c.m)} km in total</span><div class="meter ${cs}"><i style="width:${Math.min(100, c.mw / (S.chainKm * 10))}%"></i></div></div>
      <div class="step"><button data-adj="-5">−</button><button data-adj="5">+</button></div></div>
    <h2>Your chains</h2>
    <div class="rowset">${CH.list.map((x, i) => `<div class="field chf${i === CH.fitted ? ' on' : ''}"><div class="fl"><b data-ren="${i}">${esc(x.name)}${i === CH.fitted ? ' <span class="tagf">fitted</span>' : ''}</b>${kmS(x.mw)} km since wax · ${x.waxed ? 'waxed ' + dayStr(x.waxed) : 'not waxed yet'}<br>${kmS(x.m)} km total · ${x.log.length} wax${x.log.length === 1 ? '' : 'es'}</div>
      <div class="cbtns">${i === CH.fitted ? '' : `<button class="btn small" data-fit="${i}">${arm('fit', i) ? 'Tap to confirm' : 'Fit'}</button>`}<button class="btn small" data-wax="${i}">${arm('wax', i) ? 'Tap to confirm' : 'Waxed'}</button></div></div>`).join('')}
      ${CH.list.length < 4 ? '<button class="btn" id="ch-add">Add a chain</button>' : ''}</div>
    <div class="rowset">${stepper('Re-wax every', 'km on the bike', 'chainKm', 50, 100, 2000)}</div>
    <p class="note">Counts the distance this app records while you ride, on whichever chain is marked fitted (demo rides don't count). Tap a chain's name to rename it, use − and + to correct the fitted chain by 5 km (for a ride recorded only on the Garmin, say), and tap "Waxed" when one comes out of the Memmert. The interval is yours to tune: start at ${S.chainKm} km and adjust once you see how the Silca wax holds up in the closed chain path.</p>`;
  bindSteppers();
  el.querySelectorAll('[data-adj]').forEach(b => b.addEventListener('click', () => { const d = +b.dataset.adj * 1000; c.mw = Math.max(0, c.mw + d); c.m = Math.max(0, c.m + d); saveCH(); paneChain(); renderGarage(); }));
  el.querySelectorAll('[data-wax]').forEach(b => b.addEventListener('click', () => {
    const i = +b.dataset.wax;
    if (!arm('wax', i)) { chainArm = { k: 'wax', i, t: now() }; paneChain(); return; }
    const x = CH.list[i]; x.log.push({ t: Date.now(), at: Math.round(x.m), ran: Math.round(x.mw) }); if (x.log.length > 60) x.log.shift();
    x.mw = 0; x.waxed = Date.now(); chainArm = null; saveCH(); toast(x.name + ' waxed · counter back to 0', 'ok'); paneChain(); renderGarage();
  }));
  el.querySelectorAll('[data-fit]').forEach(b => b.addEventListener('click', () => {
    const i = +b.dataset.fit;
    if (!arm('fit', i)) { chainArm = { k: 'fit', i, t: now() }; paneChain(); return; }
    chainCredit(true); CH.fitted = i; chainArm = null; saveCH(); toast(CH.list[i].name + ' is now fitted', 'ok'); paneChain(); renderGarage();
  }));
  el.querySelectorAll('[data-ren]').forEach(b => b.addEventListener('click', () => {
    const i = +b.dataset.ren, inp = document.createElement('input');
    inp.className = 'chname'; inp.value = CH.list[i].name; inp.maxLength = 24; b.replaceWith(inp); inp.focus(); inp.select();
    const done = () => { const v = inp.value.trim(); if (v) CH.list[i].name = v; saveCH(); paneChain(); renderGarage(); };
    inp.addEventListener('blur', done, { once: true }); inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); });
  }));
  const add = $('ch-add'); if (add) add.addEventListener('click', () => { CH.list.push(newChain('Chain ' + 'ABCD'[CH.list.length])); saveCH(); paneChain(); });
}
function paneSensors() {
  const el = $('pane');
  el.innerHTML = '<h2>Sensors</h2>' + ['power', 'hr', 'speed'].map(k => { const se = sensors[k];
    return `<div class="field"><div class="fl"><b>${se.spec.label}</b>${se.state === 'off' ? 'Not connected' : se.name + ' · ' + se.state + (se.battery != null ? ' · battery ' + se.battery + '%' : '')}</div><div class="step"><button class="btn small" data-c="${k}" style="width:auto;padding:0 14px">${se.state === 'on' ? 'Switch' : 'Connect'}</button>${se.device ? `<button class="btn small warn" data-f="${k}" style="width:auto;padding:0 14px">Forget</button>` : ''}</div></div>`; }).join('') +
    `<div class="field"><div class="fl"><b>Wheel size</b>circumference in mm · always fine-tuned from GPS</div><div class="step"><button data-circ="-5">−</button><output>${S.circ ? S.circ + ' mm' : 'learn'}</output><button data-circ="5">+</button></div></div>` +
    `<p class="note">Let the Garmin keep the pedals and strap on ANT+, so the phone can use Bluetooth. ${S.circ ? 'This is the starting value. While you ride, the HUD keeps fine-tuning it from GPS: every 1.5 km of clean riding above 20 km/h it moves the value 30 % towards what it measured.' : 'No wheel size yet, so speed comes from GPS until it is learned (about 800 m of clean riding above 20 km/h). Tap + to start from 1455 mm, the size of a 28-406 front wheel; it is fine-tuned from GPS either way.'}</p>`;
  el.querySelectorAll('[data-circ]').forEach(b => b.addEventListener('click', () => { const d = +b.dataset.circ; S.circ = !S.circ ? (d > 0 ? 1455 : 0) : Math.max(0, Math.min(2400, S.circ + d)); if (S.circ && S.circ < 1200) S.circ = 0; saveS(); paneSensors(); }));
  el.querySelectorAll('[data-c]').forEach(b => b.addEventListener('click', async () => { try { await sensors[b.dataset.c].pick(); } catch (e) {} paneSensors(); }));
  el.querySelectorAll('[data-f]').forEach(b => b.addEventListener('click', () => { sensors[b.dataset.f].forget(); paneSensors(); }));
}
function tilesNeeded() { return Object.values(routes).length ? corridorTiles(Object.values(routes)).length : '–'; }
async function downloadMap() {
  const st = $('dl-st'), m = $('dl-m'), n = $('dl-n');
  try {
    set(st, 'Reading map index…');
    const tj = await (await fetch(TILEJSON)).json(); const tpl = tj.tiles[0];
    const list = corridorTiles(Object.values(routes)); let done = 0, fail = 0;
    if (list.length > 3000) throw new Error('too many tiles');
    const q = list.slice();
    const worker = async () => { while (q.length) { const t = q.shift(); const [z, x, y] = t.split('/'); try { const r = await fetch(tpl.replace('{z}', z).replace('{x}', x).replace('{y}', y)); if (!r.ok && r.status !== 204) fail++; } catch (e) { fail++; } done++; m.style.width = (done / list.length * 100) + '%'; set(n, done + ' of ' + list.length + (fail ? ' · ' + fail + ' failed' : '')); } };
    set(st, 'Downloading…'); await Promise.all([worker(), worker(), worker(), worker()]);
    const d = new Date(); saveJSON('hud.offline', d.getDate() + '/' + (d.getMonth() + 1)); set(st, fail ? 'Done with gaps · try again on wifi' : 'Map saved for offline use');
  } catch (e) { set(st, 'Download failed · ' + (e.message || 'offline?')); }
}

/* ---------------- summary ---------------- */
function showSummary() {
  const r = match.route, sm = $('summary');
  set('s-title', r && ride.full ? (r.commute ? `${r.label} ride · ${r.from} → ${r.to}` : `${r.label} · ${r.from} → ${r.to}`) : 'Ride');
  set('s-time', fmtT(ride.total));
  const rec = $('s-rec');
  if (ride.firstRec) { rec.hidden = false; rec.className = 'pill neutral'; set(rec, 'First ride on this route · time saved'); }
  else if (ride.full) { rec.hidden = false; rec.className = 'pill ' + (ride.recDelta < 0 ? 'good' : 'bad'); set(rec, ride.newRecord ? `New record · ${fmtT(-ride.recDelta)} faster` : `${fmtT(Math.abs(ride.recDelta))} ${ride.recDelta < 0 ? 'faster' : 'slower'} than record ${fmtT(r.record.time)}`); }
  else rec.hidden = true;
  const ivp = $('s-iv'), ist = iv.key ? ivStats() : null;
  if (ist && ist.n) { ivp.hidden = false; set(ivp, isRoute() ? `${P_().name} · ${ist.n} block${ist.n === 1 ? '' : 's'} · ${fmtT(ist.on)} at threshold · ${ist.avg} W · ${ist.inb} % in band` : `${P_().name} · ${ist.n} reps · ${ist.avg} W avg`); }
  else ivp.hidden = true;
  if (ftp.res) { ivp.hidden = false; set(ivp, ftp.res.early ? `20-min test stopped at ${fmtT(ftp.res.el)} · ${ftp.res.avg} W avg` : `20-min test · ${ftp.res.avg} W average`); }
  const dist = r && ride.full ? r.total : ride.dist;
  set('s-dist', (dist / 1000).toFixed(1)); set('s-v', (dist / ride.total * 3.6).toFixed(1));
  set('s-w', ride.pwN ? Math.round(ride.pwSum / ride.pwN) : '–'); set('s-hr', ride.hrN ? Math.round(ride.hrSum / ride.hrN) : '–');
  const bc = ride.bike, ex = bc && bc.n >= 90 ? bc.excess : null;
  set('s-bike', ex == null ? '–' : (ex >= 0 ? '+' : '−') + Math.abs(ex).toFixed(1));
  $('s-bike').className = 'num ' + (ex == null ? '' : ex < 6 ? 's-on' : ex < 12 ? 'c-amber' : 's-high');
  const cap = x => x ? x[0].toUpperCase() + x.slice(1) : x, f1 = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1);
  const ne = bc && bc.canalExcess('Nete'), al = bc && bc.canalExcess('Albert');
  set('s-bikev', ex == null ? (bc ? 'Too few steady canal seconds' : 'Off the commute, no check') : cap(BikeCheck.verdict(ex)));
  set('s-bikes', ex == null ? 'Needs 90 s of steady riding on the canals' : `${ne ? 'Netekanaal ' + f1(ne.ex) : ''}${ne && al ? ' · ' : ''}${al ? 'Albertkanaal ' + f1(al.ex) : ''} · P@45 ${Math.round(bc.p45n)} W · ${bc.n} s`);
  const wa = ride.windN ? ride.windSum / ride.windN : null;
  set('s-wind', wa == null ? '–' : Math.abs(wa) < 0.5 ? 'Calm' : Math.round(Math.abs(wa) * 3.6) + ' km/h'); set('s-windv', wa == null || Math.abs(wa) < 0.5 ? 'on average' : wa > 0 ? 'avg headwind' : 'avg tailwind');
  const shown = ride.laps.filter(l => l.time > 5); document.querySelector('#summary .laps').classList.toggle('dense', shown.length > 6);
  $('s-laps').innerHTML = shown.map(l => `<tr class="${l.kind === 'easy' ? 'easy' : ''}"><td>${l.no}. ${l.name}${l.partial && l.k != null ? ' <span class="lbl">(part)</span>' : ''}</td><td><span class="num">${fmtT(l.time)}</span></td><td class="${l.newBest ? 'best' : ''}">${l.delta != null ? (l.newBest ? 'best ' : '') + fmtD(l.delta) : '–'}</td><td>${l.avgW != null ? l.avgW : '–'}</td><td>${l.dist > 0 ? (l.dist / l.time * 3.6).toFixed(1) : '–'}</td></tr>`).join('');
  $('s-data').hidden = demo || !REC.last;
  const sn = $('s-notes'); sn.hidden = !NOTES.length; set(sn, NOTES.length === 1 ? 'Send 1 note to Claude' : `Send ${NOTES.length} notes to Claude`);
  sm.hidden = false;
}
$('s-done').addEventListener('click', () => { $('summary').hidden = true; stopDemo(); ride = null; ivReset(); show('garage'); });


/* ---------------- voice notes ---------------- */
const NOTES = loadJSON('hud.notes', []);
const saveNotes = () => { saveJSON('hud.notes', NOTES); const c = $('b-mic-n'); if (c) { c.hidden = !NOTES.length; set(c, NOTES.length); } };
const escH = x => String(x).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const hhmm = ts => new Date(ts).toLocaleTimeString('nl-BE', { hour: '2-digit', minute: '2-digit' });
let recOn = false, recAcc = '', recSess = '', recInt = '', recObj = null, recT0 = 0, recCtx = null;
function micToggle() {
  if (recOn) { recOn = false; if (recObj) { try { recObj.stop(); } catch (e) { finishNote(); } } else finishNote(); return; }
  if (!SR) { toast('Voice notes need Chrome on Android', 'err'); return; }
  recOn = true; recAcc = recSess = recInt = ''; recT0 = Date.now();
  const g = live.gps;
  recCtx = { t: Date.now(), km: ride && ride.started ? Math.round(ride.dist / 100) / 10 : null, lat: g ? +g.lat.toFixed(5) : null, lon: g ? +g.lon.toFixed(5) : null, ride: ride && ride.started && !demo ? ride.t0 : null };
  micUI(true); startSess();
}
function startSess() {
  const r = new SR(); recObj = r; recSess = recInt = '';
  r.lang = S.voiceLang || 'en-US'; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
  r.onresult = e => {
    let fin = '', int = '';
    for (let i = 0; i < e.results.length; i++) { const x = e.results[i]; if (x.isFinal) fin += x[0].transcript + ' '; else int += x[0].transcript; }
    recSess = fin.trim(); recInt = int.trim();
    const all = [recAcc, recSess, recInt].filter(Boolean).join(' ');
    set('vnote-t', all ? (all.length > 150 ? '…' + all.slice(-150) : all) : 'Listening…');
  };
  r.onerror = e => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { recOn = false; toast('Microphone not allowed · check the app permission', 'err'); }
    else if (e.error === 'network') { recOn = false; toast('Voice notes need mobile data', 'err'); }
  };
  r.onend = () => {
    recAcc = [recAcc, recSess, recInt].filter(Boolean).join(' '); recSess = recInt = ''; recObj = null;
    // Android stops listening after a pause: keep going until you tap again (3 min at most)
    if (recOn && Date.now() - recT0 < 180000) { try { startSess(); return; } catch (e) {} }
    recOn = false; finishNote();
  };
  r.start();
}
function finishNote() {
  micUI(false); const txt = recAcc.trim(); recAcc = '';
  if (!txt) { toast('Nothing heard'); return; }
  NOTES.push(Object.assign({}, recCtx, { text: txt })); saveNotes();
  toast(`Note saved · ${NOTES.length} waiting for Claude`, 'ok');
}
function micUI(on) { $('b-mic').classList.toggle('rec', on); $('vnote').hidden = !on; if (on) set('vnote-t', 'Listening…'); }
function notesText(list) {
  const days = {};
  list.forEach(n => { const d = new Date(n.t).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }); (days[d] = days[d] || []).push(n); });
  return 'Voice notes I recorded on the velomobile:\n' + Object.entries(days).map(([d, ns]) => '\n' + d + '\n' + ns.map(n => `- ${hhmm(n.t)}${n.km != null ? ' (km ' + n.km.toFixed(1) + ')' : ''}: ${n.text}`).join('\n')).join('\n');
}
async function shareNotes() {
  if (!NOTES.length) { toast('No notes yet'); return; }
  const text = notesText(NOTES);
  if (navigator.share) {
    try { await navigator.share({ title: 'Ride notes', text }); toast('Sent · clear them under Menu → Notes when done', 'ok'); return; }
    catch (e) { if (e && e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(text); toast('Notes copied · paste them into Claude', 'ok'); } catch (e) { toast('Could not share the notes', 'err'); }
}
function paneNotes() {
  const el = $('pane'), lang = S.voiceLang || 'en-US';
  el.innerHTML = `<h2>Voice notes · ${NOTES.length}</h2>
    ${NOTES.length ? `<div class="nlist">${NOTES.slice().reverse().map(n => `<div class="field"><b>${escH(n.text)}</b><span>${dayStr(n.t)} ${hhmm(n.t)}${n.km != null ? ' · km ' + n.km.toFixed(1) : ''}</span></div>`).join('')}</div>`
      : '<p class="note">No notes yet. On the map screen tap NOTE, talk, and tap it again to stop. Each note is kept here until you clear it.</p>'}
    <div class="rowset"><button class="btn go" id="n-send">Send to Claude</button><button class="btn warn" id="n-clear">Clear all notes</button></div>
    <p class="note">Send opens Android's share menu: pick the Claude app and the notes land in a new chat, with time and km for each one.</p>
    <h2>Speech language</h2>
    <div class="rowset">${[['en-US', 'English'], ['nl-BE', 'Nederlands']].map(([k, v]) => `<button class="btn small" data-lang="${k}" style="${lang === k ? 'border-color:var(--cyan)' : ''}">${v}</button>`).join('')}</div>
    <p class="note">The phone turns your speech into text while you talk, so it needs mobile data. It keeps listening through pauses until you tap NOTE again (3 minutes at most).</p>`;
  $('n-send').addEventListener('click', shareNotes);
  let armed = false;
  $('n-clear').addEventListener('click', e => {
    if (!NOTES.length) return;
    if (!armed) { armed = true; e.currentTarget.textContent = 'Tap again to clear'; return; }
    NOTES.length = 0; saveNotes(); paneNotes(); toast('Notes cleared');
  });
  el.querySelectorAll('[data-lang]').forEach(b => b.addEventListener('click', () => { S.voiceLang = b.dataset.lang; saveS(); paneNotes(); }));
}
$('b-mic').addEventListener('click', micToggle);
$('b-lap').addEventListener('click', manualLap);
$('s-notes').addEventListener('click', shareNotes);
setInterval(() => { $('b-lap').classList.toggle('dim', !(ride && ride.started && !ride.done)); }, 500);
saveNotes();


/* ---------------- ride recorder: every second + the phone's motion sensors ---------------- */
if (S.pFront == null) S.pFront = 8.0; if (S.pRear == null) S.pRear = 5.4;
const MO = { n: 0, na: 0, nr: 0, ax: 0, ay: 0, az: 0, gx: 0, gy: 0, gz: 0, m: 0, m2: 0, mx: -1e9, mn: 1e9, ra: 0, rb: 0, rg: 0, hz: 0, t: performance.now() };
window.addEventListener('devicemotion', e => {
  const a = e.acceleration, g = e.accelerationIncludingGravity, r = e.rotationRate;
  if (!g || g.x == null) return;
  MO.n++; MO.gx += g.x; MO.gy += g.y; MO.gz += g.z;
  const m = Math.hypot(g.x, g.y, g.z); MO.m += m; MO.m2 += m * m; if (m > MO.mx) MO.mx = m; if (m < MO.mn) MO.mn = m;
  if (a && a.x != null) { MO.na++; MO.ax += a.x; MO.ay += a.y; MO.az += a.z; }
  if (r && r.alpha != null) { MO.nr++; MO.ra += r.alpha; MO.rb += r.beta; MO.rg += r.gamma; }
});
function moTake() {   // per-second summary of ~60 samples, then reset
  const o = MO, now_ = performance.now(), dt = (now_ - o.t) / 1000; o.t = now_;
  if (!o.n) return null;
  const f = (v, d = 3) => Math.round(v * 10 ** d) / 10 ** d, mean = o.m / o.n;
  const out = { ax: o.na ? f(o.ax / o.na) : null, ay: o.na ? f(o.ay / o.na) : null, az: o.na ? f(o.az / o.na) : null,
    gx: f(o.gx / o.n), gy: f(o.gy / o.n), gz: f(o.gz / o.n), vib: f(Math.sqrt(Math.max(0, o.m2 / o.n - mean * mean))), pp: f(o.mx - o.mn),
    ra: o.nr ? f(o.ra / o.nr, 2) : null, rb: o.nr ? f(o.rb / o.nr, 2) : null, rg: o.nr ? f(o.rg / o.nr, 2) : null, hz: Math.round(o.n / Math.max(dt, 0.2)) };
  MO.hz = out.hz;
  Object.assign(o, { n: 0, na: 0, nr: 0, ax: 0, ay: 0, az: 0, gx: 0, gy: 0, gz: 0, m: 0, m2: 0, mx: -1e9, mn: 1e9, ra: 0, rb: 0, rg: 0 });
  return out;
}
setInterval(() => { if (!(ride && ride.started && !ride.done && REC.id)) moTake(); }, 1000);   // keep windows at 1 s when not recording
const COLS = ['time_ms', 'elapsed_s', 'lat', 'lon', 'gps_acc_m', 'gps_speed_ms', 'speed_ms', 'speed_src', 'dist_m', 'route_s_m', 'lap', 'power_w', 'cadence_rpm', 'hr_bpm', 'wheel_speed_ms', 'heading_deg', 'wind_ms', 'wind_from_deg', 'headwind_ms', 'acc_x', 'acc_y', 'acc_z', 'grav_x', 'grav_y', 'grav_z', 'vib_rms', 'vib_pp', 'rot_alpha', 'rot_beta', 'rot_gamma', 'motion_hz', 'interval'];
const REC = { id: null, rows: [], chunk: 0, meta: null, q: Promise.resolve(), last: null };
let dbP = null;
function db() {
  return dbP || (dbP = new Promise((res, rej) => {
    const q = indexedDB.open('hud-rides', 1);
    q.onupgradeneeded = () => { const d = q.result; d.createObjectStore('rides', { keyPath: 'id' }); d.createObjectStore('chunks', { keyPath: ['id', 'i'] }); };
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  }));
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction(store, mode); const r = fn(t.objectStore(store)); t.oncomplete = () => res(r && r.result); t.onerror = () => rej(t.error); });
}
const put = (store, v) => tx(store, 'readwrite', o => o.put(v));
const later = fn => { REC.q = REC.q.then(fn).catch(e => console.warn('recorder', e)); return REC.q; };
function recStart(t) {
  REC.id = t; REC.rows = []; REC.chunk = 0;
  REC.meta = { id: t, t0: t, version: VERSION, dir: match.route ? match.route.dir : null, chain: chainNow().name, front: S.pFront, rear: S.pRear, weight: S.weight, n: 0, done: false };
  const meta = Object.assign({}, REC.meta); later(() => put('rides', meta)); later(prune);
}
function recRow(t, s, p1) {
  const g = live.gps && t - live.gpsT < 3000 ? live.gps : null, wxx = W(), hd = travelHead(), mo = moTake() || {};
  const r1 = (v, d = 1) => v == null || isNaN(v) ? null : Math.round(v * 10 ** d) / 10 ** d;
  REC.rows.push([t, r1((t - ride.t0) / 1000, 0), g ? r1(g.lat, 6) : null, g ? r1(g.lon, 6) : null, g ? r1(g.acc, 1) : null, g ? r1(live.gv, 2) : null,
    r1(live.v, 2), live.vsrc, r1(ride.dist, 1), s == null ? null : r1(s, 1), ride.laps.length, p1, live.cad, live.hr != null && t - live.hrT < 5000 ? live.hr : null,
    live.wv == null ? null : r1(live.wv, 2), hd == null ? null : r1(hd, 0), wxx ? r1(wxx.ws, 2) : null, wxx ? r1(wxx.wd, 0) : null, wxx && hd != null ? r1(headComp(wxx, hd), 2) : null,
    mo.ax, mo.ay, mo.az, mo.gx, mo.gy, mo.gz, mo.vib, mo.pp, mo.ra, mo.rb, mo.rg, mo.hz, ftpCode() || ivCode()]);
  REC.meta.n++;
  if (REC.rows.length >= 15) recFlush();
}
function recFlush() {
  if (!REC.id) return REC.q;
  const id = REC.id, rows = REC.rows, i = rows.length ? REC.chunk++ : null, meta = Object.assign({}, REC.meta); REC.rows = [];
  return later(async () => { if (i != null) await put('chunks', { id, i, rows }); await put('rides', meta); });
}
function recFinish() {
  Object.assign(REC.meta, { done: true, total: ride.total, dist: Math.round(ride.dist), avgW: ride.pwN ? Math.round(ride.pwSum / ride.pwN) : null, full: !!ride.full });
  recFlush(); REC.last = REC.id; REC.id = null;
}
document.addEventListener('visibilitychange', () => { if (document.hidden) recFlush(); });
async function prune() {   // keep the newest 40 rides
  const all = (await tx('rides', 'readonly', o => o.getAll())) || [];
  const old = all.sort((a, b) => b.id - a.id).slice(40);
  for (const r of old) { await tx('chunks', 'readwrite', o => o.delete(IDBKeyRange.bound([r.id, 0], [r.id, 1e9]))); await tx('rides', 'readwrite', o => o.delete(r.id)); }
}
async function rideCSV(id) {
  await recFlush();
  const meta = await tx('rides', 'readonly', o => o.get(id));
  const chunks = (await tx('chunks', 'readonly', o => o.getAll(IDBKeyRange.bound([id, 0], [id, 1e9])))) || [];
  chunks.sort((a, b) => a.i - b.i);
  const head = ['# Alpha HUD ride log', `# app ${meta.version}`, `# start ${new Date(meta.t0).toISOString()} (local ${new Date(meta.t0).toLocaleString('nl-BE')})`,
    `# route ${meta.dir || 'off the commute'}`, `# chain ${meta.chain}`, `# tyres front ${meta.front} bar, rear ${meta.rear} bar`, `# rider weight setting ${meta.weight} kg`,
    `# finished ${meta.done ? 'yes' : 'no (app closed during the ride)'}`,
    '# motion: phone axes as Android reports them, 1-second means; acc_* without gravity, grav_* with gravity (gives the mount angle);',
    '# vib_rms = standard deviation of |acceleration incl. gravity| within the second (road roughness), vib_pp = its peak-to-peak; rot_* in deg/s',
    COLS.join(',')];
  return head.concat(chunks.flatMap(c => c.rows).map(r => r.map(v => v == null ? '' : v).join(','))).join('\n') + '\n';
}
async function shareRide(id) {
  try {
    const csv = await rideCSV(id), d = new Date(id), p2 = n => String(n).padStart(2, '0');
    const name = `alpha-ride-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}.csv`;
    const file = new File([csv], name, { type: 'text/csv' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000); toast('Saved to Downloads · ' + name, 'ok');
  } catch (e) { toast('Could not export the ride', 'err'); }
}
async function paneRides() {
  const el = $('pane'); let rides = [];
  try { rides = ((await tx('rides', 'readonly', o => o.getAll())) || []).sort((a, b) => b.id - a.id); } catch (e) {}
  const dur = r => r.total ? fmtT(r.total) : fmtT(r.n);
  el.innerHTML = `<h2>Motion sensors</h2><div class="field"><div class="fl"><b>${MO.hz ? 'Working · ' + MO.hz + ' readings a second' : 'No readings yet'}</b>Logged every second with your ride: road vibration, acceleration, mount angle and turning</div></div>
    <h2>Tyre pressures for the next rides</h2><div class="rowset">${stepper('Front', 'bar', 'pFront', 0.05, 3, 10, v => v.toFixed(2))}${stepper('Rear', 'bar', 'pRear', 0.05, 2, 10, v => v.toFixed(2))}</div>
    <h2>Recorded rides · ${rides.length}</h2>
    ${rides.length ? `<div class="nlist">${rides.map(r => `<div class="field" style="display:flex"><div class="fl" style="flex:1"><b>${dayStr(r.t0)} ${hhmm(r.t0)} · ${routes[r.dir] ? routes[r.dir].from + ' → ' + routes[r.dir].to : 'Free ride'}</b><span>${dur(r)} · ${r.dist != null ? (r.dist / 1000).toFixed(1) + ' km · ' : ''}${r.avgW != null ? r.avgW + ' W · ' : ''}${r.n} s logged${r.done ? '' : ' · unfinished'}</span></div><button class="btn small" data-share="${r.id}" style="flex:none">Share file</button></div>`).join('')}</div>`
      : '<p class="note">No rides recorded yet. Every ride is logged second by second from the moment the clock starts, and kept here (the newest 40).</p>'}
    <p class="note">Share file opens Android's share menu with a CSV of the whole ride (power, heart rate, cadence, GPS, wind and the motion data). Send it to Claude for the ride analysis.</p>`;
  bindSteppers({ pFront: v => v.toFixed(2), pRear: v => v.toFixed(2) });
  el.querySelectorAll('[data-share]').forEach(b => b.addEventListener('click', () => shareRide(+b.dataset.share)));
}
$('s-data').addEventListener('click', () => { if (REC.last) shareRide(REC.last); });


/* ---------------- pre-ride check: one glance before Start riding ---------------- */
if (S.pAt == null) S.pAt = 0;
async function paneCheck() {
  const el = $('pane'), t = Date.now();
  let bat = null; try { if (navigator.getBattery) bat = await navigator.getBattery(); } catch (e) {}
  if (menuPane !== 'check') return;
  const row = (st, title, sub, btn = '') => `<div class="field ck ${st}"><i></i><div class="fl" style="flex:1"><b>${title}</b>${sub}</div>${btn}</div>`;
  const sOn = k => sensors[k].state === 'on', fresh = (v, tt, ms) => v != null && t - tt < ms;
  const pw = sOn('power') && fresh(live.p, live.pT, 6000), hr = sOn('hr') && fresh(live.hr, live.hrT, 8000);
  const g = live.gps && t - live.gpsT < 10000 ? live.gps : null;
  const days = S.pAt ? Math.floor((t - S.pAt) / 864e5) : null, c = chainNow(), cs = chainState(c), off = loadJSON('hud.offline', null), w = W();
  const rows = [
    row(pw ? 'ok' : 'bad', 'Power meter', pw ? `${live.p} W · connected` : 'Not connected · pedal once, or tap Connect', pw ? '' : '<button class="btn small" data-con="power">Connect</button>'),
    row(hr ? 'ok' : 'warn', 'Heart rate', hr ? `${live.hr} bpm · connected` : 'Not connected', hr ? '' : '<button class="btn small" data-con="hr">Connect</button>'),
    row(g && g.acc < 20 ? 'ok' : g ? 'warn' : 'bad', 'GPS', g ? `±${Math.round(g.acc)} m${match.route ? (match.route.commute ? ' · on the commute, ' + match.route.label.toLowerCase() : ' · on the route ' + match.route.from + ' → ' + match.route.to) : ' · off the commute'}` : 'No fix yet · step outside for a moment'),
    row(bat == null ? 'warn' : bat.charging || bat.level >= 0.6 ? 'ok' : bat.level >= 0.35 ? 'warn' : 'bad', 'Phone battery', bat == null ? 'Unknown' : `${Math.round(bat.level * 100)} %${bat.charging ? ' · charging' : bat.level < 0.6 ? ' · the screen, GPS and cold use about 25 % per commute' : ''}`),
    row(days == null ? 'warn' : days <= 3 ? 'ok' : 'warn', 'Tyre pressures', `${S.pFront.toFixed(2)} / ${S.pRear.toFixed(2)} bar · ${days == null ? 'not checked yet' : days === 0 ? 'checked today' : 'checked ' + days + ' day' + (days > 1 ? 's' : '') + ' ago'}`, '<button class="btn small" id="ck-p">Checked now</button>'),
    row(cs === 'good' ? 'ok' : cs === 'warn' ? 'warn' : 'bad', 'Chain', `${esc2(c.name)} · ${Math.round(c.mw / 1000)} of ${S.chainKm} km since wax · ${chainWord(c).toLowerCase()}`),
    row(off ? 'ok' : 'warn', 'Offline map', off ? 'Saved ' + off : 'Not downloaded · Menu → Offline map, on wifi'),
    row(w && wxFresh() ? 'ok' : 'warn', 'Weather', w ? `${w.T.toFixed(1)} °C · wind ${compass(w.wd)} ${Math.round(w.ws * 3.6)} km/h${wxFresh() ? '' : ' · older than 3 h'}` : 'No reading yet'),
  ];
  const bad = rows.filter(r => r.includes('ck bad')).length;
  el.innerHTML = `<div class="rowset"><button class="btn go" id="ck-go">${bad ? 'Start anyway' : 'Start riding'}</button><button class="btn" id="ck-re">Check again</button></div>
    <h2>Route for this ride</h2><div class="rowset rsel">${[['auto', 'Commute (auto)'], ...Object.keys(routes).filter(k => !routes[k].commute).map(k => [k, routes[k].gpx ? esc2(routes[k].label) + ' · ' + km(routes[k].total) + ' km' : routes[k].from + ' → ' + routes[k].to])].map(([k, nm]) => `<button class="btn small${(S.routeSel || 'auto') === k ? ' go' : ''}" data-rsel="${k}">${nm}</button>`).join('')}</div>
    <p class="note">A picked route counts for one ride only, then the HUD goes back to matching the commute.</p>
    <div class="rowset"><button class="btn" id="gpx-add">+ Import GPX</button>${Object.keys(routes).some(k => routes[k].gpx) ? '<button class="btn" id="gpx-del">' + (gpxDel ? 'Done' : 'Delete a route') + '</button>' : ''}</div>
    ${gpxDel ? `<p class="note">Tap a route to delete it from this phone.</p><div class="rowset rsel">${Object.keys(routes).filter(k => routes[k].gpx).map(k => `<button class="btn small warn" data-gdel="${k}">✕ ${esc2(routes[k].label)}</button>`).join('')}</div>` : ''}
    <input type="file" id="gpx-file" hidden>
    <h2>Pre-ride check${bad ? ` · ${bad} to fix` : ' · all good'}</h2><div class="cklist">${rows.join('')}</div>
    <h2>Tyre pressures</h2><div class="rowset">${stepper('Front', 'bar', 'pFront', 0.05, 3, 10, v => v.toFixed(2))}${stepper('Rear', 'bar', 'pRear', 0.05, 2, 10, v => v.toFixed(2))}</div>`;
  bindSteppers();
  $('ck-go').addEventListener('click', goRide);
  $('ck-re').addEventListener('click', () => paneCheck());
  $('ck-p').addEventListener('click', () => { S.pAt = Date.now(); saveS(); paneCheck(); });
  $('gpx-add').addEventListener('click', () => $('gpx-file').click());
  $('gpx-file').addEventListener('change', async e => { const f = e.target.files[0]; if (!f) return;
    try { const r = await importGpx(f); toast(`${r.label} · ${km(r.total)} km · ${r.bends.length} bends`, 'ok'); } catch (x) { toast(x.message || 'Could not read this file', 'err'); }
    paneCheck(); });
  if ($('gpx-del')) $('gpx-del').addEventListener('click', () => { gpxDel = !gpxDel; paneCheck(); });
  el.querySelectorAll('[data-gdel]').forEach(b => b.addEventListener('click', () => { if (match.route === routes[b.dataset.gdel] && ride && ride.started && !ride.done) { toast('You are riding this route now', 'err'); return; } deleteGpx(b.dataset.gdel); gpxDel = Object.keys(routes).some(k => routes[k].gpx); paneCheck(); }));
  el.querySelectorAll('[data-rsel]').forEach(b => b.addEventListener('click', () => { S.routeSel = b.dataset.rsel; saveS();
    if (match.route && (S.routeSel === 'auto' ? !match.route.commute : match.route.dir !== S.routeSel)) { match.route = null; match.s = null; match.i = -1; match.li = -1; match.off = 0; renderGarage(); }
    toast(S.routeSel === 'auto' ? 'Route · commute, matched automatically' : 'Route · ' + routes[S.routeSel].label, 'ok'); paneCheck(); }));
  el.querySelectorAll('[data-con]').forEach(b => b.addEventListener('click', () => (se => se.device ? se.connect() : se.pick())(sensors[b.dataset.con]).then(() => paneCheck()).catch(() => toast('Not connected', 'err'))));
}
let gpxDel = false;
const esc2 = x => String(x).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

/* ---------------- boot ---------------- */
async function boot() {
  mapv = new MapView($('mapbox'), $('mapcv'), $('aheadcv'));
  fit();
  try {
    const D = await (await fetch('data/route.json')).json();
    for (const dir of Object.keys(D.dirs)) routes[dir] = new Route(dir, D.dirs[dir], D.lat0);
    for (const dir of Object.keys(routes)) routes[dir].stops = (STOPS[dir] || []).map(([s, label, kind]) => ({ s, label, kind }));
    loadGpxRoutes();
    applySavedBests();
  } catch (e) { toast('Route data missing', 'err'); }
  renderGarage();
  for (const k in sensors) sensors[k].restore().catch(() => {});
  setInterval(() => { if (!demo) second(); }, 1000);
  if (!qs.get('demo')) { refreshWeather(); setInterval(refreshWeather, 10 * 60e3); }
  requestAnimationFrame(loop);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  // test hooks: ?demo=10&seek=1800&screen=scr-map
  if (qs.get('demo')) { await startDemo(+qs.get('demo'), +(qs.get('seek') || 0)); if (qs.get('screen')) show(qs.get('screen')); if (qs.get('iv')) { ivStart(qs.get('wk')); for (let i = 0; i < +qs.get('iv') && demo; i++) demoStep(true); } render(true); }
  else startGPS();
  if (qs.get('menu')) { openMenu(); pane(qs.get('menu')); }
  window.__hud = { importGpx, S, beepLog, actx: () => actx, ftp: () => ftp, ftpStart, ftpTap, ride: () => ride, match, routes, iv: () => iv, ivTap, ivStart, live, finishRide, show, demoStep, REC, rideCSV, MO, onPos };
}
boot();
