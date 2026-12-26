'use strict';
// On foot: a jump in calm air lands on its feet, a tornado still lifts.  The field probes: numbers, limits, logs, camera.
const assert = require('node:assert/strict'), fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const dir = process.argv[2] || path.join(__dirname, '..', 'web', 'js', 'chase');
let now = 1000;
const c = { window: {}, performance: { now: () => now }, Date, Math, Number, Float32Array, Map, CarMesh: { box: (a, ...v) => a.push(...v.slice(0, 6)) } };
vm.createContext(c);
const load = f => vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), c);
load('walker.js');
const W = c.window.Walker;
function run(fps, wind, jump, secs = 3) {
  const said = []; W.setSay(m => said.push(m));
  const f = new W.Person(0, 0, 0, 0); let top = 0, landed = null;
  for (let i = 0; i < secs * fps; i++) {
    f.update(1 / fps, { dir: [0, 0], run: false, jump: jump && i === 2 }, { ground: () => ({ h: 0 }), wind });
    top = Math.max(top, f.p[2]); if (landed === null && i > 3 && !f.air) landed = i / fps;
  }
  return { said, top, landed, f };
}
for (const fps of [30, 60, 144]) for (const wind of [[0, 0, 0], [12, 5, 0], [15, 0, 2]]) {
  const r = run(fps, wind, true);
  assert.deepEqual(r.said, [], `${fps} fps, wind ${wind}: ${r.said}`);
  assert(r.top > 0.7 && r.top < 1.35, `jump height ${r.top}`); assert(r.landed > 0.7 && r.landed < 1.3, `air time ${r.landed}`); assert.equal(r.f.down, 0);
}
assert(run(60, [60, 0, 25], false).said.includes('Lofted by the tornado!')); assert(run(60, [60, 0, 25], false).top > 5);
assert(run(60, [45, 0, 0], false).said.includes('Knocked flat by the wind!'));
console.log('PASS a jump lands on its feet at 30, 60 and 144 fps; strong wind still knocks down and lifts');

load('fieldprobes.js');
const F = c.window.FieldProbes;
for (let i = 1; i <= F.MAX; i++) assert.equal(F.drop(i * 10, 0, 5, 0).id, i);
assert.equal(F.drop(0, 0, 0, 0), null); F.pickup(3); assert.equal(F.after(2), 4); assert.equal(F.drop(30, 0, 5, 0).id, 3);
assert.equal(F.after(0), 1); assert.equal(F.after(F.MAX), 0); assert.equal(F.nearest(20.5, 1).id, 2); assert.equal(F.nearest(25, 20), null);
const p = F.get(1), a = { t: 20, td: 15, u: 0, v: -30, gust: 40, p: 960 };
assert(F.record(p, a, 100)); assert(!F.record(p, a, 101), 'too soon'); now += 1000; assert(!F.record(p, a, 100), 'paused model');
assert(F.record(p, { ...a, gust: 90, p: 930 }, 101)); now += 1000; assert(F.record(p, a, 102)); assert(!F.record(p, null, 103)); assert(!F.record(p, { t: NaN }, 103));
assert.equal(p.log.length, 3); assert.equal(p.maxGust, 90); assert.equal(p.minP, 930); assert.equal(p.last.dir, 0);
assert.match(F.line(p, 'mph'), /^N 67 gust 89 mph · 68°\/59° · 960\.0 hPa · peak 201$/); assert.equal(F.csv().split('\n').length, 4);
assert.deepEqual([...F.reading(p, 'mph')], ['67 mph', '960.0 hPa']); assert.deepEqual([...F.reading(p, 'km/h')], ['108 km/h', '960.0 hPa']);
assert.deepEqual([...F.reading({ last: null }, 'mph')], ['waiting…', '']); assert.equal(F.reading({ last: { W: 1, p: null } }, 'mph')[1], '– hPa');
const cam = { look: 0, pitch: 0 }, v = F.camera(p, cam, 0.016, { x: 10, y: 5000 }), d = v.target.map((q, i) => q - v.eye[i]);
assert(Math.abs(d[0]) < 0.1 && d[1] > 9.5 && d[2] > 0, 'it looks at the tornado'); assert(Math.abs(v.eye[2] - 5.62) < 1e-9);
cam.look = Math.PI / 2; const w = F.camera(p, cam, 0.016, { x: 10, y: 5000 }); assert(w.target[0] - w.eye[0] < -9, 'a drag looks elsewhere');
const n = F.parts(0.016).length; assert.equal(n, 18); assert.equal(F.parts(0.016, 1).length, 15); assert(F.parts(0.016).every(q => q.p.every(Number.isFinite)));
F.clear(); assert.equal(F.after(1), 0);
console.log('PASS field probes: numbers, limits, records, camera, CSV');
