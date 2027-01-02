// Another run taking over in chase mode (game.js loadVolume, loadFar, skyReset): none of the last run's clouds stay.
// node tests/run_switch.cjs
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync(path.resolve(__dirname, '../web/js/chase/game.js'), 'utf8');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert(i >= 0 && j > i, a); return src.slice(i, j); };
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name); } catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e.stack || e)); }
}
function page(status) {
  const P = { now: 1e6, drawn: [], far: [null, null], asked: [], cloud: 'A', last: 7200, hold: null, cuts: [], replay: { st: { rp: null } } };
  const answer = async u => {
    P.asked.push(u);
    const body = P.cloud;
    if (P.hold) await P.hold;
    return { status: 200, headers: { get: k => (k === 'X-Model-Time' ? '600' : '') }, arrayBuffer: async () => body };
  };
  const c = vm.createContext({ console, performance: { now: () => P.now }, document: { hidden: false }, P,
    st: { run: { status, run_id: 'a' }, vis: { haze: 180, far: 'on' }, volAt: 0 },
    Render: { head: () => P.drawn.length > 0, setVolume: (b, buf, ms) => P.drawn.push([buf, ms]), setFar: (i, buf) => { P.far[i] = buf; } },
    Net: { local: true, st: {} }, activeActor: () => ({ p: [0, 0, 0] }), policy: () => null, camCut: r => P.cuts.push(r), torGlide: new Map([[1, {}]]), ChaseReplay: P.replay, groundIn() {}, emptyVolume: () => 'empty',
    api: answer, skyRequest: answer, getJSON: async () => ({ times: [P.last] }),
    BOX_KM: 100, RECENTRE_KM: 10, VOL_MIN: 1000, VOL_MAX: 5000, VOL_LOAD: 1, BLEND_MIN: 300, BLEND_MAX: 90000 });
  vm.runInContext(cut('  function weatherTier()', '  // a cloud volume with nothing in it') + '\nObject.assign(P, { loadVolume, loadFar, skyReset, st, torGlide, tabHidden, tabShown });', c);
  P.load = async () => { P.now += 60000; await P.loadVolume(false); };
  return P;
}
(async () => {
  await test('a finished run whose last snapshot has the time of the last run\'s: its own clouds are fetched', async () => {
    const P = page('finished');
    await P.load(); P.cloud = 'B'; P.skyReset(); await P.load();
    assert.deepStrictEqual(P.drawn.map(d => d[0]), ['A', 'B']);
  });
  await test('a running one: not asked for as "since" the last run\'s time, nor blended from its storm', async () => {
    const P = page('running');
    await P.load(); await P.load();
    assert(P.asked[1].includes('since=600') && P.drawn[1][1] > 0, 'the same run: since= and a blend');
    P.cloud = 'B'; P.skyReset(); await P.load();
    assert(!P.asked[2].includes('since=')); assert.strictEqual(P.drawn[2].join(), 'B,0');
  });
  await test('the last run\'s volume, still on its way, is dropped', async () => {
    const P = page('running');
    let go; P.hold = new Promise(r => { go = r; });
    const late = P.load(); P.skyReset(); go(); await late; P.hold = null;
    assert.strictEqual(P.drawn.length, 0);
    P.cloud = 'B'; await P.load();
    assert.strictEqual(P.drawn.map(d => d[0]).join(), 'B');
  });
  await test('the far clouds go at once, and one still on its way is dropped', async () => {
    const P = page('running');
    await P.loadFar(); assert.strictEqual(P.far[0], 'A');
    P.now += 60000; let go; P.hold = new Promise(r => { go = r; });
    const late = P.loadFar(); P.skyReset(); assert.deepStrictEqual(P.far, [null, null]);
    go(); await late; assert.deepStrictEqual(P.far, [null, null]);
  });
  // five minutes away made the next blend 90 s long, and the clouds crept after the storm for a dozen volumes
  const every = async (P, s, n) => { for (let i = 0; i < n; i++) { P.now += s * 1000; await P.loadVolume(false); } };
  const last = P => P.drawn[P.drawn.length - 1][1];
  await test('back from a hidden tab: the storm as it is now at once, then blends as long as before', async () => {
    const P = page('running');
    await every(P, 2, 12); const was = last(P); assert(was > 2000 && was < 2600, was);
    P.tabHidden(); P.now += 300000; P.tabShown();
    assert.strictEqual(P.torGlide.size, 0);
    await every(P, 1, 1); assert.strictEqual(last(P), 0); assert(P.cuts.includes('volume after a hidden tab'));
    await every(P, 2, 1); assert(Math.abs(last(P) - was) < 200, last(P) + ', before ' + was);
  });
  await test('a moment in another tab: no jump, and no longer blend either', async () => {
    const P = page('running');
    await every(P, 2, 12); const was = last(P);
    P.tabHidden(); P.now += 2500; P.tabShown();
    await every(P, 1, 1); assert(Math.abs(last(P) - was) < 200, last(P));
    assert.strictEqual(P.torGlide.size, 1);
  });
  await test('a paused replay that goes on: its pause is not in the blend', async () => {
    const P = page('running');
    await every(P, 2, 12); const was = last(P);
    P.replay.st.rp = { paused: true }; const n = P.drawn.length, h = P.st; h.volGap = 1e9; await every(P, 100, 3);
    assert.strictEqual(P.drawn.length, n); h.volGap = 0;
    P.replay.st.rp = { paused: false }; await every(P, 2, 1); assert(Math.abs(last(P) - was) < 200, last(P));
  });
  await test('a model that got slow: its blends still grow to the time its volumes take', async () => {
    const P = page('running');
    await every(P, 2, 6); await every(P, 20, 12); assert(last(P) > 20000, last(P));
  });
  console.log(`run_switch: ${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
})();
