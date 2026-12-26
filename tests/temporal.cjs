// (3.4.8) node tests for the temporal cloud modules' pure-JS parts (no GPU):
//   CloudTemporal (web/js/chase/cloudtemporal.js): MODES, PRESETS, scaleFor, jitter / seed quality, step() resets,
//     autoScale hysteresis, vramBytes
//   CloudMotion (web/js/chase/cloudmotion.js): zero motion, drift translation, nest continuity, vortex reactive mask,
//     wind decode
//   static GLSL checks of every shader string either module exposes
// Tolerant of field names where INTERFACES.md leaves them open, strict on behaviour.
// Run from the patch folder: node tests/temporal.cjs   (exit code 1 on any failure)
'use strict';
const T = require('./_tlib.cjs');
const { test, skip, note, done } = T.runner('temporal');
const near = (a, b, e) => Math.abs(a - b) <= e;
const ok = (c, m) => { if (!c) throw new Error(m); };

// CT_MODULE=path: test another implementation (e.g. a reference mock while cloudtemporal.js is in progress)
const CT = process.env.CT_MODULE ? { mod: require(require('path').resolve(process.env.CT_MODULE)) } : T.loadModule('cloudtemporal.js', 'CloudTemporal');
const CM = T.loadModule('cloudmotion.js', 'CloudMotion');
const C = CT.mod, M = CM.mod;
const needCT = () => { if (!C) throw new Error('CloudTemporal not loadable: ' + CT.err); };
const needCM = () => { if (!M) throw new Error('CloudMotion not loadable: ' + CM.err); };

// =============================================================== CloudTemporal
const PRESET_NAMES = ['performance', 'balanced', 'quality', 'ultra'];
const modeList = () => Array.isArray(C.MODES) ? C.MODES.map(m => typeof m === 'string' ? m : m.id || m.name) : Object.keys(C.MODES || {});
const presetScale = p => typeof p === 'number' ? p : p && (p.scale ?? p.s ?? p.cloudScale ?? p.res);

test('CloudTemporal: MODES lists off/performance/balanced/quality/ultra/auto', () => {
  needCT();
  const m = modeList();
  const miss = ['off', ...PRESET_NAMES, 'auto'].filter(x => !m.includes(x));
  ok(!miss.length, 'missing modes: ' + miss.join() + ' (have ' + m.join() + ')');
});

test('CloudTemporal: PRESETS scales in (0,1], ordered performance < balanced < quality < ultra', () => {
  needCT();
  const s = PRESET_NAMES.map(n => presetScale(C.PRESETS && C.PRESETS[n]));
  ok(s.every(v => Number.isFinite(v) && v > 0.3 && v <= 1), 'scales ' + JSON.stringify(s));
  for (let i = 1; i < s.length; i++) ok(s[i] > s[i - 1], 'not increasing: ' + JSON.stringify(s));
  return PRESET_NAMES.map((n, i) => n + ' ' + s[i]).join(', ');
});

const sf = (...a) => { const r = C.scaleFor(...a); return typeof r === 'number' ? r : r && (r.scale ?? r.s); };
test('CloudTemporal: scaleFor (presets, numeric override, off, unknown mode, auto range)', () => {
  needCT();
  for (const n of PRESET_NAMES) ok(near(sf(n, 'mode', null), presetScale(C.PRESETS[n]), 1e-9), n + ' with override "mode" != preset');
  for (const n of PRESET_NAMES) ok(near(sf(n, undefined, null), presetScale(C.PRESETS[n]), 1e-9), n + ' with no override != preset');
  for (const v of [0.5, 0.6, 0.67, 0.75, 0.85, 1]) ok(near(sf('balanced', v, null), v, 1e-9), 'override ' + v + ' -> ' + sf('balanced', v, null));
  const off = sf('off', 'mode', null);
  ok(off === 1 || off === 0 || off == null, 'off -> ' + off + ' (want passthrough: 1 / 0 / null)');
  let bog; try { bog = sf('bogus', 'mode', null); } catch (e) { throw new Error('scaleFor("bogus") throws: ' + e.message); }
  ok(bog == null || (Number.isFinite(bog) && bog > 0 && bog <= 1), 'bogus mode -> ' + bog);
  for (const bad of [0.1, 7, NaN, 'x']) { const v = sf('balanced', bad, null); ok(Number.isFinite(v) && v >= 0.3 && v <= 1, 'invalid override ' + bad + ' -> ' + v); }
  const st = C.createState();
  const a = sf('auto', 'mode', st);
  ok(Number.isFinite(a) && a >= 0.45 && a <= 0.9, 'auto -> ' + a);
});

