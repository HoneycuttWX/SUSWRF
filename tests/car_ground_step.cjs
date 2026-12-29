// Ground that changes height under a car (a road or bridge deck of the map coming in), or a step driven into, sets the
// car on top of it; it does not throw it into the sky.  A plain fall still lands on the wheels.
const assert = require('node:assert/strict'), path = require('node:path');
const { Car, SPECS, DT } = require(path.join(__dirname, '..', 'web', 'js', 'chase', 'carphys.js'));
const S = { n: [0, 0, 1], mu: 0.95, crr: 0.012, rough: 0, C: 1.45, kpk: 0.11, apk: 0.14 };
const run = (c, s, seen) => { for (let i = 0; i < s / DT; i++) { c.control(0, 0, 0, false); c.step(DT); seen(c); } };
for (const kind of Object.keys(SPECS)) {
  for (const [rise, most] of [[1, 5], [2, 6], [4, 16]]) {
    let h = 0, top = 0;
    const c = new Car(kind, () => ({ ...S, h }));
    run(c, 1, () => {});
    h = rise;
    run(c, 8, q => { top = Math.max(top, q.p[2] - h); });
    assert.ok(top < most, `${kind}: ground up ${rise} m threw it ${top.toFixed(1)} m up`);
    assert.ok(c.p[2] > h && c.p[2] < h + 2.5, `${kind}: it ends on the ground, not ${(c.p[2] - h).toFixed(1)} m over it`);
  }
  let top = 0;
  const c = new Car(kind, x => ({ ...S, h: x > 20 ? 3 : 0 }));
  c.v[0] = 8;
  run(c, 6, q => { top = Math.max(top, q.p[2]); });
  assert.ok(top < 9, `${kind}: a 3 m step at 8 m/s threw it to ${top.toFixed(1)} m`);
  let low = 9;
  const f = new Car(kind, () => ({ ...S, h: 0 }));
  f.p[2] = 20;
  run(f, 15, q => { low = Math.min(low, q.p[2]); });
  assert.ok(low > 0.2 && Math.abs(f.v[2]) < 0.2, `${kind}: a 20 m fall ends at rest on the ground (lowest ${low.toFixed(2)})`);
}
console.log('car ground step OK');
