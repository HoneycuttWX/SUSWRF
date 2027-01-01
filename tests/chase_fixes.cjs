// Chase mode: what a car on a bridge or in a tunnel can hit, tunnels across map tiles, stations built before their
// road, trees in coarse damage, the map's address asked again, and the map under fingers.
// node tests/chase_fixes.cjs
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert'), vm = require('vm');
const WEB = process.env.CHASE_WEB || path.resolve(__dirname, '../web');       // (an older copy's, to see them fail)
const read = f => fs.readFileSync(path.join(WEB, f), 'utf8').replace(/\r\n/g, '\n');
const tests = [], test = (name, fn) => tests.push([name, fn]);
const cut = (src, head) => {
  const i = src.indexOf(head);
  if (i < 0) return '';
  let d = 0, j = src.indexOf('{', i + head.length);
  for (;; j++) { if (src[j] === '{') d++; if (src[j] === '}' && !--d) break; }
  return src.slice(i, j + 1);
};

// ---- a car on a deck or in a tunnel
const world = read('js/chase/world/world.js');
function road(flag, lift) {
  const fns = ['segDist', 'pickSurface', 'groundAt', 'setSegs', 'surfaceUnder', 'chaseSolid', 'chaseHitTrees', 'chaseHitBuildings', 'chaseHitProps']
    .map(n => cut(world, '\nfunction ' + n + '(')).join('\n');
  const api = world.slice(world.indexOf('\n  collide(p) {'), world.indexOf('\n  },', world.indexOf('\n  collide(p) {')) + 5);
  const po = world.slice(world.indexOf('\n  pushOut(x, z, rad'), world.indexOf('\n  },', world.indexOf('\n  pushOut(x, z, rad')) + 5);
  const src = `const SEG=13,TILE_SIZE=2000,BUCKETS=32,BCELL=TILE_SIZE/BUCKETS,SEAM_BLEND=8;const groundHit={h:0},_gcand=new Float64Array(288),_pick={};
const trunkHash=new Map();let colCircles=[],colSegs=[],knocked=0;const footDecks=[],t={ox:0,oz:0};
const V={x:0,y:0,z:0,heading:0,vx:0,vz:0,onDeck:false,inTunnel:false,segOff:-1},CAR={};
const terrainHeight=()=>100,tileFor=()=>t,tileAt=()=>[0,0],TH_CELL=8,thKey=(x,z)=>Math.floor(x/8)+','+Math.floor(z/8);
let house=false;const pushOutOfBuildings=(x,z)=>house?[1,0]:null;function knock(){knocked++}
${fns}
const api={${api}${po}};
setSegs(t,Float32Array.from([400,500,600,500,4.5,0,5,4,${flag},${100 + lift},${100 + lift},2,0]));
return {api,chaseSolid,set(o){trunkHash.clear();if(o.trunk)trunkHash.set(thKey(500,500),[500.2,500,.3]);colCircles=o.pole?[500.2,500,0.25,-1]:[];
colSegs=o.fence?[500.2,480,500.2,520,NaN]:o.rail?[500.2,480,500.2,520,${100 + lift}+0.3]:[];house=!!o.house}}`;
  return new Function(src)();
}
const moved = (w, y) => { const r = w.api.collide({ x: 499.3, y, z: 500, heading: Math.PI / 2, vx: 12, vz: 0 }); return Math.hypot(r.x - 499.3, r.z - 500) > 1e-6; };
for (const [what, o] of [['a tree', { trunk: 1 }], ['a pole', { pole: 1 }], ['a fence', { fence: 1 }]]) {
  test(`${what} under a bridge is not in the way on it, and is on the ground`, () => {
    const up = road(1, 6.5), low = road(0, 0);
    up.set(o); low.set(o);
    assert(!up.chaseSolid(500, 500, 107.3, 25, 0), 'solid on the deck');
    assert(!moved(up, 107.3), 'the car was pushed on the deck');
    assert(low.chaseSolid(500, 500, 100.8, 1, 0), 'no longer solid on the ground');
    assert(moved(low, 100.8), 'the car is no longer stopped on the ground');
  });
}
test('a bridge keeps its own railing', () => {
  const up = road(1, 6.5); up.set({ rail: 1 });
  assert(up.chaseSolid(500, 500, 107.3, 25, 0));
  assert(moved(up, 107.3));
});
test('nothing on the hill above stops a car or a walker in a tunnel', () => {
  const w = road(2, -20);
  for (const o of [{ trunk: 1 }, { pole: 1 }, { fence: 1 }, { house: 1 }]) { w.set(o); assert(!moved(w, 80.8), JSON.stringify(o)); }
  w.set({ trunk: 1 });
  assert.equal(w.api.pushOut(499.9, 500, 0.4, 80.9), null);
  assert(w.api.pushOut(499.9, 500, 0.4), 'on the hill itself the trunk is there');
});