// ---- jitter / seed
const J = i => { const j = C.jitter(i); return [j[0], j[1]]; };
function disc(pts) {                   // star discrepancy over anchored boxes at the point coordinates
  const n = pts.length, xs = [...pts.map(p => p[0]), 1], ys = [...pts.map(p => p[1]), 1];
  let d = 0;
  for (const x of xs) for (const y of ys) {
    let o = 0, c = 0;
    for (const p of pts) { if (p[0] < x && p[1] < y) o++; if (p[0] <= x && p[1] <= y) c++; }
    d = Math.max(d, x * y - o / n, c / n - x * y);
  }
  return d;
}
const cells = (pts, g) => new Set(pts.map(p => Math.min(g - 1, Math.floor(p[0] * g)) + ',' + Math.min(g - 1, Math.floor(p[1] * g)))).size;
const period = (seq, eq) => { for (let p = 1; p < seq.length; p++) if (seq.every((v, i) => i + p >= seq.length || eq(v, seq[i + p]))) return p; return seq.length; };

test('CloudTemporal: jitter(i) in [-0.5,0.5), deterministic, centred', () => {
  needCT();
  for (let i = 0; i < 256; i++) {
    const j = J(i);
    ok(j.every(v => Number.isFinite(v) && v >= -0.5 && v < 0.5), `jitter(${i}) = ${j}`);
    ok(J(i)[0] === j[0] && J(i)[1] === j[1], 'not deterministic at ' + i);
  }
  const P = period([...Array(128)].map((_, i) => J(i)), (a, b) => a[0] === b[0] && a[1] === b[1]);
  const n = Math.min(P, 64), pts = [...Array(n)].map((_, i) => J(i));
  const mx = pts.reduce((s, p) => s + p[0], 0) / n, my = pts.reduce((s, p) => s + p[1], 0) / n;
  ok(Math.abs(mx) < 0.07 && Math.abs(my) < 0.07, `mean over a period (${n}) off-centre: ${mx.toFixed(3)}, ${my.toFixed(3)}`);
  return 'period ' + (P >= 128 ? '>= 128' : P);
});

test('CloudTemporal: jitter low-discrepancy (first 16 / 64 points), no period < 8', () => {
  needCT();
  const pts = n => [...Array(n)].map((_, i) => J(i).map(v => v + 0.5));
  const P = period([...Array(128)].map((_, i) => J(i)), (a, b) => a[0] === b[0] && a[1] === b[1]);
  ok(P >= 8, 'jitter repeats every ' + P + ' frames (< 8: too few subpixel positions)');
  // calibrated: Halton(2,3) 16 pts D*=0.17, 14/16 cells; R2 0.24, 15/16; uniform random median 0.27, ~12/16
  const n16 = Math.min(16, P), p16 = pts(n16), d16 = disc(p16), c16 = cells(p16, n16 >= 16 ? 4 : 2);
  ok(d16 <= (n16 >= 16 ? 0.25 : 0.33), `first ${n16}: discrepancy ${d16.toFixed(3)} (random ~0.27)`);
  ok(c16 >= (n16 >= 16 ? 13 : 4), `first ${n16}: ${c16} grid cells covered`);
  let msg = `16: D*=${d16.toFixed(3)} cells ${c16}`;
  if (P >= 64) {
    const p64 = pts(64), d64 = disc(p64), c64 = cells(p64, 8);
    ok(d64 <= 0.09 && c64 >= 48, `first 64: discrepancy ${d64.toFixed(3)} (random ~0.15), ${c64}/64 cells`);
    msg += `; 64: D*=${d64.toFixed(3)} cells ${c64}`;
  } else note(`jitter period ${P} (< 64; INTERFACES allows an 8-16 phase Halton). The (jitter, seed) pair is tested for period >= 64.`);
  const dist = [...Array(63)].map((_, i) => Math.hypot(J(i + 1)[0] - J(i)[0], J(i + 1)[1] - J(i)[1]));
  ok(Math.min(...dist) > 0.02, 'two consecutive jitters nearly equal (min step ' + Math.min(...dist).toFixed(3) + ')');
  return msg;
});

test('CloudTemporal: seed(i) in [0,1), spread, decorrelated from jitter, (jitter,seed) period >= 64', () => {
  needCT();
  ok(typeof C.seed === 'function', 'seed() not exported');
  const N = 128, s = [...Array(N)].map((_, i) => C.seed(i)), j = [...Array(N)].map((_, i) => J(i));
  ok(s.every(v => Number.isFinite(v) && v >= 0 && v < 1), 'seed out of [0,1)');
  const bins = new Set(s.slice(0, 64).map(v => Math.floor(v * 8)));
  ok(bins.size === 8, '64 seeds cover only ' + bins.size + '/8 bins');
  const corr = (a, b) => { const n = a.length, ma = a.reduce((x, y) => x + y) / n, mb = b.reduce((x, y) => x + y) / n;
    let c = 0, va = 0, vb = 0; for (let i = 0; i < n; i++) { c += (a[i] - ma) * (b[i] - mb); va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; }
    return c / Math.sqrt(va * vb || 1); };
  const cx = corr(s.slice(0, 64), j.slice(0, 64).map(v => v[0])), cy = corr(s.slice(0, 64), j.slice(0, 64).map(v => v[1]));
  ok(Math.abs(cx) < 0.3 && Math.abs(cy) < 0.3, `seed correlated with jitter: r_x ${cx.toFixed(2)}, r_y ${cy.toFixed(2)}`);
  ok(!s.slice(0, 64).every((v, i) => near(v, j[i][0] + 0.5, 1e-9) || near(v, j[i][1] + 0.5, 1e-9)), 'seed equals a jitter axis');
  const P = period(s.map((v, i) => [v, j[i][0], j[i][1]]), (a, b) => a.every((v, k) => v === b[k]));
  ok(P >= 64, '(jitter, seed) repeats every ' + P + ' frames');
  const ds = Math.min(...s.slice(0, 63).map((v, i) => Math.abs(v - s[i + 1])));
  return `r_x ${cx.toFixed(2)} r_y ${cy.toFixed(2)}, pair period ${P >= 127 ? '>=128' : P}, min step ${ds.toFixed(3)}`;
});

