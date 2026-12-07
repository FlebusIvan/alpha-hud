import { Route, hav } from './route.js';
import { Sensor } from './ble.js';
import { MapView, corridorTiles, TILEJSON } from './map.js';
import { BikeCheck, fetchWeather, headComp, windWatts, compass, BIKE } from './physics.js';

const VERSION = '1.3.0';
const $ = id => document.getElementById(id);
const stage = $('stage');
const qs = new URLSearchParams(location.search);

/* ---------------- settings ---------------- */
const DEF = { bandLo: 195, bandHi: 205, cadLo: 78, cadHi: 82, autolapKm: 5, aLat: 2.0, circ: 0, weight: 101.9, chainKm: 500,
  wk: { name: 'VO2 max', reps: 5, work: 180, rest: 180, lo: 315, hi: 330, restW: 150 }, demoSpeed: 10 };
function loadJSON(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
const S = Object.assign({}, DEF, loadJSON('hud.settings', {})); S.wk = Object.assign({}, DEF.wk, S.wk || {});
const saveS = () => saveJSON('hud.settings', S);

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
addEventListener('resize', () => setTimeout(fit, 50));

/* ---------------- time base (live or demo) ---------------- */
let demo = null;                               // {data, i, speed, timer}
const now = () => demo ? demo.t : Date.now();

/* ---------------- data ---------------- */
let routes = {}, mapv = null;
const live = { p: null, pT: 0, hr: null, hrT: 0, cad: null, cadT: 0, wv: null, wT: 0, gps: null, gpsT: 0, gv: null, v: null, vsrc: 'GPS' };
const buf = [];                                 // last 30 s of 1 Hz power
let ride = null;                                // current ride (created on Start)
let iv = { state: 'idle', rep: 0, t0: 0, dur: 0, avgs: [], sum: 0, n: 0 };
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
    calib.revs += revs;
  },
  status() { renderSensors(); },
};
const sensors = { power: new Sensor('power', sink), hr: new Sensor('hr', sink), speed: new Sensor('speed', sink) };
const calib = { revs: 0, dist: 0 };           // wheel circumference auto calibration against GPS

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
    if ((acc || 5) < 15 && spd > 5.5 && live.wv != null && now() - live.wT < 2000) calib.dist += d; else calib.revs = calib.dist = 0, calib.reset = true;
  }
  if (head != null && !isNaN(head) && spd > 2) lastFix.head = head * Math.PI / 180;
  live.gps = lastFix; live.gpsT = t; live.gv = spd || 0;
  if (mapv) mapv.pushTrail(lat, lon);
  matchRoute(lat, lon, t);
  if (!gpsSeen) { gpsSeen = true; renderGarage(); if (!demo && !wxFresh()) refreshWeather(); }
}
let gpsSeen = false;

/* ---------------- route matching ---------------- */
const match = { route: null, s: null, i: -1, off: 0, sT: 0, sPrev: null, sPrevT: 0 };
function matchRoute(lat, lon, t) {
  const r = match.route;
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
  for (const dir of ['AM', 'PM']) {
    const r = routes[dir]; if (!r) continue;
    const p = r.project(lat, lon, -1); if (p.d > 50) continue;
    let score = p.s;                               // prefer being near a route's start
    if (lastFix && lastFix.head != null && live.gv > 2) {
      let dh = Math.abs(((r.headingAt(p.s) - lastFix.head) * 180 / Math.PI) % 360); if (dh > 180) dh = 360 - dh;
      score = dh < 60 ? -1e6 + p.s : 1e6;
    } else if (p.s > 400) score = (new Date().getHours() < 12) === (dir === 'AM') ? 1e5 : 2e5;
    if (!best || score < best.score) best = { dir, p, score };
  }
  if (best && (best.score < 1e6)) setRoute(routes[best.dir], best.p, t);
}
function setRoute(r, p, t) {
  if (match.route !== r) { match.route = r; buildTrack(r); mapv && mapv.setRoute(r); renderGarage(); }
  match.s = p.s; match.i = p.i; match.sT = t; match.off = 0;
}

