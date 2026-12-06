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


  /* ---------- automatic calibration: ruler scale, white reference, clean area ---------- */
  function dilate(m, w, h, r) {
    const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) { let run = 0; for (let x = 0; x < w + r; x++) { if (x < w && m[y * w + x]) run = r * 2 + 1; if (x - r >= 0 && x - r < w && run > 0) t[y * w + x - r] = 1; if (run > 0) run--; } }
    for (let x = 0; x < w; x++) { let run = 0; for (let y = 0; y < h + r; y++) { if (y < h && t[y * w + x]) run = r * 2 + 1; if (y - r >= 0 && y - r < h && run > 0) o[(y - r) * w + x] = 1; if (run > 0) run--; } }
    return o;
  }
  function downscale(px, w, h, maxDim) {
    const k = Math.min(1, maxDim / Math.max(w, h)), sw = Math.max(1, Math.floor(w * k)), sh = Math.max(1, Math.floor(h * k));
    const out = new Uint8ClampedArray(sw * sh * 4);
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { const sx = Math.min(w - 1, Math.floor((x + 0.5) / k)), sy = Math.min(h - 1, Math.floor((y + 0.5) / k)), a = (sy * w + sx) * 4, b = (y * sw + x) * 4; out[b] = px[a]; out[b + 1] = px[a + 1]; out[b + 2] = px[a + 2]; out[b + 3] = 255; }
    return { px: out, w: sw, h: sh, k };
  }
  // Finds the white ruler, reads its tick spacing (1 mm) and the white reference colour.
  function findRuler(sm, full) {
    const w = sm.w, h = sm.h, n = w * h, a = sm.px;
    let m = new Uint8Array(n);
    for (let i = 0; i < n; i++) { const r = a[i * 4], g = a[i * 4 + 1], b = a[i * 4 + 2], mn = Math.min(r, g, b), mx = Math.max(r, g, b); if (mn > 150 && mx - mn < 45) m[i] = 1; }
    m = open2(open2(m, w, h), w, h);
    const lab = new Int32Array(n), stack = new Int32Array(n); let best = null, id = 0;
    for (let i = 0; i < n; i++) {
      if (!m[i] || lab[i]) continue;
      id++; let sp = 0, cnt = 0; stack[sp++] = i; lab[i] = id;
      while (sp) { const j = stack[--sp]; cnt++; const x = j % w, y = (j - x) / w;
        if (x > 0 && m[j - 1] && !lab[j - 1]) { lab[j - 1] = id; stack[sp++] = j - 1; }
        if (x < w - 1 && m[j + 1] && !lab[j + 1]) { lab[j + 1] = id; stack[sp++] = j + 1; }
        if (y > 0 && m[j - w] && !lab[j - w]) { lab[j - w] = id; stack[sp++] = j - w; }
        if (y < h - 1 && m[j + w] && !lab[j + w]) { lab[j + w] = id; stack[sp++] = j + w; } }
      if (!best || cnt > best.cnt) best = { id, cnt };
    }
    const mask = new Uint8Array(n);
    if (best) for (let i = 0; i < n; i++) if (lab[i] === best.id) mask[i] = 1;
    const out = { mask, ppm: 0, conf: 0, wb: null };
    if (!best || best.cnt < n * 0.04) return out;
    out.dbg = { frac: +(best.cnt / n).toFixed(3) };
    let mx = 0, my = 0; const xs = [], ys = [];
    for (let i = 0; i < n; i++) if (mask[i]) { const x = i % w, y = (i - x) / w; xs.push(x); ys.push(y); mx += x; my += y; }
    mx /= xs.length; my /= xs.length;
    let sxx = 0, syy = 0, sxy = 0; for (let i = 0; i < xs.length; i++) { const dx = xs[i] - mx, dy = ys[i] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), ax = Math.cos(th), ay = Math.sin(th), px_ = -ay, py_ = ax;
    let tmin = 1e9, tmax = -1e9, pmin = 1e9, pmax = -1e9;
    for (let i = 0; i < xs.length; i++) { const dx = xs[i] - mx, dy = ys[i] - my, t = dx * ax + dy * ay, p = dx * px_ + dy * py_; if (t < tmin) tmin = t; if (t > tmax) tmax = t; if (p < pmin) pmin = p; if (p > pmax) pmax = p; }
    // white reference from the brighter half of the ruler pixels
    const lums = []; for (let i = 0; i < n; i++) if (mask[i]) lums.push((a[i * 4] + a[i * 4 + 1] + a[i * 4 + 2]) / 3);
    const lcut = pct(lums, 0.4), cs = [[], [], []];
    for (let i = 0; i < n; i++) if (mask[i] && (a[i * 4] + a[i * 4 + 1] + a[i * 4 + 2]) / 3 >= lcut) for (let c = 0; c < 3; c++) cs[c].push(a[i * 4 + c]);
    const med = cs.map(median);
    if ((med[0] + med[1] + med[2]) / 3 > 170) out.wb = med.map((v) => +Math.max(0.6, Math.min(1.6, 240 / Math.max(1, v))).toFixed(4));
    // tick spacing along the ruler, sampled at full resolution
    out.dbg.elong = +((tmax - tmin) / Math.max(1, pmax - pmin)).toFixed(2);
    if (out.dbg.elong < 3.5) { out.wb = null; return out; }
    const k = sm.k, W = full.w, H = full.h, g = full.px, cx = mx / k, cy = my / k, T0 = tmin / k + 10, T1 = tmax / k - 10, pw = (pmax - pmin) / k;
    if (T1 - T0 < 400) return out;
    const samp = (x, y) => { const x0 = Math.floor(x), y0 = Math.floor(y); if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) return NaN; const fx = x - x0, fy = y - y0, i = (y0 * W + x0) * 4;
      return g[i + 1] * (1 - fx) * (1 - fy) + g[i + 5] * fx * (1 - fy) + g[i + W * 4 + 1] * (1 - fx) * fy + g[i + W * 4 + 5] * fx * fy; };
    const nT = Math.floor(T1 - T0); let bestEdge = null;
    for (const [edge, dth] of [-1, 1].flatMap((e) => [-4, -3, -2, -1, 0, 1, 2, 3, 4].map((d) => [e, d * 0.012]))) {
      const lo = edge < 0 ? pmin / k : pmax / k - 0.22 * pw, prof = new Float32Array(nT); let ok = true;
      const cs = Math.cos(dth), sn = Math.sin(dth), bx = ax * cs - ay * sn, by = ax * sn + ay * cs, qx = -by, qy = bx;
      for (let j = 0; j < nT; j++) {
        const t = T0 + j; let s = 0, c = 0;
        for (let q = 0; q < 8; q++) { const pp = lo + (q / 7) * 0.22 * pw, v = samp(cx + t * bx + pp * qx, cy + t * by + pp * qy); if (!isNaN(v)) { s += v; c++; } }
        if (c < 4) { ok = false; break; } prof[j] = s / c;
      }
      if (!ok) continue;
      const base = blur1(prof, 30), p = new Float32Array(nT); let mean = 0;
      for (let j = 0; j < nT; j++) { p[j] = prof[j] - base[j]; mean += p[j]; } mean /= nT; for (let j = 0; j < nT; j++) p[j] -= mean;
      const maxLag = Math.min(nT - 50, 400), ac = new Float32Array(maxLag + 2);
      for (let l = 0; l <= maxLag + 1; l++) { let s = 0; for (let j = 0; j + l < nT; j++) s += p[j] * p[j + l]; ac[l] = s / (nT - l); }
      for (let l = maxLag + 1; l >= 0; l--) ac[l] /= ac[0] || 1;
      let first = 0; for (let l = 5; l <= 50 && l < maxLag; l++) if (ac[l] > ac[l - 1] && ac[l] >= ac[l + 1] && ac[l] > 0.2) { first = l; break; }
      if (first && (!bestEdge || ac[first] > bestEdge.conf)) bestEdge = { ac, first, conf: ac[first], maxLag };
    }
    out.dbg.edges = bestEdge ? bestEdge.first : 0;
    if (!bestEdge) return out;
    const ac = bestEdge.ac, peak = (c) => { let l = Math.round(c); const r = Math.max(2, Math.round(c * 0.08)); let bl = -1, bv = -9; for (let q = l - r; q <= l + r; q++) if (q > 1 && q < bestEdge.maxLag && ac[q] > bv) { bv = ac[q]; bl = q; }
      if (bl < 2 || bl >= bestEdge.maxLag || !(ac[bl] > ac[bl - 1] && ac[bl] >= ac[bl + 1])) return 0; const d = ac[bl - 1] - 2 * ac[bl] + ac[bl + 1]; return d < 0 ? bl + (0.5 * (ac[bl - 1] - ac[bl + 1])) / d : bl; };
    let p0 = peak(bestEdge.first) || bestEdge.first, sm1 = 0, sm2 = 0;
    for (let mlt = 1; mlt <= 8; mlt++) { const l = peak(p0 * mlt); if (l) { sm1 += mlt * l; sm2 += mlt * mlt; p0 = sm1 / sm2; } else if (mlt > 2) break; }
    const ppm = sm1 && sm2 ? sm1 / sm2 : p0;
    if (ppm >= 4 && ppm <= 45) { out.ppm = +ppm.toFixed(2); out.conf = +bestEdge.conf.toFixed(2); }
    return out;
  }
  function blur1(a, r) { const n = a.length, o = new Float32Array(n), cs = new Float64Array(n + 1); for (let i = 0; i < n; i++) cs[i + 1] = cs[i] + a[i]; for (let i = 0; i < n; i++) { const lo = Math.max(0, i - r), hi = Math.min(n, i + r + 1); o[i] = (cs[hi] - cs[lo]) / (hi - lo); } return o; }
  // Largest clean patch of the main surface: no ruler, chalk, shadow or background.
  function findArea(sm, ruler) {
    const w = sm.w, h = sm.h, n = w * h, a = sm.px, CELL = 12, cw = Math.floor(w / CELL), ch = Math.floor(h / CELL);
    if (cw < 4 || ch < 4) return null;
    const white = new Uint8Array(n);
    for (let i = 0; i < n; i++) { const mn = Math.min(a[i * 4], a[i * 4 + 1], a[i * 4 + 2]), mx = Math.max(a[i * 4], a[i * 4 + 1], a[i * 4 + 2]); if (mn > 140 && mx - mn < 50) white[i] = 1; }
    const rex = dilate(ruler.mask, w, h, 6);
    const cell = [], ok0 = new Uint8Array(cw * ch), bad0 = new Uint8Array(cw * ch);
    for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
      let s = [0, 0, 0], wh = 0, rx = 0;
      for (let y = cy * CELL; y < cy * CELL + CELL; y++) for (let x = cx * CELL; x < cx * CELL + CELL; x++) { const i = y * w + x; if (white[i]) wh++; if (rex[i]) rx++; s[0] += a[i * 4]; s[1] += a[i * 4 + 1]; s[2] += a[i * 4 + 2]; }
      const c = cy * cw + cx; cell[c] = s.map((v) => v / (CELL * CELL)); bad0[c] = rx > 0 || wh > CELL * CELL * 0.3 ? 1 : 0;
    }
    for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) { let bad = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = cx + dx, y = cy + dy; if (x >= 0 && y >= 0 && x < cw && y < ch && bad0[y * cw + x]) bad = 1; } ok0[cy * cw + cx] = bad ? 0 : 1; }
    const centre = []; for (let cy = Math.floor(ch * 0.2); cy < Math.ceil(ch * 0.8); cy++) for (let cx = Math.floor(cw * 0.2); cx < Math.ceil(cw * 0.8); cx++) if (ok0[cy * cw + cx]) centre.push(cell[cy * cw + cx]);
    const pool = centre.length > 8 ? centre : cell.filter((_, c) => ok0[c]);
    if (pool.length < 4) return null;
    const ref = [0, 1, 2].map((c) => median(pool.map((v) => v[c])));
    const refL = (ref[0] + ref[1] + ref[2]) / 3, tol = 0.38 * refL, rr = ref[0] / Math.max(1, ref[1]), rb = ref[2] / Math.max(1, ref[1]);
    const ok = new Uint8Array(cw * ch);
    for (let c = 0; c < cw * ch; c++) { const v = cell[c], l = (v[0] + v[1] + v[2]) / 3; ok[c] = ok0[c] && Math.abs(l - refL) < tol && Math.abs(v[0] / Math.max(1, v[1]) - rr) < 0.1 && Math.abs(v[2] / Math.max(1, v[1]) - rb) < 0.1 ? 1 : 0; }
    // largest rectangle (aspect limited to 3:1) in the grid
    const hist = new Int32Array(cw); let best = null;
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) hist[x] = ok[y * cw + x] ? hist[x] + 1 : 0;
      for (let x = 0; x < cw; x++) { let mnh = 1e9; for (let x2 = x; x2 < cw; x2++) { mnh = Math.min(mnh, hist[x2]); if (!mnh) break; const rw = x2 - x + 1; let ew = Math.min(rw, mnh * 3), eh = Math.min(mnh, rw * 3); const ar = ew * eh; if (!best || ar > best.ar) best = { ar, x: x + Math.floor((rw - ew) / 2), y: y - mnh + 1 + Math.floor((mnh - eh) / 2), w: ew, h: eh }; } }
    }
    if (G.SpeckleDbg) G.SpeckleDbg.area = { ref, tol, okCells: ok.reduce((a, b) => a + b, 0), cells: cw * ch, best };
    if (!best || best.w < 5 || best.h < 5) best = { x: Math.floor(cw * 0.25), y: Math.floor(ch * 0.25), w: Math.max(5, Math.floor(cw * 0.5)), h: Math.max(5, Math.floor(ch * 0.5)), fallback: true };
    const k = sm.k;
    return { x: Math.round((best.x * CELL) / k), y: Math.round((best.y * CELL) / k), w: Math.round((best.w * CELL) / k), h: Math.round((best.h * CELL) / k), guess: !!best.fallback };
  }
  // px: full image RGBA. Returns { ppm, wb, crop, conf, found } where each part may be missing.
  function autoDetect(px, w, h) {
    const sm = downscale(px, w, h, 1000), full = { px, w, h };
    const ruler = findRuler(sm, full), crop = findArea(sm, ruler);
    return { ppm: ruler.ppm || 0, conf: ruler.conf, wb: ruler.wb, crop, ruler: !!ruler.wb || !!ruler.ppm, dbg: ruler.dbg };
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

  G.Speckle = { autoDetect, BASES, SPECKLES, baseG, METHODS, PRIOR_WEIGHT, DELTA, hex2rgb, rgb2hex, Lstar, analyse, classes, sampleRatios, fit, learnedBases, render, baseHex, speckHex };
})(typeof globalThis !== 'undefined' ? globalThis : window);