// ---- tunnels across tiles
test('a tunnel meets itself at a tile border', () => {
  class C2 { constructor(w, h) { this.w = w; this.h = h; } getContext() { return this; } getImageData() { return { data: new Uint8ClampedArray(this.w * this.h * 4) }; } }
  for (const f of ['setTransform', 'beginPath', 'moveTo', 'lineTo', 'closePath', 'fill', 'stroke']) C2.prototype[f] = () => {};
  const src = read('js/chase/world/tileworker.js');
  const call = src.match(/levelTunnels\(allRoads, tileSize, (.*?)\);/)[1];     // the limit the worker itself passes
  const ctx = { atob, console, Math, importScripts() {}, OffscreenCanvas: C2, fetch() {}, setTimeout, TextDecoder, DataView, performance, postMessage() {} };
  vm.createContext(ctx);
  vm.runInContext(src + `\n;readFeature = f => f; globalThis.X = { gatherRoadLines, extractRoads, connectRoads, gradeSeparate, levelTunnels, wideWater, groundSampler, ME, GE, lim: (nbs, tileSize, W) => ${call} };`, ctx);
  const X = ctx.X, S = 2000, c = S / 256, W = Math.min((X.ME - 2) * c, 520);
  const h = x => 100 + (x + 1200) / 2400 * 30 + 120 * Math.exp(-((x / 700) ** 2));
  const P = (pts, brunnel) => ({ props: { class: 'primary', ...(brunnel ? { brunnel, layer: -1 } : {}) }, pts });
  const roads = [P([-3000, 1000, -1200, 1000]), P([-1200, 1000, 1200, 1000], 'tunnel'), P([1200, 1000, 3000, 1000])];
  const at0 = tx => {
    const around = [-1, 0, 1].flatMap(dy => [-1, 0, 1].map(dx => [tx + dx, dy]));
    const vts = around.map(([x, y]) => ({ transportation: { extent: S, features: roads.map(r => ({ type: 2, props: r.props, parts: [r.pts.map((v, i) => v - (i & 1 ? y : x) * S)] })) } }));
    const dems = around.map(([x]) => Float32Array.from({ length: 65536 }, (_, k) => h(x * S + (k % 256) * c)));
    const HE = Float32Array.from({ length: X.GE * X.GE }, (_, k) => h(tx * S + (k % X.GE - X.ME) * c));
    const all = X.extractRoads(X.gatherRoadLines(vts, S, W), S, X.groundSampler(HE, dems, c), null, W);
    X.connectRoads(all); X.gradeSeparate(all, X.wideWater(vts, HE, c, S), c); X.levelTunnels(all, S, X.lim(vts, S, W));
    for (const r of all) if (r.tunnel) for (let i = 0; i + 1 < r.h.length; i++) {
      const a = r.pts[2 * i] + tx * S, b = r.pts[2 * i + 2] + tx * S;
      if ((a <= 0 && b > 0) || (b <= 0 && a > 0)) return r.h[i] + (r.h[i + 1] - r.h[i]) * (0 - a) / (b - a);
    }
    throw new Error('no tunnel at the border');
  };
  const l = at0(-1), r = at0(0);
  assert(Math.abs(l - r) < 0.05, `left ${l}, right ${r}`);
});

// ---- stations
test('a station built before its road is built again beside it, once', () => {
  const src = read('js/chase/stations.js');
  const near = '  ' + cut(src, 'function near(x, y, baseH, hKey) {'.slice(0, 13));
  const frame = cut(src, 'function frame(');
  const drops = [], Roads = { state: { gen: 1, segs: { ax: [], ay: [], bx: [], by: [] } }, HALF: [4] };
  const s = { id: 7, x: 100, y: 100 }, st = { built: new Map(), list: [s], skipGen: 0, hKey: 'k' };
  let L = { road: false }, builds = 0;
  const f = new Function('window', 'Render', 'Roads', 'st', 'MESH_M', 'DROP_M', 'frame', 'build', near + ';return near;')(
    { Render: { dropPart() {} } }, { dropPart: d => drops.push(d) }, Roads, st, 900, 1200, () => L, q => { builds++; return { s: q, L, data: 'mesh' + builds }; });
  assert(frame.includes('road: !!r'), 'frame() does not say whether a road was near');
  f(0, 0, () => 0, 'k'); f(0, 0, () => 0, 'k');
  assert.equal(builds, 1);
  L = { road: true };
  for (let i = 0; i < 3; i++) f(0, 0, () => 0, 'k');
  assert.equal(builds, 2); assert.deepEqual(drops, ['mesh1']); assert(st.built.get(7).L.road);
});

