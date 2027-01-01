// Each case is one function of a GL context.  The page runs it on WebGL2 and on the layer and compares what it returns:
// { data, ch } with ch numbers a pixel (or an array of them).  `h` has the few helpers that both sides need.
export const FULL = `#version 300 es
out vec2 uv; void main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); uv = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0); }`;
const HEAD = '#version 300 es\nprecision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D; precision highp samplerCube; precision highp sampler2DArray; precision highp sampler2DShadow; precision highp isampler2D; precision highp usampler2D;\n';
const fs = body => HEAD + 'in vec2 uv; out vec4 o;\n' + body;

export function helpers(gl) {
  const h = {
    prog(v, f) {
      const p = gl.createProgram();
      for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); gl.attachShader(p, x); }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getAttachedShaders(p).map(s => gl.getShaderInfoLog(s)).join('') + gl.getProgramInfoLog(p));
      gl.useProgram(p); return p;
    },
    u: (p, n) => gl.getUniformLocation(p, n),
    tex(target, filter = gl.NEAREST, wrap = gl.CLAMP_TO_EDGE) {
      const t = gl.createTexture(); gl.bindTexture(target, t);
      gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, filter === gl.NEAREST ? filter : gl.LINEAR);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(target, k, wrap);
      return t;
    },
    /** a framebuffer with new textures of these formats (null: a gap); depth: a renderbuffer's format */
    fb(w, hh, formats = [gl.RGBA8], depth = 0) {
      const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); f.tex = [];
      const keep = gl.getParameter(gl.TEXTURE_BINDING_2D);
      formats.forEach((x, i) => { if (!x) return; f.tex[i] = h.tex(gl.TEXTURE_2D); gl.texStorage2D(gl.TEXTURE_2D, 1, x, w, hh); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, f.tex[i], 0); });
      gl.bindTexture(gl.TEXTURE_2D, keep);
      if (depth) { const r = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r); gl.renderbufferStorage(gl.RENDERBUFFER, depth, w, hh); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, depth === gl.DEPTH24_STENCIL8 ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, r); }
      gl.drawBuffers(formats.map((x, i) => x ? gl.COLOR_ATTACHMENT0 + i : gl.NONE));
      const s = gl.checkFramebufferStatus(gl.FRAMEBUFFER); if (s !== gl.FRAMEBUFFER_COMPLETE) throw new Error('framebuffer 0x' + s.toString(16));
      gl.viewport(0, 0, w, hh); return f;
    },
    full() { gl.drawArrays(gl.TRIANGLES, 0, 3); },
    async read(x, y, w, hh, type = gl.UNSIGNED_BYTE, format = gl.RGBA) {
      const n = w * hh * 4, out = type === gl.FLOAT ? new Float32Array(n) : type === gl.INT ? new Int32Array(n) : type === gl.UNSIGNED_INT ? new Uint32Array(n) : type === gl.HALF_FLOAT ? new Uint16Array(n) : new Uint8Array(n);
      if (gl.isWebGPU) await gl.readPixelsAsync(x, y, w, hh, format, type, out); else gl.readPixels(x, y, w, hh, format, type, out);
      return { data: out, ch: 4 };
    },
    buf(data, target = gl.ARRAY_BUFFER, usage = gl.STATIC_DRAW) { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, usage); return b; },
    attr(i, n, type = gl.FLOAT, norm = false, stride = 0, off = 0) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, type, norm, stride, off); },
    rnd(seed) { let s = seed >>> 0; return () => { s = s + 0x6D2B79F5 >>> 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; },
    bytes(n, seed = 1) { const r = h.rnd(seed); return Uint8Array.from({ length: n }, () => r() * 256); },
    floats(n, seed = 1, k = 1) { const r = h.rnd(seed); return Float32Array.from({ length: n }, () => (r() - .3) * k); },
    /** the picture of a texture, sampled over the whole target */
    show(body, uniforms) { const p = h.prog(FULL, fs(body)); if (uniforms) uniforms(p); h.full(); return p; },
  };
  return h;
}

const SHOW2D = 'uniform sampler2D t; uniform vec4 k; void main(){ o = texture(t, uv * k.xy + k.zw); }';
const tri = new Float32Array([-.8, -.7, 0, .9, -.5, 0, -.1, .8, 0]);
const POS = '#version 300 es\nlayout(location = 0) in vec3 p; uniform vec4 m; out vec2 uv; void main(){ uv = p.xy; gl_Position = vec4(p.xy * m.x + m.yz, p.z + m.w, 1.0); }';

