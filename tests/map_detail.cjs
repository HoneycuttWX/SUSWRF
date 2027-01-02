// The detailed map's thin wires (wires.js) and the place of its ground textures (world.js), as the shaders have them.
// node tests/map_detail.cjs
'use strict';
const assert = require('assert'), fs = require('fs'), path = require('path');
const at = f => path.join(__dirname, '../web/js/chase', f), read = f => fs.readFileSync(at(f), 'utf8');
const W = require(at('wires.js')), world = read('world/world.js'), render = read('render.js');
{ // a wire thinner than a pixel, wherever it runs between the pixels' middles: always there, and as strong
  for (const w of [0.03, 0.1, 0.3, 0.9, 2.5]) {
    const sums = [], peaks = [];
    for (let off = 0; off < 1; off += 0.05) {
      let sum = 0, peak = 0;
      for (let row = -6; row <= 6; row++) { const a = W._cover(row + off, w); assert.ok(a >= 0 && a <= 1 + 1e-9); sum += a; peak = Math.max(peak, a); }
      sums.push(sum); peaks.push(peak);
    }
    assert.ok(Math.max(...sums) - Math.min(...sums) < 1e-9, `${w} px: as dark wherever it lies`);
    assert.ok(Math.min(...peaks) > 0.49 * Math.max(...peaks) && Math.min(...peaks) > 0, `${w} px: no gaps`);
  }
  assert.ok(W._cover(0, 0.05) < W._cover(0, 0.2) && W._cover(0, 0.2) < W._cover(0, 0.8) && W._cover(0, 3) === 1, 'fainter the thinner');
  console.log('PASS a thin wire has no gaps and is fainter the further off it is');
}
{ // an instance (1 long down z, turned and scaled, its middle at c) to its two ends, from the first one's place
  const m = new Float32Array(16); m.set([1, 0, 0, 0, 0, 1, 0, 0, 6, 0, 8, 0, 400003, 50, -7, 1]);
  assert.deepStrictEqual([...W._ends(m, 1, [400000, 50, 0])], [0, 0, -11, 6, 0, -3]);
  assert.ok(/Wires\.draw\(/.test(render) && /wires: wires\(\)/.test(world) && read('../../chase.html').includes('chase/wires.js'), 'drawn in chase mode');
  console.log('PASS the wires\' ends');
}
{ // the ground's, the roads' and their edges' textures go by the place from the camera, never by the whole map's
  const part = (a, b) => { const i = world.indexOf(a), j = world.indexOf(b, i); assert.ok(i > 0 && j > i, a); return world.slice(i, j); };
  const src = part('const GROUND_FRAG_HEAD', 'const GROUND_NORMAL') + part('const ROAD_FRAG_HEAD', '/** Per-tile road');
  const reads = src.match(/texture(Grad)?\((uDetail|uDetailN|uRoadTex|uRoadN),[^;]*;/g) || [];
  assert.ok(reads.length >= 11, 'found ' + reads.length);
  for (const r of reads) assert.ok(r.includes('fineUv(') && !r.includes('vWorldP'), r);
  assert.ok(/vFineR = position - uFineC;/.test(world) && !/cameraPosition - vFineT/.test(world), 'the camera\'s place in the tile is not left to the shader');
  // the sum in the shader's own 32 bits, 400 km out, as the camera creeps along: the grain holds still
  const f = Math.fround, fr = x => f(x - Math.floor(x)), S = 3, T = 399744.8, px = 1005.4;
  const old = [], now = [];
  for (let k = 0; k < 200; k++) {
    const cam = 1001.2 + 0.013 * k, c = f(cam), rel = f(f(px) - c);
    now.push(f(f(fr(f(f(T) / S)) + fr(f(c / S))) + f(rel / S)) * S);
    old.push(f(f(T) + f(px)) * S / S);
  }
  const spread = a => { const t = a.map(v => ((v - a[0]) % S + 1.5 * S) % S - S / 2); return Math.max(...t) - Math.min(...t); };
  assert.ok(spread(now) < 0.001, 'moves ' + spread(now) * 1000 + ' mm');
  assert.ok(Math.abs(old[0] - (T + px)) > 0.005, 'the whole map\'s own numbers are centimetres apart there');
  console.log('PASS road and ground textures hold still 400 km from where the map was loaded');
}