// ---- step(): resets
// a baseline frame description with every alias the interface leaves open (camera as eye/target/fov and yaw/pitch)
function frameInfo(o = {}) {
  const yaw = o.yaw ?? 0, pitch = o.pitch ?? 0.05, eye = o.eye || [0, -5000, 10];
  const dir = [Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];
  const target = eye.map((v, i) => v + dir[i] * 1000);
  const W = o.W ?? 1280, H = o.H ?? 720, mode = o.mode ?? 'balanced';
  const cut = o.camCut || { n: 0, reason: '' };
  return {
    mode, temporal: mode, W, H, width: W, height: H, cloudScale: o.cloudScale ?? 'mode', override: o.cloudScale ?? 'mode',
    eye, target, dir, yaw, pitch, fov: o.fov ?? 1.08, camCut: cut, cut, camEpoch: cut.n, cutReason: cut.reason,
    now: o.now, dt: 1 / 60, frame: o.frame, gpuMs: o.gpuMs ?? 10, budgetMs: 16.7, loadLevel: o.loadLevel ?? 0,
    supported: true, gfx: o.gfx ?? true, volSeq: o.volSeq ?? 1, recentre: !!o.recentre, boxEpoch: o.boxEpoch ?? 0,
    boxKey: 'box' + (o.boxEpoch ?? 0), contextRestored: !!o.contextRestored, contextEpoch: o.contextEpoch ?? 0,
    contextGen: o.contextEpoch ?? 0, volumeReset: !!o.volumeReset, ...o.extra,
  };
}
const planReset = p => !!(p && (p.reset === true || p.reset === 'full' || (Array.isArray(p.reasons) && p.reset !== false && p.reasons.length && p.reset)));
function runSteps(seq) {
  const st = C.createState(); let now = 0, f = 0, out = [];
  for (const o of seq) { now += 16.7; out.push(C.step(st, frameInfo({ now, frame: f++, ...o }))); }
  return { st, out };
}
const BASE = () => Array(6).fill({});
test('CloudTemporal: step() plan shape; init reset once, then steady', () => {
  needCT();
  const { out } = runSteps(BASE());
  const p = out[0];
  ok(p && typeof p === 'object', 'step() returned ' + p);
  for (const k of ['active', 'lw', 'lh', 'jitter', 'seed', 'reset', 'reasons']) ok(k in p, 'plan lacks ' + k + ' (has ' + Object.keys(p).join() + ')');
  ok(p.active === true, 'balanced plan not active');
  ok(Number.isInteger(p.lw) && Number.isInteger(p.lh) && p.lw > 0 && p.lh > 0 && p.lw <= 1280 && p.lh <= 720, `lw x lh = ${p.lw} x ${p.lh}`);
  ok(near(p.lw / 1280, presetScale(C.PRESETS.balanced), 0.02), `balanced lw ${p.lw} for W 1280`);
  ok(planReset(out[0]), 'first frame did not reset (reason init expected)');
  ok(out.slice(1).every(q => !planReset(q)), 'steady frames reset: ' + out.map(q => JSON.stringify(q.reasons)).join(' '));
  ok(out[1].jitter[0] !== out[2].jitter[0] || out[1].jitter[1] !== out[2].jitter[1], 'jitter does not change frame to frame');
  return `${p.lw}x${p.lh}, reasons[0] ${JSON.stringify(out[0].reasons)}`;
});

test('CloudTemporal: step() off mode is inactive and never asks for history', () => {
  needCT();
  const { out } = runSteps(Array(3).fill({ mode: 'off' }));
  ok(out.every(p => !p.active), 'off plan active');
});