export const cases = {
  // ---- clearing and the first draws
  async clear_texture(gl, h) { h.fb(16, 8); gl.clearColor(.2, .4, .6, .8); gl.clear(gl.COLOR_BUFFER_BIT); return h.read(0, 0, 16, 8); },
  async clear_part(gl, h) {
    h.fb(32, 32, [gl.RGBA8], gl.DEPTH_COMPONENT24); gl.clearColor(.1, .2, .3, .4); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(5, 3, 9, 20); gl.colorMask(true, false, true, false); gl.clearColor(.9, .8, .7, .6); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.colorMask(true, true, true, true); gl.scissor(-4, 20, 20, 40); gl.clearColor(1, 0, 0, 1); gl.clearDepth(.25); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.DEPTH_TEST); gl.colorMask(false, true, false, false); h.show('void main(){ o = vec4(uv, 1.0, 1.0); }'); return h.read(0, 0, 32, 32);
  },
  async clear_buffers(gl, h) {
    const f = h.fb(8, 8, [gl.RGBA16F, null, gl.RG16F, gl.RGBA8]); gl.clearBufferfv(gl.COLOR, 0, [1.5, -2, 300, .1]); gl.clearBufferfv(gl.COLOR, 2, new Float32Array([7, 8, 9, 10])); gl.clearBufferfv(gl.COLOR, 3, [0, 0, 1, .5]); gl.clearBufferfv(gl.COLOR, 0, [2.5, -2, 300, .1]);
    const out = []; for (const i of [0, 2]) { gl.readBuffer(gl.COLOR_ATTACHMENT0 + i); out.push(await h.read(0, 0, 8, 8, gl.FLOAT)); } gl.readBuffer(gl.COLOR_ATTACHMENT3); out.push(await h.read(0, 0, 8, 8)); return out;
  },
  async fragcoord(gl, h) { h.fb(33, 17, [gl.RGBA32F]); h.show('void main(){ o = vec4(gl_FragCoord.xy, uv); }'); return h.read(0, 0, 33, 17, gl.FLOAT); },
  async derivatives(gl, h) { h.fb(32, 32, [gl.RGBA32F]); h.show('void main(){ vec2 q = gl_FragCoord.xy; float f = q.x * q.x * 0.1 + q.y * q.y * 0.3; o = vec4(dFdx(f), dFdy(f), fwidth(f), dFdy(uv.y)); }'); return h.read(0, 0, 32, 32, gl.FLOAT); },
  async viewport_scissor(gl, h) {
    h.fb(64, 48); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); const p = h.show('void main(){ o = vec4(uv, 0.3, 1.0); }');
    gl.clear(gl.COLOR_BUFFER_BIT); gl.viewport(7, 5, 40, 30); h.full(); gl.viewport(-10, 20, 100, 60); gl.enable(gl.SCISSOR_TEST); gl.scissor(30, 30, 90, 9); h.full(); return h.read(0, 0, 64, 48);
  },
  async triangle_edges(gl, h) { h.fb(97, 61); const p = h.prog(POS, fs('void main(){ o = vec4(uv * 0.5 + 0.5, 0.0, 1.0); }')); h.buf(tri); h.attr(0, 3); gl.uniform4f(h.u(p, 'm'), 1, .01, .02, 0); gl.drawArrays(gl.TRIANGLES, 0, 3); return h.read(0, 0, 97, 61); },
  async cull_and_facing(gl, h) {
    h.fb(64, 64); const p = h.prog(POS, fs('uniform float c; void main(){ o = vec4(gl_FrontFacing ? 1.0 : 0.3, c, 0.5, 1.0); }')), m = h.u(p, 'm'), c = h.u(p, 'c'); h.buf(new Float32Array([...tri, ...tri.slice(0, 3), ...tri.slice(6, 9), ...tri.slice(3, 6)])); h.attr(0, 3);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); let i = 0;
    for (const cull of [0, gl.BACK, gl.FRONT, gl.FRONT_AND_BACK]) for (const ff of [gl.CCW, gl.CW]) for (const first of [0, 3]) { cull ? (gl.enable(gl.CULL_FACE), gl.cullFace(cull)) : gl.disable(gl.CULL_FACE); gl.frontFace(ff); gl.uniform4f(m, .22, (i % 4) * .5 - .75, Math.floor(i / 4) * .5 - .75, 0); gl.uniform1f(c, i / 16); gl.drawArrays(gl.TRIANGLES, first, 3); i++; }
    return h.read(0, 0, 64, 64);
  },
  async strips_lines_points(gl, h) {
    h.fb(40, 40); const p = h.prog(POS.replace('gl_Position', 'gl_PointSize = 1.0; gl_Position'), fs('void main(){ o = vec4(1.0, uv * 0.5 + 0.5, 1.0); }')); gl.uniform4f(h.u(p, 'm'), 1, 0, 0, 0);
    h.buf(new Float32Array([-.9, -.9, 0, -.2, -.9, 0, -.9, -.2, 0, -.2, -.2, 0, .1, .1, 0, .9, .1, 0, .1, .9, 0, .775, .825, 0, .525, .575, 0])); h.attr(0, 3);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); gl.drawArrays(gl.LINES, 4, 2); gl.drawArrays(gl.POINTS, 6, 3); return h.read(0, 0, 40, 40);
  },
  // one list of byte indices drawn as triangles and as a strip, in both orders: 255 cuts both
  async byte_indices(gl, h) {
    h.fb(64, 32); const p = h.prog(POS, fs('void main(){ o = vec4(1.0, uv * 0.5 + 0.5, 1.0); }')); gl.uniform4f(h.u(p, 'm'), 1, 0, 0, 0);
    const v = new Float32Array(256 * 3); [[0, -.9, -.9], [1, -.1, -.9], [2, -.9, -.1], [3, .1, .1], [4, .9, .1], [5, .1, .9], [255, -.5, .9]].forEach(([i, x, y]) => v.set([x, y, 0], 3 * i)); h.buf(v); h.attr(0, 3);
    [[gl.TRIANGLES, gl.TRIANGLE_STRIP], [gl.TRIANGLE_STRIP, gl.TRIANGLES]].forEach((order, k) => {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 1, 2, 255, 3, 4, 5]), gl.STATIC_DRAW);
      order.forEach((m, i) => { gl.viewport(32 * k + 16 * i, 0, 16, 32); gl.drawElements(m, m === gl.TRIANGLES ? 6 : 7, gl.UNSIGNED_BYTE, 0); });
    });
    const out = [await h.read(0, 0, 64, 32)];
    // and with a flat varying, whose lists are turned round
    h.fb(32, 32); const q = h.prog('#version 300 es\nin vec3 a; flat out vec3 k; void main(){ k = a * .5 + .5; gl_Position = vec4(a, 1.0); }', HEAD + 'flat in vec3 k; out vec4 o; void main(){ o = vec4(k.xy, 1.0, 1.0); }');
    h.buf(v); h.attr(gl.getAttribLocation(q, 'a'), 3); gl.useProgram(q); gl.viewport(0, 0, 32, 32); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 1, 255, 3, 4, 5]), gl.STATIC_DRAW); gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_BYTE, 0);
    out.push(await h.read(0, 0, 32, 32)); return out;
  },
  // ---- uniforms and arithmetic
  async uniforms(gl, h) {
    h.fb(40, 1, [gl.RGBA32F]);
    const p = h.show(`struct L { vec3 d; float k; vec2 s; mat3 m; }; uniform L l[2]; uniform L one; uniform mat2 m2; uniform mat3 m3; uniform mat4 m4; uniform float fa[5]; uniform vec2 v2a[3]; uniform vec3 v3a[3]; uniform vec4 v4a[2];
      uniform bool b; uniform bvec3 b3; uniform int i; uniform ivec2 iv; uniform ivec3 iv3; uniform uint un; uniform uvec4 uv4; uniform int ia[3]; uniform vec3 v3; uniform float f; uniform mat4 m4a[2];
      void main(){ int x = int(gl_FragCoord.x); o = vec4(-1.0);
      if (x < 2) o = vec4(m2[x], 0.0, 0.0); else if (x < 5) o = vec4(m3[x - 2], 0.0); else if (x < 9) o = m4[x - 5]; else if (x < 14) o = vec4(fa[x - 9]); else if (x < 17) o = vec4(v2a[x - 14], 0.0, 0.0);
      else if (x < 20) o = vec4(v3a[x - 17], f); else if (x < 22) o = v4a[x - 20]; else if (x == 22) o = vec4(b ? 1.0 : 0.0, b3.x ? 1.0 : 0.0, b3.y ? 1.0 : 0.0, b3.z ? 1.0 : 0.0); else if (x == 23) o = vec4(i, iv, un); else if (x == 24) o = vec4(iv3, f); else if (x == 25) o = vec4(uv4);
      else if (x == 26) o = vec4(ia[0], ia[1], ia[2], 0); else if (x == 27) o = vec4(v3, f); else if (x < 30) o = vec4(l[x - 28].d, l[x - 28].k); else if (x < 32) o = vec4(l[x - 30].s, l[x - 30].m[1].xy); else if (x == 32) o = vec4(one.d + one.m[2], one.k + one.s.y); else if (x < 37) o = m4a[1][x - 33]; }`);
    const u = n => h.u(p, n), seq = (n, a) => Float32Array.from({ length: n }, (_, i) => a + i * .5);
    gl.uniformMatrix2fv(u('m2'), false, seq(4, 1)); gl.uniformMatrix3fv(u('m3'), false, seq(9, 10)); gl.uniformMatrix4fv(u('m4'), true, seq(16, 20)); gl.uniform1fv(u('fa'), seq(5, 30)); gl.uniform1f(u('fa[2]'), 99); gl.uniform2fv(u('v2a[0]'), seq(6, 40)); gl.uniform3fv(u('v3a'), seq(9, 50)); gl.uniform3f(u('v3a[2]'), 1, 2, 3);
    gl.uniform4fv(u('v4a'), seq(8, 60)); gl.uniform1i(u('b'), 7); gl.uniform3f(u('b3'), 1, 0, 2); gl.uniform1i(u('i'), -5); gl.uniform2i(u('iv'), 3, -4); gl.uniform3iv(u('iv3'), [1, -2, 3]); gl.uniform1ui(u('un'), 77); gl.uniform4uiv(u('uv4'), [1, 2, 3, 4]); gl.uniform1iv(u('ia'), new Int32Array([5, 6, 7]));
    gl.uniform3f(u('v3'), .1, .2, .3); gl.uniform1f(u('f'), .7); gl.uniformMatrix4fv(u('m4a'), false, seq(32, 70));
    for (const k of [0, 1]) { gl.uniform3f(u(`l[${k}].d`), k, 2, 3); gl.uniform1f(u(`l[${k}].k`), k + 9); gl.uniform2f(u(`l[${k}].s`), k + 4, 5); gl.uniformMatrix3fv(u(`l[${k}].m`), false, seq(9, k)); }
    gl.uniform3f(u('one.d'), 5, 6, 7); gl.uniform1f(u('one.k'), 8); gl.uniform2f(u('one.s'), 1, .5); gl.uniformMatrix3fv(u('one.m'), false, seq(9, 3)); h.full();
    return h.read(0, 0, 40, 1, gl.FLOAT);
  },
  async uniforms_between_draws(gl, h) { h.fb(64, 4); const p = h.show('uniform vec4 c; void main(){ o = c; }'); gl.enable(gl.SCISSOR_TEST); for (let i = 0; i < 64; i++) { gl.scissor(i, 0, 1, 4); gl.uniform4f(h.u(p, 'c'), i / 63, 1 - i / 63, (i % 7) / 6, 1); h.full(); } return h.read(0, 0, 64, 4); },
  async int_arithmetic(gl, h) { h.fb(64, 64, [gl.RGBA32F]); h.show('void main(){ ivec2 q = ivec2(gl_FragCoord.xy) - 32; int d = q.y == 0 ? 1 : q.y; uint k = uint(q.x + 32) * 2654435769u; o = vec4(q.x / d, q.x % d, float(k >> 8), float((q.x << 3) ^ q.y)); }'); return h.read(0, 0, 64, 64, gl.FLOAT); },
  async math_functions(gl, h) { h.fb(128, 64, [gl.RGBA32F, gl.RGBA32F]); gl.useProgram(h.prog(FULL, HEAD + 'in vec2 uv; layout(location=0) out vec4 o; layout(location=1) out vec4 q; void main(){ float x = uv.x * 8.0 - 4.0, y = uv.y * 3.0 + 0.01; o = vec4(sin(x), cos(x * y), exp(x), pow(y, 2.2)); q = vec4(atan(x, y), log2(y), inversesqrt(y), normalize(vec3(x, y, 1.0)).x); }')); h.full(); const a = await h.read(0, 0, 128, 64, gl.FLOAT); gl.readBuffer(gl.COLOR_ATTACHMENT1); return [a, await h.read(0, 0, 128, 64, gl.FLOAT)]; },
  // ---- textures
  async texture_nearest_linear(gl, h) {
    const out = []; for (const [filter, wrap] of [[gl.NEAREST, gl.REPEAT], [gl.LINEAR, gl.CLAMP_TO_EDGE], [gl.LINEAR, gl.MIRRORED_REPEAT], [gl.LINEAR, gl.REPEAT]]) { h.tex(gl.TEXTURE_2D, filter, wrap); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 7, 5, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(140)); h.fb(64, 64); h.show(SHOW2D, p => gl.uniform4f(h.u(p, 'k'), 3, 3, -1, -1)); out.push(await h.read(0, 0, 64, 64)); } return out;
  },
  async mipmaps_2d(gl, h) { h.tex(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.REPEAT); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 64, 32, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(8192)); gl.generateMipmap(gl.TEXTURE_2D); h.fb(64, 64); h.show('uniform sampler2D t; void main(){ o = textureLod(t, uv, uv.y * 6.0); }'); const a = await h.read(0, 0, 64, 64); h.show('uniform sampler2D t; void main(){ o = texture(t, vec2(uv.x, 0.3) / (0.02 + uv.y * 0.9)); }'); return [a, await h.read(0, 0, 64, 64)]; },
  async mip_levels_exact(gl, h) { const out = []; for (const [w, hh] of [[16, 16], [13, 9], [5, 1]]) { h.tex(gl.TEXTURE_2D, gl.NEAREST_MIPMAP_NEAREST); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, hh, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(w * hh * 4)); gl.generateMipmap(gl.TEXTURE_2D); h.fb(16, 4); h.show('uniform sampler2D t; void main(){ int l = min(int(gl_FragCoord.y), 2); ivec2 s = textureSize(t, l); ivec2 q = ivec2(int(gl_FragCoord.x) % s.x, int(gl_FragCoord.x) / s.x % s.y); o = texelFetch(t, q, l); }'); out.push(await h.read(0, 0, 16, 4)); } return out; },
  async mipmaps_3d(gl, h) { h.tex(gl.TEXTURE_3D, gl.LINEAR_MIPMAP_LINEAR, gl.REPEAT); gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 16, 16, 16, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(16384)); gl.generateMipmap(gl.TEXTURE_3D); h.fb(64, 64); h.show('uniform sampler3D t; void main(){ o = textureLod(t, vec3(uv, uv.x * uv.y), floor(uv.y * 5.0)); }'); const a = await h.read(0, 0, 64, 64); h.show('uniform sampler3D t; void main(){ o = texture(t, vec3(uv * 9.0 * uv.y, uv.x)); }'); return [a, await h.read(0, 0, 64, 64)]; },
  async mipmaps_srgb_and_array(gl, h) {
    h.tex(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR); gl.texStorage2D(gl.TEXTURE_2D, 5, gl.SRGB8_ALPHA8, 16, 16); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(1024)); gl.generateMipmap(gl.TEXTURE_2D); h.fb(32, 32); h.show('uniform sampler2D t; void main(){ o = textureLod(t, uv, uv.y * 4.0); }'); const a = await h.read(0, 0, 32, 32);
    h.tex(gl.TEXTURE_2D_ARRAY, gl.LINEAR_MIPMAP_LINEAR); gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA, 16, 16, 3, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(3072)); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); h.show('uniform sampler2DArray t; void main(){ o = textureLod(t, vec3(uv, floor(uv.x * 3.0)), uv.y * 4.0); }'); return [a, await h.read(0, 0, 32, 32)];
  },
  async mip_levels_uploaded(gl, h) { h.tex(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_NEAREST); for (let l = 0; l < 4; l++) { const n = 8 >> l; gl.texImage2D(gl.TEXTURE_2D, l, gl.RGBA8, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(4 * n * n, l + 3)); } h.fb(32, 32); h.show('uniform sampler2D t; void main(){ o = textureLod(t, uv, floor(uv.y * 4.0)); }'); return h.read(0, 0, 32, 32); },
  async anisotropic(gl, h) { h.tex(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.REPEAT); gl.texParameterf(gl.TEXTURE_2D, gl.getExtension('EXT_texture_filter_anisotropic').TEXTURE_MAX_ANISOTROPY_EXT, 16); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 64, 64, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(16384)); gl.generateMipmap(gl.TEXTURE_2D); h.fb(64, 64); h.show('uniform sampler2D t; void main(){ o = texture(t, vec2(uv.x - 0.5, 0.4) / (0.03 + uv.y)); }'); return h.read(0, 0, 64, 64); },
  async formats(gl, h) {
    const out = [], F = [[gl.R8, gl.RED, gl.UNSIGNED_BYTE, h.bytes(64)], [gl.RG8, gl.RG, gl.UNSIGNED_BYTE, h.bytes(128)], [gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, h.bytes(192)], [gl.R16F, gl.RED, gl.FLOAT, h.floats(64, 2, 9)], [gl.RG16F, gl.RG, gl.HALF_FLOAT, Uint16Array.from({ length: 128 }, (_, i) => 0x3000 + i * 37)], [gl.RGBA16F, gl.RGBA, gl.FLOAT, h.floats(256, 3, 1e-3)],
      [gl.RGB16F, gl.RGB, gl.FLOAT, h.floats(192, 4, 70000)], [gl.R32F, gl.RED, gl.FLOAT, h.floats(64, 5, 1e5)], [gl.RG32F, gl.RG, gl.FLOAT, h.floats(128, 6)], [gl.RGBA32F, gl.RGBA, gl.FLOAT, h.floats(256, 7)], [gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(256)], [gl.RGB10_A2, gl.RGBA, gl.UNSIGNED_INT_2_10_10_10_REV, new Uint32Array(h.bytes(256).buffer)], [gl.R11F_G11F_B10F, gl.RGB, gl.FLOAT, null]];
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (const [i, f, t, d] of F) { h.tex(gl.TEXTURE_2D, gl.LINEAR); gl.texImage2D(gl.TEXTURE_2D, 0, i, 8, 8, 0, f, t, d); h.fb(20, 20, [gl.RGBA32F]); h.show(SHOW2D, p => gl.uniform4f(h.u(p, 'k'), 1, 1, 0, 0)); out.push(await h.read(0, 0, 20, 20, gl.FLOAT)); } return out;
  },
  async integer_textures(gl, h) {
    h.tex(gl.TEXTURE_2D); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32UI, 4, 4, 0, gl.RED_INTEGER, gl.UNSIGNED_INT, new Uint32Array(h.bytes(64).buffer)); gl.activeTexture(gl.TEXTURE1); h.tex(gl.TEXTURE_2D); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16I, 4, 4, 0, gl.RGBA_INTEGER, gl.SHORT, new Int16Array(h.bytes(128).buffer));
    h.fb(16, 16, [gl.RGBA32I, gl.RGBA32UI]); const p = h.prog(FULL, HEAD + 'in vec2 uv; uniform usampler2D a; uniform isampler2D b; layout(location=0) out ivec4 o; layout(location=1) out uvec4 q; void main(){ o = texelFetch(b, ivec2(gl_FragCoord.xy) / 4, 0); q = texelFetch(a, ivec2(gl_FragCoord.xy) / 4, 0); }'); gl.uniform1i(h.u(p, 'b'), 1); h.full();
    const a = await h.read(0, 0, 16, 16, gl.INT, gl.RGBA_INTEGER); gl.readBuffer(gl.COLOR_ATTACHMENT1); return [a, await h.read(0, 0, 16, 16, gl.UNSIGNED_INT, gl.RGBA_INTEGER)];
  },
  async cube_map(gl, h) { h.tex(gl.TEXTURE_CUBE_MAP, gl.LINEAR); for (let f = 0; f < 6; f++) gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + f, 0, gl.RGBA8, 4, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(64, f + 1)); h.fb(96, 48); h.show('uniform samplerCube t; void main(){ float a = uv.x * 6.2832, b = (uv.y - 0.5) * 3.1416; o = texture(t, vec3(cos(a) * cos(b), sin(b), sin(a) * cos(b))); }'); return h.read(0, 0, 96, 48); },
  async fetch_grad_offset(gl, h) { h.tex(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.REPEAT); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 32, 32, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(4096)); gl.generateMipmap(gl.TEXTURE_2D); h.fb(64, 64); h.show('uniform sampler2D t; void main(){ ivec2 q = ivec2(gl_FragCoord.xy) / 2; o = vec4(textureGrad(t, uv, vec2(uv.x * 0.2, 0.0), vec2(0.0, 0.05)).xy, textureOffset(t, uv * 0.5, ivec2(2, -1)).z, texelFetch(t, q, 0).w); }'); return h.read(0, 0, 64, 64); },
  async fetch_outside(gl, h) { h.tex(gl.TEXTURE_2D); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 8, 8, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(256).map(x => x | 64)); h.fb(16, 16); h.show('uniform sampler2D t; void main(){ o = texelFetch(t, ivec2(gl_FragCoord.xy) - 4, 0); }'); return h.read(0, 0, 16, 16); },
  async incomplete_texture(gl, h) { h.fb(8, 8); const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 4, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(64)); h.show('uniform sampler2D t; uniform sampler3D v; void main(){ o = texture(t, uv) + texture(v, vec3(uv, 0.5)) * 0.25 + vec4(0.1, 0.0, 0.0, 0.0); }', p => gl.uniform1i(h.u(p, 'v'), 3)); return h.read(0, 0, 8, 8); },
  async sampler_arrays(gl, h) { h.fb(32, 32); const p = h.prog(FULL, fs('uniform sampler2D t[3]; uniform sampler2D last; void main(){ o = uv.x < 0.25 ? texture(t[0], uv) : uv.x < 0.5 ? texture(t[1], uv) : uv.x < 0.75 ? texture(t[2], uv) : texture(last, uv); }')); for (let i = 0; i < 4; i++) { gl.activeTexture(gl.TEXTURE0 + i); h.tex(gl.TEXTURE_2D); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 8, 8, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(256, i + 1)); } gl.uniform1iv(h.u(p, 't[0]'), [2, 0, 1]); gl.uniform1i(h.u(p, 'last'), 3); h.full(); return h.read(0, 0, 32, 32); },
  async depth_and_shadow_textures(gl, h) {
    const f = h.fb(32, 32), d = h.tex(gl.TEXTURE_2D); gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, 32, 32, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, d, 0); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST);
    gl.bindTexture(gl.TEXTURE_2D, null); const p = h.prog(POS, fs('void main(){ o = vec4(1.0); }')); h.buf(new Float32Array([-.8, -.7, -.5, .9, -.5, .2, -.1, .8, .7])); h.attr(0, 3); gl.uniform4f(h.u(p, 'm'), 1, 0, 0, 0); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.DEPTH_TEST); gl.disableVertexAttribArray(0);
    h.fb(32, 32, [gl.RGBA32F]); gl.bindTexture(gl.TEXTURE_2D, d); h.show('uniform sampler2D t; void main(){ o = vec4(texture(t, uv).r, texelFetch(t, ivec2(gl_FragCoord.xy), 0).r, 0.0, 1.0); }'); const a = await h.read(0, 0, 32, 32, gl.FLOAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); h.show('uniform sampler2DShadow t; void main(){ o = vec4(texture(t, vec3(uv, 0.6)), texture(t, vec3(uv + 0.01, 0.4)), 0.0, 1.0); }'); return [a, await h.read(0, 0, 32, 32, gl.FLOAT)];
  },
  // ---- uploads
  async uploads(gl, h) {
    const out = [], show = async () => { h.fb(16, 16); h.show('uniform sampler2D t; void main(){ o = texelFetch(t, ivec2(gl_FragCoord.xy), 0); }'); out.push(await h.read(0, 0, 9, 7)); }, P = (k, v) => gl.pixelStorei(gl[k], v);
    h.tex(gl.TEXTURE_2D); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, 9, 7, 0, gl.RGB, gl.UNSIGNED_BYTE, h.bytes(28 * 7)); await show();
    P('UNPACK_ALIGNMENT', 1); P('UNPACK_FLIP_Y_WEBGL', true); P('UNPACK_PREMULTIPLY_ALPHA_WEBGL', true); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 9, 7, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(252, 2)); await show();
    P('UNPACK_FLIP_Y_WEBGL', false); P('UNPACK_PREMULTIPLY_ALPHA_WEBGL', false); gl.texSubImage2D(gl.TEXTURE_2D, 0, 2, 3, 4, 3, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(48, 3)); await show();
    P('UNPACK_ROW_LENGTH', 12); P('UNPACK_SKIP_PIXELS', 2); P('UNPACK_SKIP_ROWS', 1); gl.texSubImage2D(gl.TEXTURE_2D, 0, 1, 1, 6, 5, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(12 * 4 * 6, 4)); P('UNPACK_ROW_LENGTH', 0); P('UNPACK_SKIP_PIXELS', 0); P('UNPACK_SKIP_ROWS', 0); await show();
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 9, 2, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(200, 5), 64); await show(); return out;
  },
  async upload_3d_part(gl, h) { h.tex(gl.TEXTURE_3D, gl.LINEAR); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB8, 5, 6, 7, 0, gl.RGB, gl.UNSIGNED_BYTE, h.bytes(630)); gl.texSubImage3D(gl.TEXTURE_3D, 0, 1, 2, 3, 3, 2, 2, gl.RGB, gl.UNSIGNED_BYTE, h.bytes(36, 2)); h.fb(64, 64); h.show('uniform sampler3D t; void main(){ o = texture(t, vec3(fract(uv * 4.0), (floor(uv.x * 4.0) + 4.0 * floor(uv.y * 4.0) + 0.5) / 16.0)); }'); return h.read(0, 0, 64, 64); },
  async upload_images(gl, h) {
    const c = new OffscreenCanvas(13, 9), g = c.getContext('2d', { willReadFrequently: true }), im = g.createImageData(13, 9), out = []; im.data.set(h.bytes(468).map((x, i) => i % 4 === 3 ? 255 : x)); g.putImageData(im, 0, 0);
    const bmp = await createImageBitmap(c, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }), show = async () => { h.fb(13, 9); h.show('uniform sampler2D t; void main(){ o = texelFetch(t, ivec2(gl_FragCoord.xy), 0); }'); out.push(await h.read(0, 0, 13, 9)); };
    h.tex(gl.TEXTURE_2D); for (const flip of [false, true]) for (const src of [c, im, bmp]) for (const [i, f] of [[gl.RGBA8, gl.RGBA], [gl.SRGB8_ALPHA8, gl.RGBA], [gl.RGB8, gl.RGB], [gl.R8, gl.RED]]) { gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip); gl.texImage2D(gl.TEXTURE_2D, 0, i, f, gl.UNSIGNED_BYTE, src); await show(); } return out;
  },
  async upload_image_alpha(gl, h) {
    const c = new OffscreenCanvas(16, 16), g = c.getContext('2d', { willReadFrequently: true }), im = g.createImageData(16, 16), out = []; im.data.set(h.bytes(1024)); g.putImageData(im, 0, 0);
    h.tex(gl.TEXTURE_2D); for (const pre of [false, true]) for (const src of [c, im]) { gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, pre); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src); h.fb(16, 16); h.show('uniform sampler2D t; void main(){ o = texelFetch(t, ivec2(gl_FragCoord.xy), 0); }'); out.push(await h.read(0, 0, 16, 16)); } return out;
  },
  async updates_between_draws(gl, h) {
    h.tex(gl.TEXTURE_2D); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([255, 0, 0, 255])); h.fb(32, 32); const p = h.prog(POS, fs('uniform sampler2D t; void main(){ o = texture(t, uv); }')), b = h.buf(tri, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW); h.attr(0, 3);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); for (let i = 0; i < 6; i++) { gl.uniform4f(h.u(p, 'm'), .3 + i * .1, 0, 0, 0); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([20 * i, 30, 10 * i, 9])); if (i % 2) gl.bufferSubData(gl.ARRAY_BUFFER, 12, new Float32Array([.9, -.5 + i * .1])); else gl.bufferData(gl.ARRAY_BUFFER, tri.map(x => x * (1 - i * .05)), gl.STREAM_DRAW); }
    return h.read(0, 0, 32, 32);
  },
  // ---- targets
  async many_targets(gl, h) {
    h.fb(16, 16, [null, gl.RGBA16F, null, gl.R32F]);
    h.prog(FULL, HEAD + 'in vec2 uv; layout(location=0) out vec4 a; layout(location=1) out vec4 b; layout(location=3) out vec4 c; void main(){ a = vec4(1.0); b = vec4(uv, 2.0, 3.0); c = vec4(uv.x * 9.0); }'); h.full(); const out = []; for (const [i, t] of [[1, gl.FLOAT], [3, gl.FLOAT]]) { gl.readBuffer(gl.COLOR_ATTACHMENT0 + i); out.push(await h.read(0, 0, 16, 16, t)); } return out;
  },
  async eight_targets(gl, h) { h.fb(8, 8, Array(8).fill(gl.RGBA16F)); h.prog(FULL, HEAD + 'in vec2 uv; layout(location=0) out vec4 o[8]; void main(){ ' + Array.from({ length: 8 }, (_, i) => `o[${i}] = vec4(uv * ${i}.0, ${i}.5, 1.0);`).join(' ') + ' }'); h.full(); const out = []; for (let i = 0; i < 8; i++) { gl.readBuffer(gl.COLOR_ATTACHMENT0 + i); out.push(await h.read(0, 0, 8, 8, gl.FLOAT)); } return out; },
  async layers_slices_faces(gl, h) {
    const f = gl.createFramebuffer(), out = []; gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.viewport(0, 0, 8, 8); const p = h.prog(FULL, fs('uniform float k; void main(){ o = vec4(uv * k, k, 1.0); }')), k = h.u(p, 'k');
    const v = h.tex(gl.TEXTURE_3D); gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, 8, 8, 5, 0, gl.RGBA, gl.HALF_FLOAT, null); for (let z = 0; z < 5; z++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, v, 0, z); gl.uniform1f(k, z + 1); h.full(); } gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, v, 0, 3); out.push(await h.read(0, 0, 8, 8, gl.FLOAT));
    const a = h.tex(gl.TEXTURE_2D_ARRAY); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 8, 8, 4); for (let z = 0; z < 4; z++) { gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, a, 0, z); gl.uniform1f(k, z / 4); h.full(); } gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, a, 0, 2); out.push(await h.read(0, 0, 8, 8));
    const c = h.tex(gl.TEXTURE_CUBE_MAP); gl.texStorage2D(gl.TEXTURE_CUBE_MAP, 2, gl.RGBA8, 16, 16); for (let z = 0; z < 6; z++) { gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + z, c, 1); gl.uniform1f(k, z / 6); h.full(); } gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_NEGATIVE_Y, c, 1); out.push(await h.read(0, 0, 8, 8));
    h.fb(20, 20); gl.bindTexture(gl.TEXTURE_3D, v); h.show('uniform sampler3D t; void main(){ o = texture(t, vec3(uv, 0.5 + 0.4 * uv.x)) * 0.2; }'); out.push(await h.read(0, 0, 20, 20)); return out;
  },
  async eight_slices_a_pass(gl, h) { const v = h.tex(gl.TEXTURE_3D); gl.texStorage3D(gl.TEXTURE_3D, 1, gl.RGBA16F, 4, 4, 8); const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); for (let i = 0; i < 8; i++) gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, v, 0, i); gl.drawBuffers(Array.from({ length: 8 }, (_, i) => gl.COLOR_ATTACHMENT0 + i)); gl.viewport(0, 0, 4, 4); h.prog(FULL, HEAD + 'in vec2 uv; layout(location=0) out vec4 o[8]; void main(){ ' + Array.from({ length: 8 }, (_, i) => `o[${i}] = vec4(uv, ${i}.0, 1.0);`).join(' ') + ' }'); h.full(); h.fb(32, 32, [gl.RGBA32F]); h.show('uniform sampler3D t; void main(){ o = texture(t, vec3(uv, uv.y)); }'); return h.read(0, 0, 32, 32, gl.FLOAT); },
  async multisample_resolve(gl, h) {
    const out = []; for (const fmt of [gl.RGBA8, gl.RGBA16F, gl.SRGB8_ALPHA8]) {
      const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); for (const [x, at] of [[fmt, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]]) { const r = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, x, 61, 47); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, r); }
      gl.viewport(0, 0, 61, 47); gl.clearColor(.1, .1, .3, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); const p = h.prog(POS, fs('uniform vec4 c; void main(){ o = c; }')); h.buf(new Float32Array([-.8, -.7, -.5, .9, -.5, .2, -.1, .8, .7])); h.attr(0, 3); gl.uniform4f(h.u(p, 'm'), 1, 0, 0, 0); gl.uniform4f(h.u(p, 'c'), 1, .5, 0, 1); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.uniform4f(h.u(p, 'm'), -1, .1, 0, .1); gl.uniform4f(h.u(p, 'c'), 0, .5, 1, 1); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.DEPTH_TEST);
      const d = h.fb(61, 47, [fmt], gl.DEPTH_COMPONENT24); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, f); gl.blitFramebuffer(0, 0, 61, 47, 0, 0, 61, 47, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST); gl.bindFramebuffer(gl.FRAMEBUFFER, d); out.push(await h.read(0, 0, 61, 47, fmt === gl.RGBA16F ? gl.FLOAT : gl.UNSIGNED_BYTE)); gl.disableVertexAttribArray(0);
    } return out;
  },
  async blits(gl, h) {
    const a = h.fb(32, 32); h.show('void main(){ o = vec4(uv, fract(uv.x * 7.0), 1.0); }'); const out = [];
    for (const [S, D, filter] of [[[0, 0, 32, 32], [0, 0, 32, 32], gl.NEAREST], [[3, 4, 20, 25], [10, 2, 27, 23], gl.NEAREST], [[0, 0, 32, 32], [5, 5, 45, 21], gl.LINEAR], [[0, 0, 32, 32], [48, 0, 0, 48], gl.NEAREST], [[-8, -8, 24, 24], [0, 0, 32, 32], gl.NEAREST]]) { const b = h.fb(48, 48); gl.clearColor(0, 0, .5, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, a); gl.blitFramebuffer(...S, ...D, gl.COLOR_BUFFER_BIT, filter); gl.bindFramebuffer(gl.FRAMEBUFFER, b); out.push(await h.read(0, 0, 48, 48)); } return out;
  },
  async copy_tex_image(gl, h) { h.fb(32, 32); h.show('void main(){ o = vec4(uv, 0.25, 0.5); }'); h.tex(gl.TEXTURE_2D); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 16, 16, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(1024)); gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 3, 2, 10, 12, 9, 11); h.fb(16, 16); h.show('uniform sampler2D t; void main(){ o = texelFetch(t, ivec2(gl_FragCoord.xy), 0); }'); return h.read(0, 0, 16, 16); },
  // ---- blending, depth, stencil
  async blending(gl, h) {
    const out = [], M = [[gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA], [gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA], [gl.DST_ALPHA, gl.ONE, gl.ONE, gl.ZERO], [gl.ZERO, gl.SRC_COLOR, gl.ZERO, gl.ONE], [gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE], [gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA, gl.ONE, gl.ZERO], [gl.CONSTANT_COLOR, gl.ONE_MINUS_DST_COLOR], [gl.SRC_ALPHA_SATURATE, gl.ONE]];
    gl.blendColor(.3, .6, .9, .35);
    for (const fmt of [gl.RGBA8, gl.RGBA16F, gl.RGB8, gl.SRGB8_ALPHA8, gl.RGBA32F]) for (const m of M) { h.fb(16, 16, [fmt]); gl.clearColor(.7, .2, .4, .6); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.BLEND); m.length === 2 ? gl.blendFunc(...m) : gl.blendFuncSeparate(...m); h.show('void main(){ o = vec4(uv, 0.3, uv.x * 0.9); }'); h.full(); gl.disable(gl.BLEND); out.push(await h.read(0, 0, 16, 16, fmt === gl.RGBA16F || fmt === gl.RGBA32F ? gl.FLOAT : gl.UNSIGNED_BYTE)); } return out;
  },
  async blend_equations(gl, h) { const out = []; gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE); for (const e of [gl.FUNC_ADD, gl.FUNC_SUBTRACT, gl.FUNC_REVERSE_SUBTRACT, gl.MIN, gl.MAX]) { h.fb(16, 16); gl.clearColor(.5, .4, .3, .5); gl.clear(gl.COLOR_BUFFER_BIT); gl.blendEquation(e); h.show('void main(){ o = vec4(uv, 0.3, 0.8); }'); out.push(await h.read(0, 0, 16, 16)); } return out; },
  async color_mask(gl, h) { h.fb(8, 8); gl.clearColor(.1, .2, .3, .4); gl.clear(gl.COLOR_BUFFER_BIT); gl.colorMask(false, true, false, true); h.show('void main(){ o = vec4(1.0); }'); return h.read(0, 0, 8, 8); },
  async depth_functions(gl, h) {
    h.fb(64, 64, [gl.RGBA8], gl.DEPTH_COMPONENT24); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); const p = h.prog(POS, fs('uniform vec4 c; void main(){ o = c; }')), m = h.u(p, 'm'), c = h.u(p, 'c'); h.buf(new Float32Array([-.8, -.7, -.5, .9, -.5, .2, -.1, .8, .7])); h.attr(0, 3);
    [gl.LESS, gl.LEQUAL, gl.GREATER, gl.EQUAL, gl.NOTEQUAL, gl.GEQUAL, gl.ALWAYS, gl.NEVER].forEach((f, i) => { gl.depthFunc(f); gl.depthMask(i % 3 !== 1); gl.uniform4f(m, 1 - 2 * (i % 2), .05 * i, .1 - .03 * i, .1 - .05 * i); gl.uniform4f(c, i / 8, 1 - i / 8, (i % 3) / 2, 1); gl.drawArrays(gl.TRIANGLES, 0, 3); }); return h.read(0, 0, 64, 64);
  },
  async polygon_offset_range(gl, h) { h.fb(64, 64, [gl.RGBA8], gl.DEPTH_COMPONENT24); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); const p = h.prog(POS, fs('uniform vec4 c; void main(){ o = c; }')), m = h.u(p, 'm'), c = h.u(p, 'c'); h.buf(new Float32Array([-.8, -.7, .1, .9, -.5, .2, -.1, .8, .7])); h.attr(0, 3); gl.uniform4f(m, 1, 0, 0, 0); gl.uniform4f(c, 1, 0, 0, 1); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-1, -2); gl.uniform4f(c, 0, 1, 0, 1); gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, 32, 64); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.polygonOffset(1, 2); gl.scissor(32, 0, 32, 64); gl.uniform4f(c, 0, 0, 1, 1); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.disable(gl.POLYGON_OFFSET_FILL); gl.depthRange(0, .5); gl.scissor(0, 0, 64, 32); gl.uniform4f(c, 1, 1, 0, 1); gl.drawArrays(gl.TRIANGLES, 0, 3); return h.read(0, 0, 64, 64); },
  async stencil(gl, h) { h.fb(32, 32, [gl.RGBA8], gl.DEPTH24_STENCIL8); gl.clearStencil(1); gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.STENCIL_TEST); gl.stencilFunc(gl.ALWAYS, 3, 255); gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE); const p = h.prog(POS, fs('uniform vec4 c; void main(){ o = c; }')); h.buf(tri); h.attr(0, 3); gl.uniform4f(h.u(p, 'm'), 1, 0, 0, 0); gl.uniform4f(h.u(p, 'c'), 1, 0, 0, 1); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.stencilFunc(gl.EQUAL, 3, 255); gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR); gl.uniform4f(h.u(p, 'm'), -1, 0, 0, 0); gl.uniform4f(h.u(p, 'c'), 0, 1, 0, 1); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.stencilFunc(gl.EQUAL, 4, 255); gl.uniform4f(h.u(p, 'm'), .5, 0, 0, 0); gl.uniform4f(h.u(p, 'c'), 0, 0, 1, 1); gl.drawArrays(gl.TRIANGLES, 0, 3); return h.read(0, 0, 32, 32); },
  // ---- vertices
  async instancing(gl, h) {
    h.fb(64, 64); const p = h.prog('#version 300 es\nlayout(location=0) in vec3 p; layout(location=1) in mat4 M; layout(location=5) in vec3 col; out vec3 c; void main(){ c = col * (0.5 + 0.5 * float(gl_InstanceID) / 9.0); gl_Position = M * vec4(p, 1.0); }', HEAD + 'in vec3 c; out vec4 o; void main(){ o = vec4(c, 1.0); }'); h.buf(tri); h.attr(0, 3);
    const M = new Float32Array(16 * 9), C = new Float32Array(27); for (let i = 0; i < 9; i++) { const a = i * .7; M.set([.3 * Math.cos(a), .3 * Math.sin(a), 0, 0, -.3 * Math.sin(a), .3 * Math.cos(a), 0, 0, 0, 0, 1, 0, (i % 3) * .6 - .6, Math.floor(i / 3) * .6 - .6, 0, 1], 16 * i); C.set([i / 9, 1 - i / 9, .5], 3 * i); }
    h.buf(M); for (let k = 0; k < 4; k++) { h.attr(1 + k, 4, gl.FLOAT, false, 64, 16 * k); gl.vertexAttribDivisor(1 + k, 1); } h.buf(C); h.attr(5, 3); gl.vertexAttribDivisor(5, 1); gl.drawArraysInstanced(gl.TRIANGLES, 0, 3, 9); return h.read(0, 0, 64, 64);
  },
  async attribute_types(gl, h) {
    h.fb(64, 32); const p = h.prog('#version 300 es\nlayout(location=0) in vec2 p; layout(location=1) in vec3 a; layout(location=2) in vec2 b; layout(location=3) in ivec2 c; layout(location=4) in vec4 d; layout(location=5) in float e; layout(location=6) in uint f; flat out ivec2 fc; out vec4 va; out vec4 vb; void main(){ fc = c + int(f); va = vec4(a, b.x); vb = vec4(b.y, d.xy, e); gl_Position = vec4(p, 0.0, 1.0); }',
      HEAD + 'flat in ivec2 fc; in vec4 va; in vec4 vb; out vec4 o; void main(){ o = gl_FragCoord.x < 32.0 ? va : vec4(vb.xyz * 0.5 + 0.25, vb.w + float(fc.x + fc.y) / 99.0); }');
    const n = 6, S = 23, b = new ArrayBuffer(n * S + 1), v = new DataView(b), P = [-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1], r = h.rnd(4);               // (an odd stride: 23 bytes)
    for (let i = 0; i < n; i++) { const o = i * S; v.setFloat32(o, P[2 * i], true); v.setFloat32(o + 4, P[2 * i + 1], true); for (let k = 0; k < 3; k++) v.setUint8(o + 8 + k, r() * 256); v.setInt16(o + 11, r() * 65535 - 32768, true); v.setInt16(o + 13, r() * 65535 - 32768, true); v.setInt8(o + 15, -3); v.setInt8(o + 16, 9); v.setUint16(o + 17, 7, true); v.setUint16(o + 19, 12000, true); v.setUint16(o + 21, 0x3400, true); }
    // (WebGL wants strides and offsets to be multiples of the type: only the byte attributes read the odd layout; the others have buffers of their own)
    h.buf(Float32Array.from(P)); h.attr(0, 2); h.buf(new Uint8Array(b)); h.attr(1, 3, gl.UNSIGNED_BYTE, true, S, 8); gl.enableVertexAttribArray(3); gl.vertexAttribIPointer(3, 2, gl.BYTE, S, 15);
    h.buf(Int16Array.from({ length: 12 }, () => r() * 65535 - 32768)); h.attr(2, 2, gl.SHORT, true); h.buf(Uint16Array.from({ length: 12 }, (_, i) => i % 2)); h.attr(4, 2, gl.UNSIGNED_SHORT, false); h.buf(Uint16Array.from({ length: 6 }, () => 0x3400)); h.attr(5, 1, gl.HALF_FLOAT); h.buf(Uint32Array.from({ length: 6 }, () => 5)); gl.enableVertexAttribArray(6); gl.vertexAttribIPointer(6, 1, gl.UNSIGNED_INT, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6); return h.read(0, 0, 64, 32);
  },
  async constant_attribute_and_index(gl, h) {
    const out = []; for (const [A, type, bytes] of [[Uint8Array, gl.UNSIGNED_BYTE, 1], [Uint16Array, gl.UNSIGNED_SHORT, 2], [Uint32Array, gl.UNSIGNED_INT, 4]]) { h.fb(32, 32); const v = gl.createVertexArray(); gl.bindVertexArray(v); h.prog('#version 300 es\nlayout(location=0) in vec2 p; layout(location=3) in vec4 c; out vec4 k; void main(){ k = c; gl_Position = vec4(p, 0.0, 1.0); }', HEAD + 'in vec4 k; out vec4 o; void main(){ o = k; }');
      h.buf(new Float32Array([0, 0, -1, -1, 1, -1, 1, 1, -1, 1])); h.attr(0, 2); gl.vertexAttrib3f(3, .2, .9, .4); h.buf(A.from([0, 0, 0, 1, 2, 3, 1, 3, 4]), gl.ELEMENT_ARRAY_BUFFER); gl.drawElements(gl.TRIANGLES, 3, type, 3 * bytes); gl.vertexAttrib4f(3, 1, .1, .4, .5); gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 20, 12, 12); gl.drawElements(gl.TRIANGLES, 6, type, 3 * bytes); gl.disable(gl.SCISSOR_TEST); gl.bindVertexArray(null); out.push(await h.read(0, 0, 32, 32)); } return out;
  },
  async bound_attribute_places(gl, h) { h.fb(16, 16); const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, '#version 300 es\nin vec4 c; in vec2 p; out vec4 k; void main(){ k = c; gl_Position = vec4(p, 0.0, 1.0); }'], [gl.FRAGMENT_SHADER, HEAD + 'in vec4 k; out vec4 o; void main(){ o = k; }']]) { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); gl.attachShader(p, x); } gl.bindAttribLocation(p, 0, 'p'); gl.bindAttribLocation(p, 4, 'c'); gl.linkProgram(p); gl.useProgram(p); if (gl.getAttribLocation(p, 'p') !== 0 || gl.getAttribLocation(p, 'c') !== 4) throw new Error('attribute places'); h.buf(new Float32Array([-1, -1, 3, -1, -1, 3])); h.attr(0, 2); h.buf(new Float32Array([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1])); h.attr(4, 4); gl.drawArrays(gl.TRIANGLES, 0, 3); return h.read(0, 0, 16, 16); },
  // ---- reading back and the canvas
  async read_part_outside(gl, h) { h.fb(20, 20); h.show('void main(){ o = vec4(uv, 0.5, 1.0); }'); return [await h.read(3, 4, 7, 5), await h.read(-3, 12, 10, 12)]; },
  async read_to_buffer(gl, h) {
    h.fb(16, 16); h.show('void main(){ o = vec4(uv, 0.5, 1.0); }'); const b = gl.createBuffer(), out = new Uint8Array(1024); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, b); gl.bufferData(gl.PIXEL_PACK_BUFFER, 1024, gl.STREAM_READ); gl.readPixels(0, 0, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.clearColor(1, 1, 1, 1); gl.clear(gl.COLOR_BUFFER_BIT); const s = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); const t = performance.now(); let r; do { await new Promise(f => setTimeout(f, 2)); r = gl.clientWaitSync(s, 0, 0); } while (r !== gl.ALREADY_SIGNALED && r !== gl.CONDITION_SATISFIED && performance.now() - t < 3000);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out); return { data: out, ch: 4 };
  },
  async canvas(gl, h) { const c = gl.canvas; gl.clearColor(.1, .2, .3, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.viewport(0, 0, c.width, c.height); const p = h.prog(POS, fs('void main(){ o = vec4(uv * 0.5 + 0.5, 0.0, 1.0); }')); h.buf(tri); h.attr(0, 3); gl.uniform4f(h.u(p, 'm'), 1, 0, 0, 0); gl.drawArrays(gl.TRIANGLES, 0, 3); const a = await h.read(0, 0, c.width, c.height); gl.present?.(); const g = new OffscreenCanvas(c.width, c.height).getContext('2d'); g.drawImage(c, 0, 0); return [a, { data: g.getImageData(0, 0, c.width, c.height).data, ch: 4 }]; },
  async canvas_resized_and_kept(gl, h) { const c = gl.canvas; gl.clearColor(1, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); c.width = 50; c.height = 40; gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, 9, 9); gl.clear(gl.COLOR_BUFFER_BIT); const a = await h.read(0, 0, 50, 40); gl.viewport(0, 0, 50, 40); gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, 25, 40); h.show('void main(){ o = vec4(uv, 1.0, 1.0); }'); await new Promise(r => setTimeout(r, 60)); gl.scissor(25, 0, 25, 20); h.full(); return [a, await h.read(0, 0, 50, 40)]; },
};
// the canvas as the pages read it: a photo (game.js, volume.js) in the task that drew, after gl.flush(); the bug report in a later one
const picture = c => { const g = new OffscreenCanvas(c.width, c.height).getContext('2d'); g.drawImage(c, 0, 0); return { data: g.getImageData(0, 0, c.width, c.height).data, ch: 4 }; };
const later = () => new Promise(r => setTimeout(r, 120)), frame = (gl, h, k) => { const p = h.show('uniform float k; void main(){ o = vec4(uv, k, 1.0); }', p => gl.uniform1f(h.u(p, 'k'), k)); gl.deleteProgram(p); };
cases.canvas_photo = async (gl, h) => { frame(gl, h, .2); await later(); frame(gl, h, .6); gl.flush(); const a = picture(gl.canvas); await later(); gl.flush(); return [a, picture(gl.canvas)]; };
cases.canvas_in_a_later_task = async (gl, h) => { document.body.append(gl.canvas); const out = []; for (const k of [.3, .9]) { frame(gl, h, k); await new Promise(requestAnimationFrame); await later(); out.push(picture(gl.canvas)); } gl.canvas.remove(); return out; };
for (const k of ['canvas_photo', 'canvas_in_a_later_task']) cases[k].attr = { antialias: false, preserveDrawingBuffer: true };
// flat varyings that differ from vertex to vertex: GL takes the last one's
const FLATV = '#version 300 es\nlayout(location = 0) in vec3 p; flat out vec4 c; flat out int id; out vec2 uv; void main(){ uv = p.xy; id = gl_VertexID; c = vec4(float(gl_VertexID % 5) / 5.0, float(gl_VertexID % 3) / 3.0, float(gl_VertexID) / 32.0, 1.0); gl_Position = vec4(p.xy, 0.0, 1.0); }', FLATF = HEAD + 'flat in vec4 c; flat in int id; in vec2 uv; out vec4 o; void main(){ o = vec4(c.rgb, gl_FrontFacing ? 1.0 : 0.5); o.b += uv.x * 0.1; if (id < 0) discard; }';
const flats = async (gl, h, modes) => {
  const out = [], r = h.rnd(5), pts = Float32Array.from({ length: 3 * 24 }, (_, i) => i % 3 === 2 ? 0 : i % 3 ? (i / 3 | 0) % 2 * .5 - .25 + r() * .3 : (i / 3 | 0) / 12 - .95); h.fb(64, 64); h.prog(FLATV, FLATF); h.buf(pts); h.attr(0, 3);
  const at = { };
  for (const [n, a] of [['short', new Uint16Array([9, 2, 4, 7, 5, 3, 65535, 1, 8, 6, 11, 65535, 12, 10])], ['byte', new Uint8Array([9, 2, 4, 7, 5, 3, 1, 8, 6, 11, 12, 10])]]) at[n] = h.buf(a, gl.ELEMENT_ARRAY_BUFFER);
  for (const m of modes) for (const cull of [0, 1]) {
    cull ? gl.enable(gl.CULL_FACE) : gl.disable(gl.CULL_FACE); const strip = m === gl.TRIANGLE_STRIP || m === gl.LINE_STRIP;
    for (const f of [() => gl.drawArrays(m, 0, 23), () => gl.drawArrays(m, 5, 9), () => { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, at.short); gl.drawElements(m, strip ? 14 : 6, gl.UNSIGNED_SHORT, 0); }, () => { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, at.byte); gl.drawElementsInstanced(m, 9, gl.UNSIGNED_BYTE, 3, 2); }]) { gl.clearColor(.2, .2, .2, 1); gl.clear(gl.COLOR_BUFFER_BIT); f(); out.push(await h.read(0, 0, 64, 64)); }
  }
  return out;
};
cases.flat_triangles = (gl, h) => flats(gl, h, [gl.TRIANGLES]);
cases.flat_strips = (gl, h) => flats(gl, h, [gl.TRIANGLE_STRIP]);
cases.flat_lines = (gl, h) => flats(gl, h, [gl.LINES, gl.LINE_STRIP]);
cases.centroid = async (gl, h) => {
  const rb = gl.createRenderbuffer(), f = gl.createFramebuffer(), one = h.fb(32, 32, [gl.RGBA8]), out = []; gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, gl.RGBA8, 32, 32); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
  for (const how of ['centroid ', '']) {
    // (inside the triangle no weight is under 0: an edge pixel's middle, outside it, shows in green)
    h.prog(`#version 300 es\nlayout(location = 0) in vec3 p; ${how}out vec3 w; void main(){ w = vec3(gl_VertexID == 0, gl_VertexID == 1, gl_VertexID == 2); gl_Position = vec4(p.xy, 0.0, 1.0); }`, HEAD + `${how}in vec3 w; out vec4 o; void main(){ o = vec4(w.x, min(w.x, min(w.y, w.z)) < 0.0 ? 1.0 : 0.0, w.z, 1.0); }`);
    h.buf(tri); h.attr(0, 3); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.viewport(0, 0, 32, 32); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, f); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, one); gl.blitFramebuffer(0, 0, 32, 32, 0, 0, 32, 32, gl.COLOR_BUFFER_BIT, gl.NEAREST); gl.bindFramebuffer(gl.FRAMEBUFFER, one); out.push(await h.read(0, 0, 32, 32));
  }
  return out;
};
cases.array_layers_rounded = async (gl, h) => { h.tex(gl.TEXTURE_2D_ARRAY); gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 2, 2, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(64, 8)); h.fb(64, 4); h.show('uniform sampler2DArray t; void main(){ vec3 q = vec3(uv.y, 0.25, uv.x * 6.0 - 1.0); o = gl_FragCoord.y < 2.0 ? texture(t, q) : textureLod(t, q, 0.0); }'); return h.read(0, 0, 64, 4); };
cases.struct_uniforms = async (gl, h) => {
  h.fb(8, 1, [gl.RGBA32F]);
  const p = h.show(`struct Shadow { float intensity; float bias; float normalBias; float radius; vec2 size; }; struct One { float x; }; struct Spot { vec3 position; vec3 direction; vec3 color; float distance; float decay; float coneCos; float penumbraCos; };
    uniform float before; uniform Shadow sh[2]; uniform vec3 after; uniform One ones[3]; uniform float z; uniform Spot sp[2]; uniform float last;
    void main(){ int x = int(gl_FragCoord.x); Shadow s = sh[x % 2]; o = x < 2 ? vec4(s.intensity, s.bias, s.normalBias, s.radius) : x < 4 ? vec4(s.size, before, z) : x == 4 ? vec4(after, last) : x == 5 ? vec4(ones[0].x, ones[1].x, ones[2].x, last) : vec4(sp[x - 6].color.z, sp[x - 6].decay, sp[x - 6].penumbraCos, sp[x - 6].position.y); }`);
  let k = 1; const u = n => h.u(p, n), put = (n, c) => gl[`uniform${c}fv`](u(n), Float32Array.from({ length: c }, () => k++));
  put('before', 1); for (const i of [0, 1]) { for (const n of ['intensity', 'bias', 'normalBias', 'radius']) put(`sh[${i}].${n}`, 1); put(`sh[${i}].size`, 2); } put('after', 3); for (const i of [0, 1, 2]) put(`ones[${i}].x`, 1); put('z', 1);
  for (const i of [0, 1]) { for (const n of ['position', 'color']) put(`sp[${i}].${n}`, 3); for (const n of ['decay', 'penumbraCos']) put(`sp[${i}].${n}`, 1); } put('last', 1); h.full(); return h.read(0, 0, 8, 1, gl.FLOAT);
};
cases.hidden_names = async (gl, h) => { h.fb(8, 8, [gl.RGBA32F]); const p = h.show('uniform float a[2]; uniform sampler2D t; float g(mat2 a){ return length(a[0]); } float pick(float x){ return x + 7.0; } float pick(sampler2D s){ return 0.0; } float f(float t){ return pick(t); } void main(){ o = vec4(g(mat2(3.0, 4.0, uv)), a[1], f(uv.x), pick(t)); }'); gl.uniform1fv(h.u(p, 'a'), [2, 6]); h.full(); return h.read(0, 0, 8, 8, gl.FLOAT); };
cases.canvas.attr = { antialias: false, preserveDrawingBuffer: true }; cases.canvas_resized_and_kept.attr = { antialias: false, preserveDrawingBuffer: true };
cases.canvas_antialiased = (gl, h) => cases.canvas(gl, h); cases.canvas_antialiased.attr = { antialias: true, preserveDrawingBuffer: true };
cases.canvas_opaque = async (gl, h) => { gl.enable(gl.BLEND); gl.blendFunc(gl.DST_ALPHA, gl.ZERO); h.show('void main(){ o = vec4(uv, 0.5, 0.2); }'); return h.read(0, 0, 64, 64); }; cases.canvas_opaque.attr = { alpha: false, antialias: false, preserveDrawingBuffer: true };

