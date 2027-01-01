// GLSL ES 3.00 program (vertex + fragment) -> WGSL, through SPIR-V (glslang) and naga.
// Loose uniforms go into one std140 block; each sampler splits into a texture and a sampler.
// The vertex wrapper maps GL's depth to 0..1, and naga, which takes SPIR-V to have Vulkan's y, negates y: texture row 0 stays
// GL's bottom row (gl_FragCoord and dFdy then keep GL's meaning; front faces flip, and the canvas needs a flipped copy).
import initGlslang from './vendor/glslang.js';
import * as naga from './vendor/naga/index.js';
import { integer, preprocess } from './preprocess.js';

let glslang = null;
/** Both compilers are loaded once; translate() works after this has ended. */
export const ready = (async () => { [glslang] = await Promise.all([initGlslang(), naga.init()]); })();

const OPAQUE = /^[iu]?sampler/;
const DECL = /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?(\w+)\s+([^;{]+);/g;

function declarators(list) {
  return list.split(/,(?![^\[]*\])/).map(d => {
    const m = d.trim().match(/^(\w+)\s*(?:\[\s*([^\]]+?)\s*\])?$/);
    if (!m) throw new Error('uniform declarator: ' + d);
    return { name: m[1], size: m[2] || null };
  });
}

/** GLSL's types: [GL's name, components, kind, columns] */
export const TYPES = { float: ['FLOAT', 1, 'f'], int: ['INT', 1, 'i'], uint: ['UNSIGNED_INT', 1, 'u'], bool: ['BOOL', 1, 'b'] };
for (const n of [2, 3, 4]) Object.assign(TYPES, { ['vec' + n]: ['FLOAT_VEC' + n, n, 'f'], ['ivec' + n]: ['INT_VEC' + n, n, 'i'], ['uvec' + n]: ['UNSIGNED_INT_VEC' + n, n, 'u'],
  ['bvec' + n]: ['BOOL_VEC' + n, n, 'b'], ['mat' + n]: ['FLOAT_MAT' + n, n, 'f', n] });
const up = (x, a) => Math.ceil(x / a) * a;
function sizeOf(u) {                                     // std140: [alignment, size]
  const t = TYPES[u.type]; if (!t) throw new Error(`uniform type ${u.type} (${u.name})`);
  const n = +u.size || 0;
  if (t[3]) return [16, 16 * t[1] * (n || 1)];
  return n ? [16, 16 * n] : [t[1] === 1 ? 4 : t[1] === 2 ? 8 : 16, 4 * t[1]];
}
// WGSL leaves out std140's gaps before and after a struct: floats of these names fill them
const pad = (n, id) => Array.from({ length: n / 4 }, (_, i) => `float glPad${id}_${i};`).join(' ');

/** gives every uniform its place (offset, and stride from one struct of an array to the next); the structs' and the block's text */
function layout(uniforms, structs) {
  const text = new Map(); let off = 0, id = 0;
  for (const [n, fields] of structs) {
    let o = 0;
    for (const f of fields) {
      if (f.type === 'mat2' || (f.size && PAD[f.type])) throw new Error(`${f.type}${f.size ? '[]' : ''} in a struct that is a uniform: ${n}.${f.name}`);
      const [a, s] = sizeOf(f); f.offset = o = up(o, a); o += s;
    }
    fields.bytes = up(o, 16);
    text.set(n, `struct ${n} { ${fields.map(d => `${d.type} ${d.name}${d.size ? `[${d.size}]` : ''};`).join(' ')} ${pad(fields.bytes - o, id++)} };\n`);
  }
  for (const u of uniforms.values()) {
    if (u.type === 'mat2' && u.size) throw new Error('an array of mat2 uniforms: ' + u.name);
    u.fields = structs.get(u.type);
    const [a, s] = u.fields ? [16, u.fields.bytes * (+u.size || 1)] : sizeOf(u), at = up(off, a);
    u.pad = u.fields ? pad(at - off, id++) : ''; u.offset = at; off = at + s; if (u.fields) u.stride = u.fields.bytes;
  }
  return { structs: [...text.values()].join(''), bytes: up(off, 16) };
}