/* ---------------- ride ---------------- */
function newRide() {
  ride = { started: false, t0: null, sStart: null, dist: 0, laps: [], secs: [], pwSum: 0, pwN: 0, hrSum: 0, hrN: 0, still: 0, done: false, bike: null, windSum: 0, windN: 0 };
}
function startRide(t) {
  ride.started = true; ride.t0 = t; ride.sStart = match.s;
  openLap(t, match.s);
}
function openLap(t, s) {
  const r = match.route;
  let lap;
  if (r && s != null) {
    const k = r.sectionAt(s), sec = r.sections[k];
    const into = Math.max(0, s - sec.s0);
    lap = { k, name: sec.name, s0: sec.s0, s1: sec.s1, tStart: t, sStart: s, partial: into > 400, off: into > 0 ? r.bestLapAt(k, into) : 0, best: sec.best };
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
    lap.delta = lap.time + (lap.off || 0) - r.sections[lap.k].best;
    if (lap.delta < 0) { if (!demo) saveBestLap(r, lap); lap.newBest = true; }
  }
  if (!lap.final) toast(`${lap.name} ${fmtT(lap.time)}${lap.delta != null ? ' · ' + fmtD(lap.delta) : ''}${lap.avgW != null ? ' · ' + lap.avgW + ' W' : ''}${lap.newBest ? ' · best lap!' : ''}`, lap.newBest || (lap.delta != null && lap.delta < 0) ? 'ok' : '');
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
  const r = match.route; ride.total = (t - ride.t0) / 1000;
  if (r && ride.sStart != null && ride.sStart < 400 && match.s != null && match.s > r.total - 150) {
    ride.full = true; ride.recDelta = ride.total + r.recordAt(ride.sStart) - r.record.time;
    if (ride.recDelta < 0) { if (!demo) saveRecord(r); ride.newRecord = true; }
  }
  chainCredit(true);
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
  all[r.dir].sections[lap.k] = { best: lap.time, profile: prof }; saveJSON('hud.bests', all);
}
function saveRecord(r) {
  const prof = profileFrom(0, r.total, ride.t0); prof[prof.length - 1] = Math.round(ride.total);
  r.record = { time: ride.total, profile: prof };
  const all = loadJSON('hud.bests', {}); all[r.dir] = all[r.dir] || { sections: {} }; all[r.dir].record = r.record; saveJSON('hud.bests', all);
}
function applySavedBests() {
  const all = loadJSON('hud.bests', {});
  for (const dir in all) { const r = routes[dir]; if (!r) continue;
    for (const k in (all[dir].sections || {})) { const v = all[dir].sections[k]; if (r.sections[k] && v.best < r.sections[k].best) Object.assign(r.sections[k], v); }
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
  const wheelOk = sensors.speed.state === 'on' && live.wv != null;
  if (demo) { live.v = demo.v; live.vsrc = 'demo'; }
  else if (wheelOk) { live.v = live.wv; live.vsrc = 'wheel'; }
  else { live.v = live.gps && t - live.gpsT < 5000 ? live.gv : (live.gps ? 0 : null); live.vsrc = 'GPS'; }
  // wheel calibration: after 1.5 km of clean GPS + wheel data
  if (calib.dist > 1500 && calib.revs > 0) { const c = calib.dist / calib.revs * 1000; if (c > 1200 && c < 2400) { S.circ = S.circ ? Math.round(S.circ * 0.7 + c * 0.3) : Math.round(c); saveS(); } calib.dist = calib.revs = 0; }
  if (!ride) return;
  const v = live.v || 0;
  if (!ride.started && !ride.done && v > 1.7) startRide(t);
  if (!ride.started || ride.done) return;
  chainCredit(false);
  const s = match.route ? match.s : null;
  ride.secs.push({ t, s });
  if (ride.secs.length > 8000) ride.secs.shift();
  if (p1 != null) { ride.pwSum += p1; ride.pwN++; }
  if (live.hr != null && t - live.hrT < 5000) { ride.hrSum += live.hr; ride.hrN++; }
  // live bike check (same method as the ride reports) and wind along the way
  const hdeg = travelHead();
  if (match.route && !ride.bike) ride.bike = new BikeCheck(match.route.dir, W(), S.weight + BIKE);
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
      lap = { k, name: sec.name, s0: sec.s0, s1: sec.s1, tStart: tc, sStart: sec.s0, partial: false, best: sec.best, pw: 0, n: 0, hr: 0, hn: 0, no: ride.laps.length + 1, distStart: ride.dist };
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
}

/* ---------------- intervals ---------------- */
function ivStart() {
  if (iv.state !== 'idle' && iv.state !== 'done') return;
  iv = { state: 'lead', rep: 0, t0: now(), dur: 5, avgs: [], sum: 0, n: 0 };
  toast(`${S.wk.name} starts in 5 s`, 'ok'); render(true);
}
function ivStop() { iv = { state: 'idle', rep: 0, t0: 0, dur: 0, avgs: [], sum: 0, n: 0 }; render(true); }
function ivTick(t, p) {
  if (iv.state === 'idle' || iv.state === 'done') return;
  if ((iv.state === 'work') && p != null) { iv.sum += p; iv.n++; }
  if ((t - iv.t0) / 1000 < iv.dur) return;
  if (iv.state === 'lead') { iv.state = 'work'; iv.rep = 1; iv.t0 = t; iv.dur = S.wk.work; iv.sum = iv.n = 0; toast('Go · rep 1', 'ok'); }
  else if (iv.state === 'work') {
    iv.avgs.push(iv.n ? Math.round(iv.sum / iv.n) : 0);
    if (iv.rep >= S.wk.reps) { iv.state = 'done'; toast(`Set done · avg ${Math.round(iv.avgs.reduce((a, b) => a + b, 0) / iv.avgs.length)} W`, 'ok'); }
    else { iv.state = 'rest'; iv.t0 = t; iv.dur = S.wk.rest; toast(`Rep ${iv.rep} · ${iv.avgs[iv.avgs.length - 1]} W · recover`, 'ok'); }
  } else if (iv.state === 'rest') { iv.state = 'work'; iv.rep++; iv.t0 = t; iv.dur = S.wk.work; iv.sum = iv.n = 0; toast('Go · rep ' + iv.rep, 'ok'); }
}

/* ---------------- demo player ---------------- */
async function startDemo(speed, seek = 0) {
  const data = await (await fetch(qs.get('demofile') === 'pm' ? 'data/demo_pm.json' : 'data/demo.json')).json();
  const sh = +(qs.get('shift') || 0); if (sh) data.location = data.location.map(([a, b]) => [a + sh, b]);
  stopDemo(); match.route = null; match.s = null; match.i = -1;
  const pm = qs.get('demofile') === 'pm';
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
const ORDER = ['scr-main', 'scr-map', 'scr-int'];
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
    if (screen === 'scr-int' && (iv.state === 'idle' || iv.state === 'done')) ivStart();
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
  if (lap.k != null && !lap.partial && r && s != null && s - lap.s0 > 50) delta = el + (lap.off || 0) - r.bestLapAt(lap.k, s - lap.s0);
  return { lap, el, delta, avgW: lap.n ? Math.round(lap.pw / lap.n) : null, left: lap.k != null && s != null ? lap.s1 - s : null };
}
function pill(el, d, words) {
  el = $(el); if (d == null) { el.hidden = true; return; }
  el.hidden = false; const ahead = d < 0, a = Math.abs(d);
  el.className = 'pill ' + (a < 1 ? 'neutral' : ahead ? 'good' : 'bad');
  set(el, words ? (a < 1 ? 'level' : fmtT(a) + (ahead ? ' ahead' : ' behind')) : (a < 1 ? '±0:00' : fmtD(d)));
}
function render(force) {
  const t = now(); const real = performance.now();
  if (!force && real - lastRender < 240) return; lastRender = real;
  if (screen === 'garage') { renderGarage(); return; }
  const p30 = avg(30), p3 = avg(3), v = live.v, cad = live.cad, hr = live.hr != null && t - live.hrT < 5000 ? live.hr : null;
  const L = lapInfo(t); const r = match.route; const s = match.s;
  const rideTime = ride && ride.started ? (ride.done ? ride.total : (t - ride.t0) / 1000) : null;
  const vk = v == null ? '–' : (v * 3.6).toFixed(1);
  const cadTxt = cad == null ? '–' : cad, hrTxt = hr == null ? '–' : hr;
  const recD = r && ride && ride.started && !ride.done && s != null && ride.sStart != null ? ((t - ride.t0) / 1000 - (r.recordAt(s) - r.recordAt(ride.sStart))) : null;

  if (screen === 'scr-main') {
    set('m-clock', clock()); set('m-ride', rideTime == null ? 'Ready · starts when you roll' : 'Ride ' + fmtT(rideTime));
    set('m-mode', iv.state === 'work' || iv.state === 'rest' ? `Intervals ${iv.rep}/${S.wk.reps}` : '');
    if (r && recD != null) { set('m-rec-lbl', 'vs record ' + fmtT(r.record.time)); pill('m-rec', recD, true); } else { set('m-rec-lbl', r ? (r.dir === 'AM' ? 'Morning' : 'Evening') + ' · record ' + fmtT(r.record.time) : ''); $('m-rec').hidden = true; }
    set('m-pw', p30 == null ? '–' : p30); const st = bandUI('m-pw', 'm-tk', p30, S.bandLo, S.bandHi);
    const bandEl = $('m-band'); set(bandEl, (p30 == null ? 'Target' : st === 's-on' ? 'On target' : st === 's-low' ? 'Below' : 'Above') + ' · ' + S.bandLo + '–' + S.bandHi);
    bandEl.className = 'band ' + (p30 == null ? '' : st);
    if (L) {
      const lp = L.lap; set('m-lapno', lp.k != null ? `Lap ${lp.k + 1} of ${r.sections.length}` : 'Lap ' + lp.no);
      set('m-lapnm', lp.name); set('m-lapleft', L.left != null ? km(L.left) + ' km to go' : km(ride.dist - lp.distStart) + ' km');
      set('m-lapt', fmtT(L.el)); pill('m-lapd', L.delta); set('m-lapw', L.avgW == null ? '–' : L.avgW); bandUI('m-lapw', null, L.avgW, S.bandLo, S.bandHi);
    } else {
      const k = r && s != null ? r.sectionAt(s) : null;
      set('m-lapno', k != null ? `Lap ${k + 1} of ${r.sections.length}` : 'Lap 1'); set('m-lapnm', k != null ? r.sections[k].name : (ride && ride.done ? 'Finished' : 'Waiting')); set('m-lapleft', k != null ? 'best ' + fmtT(r.sections[k].best) : '');
      set('m-lapt', '0:00'); $('m-lapd').hidden = true; set('m-lapw', '–');
    }
    renderWindBike(t, v);
    set('m-v', vk); set('m-vsrc', live.vsrc === 'wheel' ? 'wheel sensor' : live.vsrc === 'demo' ? 'demo' : 'GPS');
    set('m-cad', cadTxt); $('m-cad').style.color = cad == null || cad === 0 || (cad >= S.cadLo && cad <= S.cadHi) ? '' : 'var(--amber)'; set('m-cadt', S.cadLo + '–' + S.cadHi);
    set('m-hr', hrTxt);
    if (r && s != null && trackDone) {
      trackDone.style.width = (s / r.total * 100) + '%';
      const k = r.sectionAt(s); trackCur.style.left = (r.sections[k].s0 / r.total * 100) + '%'; trackCur.style.width = ((r.sections[k].s1 - r.sections[k].s0) / r.total * 100) + '%';
      set('m-to', r.to + ' · ' + km(r.total - s) + ' km');
      $('m-track').style.opacity = 1;
    } else { set('m-to', ride && ride.started ? 'Free ride · ' + km(ride.dist) + ' km' : (gpsSeen ? 'Off route' : 'Waiting for GPS')); $('m-track').style.opacity = r ? .5 : .25; set('m-from', r ? r.from : ''); }
  }
  if (screen === 'scr-map') {
    set('p-pw', p30 == null ? '–' : p30); const st = bandUI('p-pw', 'p-tk', p30, S.bandLo, S.bandHi);
    const be = $('p-band'); set(be, S.bandLo + '–' + S.bandHi); be.className = 'band s-on';
    if (L) { const lp = L.lap; set('p-lapno', 'Lap ' + (lp.k != null ? lp.k + 1 : lp.no)); set('p-lapnm', lp.name); set('p-lapt', fmtT(L.el)); set('p-lapw', L.avgW == null ? '–' : L.avgW); bandUI('p-lapw', null, L.avgW, S.bandLo, S.bandHi);
      const d = $('p-lapd'); if (L.delta == null) d.hidden = true; else { pill('p-lapd', L.delta); set(d, (Math.abs(L.delta) < 1 ? '±0:00' : fmtD(L.delta)) + ' vs best'); } }
    else { set('p-lapno', 'Lap 1'); set('p-lapnm', r && s != null ? r.sections[r.sectionAt(s)].name : 'Waiting'); set('p-lapt', '0:00'); set('p-lapw', '–'); $('p-lapd').hidden = true; }
    set('p-v', vk); set('p-cad', cadTxt); set('p-hr', hrTxt);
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
      const k = r.sectionAt(s), last = k === r.sections.length - 1;
      set('m-lapend', last ? `${r.to} in ${km(r.total - s)} km` : `Lap ends in ${km(r.sections[k].s1 - s)} km`); $('m-lapend').hidden = false;
    } else { chip.hidden = true; mapState.next = null; $('m-lapend').hidden = !gpsSeen; set('m-lapend', gpsSeen ? 'Off route' : ''); }
  }
  if (screen === 'scr-int') {
    set('i-clock', clock());
    const wk = S.wk; set('i-name', `${wk.name} · ${wk.reps} × ${fmtT(wk.work)}`);
    // blocks
    const bl = $('i-blocks'); if (bl.childElementCount !== wk.reps + 1) { bl.innerHTML = ''; for (let i = 0; i < wk.reps; i++) bl.appendChild(document.createElement('i')); bl.appendChild(document.createElement('b')); }
    const live3 = iv.state === 'work' && iv.n ? Math.round(iv.sum / iv.n) : null;
    [...bl.children].forEach((c, i) => {
      if (i === wk.reps) { set(c, iv.state === 'idle' ? 'Ready' : iv.state === 'done' ? 'Done' : `${iv.rep || 1} of ${wk.reps}`); return; }
      const done = i < iv.avgs.length, cur = iv.state === 'work' && i === iv.rep - 1;
      c.className = done ? 'done' : cur ? 'now' : ''; set(c, done ? iv.avgs[i] : cur && live3 != null ? live3 : '');
    });
    const tc = $('i-tcard'), elapsed = (t - iv.t0) / 1000, left = Math.max(0, iv.dur - elapsed);
    tc.classList.toggle('rest', iv.state === 'rest');
    if (iv.state === 'idle' || iv.state === 'done') {
      set('i-hd', iv.state === 'done' ? 'Set complete' : `${wk.name} · ${wk.reps} × ${fmtT(wk.work)} at ${wk.lo}–${wk.hi} W`);
      set('i-cd', iv.state === 'done' ? Math.round(iv.avgs.reduce((a, b) => a + b, 0) / Math.max(1, iv.avgs.length)) + ' W' : 'Start'); $('i-cd').style.color = 'var(--amber)';
      $('i-prog').style.width = iv.state === 'done' ? '100%' : '0%';
      set('i-sub', iv.state === 'done' ? 'Average of all reps · tap to go again' : `Tap to start · ${fmtT(wk.rest)} easy at ${wk.restW} W between reps`);
    } else {
      $('i-cd').style.color = iv.state === 'work' ? '' : iv.state === 'lead' ? 'var(--amber)' : 'var(--cyan)';
      set('i-hd', iv.state === 'lead' ? 'Get ready' : iv.state === 'work' ? `Lap ${iv.rep} · time left` : `Recover · rep ${iv.rep + 1} next`);
      set('i-cd', fmtT(left)); $('i-prog').style.width = Math.min(100, elapsed / iv.dur * 100) + '%';
      set('i-sub', iv.state === 'work' ? (iv.rep < wk.reps ? `Then ${fmtT(wk.rest)} easy at ${wk.restW} W` : 'Last rep · empty the tank') : iv.state === 'rest' ? `Next: ${fmtT(wk.work)} at ${wk.lo}–${wk.hi} W` : `${fmtT(wk.work)} at ${wk.lo}–${wk.hi} W`);
    }
    const work = iv.state === 'work'; const lo = work || iv.state === 'idle' || iv.state === 'lead' || iv.state === 'done' ? wk.lo : wk.restW - 20, hi = work || iv.state !== 'rest' ? wk.hi : wk.restW + 20;
    set('i-pw', p3 == null ? '–' : p3); bandUI('i-pw', null, work ? p3 : null, lo, hi);
    set('i-lapl', work || iv.state === 'idle' || iv.state === 'lead' ? 'Lap avg' : 'Last rep');
    const be = $('i-band'); set(be, iv.state === 'rest' ? `Easy ~${wk.restW}` : `Target ${wk.lo}–${wk.hi}`); be.className = 'band'; be.style.color = iv.state === 'rest' ? 'var(--cyan)' : 'var(--amber)';
    const idle = iv.state === 'idle' || iv.state === 'lead';
    const lapw = work ? (iv.n ? Math.round(iv.sum / iv.n) : null) : idle ? (L ? L.avgW : null) : (iv.avgs.length ? iv.avgs[iv.avgs.length - 1] : null);
    set('i-lapw', lapw == null ? '–' : lapw); if (idle) bandUI('i-lapw', null, lapw, S.bandLo, S.bandHi); else bandUI('i-lapw', null, lapw, wk.lo, wk.hi);
    set('i-cad', cadTxt); set('i-hr', hrTxt); set('i-v', vk);
    if (r && s != null) { const clr = r.clearAhead(s); set('i-sec', r.sections[r.sectionAt(s)].name); set('i-clr', clr > 150 ? `clear stretch · ${km(clr)} km` : 'bend ahead'); $('i-clear').style.width = Math.min(100, clr / 3000 * 100) + '%'; $('i-clear').style.background = clr > 600 ? 'var(--route)' : 'var(--amber)'; }
    else { set('i-sec', 'Off route'); set('i-clr', ''); $('i-clear').style.width = '0%'; }
  }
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
    set('m-windw', Math.abs(ww) >= 1 && (v || 0) > 3 ? (ww > 0 ? '+' : '−') + Math.round(Math.abs(ww)) + ' W' : '');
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
  mapv.frame({ lat: mapState.lat, lon: mapState.lon, head: mapState.head, s: r && match.s != null ? mapState.s : null, v, lapEnd: sec ? sec.s1 : null, next: mapState.next, warn: mapState.warn }, dt * 2);
  if (!(loop.n = ((loop.n || 0) + 1) % 4)) mapv.drawAhead(r && match.s != null ? r : null, mapState.s, mapState.next, sec ? sec.s1 : null, mapState.warn);
}