/** what the game draws the storm with, over an invented storm */
export function cloud(src) {
  return async (gl, h) => {
    const W = 640, H = 360, N = 48, K = 32, p = h.prog(src.vs, src.fs), u = n => h.u(p, n), n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    let unit = 0; const units = {};
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); if (![gl.SAMPLER_2D, gl.SAMPLER_3D].includes(a.type)) continue; units[a.name] = unit; gl.uniform1i(u(a.name), unit); gl.activeTexture(gl.TEXTURE0 + unit++); const t = a.type === gl.SAMPLER_3D ? gl.TEXTURE_3D : gl.TEXTURE_2D; h.tex(t, gl.LINEAR); if (t === gl.TEXTURE_3D) gl.texImage3D(t, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); else gl.texImage2D(t, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); }
    // (cloud and rain as the game's codes; the distances to them in the other channels stay 0: nothing is skipped)
    const vol = new Uint8Array(N * N * K * 4); for (let z = 0, q = 0; z < K; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++, q += 4) { const a = Math.hypot(x - 24, y - 26) - 7 - (z > 22 ? 9 : 0) - 2 * Math.sin(x * .9 + z * .5) * Math.cos(y * .7); vol[q] = z > 5 && z < 28 ? Math.max(0, Math.min(230, 150 - 45 * a)) : 0; vol[q + 1] = z < 20 ? Math.max(0, Math.min(200, 90 - 30 * a)) : 0; }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.activeTexture(gl.TEXTURE0 + units.vol); gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, N, N, K, 0, gl.RGBA, gl.UNSIGNED_BYTE, vol);
    gl.activeTexture(gl.TEXTURE0 + units.noiseTex); gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 32, 32, 32, 0, gl.RGBA, gl.UNSIGNED_BYTE, h.bytes(131072)); for (const k of ['S', 'T', 'R']) gl.texParameteri(gl.TEXTURE_3D, gl['TEXTURE_WRAP_' + k], gl.REPEAT); gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.generateMipmap(gl.TEXTURE_3D);
    const S = { eye: [.1, -1.15, .05], size: [1, 1, .36], toKm: [50, 50, 50], sunDir: [-.5, -.5, .707], litDir: [-.5, -.5, .707], moonDir: [0, 0, -1], density: 1, detG0: [1, 1, 1], dnT: [1.25, .6, .48, .8], rain: .4, dayK: 1, expo: 1, toneExpo: 1, texel: [1 / N, 1 / N, 1 / K], detail: 1, detailKm: 1.5, hazeKm: 60, cloudContrast: 1, gfxOn: 1, dnRho: 1, airGain: 1, skyK: [1, 1, 1], marchK: [.4, .4, .02, .015], marchJ: [.3, 0, 2, 1.8], marchA: [.4, 2, 3], nearStep: [.04, .008, 1.25, 3], nestStep: 1, nestEase: 1, reachCell: [1, 1, 1], flowW: [1, 0, 0], regrid: [1, 1, 1, 1], stormTint: 1, bounce: .5, farCell: [1, 1], winK: 0 };
    for (const [k, v] of Object.entries(S)) { const l = u(k); if (l) gl['uniform' + (v.length ? v.length + 'fv' : '1f')](l, v); }
    for (const [k, v] of Object.entries({ quality: 1, useLight: 0, hasG: 0, insN: 0, hasGeo: 0 })) gl.uniform1i(u(k), v);
    for (const [k, c] of [['sunK', 3], ['hazeK', 3], ['airMS', 3]]) { const l = u(k + '[0]'); if (l) { const m = k === 'sunK' ? 8 : k === 'hazeK' ? 10 : 22; gl['uniform' + c + 'fv'](l, new Float32Array(m * c).fill(.8)); } }
    // looking north, a little up: the inverse of view and projection, by columns
    const t = Math.tan(.45), A = W / H, near = .01, far = 10, a = (near - far) / (2 * far * near), b = (far + near) / (2 * far * near), e = S.eye, cp = Math.cos(.12), sp = Math.sin(.12), f = [0, cp, sp], up = [0, -sp, cp];
    gl.uniformMatrix4fv(u('invVP'), false, [A * t, 0, 0, 0, up[0] * t, up[1] * t, up[2] * t, 0, e[0] * a, e[1] * a, e[2] * a, a, f[0] + e[0] * b, f[1] + e[1] * b, f[2] + e[2] * b, b]);
    h.fb(W, H, [gl.RGBA8]); gl.useProgram(p); h.full(); return h.read(0, 0, W, H);
  };
}

