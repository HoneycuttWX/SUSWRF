'use strict';
// Two chasers' cars touch where their bodies do: passing in the next lane is not a crash, running into one is.
const assert = require('node:assert/strict');
const { Car, SPECS, DT } = require('../web/js/chase/carphys.js');
const road = { h: 0, n: [0, 0, 1], mu: 1.12, crr: 0.012, kpk: 0.12, apk: 0.125, rough: 0, C: 1.32, name: 'asphalt' };
const yawQ = a => [Math.cos(a / 2), 0, 0, Math.sin(a / 2)];

// a car at v m/s along x; the other at (dx, dy) from it, heading yaw, moving at ov.  As game.js runs them: two steps, then the contact
function meet(kind, other, v, dx, dy, yaw, ov, seconds) {
  const c = new Car(kind, () => road);
  for (let i = 0; i < 240; i++) c.step(DT);
  c.v = [v, 0, 0]; for (const w of c.wheels) w.w = v / c.spec.wheelR;
  const o = { id: 1, kind: other, p: [c.p[0] + dx, c.p[1] + dy, c.p[2]], q: yawQ(yaw), v: [...ov, 0] };
  c.solid = (x, y, z) => c.probeOtherCar(x, y, z, o);
  const y0 = c.p[1]; let impact = 0, gap = Infinity;
  for (let i = 0; i < seconds * 120; i++) {
    c.step(DT); c.step(DT);
    o.p[0] += o.v[0] * 2 * DT; o.p[1] += o.v[1] * 2 * DT;
    c.collideCars([o]);
    impact = Math.max(impact, c.impact); gap = Math.min(gap, Math.hypot(c.p[0] - o.p[0], c.p[1] - o.p[1]));
    assert(c.p.every(Number.isFinite) && c.v.every(Number.isFinite) && c.w.every(Number.isFinite));
  }
  return { c, impact, gap, side: Math.abs(c.p[1] - y0) };
}

for (const a of Object.keys(SPECS)) for (const b of Object.keys(SPECS)) {
  // US lanes are 3.6 m apart: overtaking, and oncoming traffic
  for (const [dx, ov, yaw] of [[20, [15, 0], 0], [60, [-25, 0], Math.PI]]) {
    const r = meet(a, b, 25, dx, 3.6, yaw, ov, 4);
    assert(r.impact < 0.5, `${a} passing ${b} in the next lane: a ${r.impact.toFixed(1)} m/s hit`);
    assert(r.side < 0.1, `${a} passing ${b} in the next lane: pushed ${r.side.toFixed(2)} m`);
  }
  // into the back of a parked one, and into its side: stopped by it, not through it
  const L = (SPECS[a].dims[0] + SPECS[b].dims[0]) / 2, W = (SPECS[a].dims[0] + SPECS[b].dims[1]) / 2;
  const back = meet(a, b, 15, 15, 0, 0, [0, 0], 1.6), side = meet(a, b, 15, 15, 0, Math.PI / 2, [0, 0], 1.6);
  assert(back.impact > 5 && back.gap > L * 0.8, `${a} into the back of ${b}: ${back.impact.toFixed(1)} m/s, ${back.gap.toFixed(2)} of ${L.toFixed(2)} m`);
  assert(side.impact > 5 && side.gap > W * 0.75, `${a} into the side of ${b}: ${side.impact.toFixed(1)} m/s, ${side.gap.toFixed(2)} of ${W.toFixed(2)} m`);
  assert(back.c.speed < 12 && back.c.upright > 0.9, `${a} into the back of ${b}: ${back.c.speed.toFixed(1)} m/s after`);
}
console.log('car contact checks passed');