/* ---------------- garage ---------------- */
function renderGarage() {
  const r = match.route;
  $('g-gps').className = gpsSeen ? 'ok' : '';
  set('g-route', r ? `On the commute · ${r.dir === 'AM' ? 'morning' : 'evening'}, ${r.from} → ${r.to}` : gpsSeen ? 'GPS ready · free ride, off the commute' : 'Waiting for GPS…');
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
$('b-ride').addEventListener('click', () => { stopDemo(); newRide(); enterRide(); });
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
  return `<div class="field"><div class="fl"><b>${label}</b>${sub}</div><div class="step"><button data-k="${key}" data-d="${-stepv}" data-min="${min}" data-max="${max}" data-o="${obj === S ? 's' : 'w'}">−</button><output id="${id}">${fmt(obj[key])}</output><button data-k="${key}" data-d="${stepv}" data-min="${min}" data-max="${max}" data-o="${obj === S ? 's' : 'w'}">+</button></div></div>`;
}
function bindSteppers(fmts = {}) {
  $('pane').querySelectorAll('.step button').forEach(b => b.addEventListener('click', () => {
    const o = b.dataset.o === 's' ? S : S.wk, k = b.dataset.k; o[k] = Math.max(+b.dataset.min, Math.min(+b.dataset.max, Math.round((o[k] + +b.dataset.d) * 100) / 100));
    if (k === 'bandLo' && S.bandHi < S.bandLo) S.bandHi = S.bandLo; if (k === 'bandHi' && S.bandLo > S.bandHi) S.bandLo = S.bandHi;
    if (k === 'lo' && S.wk.hi < S.wk.lo) S.wk.hi = S.wk.lo; if (k === 'hi' && S.wk.lo > S.wk.hi) S.wk.lo = S.wk.hi;
    saveS(); pane(menuPane); render(true);
  }));
}
function pane(p) {
  menuPane = p;
  document.querySelectorAll('.sheet nav button[data-p]').forEach(b => b.classList.toggle('on', b.dataset.p === p));
  const el = $('pane');
  if (p === 'screens') {
    el.innerHTML = `<h2>Go to</h2><div class="rowset" style="grid-template-columns:repeat(3,minmax(0,1fr))">
      <button class="btn" data-go="scr-main">Commute</button><button class="btn" data-go="scr-map">Map</button><button class="btn" data-go="scr-int">Intervals</button></div>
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
  if (p === 'targets') {
    el.innerHTML = `<h2>Commute power band</h2><div class="rowset">${stepper('Lower limit', 'watts, 30 s average', 'bandLo', 5, 50, 600)}${stepper('Upper limit', 'watts, 30 s average', 'bandHi', 5, 50, 600)}</div>
      <h2>Cadence</h2><div class="rowset">${stepper('Lower', 'rpm', 'cadLo', 1, 50, 120)}${stepper('Upper', 'rpm', 'cadHi', 1, 50, 130)}</div>
      <h2>Laps off the commute</h2><div class="rowset">${stepper('Auto lap', 'km, 0 = off', 'autolapKm', 1, 0, 50)}</div>`;
    bindSteppers();
  }
  if (p === 'workout') {
    const w = S.wk, mm = v => fmtT(v);
    el.innerHTML = `<h2>${w.name} set</h2><div class="rowset">${stepper('Reps', '', 'reps', 1, 1, 20, v => v, w)}${stepper('Work', 'min:s', 'work', 15, 15, 1800, mm, w)}${stepper('Target low', 'watts, 3 s', 'lo', 5, 50, 900, v => v, w)}${stepper('Target high', 'watts, 3 s', 'hi', 5, 50, 900, v => v, w)}${stepper('Recovery', 'min:s', 'rest', 15, 15, 1800, mm, w)}${stepper('Recovery power', 'watts', 'restW', 10, 0, 400, v => v, w)}</div>
      <div class="rowset"><button class="btn go" id="w-go">Start the set</button><button class="btn warn" id="w-stop">Stop the set</button></div>`;
    bindSteppers();
    $('w-go').addEventListener('click', () => { closeMenu(); if (!ride) newRide(); show('scr-int'); ivStart(); });
    $('w-stop').addEventListener('click', () => { ivStop(); toast('Set stopped'); });
  }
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
    $('r-garage').addEventListener('click', () => { closeMenu(); stopDemo(); ride = null; ivStop(); show('garage'); });
    $('r-reset').addEventListener('click', () => { localStorage.removeItem('hud.bests'); toast('Saved bests cleared · reloads with built-in bests'); setTimeout(() => location.reload(), 1200); });
  }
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
    `<p class="note">Let the Garmin keep the pedals and strap on ANT+, so the phone can use Bluetooth. Wheel size for the speed sensor is learned from GPS: ${S.circ ? S.circ + ' mm' : 'not learned yet'}.</p>`;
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
  set('s-title', r && ride.full ? `${r.dir === 'AM' ? 'Morning' : 'Evening'} ride · ${r.from} → ${r.to}` : 'Ride');
  set('s-time', fmtT(ride.total));
  const rec = $('s-rec');
  if (ride.full) { rec.hidden = false; rec.className = 'pill ' + (ride.recDelta < 0 ? 'good' : 'bad'); set(rec, ride.newRecord ? `New record · ${fmtT(-ride.recDelta)} faster` : `${fmtT(Math.abs(ride.recDelta))} ${ride.recDelta < 0 ? 'faster' : 'slower'} than record ${fmtT(r.record.time)}`); }
  else rec.hidden = true;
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
  $('s-laps').innerHTML = ride.laps.filter(l => l.time > 5).map(l => `<tr><td>${l.no}. ${l.name}${l.partial && l.k != null ? ' <span class="lbl">(part)</span>' : ''}</td><td><span class="num">${fmtT(l.time)}</span></td><td class="${l.newBest ? 'best' : ''}">${l.delta != null ? (l.newBest ? 'best ' : '') + fmtD(l.delta) : '–'}</td><td>${l.avgW != null ? l.avgW : '–'}</td><td>${l.dist > 0 ? (l.dist / l.time * 3.6).toFixed(1) : '–'}</td></tr>`).join('');
  const sn = $('s-notes'); sn.hidden = !NOTES.length; set(sn, NOTES.length === 1 ? 'Send 1 note to Claude' : `Send ${NOTES.length} notes to Claude`);
  sm.hidden = false;
}
$('s-done').addEventListener('click', () => { $('summary').hidden = true; stopDemo(); ride = null; ivStop(); show('garage'); });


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

/* ---------------- boot ---------------- */
async function boot() {
  mapv = new MapView($('mapbox'), $('mapcv'), $('aheadcv'));
  fit();
  try {
    const D = await (await fetch('data/route.json')).json();
    for (const dir of ['AM', 'PM']) routes[dir] = new Route(dir, D.dirs[dir], D.lat0);
    applySavedBests();
  } catch (e) { toast('Route data missing', 'err'); }
  renderGarage();
  for (const k in sensors) sensors[k].restore().catch(() => {});
  setInterval(() => { if (!demo) second(); }, 1000);
  if (!qs.get('demo')) { refreshWeather(); setInterval(refreshWeather, 10 * 60e3); }
  requestAnimationFrame(loop);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  // test hooks: ?demo=10&seek=1800&screen=scr-map
  if (qs.get('demo')) { await startDemo(+qs.get('demo'), +(qs.get('seek') || 0)); if (qs.get('screen')) show(qs.get('screen')); if (qs.get('iv')) { ivStart(); for (let i = 0; i < +qs.get('iv'); i++) demoStep(true); } render(true); }
  else startGPS();
  if (qs.get('menu')) { openMenu(); pane(qs.get('menu')); }
  window.__hud = { ride: () => ride, match, routes, iv: () => iv, live, finishRide, show, demoStep };
}
boot();