/** what the pages ask of a context, which has to answer alike on both */
cases.questions = async (gl, h) => {
  const f = h.fb(4, 4), t = h.tex(gl.TEXTURE_2D); gl.viewport(1, 2, 3, 4); gl.clearColor(.25, .5, .75, 1);
  const x = ['EXT_color_buffer_float', 'OES_texture_float_linear', 'KHR_parallel_shader_compile', 'WEBGL_debug_renderer_info', 'EXT_disjoint_timer_query_webgl2', 'EXT_texture_filter_anisotropic'].map(n => +!!gl.getExtension(n)), q = gl.getExtension('EXT_disjoint_timer_query_webgl2'), P = k => gl.getParameter(k);
  return { data: Float32Array.from([...x, P(gl.FRAMEBUFFER_BINDING) === f, P(gl.TEXTURE_BINDING_2D) === t, ...P(gl.VIEWPORT), ...P(gl.COLOR_CLEAR_VALUE), P(q.GPU_DISJOINT_EXT), P(gl.MAX_DRAW_BUFFERS), P(gl.MAX_COLOR_ATTACHMENTS), P(gl.MAX_TEXTURE_IMAGE_UNITS), P(gl.MAX_TEXTURE_SIZE), typeof P(gl.RENDERER) === 'string', gl.getError(), gl.isContextLost(), gl.canvas instanceof HTMLCanvasElement]), ch: 1 };
};

