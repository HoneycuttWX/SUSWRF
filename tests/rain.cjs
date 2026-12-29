// The rain map's codes are log2(1 + mm): the pointer and the legend show mm.  node tests/rain.cjs
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const win = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../web/js/colors.js'), 'utf8'), { window: win, Uint8ClampedArray, Math });
const C = win.Colors;
for (const mm of [0.5, 5, 50, 200]) {
  const code = Math.round(Math.log2(1 + mm) * 8 + 1);                // products.py: scale 8, offset 1
  assert.ok(Math.abs(C.rainMm(C.codeValue(code, 8, 1)) / mm - 1) < 0.15, `${mm} mm`);
}
assert.deepEqual([0, 1, 5, 8].map(C.rainMm), [0, 1, 31, 255]);
console.log('rain ok');
