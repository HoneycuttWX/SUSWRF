// (3.4.8) render.js checks for the temporal cloud path that need no GPU:
//  - Off and temporal paths share the same density and march implementation
//  - render.js loads with and without CloudTemporal / CloudMotion present (fallback), exports the new API
//  - every shader source render.js can build without a GL context passes the static GLSL checks (#version, braces,
//    <= 16 samplers, no undeclared identifiers)
//  - the slice anchors tests/loading.cjs and tests/physics.cjs cut at are still present
// Run from the patch folder: node tests/temporal_render.cjs
'use strict';
const fs = require('fs'), path = require('path');
const T = require('./_tlib.cjs');
const { test, skip, note, done } = T.runner('temporal_render');
const SRC = fs.readFileSync(path.join(T.CHASE, 'render.js'), 'utf8');

// names of every `function xxxSource(` in render.js (both versions)
const sourceFns = src => [...new Set([...src.matchAll(/\bfunction\s+(\w*[Ss]ource)\s*\(/g)].map(m => m[1]))];

test('slice anchors used by loading.cjs / physics.cjs are intact', () => {
  const anchors = ['  function checkPacket', '  function setVolume(', '    const dyn = budget(view)',
    '    if (!head || !box) { gl.viewport', '  const dustLevels', '  function dustFrame(', '  function alloc3D(',
    '  function mixInto(', '  function dustReset()', "  // The night sky's stars", '  const DUST_PAR',
    "  // the wind on the dust's grid (DSIM_WIND_FS)", '  const perf = {scale:', '  function frame(view, cars)'];
  const missing = anchors.filter(a => !SRC.includes(a));
  if (missing.length) throw new Error('missing: ' + missing.join(' | '));
  if (!/if \((previous && .*keep > 0)\)/.test(SRC)) throw new Error('blend condition regex (loading.cjs) no longer matches');
});

test('Off path: cloudProg is still built from cloudSource() and drawn in frame()', () => {
  if (!/cloudProg\s*=\s*program\(\s*L\(\)\.VS\s*,\s*cloudSource\(\s*\)\s*\)/.test(SRC)) throw new Error('`cloudProg = program(L().VS, cloudSource())` not found');
  const body = SRC.slice(SRC.indexOf('  function frame(view, cars)'));
  if (!/\bcloudProg\b/.test(body)) throw new Error('frame() no longer uses cloudProg for the cloud pass');
});

// (fix round 3) init() is as cheap as 3.4.7's: the temporal programs are compiled lazily on the first temporal frame,
// polled with KHR_parallel_shader_compile's COMPLETION_STATUS_KHR (LINK_STATUS only once complete)
test('temporal programs are not compiled in init() (lazy, KHR_parallel_shader_compile polled)', () => {
  const fnBody = name => { const i = SRC.indexOf('  function ' + name + '('); if (i < 0) return null; const j = SRC.indexOf('\n  }\n', i); return SRC.slice(i, j); };
  const init = fnBody('init'), tcInit = fnBody('tcInit'), tcCompile = fnBody('tcCompile');
  if (!init || !tcInit || !tcCompile) throw new Error('init / tcInit / tcCompile not found');
  const compiles = /\b(program|programStart|cloudLoSource|surfaceSource)\s*\(|CloudTemporal\.create(Async)?\s*\(/;
  if (compiles.test(tcInit)) throw new Error('tcInit() compiles a temporal program');
  if (/\b(cloudLoSource|surfaceSource|tcCompile)\s*\(/.test(init)) throw new Error('init() builds the temporal programs');
  if (!/COMPLETION_STATUS_KHR/.test(tcCompile) || !/KHR_parallel_shader_compile/.test(tcCompile)) throw new Error('tcCompile does not poll COMPLETION_STATUS_KHR');
  const wants = fnBody('tcWants');
  if (!wants || !/tcCompile\(false\)/.test(wants) || wants.indexOf('tcCompile(false)') < wants.indexOf("!== 'off'")) throw new Error('tcWants must compile only for a temporal mode (never Off)');
});

// (fix round 4) the warm-up: init prepares (compile + warm-up draws) only with a saved temporal setting; mid-session
// the warm-up follows the background compile; each program is drawn once into the real target formats
test('warm-up: only with the init hint (never Off), into the real targets, exported temporalPreparing', () => {
  const fnBody = name => { const i = SRC.indexOf('  function ' + name + '('); if (i < 0) return null; const j = SRC.indexOf('\n  }\n', i); return SRC.slice(i, j); };
  const init = fnBody('init'), warm = fnBody('tcWarm'), wants = fnBody('tcWants');
  if (!init || !warm || !wants) throw new Error('init / tcWarm / tcWants not found');
  const m = init.match(/if \(([^\n]*)\) tcPrepareNow\('init'\)/);
  if (!m || !/initOpts\.temporal !== 'off'/.test(m[1])) throw new Error("init must call tcPrepareNow('init') only when the hint asks for a temporal mode");
  if ((init.match(/tcPrepareNow|tcWarm|tcCompile/g) || []).length !== 1) throw new Error('init prepares the temporal clouds outside the hint');
  for (const k of ['ctx.loFbo', 'ctx.resolve(', 'tcBindDummies(tc.lo', 'tcBindDummies(tc.surf', 'bindFramebuffer(gl.FRAMEBUFFER, null)', 'gl.finish()'])
    if (!warm.includes(k)) throw new Error('tcWarm lacks ' + k);
  if (!/tcWarm\('session'\)/.test(wants)) throw new Error('tcWants does not warm up after a mid-session compile');
  if (!/\btemporalPreparing\b/.test(SRC.slice(SRC.lastIndexOf('  return { init')))) throw new Error('Render.temporalPreparing not exported');
});

let r8 = null, r8err = null;
try { r8 = T.loadRender(T.ROOT, sourceFns(SRC)); } catch (e) { r8err = e; }

test('render.js evaluates without CloudTemporal / CloudMotion (fallback when the modules are absent)', () => {
  if (r8err) throw r8err;
  if (!r8.Render || typeof r8.Render.frame !== 'function') throw new Error('window.Render.frame missing');
});

test('Off and temporal marches share the same model sampling, erosion, steps and optical depth', () => {
  if (r8err) throw r8err;
  const a = r8.fns.cloudSource(), b = r8.fns.cloudLoSource();
  for (const [start, stop] of [['float cellAt(', 'float sig(vec2 s)'],
                              ['for (int i = 0; i < 2400;', 'float al = 1.0 - exp(-sg * ds);']]) {
    const section = src => {
      const i = src.indexOf(start), j = src.indexOf(stop, i);
      if (i < 0 || j <= i) throw new Error('missing shader section ' + start);
      return src.slice(i, j + stop.length);
    };
    if (section(a) !== section(b)) throw new Error('march mismatch at ' + start);
  }
  if (/\btSeed\b|\btJit\b|\bjitM\b/.test(a) || !b.includes('fract(phase + tSeed)'))
    throw new Error('temporal jitter must be exclusive to the low resolution pass');
});

test('the split programs get every light the cloud pass has (a guard on a uniform a program lost skips its upload)', () => {
  if (r8err) throw r8err;
  const uses = (src, n) => (T.stripComments(src).match(new RegExp('\\b' + n + '\\b', 'g')) || []).length > 1;   // (declared, and read)
  const guards = [...SRC.matchAll(/if \(\(?((?:u\.pw\w+(?: \|\| )?)+)\)? && \(pw\.n/g)].map(m => m[1].match(/pw\w+/g));
  if (guards.length !== 1) throw new Error('power flash upload not found');
  for (const f of ['cloudSource', 'cloudLoSource', 'surfaceSource'])
    if (uses(r8.fns[f](), 'pwM') && !guards[0].some(n => uses(r8.fns[f](), n))) throw new Error(f + ' reads pwM, but its upload waits for ' + guards[0]);
  if (!/\|\| pwM > 0/.test(r8.fns.cloudLoSource())) throw new Error('the power flashes are not reactive');
});

test('a lightning flash is taken as it is now by all the cloud: else the horizon showed as a line through the storm', () => {
  // the resolve: whole from 0.9, and not for one side of the horizon alone
  const res = T.stripComments(fs.readFileSync(path.join(T.CHASE, 'cloudtemporal.js'), 'utf8'));
  if (!/if \(ok\) a = max\(a, smoothstep\(0\.6, 0\.9, uReactGlobal\)\);/.test(res)) throw new Error('the resolve does not take the light whole on both sides');
  // the signal, as render.js works it out: a slow fade at night, its last frame, and after it
  const m = T.stripComments(SRC).match(/const lit = [^\n]+\n\s*const flash = [^\n]+/);
  if (!m) throw new Error('flash signal not found');
  const sig = (flashK, was, expo) => new Function('seen', 'flashK', 'tc', 'pw', m[0] + '; return flash;')(4 * Math.max(1, expo), flashK, { flashK: was, pwN: 0 }, { n: 0 });
  for (const expo of [1, 2, 8]) {
    for (let k = 0.12; k > 0.0001; k -= 0.008) if (4 * expo * k > 0.02 && sig(k, k + 0.008, expo) < 0.9) throw new Error(`fading at ${k.toFixed(3)}, exposure ${expo}: ${sig(k, k + 0.008, expo)}`);
    if (sig(0, 0.008, expo) < 0.9) throw new Error('the frame it goes out in, exposure ' + expo);
    if (sig(0, 0, expo) !== 0) throw new Error('without a flash the history must be kept');
  }
});

test('the far ground goes by a sample on its own row: over hills a level guess drew bright dashes along the horizon', () => {
  const res = T.stripComments(fs.readFileSync(path.join(T.CHASE, 'cloudtemporal.js'), 'utf8'));
  const pick = res.match(/float wr = ([^;]+);\s*wTer \+= wv; if \(wr > bestTer\)/), level = res.match(/if \((bestTer >= 0\.0[^)]*)\) \{\s*vec2 nr/);
  if (!pick || !level) throw new Error('the choice of the ground sample was not found');
  const wr = new Function('wg', 'px', 'fp', 'int', 'return ' + pick[1]), guess = new Function('bestTer', 'return ' + level[1]);
  const own = wr(0.05, { y: 367 }, { y: 367 }, Math.trunc), near = wr(1, { y: 366 }, { y: 367 }, Math.trunc);
  if (!(own > near)) throw new Error('a nearer sample on another row was taken first');
  if (guess(own)) throw new Error('the level guess replaces a distance measured on the row itself');
  if (!guess(near) || guess(-1)) throw new Error('the level guess is for samples on other rows alone');
});

test('the low-res march writes one output: with more, Direct3D builds it in the GPU thread at its first draw', () => {
  if (r8err) throw r8err;
  const outs = r8.fns.cloudLoSource().match(/\bout\s+(?:highp\s+)?u?vec4\s+\w+/g) || [];
  if (outs.length !== 1 || !/uvec4 fragLo/.test(outs[0])) throw new Error(outs.join(', '));
});

test('a low-res ray that ends on something ends where the surface pass meets it', () => {
  if (r8err) throw r8err;
  const b = r8.fns.cloudLoSource(), at = s => { const i = b.indexOf(s); if (i < 0) throw new Error('missing ' + s); return i; };
  if (!(at('vec3 rdJ = rd;') < at('float tg = rd.z') && at('tg = tt;') < at('if (tg > 1e8) { rd = rdJ;') && at('rd = rdJ;') < at('float tf = min(tx, tg);')))
    throw new Error('order');
  if (r8.fns.cloudSource().includes('rdJ')) throw new Error('in the native pass too');
});

test('Render API: temporalStats / resetTemporal exported and safe before init', () => {
  if (r8err) throw r8err;
  const R = r8.Render, have = ['temporalStats', 'resetTemporal'].filter(k => typeof R[k] === 'function');
  if (!have.length) return skip('Render.temporalStats / resetTemporal not exported yet');
  if (have.length < 2) throw new Error('only ' + have.join() + ' exported');
  R.resetTemporal('test');
  const s = R.temporalStats();
  if (s !== null && s !== undefined && typeof s !== 'object') throw new Error('temporalStats() returned ' + typeof s);
  return 'temporalStats() before init -> ' + JSON.stringify(s);
});

test('render.js evaluates with CloudTemporal + CloudMotion present', () => {
  const ct = T.loadModule('cloudtemporal.js', 'CloudTemporal'), cm = T.loadModule('cloudmotion.js', 'CloudMotion');
  if (!ct.mod || !cm.mod) return skip('modules not available: ' + [ct.err, cm.err].filter(Boolean).join('; '));
  const r = T.loadRender(T.ROOT, [], { CloudTemporal: ct.mod, CloudMotion: cm.mod });
  if (!r.Render || typeof r.Render.frame !== 'function') throw new Error('Render.frame missing');
});

// static GLSL checks of every source builder that runs without a GL context
if (r8 && r8.fns) {
  const cmMod = T.loadModule('cloudmotion.js', 'CloudMotion').mod;
  for (const name of Object.keys(r8.fns)) {
    test(`GLSL static check: render.js ${name}()`, () => {
      const f = r8.fns[name];
      if (typeof f !== 'function') return skip('not a function');
      let src;
      try { src = f(); } catch (e) { return skip('needs arguments / GL: ' + e.message.slice(0, 80)); }
      if (typeof src !== 'string' || !T.looksGLSL(src)) return skip('did not return GLSL');
      // a source that only gets CloudMotion.GLSL spliced in later is checked as a fragment
      const full = /\bvoid\s+main\s*\(/.test(T.stripComments(src));
      const r = T.checkGLSL(src, { full });
      if (r.errors.length) throw new Error(r.errors.slice(0, 8).join('; '));
      return `${src.length} chars, ${r.used} sampler units used (${r.samplers} declared)` + (cmMod && src.includes('cmMotion') ? ', uses cmMotion' : '');
    });
  }
}
done();