// 16 bytes per element in std140, which WGSL cannot say for scalars and vec2: they are stored as vec4
const PAD = { float: 'x', vec2: 'xy', int: 'x', ivec2: 'xy', uint: 'x', uvec2: 'xy', bool: 'x', bvec2: 'xy' }, WIDE = t => ({ i: 'ivec4', u: 'uvec4' }[t[0]] || (t[0] === 'b' ? 'bvec4' : 'vec4'));

// A size in numbers: a literal, a sum of them, or one with the shader's own const int
function literal(d, src) {
  if (!d.size || /^\d+$/.test(d.size)) return d;
  const text = d.size.replace(/\b[A-Za-z_]\w*/g, n => { const m = src.match(new RegExp(`\\bconst\\s+(?:(?:lowp|mediump|highp)\\s+)?u?int\\s+${n}\\s*=\\s*(\\d+)u?\\s*;`)); if (!m) throw new Error(`array size ${d.name}[${d.size}]`); return m[1]; });
  return { ...d, size: String(integer(text)) };
}

function collect(src, uniforms, samplers, own) {
  const arrays = [];
  const text = src.replace(DECL, (all, type, list) => {
    for (const d of declarators(list).map(d => literal(d, src))) {
      const into = OPAQUE.test(type) ? samplers : uniforms, other = into === samplers ? uniforms : samplers, had = into.get(d.name) || (into === samplers && d.size && into.get(d.name + '_0'));
      if (other.has(d.name) || other.has(d.name + '_0')) throw new Error('uniform differs between stages: ' + d.name);
      if (had?.array) { if (had.type !== type || !into.has(`${d.name}_${d.size - 1}`) || into.has(`${d.name}_${d.size}`)) throw new Error('uniform differs between stages: ' + d.name); }
      else
      if (had && (had.type !== type || had.size !== d.size)) throw new Error('uniform differs between stages: ' + d.name);
      own.add(d.name);
      if (into === samplers && d.size) {
        arrays.push(d.name);
        for (let i = 0; i < +d.size; i++) { into.set(`${d.name}_${i}`, { name: `${d.name}_${i}`, size: null, type, array: d.name, index: i }); own.add(`${d.name}_${i}`); }
      } else into.set(d.name, { ...d, type });
    }
    return all.replace(/[^\n]/g, '');
  });
  if (/\buniform\b/.test(text)) throw new Error('a uniform block, or a uniform declared in another way: ' + text.match(/[^\n]*\buniform\b[^\n]*/)[0].trim().slice(0, 120));
  return arrays.reduce((t, n) => t.replace(new RegExp(`\\b${n}\\s*\\[\\s*(\\w+)\\s*\\]`, 'g'), (all, i) => {
    if (!/^\d+$/.test(i)) throw new Error(`sampler array index: ${n}[${i}]`);
    return `${n}_${i}`;
  }), text);
}

// The sampler a built-in reads is its first argument: only there, as its name may be a variable's elsewhere.
const builtins = (src, samplers) => src.replace(/\b(texture(?:Lod|Grad|Size|Offset|LodOffset|GradOffset|Proj\w*)?|texelFetch(?:Offset)?)(\s*\(\s*)(\w+)(?=\s*[,)])/g,
  (all, f, mid, n) => samplers.has(n) ? `${f}${mid}${samplers.get(n).type}(${n}_t, ${n}_s)` : all);

// The layer is the nearest whole number to the coordinate, where naga's code drops the fraction
function arrayLayers(src, samplers) {
  const names = [...samplers.values()].filter(s => /2DArray/.test(s.type)).map(s => s.name); if (!names.length) return src;
  for (const m of [...src.matchAll(new RegExp(`\\b(texture\\w*|texelFetch\\w*)\\s*\\(\\s*(${names.join('|')})(?=\\s*[,)])`, 'g'))].reverse()) {
    if (!/^texture(Lod|Grad)?$/.test(m[1]) || /Shadow$/.test(samplers.get(m[2]).type)) throw new Error(`${m[1]} of a ${samplers.get(m[2]).type}: ${m[2]}`);
    const from = src.indexOf('(', m.index) + 1, end = close(src, from, '(', ')'), args = splitArgs(src.slice(from, end - 1));
    args[1] = ` glLayer(${args[1]})`;
    src = src.slice(0, from) + args.join(',') + src.slice(end - 1);
  }
  return src;
}

