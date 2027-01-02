// Soundings on the page: the newest one picked wins in whatever order the answers come and a run waits for it; winds a
// file lacks are filled in Skew-T Lab, not read as calm.
// node tests/sounding_order.cjs
'use strict';
const fs = require('fs'), path = require('path'), assert = require('assert'), vm = require('vm');
const read = f => fs.readFileSync(path.resolve(__dirname, '../web', f), 'utf8').replace(/\r\n/g, '\n');
const app = read('js/app.js');
let fail = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function page() {
  const a = app.indexOf('// Only the newest one asked for'), b = app.indexOf('// soundings by station', a);
  assert(a > 0 && b > a, 'loadSounding not found');
  const asked = [], said = [];
  const S = { soundingFiles: [], setup: { map: { lat0: 35, lon0: -97 }, sounding: { file: 'first' } } };
  const env = { S, baseSpec: s => ({ ...s }), soundingMods: () => ({}), southern: () => false, showSounding() {}, notify: m => said.push(m),
    getJSON: (p, body) => new Promise((ok, no) => asked.push({ file: body.spec.file, ok: () => ok({}), no: () => no(new Error('gone')) })) };
  const f = new Function(...Object.keys(env), app.slice(a, b) + ';return { loadSounding, soundingReady, wantedSounding };')(...Object.values(env));
  return { ...f, S, asked, said };
}

test('the last one picked wins, whichever answer comes last', async () => {
  const p = page();
  const a = p.loadSounding({ file: 'A' }), b = p.loadSounding({ file: 'B' });
  p.asked[1].ok(); assert.equal(await b, true);
  p.asked[0].ok(); assert.equal(await a, true);
  assert.equal(p.S.setup.sounding.file, 'B');
});
test('a run waits for it', async () => {
  const p = page();
  p.loadSounding({ file: 'A' });
  let ready = null;
  const w = p.soundingReady().then(v => { ready = v; });
  await new Promise(r => setTimeout(r, 5)); assert.equal(ready, null);
  p.asked[0].ok(); await w;
  assert.equal(ready, true); assert.equal(p.S.setup.sounding.file, 'A');
});
test('one that cannot be read stops the launch and keeps the old one', async () => {
  const p = page();
  p.loadSounding({ file: 'A' }); const w = p.soundingReady(); p.asked[0].no();
  assert.equal(await w, false); assert.equal(p.said.length, 1); assert.equal(p.S.setup.sounding.file, 'first');
  assert.equal(await p.soundingReady(), true);
});
test('a changed setting applies to the one on its way', async () => {
  const p = page();
  const a = p.loadSounding({ file: 'A' }), b = p.loadSounding(p.wantedSounding());
  p.asked[0].ok(); p.asked[1].ok(); await a; await b;
  assert.equal(p.S.setup.sounding.file, 'A');
});
test('an overtaken failure is not reported', async () => {
  const p = page();
  const a = p.loadSounding({ file: 'A' }), b = p.loadSounding({ file: 'B' });
  p.asked[0].no(); p.asked[1].ok(); assert.equal(await a, true); await b; assert.equal(p.said.length, 0);
});

test('two clicks on Launch run while the sounding loads start one run', async () => {
  const a = app.indexOf('  const launchRun = async'), b = app.indexOf("  $('btnPause').onclick", a);
  assert(a > 0 && b > a, 'launchRun not found');
  const button = {}, S = { setup: { storms: [{ x: 0, y: 0 }], domain: {}, auto_storms: {} } };
  let posts = 0, loaded;
  const wait = new Promise(r => { loaded = r; }), nothing = () => {};
  const env = { $: () => button, S, soundingReady: () => wait, readSetupFromForm: nothing, Syn: { eraError: nothing }, notify: nothing,
    runActive: () => false, ask: async () => true, recentreOnStorms: async () => false, WildTab: { starts: nothing }, renderLists: nothing,
    runControls: nothing, setStatus: nothing, foldPanel: nothing, map: { setRaster: nothing, setPPI: nothing }, poll: nothing,
    getJSON: async () => { posts++; } };
  new Function(...Object.keys(env), 'let lastState = 0, stateSeq = 0;' + app.slice(a, b))(...Object.values(env));
  const clicks = [button.onclick(), button.onclick()];
  loaded(true); await Promise.all(clicks);
  assert.equal(posts, 1);
  await button.onclick(); assert.equal(posts, 2);
});

const lab = vm.runInNewContext(read('skewt-lab/js/thermo.js') + read('skewt-lab/js/sharppy.js') + read('skewt-lab/js/bufkit.js') + ';({ Sharppy, Bufkit })');
const rows = w => '%TITLE%\n OUN 990503/2350\n%RAW%\n' + [[1000, 100, 26, 20, ...w[0]], [900, 1000, 20, 15, ...w[1]], [800, 2000, 12, 5, ...w[2]]]
  .map(r => r.join(', ')).join('\n') + '\n%END%';
test('Skew-T Lab: a missing wind is filled from its neighbours', () => {
  for (const m of [-9999, -999, 999]) {
    const L = lab.Sharppy.fromText(rows([[180, 20], [m, m], [270, 20]])).levels;
    assert(Math.abs(L[1].dir - 225) < 5 && Math.abs(L[1].spd - 14.1) < 0.3, JSON.stringify(L[1]));
  }
  const s = lab.Sharppy.fromText(rows([[-9999, -9999], [200, 30], [270, 20]])).levels[0];
  assert(Math.abs(s.dir - 200) < 1e-6 && Math.abs(s.spd - 30) < 1e-6);
  const all = lab.Sharppy.fromText(rows([[-9999, -9999], [-9999, -9999], [-9999, -9999]])).levels;
  assert(all.every(l => l.spd === 0 && l.dir === 0));
  const calm = lab.Sharppy.fromText(rows([[0, 0], [0, 0], [360, 10]])).levels;
  assert(calm[1].spd === 0 && calm[2].spd === 10);
});
test('Skew-T Lab: BUFKIT too', () => {
  const head = 'SNPARM = PRES;TMPC;TMWC;DWPC;THTE;DRCT;SKNT;OMEG;CFRL;HGHT\n\nSTID = OUN STNM = 723570 TIME = 990503/2350\nSLAT = 35.18 SLON = -97.44 SELV = 357\nSTIM = 0\n\nPRES TMPC TMWC DWPC THTE DRCT SKNT OMEG\nCFRL HGHT\n';
  const lev = (p, t, d, s, z) => `${p} ${t} ${t} ${t - 5} 340 ${d} ${s} 0\n0 ${z}\n`;
  const L = lab.Bufkit.fromText(head + lev(1000, 26, 180, 20, 100) + lev(900, 20, -9999, -9999, 1000) + lev(800, 12, 180, 20, 2000)).times[0].levels;
  assert(Math.abs(L[1].spd - 20) < 1e-6 && Math.abs(L[1].dir - 180) < 1e-6, JSON.stringify(L[1]));
});
test("Skew-T Lab: a file's text never goes into the page as HTML", () => {
  const s = read('skewt-lab/js/app.js');
  assert(!/value="' \+ m\.(station|time)/.test(s) && !/'>' \+\s*t\.time/.test(s));
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); console.log('PASS ' + name); } catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e.stack || e)); }
  }
  process.exit(fail ? 1 : 0);
})();
