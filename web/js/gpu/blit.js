// The layer's own draws: mipmaps, scaled copies, resolves, clears of a part, and the picture on the canvas.
import { unsupported } from './formats.js';

const VS = `struct P { m: vec4f, b: vec4f, z: vec4f };
@group(0) @binding(0) var<uniform> P0: P;
@vertex fn v(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, P0.z.y, 1.0); }
`;
// m: pixel -> source pixel (scale, offset); b: the source's bounds; z.x: the source's slice, as a coordinate (linear) or an index
const MOVE = (vol, linear) => `@group(0) @binding(1) var t: texture_${vol ? 3 : 2}d<f32>; @group(0) @binding(2) var s: sampler;
@fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let q = p.xy * P0.m.xy + P0.m.zw; if (any(q < P0.b.xy) || any(q >= P0.b.zw)) { discard; }
  return ${linear ? `textureSampleLevel(t, s, ${vol ? 'vec3f(q / vec2f(textureDimensions(t).xy), P0.z.x)' : 'q / vec2f(textureDimensions(t))'}, 0.0)` : `textureLoad(t, ${vol ? 'vec3i(vec2i(floor(q)), i32(P0.z.x))' : 'vec2i(floor(q))'}, 0)`}; }`;
const DEPTH = ms => `@group(0) @binding(1) var t: texture_depth_${ms ? 'multisampled_' : ''}2d;
@fragment fn f(@builtin(position) p: vec4f) -> @builtin(frag_depth) f32 {
  let q = p.xy * P0.m.xy + P0.m.zw; if (any(q < P0.b.xy) || any(q >= P0.b.zw)) { discard; }
  return textureLoad(t, vec2i(floor(q)), 0); }`;
const SHOW = pre => `@group(0) @binding(1) var t: texture_2d<f32>;
@fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let c = textureLoad(t, vec2i(i32(p.x), i32(textureDimensions(t).y) - 1 - i32(p.y)), 0); return ${pre ? 'vec4f(c.rgb * c.a, c.a)' : 'c'}; }`;
const at = (x, l) => Math.max(1, x >> l);