// (naga has no modf with an output parameter)
const MODF = ['float', 'vec2', 'vec3', 'vec4'].map(t => `${t} glModf(${t} x, out ${t} i) { i = trunc(x); return x - i; }`).join(' ') +
  // (a negative base, which rounding makes of 1.0 - 1.0: 0, where WGSL says NaN)
  ['float', 'vec2', 'vec3', 'vec4'].map(t => ` ${t} glPow(${t} x, ${t} y) { return pow(max(x, ${t}(0.0)), y); } ${t} glFlat(${t} x) { return ${t}(0.0); }`).join('') + ' vec3 glLayer(vec3 p) { return vec3(p.xy, max(floor(p.z + 0.5), 0.0)); }\n';

// GLSL ES leaves % of negative numbers open.  ANGLE's Direct3D truncates, as WGSL does; glslang writes the floored one.
function truncatedRemainder(spv) {
  for (let i = 5; i < spv.length; i += spv[i] >>> 16) if ((spv[i] & 0xffff) === 139) spv[i] = (spv[i] & 0xffff0000 | 138) >>> 0;   // OpSMod -> OpSRem
  return spv;
}

function indexInto(src, name, swz) {                   // name[expr] -> name[expr].swz, brackets nested
  let out = '', i = 0;
  const re = new RegExp('\\b' + name + '\\s*\\[', 'g');
  for (let m; (m = re.exec(src));) {
    let k = re.lastIndex, d = 1;
    while (d) { const c = src[k++]; if (c === undefined) throw new Error('unbalanced [ after ' + name); if (c === '[') d++; else if (c === ']') d--; }
    out += src.slice(i, re.lastIndex) + indexInto(src.slice(re.lastIndex, k - 1), name, swz) + '].' + swz;
    i = re.lastIndex = k;
  }
  return out + src.slice(i);
}

// (naga knows no mat2 with std140's gaps between the columns)
const mat2s = (src, n) => src.replace(new RegExp(`(?<![.\\w])${n}\\b`, 'g'), `mat2(${n})`);
// a shadow sampler is an ordinary texture and a comparing sampler
const textureType = t => t.replace('sampler', 'texture').replace('Shadow', ''), samplerType = t => /Shadow$/.test(t) ? 'samplerShadow' : 'sampler';

const close = (src, i, open, shut) => {                // the index after the bracket that closes the one before i
  for (let d = 1; ; i++) { const c = src[i]; if (c === undefined) throw new Error('unbalanced ' + open); if (c === open) d++; else if (c === shut && !--d) return i + 1; }
};
function splitArgs(s) {
  const out = []; let d = 0, a = 0;
  for (let i = 0; i < s.length; i++) { const c = s[i]; if (c === '(' || c === '[') d++; else if (c === ')' || c === ']') d--; else if (c === ',' && !d) { out.push(s.slice(a, i)); a = i + 1; } }
  return [...out, s.slice(a)];
}

