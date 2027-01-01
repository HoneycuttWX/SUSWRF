// A linked program: its WGSL, what of it is really used, the layout of its uniform block and its places (locations).
import { translate, TYPES } from './translate.js';
import { GL, unsupported } from './formats.js';

/** the functions main() reaches, as text, and the module's variables with their bindings */
function reach(wgsl) {
  const fns = new Map(), re = /^fn (\w+)\(/gm, marks = [];
  for (let m; (m = re.exec(wgsl));) marks.push([m[1], m.index]);
  marks.forEach(([n, i], k) => fns.set(n, wgsl.slice(i, k + 1 < marks.length ? marks[k + 1][1] : wgsl.length)));
  const seen = new Set(['main']), todo = ['main']; let text = '';
  while (todo.length) {
    const body = fns.get(todo.pop()); text += body;
    for (const [w] of body.matchAll(/\b[A-Za-z_]\w*(?=\()/g)) if (fns.has(w) && !seen.has(w)) { seen.add(w); todo.push(w); }
  }
  const words = new Set(text.match(/\b[A-Za-z_]\w*/g)), bound = new Map();
  for (const [, n, name] of wgsl.matchAll(/@group\(0\) @binding\((\d+)\)\s*var(?:<uniform>)? (\w+)/g)) if (words.has(name)) bound.set(+n, name);
  let members = new Set();
  if (bound.has(0)) {
    const used = new Set([...text.matchAll(new RegExp(`\\b${bound.get(0)}\\.(\\w+)`, 'g'))].map(m => m[1]));
    const fields = [...wgsl.match(/struct GLU \{([^}]*)\}/)[1].matchAll(/^\s*(?:@\w+\([^)]*\)\s*)*(\w+):/gm)].map(m => m[1]).filter(n => !/^glPad/.test(n));
    members = new Set(fields.map((f, i) => used.has(f) ? i : -1));
  }
  return { bound, members, head: fns.get('main').match(/^fn main\(([\s\S]*?)\)\s*(?:->\s*([^{]*))?\{/) };
}

const SAMPLERS = {
  sampler2D: ['SAMPLER_2D', 'TEXTURE_2D', '2d'], sampler3D: ['SAMPLER_3D', 'TEXTURE_3D', '3d'], samplerCube: ['SAMPLER_CUBE', 'TEXTURE_CUBE_MAP', 'cube'], sampler2DArray: ['SAMPLER_2D_ARRAY', 'TEXTURE_2D_ARRAY', '2d-array'],
  sampler2DShadow: ['SAMPLER_2D_SHADOW', 'TEXTURE_2D', '2d'], samplerCubeShadow: ['SAMPLER_CUBE_SHADOW', 'TEXTURE_CUBE_MAP', 'cube'], sampler2DArrayShadow: ['SAMPLER_2D_ARRAY_SHADOW', 'TEXTURE_2D_ARRAY', '2d-array'] };
for (const p of ['i', 'u']) for (const [s, n] of [['2D', '2D'], ['3D', '3D'], ['Cube', 'CUBE'], ['2DArray', '2D_ARRAY']])
  SAMPLERS[p + 'sampler' + s] = [(p === 'i' ? '' : 'UNSIGNED_') + 'INT_SAMPLER_' + n, SAMPLERS['sampler' + s][1], SAMPLERS['sampler' + s][2]];

/** the places WGSL itself gives the members of the uniform block: a Map of name to byte, structs' members as 'S.name' */
function places(wgsl) {
  const up = (x, a) => Math.ceil(x / a) * a, structs = new Map(), out = new Map();
  const size = t => {                                   // [alignment, size]
    let m;
    if (/^(f32|i32|u32)$/.test(t)) return [4, 4];
    if ((m = t.match(/^vec(\d)<\w+>$/))) return m[1] === '2' ? [8, 8] : [16, 4 * m[1]];
    if ((m = t.match(/^mat(\d)x(\d)<f32>$/))) return m[2] === '2' ? [8, 8 * m[1]] : [16, 16 * m[1]];
    if ((m = t.match(/^array<(.*), (\d+)>$/))) { const [a, s] = size(m[1]); return [a, up(s, a) * m[2]]; }
    return structs.get(t) || unsupported('uniform of WGSL type ' + t);
  };
  for (const [, n, body] of wgsl.matchAll(/^struct (\w+) \{([^}]*)\}/gm)) {
    if (/@/.test(body)) continue;                       // (an interface)
    let o = 0, most = 4;
    try { for (const [, f, t] of body.matchAll(/(\w+): (.+?),?\s*$/gm)) { const [a, s] = size(t); o = up(o, a); out.set(n === 'GLU' ? f : `${n}.${f}`, o); o += s; most = Math.max(most, a); } } catch (e) { if (n === 'GLU') throw e; continue; }
    structs.set(n, [most, up(o, most)]); out.set(`${n}.`, up(o, most));
  }
  return out;
}

const made = new Map();                                 // (the same two sources linked again, by another view or page part)
function build(vs, fs) {
  const key = vs + '\0' + fs; let r = made.get(key);
  if (r) return r;
  const t = translate(vs, fs), V = reach(t.vertex), P = reach(t.fragment);
  r = { vertex: t.vertex, fragment: t.fragment, flat: t.flat, points: t.points && !/gl_PointSize\s*=\s*1\.0*\s*;/.test(vs), size: 0, info: [], attribs: [], samplers: [], places: new Map(), outs: [], depthOut: /@builtin\(frag_depth\)/.test(t.fragment) };
  // uniforms
  const leaf = (name, type, size, at, active) => {
    const d = TYPES[type], x = { name, type: GL[d[0]], n: d[1], base: d[2], cols: d[3] || 0, size: size || 1, at: at / 4, stride: d[3] ? 4 * d[3] : 4 };
    if (!active) return;
    r.info.push({ name: size ? name + '[0]' : name, size: x.size, type: x.type });
    for (let i = 0; i < x.size; i++) r.places.set(size ? `${name}[${i}]` : name, { u: x, i });
    if (size) r.places.set(name, { u: x, i: 0 });
  };
  t.uniforms.forEach((u, k) => {
    const active = V.members.has(k) || P.members.has(k);
    if (!u.fields) return leaf(u.name, u.type, +u.size || 0, u.offset, active);
    for (let i = 0; i < (+u.size || 1); i++) for (const f of u.fields) leaf(`${u.name}${u.size ? `[${i}]` : ''}.${f.name}`, f.type, +f.size || 0, u.offset + i * u.stride + f.offset, active);
  });
  r.size = t.bytes;
  // what is written there has to be what the shader reads
  for (const [stage, side] of [[t.vertex, V], [t.fragment, P]]) {
    if (!side.bound.has(0)) continue;
    const at = places(stage), names = [...at.keys()].filter(n => !/\.|^glPad/.test(n)), types = new Map([...stage.match(/struct GLU \{([^}]*)\}/)[1].matchAll(/(\w+): (?:array<)?(\w+)/g)].map(m => [m[1], m[2]]));
    t.uniforms.forEach((u, k) => {
      const n = names[k], S = types.get(n); let wrong = at.get(n) !== u.offset;
      if (u.fields) { const inside = [...at.keys()].filter(x => x.startsWith(S + '.') && !/\.(glPad|$)/.test(x)); wrong ||= at.get(S + '.') !== u.stride || u.fields.some((f, i) => at.get(inside[i]) !== f.offset); }
      if (wrong) throw new Error(`the uniform ${u.name} has another place in WGSL`);
    });
  }
  const stages = b => (V.bound.has(b) ? GPUShaderStage.VERTEX : 0) | (P.bound.has(b) ? GPUShaderStage.FRAGMENT : 0);
  r.block = r.size ? stages(0) : 0;
  // samplers, in the order of their declaration; an array's are one entry for GL
  const arrays = new Map();
  for (const s of t.samplers) {
    const stage = stages(s.texture) | stages(s.sampler); if (!stage) continue;
    const d = SAMPLERS[s.type] || unsupported('sampler type ' + s.type), i = r.samplers.push({ name: s.name, type: s.type, target: GL[d[1]], dim: d[2], kind: /Shadow$/.test(s.type) ? 'depth' : s.type[0] === 'i' ? 'sint' : s.type[0] === 'u' ? 'uint' : 'float',
      stage, texture: s.texture, sampler: s.sampler }) - 1;
    if (!s.array) { r.info.push({ name: s.name, size: 1, type: GL[d[0]] }); r.places.set(s.name, { sampler: [i] }); continue; }
    let a = arrays.get(s.array);
    if (!a) { arrays.set(s.array, a = { info: { name: s.array + '[0]', size: 0, type: GL[d[0]] }, list: [] }); r.info.push(a.info); }
    a.info.size = s.index + 1; a.list[s.index] = i;
  }
  for (const [n, a] of arrays) { a.list.forEach((x, k) => r.places.set(`${n}[${k}]`, { sampler: a.list.slice(k) })); r.places.set(n, { sampler: a.list }); }
  // attributes that main() takes
  const ins = new Set([...V.head[1].matchAll(/@location\((\d+)\)/g)].map(m => +m[1]));
  for (const a of t.attributes) { const d = TYPES[a.type], cols = d[3] || 1; if (Array.from({ length: cols }, (_, i) => a.location + i).some(l => ins.has(l))) r.attribs.push({ name: a.name, type: GL[d[0]], base: d[2], n: d[1], cols, at: a.location, location: a.location }); }
  // the colour outputs: location -> channels
  const o = t.fragment.match(/struct FragmentOutput \{([^}]*)\}/), ret = o ? o[1] : P.head[2] || '';
  for (const m of ret.matchAll(/@location\((\d+)\)\s*(?:\w+:\s*)?(?:vec(\d)<)?/g)) r.outs[+m[1]] = +(m[2] || 1);
  made.set(key, r);
  return r;
}

