// SSTV encoder and decoder. Timings from "Proposal for SSTV Mode Specifications", JL Barber N7CXI, 2000.
(function (root) {
'use strict';
const rgb = (vis, name, scan, scottie) => {
  // Every line is a list of [milliseconds, Hz] tones and [milliseconds, 'channel'] scans.
  const gap = scottie ? 1.5 : 0.572, g = [scan, 'G'], b = [scan, 'B'], r = [scan, 'R'], s = [gap, 1500];
  const line = scottie ? [s, g, s, b, [9, 1200], s, r] : [[4.862, 1200], s, g, s, b, s, r, s];
  return { vis, name, w: 320, h: 256, line: () => line, first: scottie ? 9 : 0, color: 'rgb' };
};
const Y = (ms) => [[9, 1200], [3, 1500], [ms, 'Y']];
const r36 = [[...Y(88), [4.5, 1500], [1.5, 1900], [44, 'RY']], [...Y(88), [4.5, 2300], [1.5, 1900], [44, 'BY']]];
const r72 = [...Y(138), [4.5, 1500], [1.5, 1900], [69, 'RY'], [4.5, 2300], [1.5, 1500], [69, 'BY']];
const MODES = {
  s1: rgb(60, 'Scottie 1', 138.24, true), s2: rgb(56, 'Scottie 2', 88.064, true), sdx: rgb(76, 'Scottie DX', 345.6, true),
  m1: rgb(44, 'Martin 1', 146.432, false), m2: rgb(40, 'Martin 2', 73.216, false),
  r36: { vis: 8, name: 'Robot 36', w: 320, h: 240, line: (k) => r36[k & 1], first: 0, color: 'yuv', half: true },
  r72: { vis: 12, name: 'Robot 72', w: 320, h: 240, line: () => r72, first: 0, color: 'yuv' },
};
for (const [id, m] of Object.entries(MODES)) {
  m.id = id; m.at = {}; let t = 0;
  for (const [ms, f] of m.line(0)) { if (f === 1200) { m.syncAt = t; m.syncMs = ms; } if (typeof f === 'string') m.at[f] = [t, ms]; if (f === 1900) m.sepAt = t - 4.5; t += ms; }
  if (m.half) m.at.BY = m.at.RY;
  m.ms = t; m.seconds = (910 + m.first + t * m.h) / 1000;
}

// ---------- Sending ----------
const MORSE = { A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..', 0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.', '/': '-..-.' };
/** Turns RGBA pixels into audio samples. `id` is sent in Morse after the picture. */
function encode(pixels, mode, { rate = 48000, vox = false, id = '', wpm = 20 } = {}) {
  const m = MODES[mode], { w, h } = m, planes = {};
  for (const c of Object.keys(m.at)) planes[c] = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const R = pixels[i * 4], G = pixels[i * 4 + 1], B = pixels[i * 4 + 2];
    if (m.color === 'rgb') { planes.R[i] = R; planes.G[i] = G; planes.B[i] = B; } else {
      planes.Y[i] = 16 + (65.738 * R + 129.057 * G + 25.064 * B) / 256;
      planes.RY[i] = 128 + (112.439 * R - 94.154 * G - 18.285 * B) / 256;
      planes.BY[i] = 128 + (-37.945 * R - 74.494 * G + 112.439 * B) / 256;
    }
  }
  if (m.half) for (let y = 0; y + 1 < h; y += 2) for (let x = 0; x < w; x++) for (const c of ['RY', 'BY']) { // color is shared by each pair of lines
    const a = y * w + x, v = (planes[c][a] + planes[c][a + w]) / 2; planes[c][a] = planes[c][a + w] = v;
  }
  const tones = [];
  if (vox) for (const f of [1900, 1500, 1900, 1500, 2300, 1500, 2300, 1500]) tones.push([100, f]);
  tones.push([300, 1900], [10, 1200], [300, 1900], [30, 1200]);
  let ones = 0; for (let i = 0; i < 7; i++) { const bit = (m.vis >> i) & 1; ones += bit; tones.push([30, bit ? 1100 : 1300]); }
  tones.push([30, ones & 1 ? 1100 : 1300], [30, 1200]);
  if (m.first) tones.push([m.first, 1200]);
  const pictureAt = tones.reduce((a, t) => a + t[0], 0);
  for (let y = 0; y < h; y++) for (const [ms, f] of m.line(y)) tones.push([ms, f, y]);
  const pictureEnd = tones.reduce((a, t) => a + t[0], 0);
  id = id.toUpperCase().replace(/[^A-Z0-9/ ]/g, '').trim();
  const unit = 1200 / wpm, keys = []; let cw = 0;
  if (id) { cw = 500; for (const ch of id) { if (ch === ' ') { cw += unit * 4; continue; } for (const e of MORSE[ch]) { const l = unit * (e === '-' ? 3 : 1); keys.push([cw, l]); cw += l + unit; } cw += unit * 2; } cw += 150; }
  const out = new Float32Array(Math.ceil((pictureEnd + cw) * rate / 1000)), k = 2 * Math.PI / rate;
  let phase = 0, n = 0, t = 0;
  for (const [ms, f, y] of tones) {
    const end = Math.round((t + ms) * rate / 1000);
    if (typeof f === 'number') for (; n < end; n++) { out[n] = Math.sin(phase); phase += k * f; }
    else { const p = planes[f], row = y * w; for (; n < end; n++) { const x = Math.min(w - 1, Math.max(0, Math.floor((n * 1000 / rate - t) / ms * w))); out[n] = Math.sin(phase); phase += k * (1500 + p[row + x] * 3.1372549); } }
    phase %= 2 * Math.PI; t += ms;
  }
  const soft = Math.round(rate * 0.005);
  for (let i = 0; i < soft; i++) { const g = i / soft; out[i] *= g; out[n - 1 - i] *= g; }
  for (const [at, l] of keys) { const a = Math.round((pictureEnd + at) * rate / 1000), c = Math.round(l * rate / 1000); for (let i = 0; i < c; i++) out[a + i] = Math.sin(k * 1000 * i) * Math.min(1, i / soft, (c - i) / soft); }
  return { samples: out, rate, pictureAt: pictureAt / 1000, pictureEnd: pictureEnd / 1000, seconds: out.length / rate };
}
/** 16-bit mono WAV file. */
function wav(samples, rate, level = 0.8) {
  const b = new DataView(new ArrayBuffer(44 + samples.length * 2)), s = (o, t) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  s(0, 'RIFF'); b.setUint32(4, 36 + samples.length * 2, true); s(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); s(36, 'data'); b.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i] * level)) * 32767, true);
  return b.buffer;
}

