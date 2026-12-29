// A player's car kind is any text: one the game has no car for is no car (CarPhys.SPECS).  node tests/car_kinds.cjs
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const win = {};
win.window = win;
vm.createContext(win);
vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/js/chase/carphys.js'), 'utf8') + ';window.CP = window.CarPhys || CarPhys;', win);
const ground = () => ({ h: 0, n: [0, 0, 1], mu: 1, rr: 0.01 });
for (const kind of [...Object.keys(win.CP.SPECS), 'toString', 'valueOf', '__proto__', 'hovercraft']) {
  const known = win.CP.SPECS[kind] ? kind : 'suv';
  assert.equal(new win.CP.Car(known, ground).wheels.length, 4, kind);
}
assert.equal(Object.keys(win.CP.SPECS).length, 7);
console.log('car kinds ok');
