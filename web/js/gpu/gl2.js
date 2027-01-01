// The WebGL2 calls that the renderers and three.js make, on a WebGPU device.
//   const gl = await create(canvas, attributes);     rejects with a readable reason when WebGPU is missing
// Texture row 0 stays GL's bottom row (translate.js negates y), so viewports, scissors, copies and uploads keep GL's numbers;
// front faces turn round, and present() shows a flipped copy of the default framebuffer, which is a texture that persists.
// WebGPU cannot wait for the GPU: readPixels into memory throws, readPixelsAsync(x, y, w, h, format, type, out) is there instead.
// Work is recorded into one command encoder and submitted at flush(), finish(), a fence, or the end of the task.
// A call or enum that is not covered throws with its name.
import { ready } from './translate.js';
import { Program } from './program.js';
import { GL, nameOf, unsupported, formatOf, blank, unpack, packer, vertexFormat, convertVertices } from './formats.js';
import { Blit } from './blit.js';

const CHUNK = 1 << 18, ALIGN = 256;
const U = { tex: 1 | 2 | 4, target: 16 };                // copy source, copy destination, binding; attachment
const fullMips = (w, h, d) => 1 + Math.floor(Math.log2(Math.max(w, h, d)));
const at = (x, l) => Math.max(1, x >> l);
let ids = 0;

/** a GPU texture with its views; `last`: the submission that uses it */
class Store {
  constructor(t, fmt, dim, w, h, d, mips, samples) { Object.assign(this, { t, fmt, dim, w, h, d, mips, samples, id: ++ids, last: -1, views: new Map() }); }
  view(dimension, base = 0, count = 1, layer = -1) {
    const k = `${dimension}${base},${count},${layer}`; let v = this.views.get(k);
    if (!v) this.views.set(k, v = { id: ++ids, v: this.t.createView({ dimension, baseMipLevel: base, mipLevelCount: count, ...(layer >= 0 ? { baseArrayLayer: layer, arrayLayerCount: 1 } : {}) }) });
    return v;
  }
  /** one level (and layer) as an attachment or a copy's source */
  target(level, layer) { return this.dim === '3d' ? this.view('3d', level) : this.view('2d', level, 1, this.d > 1 || this.layered ? layer : 0); }
}
class Texture {
  constructor() {
    this.target = 0; this.store = null; this.levels = []; this.fixed = false; this.res = new Map();
    this.p = { min: GL.NEAREST_MIPMAP_LINEAR, mag: GL.LINEAR, s: GL.REPEAT, t: GL.REPEAT, r: GL.REPEAT, aniso: 1, base: 0, max: 1000, lodMin: -1000, lodMax: 1000, cmp: GL.NONE, func: GL.LEQUAL };
  }
}
/** a list's indices that draw the same triangles or lines with the last vertex of each first, the winding kept; src: the indices GL was given */
function lastFirst(topo, n, src) {
  const out = [], v = src ? i => src[i] : i => i, tri = topo.startsWith('triangle'), strip = topo.endsWith('strip'), k = tri ? 3 : 2;
  const cut = strip && src ? 2 ** (8 * src.BYTES_PER_ELEMENT) - 1 : -1; let odd = 0;
  for (let i = 0; i + k <= n; i += strip ? 1 : k) {
    if (cut > 0 && v(i) === cut) { odd = 0; continue; }
    if (cut > 0 && (v(i + 1) === cut || (tri && v(i + 2) === cut))) continue;
    if (!tri) out.push(v(i + 1), v(i)); else if (strip && odd) out.push(v(i + 2), v(i + 1), v(i)); else out.push(v(i + 2), v(i), v(i + 1));
    odd ^= 1;
  }
  return Uint32Array.from(out);
}
lastFirst.count = (topo, n) => topo === 'triangle-list' ? n - n % 3 : topo === 'line-list' ? n - n % 2 : Math.max(0, topo === 'triangle-strip' ? 3 * (n - 2) : 2 * (n - 1));
/** a list's indices without the restarts: GL drops the triangle or line that the highest index (255, 65535 ..) cuts short, WebGPU
    restarts only in strips.  (A plain list of wider indices is not looked through: it goes to the card as it is) */
function uncut(topo, src) {
  const out = [], k = topo === 'triangle-list' ? 3 : topo === 'line-list' ? 2 : 1, cut = 2 ** (8 * src.BYTES_PER_ELEMENT) - 1;
  let part = [];
  for (const v of src) { if (v === cut) part = []; else if (part.push(v) === k) { out.push(...part); part = []; } }
  return src.BYTES_PER_ELEMENT === 1 ? Uint16Array.from(out) : src.constructor.from(out);
}
class Framebuffer { constructor() { this.color = []; this.depth = this.stencil = null; this.draw = [GL.COLOR_ATTACHMENT0]; this.read = GL.COLOR_ATTACHMENT0; this.t = null; } }
const handle = (Kind, o) => { const h = new Kind(); Object.defineProperty(h, '$', { value: o }); o.handle = h; return h; };
// what the page holds: empty objects, so that its own properties on them (program.u) never meet the layer's
class GPUProgram {} class GPUShaderGL {} class GPUTextureGL {} class GPUBufferGL {} class GPUFramebuffer {} class GPURenderbuffer {} class GPUVertexArray {} class GPUQueryGL {} class GPUSync {} class GPUSamplerGL {} class GPUUniformLocation {}

const COMPARE = () => new Map([[GL.NEVER, 'never'], [GL.LESS, 'less'], [GL.EQUAL, 'equal'], [GL.LEQUAL, 'less-equal'], [GL.GREATER, 'greater'], [GL.NOTEQUAL, 'not-equal'], [GL.GEQUAL, 'greater-equal'], [GL.ALWAYS, 'always']]);
const FACTOR = () => new Map([[GL.ZERO, 'zero'], [GL.ONE, 'one'], [GL.SRC_COLOR, 'src'], [GL.ONE_MINUS_SRC_COLOR, 'one-minus-src'], [GL.DST_COLOR, 'dst'], [GL.ONE_MINUS_DST_COLOR, 'one-minus-dst'], [GL.SRC_ALPHA, 'src-alpha'], [GL.ONE_MINUS_SRC_ALPHA, 'one-minus-src-alpha'],
  [GL.DST_ALPHA, 'dst-alpha'], [GL.ONE_MINUS_DST_ALPHA, 'one-minus-dst-alpha'], [GL.CONSTANT_COLOR, 'constant'], [GL.ONE_MINUS_CONSTANT_COLOR, 'one-minus-constant'], [GL.CONSTANT_ALPHA, 'constant'], [GL.ONE_MINUS_CONSTANT_ALPHA, 'one-minus-constant'], [GL.SRC_ALPHA_SATURATE, 'src-alpha-saturated']]);
const EQUATION = () => new Map([[GL.FUNC_ADD, 'add'], [GL.FUNC_SUBTRACT, 'subtract'], [GL.FUNC_REVERSE_SUBTRACT, 'reverse-subtract'], [GL.MIN, 'min'], [GL.MAX, 'max']]);
const STENCIL = () => new Map([[GL.KEEP, 'keep'], [GL.ZERO, 'zero'], [GL.REPLACE, 'replace'], [GL.INCR, 'increment-clamp'], [GL.INCR_WRAP, 'increment-wrap'], [GL.DECR, 'decrement-clamp'], [GL.DECR_WRAP, 'decrement-wrap'], [GL.INVERT, 'invert']]);
const WRAP = () => new Map([[GL.REPEAT, 'repeat'], [GL.CLAMP_TO_EDGE, 'clamp-to-edge'], [GL.MIRRORED_REPEAT, 'mirror-repeat']]);
const pick = (map, e, what) => map.get(e) ?? unsupported(`${what} ${nameOf(e)}`);

/** the WebGPU context object; its prototype chain ends in WebGL2RenderingContext.prototype, for the constants and instanceof */
export async function create(canvas, attributes = {}) {
  if (!GL) throw new Error('WebGPU layer: this browser has no WebGL2 constants');
  if (!globalThis.isSecureContext) throw new Error('WebGPU needs a secure page: https or localhost');
  if (!navigator.gpu) throw new Error('this browser has no WebGPU');
  const a = { alpha: true, antialias: true, depth: true, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'default', desynchronized: false, failIfMajorPerformanceCaveat: false, ...attributes };
  const adapter = await navigator.gpu.requestAdapter(a.powerPreference === 'default' ? {} : { powerPreference: a.powerPreference });
  if (!adapter) throw new Error('WebGPU found no graphics adapter');
  const features = ['float32-filterable', 'float32-blendable', 'timestamp-query', 'rg11b10ufloat-renderable', 'depth32float-stencil8'].filter(f => adapter.features.has(f)), requiredLimits = {};
  for (const k of ['maxTextureDimension2D', 'maxTextureDimension3D', 'maxTextureArrayLayers', 'maxSampledTexturesPerShaderStage', 'maxSamplersPerShaderStage', 'maxInterStageShaderVariables', 'maxColorAttachments', 'maxColorAttachmentBytesPerSample',
    'maxUniformBufferBindingSize', 'maxVertexAttributes', 'maxVertexBuffers', 'maxBufferSize', 'maxVertexBufferArrayStride']) if (adapter.limits[k] !== undefined) requiredLimits[k] = adapter.limits[k];
  const known = fetch(new URL('./pipelines.json', import.meta.url)).then(r => r.ok ? r.json() : {}).then(j => j || {}).catch(() => ({}));
  const [device, pipelines] = await Promise.all([adapter.requestDevice({ requiredFeatures: features, requiredLimits }), known, ready]);
  // WebGPU empties a canvas for its readers once the browser has shown it.  The pages also read theirs in later tasks (the bug report's
  // picture), so the frame is drawn on a canvas of its own and handed over as a bitmap, which the page's canvas keeps.
  const ctx = new OffscreenCanvas(1, 1).getContext('webgpu');
  ctx.configure({ device, format: navigator.gpu.getPreferredCanvasFormat(), alphaMode: a.alpha ? 'premultiplied' : 'opaque' });
  const shown = canvas.getContext('bitmaprenderer', { alpha: a.alpha });      // (last: until here the page can still have WebGL2 on it)
  if (!shown) throw new Error('the canvas has a context of another kind already');
  return Object.create(Layer.prototype).init(canvas, ctx, shown, device, adapter, a, pipelines);
}

const SIZEOF = { u8: 1, s8: 1, i8: 1, u16: 2, i16: 2, f16: 2 };     // (the others 4)

class Layer extends (GL || Object) {
  init(canvas, ctx, page, device, adapter, attributes, known) {
    const own = (k, v) => Object.defineProperty(this, k, { value: v, enumerable: true, configurable: true, writable: true });
    own('canvas', canvas); own('isWebGPU', true); own('device', device);
    Object.assign(this, { known, recipes: {}, ctx, page, adapter, attr: attributes, queue: device.queue, feat: device.features, errors: [], lost: false });
    Object.assign(this, { enc: null, pass: null, passT: null, pend: null, pendT: null, serial: 0, grave: [], after: [], maps: new Set(), ring: [], ri: 0, soon: false, shown: true, allocs: 0, bindVer: 0 });
    Object.assign(this, { prog: null, vao: null, unit: 0, units: Array.from({ length: 32 }, () => new Map()), drawFb: null, readFb: null, rb: null, buf: new Map(), query: null, queryPool: [], maxUnit: 32 });
    this.noVao = this.newVao(); this.vao = this.noVao;
    this.generic = Array.from({ length: 32 }, () => new Float32Array([0, 0, 0, 1]));
    this.on = new Set([GL.DITHER]);
    Object.assign(this, { vp: [0, 0, canvas.width, canvas.height], sc: [0, 0, canvas.width, canvas.height], range: [0, 1], cc: [0, 0, 0, 0], cd: 1, cs: 0, mask: 15, dmask: true, dfunc: GL.LESS, cull: GL.BACK, front: GL.CCW, po: [0, 0], bcol: [0, 0, 0, 0],
      beq: [GL.FUNC_ADD, GL.FUNC_ADD], bf: [GL.ONE, GL.ZERO, GL.ONE, GL.ZERO], lw: 1, sk: null, st: [0, 1].map(() => ({ func: GL.ALWAYS, ref: 0, vmask: ~0 >>> 0, wmask: ~0 >>> 0, op: [GL.KEEP, GL.KEEP, GL.KEEP] })) });
    this.store = { [GL.UNPACK_ALIGNMENT]: 4, [GL.PACK_ALIGNMENT]: 4, [GL.UNPACK_COLORSPACE_CONVERSION_WEBGL]: GL.BROWSER_DEFAULT_WEBGL };
    this.M = { cmp: COMPARE(), fac: FACTOR(), eq: EQUATION(), sten: STENCIL(), wrap: WRAP() };
    this.samplers = new Map(); this.dummies = new Map(); this.layouts = new Map(); this.back = null;
    this.blit = new Blit(this);
    device.addEventListener('uncapturederror', e => { console.error('WebGPU layer:', e.error.message); this.error(GL.INVALID_OPERATION); });
    device.lost.then(i => {
      this.lost = true; if (i.reason !== 'destroyed') console.error('WebGPU layer: device lost:', i.message);
      canvas.dispatchEvent?.(new Event('webglcontextlost', { cancelable: true }));
    });
    return this;
  }

