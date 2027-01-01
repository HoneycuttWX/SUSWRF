// The EF swath's band outlines: lines along the cell sides where a band meets a weaker one (app.js bandEdges).
const fs = require('fs'), path = require('path'), assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '../web/js/app.js'), 'utf8').replace(/\r\n/g, '\n');
const from = src.indexOf('function bandEdges('), bandEdges = eval('(' + src.slice(from, src.indexOf('\n}\n', from) + 2) + ')');
const pal = { stops: [{ v: 30 }, { v: 40 }] }, E0 = 2 * 32 + 1, E1 = 2 * 45 + 1;
const key = q => { const o = []; for (let i = 0; i < q.length; i += 4) o.push(q.slice(i, i + 4).join()); return o.sort(); };
// one cell in the middle: its four sides, once each
assert.deepStrictEqual(key(bandEdges(new Uint8Array([0, 0, 0, 0, E0, 0, 0, 0, 0]), 3, 3, pal, 2, 1)), ['1,1,1,2', '1,1,2,1', '1,2,2,2', '2,1,2,2']);
// a full patch: round it, each side one line; and a stronger band inside it, its own line once
assert.deepStrictEqual(key(bandEdges(new Uint8Array(6).fill(E0), 3, 2, pal, 2, 1)), ['0,0,0,2', '0,0,3,0', '0,2,3,2', '3,0,3,2']);
assert.deepStrictEqual(key(bandEdges(new Uint8Array([E0, E1, E1, E0, E1, E1]), 3, 2, pal, 2, 1, () => E1)), ['0,0,0,0'].slice(1).concat(['1,0,1,2']));
// two patches side by side, one band: no line at the seam; a stronger one's side is drawn by it alone
assert.deepStrictEqual(key(bandEdges(new Uint8Array([E0]), 1, 1, pal, 2, 1, i => i > 0 ? E0 : 0)), ['0,0,0,1', '0,0,1,0', '0,1,1,1']);
assert.strictEqual(bandEdges(new Uint8Array([E0]), 1, 1, pal, 2, 1, () => E1).length, 0);
// the lowest winds (under EF0) have none
assert.strictEqual(bandEdges(new Uint8Array(9).fill(21), 3, 3, pal, 2, 1).length, 0);
console.log('ef outlines ok');
