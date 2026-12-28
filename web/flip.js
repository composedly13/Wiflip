// The ripple analysis of the RippleSign paper (ripplesign/io.py and ripple.py), in JavaScript.
export const SETTLE_S = 5, AXIS_WIN_S = 5, CAL_S = 10, R2_MIN = 0.7;

// "C,..." line -> { t (s), sch, fwi, a: 64 amplitudes in buffer order }, or null
export function parseFrame(line) {
  const p = line.split(',');
  if (p.length !== 8 || p[0] !== 'C' || p[7].length !== 88) return null;
  let bin;
  try { bin = atob(p[7]); } catch { return null; }
  const a = new Uint8Array(64);
  for (let i = 0; i < 64; i++) a[i] = bin.charCodeAt(i);
  const n = +p[1], t = +p[2], sch = +p[5];
  return Number.isFinite(n) && Number.isFinite(t) && Number.isFinite(sch) ? { n, us: t, sch, fwi: p[6] === '1', a } : null;
}

// Lowest subcarrier first. Without a secondary channel the buffer runs 0..31, -32..-1.
const ordered = (f) => (f.sch === 0 ? [...f.a.subarray(32), ...f.a.subarray(0, 32)] : [...f.a]);

// Frames x valid subcarriers, each frame scaled to a maximum of 1
export function normalize(frames) {
  const rows = frames.map(ordered), seen = new Array(64).fill(0);
  for (const r of rows) for (let k = 0; k < 64; k++) if (r[k] > 0) seen[k]++;
  const keep = [];
  const bad = frames.some((f) => f.fwi) ? [0, 1, 32, 33] : [];
  for (let k = 0; k < 64; k++) if (seen[k] >= rows.length / 2 && !bad.includes(k)) keep.push(k);
  return rows.map((r) => {
    const v = keep.map((k) => r[k]), m = Math.max(...v) || 1;
    return v.map((x) => x / m);
  });
}

function solve(M, B) { // Gauss-Jordan, B may have several columns
  const n = M.length, A = M.map((r, i) => [...r, ...B[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c];
    for (let j = c; j < A[c].length; j++) A[c][j] /= d;
    for (let r = 0; r < n; r++) if (r !== c) {
      const f = A[r][c];
      if (f) for (let j = c; j < A[r].length; j++) A[r][j] -= f * A[c][j];
    }
  }
  return A.map((r) => r.slice(n));
}

// A straight line plus one sinusoid of period P, fitted to every frame
export function fitRipple(X, P) {
  const n = X[0].length, mean = (n - 1) / 2, sd = Math.sqrt((n * n - 1) / 12);
  const D = Array.from({ length: n }, (_, k) => [1, (k - mean) / sd, Math.cos(2 * Math.PI * k / P), Math.sin(2 * Math.PI * k / P)]);
  const G = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => D.reduce((s, d) => s + d[i] * d[j], 0)));
  const W = solve(G, [0, 1, 2, 3].map((i) => D.map((d) => d[i]))); // 4 x n
  const phase = new Float64Array(X.length), r2 = new Float64Array(X.length);
  for (let f = 0; f < X.length; f++) {
    const x = X[f];
    let a = 0, b = 0, c = 0, s = 0;
    for (let k = 0; k < n; k++) { a += W[0][k] * x[k]; b += W[1][k] * x[k]; c += W[2][k] * x[k]; s += W[3][k] * x[k]; }
    let up = 0, dn = 1e-12;
    for (let k = 0; k < n; k++) {
      const w = c * D[k][2] + s * D[k][3], e = x[k] - a - b * D[k][1];
      up += w * w; dn += e * e;
    }
    phase[f] = Math.atan2(-s, c); r2[f] = up / dn;
  }
  return { phase, r2 };
}