/** a built program's own modules and state on one device (a page can have two contexts) */
const owned = new WeakMap();
function on(device, r) {
  let m = owned.get(device); if (!m) owned.set(device, m = new Map());
  let b = m.get(r); if (!b) m.set(r, b = Object.create(r));
  return b;
}
/** a number for a program's text, to find its pipelines in pipelines.json by */
function hash(text) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

let serial = 0;
export class Program {
  constructor() { this.shaders = []; this.binds = new Map(); this.linked = false; this.log = ''; this.done = true; this.id = 0; }
  /** warm(this): a promise of the pipelines made ahead; this.warm is true once they are there */
  link(device, onError, warm = null) {
    this.linked = false; this.log = ''; this.id = ++serial; this.pipes = new Map(); this.groups = new Map(); this.bg = null; this.at = null;
    const src = t => this.shaders.find(s => s.$.type === t)?.$.source;
    try {
      const b = this.b = on(device, build(src(GL.VERTEX_SHADER) ?? '', src(GL.FRAGMENT_SHADER) ?? ''));
      // (the places the page asked for; the others take what is free)
      const taken = new Set(), width = a => Array.from({ length: a.cols }, (_, i) => i);
      this.attribs = b.attribs.map(a => ({ ...a }));
      if (this.binds.size) {
        for (const a of this.attribs) if (this.binds.has(a.name)) { a.location = this.binds.get(a.name); a.fixed = true; width(a).forEach(i => taken.add(a.location + i)); }
        for (const a of this.attribs) if (!a.fixed) { let l = 0; while (width(a).some(i => taken.has(l + i))) l++; a.location = l; width(a).forEach(i => taken.add(l + i)); }
      }
      this.values = new ArrayBuffer(b.size); this.f = new Float32Array(this.values); this.i = new Int32Array(this.values); this.u = new Uint32Array(this.values);
      this.units = new Int32Array(b.samplers.length); this.dirty = true;
      if (!b.modules) {
        b.modules = [['vertex', b.vertex], ['fragment', b.fragment]].map(([label, code]) => device.createShaderModule({ label, code }));
        b.ready = false; b.errors = '';
        b.wait = Promise.all(b.modules.map(m => m.getCompilationInfo())).then(l => {
          b.errors = l.flatMap(x => x.messages).filter(m => m.type === 'error').map(m => `${m.lineNum}: ${m.message}`).join('\n'); b.ready = true;
          if (b.errors) onError('WGSL refused: ' + b.errors);
        }, e => { b.ready = true; b.errors = String(e); });
      }
      this.linked = true; this.warm = !warm; const id = this.id;
      if (warm) { b.hash ??= hash(b.vertex + b.fragment); warm(this).then(() => { if (this.id === id) this.warm = true; }); }
    } catch (e) { this.log = String(e.message || e); this.shaders.forEach(s => { s.$.log = this.log.startsWith(s.$.type === GL.VERTEX_SHADER ? 'vertex' : 'fragment') ? this.log : ''; }); }
  }
  get ok() { return this.linked && !this.b.errors; }
  /** writes a uniform: kind f, i or u; n components; cols > 0 for a matrix.  False: GL's INVALID_OPERATION */
  set(loc, kind, n, v, cols, transpose, from = 0, count = 0) {
    const len = (count || v.length - from), each = n * (cols || 1);
    if (loc.sampler) {
      if (kind !== 'i' || n !== 1) return false;
      for (let k = 0; k < len && k < loc.sampler.length; k++) if (this.units[loc.sampler[k]] !== v[from + k]) { this.units[loc.sampler[k]] = v[from + k]; this.bg = null; }
      return true;
    }
    const u = loc.u;
    if (u.n !== n || u.cols !== (cols || 0) || (u.base !== kind && u.base !== 'b') || len % each) return false;
    const m = Math.min(len / each, u.size - loc.i), to = u.base === 'f' ? this.f : u.base === 'i' ? this.i : this.u;
    for (let k = 0; k < m; k++) {
      const o = u.at + (loc.i + k) * u.stride, s = from + k * each;
      if (cols) for (let c = 0; c < cols; c++) for (let r = 0; r < n; r++) to[o + 4 * c + r] = v[s + (transpose ? r * cols + c : c * n + r)];
      else for (let c = 0; c < n; c++) to[o + c] = u.base === 'b' ? +!!v[s + c] : v[s + c];
    }
    this.dirty = true;
    return true;
  }
  value(loc) {
    if (loc.sampler) return this.units[loc.sampler[0]];
    const u = loc.u, a = u.base === 'f' ? this.f : u.base === 'i' ? this.i : this.u, o = u.at + loc.i * u.stride;
    if (u.cols) return Float32Array.from({ length: u.cols * u.n }, (_, k) => a[o + 4 * Math.floor(k / u.n) + k % u.n]);
    return u.n === 1 ? u.base === 'b' ? !!a[o] : a[o] : a.slice(o, o + u.n);
  }
}