const FULL = {
  resize: { W: 1600, H: 900 },
  'mode change': { mode: 'quality' },
  camCut: { camCut: { n: 1, reason: 'teleport' } },
  'eye jump 500 m': { eye: [500, -5000, 10] },
  'yaw 40 deg': { yaw: 40 * Math.PI / 180 },
  'pitch 30 deg': { pitch: 0.05 + 30 * Math.PI / 180 },
  'fov +10 %': { fov: 1.188 },
  'recentre (box epoch)': { recentre: true, boxEpoch: 1 },
  'context restore': { contextRestored: true, contextEpoch: 1 },
  'hard volume replace': { volumeReset: true },
  'gfx toggle': { gfx: false },
};
for (const [name, ch] of Object.entries(FULL)) {
  test('CloudTemporal: full reset exactly once on ' + name, () => {
    needCT();
    // events: one frame with the change; persistent changes (size/mode/eye/...) stay, flags (recentre/restore) clear
    const pulse = 'recentre' in ch || 'contextRestored' in ch || 'volumeReset' in ch;
    const after = pulse ? Object.fromEntries(Object.entries(ch).filter(([k]) => !['recentre', 'contextRestored', 'volumeReset'].includes(k))) : ch;
    const { out } = runSteps([...BASE(), ch, after, after, after]);
    const r = out.slice(6).map(planReset);
    ok(r[0], 'no reset (reasons ' + JSON.stringify(out[6].reasons) + ') -- interface field may differ; plan ' + JSON.stringify(out[6]).slice(0, 200));
    ok(!r[1] && !r[2] && !r[3], 'reset repeated on following frames: ' + r.join());
    return 'reasons ' + JSON.stringify(out[6].reasons);
  });
}
test('CloudTemporal: a cloud-scale step alone keeps the full-size history', () => {
  needCT();
  const { out } = runSteps([...BASE(), { cloudScale: 0.85 }, { cloudScale: 0.85 }]);
  ok(out[6].lw === 1088 && !planReset(out[6]) && !planReset(out[7]), 'reset: ' + JSON.stringify(out[6].reasons));
});
test('CloudMotion: a nest\'s motion follows its vortex, not the air whirling through a steady funnel', () => {
  needCM();
  const n = 80, L = 6000, R = 200, Vm = 60, U = [15, 8];
  const wind = (i, q) => { const x = (q[0] - .5) * L, y = (q[1] - .5) * L, r = Math.hypot(x, y) || 1, v = Vm * (r < R ? r / R : R / r); return [U[0] - v * y / r, U[1] + v * x / r, 0]; };
  const st = s => ({ k: .02, cx: 0, cy: 0, size: [2, 2, .36], hasWind: true, windB: {}, dTIns: .05, insWarp: [true], insVel: [[...U, 0, s]],
    insets: [{ box: [-L / 2, -L / 2, L / 2, L / 2], ztop: 5000, dx: 37, wind: [n, n, 56] }] });
  const P = [R / 1000 * .02, 0, .01], perM = .02 / 1000, d = s => M.motionAt(st(s), P, wind).map(v => v / perM / .05);
  const far = d(10), near0 = d(.1);
  ok(Math.hypot(far[0] - U[0], far[1] - U[1]) < 0.2 * Vm, 'traced 10 s: ' + far); ok(near(near0[1], U[1] + Vm, 1), 'traced 0.1 s: ' + near0);
});
test('CloudTemporal: small motion (2 m, 1 deg, fov +1 %) does not reset', () => {
  needCT();
  const seq = BASE();
  for (let i = 1; i <= 30; i++) seq.push({ eye: [0, -5000 + 2 * i, 10], yaw: i * Math.PI / 180, fov: 1.08 * (1 + 0.01 * (i % 2)) });
  const { out } = runSteps(seq);
  const bad = out.slice(6).map((p, i) => planReset(p) ? i + ':' + JSON.stringify(p.reasons) : null).filter(Boolean);
  ok(!bad.length, 'resets: ' + bad.join(' '));
});
test('CloudTemporal: reactive signals (crossfade, light rebuild, nest change, flash, mix) do not full-reset', () => {
  needCT();
  const ev = { reactive: { flash: 1, light: true, xfade: 0.5, mix: true, nest: true }, xfade: 0.5, crossfade: true, lightRebuilt: true, lightRebuild: true, nestChanged: [true, false, false, false],
    flash: 1, flashI: 1, mix: true, mixed: true, volSeq: 2, blend: true, warp: false };
  const { out } = runSteps([...BASE(), { extra: ev }, { extra: ev }, {}]);
  const r = out.slice(6).map(planReset);
  ok(!r.some(Boolean), 'full reset on a reactive event: ' + out.slice(6).map(p => JSON.stringify(p.reasons)).join(' '));
  const rg = out[6].reactiveGlobal;
  if (rg === undefined) return skip('plan.reactiveGlobal not present');
  ok(Number.isFinite(rg) && rg >= 0 && rg <= 1, 'reactiveGlobal ' + rg);
  return 'reactiveGlobal on event ' + rg + ', after ' + out[8].reactiveGlobal;
});