/** what only the layer does: each returns nothing, or throws the reason */
export const rules = {
  async sync_read_names_the_other(gl, h) { h.fb(4, 4); try { gl.readPixels(0, 0, 4, 4, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(64)); } catch (e) { if (/readPixelsAsync/.test(e.message)) return; throw e; } throw new Error('it did not throw'); },
  async unsupported_calls_throw(gl) { for (const [k, f] of [['beginTransformFeedback', () => gl.beginTransformFeedback(0)], ['uniformBlockBinding', () => gl.uniformBlockBinding()], ['compressedTexImage2D', () => gl.compressedTexImage2D()], ['ALPHA', () => { gl.bindTexture(gl.TEXTURE_2D, gl.createTexture()); gl.texImage2D(gl.TEXTURE_2D, 0, gl.ALPHA, 1, 1, 0, gl.ALPHA, gl.UNSIGNED_BYTE, null); }]]) { let m = ''; try { f(); } catch (e) { m = e.message; } if (!m.includes(k)) throw new Error(k + ' gave: ' + m); } },
  async is_a_webgl2_context(gl) { if (!(gl instanceof WebGL2RenderingContext) || gl instanceof WebGLRenderingContext || gl.isWebGPU !== true) throw new Error('kind'); if (gl.TEXTURE_2D !== 3553 || !gl.canvas || gl.drawingBufferWidth !== gl.canvas.width) throw new Error('constants'); },
  async a_wgsl_error_is_reported(gl) { gl.device.createShaderModule({ code: 'fn broken( {' }); await gl.device.queue.onSubmittedWorkDone(); const t = performance.now(); let e; while (!(e = gl.getError()) && performance.now() - t < 2000) await new Promise(r => setTimeout(r, 10)); if (e !== gl.INVALID_OPERATION) throw new Error('getError says nothing'); },
  async a_short_buffer_spoils_only_its_draw(gl, h) { h.fb(4, 4); h.show('void main(){ o = vec4(1.0); }'); h.prog(POS, '#version 300 es\nprecision highp float; out vec4 o; void main(){ o = vec4(0.0); }'); h.buf(new Float32Array(3)); h.attr(0, 3); gl.drawArrays(gl.TRIANGLES, 0, 3); if (gl.getError() !== gl.INVALID_OPERATION) throw new Error('no error'); const r = await h.read(0, 0, 4, 4); if (r.data.some(x => x !== 255)) throw new Error('the frame was lost'); },
  async a_lost_device_tells_the_canvas(gl) { let told = 0; gl.canvas.addEventListener('webglcontextlost', () => told++); gl.getExtension('WEBGL_lose_context').loseContext(); const t = performance.now(); while (!told && performance.now() - t < 2000) await new Promise(r => setTimeout(r, 5)); if (!told || !gl.isContextLost()) throw new Error('no event'); gl.drawArrays(gl.TRIANGLES, 0, 3); },
  async a_frame_shown(gl, h) {                            // (no limit: the time is for the reader)
    document.body.append(gl.canvas); gl.canvas.width = 1920; gl.canvas.height = 1080; gl.viewport(0, 0, 1920, 1080); const p = h.prog(FULL, fs('uniform float k; void main(){ o = vec4(uv, k, 1.0); }')), u = h.u(p, 'k'); let cpu = 0, t0;
    for (let i = -20; i < 300; i++) { if (!i) { await gl.device.queue.onSubmittedWorkDone(); cpu = 0; t0 = performance.now(); } const t = performance.now(); gl.uniform1f(u, i / 300); h.full(); gl.flush(); cpu += performance.now() - t; if (i % 3 === 0) await gl.device.queue.onSubmittedWorkDone(); }
    await gl.device.queue.onSubmittedWorkDone(); const all = performance.now() - t0; gl.canvas.remove(); return `${(all / 300).toFixed(3)} ms for each of 300 frames of 1920x1080, ${(cpu / 300).toFixed(3)} ms of it the page's`;
  },
  async timer_query(gl, h) {
    const x = gl.getExtension('EXT_disjoint_timer_query_webgl2'); if (!x) throw new Error('no timestamps on this device'); h.fb(512, 512); const q = gl.createQuery(); gl.beginQuery(x.TIME_ELAPSED_EXT, q); if (gl.getQuery(x.TIME_ELAPSED_EXT, gl.CURRENT_QUERY) !== q) throw new Error('CURRENT_QUERY'); h.show('void main(){ float a = 0.0; for (int i = 0; i < 20000; i++) a += sin(a + float(i) * uv.x); o = vec4(a); }'); gl.endQuery(x.TIME_ELAPSED_EXT);
    if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) throw new Error('ready at once'); const t = performance.now(); while (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE) && performance.now() - t < 5000) await new Promise(r => setTimeout(r, 5)); const ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6; if (!(ms > .05 && ms < 5000)) throw new Error(ms + ' ms'); return `${ms.toFixed(2)} ms`;
  },
  async a_fence_waits_for_the_work(gl, h) { h.fb(512, 512); h.show('void main(){ float a = 0.0; for (int i = 0; i < 20000; i++) a += sin(a + float(i) * uv.x); o = vec4(a); }'); const s = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); if (gl.getSyncParameter(s, gl.SYNC_STATUS) !== gl.UNSIGNALED || gl.clientWaitSync(s, 0, 0) !== gl.TIMEOUT_EXPIRED) throw new Error('signaled at once'); const t = performance.now(); while (gl.getSyncParameter(s, gl.SYNC_STATUS) !== gl.SIGNALED) { if (performance.now() - t > 5000) throw new Error('never signaled'); await new Promise(r => setTimeout(r, 3)); } },
};

