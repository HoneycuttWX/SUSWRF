// The tornado sirens (sirens.js) and their voices (sound.js, on a stub audio context).
'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { CHASE, runner } = require('./_tlib.cjs');
const { test, done } = runner('sirens');
const load = () => { const s = { window: {}, Math, console }; vm.createContext(s); vm.runInContext(fs.readFileSync(path.join(CHASE, 'sirens.js'), 'utf8'), s); return s.window.Sirens; };
const S = load(), town = (name, pop, x = 0, y = 0) => ({ name, pop, x, y });
const box = (r, x = 0, y = 0) => [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]];
const warn = (poly, o = {}) => ({ kind: 'TOR', active: true, t0: 0, poly, ...o });
const base = { x: 0, y: 0, z: 2, yaw: 0, t: 10, speed: 1, paused: false, u: 0, v: 0 };
const run = (E, secs, o, dt = 0.05) => { let h; for (let t = 0; t < secs; t += dt) h = E.step(dt, { ...base, ...o }); return h; };

test('the same town gets the same stations on every page', () => {
  const a = load().layout(town('Moore', 62793, 3.2, -8.1)), b = load().layout(town('Moore', 62793, 3.2, -8.1));
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert(a.some(s => s.x === 3200 && s.y === -8100));
});
test('stations stand 1.6 km apart, inside the town, more in a bigger one', () => {
  const n = [];
  for (const pop of [500, 2500, 10000, 60000, 700000]) {
    const L = S.layout(town('T', pop)), R = S.radius(pop);
    n.push(L.length);
    for (const s of L) assert(Math.hypot(s.x, s.y) <= Math.max(R, 0) + 1e-6 || L.length === 1);
    if (L.length > 1) for (const s of L) {
      const d = Math.min(...L.filter(q => q !== s).map(q => Math.hypot(q.x - s.x, q.y - s.y)));
      assert(Math.abs(d - S.GAP) < 1e-6, String(d));
    }
    assert.equal(new Set(L.map(s => s.id)).size, L.length);
  }
  assert.equal(n[0], 1);
  for (let i = 1; i < n.length; i++) assert(n[i] >= n[i - 1]);
  assert(n[3] > 7 && n[4] > 200);
  return `stations for 500, 2500, 10k, 60k, 700k people: ${n.join(', ')}`;
});
test('only stations under an active tornado warning sound', () => {
  const E = load(); E.setTowns([town('A', 60000)]);
  const half = [[0.1, -20], [20, -20], [20, 20], [0.1, 20]];
  run(E, 1, { warnings: [warn(half)] });
  const on = E.state.near.filter(s => s.on);
  assert(on.length > 0 && on.length < E.state.near.length && on.every(s => s.x > 0));
  for (const w of [warn(half, { kind: 'SVR' }), warn(half, { active: false }), { kind: 'TOR', active: true }]) { run(E, 1, { warnings: [w] }); assert.equal(E.state.sounding, 0); }
});
test('three minutes in five, on the storm\'s clock; always on past 4x; silent when paused', () => {
  assert(S.cycleOn(100, 100, 1) && S.cycleOn(100, 279, 1) && !S.cycleOn(100, 281, 1) && !S.cycleOn(100, 399, 1) && S.cycleOn(100, 401, 1));
  assert(S.cycleOn(100, 350, 10) && !S.cycleOn(100, 350, 4));
  const E = load(); E.setTowns([town('A', 500)]);
  run(E, 6, { warnings: [warn(box(9))] }); assert.equal(E.state.near[0].rev, 1);
  run(E, 1, { warnings: [warn(box(9))], paused: true }); assert(!E.state.near[0].on);
});
test('winds up in about 5 s and down in about 12 s', () => {
  const E = load(), W = { warnings: [warn(box(9))] }; E.setTowns([town('A', 500)]);
  run(E, 3, W); assert(E.state.near[0].rev > 0.5 && E.state.near[0].rev < 0.7);
  run(E, 4, W); run(E, 6, { warnings: [] }); assert(E.state.near[0].rev > 0.4 && E.state.near[0].rev < 0.6);
  assert.equal(run(E, 8, { warnings: [] }).length, 0);
});
test('quieter the farther away, gone past 7 km, farther downwind', () => {
  let p = Infinity;
  for (let d = 1; d < 7000; d += 50) { const g = S.level(d); assert(g < p && g >= 0); p = g; }
  assert.equal(S.level(7001), 0);
  assert(S.level(3000, 15) > S.level(3000, 0) && S.level(3000, 0) > S.level(3000, -15));
  return [50, 500, 1600, 3000, 5000, 6500].map(d => `${d} m ${S.level(d).toFixed(3)}`).join(', ');
});
test('at most six voices, the loudest first, the nearest among them; panned to the side it is on', () => {
  const E = load(); E.setTowns([town('A', 300000)]);
  const h = run(E, 6, { x: 700, y: 300, warnings: [warn(box(40))] });
  assert.equal(h.length, 6); assert(E.state.sounding > 50);
  const near = E.state.near.slice().sort((a, b) => Math.hypot(a.x - 700, a.y - 300) - Math.hypot(b.x - 700, b.y - 300)).slice(0, 6).map(s => s.id);
  assert.equal([...h].map(q => q.id).sort().join(), [...near].sort().join());
  for (let i = 1; i < 6; i++) assert(h[i].rank <= h[i - 1].rank);
  const F = load(); F.setTowns([town('A', 500, 0, -1)]);          // south of you, looking east: on the right
  assert(run(F, 6, { warnings: [warn(box(9))] })[0].pan > 0.5);
  assert(run(F, 1, { yaw: Math.PI, warnings: [warn(box(9))] })[0].pan < -0.5);
});
test('a town out of reach is forgotten; new towns replace the old', () => {
  const E = load(); E.setTowns([town('A', 5000)]); run(E, 6, { warnings: [warn(box(9))] });
  assert.equal(run(E, 0.1, { x: 90000, warnings: [warn(box(9))] }).length, 0);
  assert.equal(E.state.near.length + E.state.layouts.size, 0);
});
test('the pole is moved off a road, or not stood up where nothing is free', () => {
  const c = { window: {}, Math, console, CarMesh: { box: a => a.push(0) } }; vm.createContext(c);
  vm.runInContext(fs.readFileSync(path.join(CHASE, 'sirens.js'), 'utf8'), c);
  const G = c.window.Sirens; G.setTowns([town('A', 500)]); G.gather(0, 0);
  assert.equal(G.parts(0, 0, () => 5, (x, y) => Math.abs(x) > 12, 'a').length, 2);
  assert(Math.abs(G.state.near[0].pole.x) > 12 && G.state.near[0].pole.z === 5);
  G.state.clock += 4;
  assert.equal(G.parts(0, 0, () => 5, () => false, 'b').length, 0);
});
test('a frame in a city of 700,000 under a warning costs little', () => {
  const E = load(); E.setTowns([town('Big', 700000), ...Array.from({ length: 8000 }, (_, i) => town('t' + i, 900, 100 + i % 90 * 10, 100 + (i / 90 | 0) * 10))]);
  const W = { warnings: [warn(box(60))] }; run(E, 6, W);
  let x = 0, worst = 0; const N = 3000, t0 = process.hrtime.bigint();
  for (let k = 0; k < N; k++) { x += 0.6; const a = process.hrtime.bigint(); E.step(1 / 60, { ...base, ...W, x }); worst = Math.max(worst, Number(process.hrtime.bigint() - a) / 1e6); }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / N;
  assert(ms < 0.2, String(ms));
  return `${ms.toFixed(3)} ms a frame on average, worst ${worst.toFixed(2)} ms, ${E.state.near.length} stations`;
});
test('voices: made once, updated, let go when done or muted', () => {
  let live = 0, made = 0;
  const param = () => ({ value: 0, setTargetAtTime() {}, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} });
  const node = () => { let c = false; return { gain: param(), frequency: param(), Q: param(), pan: param(), detune: param(), playbackRate: param(), threshold: param(), ratio: param(),
    connect() { if (!c) { c = true; live++; } }, disconnect() { if (c) { c = false; live--; } }, start() {}, stop() { if (this.onended) this.onended(); }, setPeriodicWave() {} }; };
  class AC { constructor() { this.state = 'running'; this.currentTime = 0; this.sampleRate = 8000; this.destination = {}; }
    createBuffer(c, n) { const d = new Float32Array(n); return { getChannelData: () => d }; }
    createPeriodicWave() { return {}; } resume() { this.state = 'running'; } suspend() { this.state = 'suspended'; } }
  for (const k of ['Gain', 'BiquadFilter', 'Oscillator', 'BufferSource', 'WaveShaper', 'DynamicsCompressor', 'StereoPanner']) AC.prototype['create' + k] = function () { made++; return node(); };
  const c = { window: { AudioContext: AC }, Math, console, Float32Array }; vm.createContext(c);
  vm.runInContext(fs.readFileSync(path.join(CHASE, 'sound.js'), 'utf8'), c);
  const Q = c.window.Sound, v = i => ({ id: 's' + i, g: 0.3, lp: 2000, rev: 1, tune: 1, pan: 0 });
  Q.sirens([v(1)]); Q.start();
  const l0 = live, all = [1, 2, 3, 4, 5, 6].map(v);
  Q.sirens(all); const m = made; Q.sirens(all);
  assert.equal(made, m); assert.equal(Q.sirenVoices(), 6);
  Q.sirens(all.slice(0, 2)); assert.equal(Q.sirenVoices(), 2);
  Q.sirens([]); assert.equal(Q.sirenVoices(), 0); assert.equal(live, l0);
});
done();