// ---- autoScale hysteresis
test('CloudTemporal: autoScale hysteresis under a noisy GPU trace, pressure, recovery, loadLevel', () => {
  needCT();
  ok(typeof C.autoScale === 'function', 'autoScale not exported');
  let clk = 0;
  const val = r => typeof r === 'number' ? r : r && (r.scale ?? r.s);
  let seed = 3; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const st = C.createState(), hist = [];
  // 1200 frames around the budget: 16.7 ms +- 25 % noise and occasional 40 ms spikes
  for (let i = 0; i < 1200; i++) {
    const ms = 16.7 * (0.75 + 0.5 * rnd()) + (rnd() < 0.02 ? 25 : 0);
    let v = val(C.autoScale(st, ms, 16.7, 0, (clk += 16.7))); if (v === undefined) v = sf('auto', 'mode', st);
    hist.push(v);
  }
  ok(hist.every(v => Number.isFinite(v) && v >= 0.45 && v <= 0.9), 'auto scale out of range');
  let changes = 0, flips = 0;
  for (let i = 1; i < hist.length; i++) if (hist[i] !== hist[i - 1]) {
    changes++;
    for (let k = i + 1; k < Math.min(hist.length, i + 60); k++) if (hist[k] !== hist[k - 1]) { if (hist[k] === hist[i - 1]) flips++; break; }
  }
  ok(changes <= 6, changes + ' scale changes in 1200 noisy frames (oscillation)');
  ok(flips === 0, flips + ' A->B->A flips within 60 frames');
  // sustained pressure lowers, sustained headroom recovers
  const s2 = C.createState(); let v0, vLow, vHi;
  for (let i = 0; i < 30; i++) v0 = val(C.autoScale(s2, 8, 16.7, 0, (clk += 16.7))) ?? sf('auto', 'mode', s2);
  for (let i = 0; i < 600; i++) vLow = val(C.autoScale(s2, 30, 16.7, 0, (clk += 16.7))) ?? sf('auto', 'mode', s2);
  for (let i = 0; i < 2400; i++) vHi = val(C.autoScale(s2, 6, 16.7, 0, (clk += 16.7))) ?? sf('auto', 'mode', s2);
  ok(vLow < v0, `no drop under 30 ms / 16.7 budget (${v0} -> ${vLow})`);
  ok(vHi > vLow, `no recovery with 6 ms (${vLow} -> ${vHi})`);
  const s3 = C.createState(), s4 = C.createState(); let a = 0, b = 0;
  for (let i = 0; i < 600; i++) { a = val(C.autoScale(s3, 12, 16.7, 0, (clk += 16.7))) ?? sf('auto', 'mode', s3); b = val(C.autoScale(s4, 12, 16.7, 3, (clk += 16.7))) ?? sf('auto', 'mode', s4); }
  ok(b <= a, `loadLevel 3 (Simulation Priority pressure) not lower or equal: ${b} vs ${a}`);
  return `noisy: ${changes} changes, flips 0; ${v0} -> ${vLow} -> ${vHi}; L0 ${a} L3 ${b}`;
});

// ---- vramBytes
test('CloudTemporal: vramBytes monotonic and sensible', () => {
  needCT();
  const v = (W, H, s) => C.vramBytes(W, H, Math.round(W * s), Math.round(H * s));
  const b = v(1920, 1080, 0.5);
  // estimate: history 2 x (col + aux) RGBA16F full res + low-res MRT 2 x RGBA16F + R32F depth
  const est = 4 * 8 * 1920 * 1080 + (8 + 8 + 4) * 960 * 540;
  ok(Number.isFinite(b) && b > 0, 'vramBytes ' + b);
  ok(b >= 0.5 * est && b <= 4 * est, `1080p/0.5: ${(b / 1048576).toFixed(1)} MiB vs estimate ${(est / 1048576).toFixed(1)} MiB`);
  ok(v(2560, 1440, 0.5) > b && v(1280, 720, 0.5) < b, 'not monotonic in output size');
  ok(v(1920, 1080, 0.75) >= b, 'not monotonic in internal size');
  ok(v(3840, 2160, 1) < 512 * 1048576, '4K at scale 1 over 512 MiB');
  return `1080p@0.5 ${(b / 1048576).toFixed(1)} MiB, 4K@1 ${(v(3840, 2160, 1) / 1048576).toFixed(1)} MiB`;
});

// =============================================================== CloudMotion
const k = 0.02, cx = 500, cy = 300;
const Pm = (xm, ym, zm) => [(xm / 1000 - cx) * k, (ym / 1000 - cy) * k, zm / 1000 * k];
const nestM = [495000, 295000, 501000, 301000];
const base = () => ({ k, cx, cy, size: [2, 2, 0.36], windB: {}, hasWind: true, drift: [12, 7], detail: 1,
  insets: [{ box: nestM, ztop: 5000, dx: 37, wind: [80, 80, 56] }], insWarp: [true] });