// a clear no draw has followed yet, then an upload into the same texture: the upload stays
cases.clear_then_upload = async (gl, h) => {
  const f = h.fb(8, 8); gl.clearColor(1, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindTexture(gl.TEXTURE_2D, f.tex[0]); gl.texSubImage2D(gl.TEXTURE_2D, 0, 2, 2, 4, 4, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(64).fill(90));
  return h.read(0, 0, 8, 8);
};
// what GL refuses or ignores for one draw must not cost the draws around it
cases.a_refused_draw_costs_only_itself = async (gl, h) => {
  const f = h.fb(8, 8); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.SCISSOR_TEST);
  const plain = h.prog(FULL, fs('void main(){ o = vec4(uv, 0.5, 1.0); }')); gl.scissor(0, 0, 4, 8); h.full();
  const own = h.prog(FULL, fs('uniform sampler2D t; void main(){ o = texture(t, uv) + 0.3; }')); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, f.tex[0]); gl.uniform1i(h.u(own, 't'), 0);
  const warn = console.warn; console.warn = () => {}; h.full(); console.warn = warn;      // (the layer says why)
  const refused = gl.getError() === gl.INVALID_OPERATION; gl.bindTexture(gl.TEXTURE_2D, null);
  gl.useProgram(plain); gl.drawBuffers([gl.NONE]); h.full(); gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
  gl.scissor(4, 0, 2, 8); h.full(); gl.disable(gl.SCISSOR_TEST);
  const r = await h.read(0, 0, 8, 8); if (!refused) throw new Error('the draw was not refused'); return r;
};
// 1 - n.v a rounding step under 0, to a power
cases.pow_just_under_zero = async (gl, h) => {
  h.fb(8, 8); const p = h.prog(FULL, fs('uniform float k; void main(){ o = vec4(0.25 + pow(1.0 - k * (1.0 + uv.x * 1e-6), 5.0), pow(uv.y, 2.2), 0.5, 1.0); }'));
  gl.uniform1f(h.u(p, 'k'), 1.0000002); h.full(); return h.read(0, 0, 8, 8);
};
// a loop that can end early reads level 0, itself and by the functions it calls; the same function elsewhere, and a loop that runs through, do not
const coloured = (gl, h) => {
  const t = h.tex(gl.TEXTURE_2D, gl.LINEAR_MIPMAP_LINEAR, gl.REPEAT);
  for (let l = 0; l < 7; l++) { const n = 64 >> l, d = new Uint8Array(4 * n * n); for (let i = 0; i < d.length; i += 4) d.set([l * 36, 255 - l * 36, l % 2 * 200, 255], i); gl.texImage2D(gl.TEXTURE_2D, l, gl.RGBA, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, d); }
  return t;
};
for (const [name, body] of Object.entries({
  levels_in_a_loop_with_break: 'for (int i = 0; i < 4; i++) { if (float(i) > k) break; c += texture(t, uv * 9.0 + float(i)) * 0.25; }',
  levels_in_a_loop_with_continue: 'for (int i = 0; i < 4; i++) { if (float(i) < k - 2.0) continue; c += texture(t, uv * 9.0 + float(i)) * 0.25; }',
  slopes_in_a_loop_with_break: 'for (int i = 0; i < 4; i++) { if (float(i) > k) break; c += vec4(fwidth(uv * 3.0), dFdx(uv.x) * 9.0, dFdy(uv.y) * 9.0) + 0.1; }',
  slopes_in_a_loop_run_through: 'for (int i = 0; i < 4; i++) c += vec4(fwidth(uv * 3.0), dFdx(uv.x) * 9.0, dFdy(uv.y) * 9.0) * 0.2;',
  slopes_in_a_function_called_from_a_loop: 'for (int i = 0; i < 4; i++) { if (float(i) > k) break; c += e(uv) * 0.3; } c += e(uv);',
  levels_in_a_loop_with_a_switch: 'for (int i = 0; i < 4; i++) { switch (i) { case 0: { c.a += 0.1; } break; default: { c.a += 0.05; } break; } c += texture(t, uv * 9.0 + float(i)) * 0.2; }',
  levels_in_a_loop_run_through: 'for (int i = 0; i < 4; i++) c += texture(t, uv * 9.0 + float(i)) * 0.25;',
  levels_in_a_function_called_from_a_loop: 'for (int i = 0; i < 4; i++) { if (float(i) > k) break; c += g(uv * 9.0 + float(i)) * 0.125; } c += g(uv * 9.0) * 0.5;',
  levels_in_a_loop_inside_one_with_break: 'for (int j = 0; j < 2; j++) { if (float(j) > k) break; for (int i = 0; i < 2; i++) c += texture(t, uv * 9.0 + float(i)) * 0.25; }',
  levels_in_a_loop_round_one_with_break: 'for (int j = 0; j < 2; j++) { c += texture(t, uv * 9.0) * 0.25; for (int i = 0; i < 4; i++) { if (float(i) > k) break; c.a += 0.1; } }',
})) cases[name] = async (gl, h) => {
  coloured(gl, h); h.fb(16, 16); const p = h.prog(FULL, fs(`uniform sampler2D t; uniform float k; vec4 e(vec2 q) { return vec4(fwidth(q) * 4.0, 0.1, 0.2); } vec4 f(vec2 q) { return texture(t, q); } vec4 g(vec2 q) { return f(q) * 0.5 + f(q.yx) * 0.5; } void main(){ vec4 c = vec4(0.0); ${body} o = c; }`));
  gl.uniform1i(h.u(p, 't'), 0); gl.uniform1f(h.u(p, 'k'), 2.5); h.full(); return h.read(0, 0, 16, 16);
};