export class Blit {
  constructor(gl) { this.gl = gl; this.pipes = new Map(); this.groups = new Map(); }
  get linear() { return this.lin ||= this.gl.device.createSampler({ magFilter: 'linear', minFilter: 'linear' }); }
  layout(kind) {                                           // '2d' | '3d' | 'depth' | 'depth-ms' | 'none'
    let l = this.groups.get(kind); if (l) return l;
    const e = [{ binding: 0, visibility: 3, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 48 } }];
    if (kind !== 'none') e.push({ binding: 1, visibility: 2, texture: { sampleType: kind.startsWith('depth') ? 'depth' : 'float', viewDimension: kind === '3d' ? '3d' : '2d', multisampled: kind === 'depth-ms' } });
    if (kind === '2d' || kind === '3d') e.push({ binding: 2, visibility: 2, sampler: { type: 'filtering' } });
    const g = this.gl.device.createBindGroupLayout({ entries: e });
    this.groups.set(kind, l = { g, p: this.gl.device.createPipelineLayout({ bindGroupLayouts: [g] }) });
    return l;
  }
  pipe(key, kind, code, o) {
    let p = this.pipes.get(key); if (p) return p;
    const d = this.gl.device, module = d.createShaderModule({ code: VS + code() }); o = o();
    this.pipes.set(key, p = d.createRenderPipeline({ layout: this.layout(kind).p, vertex: { module, entryPoint: 'v' }, fragment: { module, entryPoint: 'f', targets: o.targets || [] }, primitive: { topology: 'triangle-list' }, ...(o.depthStencil ? { depthStencil: o.depthStencil } : {}), multisample: { count: o.samples || 1 } }));
    return p;
  }
  /** one triangle over the box of a pass */
  quad(pass, pipe, kind, view, params, box) {
    const r = this.gl.room(48); r.c.f32.set(params, r.off / 4);
    const e = [{ binding: 0, resource: { buffer: r.c.b, size: 48 } }]; if (view) e.push({ binding: 1, resource: view }); if (kind === '2d' || kind === '3d') e.push({ binding: 2, resource: this.linear });
    pass.setPipeline(pipe); pass.setBindGroup(0, this.gl.device.createBindGroup({ layout: this.layout(kind).g, entries: e }), [r.off]);
    if (box) pass.setScissorRect(...box);
    pass.draw(3);
  }
  onto(view, slice, loadOp = 'load') { return this.gl.encoder().beginRenderPass({ colorAttachments: [{ view, ...(slice === undefined ? {} : { depthSlice: slice }), loadOp, storeOp: 'store', ...(loadOp === 'clear' ? { clearValue: [0, 0, 0, 0] } : {}) }] }); }

  /** level l of every layer or slice, from the level above it */
  mip(s, l) {
    const vol = s.dim === '3d', n = vol ? at(s.d, l) : s.d, w = at(s.w, l), h = at(s.h, l), W = at(s.w, l - 1), H = at(s.h, l - 1), kind = vol ? '3d' : '2d';
    const pipe = this.pipe(`move ${kind} 1 ${s.fmt.gpu}`, kind, () => MOVE(vol, true), () => ({ targets: [{ format: s.fmt.gpu }] }));
    for (let z = 0; z < n; z++) {
      const pass = this.onto(s.target(l, z).v, vol ? z : undefined);
      this.quad(pass, pipe, kind, vol ? s.view('3d', l - 1).v : s.target(l - 1, z).v, [W / w, H / h, 0, 0, -1, -1, W + 1, H + 1, (z + .5) / n, 0, 0, 0]);
      pass.end();
    }
  }
  /** r: { s, l, z, w, h } into c: { s, l, z }, rectangle to rectangle; box: the scissor */
  copy(r, c, S, D, linear, box) {
    const g = this.gl, w = at(c.s.w, c.l), h = at(c.s.h, c.l), B = box || [0, 0, w, h], same = S[2] - S[0] === D[2] - D[0] && S[3] - S[1] === D[3] - D[1] && D[2] > D[0] && D[3] > D[1];
    if (same && r.s.fmt.gpu === c.s.fmt.gpu && c.s.samples === 1 && (!c.s.fmt.rgb || r.s.fmt.rgb)) {
      const dx = D[0] - S[0], dy = D[1] - S[1], x0 = Math.max(S[0], 0, B[0] - dx), y0 = Math.max(S[1], 0, B[1] - dy), x1 = Math.min(S[2], r.w, B[0] + B[2] - dx), y1 = Math.min(S[3], r.h, B[1] + B[3] - dy);
      if (x1 <= x0 || y1 <= y0) return;
      g.endPass(); g.encoder().copyTextureToTexture({ texture: r.s.t, mipLevel: r.l, origin: [x0, y0, r.z] }, { texture: c.s.t, mipLevel: c.l, origin: [x0 + dx, y0 + dy, c.z] }, [x1 - x0, y1 - y0, 1]);
      g.used(r.s); g.used(c.s); return;
    }
    if (r.s.fmt.kind !== 'float' || c.s.fmt.kind !== 'float') unsupported(`a copy of ${r.s.fmt.name} to ${c.s.fmt.name}`);
    if (c.s.samples > 1) unsupported('a copy into a multisampled picture');
    const x0 = Math.max(B[0], Math.min(D[0], D[2])), y0 = Math.max(B[1], Math.min(D[1], D[3])), x1 = Math.min(B[0] + B[2], Math.max(D[0], D[2])), y1 = Math.min(B[1] + B[3], Math.max(D[1], D[3]));
    if (x1 <= x0 || y1 <= y0) return;
    const vol = r.s.dim === '3d', kind = vol ? '3d' : '2d', lin = linear && (r.s.fmt.t !== 'f32' || g.feat.has('float32-filterable'));
    const pipe = this.pipe(`move ${kind} ${+lin} ${c.s.fmt.gpu}${c.s.fmt.rgb ? '!' : ''}`, kind, () => MOVE(vol, lin), () => ({ targets: [{ format: c.s.fmt.gpu, writeMask: c.s.fmt.rgb ? 7 : 15 }] }));
    g.endPass(); const pass = this.onto(c.s.target(c.l, c.z).v, c.s.dim === '3d' ? c.z : undefined);
    this.quad(pass, pipe, kind, vol ? r.s.view('3d', r.l).v : r.s.target(r.l, r.z).v, [...this.map(S, D), 0, 0, r.w, r.h, vol && lin ? (r.z + .5) / at(r.s.d, r.l) : r.z, 0, 0, 0], [x0, y0, x1 - x0, y1 - y0]);
    pass.end(); g.used(r.s); g.used(c.s);
  }
  map(S, D) { const kx = (S[2] - S[0]) / (D[2] - D[0]), ky = (S[3] - S[1]) / (D[3] - D[1]); return [kx, ky, S[0] - D[0] * kx, S[1] - D[1] * ky]; }
  /** every pixel's samples to one */
  resolve(s, view) {
    if (!['u8', 'f16', 'packed'].includes(s.fmt.t) || s.fmt.kind !== 'float') unsupported('resolving ' + s.fmt.name);
    this.gl.encoder().beginRenderPass({ colorAttachments: [{ view: s.target(0, 0).v, resolveTarget: view, loadOp: 'load', storeOp: 'store' }] }).end(); this.gl.used(s);
  }
  depth(r, t, S, D, box, d, st) {
    const g = this.gl, c = t.depth, whole = [...S, ...D].join() === [0, 0, r.w, r.h, 0, 0, t.w, t.h].join() && r.w === t.w && r.h === t.h && box[2] === t.w && box[3] === t.h;
    if (r.s.fmt.gpu !== c.s.fmt.gpu) return g.error(0x502, 'a depth copy between formats');
    if (whole && r.s.samples === c.s.samples && (!r.s.fmt.stencil || (d && st))) g.encoder().copyTextureToTexture({ texture: r.s.t, mipLevel: r.l, origin: [0, 0, r.z] }, { texture: c.s.t, mipLevel: c.l, origin: [0, 0, c.z] }, [r.w, r.h, 1]);
    else {
      if (st && r.s.fmt.stencil) unsupported('a stencil copy of a part or of samples');
      if (c.s.samples > 1) unsupported('a depth copy into a multisampled picture');
      const ms = r.s.samples > 1, kind = ms ? 'depth-ms' : 'depth', pipe = this.pipe(`${kind} ${c.s.fmt.gpu}`, kind, () => DEPTH(ms), () => ({ depthStencil: { format: c.s.fmt.gpu, depthWriteEnabled: true, depthCompare: 'always' } }));
      const x0 = Math.max(box[0], Math.min(D[0], D[2])), y0 = Math.max(box[1], Math.min(D[1], D[3])), x1 = Math.min(box[0] + box[2], Math.max(D[0], D[2])), y1 = Math.min(box[1] + box[3], Math.max(D[1], D[3])); if (x1 <= x0 || y1 <= y0) return;
      const from = r.s.t.createView({ dimension: '2d', baseMipLevel: r.l, mipLevelCount: 1, baseArrayLayer: r.z, arrayLayerCount: 1, aspect: 'depth-only' });
      const pass = g.encoder().beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: c.s.target(c.l, c.z).v, depthLoadOp: 'load', depthStoreOp: 'store', ...(c.s.fmt.stencil ? { stencilLoadOp: 'load', stencilStoreOp: 'store' } : {}) } });
      this.quad(pass, pipe, kind, from, [...this.map(S, D), 0, 0, r.w, r.h, 0, 0, 0, 0], [x0, y0, x1 - x0, y1 - y0]); pass.end();
    }
    g.used(r.s); g.used(c.s);
  }
  /** a clear that the pass itself cannot do: a part of the target, or some channels */
  clear(t, box, c, mask, smask) {
    const g = this.gl, pass = g.beginPass(t), depth = c.depth !== undefined, stencil = c.stencil !== undefined, draw = (i, v) => {
      const key = `clear ${i} ${t.key} ${mask} ${i < 0 ? `${depth} ${stencil} ${smask}` : ''}`;
      const pipe = this.pipe(key, 'none', () => i < 0 ? '@fragment fn f() {}' : `@fragment fn f() -> @location(${i}) vec4f { return P0.m; }`, () => ({
        samples: t.samples, targets: t.color.map((a, k) => a ? { format: a.s.fmt.gpu, writeMask: k === i ? mask & (a.s.fmt.rgb ? 7 : 15) : 0 } : null),
        ...(t.depth ? { depthStencil: { format: t.depth.s.fmt.gpu, depthWriteEnabled: i < 0 && depth, depthCompare: 'always', ...(i < 0 && stencil ? { stencilFront: { passOp: 'replace' }, stencilBack: { passOp: 'replace' }, stencilWriteMask: smask } : {}) } } : {}) }));
      if (i < 0 && stencil) pass.setStencilReference(c.stencil);
      pass.setViewport(0, 0, t.w, t.h, 0, 1); this.quad(pass, pipe, 'none', null, [...v, 0, 0, 0, 0, 0, depth ? c.depth : 0, 0, 0], box);
    };
    c.color.forEach((v, i) => { if (!v) return; if (t.color[i].s.fmt.kind !== 'float') unsupported('clearing a part of ' + t.color[i].s.fmt.name); draw(i, v); });
    if (depth || stencil) draw(-1, [0, 0, 0, 0]);
    g.set = { pipe: null, bg: null, off: -1, vp: '', sc: '', bc: '', ref: -1, vb: [], ib: null };
  }
  present(s, texture, premultiply) {
    const g = this.gl, pipe = this.pipe(`show ${texture.format} ${premultiply}`, 'show', () => SHOW(premultiply), () => ({ targets: [{ format: texture.format }] }));
    const pass = this.onto(texture.createView(), undefined, 'clear'); this.quad(pass, pipe, 'show', s.view('2d').v, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); pass.end(); g.used(s);
  }
}
