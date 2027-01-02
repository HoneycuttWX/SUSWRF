// A or D held turns the car as far as its tyres hold, no further: a key is the whole lock at once, and every turn was a slide.
// node tests/key_steering.cjs
'use strict';
const assert = require('assert'), { Car, SPECS } = require('../web/js/chase/carphys.js');
const ROADS = { asphalt: { mu: 1.12, crr: 0.012, kpk: 0.12, apk: 0.125, C: 1.32, rough: 0 }, wet: { mu: 0.94, crr: 0.014, kpk: 0.11, apk: 0.12, C: 1.32, rough: 0 },
                gravel: { mu: 0.91, crr: 0.028, kpk: 0.15, apk: 0.165, C: 1.26, rough: 0 } };
const DT = 1 / 240, slip = (c, i) => (c.wheels[i].slip + c.wheels[i + 1].slip) / 2;
function at(kind, road, mph) {
  const c = new Car(kind, () => ({ h: 0, n: [0, 0, 1], ...road })), v = mph * 0.44704;
  for (let i = 0; i < 240; i++) { c.control(0, 0, 0, false); c.update(DT); }
  c.v = [v, 0, c.v[2]]; c.gear = c.spec.gears.length - 1;
  for (const w of c.wheels) w.w = v / c.spec.wheelR;
  return c;
}
// A held for 2 s at a steady speed: the tyres' worst slip (1: their best grip; the page shows and sounds a slide from 1.3) and the mean
// pull to the side (m/s2).  Not the angle it came round by: a slide also brakes the car, and a slower one comes round further
function turn(kind, road, mph, keys, hand = false) {
  const c = at(kind, road, mph), v = mph * 0.44704; let front = 0, rear = 0, was = Math.atan2(c.v[1], c.v[0]), pull = 0;
  for (let i = 0; i < 480; i++) {
    const s = Math.hypot(c.v[0], c.v[1]);
    c.control(hand ? 0 : Math.max(0, Math.min(1, (v - s) * 0.6 + 0.15)), 0, 1, hand, keys); c.update(DT);
    front = Math.max(front, slip(c, 0)); rear = Math.max(rear, slip(c, 2));
    const d = Math.atan2(c.v[1], c.v[0]); pull += Math.atan2(Math.sin(d - was), Math.cos(d - was)) * s / 2; was = d;
  }
  return { front, rear, pull };
}
for (const kind of Object.keys(SPECS)) for (const [name, road] of Object.entries(ROADS)) for (const mph of [25, 45, 70]) {
  const key = turn(kind, road, mph, true), stick = turn(kind, road, mph, false), at_ = `${kind}, ${name}, ${mph} mph`;
  assert.ok(key.front < 1.3, `${at_}: the front tyres slide (${key.front.toFixed(2)})`);
  assert.ok(key.pull > 0.95 * stick.pull, `${at_}: corners at ${key.pull.toFixed(1)} m/s2, with the whole lock ${stick.pull.toFixed(1)}`);
}
console.log('PASS a held key corners without a slide, as hard as with the whole lock');
assert.ok(turn('suv', ROADS.asphalt, 45, false).front > 2);                        // (a stick's full throw: as it was)
assert.ok(turn('suv', ROADS.asphalt, 45, true, true).rear > 2);                    // the handbrake still slides the car
const slow = at('suv', ROADS.asphalt, 4);
for (let i = 0; i < 240; i++) { slow.control(0, 0, 1, false, true); slow.update(DT); }
assert.ok(slow.steer > 0.5, 'the whole lock to park with: ' + slow.steer);
const out = at('suv', ROADS.asphalt, 45);
out.v = [17, -10.6, out.v[2]];                                                      // sliding to the right, nose to the left of the way it goes
assert.ok(out.keyLimit(-1, 17, 0) > 0.4 && out.keyLimit(1, 17, 0) === 0, 'steering against a slide');
console.log('PASS the handbrake, parking and steering against a slide keep the lock; a stick is as it was');