const median = (v) => { const s = Float64Array.from(v).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export function bestPeriod(X, max = 1500) {
  const step = Math.max(1, X.length / max), sub = [];
  for (let i = 0; i < X.length; i += step) sub.push(X[Math.floor(i)]);
  let best = [16, -1];
  for (let P = 12; P <= 22.001; P += 0.25) { const m = median(fitRipple(sub, P).r2); if (m > best[1]) best = [P, m]; }
  return best[0];
}

export function rippleSign(t, phase) {
  const s = new Int8Array(phase.length);
  let i = 0, prev = null;
  while (i < phase.length) {
    const w = Math.floor((t[i] - t[0]) / AXIS_WIN_S);
    let j = i, c = 0, q = 0;
    while (j < phase.length && Math.floor((t[j] - t[0]) / AXIS_WIN_S) === w) { c += Math.cos(2 * phase[j]); q += Math.sin(2 * phase[j]); j++; }
    let axis = Math.atan2(q, c) / 2;
    if (prev !== null && Math.cos(axis - prev) < 0) axis += Math.PI;
    prev = axis;
    for (; i < j; i++) s[i] = Math.cos(phase[i] - axis) >= 0 ? 1 : -1;
  }
  return s;
}

/* Everything the page shows. verdict:
 *   flips      the sign changes in at least 10% of the neighbouring frames
 *   sometimes  between 2% and 10%
 *   steady     at most 2%, and at least 98% of the clear frames on one side
 *   runs       at most 2%, but both sides occur: the ripple moved by about half a period and stayed there
 *   moved      the same, but the jump is not close to half a period, so it is a change of shape and not a flip
 *   noripple   median R2 under 0.3: there is no ripple whose sign could be read
 *   unclear    a ripple is there, but fewer than half of the frames show it clearly
 * Only neighbouring pairs in which both frames fit with R2 >= 0.7 are counted. */
export function analyse(frames) {
  const t = [];
  let wrap = 0;
  frames.forEach((f, i) => { if (i && f.us < frames[i - 1].us - 2 ** 31) wrap += 2 ** 32; t.push((f.us + wrap) / 1e6); });
  const X = normalize(frames);
  if (X.length < 50 || X[0].length < 20) return null;
  const period = bestPeriod(X), { phase, r2 } = fitRipple(X, period), s = rippleSign(t, phase);
  let plus = 0, cal = 0;
  for (let i = 0; i < s.length && t[i] - t[0] < CAL_S; i++) { cal++; if (s[i] > 0) plus++; }
  if (plus / cal < 0.5) for (let i = 0; i < s.length; i++) s[i] = -s[i];
  let pairs = 0, sw = 0, clear = 0, clearPlus = 0;
  const shape = { plus: new Array(X[0].length).fill(0), minus: new Array(X[0].length).fill(0) };
  let np = 0, nm = 0;
  for (let i = 0; i < s.length; i++) {
    const ok = r2[i] >= R2_MIN;
    if (ok) {
      clear++;
      if (s[i] > 0) { clearPlus++; np++; X[i].forEach((v, k) => { shape.plus[k] += v; }); }
      else { nm++; X[i].forEach((v, k) => { shape.minus[k] += v; }); }
    }
    if (i && ok && r2[i - 1] >= R2_MIN && frames[i].n - frames[i - 1].n === 1) { pairs++; if (s[i] !== s[i - 1]) sw++; }
  }
  // How far the ripple moves at a change of side, in degrees: up to 20 clear frames before against 20 after
  const seq = [];
  for (let i = 0; i < s.length; i++) if (r2[i] >= R2_MIN) seq.push(i);
  const jumps = [];
  for (let j = 1; j < seq.length; j++) {
    if (s[seq[j]] === s[seq[j - 1]]) continue;
    const mean = (from, step) => {
      let c = 0, q = 0;
      for (let k = from, m = 0; m < 20 && k >= 0 && k < seq.length && s[seq[k]] === s[seq[from]]; k += step, m++) { c += Math.cos(phase[seq[k]]); q += Math.sin(phase[seq[k]]); }
      return Math.atan2(q, c);
    };
    const d = mean(j, 1) - mean(j - 1, -1);
    jumps.push(Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) * 180 / Math.PI);
  }
  const jump = jumps.length ? median(jumps) : null;
  const p = clear ? clearPlus / clear : NaN, rate = pairs ? sw / pairs : NaN, r2med = median(r2), share = clear / s.length;
  let verdict;
  if (r2med < 0.3) verdict = 'noripple';
  else if (share < 0.5 || pairs < 50) verdict = 'unclear';
  else if (rate > 0.02) verdict = rate >= 0.1 ? 'flips' : 'sometimes';
  else if (Math.min(p, 1 - p) < 0.02) verdict = 'steady';
  else verdict = jump >= 135 ? 'runs' : 'moved';
  return {
    verdict, period, rate, p, expected: 2 * p * (1 - p), r2: r2med, clear: share, frames: s.length, signs: s, r2s: r2, t, jump, changes: jumps.length,
    plus: np ? shape.plus.map((v) => v / np) : null, minus: nm ? shape.minus.map((v) => v / nm) : null,
  };
}