  // ---- recording and submitting
  error(e, why) { if (why) console.warn('WebGPU layer:', nameOf(e), why); if (!this.errors.includes(e)) this.errors.push(e); }
  encoder() { if (!this.enc) { this.enc = this.device.createCommandEncoder(); this.later(); } return this.enc; }
  later() { if (!this.soon) { this.soon = true; queueMicrotask(() => { this.soon = false; if (!this.lost) this.shown ? this.submit() : this.present(); }); } }
  /** the open pass ended, and clears that no draw has taken done by a pass of their own */
  endPass() {
    if (this.pass) { this.pass.end(); this.pass = this.passT = null; }
    if (this.pendT) { this.beginPass(this.pendT); this.pass.end(); this.pass = this.passT = null; }
  }
  submit() {
    this.endPass();
    if (this.enc) {
      for (let i = 0; i <= this.ri && i < this.ring.length; i++) { const c = this.ring[i]; if (c.used) this.queue.writeBuffer(c.b, 0, c.u8, 0, c.used); c.used = 0; }
      this.ri = 0;
      this.queue.submit([this.enc.finish()]); this.enc = null; this.serial++;
    }
    if (this.grave.length) { for (const g of this.grave) g.destroy(); this.grave = []; }
    if (this.after.length) { const l = this.after; this.after = []; for (const f of l) f(); }
  }
  flush() { this.shown ? this.submit() : this.present(); }
  finish() { this.flush(); }
  /** `bytes` in the uniform ring: { c: chunk, off } */
  room(bytes) {
    let c = this.ring[this.ri];
    while (c && c.used + bytes > c.size) c = this.ring[++this.ri];
    if (!c) { const size = Math.max(CHUNK, bytes), u8 = new Uint8Array(size); this.ring.push(c = { id: ++ids, size, u8, f32: new Float32Array(u8.buffer), used: 0, b: this.device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }) }); this.ri = this.ring.length - 1; }
    const off = c.used; c.used = Math.ceil((off + bytes) / ALIGN) * ALIGN; if (c.used > c.size) c.used = c.size;
    return { c, off };
  }
  track(p) { const q = p.catch(e => { if (!this.lost) console.error('WebGPU layer: read back:', e.message); }).finally(() => this.maps.delete(q)); this.maps.add(q); return p; }

  // ---- textures
  newStore(fmt, dim, w, h, d, mips, samples = 1, layered = false) {
    const draw = fmt.draw && (fmt.gpu !== 'rg11b10ufloat' || this.feat.has('rg11b10ufloat-renderable'));
    if (samples > 1 && !draw) unsupported('multisampling ' + fmt.name);
    const t = this.device.createTexture({ label: fmt.name, size: [w, h, d], dimension: dim, format: fmt.gpu, mipLevelCount: mips, sampleCount: samples, usage: (samples > 1 ? 4 : U.tex) | (draw ? U.target : 0) });
    const s = new Store(t, fmt, dim, w, h, d, mips, samples); s.layered = layered; s.draw = draw; this.allocs++; this.bindVer++;
    return s;
  }
  drop(store) { if (store) { this.grave.push(store.t); this.allocs++; this.bindVer++; this.later(); } }
  used(store) { store.last = this.serial; }
  /** before a queue write to something the recorded work, or a clear still waiting for its draw, uses */
  settle(store) {
    const t = this.pendT;
    if ((this.enc && store.last === this.serial) || (t && (t.depth?.s === store || t.color.some(c => c?.s === store)))) this.submit();
  }
  bound(target) { const face = target >= GL.TEXTURE_CUBE_MAP_POSITIVE_X && target <= GL.TEXTURE_CUBE_MAP_NEGATIVE_Z; return this.units[this.unit].get(face ? GL.TEXTURE_CUBE_MAP : target); }
  touch(t) { t.res.clear(); this.bindVer++; }
  createTexture() { return handle(GPUTextureGL, new Texture()); }
  activeTexture(u) { u -= GL.TEXTURE0; if (u < 0 || u >= this.maxUnit) return this.error(GL.INVALID_ENUM); this.unit = u; }
  bindTexture(target, h) {
    if (![GL.TEXTURE_2D, GL.TEXTURE_3D, GL.TEXTURE_CUBE_MAP, GL.TEXTURE_2D_ARRAY].includes(target)) unsupported('bindTexture ' + nameOf(target));
    const t = h ? h.$ : null, m = this.units[this.unit];
    if (t && t.target && t.target !== target) return this.error(GL.INVALID_OPERATION, 'bindTexture: the texture is of another kind');
    if (t) t.target = target;
    if ((m.get(target) || null) !== t) { m.set(target, t); this.bindVer++; }
  }
  bindSampler(unit, h) { const m = this.units[unit]; m.set('sampler', h ? h.$ : null); this.bindVer++; }
  createSampler() { return handle(GPUSamplerGL, { p: new Texture().p }); }
  deleteSampler(h) { if (h) for (const m of this.units) if (m.get('sampler') === h.$) { m.set('sampler', null); this.bindVer++; } }
  param(p, name, v) {
    switch (name) {
      case GL.TEXTURE_MIN_FILTER: p.min = v; break; case GL.TEXTURE_MAG_FILTER: p.mag = v; break;
      case GL.TEXTURE_WRAP_S: p.s = v; break; case GL.TEXTURE_WRAP_T: p.t = v; break; case GL.TEXTURE_WRAP_R: p.r = v; break;
      case GL.TEXTURE_BASE_LEVEL: p.base = v; break; case GL.TEXTURE_MAX_LEVEL: p.max = v; break;
      case GL.TEXTURE_MIN_LOD: p.lodMin = v; break; case GL.TEXTURE_MAX_LOD: p.lodMax = v; break;
      case GL.TEXTURE_COMPARE_MODE: p.cmp = v; break; case GL.TEXTURE_COMPARE_FUNC: p.func = v; break;
      case 0x84fe: p.aniso = v; break;                     // TEXTURE_MAX_ANISOTROPY_EXT
      default: unsupported('texture parameter ' + nameOf(name));
    }
  }
  texParameteri(target, name, v) { const t = this.bound(target); if (!t) return this.error(GL.INVALID_OPERATION, 'texParameter: no texture bound'); this.param(t.p, name, v); this.touch(t); }
  texParameterf(target, name, v) { this.texParameteri(target, name, v); }
  samplerParameteri(h, name, v) { this.param(h.$.p, name, v); h.$.id = 0; this.bindVer++; }
  samplerParameterf(h, name, v) { this.samplerParameteri(h, name, v); }
  getTexParameter(target, name) {
    const t = this.bound(target), p = t?.p; if (!p) return null;
    const k = { [GL.TEXTURE_MIN_FILTER]: 'min', [GL.TEXTURE_MAG_FILTER]: 'mag', [GL.TEXTURE_WRAP_S]: 's', [GL.TEXTURE_WRAP_T]: 't', [GL.TEXTURE_WRAP_R]: 'r', [GL.TEXTURE_BASE_LEVEL]: 'base', [GL.TEXTURE_MAX_LEVEL]: 'max', [GL.TEXTURE_MIN_LOD]: 'lodMin', [GL.TEXTURE_MAX_LOD]: 'lodMax', [GL.TEXTURE_COMPARE_MODE]: 'cmp', [GL.TEXTURE_COMPARE_FUNC]: 'func' }[name];
    return k ? p[k] : name === GL.TEXTURE_IMMUTABLE_FORMAT ? t.fixed : unsupported('getTexParameter ' + nameOf(name));
  }
  deleteTexture(h) {
    const t = h?.$; if (!t || t.dead) return;
    t.dead = true;
    for (const m of this.units) for (const [k, v] of m) if (v === t) { m.set(k, null); this.bindVer++; }
    for (const f of [this.drawFb, this.readFb]) if (f) this.detach(f, t);
    this.drop(t.store); t.store = null; t.levels = []; t.res.clear();
  }
  detach(f, o) { f.color = f.color.map(a => a?.o === o ? null : a); if (f.depth?.o === o) f.depth = null; if (f.stencil?.o === o) f.stencil = null; f.t = null; }
  isTexture(h) { return h instanceof GPUTextureGL && !h.$.dead && !!h.$.target; }

  /** a place for level `l` of a texture (w x h x d): made, kept or given more levels */
  allot(t, l, fmt, w, h, d, data) {
    const cube = t.target === GL.TEXTURE_CUBE_MAP, vol = t.target === GL.TEXTURE_3D, D = cube ? 6 : d, s = t.store;
    const same = s && s.fmt === fmt && at(s.w, l) === w && at(s.h, l) === h && (vol ? at(s.d, l) : s.d) === D;
    if (l === 0) {
      if (same && (data || cube)) return true;
      const mips = this.mipped(t.p.min) ? fullMips(w, h, vol ? d : 1) : 1;
      this.drop(s); t.levels = []; t.store = this.newStore(fmt, vol ? '3d' : '2d', w, h, D, mips, 1, !vol && t.target !== GL.TEXTURE_2D); this.touch(t);
      return true;
    }
    if (!same) { this.error(GL.INVALID_OPERATION, `level ${l} does not fit its level 0, which has to come first here`); return false; }
    if (l >= s.mips) this.grow(t);
    return true;
  }
  mipped(min) { return min !== GL.NEAREST && min !== GL.LINEAR; }
  grow(t) {
    const s = t.store, n = this.newStore(s.fmt, s.dim, s.w, s.h, s.d, fullMips(s.w, s.h, s.dim === '3d' ? s.d : 1), 1, s.layered);
    this.endPass(); const e = this.encoder();
    for (let l = 0; l < s.mips; l++) if (t.levels[l]) e.copyTextureToTexture({ texture: s.t, mipLevel: l }, { texture: n.t, mipLevel: l }, [at(s.w, l), at(s.h, l), s.dim === '3d' ? at(s.d, l) : s.d]);
    this.used(s); this.used(n); this.drop(s); t.store = n; this.touch(t);
  }
  unpackState() {
    const s = this.store;
    return { alignment: s[GL.UNPACK_ALIGNMENT], rowLength: s[GL.UNPACK_ROW_LENGTH] || 0, imageHeight: s[GL.UNPACK_IMAGE_HEIGHT] || 0, skipPixels: s[GL.UNPACK_SKIP_PIXELS] || 0, skipRows: s[GL.UNPACK_SKIP_ROWS] || 0, skipImages: s[GL.UNPACK_SKIP_IMAGES] || 0,
      flipY: !!s[GL.UNPACK_FLIP_Y_WEBGL], premultiply: !!s[GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL] };
  }
  /** pixels (a view, or an image the browser draws) into a box of a level */
  write(t, l, x, y, z, w, h, d, format, type, src, srcOffset = 0) {
    const s = t.store, fmt = s.fmt, st = this.unpackState(), vol = t.target === GL.TEXTURE_3D || t.target === GL.TEXTURE_2D_ARRAY;
    if (!w || !h || !d) return;
    if (ArrayBuffer.isView(src)) {
      if (fmt.kind === 'depth') unsupported('upload to ' + fmt.name);
      if (vol && (st.flipY || st.premultiply)) return this.error(GL.INVALID_OPERATION, 'texImage3D takes no flip and no premultiplying from an array');
      const bpe = src.BYTES_PER_ELEMENT || 1, v = srcOffset ? new Uint8Array(src.buffer, src.byteOffset + srcOffset * bpe, src.byteLength - srcOffset * bpe) : src, p = unpack(fmt, w, h, d, format, type, v, st);
      if (!p) return this.error(GL.INVALID_OPERATION, 'the array is too small for the picture');
      this.settle(s);
      this.queue.writeTexture({ texture: s.t, mipLevel: l, origin: [x, y, z] }, p.data, { offset: p.offset, bytesPerRow: p.bytesPerRow, rowsPerImage: p.rowsPerImage }, [w, h, d]);
      return;
    }
    if (d !== 1) unsupported('a 3D upload from an image');
    if (globalThis.ImageData && src instanceof ImageData) return this.pixels(t, l, x, y, z, w, h, format, type, src.data, { ...st, alignment: 1, rowLength: src.width });
    const bitmap = globalThis.ImageBitmap && src instanceof ImageBitmap;
    const canvas = [globalThis.HTMLCanvasElement, globalThis.OffscreenCanvas].some(C => C && src instanceof C);
    // by way of a 2D canvas: the alpha dropped, the type changed, or a canvas's colours divided by its alpha with the browser's rounding
    if (fmt.rgb || fmt.t !== 'u8' || fmt.ch !== 4 || type !== GL.UNSIGNED_BYTE || (canvas && !st.premultiply)) {
      const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(src, 0, 0);
      return this.pixels(t, l, x, y, z, w, h, format, type, g.getImageData(0, 0, w, h).data, { ...st, alignment: 1, rowLength: 0, flipY: st.flipY && !bitmap, premultiply: st.premultiply && !bitmap });
    }
    this.settle(s);
    this.queue.copyExternalImageToTexture({ source: src, flipY: st.flipY && !bitmap }, { texture: s.t, mipLevel: l, origin: [x, y, z], premultipliedAlpha: st.premultiply && !bitmap }, [w, h]);
  }
  /** RGBA bytes as the format and type the page asked for */
  pixels(t, l, x, y, z, w, h, format, type, rgba, st) {
    const s = t.store, ch = { [GL.RGBA]: 4, [GL.RGB]: 3, [GL.RG]: 2, [GL.RED]: 1 }[format] || unsupported('image upload as ' + nameOf(format));
    const row = st.rowLength || w, n = row * h; let v = rgba;
    if (st.premultiply && ch < 4) { v = new Uint8Array(rgba); for (let i = 0; i < 4 * n; i += 4) for (let c = 0; c < 3; c++) v[i + c] = Math.fround(v[i + c] * Math.fround(v[i + 3] / 255)) + .5; }
    if (ch < 4) { const o = new Uint8Array(n * ch); for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) o[i * ch + c] = v[4 * i + c]; v = o; }
    if (type === GL.FLOAT || type === GL.HALF_FLOAT) { v = Float32Array.from(v, b => b / 255); type = GL.FLOAT; } else if (type !== GL.UNSIGNED_BYTE) unsupported('image upload as ' + nameOf(type));
    const p = unpack(s.fmt, w, h, 1, format, type, v, { alignment: 1, rowLength: row, flipY: st.flipY, premultiply: st.premultiply, round: true, imageHeight: 0, skipPixels: 0, skipRows: 0, skipImages: 0 });
    this.settle(s); this.queue.writeTexture({ texture: s.t, mipLevel: l, origin: [x, y, z] }, p.data, { offset: p.offset, bytesPerRow: p.bytesPerRow, rowsPerImage: p.rowsPerImage }, [w, h, 1]);
  }
  texImage2D(target, l, internal, ...a) {
    const t = this.bound(target); if (!t) return this.error(GL.INVALID_OPERATION, 'texImage2D: no texture bound');
    let w, h, format, type, src, off = 0;
    if (a.length === 3) { [format, type, src] = a; w = src.videoWidth || src.naturalWidth || src.displayWidth || src.width; h = src.videoHeight || src.naturalHeight || src.displayHeight || src.height; }
    else [w, h, , format, type, src, off = 0] = a;
    if (typeof src === 'number') unsupported('PIXEL_UNPACK_BUFFER');
    this.image(t, target, l, formatOf(internal, type), w, h, 1, format, type, src ?? null, off);
  }
  texImage3D(target, l, internal, w, h, d, border, format, type, src, off = 0) {
    const t = this.bound(target); if (!t) return this.error(GL.INVALID_OPERATION, 'texImage3D: no texture bound');
    if (typeof src === 'number') unsupported('PIXEL_UNPACK_BUFFER');
    this.image(t, target, l, formatOf(internal, type), w, h, d, format, type, src ?? null, off);
  }
  image(t, target, l, fmt, w, h, d, format, type, src, off) {
    if (t.fixed) return this.error(GL.INVALID_OPERATION, 'texImage on a texture made by texStorage');
    const lim = this.device.limits, most = t.target === GL.TEXTURE_3D ? lim.maxTextureDimension3D : lim.maxTextureDimension2D;
    if (w > most || h > most || d > (t.target === GL.TEXTURE_3D ? most : lim.maxTextureArrayLayers)) return this.error(GL.INVALID_VALUE, `texture ${w} x ${h} x ${d}`);
    if (!w || !h || !d) { this.drop(t.store); t.store = null; t.levels = []; this.touch(t); return; }
    const face = t.target === GL.TEXTURE_CUBE_MAP ? target - GL.TEXTURE_CUBE_MAP_POSITIVE_X : 0, was = t.levels[l] || 0;
    t.face = 1 << face;
    const before = t.store;
    if (!this.allot(t, l, fmt, w, h, d, src)) return;
    if (src) this.write(t, l, 0, 0, face, w, h, d, format, type, src, off);
    else if ((before === t.store && was & t.face) || fmt.rgb) this.zero(t.store, l, face, w, h, d);
    const all = t.target === GL.TEXTURE_CUBE_MAP ? 63 : 1;
    if (((t.levels[l] || 0) & all) !== all) this.touch(t);
    t.levels[l] = (t.levels[l] || 0) | t.face;
  }
  zero(s, l, z, w, h, d) { if (s.fmt.kind === 'depth') unsupported('a depth level emptied again'); this.settle(s); this.queue.writeTexture({ texture: s.t, mipLevel: l, origin: [0, 0, z] }, blank(s.fmt, w * h * d), { bytesPerRow: w * s.fmt.bytes, rowsPerImage: h }, [w, h, d]); }
  texStorage(target, mips, internal, w, h, d) {
    const t = this.bound(target); if (!t) return this.error(GL.INVALID_OPERATION, 'texStorage: no texture bound');
    if (t.fixed) return this.error(GL.INVALID_OPERATION, 'texStorage twice');
    const fmt = formatOf(internal), cube = target === GL.TEXTURE_CUBE_MAP, vol = target === GL.TEXTURE_3D;
    this.drop(t.store); t.store = this.newStore(fmt, vol ? '3d' : '2d', w, h, cube ? 6 : d, mips, 1, !vol && target !== GL.TEXTURE_2D);
    if (fmt.rgb) for (let l = 0; l < mips; l++) this.zero(t.store, l, 0, at(w, l), at(h, l), vol ? at(d, l) : t.store.d);
    t.fixed = true; t.levels = Array(mips).fill(cube ? 63 : 1); this.touch(t);
  }
  texStorage2D(target, mips, internal, w, h) { this.texStorage(target, mips, internal, w, h, 1); }
  texStorage3D(target, mips, internal, w, h, d) { this.texStorage(target, mips, internal, w, h, d); }
  sub(target, l, x, y, z, w, h, d, format, type, src, off) {
    const t = this.bound(target), s = t?.store;
    if (!s || !t.levels[l]) return this.error(GL.INVALID_OPERATION, 'texSubImage: the level is not there');
    if (typeof src === 'number') unsupported('PIXEL_UNPACK_BUFFER');
    if (t.target === GL.TEXTURE_CUBE_MAP) z = target - GL.TEXTURE_CUBE_MAP_POSITIVE_X;
    if (x < 0 || y < 0 || z < 0 || x + w > at(s.w, l) || y + h > at(s.h, l) || z + d > (s.dim === '3d' ? at(s.d, l) : s.d)) return this.error(GL.INVALID_VALUE, 'texSubImage outside the texture');
    if (!src) return this.error(GL.INVALID_VALUE, 'texSubImage without pixels');
    this.write(t, l, x, y, z, w, h, d, format, type, src, off);
  }
  texSubImage2D(target, l, x, y, ...a) {
    if (a.length === 3) { const [f, ty, src] = a; return this.sub(target, l, x, y, 0, src.videoWidth || src.naturalWidth || src.displayWidth || src.width, src.videoHeight || src.naturalHeight || src.displayHeight || src.height, 1, f, ty, src, 0); }
    this.sub(target, l, x, y, 0, a[0], a[1], 1, a[2], a[3], a[4], a[5] || 0);
  }
  texSubImage3D(target, l, x, y, z, w, h, d, format, type, src, off = 0) { this.sub(target, l, x, y, z, w, h, d, format, type, src, off); }
  generateMipmap(target) {
    const t = this.bound(target); if (!t?.store || !t.levels[t.p.base]) return this.error(GL.INVALID_OPERATION, 'generateMipmap: no level to start from');
    const s0 = t.store, full = fullMips(s0.w, s0.h, s0.dim === '3d' ? s0.d : 1);
    if (!t.fixed && s0.mips < full) this.grow(t);
    const s = t.store, top = Math.min(s.mips, t.p.max + 1);
    if (!s.draw || s.fmt.kind !== 'float') unsupported('generateMipmap of ' + s.fmt.name);
    this.endPass(); this.used(s);
    for (let l = t.p.base + 1; l < top; l++) { this.blit.mip(s, l); t.levels[l] = t.levels[t.p.base]; }
    this.touch(t);
  }
  copyTexSubImage2D(target, l, x, y, sx, sy, w, h) {
    const t = this.bound(target), s = t?.store; if (!s || !t.levels[l]) return this.error(GL.INVALID_OPERATION, 'copyTexSubImage2D: the level is not there');
    this.copyIn(s, l, x, y, t.target === GL.TEXTURE_CUBE_MAP ? target - GL.TEXTURE_CUBE_MAP_POSITIVE_X : 0, sx, sy, w, h);
  }
  copyTexSubImage3D(target, l, x, y, z, sx, sy, w, h) {
    const t = this.bound(target), s = t?.store; if (!s || !t.levels[l]) return this.error(GL.INVALID_OPERATION, 'copyTexSubImage3D: the level is not there');
    this.copyIn(s, l, x, y, z, sx, sy, w, h);
  }
  copyIn(s, l, x, y, z, sx, sy, w, h) {
    const r = this.readImage(); if (!r) return;
    const from = this.single(r), x0 = Math.max(0, sx), y0 = Math.max(0, sy), x1 = Math.min(r.w, sx + w), y1 = Math.min(r.h, sy + h);
    if (x1 <= x0 || y1 <= y0) return;
    this.blit.copy(from, { s, l, z }, [x0, y0, x1, y1], [x + x0 - sx, y + y0 - sy, x + x1 - sx, y + y1 - sy], false, null);
  }

  // ---- what a sampler in a program sees
  sampled(unit, d) {
    const m = this.units[unit], t = m?.get(d.target), so = m?.get('sampler'), k = d.kind + d.dim;
    if (t && !so) { const r = t.res.get(k); if (r) return r; }
    const r = this.resolveSampled(t, so ? so.p : t?.p, d);
    if (t && !so) t.res.set(k, r);
    return r;
  }
  resolveSampled(t, p, d) {
    const s = t?.store, all = d.dim === 'cube' ? 63 : 1, mip = p && this.mipped(p.min);
    let ok = s && (t.levels[t.p.base] & all) === all, count = 1, base = t?.p.base || 0;
    if (ok && mip) {
      const last = Math.min(t.p.max, base + fullMips(at(s.w, base), at(s.h, base), s.dim === '3d' ? at(s.d, base) : 1) - 1, t.fixed ? s.mips - 1 : 1000);
      for (let l = base; l <= last; l++) if ((t.levels[l] & all) !== all) ok = false;
      count = last - base + 1;
    }
    const fk = s?.fmt.kind, soft = ok && (fk === 'depth' ? d.kind !== 'depth' : fk === 'float' && s.fmt.t === 'f32' && !this.feat.has('float32-filterable'));
    const nearest = p && p.mag === GL.NEAREST && (p.min === GL.NEAREST || p.min === GL.NEAREST_MIPMAP_NEAREST);
    if (ok && (soft || fk === 'int' || fk === 'uint') && !nearest) ok = false;              // (GL: not complete)
    if (ok && (d.kind === 'depth') !== (fk === 'depth') && !(fk === 'depth' && d.kind === 'float')) ok = false;
    if (ok && (d.kind === 'sint') !== (fk === 'int')) ok = false; if (ok && (d.kind === 'uint') !== (fk === 'uint')) ok = false;
    if (!ok) return this.dummy(d);
    return { store: s, base, count, view: s.fmt.stencil ? this.depthView(s, d.dim, base, count) : s.view(d.dim, base, count), sampler: this.sampler(p, mip, soft || d.kind === 'sint' || d.kind === 'uint', d.kind === 'depth'), kind: soft ? 'unfilterable-float' : d.kind };
  }
  depthView(s, dim, base, count) { const k = 'depth' + dim + base + ',' + count; let v = s.views.get(k); if (!v) s.views.set(k, v = { id: ++ids, v: s.t.createView({ dimension: dim, baseMipLevel: base, mipLevelCount: count, aspect: 'depth-only' }) }); return v; }
  /** GL's answer for a texture that is not there or not complete: 0, 0, 0, 1 */
  dummy(d) {
    const k = d.kind + d.dim; let r = this.dummies.get(k); if (r) return r;
    const vol = d.dim === '3d', n = d.dim === 'cube' ? 6 : 1, fmt = formatOf(d.kind === 'depth' ? GL.DEPTH_COMPONENT32F : d.kind === 'sint' ? GL.RGBA8I : d.kind === 'uint' ? GL.RGBA8UI : GL.RGBA8);
    const s = this.newStore(fmt, vol ? '3d' : '2d', 1, 1, n, 1, 1, !vol && d.dim !== '2d');
    if (d.kind !== 'depth') this.queue.writeTexture({ texture: s.t }, new Uint8Array(4 * n).map((_, i) => i % 4 === 3 ? d.kind === 'float' ? 255 : 1 : 0), { bytesPerRow: 4, rowsPerImage: 1 }, [1, 1, n]);
    this.dummies.set(k, r = { store: s, base: 0, count: 1, view: s.view(d.dim), sampler: this.sampler({ min: GL.NEAREST, mag: GL.NEAREST, s: GL.REPEAT, t: GL.REPEAT, r: GL.REPEAT, aniso: 1, lodMin: -1000, lodMax: 1000, func: GL.LEQUAL }, false, d.kind !== 'float', d.kind === 'depth'), kind: d.kind });
    return r;
  }
  sampler(p, mip, hard, compare) {
    const lin = f => f === GL.LINEAR || f === GL.LINEAR_MIPMAP_NEAREST || f === GL.LINEAR_MIPMAP_LINEAR ? 'linear' : 'nearest';
    const q = { addressModeU: pick(this.M.wrap, p.s, 'wrap'), addressModeV: pick(this.M.wrap, p.t, 'wrap'), addressModeW: pick(this.M.wrap, p.r, 'wrap'), magFilter: lin(p.mag), minFilter: lin(p.min),
      mipmapFilter: p.min === GL.NEAREST_MIPMAP_LINEAR || p.min === GL.LINEAR_MIPMAP_LINEAR ? 'linear' : 'nearest', lodMinClamp: Math.max(0, p.lodMin), lodMaxClamp: Math.max(0, p.lodMax, p.lodMin) };
    if (compare) q.compare = pick(this.M.cmp, p.func, 'compare');
    if (p.aniso > 1 && !compare && !hard && q.magFilter === 'linear' && q.minFilter === 'linear' && q.mipmapFilter === 'linear') q.maxAnisotropy = Math.min(16, Math.floor(p.aniso));
    const k = JSON.stringify(q); let s = this.samplers.get(k);
    if (!s) this.samplers.set(k, s = { id: ++ids, s: this.device.createSampler(q) });
    return s;
  }

  // ---- buffers: the page's bytes are kept, for vertices WebGPU cannot read as they are and for getBufferSubData
  createBuffer() { return handle(GPUBufferGL, { data: null, size: 0, b: null, last: -1, stale: false, ver: 0, conv: new Map(), reads: 0 }); }
  bindBuffer(target, h) {
    if (![GL.ARRAY_BUFFER, GL.ELEMENT_ARRAY_BUFFER, GL.PIXEL_PACK_BUFFER, GL.COPY_READ_BUFFER, GL.COPY_WRITE_BUFFER].includes(target) && h) unsupported('bindBuffer ' + nameOf(target));
    if (target === GL.ELEMENT_ARRAY_BUFFER) { this.vao.index = h ? h.$ : null; } else this.buf.set(target, h ? h.$ : null);
  }
  bufferAt(target) { return target === GL.ELEMENT_ARRAY_BUFFER ? this.vao.index : this.buf.get(target); }
  bufferData(target, src, usage, off = 0, len = 0) {
    const b = this.bufferAt(target); if (!b) return this.error(GL.INVALID_OPERATION, 'bufferData: no buffer bound');
    if (typeof src === 'number') b.data = new Uint8Array(src);
    else b.data = this.bytes(src, off, len).slice();
    if (b.size !== b.data.length && b.b) { this.grave.push(b.b); b.b = null; this.later(); }
    b.size = b.data.length; b.stale = true; b.usage = usage; b.ver++; b.conv.clear(); this.attribVer = ids++;
  }
  bytes(src, off, len) { const e = src.BYTES_PER_ELEMENT || 1, o = src.byteOffset || 0; return new Uint8Array(src.buffer || src, o + off * e, len ? len * e : src.byteLength - off * e); }
  bufferSubData(target, at, src, off = 0, len = 0) {
    const b = this.bufferAt(target); if (!b) return this.error(GL.INVALID_OPERATION, 'bufferSubData: no buffer bound');
    const s = this.bytes(src, off, len); if (at + s.length > b.size) return this.error(GL.INVALID_VALUE, 'bufferSubData past the end');
    b.data.set(s, at); b.ver++; b.conv.clear();
    if (b.b && !b.stale && !(this.enc && b.last === this.serial)) { const a = at & ~3, e = Math.min((at + s.length + 3) & ~3, (b.size + 3) & ~3); this.queue.writeBuffer(b.b, a, this.padded(b.data, a, e)); } else b.stale = true;
  }
  padded(d, a, e) { if (e <= d.length) return d.subarray(a, e); const p = new Uint8Array(e - a); p.set(d.subarray(a)); return p; }
  /** the buffer on the GPU as the page has it now */
  gpuBuffer(b) {
    if (b.stale || !b.b) {
      if (b.b && this.enc && b.last === this.serial) { this.grave.push(b.b); b.b = null; }
      const size = Math.max(4, (b.size + 3) & ~3);
      if (!b.b) b.b = this.device.createBuffer({ size, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      if (b.size) this.queue.writeBuffer(b.b, 0, this.padded(b.data, 0, size));
      b.stale = false;
    }
    b.last = this.serial;
    return b.b;
  }
  converted(b, key, make) {
    let c = b.conv.get(key);
    if (!c) { const a = make(), size = Math.max(4, (a.byteLength + 3) & ~3); c = { count: a.length, b: this.device.createBuffer({ size, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST }) }; if (a.byteLength) this.queue.writeBuffer(c.b, 0, this.padded(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), 0, size)); b.conv.set(key, c); }
    return c;
  }
  copyBufferSubData(from, to, a, c, n) {
    const r = this.bufferAt(from), w = this.bufferAt(to); if (!r || !w || a + n > r.size || c + n > w.size) return this.error(GL.INVALID_VALUE, 'copyBufferSubData');
    w.data.set(r.data.slice(a, a + n), c); w.stale = true; w.ver++; w.conv.clear();
  }
  getBufferSubData(target, from, out, off = 0, len = 0) {
    const b = this.bufferAt(target); if (!b) return this.error(GL.INVALID_OPERATION, 'getBufferSubData: no buffer bound');
    if (b.reads) throw new Error('WebGPU layer: getBufferSubData cannot wait for the GPU: ask after a fence is signaled (fenceSync, then clientWaitSync or getSyncParameter on a later task), or use await gl.readPixelsAsync(...)');
    const o = this.bytes(out, off, len); if (from + o.length > b.size) return this.error(GL.INVALID_VALUE, 'getBufferSubData past the end');
    o.set(b.data.subarray(from, from + o.length));
  }
  getBufferParameter(target, name) { const b = this.bufferAt(target); return !b ? null : name === GL.BUFFER_SIZE ? b.size : name === GL.BUFFER_USAGE ? b.usage : unsupported('getBufferParameter ' + nameOf(name)); }
  deleteBuffer(h) {
    const b = h?.$; if (!b || b.dead) return; b.dead = true;
    for (const [k, v] of this.buf) if (v === b) this.buf.set(k, null);
    if (this.vao.index === b) this.vao.index = null;
    for (const a of this.vao.a) if (a?.b === b) { a.b = null; this.vao.ver++; }
    if (b.b) this.grave.push(b.b); for (const c of b.conv.values()) this.grave.push(c.b);
    b.b = null; b.conv.clear(); this.later();
  }
  isBuffer(h) { return h instanceof GPUBufferGL && !h.$.dead; }

  // ---- vertex arrays
  newVao() { return { a: [], index: null, ver: 0, plans: new Map() }; }
  createVertexArray() { return handle(GPUVertexArray, this.newVao()); }
  bindVertexArray(h) { this.vao = h ? h.$ : this.noVao; }
  deleteVertexArray(h) { if (h && this.vao === h.$) this.vao = this.noVao; }
  isVertexArray(h) { return h instanceof GPUVertexArray; }
  attrib(i) { if (i >= 32 || i < 0) unsupported('vertex attribute ' + i); this.vao.ver++; return this.vao.a[i] ||= { on: false, b: null, size: 4, type: GL.FLOAT, norm: false, int: false, stride: 0, off: 0, div: 0 }; }
  enableVertexAttribArray(i) { if (!this.vao.a[i]?.on) this.attrib(i).on = true; }
  disableVertexAttribArray(i) { if (this.vao.a[i]?.on) this.attrib(i).on = false; }
  pointer(i, size, type, norm, int, stride, off) { const b = this.buf.get(GL.ARRAY_BUFFER) || null; if (!b && off) return this.error(GL.INVALID_OPERATION, 'vertexAttribPointer: no buffer bound'); Object.assign(this.attrib(i), { b, size, type, norm: !!norm, int, stride, off }); }
  vertexAttribPointer(i, size, type, norm, stride, off) { this.pointer(i, size, type, norm, false, stride, off); }
  vertexAttribIPointer(i, size, type, stride, off) { this.pointer(i, size, type, false, true, stride, off); }
  vertexAttribDivisor(i, d) { if (d > 1) unsupported('vertexAttribDivisor ' + d); if ((this.vao.a[i]?.div || 0) !== d) this.attrib(i).div = d; }
  vertexAttrib1f(i, x) { this.vertexAttrib4f(i, x, 0, 0, 1); } vertexAttrib2f(i, x, y) { this.vertexAttrib4f(i, x, y, 0, 1); } vertexAttrib3f(i, x, y, z) { this.vertexAttrib4f(i, x, y, z, 1); }
  vertexAttrib4f(i, x, y, z, w) { this.generic[i] = new Float32Array([x, y, z, w]); }
  vertexAttribI4i(i, x, y, z, w) { this.generic[i] = new Int32Array([x, y, z, w]); } vertexAttribI4ui(i, x, y, z, w) { this.generic[i] = new Uint32Array([x, y, z, w]); }
  vertexAttrib1fv(i, v) { this.vertexAttrib1f(i, v[0]); } vertexAttrib2fv(i, v) { this.vertexAttrib2f(i, v[0], v[1]); } vertexAttrib3fv(i, v) { this.vertexAttrib3f(i, v[0], v[1], v[2]); } vertexAttrib4fv(i, v) { this.vertexAttrib4f(i, v[0], v[1], v[2], v[3]); }
  /** how the bound vertex array feeds a program: { key, buffers (the pipeline's), slots } */
  plan(p) {
    const v = this.vao; let r = v.plans.get(p.id);
    if (r && r.ver === v.ver) return r;
    const slots = [];
    for (const d of p.attribs) for (let c = 0; c < d.cols; c++) {
      const loc = d.location + c, a = v.a[loc], shader = d.at + c, base = d.base === 'f' ? 'float32' : d.base === 'i' ? 'sint32' : 'uint32';
      if (!a?.on) { slots.push({ generic: loc, stride: 0, step: 'vertex', attrs: [{ shaderLocation: shader, offset: 0, format: base + 'x4' }] }); continue; }
      if (!a.b) { slots.push({ missing: loc, attrs: [], stride: 0, step: 'vertex' }); continue; }
      const f0 = vertexFormat(a.size, a.type, a.norm, a.int, 0, 0), own = a.size * (f0.convert ? f0.A.BYTES_PER_ELEMENT : f0.bytes / a.size), stride = a.stride || own, f = vertexFormat(a.size, a.type, a.norm, a.int, stride, a.off), step = a.div ? 'instance' : 'vertex';
      if (a.int !== (d.base !== 'f')) { slots.push({ missing: loc, attrs: [], stride: 0, step }); continue; }
      if (f.convert) { slots.push({ b: a.b, conv: f, key: `${a.size},${a.type},${a.norm},${a.int},${stride},${a.off}`, size: a.size, from: { stride, off: a.off }, stride: f.bytes, step, off: 0, end: f.bytes, attrs: [{ shaderLocation: shader, offset: 0, format: f.format }] }); continue; }
      // (attributes that share a buffer and lie in one vertex share a slot)
      const s = slots.find(s => s.b === a.b && !s.conv && s.step === step && s.stride === stride && Math.min(s.off, a.off) + stride >= Math.max(s.off + s.end, a.off + f.bytes));
      if (s) {
        const o = Math.min(s.off, a.off); for (const x of s.attrs) x.offset += s.off - o;
        s.end = Math.max(s.off + s.end, a.off + f.bytes) - o; s.off = o; s.attrs.push({ shaderLocation: shader, offset: a.off - o, format: f.format });
      } else slots.push({ b: a.b, stride, step, off: a.off, end: f.bytes, attrs: [{ shaderLocation: shader, offset: 0, format: f.format }] });
    }
    const buffers = slots.map(s => ({ arrayStride: s.stride, stepMode: s.step, attributes: s.attrs }));
    r = { ver: v.ver, slots, buffers, key: JSON.stringify(buffers), missing: slots.find(s => s.missing !== undefined) };
    v.plans.set(p.id, r);
    return r;
  }

  // ---- framebuffers
  createFramebuffer() { return handle(GPUFramebuffer, new Framebuffer()); }
  createRenderbuffer() { return handle(GPURenderbuffer, { store: null, rb: true }); }
  bindRenderbuffer(target, h) { this.rb = h ? h.$ : null; }
  renderbufferStorage(target, internal, w, h) { this.renderbufferStorageMultisample(target, 0, internal, w, h); }
  renderbufferStorageMultisample(target, samples, internal, w, h) {
    if (!this.rb) return this.error(GL.INVALID_OPERATION, 'renderbufferStorage: none bound');
    this.drop(this.rb.store); this.rb.store = this.opaque(this.newStore(formatOf(internal), '2d', w, h, 1, 1, samples > 0 ? 4 : 1));
  }
  /** a picture without an alpha channel starts with alpha 1 */
  opaque(s) { if (s.fmt.rgb) { this.endPass(); this.encoder().beginRenderPass({ colorAttachments: [{ view: s.target(0, 0).v, loadOp: 'clear', clearValue: [0, 0, 0, 1], storeOp: 'store' }] }).end(); this.used(s); } return s; }
  deleteRenderbuffer(h) { const r = h?.$; if (!r || r.dead) return; r.dead = true; if (this.rb === r) this.rb = null; for (const f of [this.drawFb, this.readFb]) if (f) this.detach(f, r); this.drop(r.store); r.store = null; }
  isRenderbuffer(h) { return h instanceof GPURenderbuffer && !h.$.dead; }
  bindFramebuffer(target, h) {
    const f = h ? h.$ : null;
    if (target === GL.FRAMEBUFFER) this.drawFb = this.readFb = f; else if (target === GL.DRAW_FRAMEBUFFER) this.drawFb = f; else if (target === GL.READ_FRAMEBUFFER) this.readFb = f; else unsupported('bindFramebuffer ' + nameOf(target));
  }
  deleteFramebuffer(h) { const f = h?.$; if (!f) return; if (this.drawFb === f) this.drawFb = null; if (this.readFb === f) this.readFb = null; f.dead = true; }
  isFramebuffer(h) { return h instanceof GPUFramebuffer && !h.$.dead; }
  attach(target, point, a) {
    const f = target === GL.READ_FRAMEBUFFER ? this.readFb : this.drawFb; if (!f) return this.error(GL.INVALID_OPERATION, 'an attachment for the default framebuffer');
    const i = point - GL.COLOR_ATTACHMENT0;
    if (i >= 0 && i < 16) f.color[i] = a; else if (point === GL.DEPTH_ATTACHMENT) f.depth = a; else if (point === GL.STENCIL_ATTACHMENT) f.stencil = a; else if (point === GL.DEPTH_STENCIL_ATTACHMENT) f.depth = f.stencil = a; else unsupported('attachment ' + nameOf(point));
    f.t = null;
  }
  framebufferTexture2D(target, point, tt, h, level) { this.attach(target, point, h ? { o: h.$, l: level, z: tt >= GL.TEXTURE_CUBE_MAP_POSITIVE_X && tt <= GL.TEXTURE_CUBE_MAP_NEGATIVE_Z ? tt - GL.TEXTURE_CUBE_MAP_POSITIVE_X : 0 } : null); }
  framebufferTextureLayer(target, point, h, level, layer) { this.attach(target, point, h ? { o: h.$, l: level, z: layer } : null); }
  framebufferRenderbuffer(target, point, rt, h) { this.attach(target, point, h ? { o: h.$, l: 0, z: 0 } : null); }
  drawBuffers(list) {
    const f = this.drawFb;
    if (!f) { if (list.length !== 1 || (list[0] !== GL.BACK && list[0] !== GL.NONE)) return this.error(GL.INVALID_OPERATION, 'drawBuffers of the default framebuffer'); if (list[0] === GL.NONE) unsupported('drawBuffers NONE of the default framebuffer'); return; }
    for (let i = 0; i < list.length; i++) if (list[i] !== GL.NONE && list[i] !== GL.COLOR_ATTACHMENT0 + i) return this.error(GL.INVALID_OPERATION, 'drawBuffers out of order');
    if (f.draw.length !== list.length || list.some((x, i) => x !== f.draw[i])) { f.draw = [...list]; f.t = null; }
  }
  readBuffer(b) { if (this.readFb) this.readFb.read = b; else if (b !== GL.BACK) this.error(GL.INVALID_OPERATION, 'readBuffer'); }
  status(f) {
    if (!f) return GL.FRAMEBUFFER_COMPLETE;
    const l = [...f.color, f.depth, f.stencil].filter(Boolean);
    if (!l.length) return GL.FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT;
    let w = 0, h = 0, n = 0;
    for (const a of l) {
      const s = a.o.store; if (!s || !s.draw || a.l >= s.mips || a.z >= (s.dim === '3d' ? at(s.d, a.l) : s.d)) return GL.FRAMEBUFFER_INCOMPLETE_ATTACHMENT;
      if (((a === f.depth || a === f.stencil)) !== (s.fmt.kind === 'depth')) return GL.FRAMEBUFFER_INCOMPLETE_ATTACHMENT;
      if (n && (w !== at(s.w, a.l) || h !== at(s.h, a.l))) return GL.FRAMEBUFFER_INCOMPLETE_DIMENSIONS;
      if (n && n !== s.samples) return GL.FRAMEBUFFER_INCOMPLETE_MULTISAMPLE;
      w = at(s.w, a.l); h = at(s.h, a.l); n = s.samples;
    }
    // (WebGPU has a budget of bytes for a pixel's colour targets; four bytes of 8 bits, and the packed formats, count as 8)
    let sum = 0;
    for (const a of f.color) if (a) { const m = a.o.store.fmt, size = SIZEOF[m.t] || 4; sum = Math.ceil(sum / size) * size + (m.bytes === 4 && m.t !== 'f32' && m.t !== 'u32' && m.t !== 'i32' && (m.n === 4 || m.t === 'packed') ? 8 : m.bytes); }
    if (sum > this.device.limits.maxColorAttachmentBytesPerSample) return GL.FRAMEBUFFER_UNSUPPORTED;
    return f.depth && f.stencil && f.depth.o !== f.stencil.o ? GL.FRAMEBUFFER_UNSUPPORTED : GL.FRAMEBUFFER_COMPLETE;
  }
  checkFramebufferStatus(target) { return this.status(target === GL.READ_FRAMEBUFFER ? this.readFb : this.drawFb); }
  getFramebufferAttachmentParameter(target, point, name) {
    const f = target === GL.READ_FRAMEBUFFER ? this.readFb : this.drawFb, a = !f ? null : point === GL.DEPTH_ATTACHMENT || point === GL.DEPTH_STENCIL_ATTACHMENT ? f.depth : point === GL.STENCIL_ATTACHMENT ? f.stencil : f.color[point - GL.COLOR_ATTACHMENT0];
    if (name === GL.FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE) return a ? a.o.rb ? GL.RENDERBUFFER : GL.TEXTURE : f ? GL.NONE : GL.FRAMEBUFFER_DEFAULT;
    return name === GL.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME ? a?.o.handle || null : unsupported('getFramebufferAttachmentParameter ' + nameOf(name));
  }
  invalidateFramebuffer() {} invalidateSubFramebuffer() {}         // (permission to forget, which is not needed)
  get drawingBufferWidth() { return Math.max(1, this.canvas.width); }
  get drawingBufferHeight() { return Math.max(1, this.canvas.height); }
  /** the default framebuffer, remade (empty) when the canvas has another size */
  screen() {
    const w = this.drawingBufferWidth, h = this.drawingBufferHeight, b = this.back;
    if (b && b.w === w && b.h === h) return b;
    if (b) { this.endPass(); for (const a of [b.color[0], b.depth]) if (a) this.drop(a.o.store); }
    const f = new Framebuffer(), n = this.attr.antialias ? 4 : 1, img = fmt => ({ o: { store: this.opaque(this.newStore(fmt, '2d', w, h, 1, 1, n)) }, l: 0, z: 0 });
    f.color = [img(formatOf(this.attr.alpha ? GL.RGBA8 : GL.RGB8))]; f.w = w; f.h = h; f.screen = true;
    if (this.attr.depth || this.attr.stencil) { f.depth = img(formatOf(this.attr.stencil ? GL.DEPTH24_STENCIL8 : GL.DEPTH_COMPONENT24)); if (this.attr.stencil) f.stencil = f.depth; }
    return this.back = f;
  }
  /** what draws go to: { color: [{ s, l, z } or null], depth, w, h, samples, key }, the same object while nothing changes; null: incomplete */
  target() {
    const f = this.drawFb || this.screen();
    if (f.t && f.tv === this.allocs) return f.t;
    if (!f.screen && this.status(f) !== GL.FRAMEBUFFER_COMPLETE) { this.error(GL.INVALID_FRAMEBUFFER_OPERATION, 'drawing to a framebuffer that is not complete: ' + nameOf(this.status(f))); return null; }
    const img = a => a ? { s: a.o.store, l: a.l, z: a.z } : null, color = [];
    f.draw.forEach((d, i) => { color[i] = d === GL.NONE ? null : img(f.color[i]); });
    while (color.length && !color.at(-1)) color.pop();
    const depth = img(f.depth), a = f.color.find(Boolean) || f.depth, s = a.o.store;
    const t = { color, depth, w: at(s.w, a.l), h: at(s.h, a.l), samples: s.samples, screen: f.screen };
    t.key = color.map(c => c ? c.s.fmt.gpu + (c.s.fmt.rgb ? '!' : '') : '-').join() + '/' + (depth ? depth.s.fmt.gpu : '') + '/' + t.samples;
    f.tv = this.allocs;
    // (the same attachments set again go on in the same pass)
    const like = (x, y) => x === y || (x && y && x.s === y.s && x.l === y.l && x.z === y.z);
    const old = this.passT || this.pendT;
    if (old && old.key === t.key && old.screen === t.screen && like(old.depth, t.depth) && old.color.every((c, i) => like(c, t.color[i]))) return f.t = old;
    return f.t = t;
  }
  beginPass(t) {
    if (this.pass) { if (this.passT === t && !this.pendT) return this.pass; this.pass.end(); this.pass = this.passT = null; }
    if (this.pendT && this.pendT !== t) this.endPass();
    const e = this.encoder(), p = this.pendT ? this.pend : null; this.pend = this.pendT = null;
    const colorAttachments = t.color.map((c, i) => {
      if (!c) return null;
      this.used(c.s); const v = p?.color[i];
      return { view: c.s.target(c.l, c.z).v, ...(c.s.dim === '3d' ? { depthSlice: c.z } : {}), loadOp: v ? 'clear' : 'load', ...(v ? { clearValue: v } : {}), storeOp: 'store' };
    });
    let depthStencilAttachment;
    if (t.depth) {
      const s = t.depth.s; this.used(s);
      depthStencilAttachment = { view: s.target(t.depth.l, t.depth.z).v, depthLoadOp: p?.depth !== undefined ? 'clear' : 'load', depthStoreOp: 'store', ...(p?.depth !== undefined ? { depthClearValue: p.depth } : {}) };
      if (s.fmt.stencil) Object.assign(depthStencilAttachment, { stencilLoadOp: p?.stencil !== undefined ? 'clear' : 'load', stencilStoreOp: 'store', ...(p?.stencil !== undefined ? { stencilClearValue: p.stencil } : {}) });
    }
    if (t.screen) { this.shown = false; }
    this.passT = t; this.set = { pipe: null, bg: null, off: -1, vp: '', sc: '', bc: '', ref: -1, vb: [], ib: null };
    return this.pass = e.beginRenderPass({ colorAttachments, ...(depthStencilAttachment ? { depthStencilAttachment } : {}) });
  }
  box(t) {                                                 // the scissor inside the target: [x, y, w, h], null when nothing is left
    if (!this.on.has(GL.SCISSOR_TEST)) return [0, 0, t.w, t.h];
    const [x, y, w, h] = this.sc, a = Math.max(0, x), b = Math.max(0, y), c = Math.min(t.w, x + w), d = Math.min(t.h, y + h);
    return c > a && d > b ? [a, b, c - a, d - b] : null;
  }

  // ---- clearing
  wipe(what) {                                             // { color: [values by output], depth, stencil }
    if (this.on.has(GL.RASTERIZER_DISCARD)) return;
    const t = this.target(); if (!t) return;
    const box = this.box(t); if (!box) return;
    const c = { color: [], depth: undefined, stencil: undefined };
    t.color.forEach((a, i) => { if (a && what.color?.[i] && this.mask) { const v = [...what.color[i]]; if (a.s.fmt.rgb) v[3] = 1; c.color[i] = v; } });
    if (t.depth && what.depth !== undefined && this.dmask) c.depth = Math.min(1, Math.max(0, what.depth));
    if (t.depth?.s.fmt.stencil && what.stencil !== undefined && this.st[0].wmask & 255) c.stencil = what.stencil & 255;
    if (!c.color.some(Boolean) && c.depth === undefined && c.stencil === undefined) return;
    const whole = box[2] === t.w && box[3] === t.h;
    if (!whole || (c.color.some(Boolean) && this.mask !== 15) || (c.stencil !== undefined && (this.st[0].wmask & 255) !== 255)) { this.blit.clear(t, box, c, this.mask, this.st[0].wmask & 255); return; }
    if (this.pass) { this.pass.end(); this.pass = this.passT = null; }
    if (this.pendT && this.pendT !== t) this.endPass();
    const p = this.pendT ? this.pend : { color: [], depth: undefined, stencil: undefined };
    c.color.forEach((v, i) => { if (v) p.color[i] = v; }); if (c.depth !== undefined) p.depth = c.depth; if (c.stencil !== undefined) p.stencil = c.stencil;
    this.pend = p; this.pendT = t; if (t.screen) this.shown = false; this.later();
  }
  clear(bits) {
    if (bits & ~(GL.COLOR_BUFFER_BIT | GL.DEPTH_BUFFER_BIT | GL.STENCIL_BUFFER_BIT)) return this.error(GL.INVALID_VALUE, 'clear');
    this.wipe({ color: bits & GL.COLOR_BUFFER_BIT ? Array(16).fill(this.cc) : undefined, depth: bits & GL.DEPTH_BUFFER_BIT ? this.cd : undefined, stencil: bits & GL.STENCIL_BUFFER_BIT ? this.cs : undefined });
  }
  clearBuffer(b, i, v, o = 0) {
    if (b === GL.COLOR) { const color = []; color[i] = [v[o], v[o + 1], v[o + 2], v[o + 3]]; this.wipe({ color }); }
    else if (b === GL.DEPTH) this.wipe({ depth: v[o] }); else if (b === GL.STENCIL) this.wipe({ stencil: v[o] }); else unsupported('clearBuffer ' + nameOf(b));
  }
  clearBufferfv(b, i, v, o) { this.clearBuffer(b, i, v, o); } clearBufferiv(b, i, v, o) { this.clearBuffer(b, i, v, o); } clearBufferuiv(b, i, v, o) { this.clearBuffer(b, i, v, o); }
  clearBufferfi(b, i, depth, stencil) { this.wipe({ depth, stencil }); }
  clearColor(...c) { this.cc = c; } clearDepth(d) { this.cd = Math.min(1, Math.max(0, d)); } clearStencil(s) { this.cs = s; }

  // ---- state
  flag(cap, on) {
    if (![GL.BLEND, GL.DEPTH_TEST, GL.CULL_FACE, GL.SCISSOR_TEST, GL.STENCIL_TEST, GL.POLYGON_OFFSET_FILL, GL.SAMPLE_ALPHA_TO_COVERAGE, GL.DITHER, GL.RASTERIZER_DISCARD].includes(cap)) unsupported((on ? 'enable ' : 'disable ') + nameOf(cap));
    if (on !== this.on.has(cap)) { on ? this.on.add(cap) : this.on.delete(cap); this.sk = null; }
  }
  enable(c) { this.flag(c, true); } disable(c) { this.flag(c, false); } isEnabled(c) { return this.on.has(c); }
  viewport(x, y, w, h) { this.vp = [x, y, w, h]; } scissor(x, y, w, h) { this.sc = [x, y, w, h]; } depthRange(n, f) { this.range = [n, f]; }
  blendFunc(s, d) { this.blendFuncSeparate(s, d, s, d); } blendFuncSeparate(...f) { this.bf = f; this.sk = null; }
  blendEquation(e) { this.blendEquationSeparate(e, e); } blendEquationSeparate(...e) { e.forEach(x => pick(this.M.eq, x, 'blend equation')); this.beq = e; this.sk = null; } blendColor(...c) { this.bcol = c; }
  colorMask(r, g, b, a) { this.mask = (r ? 1 : 0) | (g ? 2 : 0) | (b ? 4 : 0) | (a ? 8 : 0); this.sk = null; }
  depthMask(m) { this.dmask = !!m; this.sk = null; } depthFunc(f) { this.dfunc = f; this.sk = null; }
  cullFace(c) { this.cull = c; this.sk = null; } frontFace(f) { this.front = f; this.sk = null; }
  polygonOffset(f, u) { this.po = [f, u]; this.sk = null; } lineWidth(w) { if (w !== 1) unsupported('lineWidth ' + w); }
  faces(f) { return f === GL.FRONT ? [this.st[0]] : f === GL.BACK ? [this.st[1]] : this.st; }
  stencilFunc(f, r, m) { this.stencilFuncSeparate(GL.FRONT_AND_BACK, f, r, m); } stencilFuncSeparate(face, func, ref, vmask) { for (const s of this.faces(face)) Object.assign(s, { func, ref, vmask }); this.sk = null; }
  stencilOp(...o) { this.stencilOpSeparate(GL.FRONT_AND_BACK, ...o); } stencilOpSeparate(face, ...op) { for (const s of this.faces(face)) s.op = op; this.sk = null; }
  stencilMask(m) { this.stencilMaskSeparate(GL.FRONT_AND_BACK, m); } stencilMaskSeparate(face, m) { for (const s of this.faces(face)) s.wmask = m >>> 0; this.sk = null; }
  hint() {}                                                // (GL too may ignore it)
  pixelStorei(k, v) {
    if (![GL.UNPACK_ALIGNMENT, GL.UNPACK_ROW_LENGTH, GL.UNPACK_IMAGE_HEIGHT, GL.UNPACK_SKIP_PIXELS, GL.UNPACK_SKIP_ROWS, GL.UNPACK_SKIP_IMAGES, GL.UNPACK_FLIP_Y_WEBGL, GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, GL.UNPACK_COLORSPACE_CONVERSION_WEBGL,
      GL.PACK_ALIGNMENT, GL.PACK_ROW_LENGTH, GL.PACK_SKIP_PIXELS, GL.PACK_SKIP_ROWS].includes(k)) unsupported('pixelStorei ' + nameOf(k));
    this.store[k] = typeof v === 'boolean' ? +v : v;
  }
  stateKey() {
    if (this.sk) return this.sk;
    const o = this.on, b = o.has(GL.BLEND), s = o.has(GL.STENCIL_TEST), d = o.has(GL.DEPTH_TEST), p = o.has(GL.POLYGON_OFFSET_FILL);
    return this.sk = [this.mask, b ? this.bf.concat(this.beq) : '', d ? `${this.dfunc},${this.dmask}` : '', s ? this.st.map(x => [x.func, x.vmask, x.wmask, x.op]) : '', o.has(GL.CULL_FACE) ? this.cull : '', this.front, p ? this.po : '', o.has(GL.SAMPLE_ALPHA_TO_COVERAGE)].join('|');
  }

  // ---- programs
  createShader(type) { return handle(GPUShaderGL, { type, source: '', log: '' }); }
  shaderSource(h, s) { h.$.source = s; } getShaderSource(h) { return h.$.source; } compileShader() {}            // (translated at the link, with its partner)
  getShaderParameter(h, k) { return k === GL.COMPILE_STATUS ? !h.$.log : k === GL.SHADER_TYPE ? h.$.type : k === GL.DELETE_STATUS ? !!h.$.dead : unsupported('getShaderParameter ' + nameOf(k)); }
  getShaderInfoLog(h) { return h.$.log; } deleteShader(h) { if (h) h.$.dead = true; } isShader(h) { return h instanceof GPUShaderGL && !h.$.dead; }
  createProgram() { return handle(GPUProgram, new Program()); }
  attachShader(p, s) { p.$.shaders = [...p.$.shaders.filter(x => x.$.type !== s.$.type), s]; } detachShader(p, s) { p.$.shaders = p.$.shaders.filter(x => x !== s); } getAttachedShaders(p) { return [...p.$.shaders]; }
  bindAttribLocation(p, i, name) { p.$.binds.set(name, i); }
  linkProgram(h) { const p = h.$; p.link(this.device, e => { console.error('WebGPU layer:', e); this.error(GL.INVALID_OPERATION); }, q => this.warm(q)); if (!p.linked) this.bindVer++; }
  getProgramParameter(h, k) {
    const p = h.$;
    switch (k) {
      case GL.LINK_STATUS: return p.ok; case 0x91b1: return !p.linked || (p.b.ready && p.warm);       // COMPLETION_STATUS_KHR
      case GL.ACTIVE_UNIFORMS: return p.linked ? p.b.info.length : 0; case GL.ACTIVE_ATTRIBUTES: return p.linked ? p.attribs.length : 0;
      case GL.ATTACHED_SHADERS: return p.shaders.length; case GL.DELETE_STATUS: return !!p.dead; case GL.VALIDATE_STATUS: return p.ok; case GL.ACTIVE_UNIFORM_BLOCKS: return 0;
      default: return unsupported('getProgramParameter ' + nameOf(k));
    }
  }
  getProgramInfoLog(h) { return h.$.log || (h.$.linked ? h.$.b.errors || '' : ''); } validateProgram() {}
  deleteProgram(h) { if (h) { h.$.dead = true; if (this.prog !== h.$) { h.$.groups?.clear(); h.$.pipes?.clear(); } } } isProgram(h) { return h instanceof GPUProgram && !h.$.dead; }
  useProgram(h) { const p = h ? h.$ : null; if (p && !p.ok) return this.error(GL.INVALID_OPERATION, 'useProgram: not linked'); this.prog = p; }
  getActiveUniform(h, i) { const u = h.$.b.info[i]; return u ? { name: u.name, size: u.size, type: u.type } : null; }
  getActiveAttrib(h, i) { const a = h.$.attribs[i]; return a ? { name: a.name, size: 1, type: a.type } : null; }
  getAttribLocation(h, name) { return h.$.attribs?.find(a => a.name === name)?.location ?? -1; }
  getUniformLocation(h, name) {
    const p = h.$; if (!p.linked) { this.error(GL.INVALID_OPERATION, 'getUniformLocation: not linked'); return null; }
    const l = p.b.places.get(name); return l ? handle(GPUUniformLocation, { p, id: p.id, l }) : null;
  }
  getUniformBlockIndex() { return GL.INVALID_INDEX; }
  getUniform(h, loc) { return h.$.value(loc.$.l); }
  uni(loc, kind, n, v, cols, tr, from, count) {
    if (!loc) return;
    const o = loc.$, p = this.prog; if (!p || o.p !== p || o.id !== p.id) return this.error(GL.INVALID_OPERATION, 'a uniform of another program');
    if (!p.set(o.l, kind, n, v, cols, tr, from, count)) this.error(GL.INVALID_OPERATION, 'the uniform has another type or size');
  }

  // ---- drawing
  layoutOf(p, kinds) {
    const k = p.id + kinds; let l = p.pipes.get(k);
    if (l) return l;
    const b = p.b, entries = b.block ? [{ binding: 0, visibility: b.block, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: b.size } }] : [], list = kinds.split(',');
    b.samplers.forEach((s, i) => {
      const t = list[i];
      entries.push({ binding: s.texture, visibility: s.stage, texture: { sampleType: t, viewDimension: s.dim } },
        { binding: s.sampler, visibility: s.stage, sampler: { type: t === 'depth' ? 'comparison' : t === 'float' ? 'filtering' : 'non-filtering' } });
    });
    const group = this.device.createBindGroupLayout({ entries });
    p.pipes.set(k, l = { group, layout: this.device.createPipelineLayout({ bindGroupLayouts: [group] }) });
    return l;
  }
  /** the textures and samplers a draw reads, as a bind group (kept while nothing is bound anew) */
  textures(p, chunk) {
    const b = p.b;
    if (p.bg && p.bgVer === this.bindVer && p.bgChunk === chunk) return p.bg;
    const r = b.samplers.map((s, i) => this.sampled(p.units[i], s)), kinds = r.map(x => x.kind).join();
    const key = (chunk ? chunk.id : 0) + ':' + kinds + r.map(x => `${x.view.id},${x.sampler.id}`).join(';');
    let g = p.groups.get(key);
    if (!g) {
      const l = this.layoutOf(p, kinds), entries = b.block ? [{ binding: 0, resource: { buffer: chunk.b, size: b.size } }] : [];
      b.samplers.forEach((s, i) => entries.push({ binding: s.texture, resource: r[i].view.v }, { binding: s.sampler, resource: r[i].sampler.s }));
      if (p.groups.size > 500) p.groups.clear();
      p.groups.set(key, g = { g: this.device.createBindGroup({ layout: l.group, entries }), l, kinds, reads: r, stores: [...new Set(r.map(x => x.store))] });
    }
    p.bg = g; p.bgVer = this.bindVer; p.bgChunk = chunk;
    return g;
  }
  topology(mode) {
    return mode === GL.TRIANGLES ? 'triangle-list' : mode === GL.TRIANGLE_STRIP ? 'triangle-strip' : mode === GL.LINES ? 'line-list' : mode === GL.LINE_STRIP ? 'line-strip' : mode === GL.POINTS ? 'point-list' :
      unsupported('drawing ' + (mode === GL.LINE_LOOP ? 'LINE_LOOP' : mode === GL.TRIANGLE_FAN ? 'TRIANGLE_FAN' : mode));
  }
  /** a recipe (plain data: all of a pipeline but the program) as WebGPU takes it */
  described(p, { kinds, key, buffers, targets, ...rest }) {
    return { layout: this.layoutOf(p, kinds).layout, vertex: { module: p.b.modules[0], entryPoint: 'main', buffers }, fragment: { module: p.b.modules[1], entryPoint: 'main', targets }, ...rest };
  }
  /** the pipelines pipelines.json knows this program is drawn with, made on the browser's own threads; one it lacks is made at its first draw */
  warm(p) {
    const pipes = p.pipes;
    return Promise.all((this.known[p.b.hash] || []).map(async r => { try { const made = await this.device.createRenderPipelineAsync(this.described(p, r)); if (!pipes.has(r.key)) { made.recipe = JSON.stringify(r); pipes.set(r.key, made); } } catch (e) { console.warn('WebGPU layer: a pipeline of pipelines.json:', e.message); } }));
  }
  pipeline(p, group, plan, topo, t, strip) {
    const key = `${group.kinds}#${plan.key}#${topo}${strip || ''}#${t.key}#${this.stateKey()}`; let r = p.pipes.get(key);
    if (r && !r.recipe) return r;
    const o = this.on, M = this.M, tri = topo.startsWith('triangle'), b = p.b;
    const part = (s, d, e, alpha) => ({ operation: pick(M.eq, e, 'blend equation'), srcFactor: e === GL.MIN || e === GL.MAX ? 'one' : pick(M.fac, s, 'blend factor'), dstFactor: e === GL.MIN || e === GL.MAX ? 'one' : pick(M.fac, d, 'blend factor') });
    const blend = o.has(GL.BLEND) ? { color: part(this.bf[0], this.bf[1], this.beq[0]), alpha: part(this.bf[2], this.bf[3], this.beq[1]) } : null;
    const targets = t.color.map((c, i) => {
      if (!c) return null;
      const f = c.s.fmt, can = blend && (f.kind === 'float') && (f.t !== 'f32' || this.feat.has('float32-blendable') || unsupported('blending ' + f.name));
      return { format: f.gpu, writeMask: b.outs[i] ? this.mask & (f.rgb ? 7 : 15) : 0, ...(can && b.outs[i] ? { blend } : {}) };
    });
    let depthStencil;
    if (t.depth) {
      const f = t.depth.s.fmt, d = o.has(GL.DEPTH_TEST), s = o.has(GL.STENCIL_TEST) && f.stencil, po = tri && o.has(GL.POLYGON_OFFSET_FILL);
      const face = x => ({ compare: pick(M.cmp, x.func, 'stencilFunc'), failOp: pick(M.sten, x.op[0], 'stencilOp'), depthFailOp: pick(M.sten, x.op[1], 'stencilOp'), passOp: pick(M.sten, x.op[2], 'stencilOp') });
      if (s && (this.st[0].vmask !== this.st[1].vmask || this.st[0].wmask !== this.st[1].wmask || this.st[0].ref !== this.st[1].ref)) unsupported('stencil masks or references that differ by face');
      depthStencil = { format: f.gpu, depthWriteEnabled: d && this.dmask, depthCompare: d ? pick(M.cmp, this.dfunc, 'depthFunc') : 'always',
        ...(s ? { stencilFront: face(this.st[0]), stencilBack: face(this.st[1]), stencilReadMask: this.st[0].vmask >>> 0, stencilWriteMask: this.st[0].wmask >>> 0 } : {}),
        ...(po ? { depthBias: Math.round(this.po[1]), depthBiasSlopeScale: this.po[0] } : {}) };
    }
    const recipe = { kinds: group.kinds, key, buffers: plan.buffers, targets, primitive: { topology: topo, ...(strip ? { stripIndexFormat: strip } : {}), frontFace: this.front === GL.CCW ? 'cw' : 'ccw', cullMode: tri && o.has(GL.CULL_FACE) ? this.cull === GL.FRONT ? 'front' : 'back' : 'none' },
      ...(depthStencil ? { depthStencil } : {}), multisample: { count: t.samples, alphaToCoverageEnabled: t.samples > 1 && o.has(GL.SAMPLE_ALPHA_TO_COVERAGE) } };
    if (r && r.recipe === JSON.stringify(recipe)) r.recipe = null;       // (made ahead, and what this draw asks for: looked at once)
    else p.pipes.set(key, r = this.device.createRenderPipeline(this.described(p, recipe)));
    if (!this.recipes[b.hash]?.some(x => x.key === key)) (this.recipes[b.hash] ??= []).push(recipe);
    return r;
  }
  draw(mode, first, count, instances, index) {
    const p = this.prog; if (!p) return this.error(GL.INVALID_OPERATION, 'draw without a program');
    if (count <= 0 || instances <= 0) return;
    let topo = this.topology(mode); const o = this.on, t = this.target();
    if (!t || !(t.color.length || t.depth) || o.has(GL.RASTERIZER_DISCARD) || (o.has(GL.CULL_FACE) && this.cull === GL.FRONT_AND_BACK && topo.startsWith('triangle'))) return;
    if (mode === GL.POINTS && p.b.points) unsupported('gl_PointSize other than 1');
    // GL's flat varyings are the last vertex's and WebGPU's the first's: the same triangles and lines, each begun with its last vertex
    const turned = p.b.flat && mode !== GL.POINTS, from = topo;
    if (turned) topo = topo.startsWith('triangle') ? 'triangle-list' : 'line-list';
    const box = this.box(t), [vx, vy, vw, vh] = this.vp; if (!box || !vw || !vh) return;
    const plan = this.plan(p); if (plan.missing) return this.error(GL.INVALID_OPERATION, `vertex attribute ${plan.missing.missing} has no buffer, or the wrong kind`);
    // what WebGPU would refuse together with the whole frame, GL refuses for this draw alone
    const vb = [];
    for (const s of plan.slots) {
      if (s.generic !== undefined) { const r = this.room(16); new Uint8Array(r.c.u8.buffer, r.off, 16).set(new Uint8Array(this.generic[s.generic].buffer)); vb.push([r.c.b, r.off]); continue; }
      const n = s.step === 'instance' ? instances : index ? 0 : first + count;
      if (s.conv) { const c = this.converted(s.b, s.key, () => convertVertices(s.conv, s.b.data, s.size, s.from.stride, s.from.off)); if (n * s.size > c.count) return this.error(GL.INVALID_OPERATION, 'the vertex buffer is too short'); vb.push([c.b, 0]); continue; }
      if (s.off + (n ? (n - 1) * s.stride + s.end : 0) > s.b.size) return this.error(GL.INVALID_OPERATION, 'the vertex buffer is too short');
      vb.push([this.gpuBuffer(s.b), s.off]);
    }
    let ib = null, strip = '';
    if (index) {
      const e = this.vao.index, size = index.type === GL.UNSIGNED_INT ? 4 : index.type === GL.UNSIGNED_SHORT ? 2 : index.type === GL.UNSIGNED_BYTE ? 1 : unsupported('index type ' + nameOf(index.type));
      if (!e || index.offset % size || index.offset + count * size > e.size) return this.error(GL.INVALID_OPERATION, 'the index buffer is missing or too short');
      if (turned) { const c = this.converted(e, `turned${from}${size}:${index.offset}:${count}`, () => { let src = new [, Uint8Array, Uint16Array, , Uint32Array][size](e.data.buffer, e.data.byteOffset + index.offset, count); if (!from.endsWith('strip')) src = uncut(from, src); return lastFirst(from, src.length, src); }); ib = [c.b, 'uint32', 0]; count = c.count; }
      else if (size > 1) ib = [this.gpuBuffer(e), size === 4 ? 'uint32' : 'uint16', index.offset / size];
      else if (topo.endsWith('strip')) ib = [this.converted(e, 'u8', () => Uint16Array.from(e.data, x => x === 255 ? 65535 : x)).b, 'uint16', index.offset];
      else { const c = this.converted(e, `${topo}:${index.offset}:${count}`, () => uncut(topo, new Uint8Array(e.data.buffer, e.data.byteOffset + index.offset, count))); ib = [c.b, 'uint16', 0]; count = c.count; }
      if (topo.endsWith('strip')) strip = ib[1];
    } else if (turned) { const c = this.turned(from, count); ib = [c.b, 'uint32', 0]; count = lastFirst.count(from, count); }
    if (!count) return;
    if (p.b.block && (p.dirty || p.at?.serial !== this.serial)) {
      const r = this.room(p.b.size); if (p.bytes?.buffer !== p.values) p.bytes = new Uint8Array(p.values);
      r.c.u8.set(p.bytes, r.off); r.serial = this.serial; p.at = r; p.dirty = false;
    }
    const g = this.textures(p, p.b.block ? p.at.c : null);
    for (const a of [...t.color, t.depth]) if (a) for (const r of g.reads) if (r.store === a.s && a.l >= r.base && a.l < r.base + r.count) return this.error(GL.INVALID_OPERATION, 'a texture is read by the draw that writes it');
    const pipe = this.pipeline(p, g, plan, topo, t, strip), e = this.beginPass(t), S = this.set;
    for (const s of g.stores) this.used(s);
    if (S.pipe !== pipe) { e.setPipeline(pipe); S.pipe = pipe; }
    if (p.b.block) { if (S.bg !== g || S.off !== p.at.off) { e.setBindGroup(0, g.g, [p.at.off]); S.bg = g; S.off = p.at.off; } } else if (S.bg !== g) { e.setBindGroup(0, g.g); S.bg = g; }
    vb.forEach(([b, off], i) => { const h = S.vb[i]; if (!h || h[0] !== b || h[1] !== off) { e.setVertexBuffer(i, b, off); S.vb[i] = [b, off]; } });
    const v = `${vx},${vy},${vw},${vh},${this.range}`; if (S.vp !== v) { e.setViewport(vx, vy, vw, vh, this.range[0], this.range[1]); S.vp = v; }
    const c = box.join(); if (S.sc !== c) { e.setScissorRect(...box); S.sc = c; }
    if (o.has(GL.BLEND)) {
      const isA = f => f === GL.CONSTANT_ALPHA || f === GL.ONE_MINUS_CONSTANT_ALPHA, isC = f => f === GL.CONSTANT_COLOR || f === GL.ONE_MINUS_CONSTANT_COLOR, f = this.bf, k = this.bcol;
      if (f.some(isA) || f.some(isC)) {
        const a = isA(f[0]) || isA(f[1]); if (a && (isC(f[0]) || isC(f[1]))) unsupported('CONSTANT_COLOR with CONSTANT_ALPHA');
        const q = a ? [k[3], k[3], k[3], k[3]] : k, s = q.join(); if (S.bc !== s) { e.setBlendConstant(q); S.bc = s; }
      }
    }
    if (o.has(GL.STENCIL_TEST) && S.ref !== this.st[0].ref) { S.ref = this.st[0].ref; e.setStencilReference(S.ref & 255); }
    if (!ib) return e.draw(count, instances, first, 0);
    if (!S.ib || S.ib[0] !== ib[0] || S.ib[1] !== ib[1]) { e.setIndexBuffer(ib[0], ib[1]); S.ib = ib; }
    e.drawIndexed(count, instances, ib[2], index ? 0 : first, 0);
  }
  /** lastFirst()'s indices for the vertices 0, 1, 2 ...: one buffer a topology, as a shorter draw's are the beginning of a longer one's */
  turned(topo, n) {
    this.turn ??= {}; let c = this.turn[topo];
    if (!c || c.n < n) {
      if (c) { this.grave.push(c.b); this.later(); }
      n = Math.max(1024, 2 * n); const a = lastFirst(topo, n); c = this.turn[topo] = { n, b: this.device.createBuffer({ size: a.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST }) }; this.queue.writeBuffer(c.b, 0, a);
    }
    return c;
  }
  drawArrays(mode, first, n) { this.draw(mode, first, n, 1, null); }
  drawArraysInstanced(mode, first, n, k) { this.draw(mode, first, n, k, null); }
  drawElements(mode, n, type, offset) { this.draw(mode, 0, n, 1, { type, offset }); }
  drawElementsInstanced(mode, n, type, offset, k) { this.draw(mode, 0, n, k, { type, offset }); }
  drawRangeElements(mode, a, b, n, type, offset) { this.draw(mode, 0, n, 1, { type, offset }); }

  // ---- copies, the screen and reading back
  readImage() {
    const f = this.readFb || this.screen(); if (!f.screen && this.status(f) !== GL.FRAMEBUFFER_COMPLETE) { this.error(GL.INVALID_FRAMEBUFFER_OPERATION, 'reading a framebuffer that is not complete'); return null; }
    const i = f.screen ? 0 : f.read - GL.COLOR_ATTACHMENT0, a = f.read === GL.NONE ? null : f.color[i]; if (!a) { this.error(GL.INVALID_OPERATION, 'nothing to read from'); return null; }
    return { s: a.o.store, l: a.l, z: a.z, w: at(a.o.store.w, a.l), h: at(a.o.store.h, a.l) };
  }
  /** an image with one sample: itself, or its resolved copy (the recorded passes are ended) */
  single(r) {
    this.endPass(); if (r.s.samples === 1) return r;
    const n = this.newStore(r.s.fmt, '2d', r.w, r.h, 1, 1); this.blit.resolve(r.s, n.view('2d').v); this.used(n); this.drop(n);
    return { ...r, s: n, l: 0, z: 0 };
  }
  blitFramebuffer(sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1, bits, filter) {
    const t = this.target(); if (!t) return;
    const box = this.box(t), f = this.readFb || this.screen(), S = [sx0, sy0, sx1, sy1], D = [dx0, dy0, dx1, dy1]; if (!box) return;
    if (bits & GL.COLOR_BUFFER_BIT) {
      const r = this.readImage(); if (!r) return;
      const whole = r.s.samples > 1 && [...S, ...D].join() === [0, 0, r.w, r.h, 0, 0, r.w, r.h].join() && box[2] === r.w && box[3] === r.h && !t.color.some(c => c && (c.s.samples > 1 || c.s.fmt.gpu !== r.s.fmt.gpu || c.s.dim === '3d' || at(c.s.w, c.l) !== r.w || at(c.s.h, c.l) !== r.h));
      if (whole) { this.endPass(); for (const c of t.color) if (c) { this.blit.resolve(r.s, c.s.target(c.l, c.z).v); this.used(c.s); } }
      else { const from = this.single(r); for (const c of t.color) if (c) this.blit.copy(from, c, S, D, filter === GL.LINEAR, box); }
      if (t.screen) { this.shown = false; this.later(); }
    }
    if (bits & (GL.DEPTH_BUFFER_BIT | GL.STENCIL_BUFFER_BIT) && f.depth && t.depth) {
      const a = f.depth; this.endPass();
      this.blit.depth({ s: a.o.store, l: a.l, z: a.z, w: at(a.o.store.w, a.l), h: at(a.o.store.h, a.l) }, t, S, D, box, !!(bits & GL.DEPTH_BUFFER_BIT), !!(bits & GL.STENCIL_BUFFER_BIT));
    }
  }
  /** the default framebuffer onto the canvas.  It comes by itself at the end of a task that drew; call it before reading the canvas in the same task */
  present() {
    this.submit();                                         // (by itself: a frame WebGPU refuses leaves the last picture, not an empty canvas)
    const b = this.screen(), r = this.single({ s: b.color[0].o.store, l: 0, z: 0, w: b.w, h: b.h });
    const c = this.ctx.canvas; if (c.width !== b.w || c.height !== b.h) { c.width = b.w; c.height = b.h; }
    this.blit.present(r.s, this.ctx.getCurrentTexture(), this.attr.alpha && !this.attr.premultipliedAlpha);
    this.shown = true; this.submit(); this.page.transferFromImageBitmap(c.transferToImageBitmap());
  }
  /** a rectangle on its way to memory: done(bytes, rowBytes, x0, y0, w, h, fmt) after the next submission */
  copyOut(x, y, w, h, done) {
    const r = this.readImage(); if (!r) return null;
    const x0 = Math.max(0, x), y0 = Math.max(0, y), cw = Math.min(r.w, x + w) - x0, ch = Math.min(r.h, y + h) - y0, fmt = r.s.fmt;
    if (cw <= 0 || ch <= 0) return Promise.resolve(null);
    const s = this.single(r), row = Math.ceil(cw * fmt.bytes / 256) * 256, size = row * ch, b = this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    this.encoder().copyTextureToBuffer({ texture: s.s.t, mipLevel: s.l, origin: [x0, y0, s.z] }, { buffer: b, bytesPerRow: row, rowsPerImage: ch }, [cw, ch, 1]); this.used(s.s);
    return this.track(new Promise((res, rej) => this.after.push(() => b.mapAsync(GPUMapMode.READ).then(() => { done(new Uint8Array(b.getMappedRange()), row, x0 - x, y0 - y, cw, ch); b.unmap(); b.destroy(); res(); }).catch(rej))));
  }
  /** GL's readPixels into `out` (bytes), by way of copyOut */
  toMemory(x, y, w, h, format, type, out) {
    const r = this.readImage(); if (!r) return null;
    const k = packer(r.s.fmt, format, type); if (!k) { this.error(GL.INVALID_OPERATION, `readPixels of ${r.s.fmt.name} as ${nameOf(format)}, ${nameOf(type)}`); return null; }
    const S = this.store, a = S[GL.PACK_ALIGNMENT], stride = Math.ceil((S[GL.PACK_ROW_LENGTH] || w) * k.px / a) * a, skip = (S[GL.PACK_SKIP_ROWS] || 0) * stride + (S[GL.PACK_SKIP_PIXELS] || 0) * k.px;
    if (out.length < skip + (h - 1) * stride + w * k.px) { this.error(GL.INVALID_OPERATION, 'readPixels: the array is too small'); return null; }
    return this.copyOut(x, y, w, h, (b, row, ox, oy, cw, ch) => { for (let j = 0; j < ch; j++) k.row(b, j * row, out, skip + (oy + j) * stride + ox * k.px, cw); });
  }
  readPixels(x, y, w, h, format, type, out) {
    const b = this.buf.get(GL.PIXEL_PACK_BUFFER);
    if (!b) throw new Error('WebGPU layer: readPixels cannot wait for the GPU: use await gl.readPixelsAsync(x, y, w, h, format, type, out), or a PIXEL_PACK_BUFFER with a fence');
    if (typeof out !== 'number') return this.error(GL.INVALID_OPERATION, 'readPixels: a buffer is bound, and the last argument is no offset');
    const d = b.data, p = this.toMemory(x, y, w, h, format, type, d.subarray(out)); if (!p) return;
    b.reads++; p.then(() => b.reads--, () => b.reads--); b.stale = true;
  }
  async readPixelsAsync(x, y, w, h, format, type, out, off = 0) {
    const n = this.errors.length, p = this.toMemory(x, y, w, h, format, type, this.bytes(out, off, 0));
    if (!p) throw new Error('WebGPU layer: readPixelsAsync: ' + (this.errors.slice(n).map(nameOf).join() || 'INVALID_OPERATION'));
    this.flush(); await p;
    return out;
  }

  // ---- fences and timers
  fenceSync(what) {
    if (what !== GL.SYNC_GPU_COMMANDS_COMPLETE) unsupported('fenceSync ' + nameOf(what));
    this.flush(); const s = { done: false };
    Promise.all([this.queue.onSubmittedWorkDone(), ...this.maps]).then(() => { s.done = true; }, () => { s.done = true; });
    return handle(GPUSync, s);
  }
  getSyncParameter(h, k) { return k === GL.SYNC_STATUS ? h.$.done ? GL.SIGNALED : GL.UNSIGNALED : k === GL.OBJECT_TYPE ? GL.SYNC_FENCE : k === GL.SYNC_CONDITION ? GL.SYNC_GPU_COMMANDS_COMPLETE : k === GL.SYNC_FLAGS ? 0 : unsupported('getSyncParameter ' + nameOf(k)); }
  clientWaitSync(h) { return h.$.done ? GL.ALREADY_SIGNALED : GL.TIMEOUT_EXPIRED; }       // (no waiting: the answer comes on a later task)
  waitSync() {} deleteSync() {} isSync(h) { return h instanceof GPUSync; }
  createQuery() { return handle(GPUQueryGL, { done: false, ns: 0, begun: false }); }
  deleteQuery(h) { if (h && this.query === h.$) this.endQuery(0x88bf); }
  isQuery(h) { return h instanceof GPUQueryGL; }
  stamp(q, key) { this.endPass(); this.encoder().beginComputePass({ timestampWrites: { querySet: q.set.qs, [key]: key === 'beginningOfPassWriteIndex' ? 0 : 1 } }).end(); }
  beginQuery(target, h) {
    if (target !== 0x88bf || !this.feat.has('timestamp-query')) unsupported('beginQuery ' + (target === 0x88bf ? 'TIME_ELAPSED_EXT (no timestamps here)' : nameOf(target)));
    if (this.query) return this.error(GL.INVALID_OPERATION, 'beginQuery: one is running');
    const q = h.$, B = GPUBufferUsage, D = this.device;
    q.set = this.queryPool.pop() || { qs: D.createQuerySet({ type: 'timestamp', count: 2 }), r: D.createBuffer({ size: 16, usage: B.QUERY_RESOLVE | B.COPY_SRC }), m: D.createBuffer({ size: 16, usage: B.COPY_DST | B.MAP_READ }) };
    q.done = false; q.begun = true; this.query = q; this.stamp(q, 'beginningOfPassWriteIndex');
  }
  endQuery(target) {
    if (target !== 0x88bf) unsupported('endQuery ' + nameOf(target));
    const q = this.query, s = q?.set; if (!q) return this.error(GL.INVALID_OPERATION, 'endQuery: none is running');
    this.stamp(q, 'endOfPassWriteIndex'); this.query = null; const e = this.encoder();
    e.resolveQuerySet(s.qs, 0, 2, s.r, 0); e.copyBufferToBuffer(s.r, 0, s.m, 0, 16);
    this.after.push(() => this.track(s.m.mapAsync(GPUMapMode.READ).then(() => { const t = new BigUint64Array(s.m.getMappedRange()); q.ns = t[1] > t[0] ? Number(t[1] - t[0]) : 0; q.done = true; s.m.unmap(); this.queryPool.push(s); })));
  }
  getQuery(target, k) { if (target !== 0x88bf) unsupported('getQuery ' + nameOf(target)); return k === GL.CURRENT_QUERY ? this.query?.handle || null : k === 0x8864 ? 64 : unsupported('getQuery ' + nameOf(k)); }
  getQueryParameter(h, k) { const q = h.$; return k === GL.QUERY_RESULT_AVAILABLE ? q.done : k === GL.QUERY_RESULT ? q.ns : unsupported('getQueryParameter ' + nameOf(k)); }

  // ---- questions
  getError() { return this.errors.shift() ?? (this.lost ? GL.CONTEXT_LOST_WEBGL : GL.NO_ERROR); }
  isContextLost() { return this.lost; }
  getContextAttributes() { return this.lost ? null : { ...this.attr }; }
  getSupportedExtensions() {
    return ['EXT_color_buffer_float', 'EXT_color_buffer_half_float', 'EXT_texture_filter_anisotropic', 'KHR_parallel_shader_compile', 'WEBGL_debug_renderer_info', 'WEBGL_lose_context',
      ...(this.feat.has('float32-filterable') ? ['OES_texture_float_linear'] : []), ...(this.feat.has('float32-blendable') ? ['EXT_float_blend'] : []), ...(this.feat.has('timestamp-query') ? ['EXT_disjoint_timer_query_webgl2'] : [])];
  }
  getExtension(name) {
    if (!this.getSupportedExtensions().includes(name)) return null;
    switch (name) {
      case 'KHR_parallel_shader_compile': return { COMPLETION_STATUS_KHR: 0x91b1 };
      case 'WEBGL_debug_renderer_info': return { UNMASKED_VENDOR_WEBGL: 0x9245, UNMASKED_RENDERER_WEBGL: 0x9246 };
      case 'EXT_texture_filter_anisotropic': return { TEXTURE_MAX_ANISOTROPY_EXT: 0x84fe, MAX_TEXTURE_MAX_ANISOTROPY_EXT: 0x84ff };
      case 'EXT_disjoint_timer_query_webgl2': return { QUERY_COUNTER_BITS_EXT: 0x8864, TIME_ELAPSED_EXT: 0x88bf, TIMESTAMP_EXT: 0x8e28, GPU_DISJOINT_EXT: 0x8fbb, queryCounterEXT: () => unsupported('queryCounterEXT') };
      case 'WEBGL_lose_context': return { loseContext: () => this.device.destroy(), restoreContext: () => unsupported('restoreContext') };
      default: return {};
    }
  }
  getShaderPrecisionFormat(s, p) { return p >= GL.LOW_INT ? { rangeMin: 31, rangeMax: 30, precision: 0 } : { rangeMin: 127, rangeMax: 127, precision: 23 }; }
  getInternalformatParameter(target, f, k) { return k === GL.SAMPLES ? new Int32Array([4]) : unsupported('getInternalformatParameter ' + nameOf(k)); }
  getParameter(k) {
    const L = this.device.limits, i = this.adapter.info || {}, tex = x => this.units[this.unit].get(x)?.handle || null, o = x => x ? x.handle : null;
    switch (k) {
      case 0x9246: case GL.RENDERER: return ('WebGPU ' + [i.vendor, i.description || i.device || i.architecture].filter(Boolean).join(' ')).trim();
      case 0x9245: case GL.VENDOR: return i.vendor || 'WebGPU'; case GL.VERSION: return 'WebGL 2.0 (WebGPU layer)'; case GL.SHADING_LANGUAGE_VERSION: return 'WebGL GLSL ES 3.00 (WebGPU layer)';
      case GL.MAX_TEXTURE_IMAGE_UNITS: case GL.MAX_VERTEX_TEXTURE_IMAGE_UNITS: return 16; case GL.MAX_COMBINED_TEXTURE_IMAGE_UNITS: return 32;
      case GL.MAX_TEXTURE_SIZE: case GL.MAX_CUBE_MAP_TEXTURE_SIZE: case GL.MAX_RENDERBUFFER_SIZE: return L.maxTextureDimension2D; case GL.MAX_3D_TEXTURE_SIZE: return L.maxTextureDimension3D; case GL.MAX_ARRAY_TEXTURE_LAYERS: return L.maxTextureArrayLayers;
      case GL.MAX_DRAW_BUFFERS: case GL.MAX_COLOR_ATTACHMENTS: return Math.min(8, L.maxColorAttachments, L.maxColorAttachmentBytesPerSample >> 3); case GL.MAX_SAMPLES: return 4; case GL.MAX_VERTEX_ATTRIBS: return Math.min(16, L.maxVertexAttributes);
      case GL.MAX_VERTEX_UNIFORM_VECTORS: case GL.MAX_FRAGMENT_UNIFORM_VECTORS: return Math.min(4096, L.maxUniformBufferBindingSize / 16); case GL.MAX_VARYING_VECTORS: return Math.min(30, L.maxInterStageShaderVariables); case GL.MAX_UNIFORM_BUFFER_BINDINGS: return 0;
      case GL.MAX_VIEWPORT_DIMS: return new Int32Array([L.maxTextureDimension2D, L.maxTextureDimension2D]); case 0x84ff: return 16; case 0x8fbb: return false;
      case GL.ALIASED_POINT_SIZE_RANGE: case GL.ALIASED_LINE_WIDTH_RANGE: return new Float32Array([1, 1]);
      case GL.VIEWPORT: return new Int32Array(this.vp); case GL.SCISSOR_BOX: return new Int32Array(this.sc); case GL.DEPTH_RANGE: return new Float32Array(this.range);
      case GL.COLOR_CLEAR_VALUE: return new Float32Array(this.cc); case GL.DEPTH_CLEAR_VALUE: return this.cd; case GL.STENCIL_CLEAR_VALUE: return this.cs; case GL.BLEND_COLOR: return new Float32Array(this.bcol);
      case GL.COLOR_WRITEMASK: return [1, 2, 4, 8].map(b => !!(this.mask & b)); case GL.DEPTH_WRITEMASK: return this.dmask; case GL.DEPTH_FUNC: return this.dfunc; case GL.CULL_FACE_MODE: return this.cull; case GL.FRONT_FACE: return this.front;
      case GL.BLEND_SRC_RGB: return this.bf[0]; case GL.BLEND_DST_RGB: return this.bf[1]; case GL.BLEND_SRC_ALPHA: return this.bf[2]; case GL.BLEND_DST_ALPHA: return this.bf[3]; case GL.BLEND_EQUATION_RGB: return this.beq[0]; case GL.BLEND_EQUATION_ALPHA: return this.beq[1];
      case GL.BLEND: case GL.DEPTH_TEST: case GL.CULL_FACE: case GL.SCISSOR_TEST: case GL.STENCIL_TEST: case GL.POLYGON_OFFSET_FILL: return this.on.has(k);
      case GL.DRAW_FRAMEBUFFER_BINDING: return o(this.drawFb); case GL.READ_FRAMEBUFFER_BINDING: return o(this.readFb); case GL.RENDERBUFFER_BINDING: return o(this.rb);
      case GL.CURRENT_PROGRAM: return o(this.prog); case GL.VERTEX_ARRAY_BINDING: return o(this.vao === this.noVao ? null : this.vao); case GL.ACTIVE_TEXTURE: return GL.TEXTURE0 + this.unit;
      case GL.ARRAY_BUFFER_BINDING: return o(this.buf.get(GL.ARRAY_BUFFER)); case GL.ELEMENT_ARRAY_BUFFER_BINDING: return o(this.vao.index); case GL.PIXEL_PACK_BUFFER_BINDING: return o(this.buf.get(GL.PIXEL_PACK_BUFFER));
      case GL.TEXTURE_BINDING_2D: return tex(GL.TEXTURE_2D); case GL.TEXTURE_BINDING_3D: return tex(GL.TEXTURE_3D); case GL.TEXTURE_BINDING_CUBE_MAP: return tex(GL.TEXTURE_CUBE_MAP); case GL.TEXTURE_BINDING_2D_ARRAY: return tex(GL.TEXTURE_2D_ARRAY);
      case GL.IMPLEMENTATION_COLOR_READ_FORMAT: return GL.RGBA; case GL.IMPLEMENTATION_COLOR_READ_TYPE: { const r = this.readImage(); return !r || r.s.fmt.t === 'u8' ? GL.UNSIGNED_BYTE : r.s.fmt.t === 'f16' ? GL.HALF_FLOAT : GL.FLOAT; }
      case GL.SAMPLES: return (this.drawFb ? this.drawFb.color[0]?.o.store?.samples : this.attr.antialias ? 4 : 1) > 1 ? 4 : 0;
      default: if (Object.hasOwn(this.store, k) || [GL.UNPACK_ROW_LENGTH, GL.UNPACK_SKIP_ROWS, GL.UNPACK_SKIP_PIXELS, GL.UNPACK_SKIP_IMAGES, GL.UNPACK_IMAGE_HEIGHT, GL.UNPACK_FLIP_Y_WEBGL, GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL].includes(k)) return this.store[k] || 0; return unsupported('getParameter ' + nameOf(k));
    }
  }
}

if (GL) {
  // uniform1f ... uniformMatrix4x3fv
  const P = Layer.prototype, def = (k, f) => Object.defineProperty(P, k, { value: f, writable: true, configurable: true });
  for (const n of [1, 2, 3, 4]) for (const [s, kind] of [['f', 'f'], ['i', 'i'], ['ui', 'u']]) {
    def(`uniform${n}${s}`, function (l, ...v) { this.uni(l, kind, n, v); }); def(`uniform${n}${s}v`, function (l, v, o, c) { this.uni(l, kind, n, v, 0, false, o, c); });
  }
  for (const n of [2, 3, 4]) def(`uniformMatrix${n}fv`, function (l, tr, v, o, c) { this.uni(l, 'f', n, v, n, tr, o, c); });
  // everything else a WebGL2 context has says its name
  for (const C of [GL, globalThis.WebGLRenderingContext]) for (const k of Object.getOwnPropertyNames(C?.prototype || {}))
    if (k !== 'constructor' && !Object.hasOwn(P, k) && typeof Object.getOwnPropertyDescriptor(C.prototype, k).value === 'function') def(k, () => unsupported(k));
}
