// Heading-up map: optional MapLibre basemap (OpenFreeMap vector tiles) under a canvas that draws
// the route, bends, lap end and trail. The canvas works on its own when the basemap can't load.
const R = 6371000;
export const TILEJSON = 'https://tiles.openfreemap.org/planet';
const ATTR = '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';
const W = (a, b, c, d) => ['interpolate', ['linear'], ['zoom'], a, b, c, d];
const cls = (list) => ['match', ['get', 'class'], list, true, false];
const STYLE = {
  version: 8,
  sources: { omt: { type: 'vector', url: TILEJSON } },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#0a1015' } },
    { id: 'landcover', type: 'fill', source: 'omt', 'source-layer': 'landcover', paint: { 'fill-color': '#0c161a' } },
    { id: 'park', type: 'fill', source: 'omt', 'source-layer': 'park', paint: { 'fill-color': '#0c171a' } },
    { id: 'landuse', type: 'fill', source: 'omt', 'source-layer': 'landuse', filter: cls(['industrial', 'commercial', 'railway', 'retail']), paint: { 'fill-color': '#0d1418' } },
    { id: 'water', type: 'fill', source: 'omt', 'source-layer': 'water', paint: { 'fill-color': '#0f2d42' } },
    { id: 'waterway', type: 'line', source: 'omt', 'source-layer': 'waterway', paint: { 'line-color': '#123650', 'line-width': W(12, 1, 17, 4) } },
    { id: 'building', type: 'fill', source: 'omt', 'source-layer': 'building', minzoom: 14, paint: { 'fill-color': '#111a20', 'fill-outline-color': '#17222a' } },
    { id: 'rail', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: cls(['rail', 'transit']), paint: { 'line-color': '#1b252c', 'line-width': 1.2, 'line-dasharray': [3, 2] } },
    { id: 'path', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: cls(['path', 'track']), paint: { 'line-color': '#1d2a33', 'line-width': W(13, 0.6, 17, 3) } },
    { id: 'minor', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: cls(['minor', 'service']), paint: { 'line-color': '#1b262e', 'line-width': W(13, 0.8, 17, 6) } },
    { id: 'major', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: cls(['primary', 'secondary', 'tertiary', 'trunk']), paint: { 'line-color': '#22303a', 'line-width': W(12, 1, 17, 10) } },
    { id: 'motorway', type: 'line', source: 'omt', 'source-layer': 'transportation', filter: cls(['motorway']), paint: { 'line-color': '#2a3945', 'line-width': W(11, 1.2, 17, 12) } },
  ],
};

