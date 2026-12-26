// (3.4.8) shared helpers for the temporal-cloud node tests: a tiny test runner, browser-module loading (UMD or
// window global), a sandbox that evaluates volume.js + render.js with stubbed DOM/WebGL, and a cheap GLSL static checker.
// Not a test itself (leading underscore).
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const ROOT = path.resolve(__dirname, '..');
const CHASE = path.join(ROOT, 'web', 'js', 'chase');

// ---- runner -----------------------------------------------------------------------------------------------------
function runner(title) {
  const res = { pass: 0, fail: 0, skip: 0, notes: [], failures: [] };
  function test(name, fn) {
    try {
      const r = fn();
      if (r === 'skip' || (r && r.skip)) { res.skip++; console.log('SKIP ' + name + (r.skip ? ' -- ' + r.skip : '')); return; }
      res.pass++; console.log('PASS ' + name + (typeof r === 'string' ? ' -- ' + r : ''));
    } catch (e) {
      res.fail++; res.failures.push(name);
      console.log('FAIL ' + name + '\n     ' + String(e && e.message || e).split('\n').join('\n     '));
    }
  }
  const skip = why => ({ skip: why });
  const note = s => { res.notes.push(s); console.log('NOTE ' + s); };
  function done() {
    console.log(`${title}: ${res.pass} passed, ${res.fail} failed, ${res.skip} skipped`);
    if (res.fail) { console.log('failed: ' + res.failures.join(' | ')); process.exitCode = 1; }
  }
  return { test, skip, note, done, res };
}

// ---- module loading ---------------------------------------------------------------------------------------------
// any(): a callable proxy that answers every property / call / construct with another any() (DOM, WebGL stubs)
function any() {
  const f = function () {};
  return new Proxy(f, {
    get: (t, k) => k === Symbol.toPrimitive ? () => 0 : k === 'then' ? undefined : k === Symbol.iterator ? undefined : any(),
    apply: () => any(), construct: () => any(),
  });
}
function sandbox(extra) {
  const ctx = {
    console, Math, Float32Array, Float64Array, Uint8Array, Uint8ClampedArray, Uint16Array, Int8Array, Int16Array,
    Uint32Array, Int32Array, ArrayBuffer, DataView, Map, Set, WeakMap, WeakSet, Promise, JSON, Date, Symbol, Number,
    Object, Array, String, Error, TypeError, RangeError, isFinite, isNaN, parseFloat, parseInt,
    performance: { now: () => 0 }, document: any(), navigator: any(), localStorage: any(), location: any(),
    addEventListener() {}, removeEventListener() {}, requestAnimationFrame() {}, setTimeout() {}, clearTimeout() {},
    setInterval() {}, clearInterval() {}, fetch: () => new Promise(() => {}), ...extra,
  };
  ctx.window = ctx; ctx.self = ctx; ctx.globalThis = ctx;
  return vm.createContext(ctx);
}
// Loads a browser module that is either UMD (module.exports) or assigns a window global; returns {mod, how, err}
function loadModule(file, globalName) {
  const full = path.join(CHASE, file);
  if (!fs.existsSync(full)) return { mod: null, err: 'missing ' + full };
  let err1 = null;
  try {
    delete require.cache[require.resolve(full)];
    const m = require(full);
    const mod = m && (m[globalName] || (Object.keys(m).length || typeof m === 'function' ? m : null));
    if (mod && Object.keys(mod).length) return { mod, how: 'require' };
  } catch (e) { err1 = e; }
  try {
    const ctx = sandbox({ module: undefined });
    vm.runInContext(fs.readFileSync(full, 'utf8') + `\n;typeof ${globalName}!=='undefined'&&(window.${globalName}=window.${globalName}||${globalName});`, ctx, { filename: file });
    if (ctx[globalName]) return { mod: ctx[globalName], how: 'vm-global' };
    return { mod: null, err: 'no global ' + globalName + (err1 ? '; require: ' + err1.message : '') };
  } catch (e) { return { mod: null, err: (err1 ? 'require: ' + err1.message + '; ' : '') + 'vm: ' + e.message }; }
}

