// The detailed map's landmarks (world.js updateLandmarks): each is drawn where it stands, tall ones too.
// node tests/landmarks.cjs
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const dir = path.join(__dirname, '../web/js/chase/world/');
const src = fs.readFileSync(dir + 'world.js', 'utf8');
const from = src.indexOf('let lmActive = []'), end = src.indexOf('\n}\n', src.indexOf('function updateLandmarks(', from)) + 3;
assert.ok(from > 0 && end > from);

const U = lon => (lon + 180) / 360, V = lat => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2; };
class Mesh {
  constructor(g) {
    Object.assign(this, { geometry: g, visible: true, rotation: { y: 0 }, userData: {} });
    this.position = { x: 0, y: 0, z: 0, set(x, y, z) { Object.assign(this, { x, y, z }); } };
  }
}
function drive(lat0, lon0) {
  const SC = 40075016.686 * Math.cos(lat0 * Math.PI / 180), added = [];
  const LANDMARKS = JSON.parse(fs.readFileSync(dir + 'landmarks.json', 'utf8')).map(L => ({ ...L, x: (U(L.lon) - U(lon0)) * SC,
    z: (V(L.lat) - V(lat0)) * SC, rot: 0, geo: null, mesh: null, snap: null, placed: false, y: null }));
  const c = { LANDMARKS, FOC: { x: 0, y: 200, z: 0 }, LM_VIEW: SC / 2 ** 14 * 8.5, SKY_NEAR: 4000, SKY_TALL: 150, skyList: [], skyMat: () => ({}),
    THREE: { Mesh }, landmarkMat: {}, scene: { add: m => added.push(m) }, performance, treesDirty: false,
    lmGeometry(L) { if (!L.geo) { L.geo = { userData: { height: 400 } }; L.hx = L.hz = 20; } return L.geo; },
    lmToWorld: (L, a, b) => [L.px + a, L.pz + b], terrainHeight: () => 200, tileAt: () => [0, 0], tiles: new Map(),
    snapBridge: () => null, cutBridge() {}, makeFootDeck() {}, landmarkHidden: () => false, lmGrid() {} };
  vm.createContext(c);
  vm.runInContext(src.slice(from, end) + '\n;globalThis.tick = updateLandmarks;', c);
  for (let i = 0; i < 400; i++) c.tick(1);
  return { added, LANDMARKS };
}

// 30 km south-west of Chicago: none of its towers may stand at the start point
const far = drive(41.65, -87.85);
assert.deepEqual(far.added.filter(m => m.visible && !m.position.x && !m.position.z).length, 0, 'a landmark drawn at the start point');
// 6 km from the Devon tower: past 4 km, inside the view
const near = drive(35.4127, -97.5175), devon = near.LANDMARKS.find(L => /Devon/.test(L.name));
const km = Math.hypot(devon.x, devon.z) / 1000;
assert.ok(km > 4 && km < 13, `${km} km`);
assert.ok(devon.mesh && devon.mesh.visible && near.added.includes(devon.mesh), 'the tower is not drawn');
assert.equal(devon.mesh.position.x, devon.x);
console.log('landmarks ok');