// ---- the map's address
test('the detailed map asks again after a failure, and says so once', async () => {
  assert(world.includes('async function tileAddress'), 'one try only');
  const waits = [], said = []; let n = 0;
  const p = new Function('fetch', 'setTimeout', 'CW', 'console', cut(world, 'async function tileAddress') + ';return tileAddress();')(
    async () => { n++; if (n === 1) throw new Error('offline'); if (n < 4) return { ok: false, status: 503 }; return { ok: true, json: async () => ({ tiles: ['U'] }) }; },
    (fn, ms) => { waits.push(ms); fn(); }, { say: m => said.push(m) }, { warn() {} });
  assert.equal(await p, 'U'); assert.deepEqual(waits, [5000, 10000, 20000]); assert.equal(said.length, 1);
});

// ---- the map under a mouse and under fingers
function mapView() {
  const on = { c: {}, w: {} }, hook = o => (t, f) => (o[t] = o[t] || []).push(f);
  const canvas = { style: {}, clientWidth: 400, clientHeight: 400, getContext: () => ({}), addEventListener: hook(on.c), getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }) };
  const ctx = { window: { addEventListener: hook(on.w), devicePixelRatio: 1 }, document: { createElement: () => canvas }, ResizeObserver: class { observe() {} }, console, Math, devicePixelRatio: 1, requestAnimationFrame() {} };
  vm.createContext(ctx);
  const M = vm.runInContext(read('js/map.js') + '\n;MapView', ctx);
  M.prototype.redraw = M.prototype.resize = function () {};
  const m = new M(canvas); m.tool = 'pan';
  const ev = (t, id, x, y, type = 'touch') => {
    const e = { pointerId: id, pointerType: type, button: t === 'pointermove' ? -1 : 0, clientX: x, clientY: y, preventDefault() {}, isPrimary: id === 1 };
    for (const o of [on.c, on.w]) for (const f of o[t] || []) f(e);
  };
  return { m, ev };
}
for (const type of ['mouse', 'touch']) test(`${type}: a drag pans, a tap clicks`, () => {
  const { m, ev } = mapView(); let clicks = 0; m.onClick = () => clicks++;
  ev('pointerdown', 1, 200, 200, type); ev('pointermove', 1, 260, 200, type); ev('pointerup', 1, 260, 200, type);
  assert(Math.abs(m.cx + 30) < 1e-9, `cx ${m.cx}`); assert.equal(clicks, 0);
  ev('pointerdown', 1, 50, 50, type); ev('pointerup', 1, 50, 50, type);
  assert.equal(clicks, type === 'touch' ? 0 : 1, 'a tap waits for the browser\'s click');
  ev('click', 1, 50, 50, type);
  assert.equal(clicks, 1);
});
test('two fingers zoom about the ground between them, with no click or box', () => {
  const { m, ev } = mapView(); let calls = 0; m.onClick = m.onDragRect = () => calls++; m.tool = 'zone';
  const at = m.toWorld(200, 100);
  ev('pointerdown', 1, 150, 100); ev('pointerdown', 2, 250, 100);
  ev('pointermove', 1, 100, 100); ev('pointermove', 2, 300, 100);
  assert(Math.abs(m.scale - 4) < 1e-9, `scale ${m.scale}`);
  const now = m.toWorld(200, 100);
  assert(Math.hypot(at[0] - now[0], at[1] - now[1]) < 1e-9);
  const cx = m.cx;
  ev('pointerup', 1, 100, 100); ev('pointermove', 2, 380, 100); ev('pointerup', 2, 380, 100);
  assert.equal(calls, 0); assert.equal(m.cx, cx);
  ev('pointerdown', 3, 50, 50); ev('pointerup', 3, 50, 50); ev('click', 3, 50, 50);
  assert.equal(calls, 1, 'a tap after the pinch is a click again');
});

(async () => {
  let fail = 0;
  for (const [name, fn] of tests) { try { await fn(); console.log('ok  ', name); } catch (e) { fail++; console.log('FAIL', name, '\n    ', String(e.message).slice(0, 300)); } }
  console.log(`${tests.length - fail} of ${tests.length} passed`);
  process.exit(fail ? 1 : 0);
})();