const waveW = (w, q) => [Math.sin(q[0] * 9 + w) * 30, Math.cos(q[1] * 7 - w) * 25, Math.sin(q[2] * 5) * 8];

test('CloudMotion: decodeWind (byte-128)*0.5 m/s', () => {
  needCM();
  const d = M.decodeWind(128, 255, 1), e = M.decodeWind([130, 126, 129]);
  ok(d[0] === 0 && d[1] === 63.5 && d[2] === -63.5, 'decodeWind(128,255,1) = ' + d);
  ok(e[0] === 1 && e[1] === -1 && e[2] === 0.5, 'decodeWind([130,126,129]) = ' + e);
  if (typeof M.gridSampler === 'function') {
    const bytes = new Uint8Array(4 * 4 * 2 * 3).fill(128);
    for (let x = 0; x < 4; x++) for (let i = x; i < 32; i += 4) bytes[3 * i] = 128 + 10 * x;   // u = 5 m/s per texel in x
    const g = M.gridSampler([4, 4, 2], bytes);
    ok(near(g([0.125, 0.5, 0.5])[0], 0, 1e-9) && near(g([0.875, 0.5, 0.5])[0], 15, 1e-9) && near(g([0.5, 0.5, 0.5])[0], 7.5, 1e-9),
      'gridSampler not cell-centred linear: ' + [0.125, 0.5, 0.875].map(u => g([u, 0.5, 0.5])[0]));
  }
});
test('CloudMotion: snapshot swaps preserve independent displayed-time deltas', () => {
  needCM();
  for (const [now, before] of [[null, 1], [1, null], [undefined, 1], [NaN, 2], [5, 5], [4, 6]]) {
    ok(M.textureStep(now, before) === 0, 'invalid, held or rewound clock moved');
  }
  const point = Pm(498000, 298000, 1000), wind = () => [40, 0, 0];
  // Snapshot replacement at 70.25 s. Main texture is unchanged, inset moved forward
  // from the last materialized pass at 70.125 s, even though the mix fraction restarted.
  const st = { ...base(), dTMain: M.textureStep(70, 70), dTIns: M.textureStep(70.25, 70.125), dTShown: 0 };
  ok(near(M.motionAt(st, point, wind)[0], 5 * k / 1000, 1e-10), 'missed 5 m of nest advection');
  ok(M.motionAt(st, Pm(480000, 298000, 1000), wind).every(x => x === 0), 'held parent advected');
  ok(M.motionAt({ ...st, insWarp: [false] }, point, wind).every(x => x === 0), 'new unmatched nest advected');
});
test('CloudMotion: zero motion with zero time deltas (box, nest, outside)', () => {
  needCM();
  const st = { ...base(), dTShown: 0, dTMain: 0, dTIns: 0 };
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 3000; i++) {
    const d = M.motionAt(st, [(rnd() - .5) * 2.4, (rnd() - .5) * 2.4, rnd() * .4], waveW);
    ok(d.every(v => v === 0), 'nonzero D ' + d);
  }
  ok(M.motionAt({ ...base(), on: false, dTShown: 1, dTMain: 1, dTIns: 1 }, Pm(498000, 298000, 1000), waveW).every(v => v === 0), 'on:false still moves');
  ok(M.motionAt(null, [0, 0, 0.1], waveW).every(v => v === 0), 'null state moves');
  ok(M.motionAt(st, [NaN, 0, 0], waveW).every(v => v === 0), 'NaN point moves');
});
test('CloudMotion: drift translation in box units (kPerM = k/1000), no wind double count', () => {
  needCM();
  const p = Pm(470000, 280000, 3000), kpm = k / 1000;
  const d = M.motionAt({ ...base(), dTShown: 2, dTMain: 0, dTIns: 0 }, p, waveW);
  ok(near(d[0], 24 * kpm, 1e-12) && near(d[1], 14 * kpm, 1e-12) && d[2] === 0, 'pure drift 2 s: ' + d);
  // a frame without a mix pass ignores the wind entirely (only the detail rides the drift)
  const d2 = M.motionAt({ ...base(), dTShown: 1 / 60, dTMain: 0, dTIns: 0 }, p, () => [50, 50, 50]);
  ok(near(d2[0], 12 / 60 * kpm, 1e-12) && near(d2[1], 7 / 60 * kpm, 1e-12), 'wind applied on a frame without a pass');
  // main pass: drift*dTShown + (W - drift)*dTMain
  const d3 = M.motionAt({ ...base(), dTShown: 0.02, dTMain: 0.1, dTIns: 0 }, p, () => [20, -3, 2]);
  const e3 = [12 * .02 + 8 * .1, 7 * .02 - 10 * .1, .2].map(v => v * kpm);
  ok(d3.every((v, i) => near(v, e3[i], 1e-12)), 'main-pass rule: ' + d3 + ' want ' + e3);
  // linear in time
  const d4 = M.motionAt({ ...base(), dTShown: 0.04, dTMain: 0.2, dTIns: 0 }, p, () => [20, -3, 2]);
  ok(d4.every((v, i) => near(v, 2 * d3[i], 1e-12)), 'not linear in dT');
  // beyond the box: far cloud never carried
  ok(M.motionAt({ ...base(), dTShown: 2, dTMain: 0 }, Pm(570000, 300000, 3000), waveW).every(v => v === 0), 'far cloud carried');
  // hasWind false: main step ignored
  const d5 = M.motionAt({ ...base(), hasWind: false, windB: null, dTShown: 0, dTMain: 1, dTIns: 1 }, p, () => [20, -3, 2]);
  ok(d5.every(v => v === 0), 'no wind but moved: ' + d5);
});
test('CloudMotion: nest weight continuity (box -> fine nest, 10 m steps; and near the box edge)', () => {
  needCM();
  const st = { ...base(), dTShown: 0.016, dTMain: 0.125, dTIns: 0.05 };
  const S = w => w < 0 ? [5, 0, 0] : [-40, 30, 10];
  let prev = null, mx = 0;
  const a = M.motionAt(st, Pm(490000, 298000, 1000), S), b = M.motionAt(st, Pm(498000, 298000, 1000), S);
  const span = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  ok(span > 0, 'nest and box motion identical: test is vacuous');
  for (let x = 490000; x <= 498000; x += 10) {
    const d = M.motionAt(st, Pm(x, 298000, 1000), S);
    if (prev) mx = Math.max(mx, Math.hypot(d[0] - prev[0], d[1] - prev[1], d[2] - prev[2]));
    prev = d;
  }
  ok(mx < 0.03 * span, `jump of ${(mx / span * 100).toFixed(2)} % of the box->nest difference in one 10 m step`);
  // vertical: the nest top (5000 m) fades over its top 20 %
  prev = null; let mz = 0;
  for (let z = 3000; z <= 6000; z += 10) { const d = M.motionAt(st, Pm(498000, 298000, z), S); if (prev) mz = Math.max(mz, Math.hypot(...d.map((v, i) => v - prev[i]))); prev = d; }
  ok(mz < 0.03 * span, `vertical jump ${(mz / span * 100).toFixed(2)} %`);
  // the box's own edge (fade to the far cloud over 2 % of the box)
  prev = null; let me = 0; const st2 = { ...base(), insets: [], dTShown: 1, dTMain: 0 };
  const full = M.motionAt(st2, Pm(520000, 300000, 1000), S);
  for (let x = 540000; x <= 552000; x += 10) { const d = M.motionAt(st2, Pm(x, 300000, 1000), S); if (prev) me = Math.max(me, Math.hypot(...d.map((v, i) => v - prev[i]))); prev = d; }
  ok(me < 0.03 * Math.hypot(...full), `box-edge jump ${(me / Math.hypot(...full) * 100).toFixed(2)} % of the drift step`);
  return `max steps: border ${(mx / span * 100).toFixed(2)} %, top ${(mz / span * 100).toFixed(2)} %, box edge ${(me / Math.hypot(...full) * 100).toFixed(2)} %`;
});
test('CloudMotion: vortex reactive mask (peak at the core, radial symmetry, monotone falloff, height fade)', () => {
  needCM();
  const c = [498000, 298000];
  const st = { ...base(), insets: [], dTShown: 0, vortices: [{ x: c[0], y: c[1], wind: 60 }] };
  const r = (dx, dy, z = 800) => M.reactiveAt(st, Pm(c[0] + dx, c[1] + dy, z));
  ok(Math.abs(r(0, 0) - 0.6) < 0.02, 'core ' + r(0, 0));  // fix round 1: tornado core peaks at 0.6 (history kept, clipped)
  for (const d of [100, 400, 900, 1500, 2500, 4000]) {
    const v = [0, 1, 2, 3, 4, 5, 6, 7].map(a => r(d * Math.cos(a * Math.PI / 4), d * Math.sin(a * Math.PI / 4)));
    ok(Math.max(...v) - Math.min(...v) < 1e-6, `not radially symmetric at ${d} m: ${v.map(x => x.toFixed(3))}`);
  }
  let prev = 2;
  for (let d = 0; d <= 12000; d += 50) { const v = r(d, 0); ok(v <= prev + 1e-12, 'not monotone at ' + d + ' m'); ok(v >= 0 && v <= 1, 'out of [0,1]'); prev = v; }
  ok(r(20000, 0) === 0, 'mask reaches 20 km: ' + r(20000, 0));
  ok(r(0, 0, 12000) < r(0, 0, 800), 'no height fade');
  const weak = M.reactiveAt({ ...st, vortices: [{ x: c[0], y: c[1], wind: 20 }] }, Pm(c[0], c[1], 800));
  ok(weak > 0.4 && weak <= r(0, 0), 'EF0 core ' + weak);
  const none = M.reactiveAt({ ...st, vortices: [] }, Pm(c[0], c[1], 800));
  ok(none === 0, 'no vortex but reactive ' + none);
  // a changed nest box: soft edges, 0 far away
  const st2 = { ...base(), dTShown: 0, nestChanged: [true], oldInsBox: [{ box: [494000, 295000, 500000, 301000], ztop: 5000 }] };
  let pr = null, mr = 0;
  for (let x = 485000; x <= 510000; x += 10) { const v = M.reactiveAt(st2, Pm(x, 298000, 1000)); if (pr !== null) mr = Math.max(mr, Math.abs(v - pr)); pr = v; }
  ok(mr < 0.02, 'nest-change mask step ' + mr);
  ok(M.reactiveAt(st2, Pm(470000, 298000, 1000)) === 0, 'nest-change mask far away');
  return `core ${r(0, 0).toFixed(2)}, 1 km ${r(1000, 0).toFixed(2)}, 3 km ${r(3000, 0).toFixed(2)}, 6 km ${r(6000, 0).toFixed(2)}`;
});