// Evaluates volume.js + render.js of a patch folder in a sandbox, exposing the named private functions of render.js
// (by injecting `window.__fns = {...}` before `function init(canvas) {`). extraGlobals: e.g. CloudTemporal/CloudMotion.
function loadRender(root, names, extraGlobals) {
  const ctx = sandbox(extraGlobals || {});
  vm.runInContext(fs.readFileSync(path.join(root, 'web/js/volume.js'), 'utf8'), ctx, { filename: 'volume.js' });
  let r = fs.readFileSync(path.join(root, 'web/js/chase/render.js'), 'utf8');
  const anchor = '  function init(canvas) {';
  if (!r.includes(anchor)) throw new Error('render.js: anchor "' + anchor.trim() + '" missing');
  const inj = '  window.__fns = {' + names.map(n => `${n}: (typeof ${n} === 'function' ? ${n} : undefined)`).join(', ') + '};\n';
  r = r.replace(anchor, inj + anchor);
  vm.runInContext(r, ctx, { filename: 'render.js' });
  return { ctx, fns: ctx.__fns, Render: ctx.Render };
}

// ---- GLSL static checks -----------------------------------------------------------------------------------------
const TYPES = new Set(('void bool int uint float double vec2 vec3 vec4 ivec2 ivec3 ivec4 uvec2 uvec3 uvec4 bvec2 bvec3 bvec4 ' +
  'mat2 mat3 mat4 mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4 sampler2D sampler3D samplerCube ' +
  'sampler2DShadow samplerCubeShadow sampler2DArray sampler2DArrayShadow isampler2D isampler3D isamplerCube ' +
  'isampler2DArray usampler2D usampler3D usamplerCube usampler2DArray').split(' '));
const KEYWORDS = new Set(('if else for while do return break continue discard switch case default struct uniform in out inout ' +
  'const layout location precision highp mediump lowp flat smooth centroid invariant true false').split(' '));
const BUILTIN_VARS = new Set(('gl_FragCoord gl_Position gl_VertexID gl_InstanceID gl_FragDepth gl_PointCoord gl_FrontFacing ' +
  'gl_PointSize gl_MaxDrawBuffers __LINE__ __FILE__ __VERSION__ GL_ES').split(' '));
