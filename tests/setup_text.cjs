// A setup someone sends holds any text: every list the pages build from it must show it, not run it.
// node tests/setup_text.cjs
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const read = f => fs.readFileSync(path.join(__dirname, '../web', f), 'utf8').replace(/\r/g, '');
const cut = (s, a, e) => { const i = s.indexOf(a); assert.ok(i >= 0, a); return s.slice(i, s.indexOf(e, i) + e.length); };
const X = '<img src=x onerror=1>', app = read('js/app.js'), out = {};
const el = id => out[id] || (out[id] = { innerHTML: '', options: [], dataset: {}, style: {}, classList: { toggle() {}, add() {}, remove() {} } });
const S = { run: null, detached: false, sites: [{ icao: X, name: X, type: 1, x: 1, y: 2 }, { icao: 'KAAA', name: X, type: 3, x: 3, y: 4 }], setup: {
  radars: [{ icao: X, vcp: X, sails: X, volume_min: X, volumes: X, noise: X }, { icao: X, kind: 'dow', gate: X, lat: X, lon: X, volumes: X }],
  storms: [{ id: X, why: X, kind: X, x: X, y: X, t0: X, waiting: X },
    ...['nudge', 'bubble', 'tendency', 'vortex'].map(kind => ({ kind, x: X, y: X, strength: X, asked: X, radius: X, duration: X, ramp: X, motion: X, vx: X, vy: X, peak_min: X, end_min: X }))], zones: [{ id: X, rate: X, x0: X, x1: X, y0: X, y1: X }],
  nudgers: [{ id: X, at_min: X, lead_min: X, aim_km: X, motion: X }],
  wind_brushes: [{ back: X, add: X, depth: X, radius: X }, { back: 5, add: X, depth: X, radius: 1 }],
  sounding_pockets: [{ title: X, x_km: X, y_km: X, radius_km: X }], cyclones: [{ vmax_kt: X, rmw_km: X, r0_km: X, x: X, y: X }],
  boundaries: [{ kind: X, id: X, speed: X, heading: X, dT: X, dq: X, init_rate: X, mode: X, points: [[X, X], [X, X]] }],
  fire: { ignitions: [{ x: X, y: X, at_min: X }] } } };
const c = vm.createContext({ S, $: el, runActive: () => false, Fronts: { render() {} }, showFireNote() {}, document: { getElementById: el } });
const run = code => vm.runInContext(code, c);
run(cut(app, 'const esc = v', ';\n').replace('const', 'var') +
  app.split('\n').filter(l => /^const (ico|fmtDur|brushList|pocketList|START_KINDS)\b/.test(l)).join('\n').replace(/const /g, 'var ') + '\n' +
  ['brushList', 'pocketList'].map(f => cut(app, `function ${f}(`, '}\n')).join('') +
  ['setHTML', 'gr2Radars', 'startSettings', 'renderLists', 'renderBrushes', 'renderPockets'].map(f => cut(app, `function ${f}(`, '\n}\n')).join('') + 'renderLists();');
const fronts = read('js/fronts.js'), tropics = read('js/tropics.js'), render = s => cut(s, '  function render() {', '\n  }\n');
run(`(() => { const COLOR = {}, label = k => k, list = () => S.setup.boundaries, running = () => null, renderLow = () => {};
  ${cut(fronts, '  const lengthKm', '\n')} ${render(fronts)} render(); })()`);
run(`(() => { const cyclones = () => null, CAT_COLORS = {}, CAT_NAMES = {}, catOf = () => 'TD'; ${render(tropics)}
  ${cut(tropics, '  function fillCard(h) {', '\n  }\n')} render(); fillCard({ live: false, c: { ...S.setup.cyclones[0], i: 0 } }); })()`);
run(`(() => { ${render(read('js/wild.js'))} render(); })()`);
run(`(() => { ${cut(read('js/synoptic.js'), '  function describe(d) {', '\n  }\n')}
  describe({ source: 'preview', valid: '1999-05-03T23:00', centre: {}, scenario: '${X}', notes: ['${X}'] }); })()`);
const game = read('js/chase/game.js');
run(`(() => { ${cut(game, '  const esc = t', ';\n')} const site = $('chaseSite'), list = ['${X}'];
  ${cut(game, "site.innerHTML = '<option value=\"nearest\">", '\n')} })()`);
const remote = read('remote.html');
run(`(() => { ${/^ *const esc = .*$/m.exec(remote)?.[0] || ''} const radars = [{ icao: '${X}' }]; ${cut(remote, "$('site').innerHTML = radars", '\n')} })()`);
const shown = Object.entries(out).filter(([, e]) => e.innerHTML);
assert.ok(shown.length >= 12, shown.map(([id]) => id).join());
assert.deepEqual(shown.filter(([, e]) => e.innerHTML.includes('<img')).map(([id]) => id), []);
// a placed storm's settings, before a run (as the form sends them) and in one (the strength asked for, not the lift's)
const shows = s => run(`startSettings(${JSON.stringify(s)})`);
assert.equal(shows({ kind: 'nudge', motion: 'rm', strength: 15, radius: 25000 }), 'strength 15 m/s · radius 25 km · Bunkers right');
assert.equal(shows({ kind: 'nudge', strength: 3.75, asked: 15, radius: 25000, duration: 1820.5, ramp: 300, vx: 21.07, vy: 12.25 }),
  'strength 15 m/s · radius 25 km · lasts 30 min · moves NE at 24 m/s');
assert.equal(shows({ kind: 'tendency', motion: 'none', strength: 0.018, radius: 5000, peak_min: 60, end_min: 80 }),
  'peak heating 0.018 K/s · radius 5 km · peaks at 60 min · ends at 80 min · stationary');
assert.equal(shows({ kind: 'tendency', strength: 0.018, asked: 0.018, radius: 5000, ramp: 3600, duration: 4800, vx: 0, vy: 0 }),
  'peak heating 0.018 K/s · radius 5 km · peaks at 60 min · ends at 80 min · stationary');
assert.equal(shows({ kind: 'bubble', motion: 'lm', strength: 3, radius: 10000 }), 'strength 3 K · radius 10 km · Bunkers left');
assert.equal(shows({ kind: 'nudge', x: 0, y: 0 }), '');
assert.equal(shows({ kind: 'bubble', why: 'fire', strength: 0, radius: 8000 }), '');
console.log('setup text ok');
