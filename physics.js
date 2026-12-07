// Drag model v2 (same constants as ride_auto.py, refit 5 Dec 2026) + live weather + wind.
export const G = 9.81, ETA = 0.96, CRR = 0.006, KSH = 0.2, DCRR = 0.0010, TSLOPE = -1.5, PMOFF = -8.9, BASE8 = 202, BIKE = 26.2;
const D2R = Math.PI / 180;

export const rhoOf = (T, p) => p * 100 / (287.05 * (T + 273.15));
// which canal a travel heading (deg) belongs to, per direction (same bands as ride_auto.py)
export function canal(dir, h) {
  if (h == null || isNaN(h)) return null;
  if (dir === 'AM') { if (h >= 35 && h <= 75) return 'Nete'; if (h >= 280 && h <= 310) return 'Albert'; }
  else { if (h >= 215 && h <= 255) return 'Nete'; if (h >= 100 && h <= 130) return 'Albert'; }
  return null;
}
// best-known bike's CdA* de-normalised to these conditions
export function cdaBest(T, pm) {
  const pb = BASE8 + TSLOPE * (T - 8) + PMOFF * (pm ? 1 : 0);
  return (pb * ETA - CRR * 130 * G * 12.5) / (0.5 * 1.22 * 12.5 ** 3);
}
// open-air head component (m/s, + = headwind) for a travel heading in degrees
export function headComp(wx, hdeg) { return wx ? wx.ws * Math.cos((wx.wd - hdeg) * D2R) : 0; }
// extra watts the wind costs (+) or gives (-) at speed v, sheltered as in the model
export function windWatts(wx, v, hdeg, pm) {
  if (!wx || !(v > 2)) return 0;
  const rho = rhoOf(wx.T, wx.p), cda = cdaBest(wx.T, pm), va = v + KSH * headComp(wx, hdeg);
  return 0.5 * rho * cda * (va * Math.abs(va) - v * v) * v / ETA;
}
export const compass = d => ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'][Math.round(((d % 360) + 360) % 360 / 22.5) % 16];

export async function fetchWeather(lat, lon) {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
    '&current=temperature_2m,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=ms&timezone=auto';
  const r = await fetch(u); if (!r.ok) throw new Error('weather ' + r.status);
  const c = (await r.json()).current;
  return { T: c.temperature_2m, p: c.pressure_msl, ws: c.wind_speed_10m, wd: c.wind_direction_10m, gust: c.wind_gusts_10m, t: Date.now(), src: 'Open-Meteo' };
}

// Live version of the report's drag check: 7 s centred windows on steady canal stretches.
export class BikeCheck {
  constructor(dir, wx, mass) {
    this.dir = dir; this.pm = dir === 'PM'; this.wx = wx; this.M = mass;
    this.win = []; this.reset();
  }
  reset() { this.n = 0; this.sx = 0; this.sxy = 0; this.sxx = 0; this.can = { Nete: [0, 0], Albert: [0, 0] }; this.recent = []; }
  // one call per second: v (m/s), w (W, raw 1 Hz), hdeg = travel heading (deg) or null when off the commute
  push(t, v, w, hdeg) {
    const q = this.win; q.push({ t, v, w, h: hdeg, c: canal(this.dir, hdeg) }); if (q.length > 7) q.shift();
    if (q.length < 7 || !this.wx || v == null || w == null) return;
    if (Math.round((q[6].t - q[0].t) / 1000) !== 6) return;
    const m = q[3], a = (q[6].v - q[0].v) / 6;
    if (m.v < 9 || m.w < 120 || Math.abs(a) > 0.08 || !m.c || q.some(e => e.c !== m.c)) return;
    const vb = q.reduce((s, e) => s + e.v, 0) / 7, wb = q.reduce((s, e) => s + e.w, 0) / 7;
    const { T, p } = this.wx, rho = rhoOf(T, p), crr = CRR + (m.c === 'Nete' ? DCRR : 0), M = this.M;
    const va = vb + KSH * headComp(this.wx, m.h);
    const X = 0.5 * rho * va * va * vb, Y = wb * ETA - crr * M * G * vb - M * vb * a;
    const pred = (crr * M * G * vb + 0.5 * rho * cdaBest(T, this.pm) * va * va * vb + M * vb * a) / ETA;
    const ex = wb - pred;
    this.n++; this.sx += ex; this.sxy += X * Y; this.sxx += X * X; this.can[m.c][0] += ex; this.can[m.c][1]++;
    this.recent.push(ex); if (this.recent.length > 300) this.recent.shift();
  }
  get excess() { return this.n ? this.sx / this.n : null; }
  get recentExcess() { return this.recent.length ? this.recent.reduce((a, b) => a + b, 0) / this.recent.length : null; }
  canalExcess(c) { const [s, n] = this.can[c]; return n ? { ex: s / n, n } : null; }
  get p45() { if (!this.sxx) return null; const cda = this.sxy / this.sxx; return (CRR * 130 * G * 12.5 + 0.5 * 1.22 * cda * 12.5 ** 3) / ETA; }
  get p45n() { const p = this.p45; return p == null ? null : p - TSLOPE * (this.wx.T - 8) - PMOFF * (this.pm ? 1 : 0); }
  static verdict(ex) {
    if (ex == null) return '';
    if (ex <= -6) return 'less than the best bike';
    if (Math.abs(ex) < 6) return 'same as the best bike';
    return ex < 12 ? 'slightly more drag' : 'clearly more drag';
  }
  static cls(ex) { return ex == null ? 'neutral' : ex < 6 ? 'good' : ex < 12 ? 'warn' : 'bad'; }
}
