// The Okubo-Weiss maps on the page: decoding (compared with okubo.py by test_okubo_weiss_encoding.py, which passes
// ASINH_S and CODE_SCALE), colours, legend and the pointer's text.  node tests/okubo_weiss.cjs [asinh] [scale]
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const win = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/js/colors.js'), 'utf8'), { window: win, Uint8ClampedArray, Math });
const C = win.Colors, S = +(process.argv[2] || 1e-6), K = +(process.argv[3] || 7.55), O = 128;
console.log(JSON.stringify(Array.from({ length: 255 }, (_, i) => C.codeValue(i + 1, K, O, S))));

assert.equal(C.codeValue(3, 2, 1), 1);                              // the other products' codes: as ever
assert.equal(C.codeValue(O, K, O, S), 0);
const tables = ['ow', 'owmin'].flatMap(f => [[f, C.DEFAULT_PALETTES[f]], ...C.BUILTIN_PALETTES[f].map(b => [f, b.pal])]);
assert.equal(tables.length, 10);
for (const [fam, pal] of tables) {
  const lut = C.buildLUT(pal, K, O, 0, S), px = c => [...lut.slice(c * 4, c * 4 + 4)];
  assert.equal(px(0)[3], 0);                                        // no data, and zero: nothing drawn
  assert.equal(px(O)[3], 0);
  assert.deepEqual(px(1), [255, 255, 255, 255]);                    // the strongest rotation: white, also past the end
  assert.deepEqual(px(255), fam === 'ow' ? [66, 0, 0, 255] : [36, 39, 44, 0]);
  const hi = -pal.axis[0];
  const mid = C.palColor(pal, -hi * 1e-2), other = C.palColor(pal, hi * 1e-2);
  assert.ok(mid[2] > mid[0], 'rotation is blue / violet');
  assert.ok(fam === 'owmin' ? other[3] === 0 : other[0] > other[2], 'deformation is yellow / red, and not in the swath');
  // no jumps from one code to the next
  for (let c = 2; c < 256; c++) assert.ok(px(c).every((x, k) => Math.abs(x - px(c - 1)[k]) <= 110), `${fam} ${c}`);
  const g = C.legendGradient(pal, ...pal.axis, 301);
  assert.deepEqual([...g[0]], [255, 255, 255, 255]);
  assert.ok(Math.abs(C.legendPlace(pal, ...pal.axis, 0) - (fam === 'ow' ? 0.5 : 1)) < 1e-12);
}
assert.equal(C.sci(-2.47e-3, 2), '−2.47 × 10⁻³');
assert.equal(C.owText(-2.47e-3, 100), 'Okubo-Weiss\n−2.5 × 10⁻³ s⁻²\nRotation-dominated\n100 m grid');
assert.match(C.owText(3e-7, 1000), /3\.0 × 10⁻⁷ s⁻²\nDeformation-dominated/);
C.setOwCustom(0.003);
assert.equal(C.BUILTIN_PALETTES.ow.find(b => b.custom).pal.axis[1], 0.003);
// the tables that were there before
const lut = C.buildLUT(C.DEFAULT_PALETTES.vort, 500, 128);
assert.deepEqual([...lut.slice(143 * 4, 143 * 4 + 4)], [230, 30, 30, 255]);
