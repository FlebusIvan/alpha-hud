// Route geometry: projection, matching, bends. Pure functions, no DOM.
const R = 6371000;

export class Route {
  constructor(dir, d, lat0) {
    this.dir = dir;                 // 'AM' | 'PM'
    this.step = 10;
    this.lat0 = lat0;
    this.kx = Math.PI / 180 * R * Math.cos(lat0 * Math.PI / 180);
    this.ky = Math.PI / 180 * R;
    this.pts = d.pts;               // [[lat,lon]] every 10 m
    this.n = d.pts.length;
    this.total = d.total;
    this.sections = d.sections;     // {name,s0,s1,best,profile[]}
    this.record = d.record;         // {time,profile[]}
    this.x = new Float64Array(this.n); this.y = new Float64Array(this.n);
    for (let i = 0; i < this.n; i++) { this.x[i] = d.pts[i][1] * this.kx; this.y[i] = d.pts[i][0] * this.ky; }
    this._headings();
    this.bends = this._bends();
    this.from = d.from || (dir === 'AM' ? 'Lier' : 'Exxon');
    this.to = d.to || (dir === 'AM' ? 'Exxon' : 'Lier');
    this.label = d.label || (dir === 'AM' ? 'Morning' : 'Evening');   // 'Morning' | 'Evening' | 'To my sister' ...
    this.commute = dir === 'AM' || dir === 'PM';
  }
  xy(lat, lon) { return [lon * this.kx, lat * this.ky]; }

  _headings() {
    const n = this.n, h = new Float64Array(n);
    for (let i = 0; i < n - 1; i++) h[i] = Math.atan2(this.x[i + 1] - this.x[i], this.y[i + 1] - this.y[i]);
    h[n - 1] = h[n - 2];
    // unwrap
    for (let i = 1; i < n; i++) { let d = h[i] - h[i - 1]; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; h[i] = h[i - 1] + d; }
    // smooth heading over +-3 pts (70 m window)
    const hs = new Float64Array(n), W = 3;
    for (let i = 0; i < n; i++) { let a = 0, c = 0; for (let k = -W; k <= W; k++) { const j = i + k; if (j >= 0 && j < n) { const w = W + 1 - Math.abs(k); a += h[j] * w; c += w; } } hs[i] = a / c; }
    this.head = hs;                  // radians, clockwise from north, unwrapped
    const kap = new Float64Array(n);
    for (let i = 1; i < n - 1; i++) kap[i] = (hs[i + 1] - hs[i - 1]) / (2 * this.step);
    this.kappa = kap;                // rad/m, + = right
  }

  _bends() {
    const K = this.kappa, n = this.n, kmin = 1 / 400, out = [];
    let i = 0;
    while (i < n) {
      if (Math.abs(K[i]) < kmin) { i++; continue; }
      const sg = Math.sign(K[i]); let j = i, gap = 0, end = i;
      while (j < n && gap <= 2) { if (Math.sign(K[j]) === sg && Math.abs(K[j]) >= kmin) { end = j; gap = 0; } else gap++; j++; }
      let ang = 0, kmax = 0, apex = i;
      for (let k = i; k <= end; k++) { ang += K[k] * this.step; if (Math.abs(K[k]) > kmax) { kmax = Math.abs(K[k]); apex = k; } }
      const deg = Math.abs(ang) * 180 / Math.PI;
      if (deg >= 22) {
        const rmin = 1 / kmax, side = sg > 0 ? 'right' : 'left';
        let kind, sev;
        if (deg >= 60 && rmin < 45) { kind = 'Sharp ' + side; sev = 2; }
        else if (rmin < 110) { kind = side[0].toUpperCase() + side.slice(1) + ' bend'; sev = 1; }
        else { kind = 'Long ' + side + ' bend'; sev = 0; }
        out.push({ s0: i * this.step, s1: end * this.step, apex: apex * this.step, side, deg: Math.round(deg), rmin: Math.round(rmin), kind, sev });
      }
      i = end + 1;
    }
    return out;
  }

  // position (lat,lon) -> {s, d} searching a window around index hint (or global when hint<0)
  project(lat, lon, hint = -1, back = 30, fwd = 90) {
    const [px, py] = this.xy(lat, lon);
    let lo = 0, hi = this.n - 2;
    if (hint >= 0) { lo = Math.max(0, hint - back); hi = Math.min(this.n - 2, hint + fwd); }
    let best = 1e12, bs = 0, bi = 0;
    for (let i = lo; i <= hi; i++) {
      const ax = this.x[i], ay = this.y[i], bx = this.x[i + 1] - ax, by = this.y[i + 1] - ay;
      let t = ((px - ax) * bx + (py - ay) * by) / (bx * bx + by * by); t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = ax + bx * t - px, dy = ay + by * t - py, d2 = dx * dx + dy * dy;
      if (d2 < best) { best = d2; bs = (i + t) * this.step; bi = i; }
    }
    return { s: bs, d: Math.sqrt(best), i: bi };
  }
  // s -> {lat, lon, x, y}
  at(s) {
    s = Math.max(0, Math.min(this.total, s));
    const f = s / this.step, i = Math.min(this.n - 2, Math.floor(f)), t = f - i;
    const x = this.x[i] + (this.x[i + 1] - this.x[i]) * t, y = this.y[i] + (this.y[i + 1] - this.y[i]) * t;
    return { x, y, lat: y / this.ky, lon: x / this.kx };
  }
  headingAt(s) {  // radians, from smoothed heading, a little look-ahead
    const i = Math.max(0, Math.min(this.n - 1, Math.round(s / this.step) + 1));
    return this.head[i];
  }
  sectionAt(s) {
    for (let k = 0; k < this.sections.length; k++) if (s < this.sections[k].s1 || k === this.sections.length - 1) return k;
    return this.sections.length - 1;
  }
  recordAt(s) { const p = this.record.profile, f = s / this.step, i = Math.min(p.length - 2, Math.max(0, Math.floor(f))); return p[i] + (p[i + 1] - p[i]) * (f - i); }
  bestLapAt(k, ds) { const p = this.sections[k].profile, f = ds / this.step, i = Math.min(p.length - 2, Math.max(0, Math.floor(f))); return p[i] + (p[i + 1] - p[i]) * Math.min(1, f - i); }
  nextBend(s, within = 800) {
    for (const b of this.bends) if (b.s1 > s + 5 && b.s0 - s < within) return b;
    return null;
  }
  clearAhead(s) { // distance to next bend that is not a long gentle one
    for (const b of this.bends) if (b.s0 > s && b.sev >= 1) return b.s0 - s;
    return this.total - s;
  }
}

export function toRad(d) { return d * Math.PI / 180; }
export function hav(a, b, c, d) {
  const r = Math.PI / 180, x = Math.sin((c - a) * r / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin((d - b) * r / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
