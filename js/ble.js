// Web Bluetooth sensors: Cycling Power (0x1818), Heart Rate (0x180D), Speed/Cadence (0x1816).
const SPEC = {
  power: { service: 0x1818, char: 0x2a63, label: 'Power meter' },
  hr:    { service: 0x180d, char: 0x2a37, label: 'Heart rate' },
  speed: { service: 0x1816, char: 0x2a5b, label: 'Speed sensor' },
};
const LS_KEY = 'hud.devices';

export class Sensor {
  constructor(kind, sink) {
    this.kind = kind; this.spec = SPEC[kind]; this.sink = sink;
    this.device = null; this.state = 'off';   // off | connecting | on | lost
    this.name = ''; this.battery = null; this.lastData = 0; this.retry = 0; this.wanted = false;
    this.prevCrank = null; this.prevWheel = null;
  }
  get supported() { return !!(navigator.bluetooth && navigator.bluetooth.requestDevice); }

  async pick() {           // needs a user gesture
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [this.spec.service] }], optionalServices: [0x180f] });
    this._adopt(dev);
    await this.connect();
  }
  async restore() {        // reconnect to a remembered device without the chooser, when the browser allows it
    if (!navigator.bluetooth || !navigator.bluetooth.getDevices) return false;
    const saved = (JSON.parse(localStorage.getItem(LS_KEY) || '{}'))[this.kind];
    if (!saved) return false;
    const devs = await navigator.bluetooth.getDevices();
    const dev = devs.find(d => d.id === saved.id);
    if (!dev) return false;
    this._adopt(dev);
    this.connect().catch(() => {});
    return true;
  }
  _adopt(dev) {
    if (this.device && this.device !== dev) this.disconnect();
    this.device = dev; this.name = dev.name || this.spec.label; this.wanted = true;
    try { const all = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); all[this.kind] = { id: dev.id, name: this.name }; localStorage.setItem(LS_KEY, JSON.stringify(all)); } catch (e) {}
    dev.addEventListener('gattserverdisconnected', () => this._lost());
  }
  async connect() {
    if (!this.device) return;
    this.state = 'connecting'; this.sink.status();
    const server = await this.device.gatt.connect();
    const svc = await server.getPrimaryService(this.spec.service);
    const ch = await svc.getCharacteristic(this.spec.char);
    ch.addEventListener('characteristicvaluechanged', e => this._data(e.target.value));
    await ch.startNotifications();
    this.state = 'on'; this.retry = 0; this.lastData = performance.now(); this.sink.status();
    try { const b = await (await server.getPrimaryService(0x180f)).getCharacteristic(0x2a19); this.battery = (await b.readValue()).getUint8(0); this.sink.status(); } catch (e) {}
  }
  _lost() {
    this.prevCrank = this.prevWheel = null;
    if (!this.wanted) { this.state = 'off'; this.sink.status(); return; }
    this.state = 'lost'; this.sink.status();
    const wait = Math.min(15000, 1000 * 2 ** Math.min(this.retry++, 4));
    setTimeout(() => { if (this.wanted && this.state !== 'on') this.connect().catch(() => this._lost()); }, wait);
  }
  disconnect() {
    this.wanted = false;
    try { this.device && this.device.gatt.connected && this.device.gatt.disconnect(); } catch (e) {}
    this.state = 'off'; this.sink.status();
  }
  forget() {
    this.disconnect(); this.device = null; this.name = ''; this.battery = null;
    try { const all = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); delete all[this.kind]; localStorage.setItem(LS_KEY, JSON.stringify(all)); } catch (e) {}
    this.sink.status();
  }

  _data(v) {
    this.lastData = performance.now();
    const now = this.lastData;
    if (this.kind === 'hr') {
      const f = v.getUint8(0); const bpm = f & 1 ? v.getUint16(1, true) : v.getUint8(1);
      this.sink.hr(bpm, now); return;
    }
    if (this.kind === 'power') {
      const f = v.getUint16(0, true); const w = v.getInt16(2, true); let o = 4;
      if (f & 1) o += 1; if (f & 4) o += 2; if (f & 16) o += 6;
      this.sink.power(Math.max(0, w), now);
      if (f & 32) this._crank(v.getUint16(o, true), v.getUint16(o + 2, true), now);
      return;
    }
    if (this.kind === 'speed') {
      const f = v.getUint8(0); let o = 1;
      if (f & 1) { this._wheel(v.getUint32(o, true), v.getUint16(o + 4, true), now); o += 6; }
      if (f & 2) this._crank(v.getUint16(o, true), v.getUint16(o + 2, true), now);
    }
  }
  _crank(revs, t, now) {
    const p = this.prevCrank; this.prevCrank = { revs, t, now };
    if (!p) return;
    const dr = (revs - p.revs + 65536) % 65536, dt = ((t - p.t + 65536) % 65536) / 1024;
    if (dr === 0) { if (now - (p.lastEvent || p.now) > 3000) this.sink.cadence(0, now); this.prevCrank.lastEvent = p.lastEvent || p.now; return; }
    this.prevCrank.lastEvent = now;
    if (dt > 0 && dr < 20) this.sink.cadence(Math.round(60 * dr / dt), now);
  }
  _wheel(revs, t, now) {
    const p = this.prevWheel; this.prevWheel = { revs, t, now };
    if (!p) return;
    const dr = (revs - p.revs + 4294967296) % 4294967296, dt = ((t - p.t + 65536) % 65536) / 1024;
    if (dr === 0) { if (now - (p.lastEvent || p.now) > 2500) this.sink.wheel(0, 0, now); this.prevWheel.lastEvent = p.lastEvent || p.now; return; }
    this.prevWheel.lastEvent = now;
    if (dt > 0 && dr < 50) this.sink.wheel(dr, dt, now);
  }
}