// ---------- Receiving ----------
const CENTER = 1900, TWO_PI = 2 * Math.PI; const WIDER = 10, FIX = 0.8, SOFT = 1.5; // how much to smooth when it is noisy
function lowpass(taps, cut) { const h = new Float32Array(taps), c = (taps - 1) / 2; let s = 0; for (let i = 0; i < taps; i++) { const x = i - c; h[i] = (x ? Math.sin(TWO_PI * cut * x) / (Math.PI * x) : 2 * cut) * (0.54 - 0.46 * Math.cos(TWO_PI * i / (taps - 1))); s += h[i]; } return h.map((v) => v / s); }
class Fir { // keeps its tail between blocks
  constructor(h, step = 1) { this.h = h; this.step = step; this.buf = new Float32Array(h.length - 1); this.skip = 0; }
  run(x) {
    const { h, step } = this, L = h.length, a = new Float32Array(this.buf.length + x.length); a.set(this.buf); a.set(x, this.buf.length);
    const last = a.length - L, out = new Float32Array(Math.max(0, Math.floor((last - this.skip) / step) + 1)); let i = this.skip, n = 0;
    for (; i <= last; i += step) { let s = 0; for (let j = 0; j < L; j++) s += a[i + j] * h[j]; out[n++] = s; }
    this.skip = i - (last + 1); this.buf = a.slice(a.length - (L - 1)); return out;
  }
}
/** A picture being received, or finished. Keeps its part of the signal, so it can be redrawn straighter. */
class Picture {
  constructor(rx, mode, t0, off, late) { this.rx = rx; this.mode = MODES[mode]; this.t0 = t0; this.stretch = 0; this.off = off; this.late = late; this.lines = 0; this.flip = 0; this.marks = []; this.lost = 0; this.pixels = new Uint8ClampedArray(this.mode.w * this.mode.h * 4); for (let i = 3; i < this.pixels.length; i += 4) this.pixels[i] = 255; this.shift = 0; this.slant = 0; this.skips = []; this.fits = 0; }
  /** Start of line k, in ms. */
  lineAt(k) { let t = this.t0 + this.shift + k * this.mode.ms * (1 + this.stretch + this.slant); for (const s of this.skips) if (k >= s.k) t += s.by; return t; }
  skipped(k) { let t = 0; for (const s of this.skips) if (k >= s.k) t += s.by; return t; }
  get locked() { const m = this.marks.slice(-24); return m.length ? m.filter((x) => x.q > 0.45).length / m.length : 0; }
  /** Finds each line's sync pulse, then fits a straight line through them. */
  mark(k) {
    const { mode, rx, off } = this, want = this.lineAt(k) + mode.syncAt; let m = rx.findSync(want - 7, want + 7, mode.syncMs, off);
    if (m.q <= 0.45 && k > 4) { const half = Math.min(mode.ms / 2, 150), w = rx.findSync(want - half, want + half, mode.syncMs, off); if (w.q > 0.6) m = { ...w, far: true }; }
    const e = { k, at: m.at - mode.syncAt - this.skipped(k), q: m.far ? 0 : m.q, gap: m.at - want, seen: m.q }; const was = this.marks.at(-1); this.marks.push(e); this.lost = m.q > 0.35 && was && was.seen > 0.35 ? 0 : this.lost + 1; // one lucky hit in static doesn't count
    if (e.q > 0.35 && Math.abs(e.gap) < 1) { const n = (1 - e.q) * m.p, g = 1 - e.q; this.noise = this.noise === undefined ? n : this.noise * 0.9 + n * 0.1; this.rough = this.rough === undefined ? g : this.rough * 0.9 + g * 0.1; } // what isn't sync tone is noise
    // Three lines in a row all out by the same amount: some sound went missing, so line up again from there.
    const l = this.marks.slice(-3), least = 0.7 + 5 * (this.rough || 0); if (l.length < 3 || !this.fits || !l.every((x) => x.seen > 0.5 && Math.abs(x.gap) > least && Math.abs(x.gap - e.gap) < 0.5)) return false;
    if (Math.abs(e.gap) < 7) { // or is it only a poor first guess at the line speed? Fit again, and see if that explains it
      this.fit(); for (const x of l) x.gap = x.at + this.skipped(x.k) - this.lineAt(x.k); if (!l.every((x) => Math.abs(x.gap) > least)) return 'fit';
    }
    let by = (l[0].gap + l[1].gap + l[2].gap) / 3; const T = mode.ms;
    if (mode.half) { let v = 0; for (const x of l) { const a = this.lineAt(x.k) + by + mode.sepAt, f = rx.freq(a + 0.8, a + 3.7) - off; v += (f > 1900 ? 1 : -1) * ((x.k + this.flip) & 1 ? 1 : -1); } if (v < 0) { const d = by > 0 ? -T : T; by += d; } } // a whole line may have gone too; keep reds and blues matched up
    this.skips.push({ k: l[0].k, by }); for (const x of l) { x.at -= by; x.q = x.seen; x.gap -= by; } return true;
  }
  fit() {
    const good = this.marks.filter((m) => m.q > 0.45); if (good.length < 6) return false;
    const T = this.mode.ms, pts = good.length > 90 ? good.filter((_, i) => i % Math.ceil(good.length / 90) === 0) : good, s = [];
    for (let i = 0; i < pts.length; i++) for (let j = i + 4; j < pts.length; j++) s.push((pts[j].at - pts[i].at) / (pts[j].k - pts[i].k));
    if (!s.length) return false; s.sort((a, b) => a - b); let per = s[s.length >> 1];
    const c = good.map((m) => m.at - m.k * per).sort((a, b) => a - b); let t0 = c[c.length >> 1];
    const inl = good.filter((m) => Math.abs(m.at - t0 - m.k * per) < 0.8);
    if (inl.length >= 6) { let a = 0, b = 0, d = 0, e = 0; const n = inl.length; for (const m of inl) { a += m.k; b += m.at; } a /= n; b /= n; for (const m of inl) { d += (m.k - a) * (m.at - b); e += (m.k - a) ** 2; } if (e) { per = d / e; t0 = b - a * per; } }
    const st = per / T - 1; if (Math.abs(st) > 0.004) return false;
    const n = Math.max(1, this.lines), moved = Math.max(Math.abs(t0 - this.t0), Math.abs(t0 + n * per - (this.t0 + n * T * (1 + this.stretch))));
    this.fits++; this.t0 = t0; this.stretch = st; return moved > 0.08;
  }
  scan(k, c, out) {
    const { mode, rx, off } = this, [at, ms] = mode.at[c], z = 1 + this.stretch + this.slant, a = this.lineAt(k) + at * z, px = ms * z / mode.w, rough = this.rough || 0, half = c === 'RY' || c === 'BY' ? Math.max(px * SOFT, 0.11) * (1 + 2 * WIDER * rough) : Math.max(px * 0.65, 0.11) * (1 + WIDER * rough), noise = rough > 0.02 ? (this.noise || 0) * rx.rho * FIX : 0;
    const stop = a + ms * z - (c === 'RY' || c === 'BY' ? 0.5 : 0.05); // the next line's sync tone bleeds into the last bit of color
    for (let x = 0; x < mode.w; x++) { const t = a + (x + 0.5) * px, hi = Math.min(stop, t + half); out[x] = (rx.freq(Math.max(a + 0.05, Math.min(t - half, hi - 2 * half)), hi, noise) - off - 1500) / 3.1372549; }
    return out;
  }
  draw(k) {
    const { mode, pixels: p } = this, { w, h } = mode, row = (y) => y * w * 4, A = new Float32Array(w), B = new Float32Array(w), C = new Float32Array(w);
    if (k >= h) return;
    if (mode.color === 'rgb') { this.scan(k, 'R', A); this.scan(k, 'G', B); this.scan(k, 'B', C); for (let x = 0, i = row(k); x < w; x++, i += 4) { p[i] = A[x]; p[i + 1] = B[x]; p[i + 2] = C[x]; } return; }
    const put = (y) => { for (let x = 0, i = row(y); x < w; x++, i += 4) { const l = 298.082 * (A[x] - 16), r = B[x] - 128, b = C[x] - 128; p[i] = (l + 408.583 * r) / 256; p[i + 1] = (l - 100.291 * b - 208.12 * r) / 256; p[i + 2] = (l + 516.411 * b) / 256; } };
    if (!mode.half) { this.scan(k, 'Y', A); this.scan(k, 'RY', B); this.scan(k, 'BY', C); put(k); return; }
    const a = k & ~1, both = this.rx.has(this.lineAt(a + 2)); // Robot 36: red color on one line, blue on the next
    const red = this.flip ? a + 1 : a, blue = this.flip ? a : a + 1;
    if (both || red <= k) this.scan(red, 'RY', B); else B.fill(128); if (both || blue <= k) this.scan(blue, 'BY', C); else C.fill(128);
    for (const y of [a, a + 1]) if (y <= k && y < h) { this.scan(y, 'Y', A); put(y); }
  }
  redraw() { for (let k = 0; k < this.lines; k++) if (!this.mode.half || k & 1 || k === this.lines - 1) this.draw(k); }
  /** Robot 36 marks which color each line carries; needed when joining late. */
  vote() { let v = 0; for (let k = 0; k < this.lines; k++) { const t = this.lineAt(k) + this.mode.sepAt, f = this.rx.freq(t + 0.8, t + 3.7) - this.off; if (f > 1300 && f < 2500) v += (f > 1900 ? 1 : -1) * (k & 1 ? 1 : -1); } const was = this.flip; this.flip = v < 0 ? 1 : 0; return was !== this.flip; }
}
class Receiver {
  /** on(event, picture): 'start', 'line', 'redraw', 'done' */
  constructor(rate, on = () => {}) {
    this.on = on; this.step = Math.max(1, Math.round(rate / 15000)); this.rate = rate / this.step;
    this.down = this.step > 1 ? new Fir(lowpass(this.step * 20 + 1, 0.40 / this.step), this.step) : null;
    const h = lowpass(45, 900 / this.rate); let h0 = 0, h1 = 0; for (let i = 0; i < 45; i++) { h0 += h[i] * h[i]; if (i) h1 += h[i] * h[i - 1]; } this.rho = h1 / h0; this.fi = new Fir(h); this.fq = new Fir(h); this.osc = 0;
    this.re = new Float32Array(1 << 19); this.im = new Float32Array(1 << 19); this.n = 0; this.base = 0; // samples since the start, and how many have been thrown away
    this.ms = [[0, 0]]; this.msBase = 0; this.lastRe = 0; this.lastIm = 0; this.nextMs = 1; this.acc = [0, 0];
    this.q5 = []; this.q9 = []; this.vis = 700; this.best = null; this.look = 0; this.pic = null; this.auto = true; this.force = ''; this.level = 0;
  }
  get now() { return this.n * 1000 / this.rate; }
  has(t) { return t < this.now; }
  feed(x) {
    let peak = 0; for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; } this.level = Math.max(peak, this.level * 0.8);
    if (this.down) x = this.down.run(x);
    const a = new Float32Array(x.length), b = new Float32Array(x.length), w = TWO_PI * CENTER / this.rate;
    for (let i = 0; i < x.length; i++) { a[i] = x[i] * Math.cos(this.osc); b[i] = -x[i] * Math.sin(this.osc); this.osc += w; if (this.osc > TWO_PI) this.osc -= TWO_PI; }
    const r = this.fi.run(a), q = this.fq.run(b);
    for (let from = 0; from < r.length; from += 1600) { this.push(r.subarray(from, from + 1600), q.subarray(from, from + 1600)); this.work(); }
  }
  push(r, q) {
    let o = this.n - this.base;
    if (o + r.length > this.re.length) {
      const keepMs = this.pic ? this.pic.t0 - 900 : this.now - 20000, drop = Math.max(0, Math.min(o, Math.floor(keepMs * this.rate / 1000) - this.base));
      if (drop > o * 0.3) { this.re.copyWithin(0, drop, o); this.im.copyWithin(0, drop, o); this.base += drop; o -= drop; }
      else for (const k of ['re', 'im']) { const g = new Float32Array(this[k].length * 2); g.set(this[k].subarray(0, o)); this[k] = g; }
    }
    this.re.set(r, o); this.im.set(q, o);
    for (let i = 0; i < r.length; i++) {
      const R = r[i], I = q[i]; this.acc[0] += R * this.lastRe + I * this.lastIm; this.acc[1] += I * this.lastRe - R * this.lastIm; this.lastRe = R; this.lastIm = I; this.n++;
      if (this.n * 1000 >= this.nextMs * this.rate) { const p = this.ms[this.ms.length - 1]; this.ms.push([p[0] + this.acc[0], p[1] + this.acc[1]]); this.acc[0] = this.acc[1] = 0; this.nextMs++; }
    }
    if (this.ms.length > 60000) { this.ms.splice(0, 30000); this.msBase += 30000; }
  }
  /** Average frequency between two times (ms). Strong samples count more, which keeps noise clicks out. */
  freq(a, b, noise = 0) {
    let i = Math.round(a * this.rate / 1000) - this.base, e = Math.round(b * this.rate / 1000) - this.base; if (e - i < 2) e = i + 2; if (i < 1) i = 1; const top = this.n - this.base; if (e > top) e = top;
    const i0 = i; let x = 0, y = 0; const { re, im } = this; for (; i < e; i++) { x += re[i] * re[i - 1] + im[i] * im[i - 1]; y += im[i] * re[i - 1] - re[i] * im[i - 1]; }
    if (noise) x -= noise * Math.max(0, e - i0); // plain noise pulls everything toward the middle; take its share back out
    return CENTER + Math.atan2(y, x) * this.rate / TWO_PI;
  }
  /** The same over whole milliseconds, from running totals. */
  quick(a, b) { const p = this.ms[a - this.msBase], q = this.ms[b - this.msBase]; return p && q ? CENTER + Math.atan2(q[1] - p[1], q[0] - p[0]) * this.rate / TWO_PI : 0; }
  /** How much of a stretch is a steady tone at f: 0 to 1. */
  tone(i, L, f) { const w = TWO_PI * (f - CENTER) / this.rate, c = Math.cos(w), s = Math.sin(w), { re, im } = this; let x = 0, y = 0, p = 0, a = 1, b = 0; for (let j = 0; j < L; j++) { const R = re[i + j], I = im[i + j]; x += R * a + I * b; y += I * a - R * b; p += R * R + I * I; const t = a * c - b * s; b = a * s + b * c; a = t; } return p > 0 ? (x * x + y * y) / (p * L) : 0; }
  findSync(from, to, ms, off) {
    const k = this.rate / 1000, L = Math.round(ms * k), a = Math.max(0, Math.round(from * k) - this.base), b = Math.min(this.n - this.base - L, Math.round(to * k) - this.base); let q = 0, at = a; const v = [];
    for (let i = a; i <= b; i++) { const s = this.tone(i, L, 1200 + off); v.push(s); if (s > q) { q = s; at = i; } }
    const j = at - a; let d = 0; if (j > 0 && j < v.length - 1) { const l = v[j - 1], r = v[j + 1], z = l - 2 * q + r; if (z < 0) d = (l - r) / (2 * z); }
    let p = 0; for (let i = at; i < at + L; i++) p += this.re[i] ** 2 + this.im[i] ** 2;
    return { at: (at + d + this.base) / k, q, p: p / L };
  }
  /** Is there a mode header whose start bit begins at t? */
  header(t) {
    const f = (a, b) => this.quick(t + a, t + b), lead = f(-200, -15), off = lead - 1900; if (Math.abs(off) > 180) return null;
    for (let i = 0; i < 4; i++) if (Math.abs(f(-200 + i * 46, -154 + i * 46) - lead) > 110) return null;
    if (f(4, 27) - off > 1620) return null; // quick look first: is it low enough to be a start bit?
    const k = this.rate / 1000, L = Math.round(23 * k), e = (at, hz) => this.tone(Math.round((t + at) * k) - this.base, L, hz + off);
    if (Math.round((t + 300) * k) > this.n) return null;
    const s = e(4, 1200), last = e(274, 1200); if (s < 0.22 || last < 0.22 || e(-60, 1900) < 0.22) return null;
    let sum = s + last, code = 0, ones = 0;
    for (let i = 0; i < 8; i++) { const one = e(34 + i * 30, 1100), zero = e(34 + i * 30, 1300), hi = Math.max(one, zero), bit = one > zero ? 1 : 0; if (hi < 0.15 || hi < 2 * Math.min(one, zero)) return null; sum += hi; ones += bit; if (i < 7) code |= bit << i; }
    if (ones & 1 || sum < 2.8) return null;
    const mode = Object.values(MODES).find((m) => m.vis === code); return mode ? { mode, off, err: -sum, t } : null;
  }
  begin(mode, t0, off, late) { this.finish(); this.pic = new Picture(this, mode, t0, off, late); this.on('start', this.pic); }
  /** Start without a header: finds where the lines begin from the sync pulses just heard. */
  startNow(mode) { const m = MODES[mode], g = this.fold(m, Math.max(3, Math.ceil(1500 / m.ms)), 0.3); this.begin(mode, g ? g.t0 : this.now, g ? g.off : 0, true); }
  stop() { this.finish(); }
  finish() { const p = this.pic; if (!p) return; this.pic = null; p.fit(); if (p.mode.half && p.late) p.vote(); p.redraw(); if (p.lines >= 8) { p.keep = this.snapshot(p); p.rx = p.keep; } p.done = true; this.look = this.now + 3000; this.on('done', p); }
  snapshot(p) { // a small stand-in that can still answer freq() for this picture
    const k = this.rate / 1000, a = Math.max(0, Math.floor((p.t0 - 60) * k) - this.base), e = Math.min(this.n - this.base, Math.ceil((p.lineAt(p.lines) + 60) * k) - this.base), s = Object.create(Receiver.prototype);
    s.rate = this.rate; s.rho = this.rho; s.re = this.re.slice(a, e); s.im = this.im.slice(a, e); s.base = this.base + a; s.n = this.base + e; return s;
  }
  /** Adds up the sync pulses of the last few lines, as if stacking them. */
  fold(m, lines, need) {
    const q = m.syncMs > 6 ? this.q9 : this.q5, end = q.length - 1, T = m.ms, span = Math.ceil(T * lines); if (end < span + 2) return null;
    let best = 0, at = 0; const start = end - span; for (let p = 0; p < T; p++) { let s = 0; for (let k = 0; k < lines; k++) s += q[Math.round(start + p + k * T)]; if (s > best) { best = s; at = p; } }
    if (best / lines < need) return null;
    const hits = []; for (let k = 0; k < lines; k++) { const i = Math.round(start + at + k * T); hits.push(Math.max(q[i - 1] || 0, q[i], q[i + 1] || 0)); }
    let avg = 0; for (let i = start; i < end; i++) avg += q[i]; avg /= span; const first = start + at + this.qBase;
    let off = 0; for (let k = 0; k < lines; k++) off += this.freq(first + k * T + 0.8, first + k * T + m.syncMs - 0.6) - 1200; off /= lines;
    return { t0: first - m.syncAt, off: Math.abs(off) < 90 ? off : 0, mean: best / lines, weak: hits.sort((a, b) => a - b)[Math.floor(lines * 0.2)], avg };
  }
  work() {
    // mode headers, looked for at every millisecond, even while a picture is arriving
    const top = this.msBase + this.ms.length - 1;
    for (; this.vis + 300 < top; this.vis++) {
      const h = this.vis - 200 > this.msBase ? this.header(this.vis) : null;
      if (h && (!this.best || h.err < this.best.err)) this.best = h;
      if (this.best && this.vis > this.best.t + 16) { const b = this.best; this.best = null; this.begin(this.force || b.mode.id, b.t + 300 + MODES[this.force || b.mode.id].first, b.off, false); }
    }
    // sync pulses, scored once a millisecond
    const k = this.rate / 1000; this.qBase ??= 0;
    for (let t = this.qBase + this.q9.length; t + 11 < this.now; t++) { const i = Math.round(t * k) - this.base; if (i < 0 || this.pic) { this.q5.push(0); this.q9.push(0); continue; } this.q5.push(this.tone(i, Math.round(4.862 * k), 1200)); this.q9.push(this.tone(i, Math.round(9 * k), 1200)); }
    if (this.q9.length > 40000) { this.q9.splice(0, 20000); this.q5.splice(0, 20000); this.qBase += 20000; }
    if (!this.pic && this.auto && this.now > this.look) { // joined in the middle of a picture?
      this.look = this.now + 400; let hit = null;
      for (const m of Object.values(MODES).sort((a, b) => a.ms - b.ms)) { if (this.force && m.id !== this.force) continue; const n = Math.max(8, Math.ceil(3200 / m.ms)), g = this.fold(m, n, 0.62); if (g && g.weak > 0.5 && g.avg < 0.3 && (!hit || g.mean > hit.g.mean + 0.12)) hit = { m, g }; }
      if (hit) this.begin(hit.m.id, hit.g.t0, hit.g.off, true);
    }
    const p = this.pic; if (!p) return;
    while (this.pic === p && p.lines < p.mode.h && this.has(p.lineAt(p.lines + 1) + 9)) {
      const y = p.lines++, skip = p.mark(y); p.draw(y); if (skip === 'fit') { p.redraw(); this.on('redraw', p); } else if (skip) { for (let k = Math.max(0, y - 4); k <= y; k++) p.draw(k); } this.on('line', p);
      if (p.mode.half && p.late && (y === 5 || y === 15) && p.vote()) { p.redraw(); this.on('redraw', p); }
      if ((y === 7 || y % 16 === 15) && p.fit()) { p.redraw(); this.on('redraw', p); }
      if (p.lost >= Math.max(8, (p.late ? 6000 : 10000) / p.mode.ms)) { p.lines -= p.lost; p.pixels.fill(0, p.lines * p.mode.w * 4); for (let i = 3; i < p.pixels.length; i += 4) p.pixels[i] = 255; p.marks.length = Math.max(0, p.marks.length - p.lost); p.cut = true; this.finish(); return; }
    }
    if (this.pic === p && p.lines >= p.mode.h) this.finish();
  }
}
root.SSTV = { MODES, encode, wav, Receiver, Picture };
if (typeof module !== 'undefined') module.exports = root.SSTV;
})(typeof window !== 'undefined' ? window : globalThis);