// Locals and parameters that hide a uniform, an input or an output get names of their own, as those names are rewritten as text.
function unshadow(src) {
  const names = new Set();
  for (const m of src.matchAll(/\b(?:uniform|in|out)\s+(?:(?:lowp|mediump|highp)\s+)?\w+\s+([^;(){}]+);/g)) for (const d of splitArgs(m[1])) names.add(d.match(/\w+/)?.[0]);
  for (const m of src.matchAll(/[(,]\s*(?:in\s+)?(?:(?:lowp|mediump|highp)\s+)?[iu]?sampler\w+\s+(\w+)\s*(?=[,)])/g)) names.add(m[1]);
  if (!names.size) return src;
  const bodies = [...src.matchAll(/\bstruct\s+(\w+)\s*\{/g)].map(m => [m[1], m.index + m[0].length, close(src, m.index + m[0].length, '{', '}')]);
  const decl = new RegExp(`(?<![.\\w])(?:void|bool|int|uint|float|[biu]?vec[234]|mat[234](?:x[234])?|[iu]?sampler\\w+${bodies.map(b => '|' + b[0]).join('')})(?:\\s*\\[[^\\]]*\\])?\\s+(?=[A-Za-z_])`, 'g');
  const scopes = new Map(), skip = i => i + src.slice(i).search(/\S|$/), word = i => src.slice(i).match(/^\w*/)[0];
  const add = (n, from, to, not) => { if (!names.has(n)) return; if (!scopes.has(n)) scopes.set(n, []); scopes.get(n).push({ from, to, not, id: scopes.get(n).length }); };
  const block = i => { for (let d = 0; i < src.length; i++) if (src[i] === '{') d++; else if (src[i] === '}' && --d < 0) return i; return i; };
  const statement = i => {                              // the end of the statement at i
    for (; i < src.length; i++) { const c = src[i]; if (c === '(') i = close(src, i + 1, '(', ')') - 1; else if (c === '{') return close(src, i + 1, '{', '}'); else if (c === ';') return i + 1; }
    return i;
  };
  let depth = 0, seen = 0, past = 0;
  for (let m; (m = decl.exec(src));) {
    for (; seen < m.index; seen++) if (src[seen] === '{') depth++; else if (src[seen] === '}') depth--;
    if (m.index < past || bodies.some(b => m.index >= b[1] && m.index < b[2])) continue;
    let i = decl.lastIndex, n = word(i), k = skip(i + n.length);
    if (src[k] === '(') {                                  // a function: its parameters last to the end of its body
      const end = close(src, k + 1, '(', ')'), b = skip(end), to = src[b] === '{' ? close(src, b + 1, '{', '}') : end; let at = k + 1;
      for (const p of splitArgs(src.slice(k + 1, end - 1))) { const q = p.match(/(\w+)\s*(?:\[[^\]]*\])?\s*$/); if (q) add(q[1], at + q.index, to); at += p.length + 1; }
      past = end; continue;
    }
    if (!depth) continue;
    const head = src.slice(Math.max(0, m.index - 80), m.index).match(/\b(?:for|while|if)\s*\(\s*(?:(?:const|lowp|mediump|highp)\s+)*$/);
    const to = head ? statement(close(src, src.lastIndexOf('(', m.index) + 1, '(', ')')) : block(m.index);
    for (;;) {
      if (src[k] === '[') k = skip(close(src, k + 1, '[', ']'));
      const from = k;                                   // (the value a name begins with does not see that name yet)
      for (let d = 0; k < src.length; k++) { const c = src[k]; if ('([{'.includes(c)) d++; else if (')]}'.includes(c)) { if (!d--) break; } else if (!d && (c === ',' || c === ';')) break; }
      add(n, i, to, [from, k]);
      if (src[k] !== ',') break;
      i = skip(k + 1); n = word(i); k = skip(i + n.length);
    }
  }
  if (!scopes.size) return src;
  return src.replace(new RegExp(`(?<!\\w|\\.\\s*)(?:${[...scopes.keys()].join('|')})\\b`, 'g'), (n, i) => {
    let best = null;
    for (const s of scopes.get(n)) if (i >= s.from && i < s.to && !(s.not && i >= s.not[0] && i < s.not[1]) && (!best || s.from > best.from)) best = s;
    return best ? `${n}_L${best.id}` : n;
  });
}

// A function's sampler parameter becomes a texture and a sampler, here and in every call.
function samplerParams(src, samplers) {
  const PARAM = /^(\s*)(?:in\s+)?(?:(?:lowp|mediump|highp)\s+)?([iu]?sampler\w+)\s+(\w+)\s*$/;
  const takes = new Map();
  for (const m of src.matchAll(/\b\w+\s+(\w+)\s*\(([^(){};]*)\)\s*[{;]/g))
    splitArgs(m[2]).forEach((a, i) => { if (/2DArray/.test(a)) throw new Error('an array texture as an argument of ' + m[1]); if (PARAM.test(a)) takes.set(m[1], (takes.get(m[1]) || new Set()).add(i)); });
  if (!takes.size) return src;
  const call = new RegExp('\\b(' + [...takes.keys()].join('|') + ')\\s*\\(', 'g');
  const calls = (s, own) => {
    let out = '', i = 0; call.lastIndex = 0;
    for (let m; (m = call.exec(s));) {
      const at = call.lastIndex, end = close(s, at, '(', ')'), idx = takes.get(m[1]);
      const args = splitArgs(s.slice(at, end - 1)).map((a, k) => {
        const n = a.trim();
        return idx.has(k) && (samplers.has(n) || own.has(n)) ? `${n}_t, ${n}_s` : a;
      }).map(a => /_t, \w+_s$/.test(a) ? a : callsIn(a, own));
      out += s.slice(i, at) + args.join(',') + ')';
      i = call.lastIndex = end;
    }
    return out + s.slice(i);
  };
  const callsIn = (a, own) => { const keep = call.lastIndex, r = calls(a, own); call.lastIndex = keep; return r; };
  let out = '', i = 0;
  const def = /\b(\w+\s+\w+\s*)\(([^(){};]*)\)(\s*)([{;])/g;
  for (let m; (m = def.exec(src));) {
    const ps = splitArgs(m[2]), own = new Map();
    const head = ps.map(p => { const q = p.match(PARAM); if (!q) return p; own.set(q[3], q[2]); return `${q[1]}${textureType(q[2])} ${q[3]}_t, ${samplerType(q[2])} ${q[3]}_s`; }).join(',');
    if (!own.size) continue;
    out += calls(src.slice(i, m.index), new Map()) + `${m[1]}(${head})${m[3]}${m[4]}`;
    i = def.lastIndex;
    if (m[4] === '{') {
      const end = close(src, i, '{', '}');
      let body = calls(src.slice(i, end), own);
      for (const [n, t] of own) body = body.replace(new RegExp(`(?<![.\\w])${n}\\b`, 'g'), `${t}(${n}_t, ${n}_s)`);
      out += body; i = def.lastIndex = end;
    }
  }
  return out + calls(src.slice(i), new Map());
}

// WebGL2 on Windows (ANGLE, Direct3D) reads level 0 wherever a loop that can end early reads a texture, and in every function
// called from such a loop: HLSL has no derivatives there, and dFdx, dFdy and fwidth are 0.  WGSL takes them, and then shows blurrier
// levels; so the same rule here.
const NOT_CALLS = new Set(['if', 'for', 'while', 'switch', 'return']);
function levelZero(src) {
  const defs = [];
  for (const m of src.matchAll(/\b\w+\s+(\w+)\s*\([^(){};]*\)\s*([{;])/g)) {
    if (NOT_CALLS.has(m[1]) || /^(?:else|return)\b/.test(m[0])) continue;
    const at = m.index + m[0].length;
    defs.push({ name: m[1], from: m.index, body: at, to: m[2] === '{' ? close(src, at, '{', '}') : at });
  }
  const names = new Set(defs.map(d => d.name)), called = text => [...text.matchAll(/\b(\w+)\s*\(/g)].map(m => m[1]).filter(n => names.has(n));
  const reads = new Set(defs.filter(d => /\b(?:texture(?:Offset)?|dFdx|dFdy|fwidth)\s*\(/.test(src.slice(d.body, d.to))).map(d => d.name));
  for (let n = -1; n !== reads.size;) { n = reads.size; for (const d of defs) if (called(src.slice(d.body, d.to)).some(c => reads.has(c))) reads.add(d.name); }
  if (!reads.size) return src;
  // the index after the statement that starts at i
  const after = i => {
    i += src.slice(i).match(/^\s*/)[0].length;
    if (src[i] === '{') return close(src, i + 1, '{', '}');
    const k = src.slice(i).match(/^(if|for|while|switch|do)\b\s*(\()?/);
    if (!k) { for (let d = 0; ; i++) { const c = src[i]; if (c === undefined) throw new Error('unfinished statement'); if ('([{'.includes(c)) d++; else if (')]}'.includes(c)) d--; else if (c === ';' && !d) return i + 1; } }
    if (k[1] === 'do') return src.indexOf(';', close(src, src.indexOf('(', after(i + 2)) + 1, '(', ')')) + 1;
    i = after(close(src, i + k[0].length, '(', ')'));
    const e = k[1] === 'if' && src.slice(i).match(/^\s*else\b/);
    return e ? after(i + e[0].length) : i;
  };
  const loops = [...src.matchAll(/\b(?:for|while|do)\b/g)].map(m => ({ from: m.index, to: after(m.index) }));
  const early = loops.filter(l => {
    let t = src.slice(l.from, l.to);
    if (/\b(?:return|discard)\b/.test(t)) return true;
    for (const q of loops) if (q.from > l.from && q.to <= l.to) t = t.slice(0, q.from - l.from) + ' '.repeat(q.to - q.from) + t.slice(q.to - l.from);
    return /\bcontinue\b/.test(t) || /\bbreak\b/.test(noSwitch(t));
  });
  function noSwitch(t) {                                 // (a switch's own breaks end no loop)
    for (let m; (m = t.match(/\bswitch\s*\(/));) { const b = t.indexOf('{', close(t, m.index + m[0].length, '(', ')')); t = t.slice(0, m.index) + t.slice(close(t, b + 1, '{', '}')); }
    return t;
  }
  const copies = new Set();
  const zero = text => {
    let out = '', i = 0;
    for (const m of text.matchAll(/\b(\w+)\s*\(/g)) {
      if (m.index < i) continue;
      const at = m.index + m[0].length, tex = m[1] === 'texture' || m[1] === 'textureOffset', slope = m[1] === 'dFdx' || m[1] === 'dFdy' || m[1] === 'fwidth';
      if (!tex && !slope && !reads.has(m[1])) continue;
      const end = close(text, at, '(', ')'), args = splitArgs(text.slice(at, end - 1)).map(zero);
      if (tex) { args.splice(2, 0, '0.0'); if (args.length > (m[1] === 'texture' ? 3 : 4)) throw new Error('a texture read with a bias in a loop that ends early'); } else if (!slope) copies.add(m[1]);
      out += text.slice(i, m.index) + (tex ? m[1].replace('texture', 'textureLod') : slope ? 'glFlat' : m[1] + '_l0') + '(' + args.join(',') + ')';
      i = end;
    }
    return out + text.slice(i);
  };
  const body = (from, to) => {                          // the outermost such loops between from and to rewritten
    let out = '', i = from;
    for (const l of early) if (l.from >= i && l.to <= to) { out += src.slice(i, l.from) + zero(src.slice(l.from, l.to)); i = l.to; }
    return out + src.slice(i, to);
  };
  const plain = defs.map(d => body(d.from, d.to)), spare = defs.map(d => reads.has(d.name) ? () => src.slice(d.from, d.body).replace(new RegExp(`\\b${d.name}(?=\\s*\\()`), d.name + '_l0') + zero(src.slice(d.body, d.to)) : null);
  const made = new Map();
  for (let n = -1; n !== made.size;) { n = made.size; defs.forEach((d, k) => { if (copies.has(d.name) && !made.has(k)) made.set(k, spare[k]()); }); }
  let out = '', i = 0;
  defs.forEach((d, k) => { out += src.slice(i, d.from) + plain[k] + (made.has(k) ? '\n' + made.get(k) : ''); i = d.to; });
  return out + src.slice(i);
}

function interfaces(src, stage, varyings) {
  let nOut = 0, nIn = 0;
  const attributes = [], before = [], after = [];
  const text = src.replace(/(?<![\w.])(layout\s*\(\s*location\s*=\s*(\d+)\s*\)\s*)?((?:(?:flat|smooth|centroid)\s+)*)\b(in|out)\s+(?:(?:lowp|mediump|highp)\s+)?(\w+)\s+([^;(){}]+);/g,
    (all, lay, loc, how, dir, type, list) => declarators(list).map(d => literal(d, src)).map(d => {
      const interp = /flat/.test(how) ? 'flat ' : ''; let at;
      const isVarying = (stage === 'vertex') === (dir === 'out');
      if (isVarying) {
        if (!varyings.has(d.name)) varyings.set(d.name, { at: varyings.next, type, size: +(d.size || 0), interp });
        const v = varyings.get(d.name);
        if (v.at === varyings.next) varyings.next += +(type.match(/^mat(\d)/) || [0, d.size || 1])[1];
        if (v.type !== type || v.size !== +(d.size || 0) || v.interp !== interp) throw new Error('varying differs between stages: ' + d.name);
        if (/centroid/.test(how)) v.centroid = true;
        if (stage === 'vertex') v.written = true;
        at = v.at;
      } else if (dir === 'in') { at = lay ? +loc : nIn; nIn = at + +(type.match(/^mat(\d)/) || [0, 1])[1]; attributes.push({ name: d.name, type, location: at }); }
      else { at = lay ? +loc : nOut; nOut = at + +(d.size || 1); }
      const cols = +(type.match(/^mat(\d)$/) || [0, 0])[1], n = cols || +(d.size || 0);
      if (/^mat\dx/.test(type) || (d.size && (cols || !/^\d+$/.test(d.size)))) throw new Error(`${dir} ${type} ${d.name}`);
      if (n) {
        for (let i = 0; i < n; i++) (dir === 'in' ? before : after).push(dir === 'in' ? `${d.name}[${i}] = ${d.name}_c${i};` : `${d.name}_c${i} = ${d.name}[${i}];`);
        return `${type} ${d.name}${d.size ? `[${d.size}]` : ''};` + Array.from({ length: n }, (_, i) =>
          ` layout(location = ${at + i}) ${interp}${dir} ${cols ? 'vec' + cols : type} ${d.name}_c${i};`).join('');
      }
      return `layout(location = ${at}) ${interp}${dir} ${type} ${d.name}${d.size ? `[${d.size}]` : ''};`;
    }).join(' '));
  return { text, attributes, before: before.join(' '), after: after.join(' ') };
}

export function translate(vs, fs) {
  vs = preprocess(vs); fs = preprocess(fs);
  const uniforms = new Map(), samplers = new Map(), varyings = new Map();
  varyings.next = 0;
  const prep = s => unshadow(s.replace(/\bmodf(?=\s*\()/g, 'glModf').replace(/\bconst\b[^;{}]*;|\bpow(?=\s*\()/g, t => t === 'pow' ? 'glPow' : t));
  if (/\bgl_PointCoord\b/.test(fs)) throw new Error('gl_PointCoord');
  const ownV = new Set(), ownF = new Set();
  // structs a uniform has go before the block, in both stages
  const structs = new Map(), hoist = text => text.replace(/\bstruct\s+(\w+)\s*\{([^}]*)\}\s*;/g, (all, n, body) => {
    if (![vs, fs].some(t => new RegExp(`\\buniform\\s+(?:(?:lowp|mediump|highp)\\s+)?${n}\\b`).test(t))) return all;
    const fields = [...body.matchAll(/(?:(?:lowp|mediump|highp)\s+)?(\w+)\s+([^;]+);/g)].flatMap(m => declarators(m[2]).map(d => ({ ...literal(d, text), type: m[1] })));
    const had = structs.get(n);
    if (had && JSON.stringify(had) !== JSON.stringify(fields)) throw new Error('struct differs between stages: ' + n);
    structs.set(n, fields);
    return '';
  });
  vs = hoist(prep(vs)); fs = hoist(prep(fs));
  let V = collect(vs, uniforms, samplers, ownV), F = collect(fs, uniforms, samplers, ownF);
  for (const [n, u] of uniforms) if (u.size && PAD[u.type]) { if (ownV.has(n)) V = indexInto(V, n, PAD[u.type]); if (ownF.has(n)) F = indexInto(F, n, PAD[u.type]); }
  for (const [n, u] of uniforms) if (u.type === 'mat2') { if (ownV.has(n)) V = mat2s(V, n); if (ownF.has(n)) F = mat2s(F, n); }
  const read = s => builtins(arrayLayers(samplerParams(s, samplers), samplers), samplers);
  V = read(V); F = levelZero(read(F));
  const iv = interfaces(V, 'vertex', varyings), ff = interfaces(F, 'fragment', varyings);
  const place = layout(uniforms, structs);
  let b = 1;
  // both stages have the whole block, and only their own names in it: the other stage's may be variables here
  const block = own => uniforms.size ? 'layout(std140, set = 0, binding = 0) uniform GLU {\n' + [...uniforms.values()].map(u =>
    `  ${u.pad}${u.size && PAD[u.type] ? WIDE(u.type) : u.type === 'mat2' ? 'mat2x4' : u.type} ${own.has(u.name) ? '' : 'glu_'}${u.name}${u.size ? `[${u.size}]` : ''};`).join('\n') + '\n};\n' : '';
  for (const s of samplers.values()) { s.texture = b++; s.sampler = b++; }
  const texs = own => [...samplers.values()].filter(s => own.has(s.name)).map(s => `layout(set = 0, binding = ${s.texture}) uniform ${textureType(s.type)} ${s.name}_t;\n` +
      `layout(set = 0, binding = ${s.sampler}) uniform ${samplerType(s.type)} ${s.name}_s;\n`).join('');
  const head = own => '#version 450\n' + place.structs + block(own) + texs(own) + MODF;
  const main = /\bvoid\s+main\s*\(\s*(void)?\s*\)/;
  // a varying the vertex shader never sets is 0, and one it lacks is added, if it is never read: WebGPU wants the stages to match
  let extra = '', zero = '';
  for (const [n, v] of varyings) {
    const cols = +(v.type.match(/^mat(\d)$/) || [0, 0])[1], k = cols || v.size;
    if (v.written) zero += v.size ? Array.from({ length: v.size }, (_, i) => `${n}[${i}] = ${v.type}(0);`).join(' ') : `${n} = ${v.type}(0); `;
    else {
      if (F.match(new RegExp(`(?<!\\w|\\.\\s*)${n}\\b`, 'g')).length > 1) throw new Error('the vertex shader has no output for ' + n);
      const flat = v.interp, t = cols ? 'vec' + cols : v.type;
      for (let i = 0; i < (k || 1); i++) { extra += `layout(location = ${v.at + i}) ${flat}out ${t} glv_${n}_${i};\n`; zero += `glv_${n}_${i} = ${t}(0); `; }
    }
  }
  const points = /\bgl_PointSize\b/.test(iv.text);            // (WebGPU's points are one pixel)
  const VV = head(ownV) + extra + (points ? 'float glPointSize;\n' : '') + iv.text.replace(/\bgl_PointSize\b/g, 'glPointSize').replace(/\bgl_VertexID\b/g, 'gl_VertexIndex').replace(/\bgl_InstanceID\b/g, 'gl_InstanceIndex').replace(main, 'void glMain()') +
    `\nvoid main() { ${zero}${iv.before} glMain(); ${iv.after} ` + 'gl_Position.z = 0.5 * (gl_Position.z + gl_Position.w); }\n';
  const FF = head(ownF) + (ff.before || ff.after ? ff.text.replace(main, 'void glMain()') + `\nvoid main() { ${ff.before} glMain(); ${ff.after} }\n` : ff.text);
  const out = {};
  for (const [stage, src] of [['vertex', VV], ['fragment', FF]]) {
    let spv;
    const said = [], w = console.warn, l = console.log, e = console.error;
    console.warn = console.log = console.error = (...a) => said.push(a.join(' '));
    try { spv = glslang.compileGLSL(src, stage, false); }
    catch (x) { const err = new Error(`${stage}: glslang: ${x.message}\n${said.join('\n').slice(0, 1500)}`); err.glsl = src; throw err; }
    finally { Object.assign(console, { warn: w, log: l, error: e }); }
    try { out[stage] = (stage === 'fragment' ? 'diagnostic(off, derivative_uniformity);\n' : '') + naga.translate({ from: 'spirv', source: truncatedRemainder(spv), to: 'wgsl' }); }
    catch (x) { const err = new Error(`${stage}: naga ${x.kind}: ${(x.formatted || x.message).slice(0, 1500)}`); err.glsl = src; throw err; }
  }
  // (naga drops centroid)
  const centroid = [...varyings.values()].filter(v => v.centroid && !v.interp).flatMap(v => Array.from({ length: +(v.type.match(/^mat(\d)/) || [0, v.size || 1])[1] }, (_, i) => v.at + i));
  if (centroid.length) for (const [stage, part] of [['vertex', /struct VertexOutput \{[^}]*\}/], ['fragment', /fn main\([\s\S]*?\)\s*(?=->|\{)/]])
    out[stage] = out[stage].replace(part, t => t.replace(/@location\((\d+)\)(?! @interpolate)/g, (all, n) => centroid.includes(+n) ? `${all} @interpolate(perspective, centroid)` : all));
  const flat = [...varyings.values()].some(v => v.written && v.interp);
  return { ...out, uniforms: [...uniforms.values()], bytes: place.bytes, samplers: [...samplers.values()], attributes: iv.attributes, points, flat };
}