// the pixel a quad's derivatives are taken from, and the level a texture is read at across a jump: in a framebuffer and on the canvas
const QUADS = 'uniform sampler2D t; void main(){ vec2 p = gl_FragCoord.xy; float j = step(21.0, p.x + p.y * 0.37) * 0.2; o = vec4(dFdy(p.y * p.y + p.x * p.y) / 130.0, dFdx(p.x * p.x + p.x * p.y) / 130.0, texture(t, uv * 3.0 + j).r, 1.0); }';
cases.quads_in_a_framebuffer = async (gl, h) => { coloured(gl, h); h.fb(64, 64); const p = h.prog(FULL, fs(QUADS)); gl.uniform1i(h.u(p, 't'), 0); h.full(); return h.read(0, 0, 64, 64); };
cases.quads_on_the_canvas = async (gl, h) => { coloured(gl, h); gl.bindFramebuffer(gl.FRAMEBUFFER, null); const w = gl.canvas.width, hh = gl.canvas.height; gl.viewport(0, 0, w, hh); const p = h.prog(FULL, fs(QUADS)); gl.uniform1i(h.u(p, 't'), 0); h.full(); return h.read(0, 0, w, hh); };

// three-channel integers: the alpha a shader reads is 1
cases.rgb8ui_alpha = async (gl, h) => { h.tex(gl.TEXTURE_2D); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8UI, 4, 4, 0, gl.RGB_INTEGER, gl.UNSIGNED_BYTE, new Uint8Array(48).fill(7)); h.fb(4, 4); const p = h.prog(FULL, fs('uniform highp usampler2D t; void main(){ o = vec4(texelFetch(t, ivec2(1), 0)) / 255.0; }')); gl.uniform1i(h.u(p, 't'), 0); h.full(); return h.read(0, 0, 4, 4); };
