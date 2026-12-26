// Anvil crawlers and cloud-to-cloud bolts (lightning.js) in the test drive's own storm, with no WebGL.
'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { CHASE, runner } = require('./_tlib.cjs');
const { test, done } = runner('lightning_air');
// the same numbers every run
let seed = 7;
const M = {};
for (const k of Object.getOwnPropertyNames(Math)) M[k] = Math[k];
M.random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
const s = { window: {}, performance: { now: () => 0 }, Math: M, console, Float64Array, Uint8Array, Float32Array };
vm.createContext(s);
const src = n => fs.readFileSync(path.join(CHASE, n + '.js'), 'utf8');
vm.runInContext(src('testdrive-storm') + '\nwindow.TD = TDStorm;', s);
vm.runInContext(src('lightning'), s);
const { Lightning: L, TD } = s.window, T = 600, seen = new Map();
const cloudAt = (x, y, z) => {                       // on a 1 km x 250 m grid, as a volume's cells would hold it
  const i = Math.round(x / 1000), j = Math.round(y / 1000), k = Math.round(z / 250), key = i + '/' + j + '/' + k;
  if (!seen.has(key)) seen.set(key, TD.water(i, j, k / 4, T, false)[0]);
  return seen.get(key);
};
const c = TD.centre(T), X = c[0] * 1000, Y = c[1] * 1000, A = L._air;
const eye = [X + TD.F[0] * 25000 + TD.R[0] * 9000, Y + TD.F[1] * 25000 + TD.R[1] * 9000, 2];
const fill = (mode, secs, at = eye, cloud = cloudAt) => {
  const S = L.state, all = new Set();
  S.cells = TD.lightning(T).map(q => q.slice()); S.cum = new Float64Array(S.cells.length); S.total = 0;
  S.cells.forEach((q, i) => { S.total += q[2]; S.cum[i] = S.total; });
  S.flashes = []; S.marks = []; S.next = 0;
  let maxC = 0, slow = 0, verts = 0, peak = 0;
  for (let t = 1; t < secs * 1000; t += 33) {
    const w = process.hrtime.bigint();
    L.step(t, at, () => 0, () => 1300, null, 1, { mode, eye: at, cloudAt: cloud });
    const out = L.bolts(t, at, 0, 1), li = L.light(t, at, 1);
    slow = Math.max(slow, Number(process.hrtime.bigint() - w) / 1e6);
    assert([...li.p, li.I, ...li.amb].every(Number.isFinite));
    let n = 0;
    for (const b of out) {
      n += b.pts.length;
      assert(b.pts.flat().every(Number.isFinite) && Number.isFinite(b.I) && b.w > 0);
      if (b.A) { assert.equal(b.A.length, b.pts.length); assert(b.A.every(v => v >= 0 && v <= 1)); peak = Math.max(peak, b.I * Math.max(...b.A)); }
    }
    verts = Math.max(verts, n);
    maxC = Math.max(maxC, S.flashes.filter(f => f.air && f.air.crawl).length);
    for (const f of S.flashes) all.add(f);
  }
  const F = [...all];
  return { n: F.length, cg: F.filter(f => f.cg).length, crawl: F.filter(f => f.air && f.air.crawl), bolt: F.filter(f => f.air && !f.air.crawl), maxC, slow, verts, peak };
};
test('the underside is found under the anvil, not in the tower or clear air', () => {
  const b = A.anvilBase(cloudAt, eye[0], eye[1]);
  assert(b > 8000 && b < 11500, String(b));
  assert.equal(A.anvilBase(cloudAt, X - TD.F[0] * 60000, Y - TD.F[1] * 60000), null);
  assert.equal(A.anvilBase(() => 1, 0, 0), null);
  assert.equal(A.anvilBase(() => null, 0, 0), null);
});
test('crawlers hug the underside, branch and spread in time', () => {
  let made = 0, br = 0;
  for (let k = 0; k < 30; k++) {
    const a = A.crawler(cloudAt, X, Y);
    if (!a) continue;
    made++; br += a.paths.length - 1;
    assert(a.paths.reduce((n, p) => n + p.pts.length, 0) <= 300);
    assert(a.ms > 200 && a.ms < 4000, String(a.ms));
    for (const p of a.paths) for (let i = 0; i < p.pts.length; i++) {
      const q = p.pts[i];
      assert(q[2] > 5000 && q[2] < 13500, String(q[2]));
      if (i) assert(p.tb[i] > p.tb[i - 1]);
    }
  }
  assert(made >= 20, 'made ' + made); assert(br > made, 'branches ' + br);
  return `${made} of 30, ${(br / made).toFixed(1)} branches each`;
});
test('no anvil: no crawler', () => assert.equal(A.crawler(() => 0, 0, 0), null));
test('cloud between hides, clear air does not', () => {
  assert(A.seen(() => 1, [0, 0, 0], [0, 0, 9000]) < 0.01);
  assert.equal(A.seen(() => 0, [0, 0, 0], [0, 0, 9000]), 1);
});
let off, norm, more;
test('modes: glow only draws none; frequent draws more; the flash rate stays', () => {
  off = fill('off', 180); norm = fill('normal', 180); more = fill('more', 180);
  assert.equal(off.crawl.length + off.bolt.length, 0);
  assert(norm.crawl.length > 0 && norm.bolt.length > 0);
  assert(more.crawl.length > norm.crawl.length);
  assert(Math.abs(norm.n - off.n) < off.n * 0.25 && norm.maxC <= 3 && more.maxC <= 3);
  return [off, norm, more].map(r => `${r.n} flashes: ${r.cg} ground, ${r.crawl.length} crawlers, ${r.bolt.length} bolts, peak ${r.peak.toFixed(2)}, worst step ${r.slow.toFixed(1)} ms, ${r.verts} points`).join(' | ');
});
test('no volume, or one that ends: still runs', () => { fill('more', 20, eye, () => null); fill('more', 20, eye, undefined); });
// ---- the host's flashes (flashes.py): two pages
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));      // (arrays of two contexts)
const page = off => {
  const q = { window: {}, performance: { now: () => 0 }, Math: Object.assign(Object.create(null), M, { random: () => { throw new Error('chance on a shared flash'); } }), console, Float64Array, Uint8Array, Float32Array,
              Net: { st: { joined: true, offset: off } } };
  vm.createContext(q); vm.runInContext(src('lightning'), q);
  return q.window.Lightning;
};
const line = [0, 1, 2, 3].map(i => [30000 + 900 * i, 100 * i, 9000]);
const ev = (id, ts, o = {}) => [id, ts, o.x || 5000, 0, 7000, 13000, o.cg || 0, o.u || 0.5, 1000 + id, o.lv || 0, o.lv ? { crawl: 1, ms: 200, paths: [{ p: line, t: [0, 50, 100, 200], w: 1 }] } : null];
const run = (P, off, opt = {}) => {                    // the page's clock starts at another time: host s = page s + off
  const got = [], air = { mode: opt.mode || 'normal', eye: opt.eye || [0, 0, 2], cloudAt: () => 0 }, keep = new Map();
  P.state.shared = true;
  P._air.feed({ ep: 1, now: 100, t: 5, total: 1, flashes: opt.flashes }, (100 - off) * 1000 - 10, (100 - off) * 1000 + 10);
  for (let t = 100; t < 108; t += 0.016) {
    P.step((t - off) * 1000, opt.eye || [0, 0, 2], () => opt.g || 0, () => opt.base || 1300, f => got.push(f), opt.k ?? 1, air);
    for (const f of P.state.flashes) keep.set(f.id, f);
  }
  return [...keep.values()];
};
const evs = [ev(1, 101, { cg: 1 }), ev(2, 102, { lv: 1 }), ev(3, 103, { lv: 2 }), ev(4, 104, { u: 1.5 }), ev(5, 105)];
test('two pages: the same flashes, strokes, channels and moments, whatever their clocks and cloud bases', () => {
  const a = run(page(40), 40, { flashes: evs }), b = run(page(-7), -7, { flashes: evs, eye: [9000, 4000, 2], base: 900 });
  same(a.map(f => f.id), [1, 2, 3, 5]); same(b.map(f => f.id), [1, 2, 3, 5]);
  a.forEach((f, i) => {
    const g = b[i];
    assert(Math.abs(f.t0 / 1000 + 40 - (g.t0 / 1000 - 7)) < 1e-6);
    same([f.strokes, f.dur, f.peak, f.x, f.y], [g.strokes, g.dur, g.peak, g.x, g.y]);
    if (f.ch) { const n = g.ch.pts.length; assert(n > 5 && f.ch.pts.length > n); same(f.ch.pts.slice(-n), g.ch.pts); same(g.ch.pts[n - 1], [5000, 0, 0]); }
    if (f.air) same(f.air.paths[0].pts, g.air.paths[0].pts);
  });
  assert(a[1].air && !a[2].air);
});
test('a page\'s settings leave flashes or channels out, never change them', () => {
  const ids = o => run(page(0), 0, { flashes: evs, ...o });
  same(ids({ k: 3 }).map(f => f.id), [1, 2, 3, 4, 5]);
  same(ids({ k: 0.1 }).map(f => f.id), []);
  const on = ids({ mode: 'more' }), off = ids({ mode: 'off' });
  assert(on[1].air && on[2].air && !off[1].air && !off[2].air);
  on.forEach((f, i) => same([f.strokes, f.dur, f.peak], [off[i].strokes, off[i].dur, off[i].peak]));
});
test('asked again: no flash twice; a new run or a seek drops those due', () => {
  const P = page(0), A = P._air, d = { ep: 1, now: 100, t: 5, total: 1, flashes: evs };
  A.feed(d, 1, 2); A.feed(d, 3, 4); assert.equal(P.state.due.length, 5);
  A.feed({ ...d, ep: 2, flashes: [ev(9, 103)] }, 5, 6); same(P.state.due.map(e => e.id), [9]);
});
done();