function stripComments(s) { return s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ''); }
function tokens(s) { return stripComments(s).match(/#[^\n]*|0[xX][0-9a-fA-F]+[uU]?|[A-Za-z_]\w*|\d+\.?\d*(?:[eE][+-]?\d+)?[uUfF]?|\.\d+(?:[eE][+-]?\d+)?|\S/g) || []; }
// returns {errors[], warnings[], samplers, uniforms, declared:Set, undeclared:Set}
// opts.full: a complete shader (needs #version 300 es and main); opts.fragment: an include (must not carry #version);
// opts.ext: identifiers known to come from the host program; opts.strictPrefix: undeclared names with this prefix are errors
function checkGLSL(src, opts = {}) {
  const errors = [], warnings = [];
  if (typeof src !== 'string' || !src.trim()) return { errors: ['empty / not a string'], warnings, samplers: 0 };
  const clean = stripComments(src);
  const full = opts.full != null ? opts.full : /\bvoid\s+main\s*\(/.test(clean);
  const firstLine = src.replace(/^\s+/, '').split('\n')[0].trim();
  if (full && firstLine !== '#version 300 es') errors.push('full shader without "#version 300 es" as its first line (got "' + firstLine.slice(0, 40) + '")');
  if (!full && /#version/.test(clean)) errors.push('include fragment carries a #version directive');
  if (/#version\s+300\s+es/.test(clean) && !full && opts.fragment) errors.push('#version in an include');
  if (/\bgl_FragColor\b|\btexture2D\s*\(|\btexture3D\s*\(|\bvarying\b|\battribute\b/.test(clean)) errors.push('GLSL ES 1.0 construct in a 300 es shader');
  for (const [o, c] of [['{', '}'], ['(', ')'], ['[', ']']]) {
    let d = 0, bad = false;
    for (const ch of clean) { if (ch === o) d++; else if (ch === c) { d--; if (d < 0) bad = true; } }
    if (d !== 0 || bad) errors.push(`unbalanced ${o}${c} (depth ${d})`);
  }
  const tk = tokens(src);
  const declared = new Set(), uniforms = new Set();
  let samplers = 0;
  const defined = new Set();
  for (const t of tk) if (t[0] === '#') { const m = t.match(/^#\s*define\s+(\w+)(\(([^)]*)\))?/); if (m) { defined.add(m[1]); if (m[3]) m[3].split(',').forEach(a => defined.add(a.trim())); } }
  const structs = new Set();
  for (let i = 0; i < tk.length; i++) if (tk[i] === 'struct' && /^\w+$/.test(tk[i + 1] || '')) structs.add(tk[i + 1]);
  const isType = t => TYPES.has(t) || structs.has(t);
  // declarators: TYPE [ '[' n ']' ] NAME ...  (comma lists at paren depth 0), and function names TYPE NAME '('
  for (let i = 0; i < tk.length; i++) {
    if (!isType(tk[i]) || tk[i - 1] === '.') continue;
    let j = i + 1;
    if (tk[j] === '[') { while (j < tk.length && tk[j] !== ']') j++; j++; }
    if (!/^[A-Za-z_]\w*$/.test(tk[j] || '') || KEYWORDS.has(tk[j])) continue;
    const isUniform = tk.slice(Math.max(0, i - 4), i).includes('uniform');
    const add = (name, arr) => {
      declared.add(name);
      if (isUniform) { uniforms.add(name); if (/sampler/.test(tk[i])) samplers += arr || 1; }
    };
    if (tk[j + 1] === '(') { declared.add(tk[j]); continue; }      // function
    // walk the declarator list
    let depth = 0, expectName = true;
    for (let k = j; k < tk.length; k++) {
      const t = tk[k];
      if (t === '(' || t === '[' || t === '{') depth++;
      else if (t === ')' || t === ']' || t === '}') { depth--; if (depth < 0) break; }
      else if (depth === 0 && (t === ';')) break;
      else if (depth === 0 && t === ',') { expectName = true; continue; }
      if (expectName && depth === 0 && /^[A-Za-z_]\w*$/.test(t)) {
        let arr = 1;
        if (tk[k + 1] === '[' && /^\d+$/.test(tk[k + 2] || '')) arr = +tk[k + 2];
        else if (tk[k + 1] === '[' && defined.has(tk[k + 2])) arr = 4;   // unknown macro size: assume 4
        add(t, arr); expectName = false;
      }
    }
  }
  // undeclared identifiers (not after '.', not called as a function, not types / keywords / builtins / macros)
  const undeclared = new Set();
  const ext = new Set(opts.ext || []);
  for (let i = 0; i < tk.length; i++) {
    const t = tk[i];
    if (!/^[A-Za-z_]\w*$/.test(t) || tk[i - 1] === '.' || tk[i + 1] === '(') continue;
    if (isType(t) || KEYWORDS.has(t) || BUILTIN_VARS.has(t) || declared.has(t) || defined.has(t) || structs.has(t) || ext.has(t)) continue;
    if (/^(sampler|isampler|usampler)\w*$/.test(t)) continue;
    undeclared.add(t);
  }
  const pre = opts.strictPrefix;
  for (const u of undeclared) {
    if (full || (pre && u.startsWith(pre))) errors.push('undeclared identifier "' + u + '"');
    else warnings.push('identifier "' + u + '" expected from the host program');
  }
  // samplers the program really uses (a declared sampler never read is dropped by the GLSL compiler and takes no unit;
  // reads inside functions main never calls are not traced: an over-estimate at worst)
  const count = reachableCounts(tk, isType);
  let used = 0;
  for (let i = 0; i < tk.length; i++) if (/sampler/.test(tk[i]) && tk.slice(Math.max(0, i - 4), i).includes('uniform')) {
    let k = i + 1, arr;
    while (k < tk.length && tk[k] !== ';') { const t = tk[k];
      if (/^[A-Za-z_]\w*$/.test(t) && uniforms.has(t)) { arr = tk[k + 1] === '[' && /^\d+$/.test(tk[k + 2] || '') ? +tk[k + 2] : 1; if (count[t] > 1) used += arr; }
      k++; }
  }
  if (used > (opts.maxSamplers || 16)) errors.push(`${used} sampler units used > ${opts.maxSamplers || 16} (${samplers} declared)`);
  else if (samplers > (opts.maxSamplers || 16)) warnings.push(`${samplers} samplers declared, ${used} used (unused ones are dropped by the compiler)`);
  if (full && /\bout\s+(highp\s+|mediump\s+|lowp\s+)?vec4\b/.test(clean) === false && !/gl_Position/.test(clean)) warnings.push('no out vec4 / gl_Position');
  return { errors, warnings, samplers, used, uniforms, declared, undeclared };
}

// identifier counts over the code reachable from main() (function bodies main calls, transitively) plus all
// top-level declarations; without a main (an include) over everything
function reachableCounts(tk, isType) {
  const fns = {}, top = [];
  for (let i = 0; i < tk.length; i++) {
    // TYPE NAME ( ... ) {  at brace depth 0
    if (isType(tk[i]) && /^[A-Za-z_]\w*$/.test(tk[i + 1] || '') && tk[i + 2] === '(') {
      let k = i + 2, d = 0;
      for (; k < tk.length; k++) { if (tk[k] === '(') d++; else if (tk[k] === ')' && --d === 0) break; }
      if (tk[k + 1] === '{') {
        let e = k + 1; d = 0;
        for (; e < tk.length; e++) { if (tk[e] === '{') d++; else if (tk[e] === '}' && --d === 0) break; }
        (fns[tk[i + 1]] = fns[tk[i + 1]] || []).push(tk.slice(i + 2, e + 1));
        i = e; continue;
      }
    }
    top.push(tk[i]);
  }
  const count = {}, add = list => { for (const t of list) count[t] = (count[t] || 0) + 1; };
  add(top);
  if (!fns.main) { add(tk); return count; }
  const seen = new Set(), queue = ['main'];
  while (queue.length) {
    const n = queue.pop(); if (seen.has(n)) continue; seen.add(n);
    for (const body of fns[n]) { add(body); for (let j = 0; j < body.length; j++) if (fns[body[j]] && body[j + 1] === '(') queue.push(body[j]); }
  }
  return count;
}

// collects every GLSL-looking string in an object (depth 3) and every zero-arg *source*/GLSL function's result
function glslStrings(obj, prefix, seen = new Set(), depth = 0, out = []) {
  if (!obj || depth > 3 || seen.has(obj)) return out;
  seen.add(obj);
  for (const k of Object.keys(obj)) {
    let v; try { v = obj[k]; } catch (e) { continue; }
    const name = prefix + '.' + k;
    if (typeof v === 'string') { if (looksGLSL(v)) out.push({ name, src: v }); }
    else if (typeof v === 'function' && /source|glsl|fs|vs|shader/i.test(k) && v.length === 0) {
      try { const s = v(); if (typeof s === 'string' && looksGLSL(s)) out.push({ name: name + '()', src: s }); } catch (e) { /* needs args */ }
    } else if (v && typeof v === 'object' && !ArrayBuffer.isView(v)) glslStrings(v, name, seen, depth + 1, out);
  }
  return out;
}
const looksGLSL = s => s.length > 60 && /\b(vec[234]|uniform|#version|void\s+main|float\s+\w+\s*[(=;])/.test(s);

module.exports = { ROOT, CHASE, runner, loadModule, loadRender, sandbox, any, checkGLSL, glslStrings, looksGLSL, tokens, stripComments };