// =============================================================== GLSL static checks
test('GLSL: CloudMotion.GLSL include (no #version, cm* declared, <= 8 samplers, bound names match)', () => {
  needCM();
  const r = T.checkGLSL(M.GLSL, { full: false, fragment: true, strictPrefix: 'cm', maxSamplers: 8 });
  ok(!r.errors.length, r.errors.join('; '));
  if (M.NAMES) {
    const declared = [...r.uniforms];
    const miss = [...M.NAMES, ...(M.SAMPLERS || [])].filter(n => !declared.includes(n));
    ok(!miss.length, 'bound but not declared uniform: ' + miss.join());
    const unbound = declared.filter(n => !M.NAMES.includes(n) && !(M.SAMPLERS || []).includes(n));
    ok(!unbound.length, 'declared but never bound: ' + unbound.join());
  }
  ok([...r.uniforms].every(n => n.startsWith('cm')), 'uniform without cm prefix');
  ok(r.declared.has('cmMotion') && r.declared.has('cmReactive'), 'cmMotion / cmReactive not defined');
  return `${r.samplers} samplers, ${r.uniforms.size} uniforms` + (r.warnings.length ? '; ' + r.warnings.join(', ') : '');
});
test('GLSL: CloudMotion.MARCH_GLSL include', () => {
  needCM();
  if (!M.MARCH_GLSL) return skip('no MARCH_GLSL');
  const r = T.checkGLSL(M.MARCH_GLSL, { full: false, fragment: true, strictPrefix: 'cm' });
  ok(!r.errors.length, r.errors.join('; '));
});
test('GLSL: every CloudTemporal shader source (full programs: #version 300 es, <= 16 samplers incl. CloudMotion)', () => {
  needCT();
  const list = T.glslStrings(C, 'CloudTemporal');
  ok(list.length, 'CloudTemporal exposes no GLSL strings / zero-arg source functions (expected resolve + downsample)');
  const out = [];
  for (const { name, src } of list) {
    const full = /\bvoid\s+main\s*\(/.test(T.stripComments(src));
    // a resolve source that splices CloudMotion.GLSL in at build time is checked with it
    let s = src;
    if (full && M && /cmMotion\s*\(/.test(src) && !/vec3\s+cmMotion\s*\(/.test(src)) {
      const at = s.search(/\n[^\n]*\bvoid\s+main\s*\(/); s = s.slice(0, at) + '\n' + M.GLSL + s.slice(at);
    }
    const r = T.checkGLSL(s, { full, fragment: !full });
    ok(!r.errors.length, name + ': ' + r.errors.slice(0, 6).join('; '));
    out.push(`${name} ${full ? 'full' : 'include'} ${r.samplers} smp`);
  }
  return out.join(', ');
});

test('GLSL: CloudTemporal resolve program built with CloudMotion.GLSL and with its stub (<= 16 samplers used)', () => {
  needCT();
  const fn = C._src && C._src.resolveFS || C.resolveFS || C.resolveSource;
  if (typeof fn !== 'function') return skip('no resolve source builder exposed (_src.resolveFS)');
  const out = [];
  const variants = [['stub', C._src && C._src.CM_STUB]];
  if (M) variants.unshift(['CloudMotion', M.GLSL.replace(/^\s*#version[^\n]*\n/, '')]);
  for (const [name, inc] of variants) {
    if (typeof inc !== 'string') continue;
    const src = fn(inc);
    const r = T.checkGLSL(src, { full: true });
    ok(!r.errors.length, name + ': ' + r.errors.slice(0, 6).join('; '));
    ok(/cmMotion\s*\(/.test(src) && /cmReactive\s*\(/.test(src), name + ': resolve never calls cmMotion / cmReactive');
    out.push(`${name}: ${r.used} samplers used (${r.samplers} declared), ${src.length} chars`);
  }
  return out.join('; ');
});

done();
