'use strict';
// Trees all round the car: in thick forest, when there are more than the budget allows, every side gets its share.
const assert = require('node:assert/strict'), fs = require('fs'), vm = require('vm'), path = require('path');
let clock = 1e6;
const W = 1000, km = 10, a = new Uint8Array(W * W).fill(10);           // forest, 10 m cells
const ctx = { Math, Float32Array, Map, Array, performance: { now: () => (clock += 1e4) }, setTimeout, console, innerWidth: 1 };
ctx.window = ctx;
ctx.Land = { cover: () => ({ a, W, H: W, box: [-km / 2, -km / 2, km / 2, km / 2] }) };
ctx.Roads = { state: { gen: 1 }, at: () => ({ raise: 0, seg: -1 }) };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/js/chase/scenery.js'), 'utf8'), ctx);
for (const budget of [25000, 70000]) {
  assert(ctx.Scenery.updateTrees(0, 0, () => 0, budget));
  const s = ctx.Scenery.state, side = { north: 0, south: 0, east: 0, west: 0 };
  for (let i = 0; i < s.treeN; i++) {
    const x = s.trees[6 * i], y = s.trees[6 * i + 1];
    side[Math.abs(x) > Math.abs(y) ? (x > 0 ? 'east' : 'west') : y > 0 ? 'north' : 'south']++;
  }
  const n = Object.values(side);
  console.log(budget, s.treeN, JSON.stringify(side));
  assert(s.treeN <= budget && s.treeN > 0.9 * budget);
  assert(Math.min(...n) > 0.9 * Math.max(...n), `budget ${budget}: ${JSON.stringify(side)}`);
}
console.log('tree budget checks passed');
