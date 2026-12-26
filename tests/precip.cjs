// Exercise the real weather and camera code without WebGL or a running model.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { CHASE, checkGLSL, sandbox } = require('./_tlib.cjs');
const game = fs.readFileSync(path.join(CHASE, 'game.js'), 'utf8');
const render = fs.readFileSync(path.join(CHASE, 'render.js'), 'utf8');
const fn = name => {
  const i = game.indexOf('  function ' + name + '(');
  const j = game.indexOf('\n  }', i);
  assert(i >= 0 && j > i);
  return game.slice(i, j + 4);
};
const wx = { rainI: 1, snow: 0, hail: 0, camV: [0, 0, 0], eye: null, u: 0, v: 0, gust: 0, dust: 0, humid: 0, roar: 0 };
const st = { vis: {}, cam: { mode: 'chase' }, fake: { rain: 1, hail: 0 } };
let probe = null;                                  // the probe whose camera is on
const Render = { sample: () => 1, sampleHail: () => 0 };
const { weather, precipView, camCut } = vm.runInNewContext(
  [fn('camCut'), fn('weather'), fn('precipView'), '({ weather, precipView, camCut })'].join('\n'),
  { wx, st, Render, probeOn: () => probe, air: {}, performance, sunDir: () => [0,0,1], activeActor: () => null, tornadoes: () => [],
    sm1: () => 0, flashAt: () => ({ amb: [0,0,0] }) });
const at = x => ({ eye: [x, 0, 1.7] });
weather(0.05, at(0));
weather(0.05, at(1));
assert(wx.camV[0] > 0);
const driving = wx.camV[0];
camCut('fov jump');
assert.equal(wx.camV[0], driving);
camCut('teleport');
weather(0.05, at(10000));
assert.deepEqual(Array.from(precipView(at(10000)).camV), [0,0,0]);
weather(0.05, at(10001));
assert(Math.abs(wx.camV[0] - 20) < 1e-9);         // the speed after a cut at once, not eased in from a standstill
weather(0.05, at(10003));
assert(wx.camV[0] > 20 && wx.camV[0] < 40);        // then smoothed as before
const phases = [0, 0.49, 0.5, 0.51, 1].map(snow => {
  wx.snow = snow;
  return precipView(at(10001));
});
assert.equal(new Set(phases.map(p => p.cube)).size, 1);
assert(phases[0].n < phases[4].n);
// a probe's camera: the rain and the wind where the probe lies, not the car's
wx.snow = 0; wx.rainI = 0; assert.equal(precipView(at(0)), null);
probe = { p: [5, 5, 0], last: { u: 30, v: -4 } };
assert(precipView(at(0)).n > 3000); assert.deepEqual(Array.from(precipView(at(0)).wind), [30, -4]);
wx.rainI = 1; Render.sample = () => 0; assert.equal(precipView(at(0)), null); probe = null; wx.snow = 1;
// Collect the actual expanded strings, including template substitutions for the
// dust and lighting programs. The temporal tests exercise generated programs.
const ctx = sandbox();
const names = Array.from(render.matchAll(/const (\w+_[VF]S) = `/g), m => m[1]);
vm.runInContext(fs.readFileSync(path.join(CHASE, '..', 'volume.js'), 'utf8'), ctx);
vm.runInContext(render.replace('  return { init,', '  window.qa={' + names.join(',') + '}; return { init,'), ctx);
for (const key of ['PRECIP_VS','PRECIP_FS','DSIM_WIND_FS','DSIM_STEP_FS','MIX_FS']) assert(ctx.qa[key], key);
for (const [name, shader] of Object.entries(ctx.qa)) {
  const { errors } = checkGLSL(shader);
  assert.deepEqual(errors, [], name + ': ' + errors.join(', '));
}
const { PRECIP_VS: vs, PRECIP_FS: ps } = ctx.qa;
assert.match(vs, /vd = length\(rel - e \* dv\) \* s/);
// what is multiplied by the time since the rain began may not depend on the hail's intensity
const fallLine = vs.split('\n').filter(l => /float (fall|carry|szFall) =/.test(l)).join('\n');
assert.match(fallLine, /szFall/); assert.doesNotMatch(fallLine, /szFrac|\bhail\b/);
assert.match(ps, /g > 0\.0 && g < vd/);
assert(render.indexOf('drawPrecip(view, G, VPr, eye, W, H)') > render.indexOf('function frame(view, cars)'));
console.log('PASS precipitation camera cuts, mixed phase wrapping, streak depth and ' + names.length + ' static shader checks');
