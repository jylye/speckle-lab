/* Speckle Lab core: palette, photo analysis, calibration model and renderer.
   Shared by the browser app and the node tests. Sets globalThis.Speckle. */
(function (G) {
  const BASES = { 'Clay Pipe': '#D9C7B5', 'Toffee Fingers': '#B19C88', 'Clay Dust': '#968476', 'Nile Clay': '#8A7F73', 'Beige': '#CDBB9F', 'Terracotta (ref)': '#B5654F' };
  const SPECKLES = { 'Black': '#1f1d1b', 'White': '#f1eee8', 'Terrain': '#74473a', 'Nile Clay': '#8A7F73', 'Clay Pipe': '#D9C7B5', 'Toffee Fingers': '#B19C88', 'Natural': '#e2dac8', 'Beige': '#CDBB9F' };

  const baseG = (t) => Math.max(1, (+t.baseKg || 1) * 1000);

  // Methods for the external face, plus the internal face. Priors are the starting factors before any photos.
  const METHODS = {
    single: { label: 'Single axis', prior: { size: 0.2, covL: 0.3, covD: 0.3, alpha: 0.4 } },
    multinon: { label: 'Multi axis, non-mixed', prior: { size: 0.16, covL: 0.25, covD: 0.25, alpha: 0.35 } },
    multimix: { label: 'Multi axis, pre-mixed', prior: { size: 0.2, covL: 0.75, covD: 0.75, alpha: 0.45 } },
    twoshot: { label: 'Two-shot', prior: { size: 0.9, covL: 1, covD: 1, alpha: 0.95 } },
    internal: { label: 'Internal face', prior: { size: 1, covL: 2, covD: 2, alpha: 1 } },
  };
  const PRIOR_WEIGHT = 1; // the prior counts as one sample; real photos outweigh it quickly
  const DELTA = 14; // detection threshold in 8-bit L units (about 5.5 L*)

  /* ---------- colour ---------- */
  const hex2rgb = (h) => { h = String(h || '#888').replace('#', ''); if (h.length === 3) h = h.split('').map((c) => c + c).join(''); return [0, 2, 4].map((i) => parseInt(h.substr(i, 2), 16) || 0); };
  const rgb2hex = (c) => '#' + c.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const LUT = new Float32Array(256); for (let i = 0; i < 256; i++) LUT[i] = lin(i);
  const fL = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const L8of = (r, g, b) => { const Y = 0.2126 * LUT[r] + 0.7152 * LUT[g] + 0.0722 * LUT[b]; return (116 * fL(Y) - 16) * 2.55; };
  const Lstar = (hex) => { const c = hex2rgb(hex); return L8of(c[0], c[1], c[2]) / 2.55; };
  const mix = (a, b, t) => a.map((v, i) => Math.round(v * (1 - t) + b[i] * t));

  /* ---------- analysis ---------- */
  function boxesForGauss(sigma, n) {
    const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
    let wl = Math.floor(wIdeal); if (wl % 2 === 0) wl--;
    const wu = wl + 2, m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
    const s = []; for (let i = 0; i < n; i++) s.push(i < m ? wl : wu); return s;
  }
  function boxH(src, dst, w, h, r) {
    const iarr = 1 / (r + r + 1);
    for (let y = 0; y < h; y++) {
      const o = y * w; let acc = 0;
      for (let x = -r - 1; x < r; x++) acc += src[o + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) {
        acc += src[o + Math.min(w - 1, x + r)] - src[o + Math.max(0, x - r - 1)];
        dst[o + x] = acc * iarr;
      }
    }
  }
  function boxV(src, dst, w, h, r) {
    const iarr = 1 / (r + r + 1);
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let y = -r - 1; y < r; y++) acc += src[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) {
        acc += src[Math.min(h - 1, y + r) * w + x] - src[Math.max(0, y - r - 1) * w + x];
        dst[y * w + x] = acc * iarr;
      }
    }
  }
  function blur(L, w, h, sigma) {
    const a = Float32Array.from(L), b = new Float32Array(L.length);
    boxesForGauss(sigma, 3).forEach((bw) => { const r = (bw - 1) / 2; boxH(a, b, w, h, r); boxV(b, a, w, h, r); });
    return a;
  }
  function open2(m, w, h) {
    const e = new Uint8Array(m.length), d = new Uint8Array(m.length);
    for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) { const i = y * w + x; e[i] = m[i] & m[i + 1] & m[i + w] & m[i + w + 1]; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; d[i] = e[i] | (x > 0 ? e[i - 1] : 0) | (y > 0 ? e[i - w] : 0) | (x > 0 && y > 0 ? e[i - w - 1] : 0); }
    return d;
  }
  function median(arr) { if (!arr.length) return 0; const s = Float64Array.from(arr).sort(); return s[Math.floor(s.length / 2)]; }
  function pct(arr, p) { if (!arr.length) return 0; const s = Float64Array.from(arr).sort(); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; }
  function chanMedian(px, idx) {
    const H = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
    for (const i of idx) { H[0][px[i * 4]]++; H[1][px[i * 4 + 1]]++; H[2][px[i * 4 + 2]]++; }
    const half = idx.length / 2;
    return H.map((h) => { let a = 0; for (let v = 0; v < 256; v++) { a += h[v]; if (a >= half) return v; } return 0; });
  }

  // px: RGBA bytes of the analysis area; ppm: pixels per mm; wb: optional [gr,gg,gb] gains for colours only.
  function analyse(px, w, h, ppm, opt) {
    opt = opt || {};
    const d = opt.delta || DELTA, n = w * h;
    const L = new Float32Array(n);
    for (let i = 0; i < n; i++) L[i] = L8of(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
    const bg = blur(L, w, h, Math.max(6, ppm));
    let mD = new Uint8Array(n), mL = new Uint8Array(n);
    for (let i = 0; i < n; i++) { const t = L[i] - bg[i]; if (t < -d) mD[i] = 1; else if (t > d) mL[i] = 1; }
    if (ppm > 10) { mD = open2(mD, w, h); mL = open2(mL, w, h); }
    const baseIdx = []; for (let i = 0; i < n; i += 3) if (Math.abs(L[i] - bg[i]) < d / 2) baseIdx.push(i);
    const wb = opt.wb || [1, 1, 1];
    const gain = (c) => c.map((v, i) => Math.min(255, Math.round(v * wb[i])));
    const out = { ppm, w, h, areaMm2: n / (ppm * ppm), base: rgb2hex(gain(chanMedian(px, baseIdx))) };
    const mask = new Uint8Array(n);
    [['dark', mD, -1], ['light', mL, 1]].forEach(([kind, m, sign]) => {
      const lab = new Int32Array(n), diam = [], peaks = [], idxAll = [];
      let count = 0, cov = 0;
      const stack = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        if (!m[i]) continue;
        cov++; idxAll.push(i); mask[i] = sign < 0 ? 1 : 2;
        if (lab[i]) continue;
        let sp = 0, area = 0, ext = 0, extSet = false; stack[sp++] = i; lab[i] = 1;
        while (sp) {
          const j = stack[--sp]; area++;
          const t = L[j] - bg[j];
          if (!extSet || (sign > 0 ? t > ext : t < ext)) { ext = t; extSet = true; }
          const x = j % w, y = (j - x) / w;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
            const k = yy * w + xx; if (m[k] && !lab[k]) { lab[k] = 1; stack[sp++] = k; }
          }
        }
        if (area >= 2) { count++; diam.push(Math.sqrt((4 * area) / Math.PI) / ppm); peaks.push(Math.abs(ext)); }
      }
      out[kind] = {
        coverage: +((cov / n) * 100).toFixed(2), perCm2: +((count / out.areaMm2) * 100).toFixed(1), count,
        dMedian: +median(diam).toFixed(3), dP90: +pct(diam, 0.9).toFixed(3), contrast: +median(peaks).toFixed(1),
        colour: cov ? rgb2hex(gain(chanMedian(px, idxAll.length > 60000 ? idxAll.filter((_, k) => k % 4 === 0) : idxAll))) : null,
      };
    });
    out.total = +(out.dark.coverage + out.light.coverage).toFixed(2);
    out.mask = mask;
    return out;
  }

  /* ---------- recipe helpers ---------- */
  function baseHex(test, pal) {
    const P = (pal && pal.bases) || BASES;
    const a = hex2rgb(P[test.baseA] || BASES[test.baseA] || '#999');
    if (!test.baseB) return rgb2hex(a);
    return rgb2hex(mix(a, hex2rgb(P[test.baseB] || BASES[test.baseB] || '#999'), (test.blend || 50) / 100));
  }
  function speckHex(s, pal) { return s.color || ((pal && pal.speckles) || SPECKLES)[s.name] || SPECKLES[s.name] || '#777'; }
  function classes(test, pal) {
    const bL = Lstar(baseHex(test, pal));
    const bg = baseG(test), tot = bg + (test.speckles || []).reduce((a, s) => a + (+s.g || 0), 0);
    let mL = 0, mD = 0, szW = 0, szG = 0, cL = 0, cD = 0;
    (test.speckles || []).forEach((s) => {
      const g = +s.g || 0; if (!g) return;
      const dl = Lstar(speckHex(s, pal)) - bL;
      if (dl > 5) { mL += g; cL += g * dl; } else if (dl < -5) { mD += g; cD += g * -dl; } else return;
      szW += g * (+s.size || 1.2); szG += g;
    });
    return { massL: mL / tot, massD: mD / tot, size: szG ? szW / szG : 1.2, dLlight: mL ? cL / mL : 0, dLdark: mD ? cD / mD : 0, load: ((tot - bg) / bg) * 100 };
  }

  /* ---------- calibration model ---------- */
  // Each photo with a scale and analysis gives ratios of measured to charged speckle; the fitted factor is the
  // prior blended with those ratios (the prior counts as PRIOR_WEIGHT samples).
  function sampleRatios(sample, test, pal) {
    const m = sample.measure; if (!m || !test) return null;
    const c = classes(test, pal);
    const r = { key: sample.face === 'internal' ? 'internal' : sample.method };
    if (!METHODS[r.key]) return null;
    if (c.massL > 0.005) r.covL = m.light.coverage / 100 / c.massL;
    if (c.massD > 0.005) r.covD = m.dark.coverage / 100 / c.massD;
    const n = (m.light.count || 0) + (m.dark.count || 0);
    if (n > 20) { const md = ((m.light.dMedian * m.light.count) + (m.dark.dMedian * m.dark.count)) / n; r.size = md / c.size; }
    const al = [];
    if (c.dLlight > 3 && m.light.count > 10) al.push(m.light.contrast / (c.dLlight * 2.55));
    if (c.dLdark > 3 && m.dark.count > 10) al.push(m.dark.contrast / (c.dLdark * 2.55));
    if (al.length) r.alpha = Math.min(1, al.reduce((a, b) => a + b, 0) / al.length);
    r.predicted = { light: c.massL, dark: c.massD };
    return r;
  }
  function fit(samples, tests, pal) {
    const byId = {}; (tests || []).forEach((t) => (byId[t.id] = t));
    const model = {};
    Object.keys(METHODS).forEach((k) => {
      const pr = METHODS[k].prior, acc = {};
      ['size', 'covL', 'covD', 'alpha'].forEach((f) => (acc[f] = { s: pr[f] * PRIOR_WEIGHT, w: PRIOR_WEIGHT, vals: [] }));
      model[k] = { acc, n: 0, ids: [] };
    });
    (samples || []).forEach((s) => {
      if (s.exclude || !s.measure) return;
      const r = sampleRatios(s, byId[s.testId], pal); if (!r) return;
      const M = model[r.key]; M.n++; M.ids.push(s.id);
      ['size', 'covL', 'covD', 'alpha'].forEach((f) => { if (r[f] != null && isFinite(r[f])) { M.acc[f].s += r[f]; M.acc[f].w += 1; M.acc[f].vals.push(r[f]); } });
    });
    Object.keys(model).forEach((k) => {
      const M = model[k];
      ['size', 'covL', 'covD', 'alpha'].forEach((f) => {
        const a = M.acc[f]; M[f] = a.s / a.w;
        const v = a.vals; M[f + 'N'] = v.length;
        M[f + 'Sd'] = v.length > 1 ? Math.sqrt(v.reduce((x, y) => x + (y - M[f]) ** 2, 0) / (v.length - 1)) : null;
      });
      M.status = M.n === 0 ? 'prior' : M.n < 3 ? 'early' : 'fitted';
      delete M.acc;
    });
    return model;
  }
  // Learned base colours from photos that were exposure balanced against a neutral reference.
  function learnedBases(samples, tests) {
    const byId = {}; (tests || []).forEach((t) => (byId[t.id] = t));
    const acc = {};
    (samples || []).forEach((s) => {
      const t = byId[s.testId];
      if (s.exclude || !s.measure || !s.wb || !t || t.baseB) return;
      const c = hex2rgb(s.measure.base);
      (acc[t.baseA] = acc[t.baseA] || []).push(c);
    });
    const out = {};
    Object.entries(acc).forEach(([k, arr]) => (out[k] = { hex: rgb2hex([0, 1, 2].map((i) => arr.reduce((a, c) => a + c[i], 0) / arr.length)), n: arr.length }));
    return out;
  }

  /* ---------- renderer ---------- */
  function seedFrom(str) { let h = 1779033703 ^ str.length; for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); } return h >>> 0; }
  function rng(seed) { let a = seed; return function () { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function blob(ctx, x, y, r, R) {
    if (r < 0.9) { ctx.fillRect(x - r, y - r, r * 2, r * 2); return; }
    const n = 5 + Math.floor(R() * 4); ctx.beginPath();
    for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2 + R() * 0.7, rr = r * (0.6 + R() * 0.6); const X = x + Math.cos(a) * rr, Y = y + Math.sin(a) * rr; i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); }
    ctx.closePath(); ctx.fill();
  }
  // test: recipe; face: 'internal' or a method key; f: fitted factors for that key; fov in mm.
  function render(cv, test, f, fov, pal, opt) {
    opt = opt || {};
    const ctx = cv.getContext('2d'), W = cv.width, H = cv.height, A = W * H, ppm = W / fov;
    const R = rng(seedFrom(JSON.stringify([test.baseA, test.baseB, test.blend, test.speckles, opt.key || ''])));
    const P = { bases: Object.assign({}, BASES, pal && pal.bases), speckles: Object.assign({}, SPECKLES, pal && pal.speckles) };
    const a = hex2rgb(P.bases[test.baseA] || '#999');
    ctx.fillStyle = `rgb(${a})`; ctx.fillRect(0, 0, W, H);
    if (test.baseB) {
      const b = hex2rgb(P.bases[test.baseB] || '#999'), r = Math.max(0.6, 0.28 * ppm), cov = (test.blend || 50) / 100;
      const n = Math.min(300000, (cov * A) / (Math.PI * r * r * 0.9)); ctx.fillStyle = `rgb(${b})`;
      for (let i = 0; i < n; i++) blob(ctx, R() * W, R() * H, r * (0.6 + R() * 0.7), R);
    }
    const g = Math.min(120000, A * 0.12);
    for (let i = 0; i < g; i++) { ctx.fillStyle = R() < 0.5 ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.05)'; ctx.fillRect(R() * W, R() * H, 1.2, 1.2); }
    const tot = baseG(test) + (test.speckles || []).reduce((s, x) => s + (+x.g || 0), 0);
    const bc = hex2rgb(baseHex(test, P)), bL = Lstar(rgb2hex(bc));
    (test.speckles || []).forEach((s) => {
      const gr = +s.g || 0; if (!gr) return;
      const hex = s.color || P.speckles[s.name] || '#777', dl = Lstar(hex) - bL;
      const cf = dl > 5 ? f.covL : dl < -5 ? f.covD : (f.covL + f.covD) / 2;
      const cov = Math.min(0.92, (gr / tot) * cf);
      const r = Math.max(0.45, ((+s.size || 1.2) / 2) * ppm * f.size);
      const n = Math.min(260000, (cov * A) / (Math.PI * r * r * 1.1));
      const col = mix(hex2rgb(hex), bc, 1 - f.alpha); ctx.fillStyle = `rgb(${col})`;
      for (let i = 0; i < n; i++) blob(ctx, R() * W, R() * H, r * (0.45 + R() * 1.1), R);
    });
    if (opt.bar !== false) {
      const bar = 10 * ppm; ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fillRect(10, H - 22, bar + 12, 13);
      ctx.fillStyle = '#1d1c1a'; ctx.fillRect(16, H - 17, bar, 3);
    }
  }

  G.Speckle = { BASES, SPECKLES, baseG, METHODS, PRIOR_WEIGHT, DELTA, hex2rgb, rgb2hex, Lstar, analyse, classes, sampleRatios, fit, learnedBases, render, baseHex, speckHex };
})(typeof globalThis !== 'undefined' ? globalThis : window);