export class MapView {
  constructor(box, cv, ahead) {
    this.box = box; this.cv = cv; this.ctx = cv.getContext('2d');
    this.ahead = ahead; this.actx = ahead.getContext('2d');
    this.ml = null; this.mlReady = false; this.z = 15.5; this.bear = 0; this.route = null; this.trail = [];
    this.scaleEl = document.getElementById('scale-bar'); this.scaleT = document.getElementById('scale-t');
    this.compass = document.getElementById('compass-n');
    this._waitML(0);
  }
  _waitML(n) {
    if (window.maplibregl) { try { this._initML(); } catch (e) { console.warn('basemap off', e); } return; }
    if (n < 60) setTimeout(() => this._waitML(n + 1), 500);
  }
  _initML() {
    this.ml = new maplibregl.Map({ container: 'ml', style: STYLE, interactive: false, attributionControl: false, fadeDuration: 0,
      center: [4.5, 51.2], zoom: 14, bearing: 0, renderWorldCopies: false, maxTileCacheSize: 400 });
    this.ml.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
    // start with the credits folded into the (i) button; tapping it still opens them
    const fold = () => { const a = this.box.querySelector('.maplibregl-ctrl-attrib'); if (a) a.classList.remove('maplibregl-compact-show'); };
    this.ml.on('load', () => { this.mlReady = true; document.getElementById('scale').style.left = '40px'; fold(); setTimeout(fold, 1500); setTimeout(fold, 5000); });
    this.ml.on('error', e => console.warn('map', e && e.error && e.error.message));
  }
  setRoute(route) { this.route = route; }
  resize(scale) {
    const dpr = (window.devicePixelRatio || 1) * scale;
    const w = this.box.clientWidth, h = this.box.clientHeight;
    this.w = w; this.h = h; this.dpr = dpr;
    this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr);
    const aw = this.ahead.clientWidth, ah = this.ahead.clientHeight;
    this.ahead.width = Math.round(aw * dpr); this.ahead.height = Math.round(ah * dpr); this.aw = aw; this.ah = ah;
    if (this.ml) this.ml.resize();
  }
  // f: {lat, lon, head (rad), s|null, v (m/s), bends:[], lapEnd (s)|null, next: bend|null, aLat}
  frame(f, dt) {
    if (!this.w) return;
    // zoom from speed, eased
    const kmh = (f.v || 0) * 3.6;
    const zt = Math.max(14.6, Math.min(16.2, 16.2 - (kmh - 10) * (1.6 / 35)));
    this.z += (zt - this.z) * Math.min(1, dt * 0.8);
    // bearing, eased along the shortest way
    // route headings are unwrapped (can be -900 deg); fold into 0..360 and take the short way round
    const hd = (((f.head * 180 / Math.PI) % 360) + 360) % 360;
    const d = ((((hd - this.bear) % 360) + 540) % 360) - 180;
    this.bear = (((this.bear + d * Math.min(1, dt * 4)) % 360) + 360) % 360;
    const th = this.bear * Math.PI / 180;
    const cosLat = Math.cos(f.lat * Math.PI / 180);
    const ppm = 512 * Math.pow(2, this.z) / (2 * Math.PI * R * cosLat);
    // marker sits at 70% height; screen centre is ahead of it
    const off = (0.70 - 0.5) * this.h / ppm;             // metres ahead
    const kx = Math.PI / 180 * R * cosLat, ky = Math.PI / 180 * R;
    const cLat = f.lat + Math.cos(th) * off / ky, cLon = f.lon + Math.sin(th) * off / kx;
    if (this.ml && this.mlReady) this.ml.jumpTo({ center: [cLon, cLat], zoom: this.z, bearing: this.bear });
    this.compass.setAttribute('transform', `rotate(${-this.bear})`);
    this._scale(ppm);

    const c = this.ctx, w = this.w, h = this.h;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const cs = Math.cos(-th), sn = Math.sin(-th), cx = w / 2, cy = h / 2;
    const P = (lat, lon) => { const mx = (lon - cLon) * kx * ppm, my = -(lat - cLat) * ky * ppm; return [cx + mx * cs - my * sn, cy + mx * sn + my * cs]; };
    if (!this.mlReady) this._fallbackBg(c, w, h, P, cLat, cLon, kx, ky, ppm);
    const rt = this.route;
    c.lineCap = 'round'; c.lineJoin = 'round';
    if (rt && f.s != null) {
      const s = f.s, span = 1.2 * Math.hypot(w, h) / ppm;
      const path = (a, b) => { c.beginPath(); let first = true; const st = rt.step;
        for (let x = Math.max(0, a); x <= Math.min(rt.total, b) + st; x += st) { const q = rt.at(Math.min(x, b)); const [X, Y] = P(q.lat, q.lon); if (first) { c.moveTo(X, Y); first = false; } else c.lineTo(X, Y); if (x >= b) break; } };
      path(s - span, s); c.strokeStyle = '#2a4458'; c.lineWidth = 5; c.stroke();
      path(s, s + span); c.strokeStyle = 'rgba(56,189,248,.18)'; c.lineWidth = 13; c.stroke();
      c.strokeStyle = '#38bdf8'; c.lineWidth = 5; c.stroke();
      // lap end marker
      if (f.lapEnd != null && f.lapEnd > s && f.lapEnd - s < span) this._gate(c, P, rt, f.lapEnd);
      // coast marker: stop pedalling here and roll up to the stop
      if (f.coast != null && f.coast > s - 5 && f.coast - s < span) {
        const qc = rt.at(f.coast), qn = rt.at(f.coast + 8); const [x1, y1] = P(qc.lat, qc.lon), [x2, y2] = P(qn.lat, qn.lon);
        const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1, nx = -dy / L * 14, ny = dx / L * 14;
        c.beginPath(); c.moveTo(x1 - nx, y1 - ny); c.lineTo(x1 + nx, y1 + ny); c.strokeStyle = '#07090a'; c.lineWidth = 8; c.stroke(); c.strokeStyle = '#4ade80'; c.lineWidth = 4; c.stroke();
        c.font = '700 11px Inter, sans-serif'; const tw = c.measureText('COAST').width; const bx = x1 + Math.abs(nx) + 10, by = y1 - 9;
        c.beginPath(); c.roundRect ? c.roundRect(bx, by, tw + 12, 18, 6) : c.rect(bx, by, tw + 12, 18); c.fillStyle = 'rgba(7,9,10,.9)'; c.fill(); c.lineWidth = 1.5; c.strokeStyle = '#4ade80'; c.stroke();
        c.fillStyle = '#4ade80'; c.textBaseline = 'middle'; c.fillText('COAST', bx + 6, by + 9.5);
      }
      // known stops: traffic lights (amber), lock gate / crossing (cyan)
      for (const p of (rt.stops || [])) {
        if (p.s < s - 20 || p.s - s > span) continue;
        const q = rt.at(p.s); const [X, Y] = P(q.lat, q.lon); const col = p.kind === 'light' ? '#f59e0b' : '#38bdf8';
        c.beginPath(); c.roundRect ? c.roundRect(X - 7, Y - 11, 14, 22, 5) : c.rect(X - 7, Y - 11, 14, 22); c.fillStyle = '#07090a'; c.fill(); c.lineWidth = 2.5; c.strokeStyle = col; c.stroke();
        c.beginPath(); c.arc(X, Y - 4, 3, 0, 2 * Math.PI); c.fillStyle = col; c.fill();
      }
      // bends ahead: level road-sign chevrons beside the line, on the outside of the bend, pointing the way the road turns
      for (const b of rt.bends) {
        if (b.apex < s + 10 || b.apex - s > Math.min(span, 650)) continue;
        const qa = rt.at(b.apex), q0 = rt.at(b.apex - 25), q1 = rt.at(b.apex + 25);
        const A = P(qa.lat, qa.lon), B0 = P(q0.lat, q0.lon), B1 = P(q1.lat, q1.lon);
        let ix = A[0] - B0[0], iy = A[1] - B0[1], ox = B1[0] - A[0], oy = B1[1] - A[1];
        const li = Math.hypot(ix, iy) || 1, lo = Math.hypot(ox, oy) || 1; ix /= li; iy /= li; ox /= lo; oy /= lo;
        const right = ix * oy - iy * ox > 0;                      // screen y points down: positive cross = turning right
        const dx = right ? -iy : iy, dy = right ? ix : -ix;       // arrow direction: across the road, towards the turn
        let cx2 = -(ox - ix), cy2 = -(oy - iy); const lc = Math.hypot(cx2, cy2);
        if (lc < 1e-3) { cx2 = -dx; cy2 = -dy; } else { cx2 /= lc; cy2 /= lc; }
        const nx = f.next && b === f.next, col = b.sev === 0 ? '#7dd3fc' : (nx && f.warn ? '#fb7185' : '#f59e0b');
        const n = b.sev + 1, sz = nx ? 1.25 : 1, off = 30 * sz;
        // keep the sign level on screen, like a road sign: beside the line on the outside, pointing left or right
        const X = A[0] + (right ? -1 : 1) * (off + 6), Y = A[1], ang = right ? 0 : Math.PI;
        c.save(); c.translate(X, Y); c.rotate(ang); c.scale(sz, sz);
        const wd = 10 + n * 8;
        c.beginPath(); c.roundRect ? c.roundRect(-wd / 2, -11, wd, 22, 6) : c.rect(-wd / 2, -11, wd, 22);
        c.fillStyle = 'rgba(7,9,10,.88)'; c.fill(); c.lineWidth = 1.5; c.strokeStyle = col; c.stroke();
        c.strokeStyle = col; c.lineWidth = 3; c.lineCap = 'round'; c.lineJoin = 'round';
        for (let k = 0; k < n; k++) { const x0 = -wd / 2 + 7 + k * 8; c.beginPath(); c.moveTo(x0, -6); c.lineTo(x0 + 5, 0); c.lineTo(x0, 6); c.stroke(); }
        c.restore();
      }
    } else if (this.trail.length > 1) {
      c.beginPath(); this.trail.forEach((p, i) => { const [X, Y] = P(p[0], p[1]); i ? c.lineTo(X, Y) : c.moveTo(X, Y); });
      c.strokeStyle = '#2a4458'; c.lineWidth = 5; c.stroke();
    }
  }
  pushTrail(lat, lon) { const t = this.trail; const l = t[t.length - 1]; if (!l || Math.abs(l[0] - lat) + Math.abs(l[1] - lon) > 0.00008) { t.push([lat, lon]); if (t.length > 600) t.shift(); } }
  _gate(c, P, rt, s) {
    const a = rt.at(s - 6), b = rt.at(s + 6); const [x1, y1] = P(a.lat, a.lon), [x2, y2] = P(b.lat, b.lon);
    const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1, nx = -dy / L * 11, ny = dx / L * 11, mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
    c.beginPath(); c.moveTo(mx - nx, my - ny); c.lineTo(mx + nx, my + ny); c.strokeStyle = '#07090a'; c.lineWidth = 7; c.stroke();
    c.strokeStyle = '#eef2f4'; c.lineWidth = 3.5; c.setLineDash([3.5, 3.5]); c.stroke(); c.setLineDash([]);
  }
  _fallbackBg(c, w, h, P, cLat, cLon, kx, ky, ppm) {
    // no basemap: a faint 200 m grid that turns and slides with the map, so motion still reads
    c.fillStyle = '#0a1015'; c.fillRect(0, 0, w, h);
    const g = 200, reach = Math.hypot(w, h) / ppm;
    const e0 = Math.floor((cLon * kx - reach) / g) * g, e1 = cLon * kx + reach, n0 = Math.floor((cLat * ky - reach) / g) * g, n1 = cLat * ky + reach;
    c.strokeStyle = '#111b22'; c.lineWidth = 1; c.beginPath();
    for (let e = e0; e <= e1; e += g) { const [a, b] = P(n0 / ky, e / kx), [d, f] = P(n1 / ky, e / kx); c.moveTo(a, b); c.lineTo(d, f); }
    for (let n = n0; n <= n1; n += g) { const [a, b] = P(n / ky, e0 / kx), [d, f] = P(n / ky, e1 / kx); c.moveTo(a, b); c.lineTo(d, f); }
    c.stroke();
  }
  _scale(ppm) {
    const target = 52 / ppm; const nice = [25, 50, 100, 200, 250, 500, 1000];
    let m = nice[0]; for (const n of nice) if (n <= target * 1.4) m = n;
    this.scaleEl.style.width = Math.round(m * ppm) + 'px';
    this.scaleT.textContent = m >= 1000 ? (m / 1000) + ' km' : m + ' m';
  }
  // strip of the next km: curvature profile, bends and lap end
  drawAhead(rt, s, next, lapEnd, warn) {
    const c = this.actx, w = this.aw, h = this.ah; if (!w) return;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); c.clearRect(0, 0, w, h);
    const mid = h / 2;
    c.strokeStyle = '#1a2226'; c.lineWidth = 2; c.beginPath(); c.moveTo(0, mid); c.lineTo(w, mid); c.stroke();
    if (!rt || s == null) { c.fillStyle = '#6b777f'; c.font = '11px Inter, sans-serif'; c.textBaseline = 'middle'; c.fillText('Off route · no road preview', 6, mid); return; }
    const L = 1000, X = d => d / L * w;
    const Y = k => mid + Math.sign(k) * Math.min(mid - 3, Math.sqrt(Math.abs(k)) * 90);
    c.beginPath();
    for (let d = 0; d <= L; d += 10) { const i = Math.round((s + d) / rt.step); const k = i < rt.n ? rt.kappa[i] : 0; const x = X(d), y = Y(k); d ? c.lineTo(x, y) : c.moveTo(x, y); }
    c.strokeStyle = '#38bdf8'; c.lineWidth = 2.5; c.lineCap = 'round'; c.lineJoin = 'round'; c.stroke();
    if (lapEnd != null && lapEnd - s < L && lapEnd > s) { const x = X(lapEnd - s); c.strokeStyle = '#eef2f4'; c.lineWidth = 2; c.setLineDash([2, 2]); c.beginPath(); c.moveTo(x, 2); c.lineTo(x, h - 2); c.stroke(); c.setLineDash([]); }
    for (const p of (rt.stops || [])) { const d = p.s - s; if (d < 0 || d > L) continue; const x = X(d); c.strokeStyle = p.kind === 'light' ? '#f59e0b' : '#38bdf8'; c.lineWidth = 3; c.beginPath(); c.moveTo(x, 3); c.lineTo(x, h - 3); c.stroke(); }
    for (const b of rt.bends) {
      const d = b.apex - s; if (d < 0 || d > L) continue;
      const i = Math.round(b.apex / rt.step); const x = X(d), y = Y(rt.kappa[i] || 0);
      c.beginPath(); c.arc(x, y, b === next ? 4 : 3, 0, 2 * Math.PI);
      c.fillStyle = b.sev === 0 ? '#7dd3fc' : (b === next && warn ? '#fb7185' : '#f59e0b'); c.fill();
    }
  }
}

// tiles covering the route corridor for zoom levels zmin..zmax
export function corridorTiles(routes, zmin = 10, zmax = 14, buf = 350) {
  const set = new Set();
  for (const rt of routes) for (let s = 0; s <= rt.total; s += 60) {
    const q = rt.at(s), dLat = buf / 111320, dLon = buf / (111320 * Math.cos(q.lat * Math.PI / 180));
    for (let z = zmin; z <= zmax; z++) for (const [la, lo] of [[q.lat - dLat, q.lon - dLon], [q.lat + dLat, q.lon + dLon], [q.lat - dLat, q.lon + dLon], [q.lat + dLat, q.lon - dLon]]) {
      const n = 2 ** z, x = Math.floor((lo + 180) / 360 * n), r = la * Math.PI / 180, y = Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n);
      set.add(z + '/' + x + '/' + y);
    }
  }
  return [...set];
}
