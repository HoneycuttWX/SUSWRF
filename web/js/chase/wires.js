'use strict';
// The detailed map's wires (power lines, fence wire), drawn over the finished picture (render.js).  A wire is centimetres
// thick: a pixel further off than some 30 m is wider than it, and drawn as a solid shape it was there only in the pixels
// whose middle it happened to cross -- a row of dashes.  Here each is a line smoothed over the pixels beside it, as
// opaque as the share of the pixel it covers, with what is really behind it showing through.  That cannot be had in the
// map's own picture, which keeps one surface a pixel.  What stands nearer hides it, and so do cloud, rain and a tornado's dust
// on the way (wildfx.js veil).  Until the program is built, or if it does not build, the map draws them solid as before.
const Wires = (() => {
  // how opaque a wire w pixels wide is, d pixels from its middle: the wire's width smoothed by a tent a pixel each way.
  // One thinner than a pixel keeps a little more than its share, or a line would be gone long before its pylons are
  const SEEN = 0.6;
  const COVER = `
  float ramp(float x) { x = clamp(x, -1.0, 1.0); return x < 0.0 ? 0.5 * (x + 1.0) * (x + 1.0) : 1.0 - 0.5 * (1.0 - x) * (1.0 - x); }
  float cover(float d, float w) { return (ramp(d + 0.5 * w) - ramp(d - 0.5 * w)) * (w < 1.0 ? pow(w, ${(SEEN - 1).toFixed(1)}) : 1.0); }`;
  const ramp = x => { x = Math.max(-1, Math.min(1, x)); return x < 0 ? 0.5 * (x + 1) * (x + 1) : 1 - 0.5 * (1 - x) * (1 - x); };
  const cover = (d, w) => (ramp(d + 0.5 * w) - ramp(d - 0.5 * w)) * (w < 1 ? Math.pow(w, SEEN - 1) : 1);
  // a, b: a wire's two ends, m from the map's place `org` (x, y up, z); view, proj: the map's camera
  const vs = veil => `#version 300 es
  precision highp float; precision highp sampler3D;
  layout(location = 0) in vec3 a; layout(location = 1) in vec3 b;
  uniform mat4 view; uniform vec2 proj, res; uniform float rad, near, toBox; uniform vec3 eyeO, alb, sunG, skyG, flashC; uniform vec4 day;
  uniform sampler3D lightT; uniform int hasL;` + veil + `
  out float d; out float vd; flat out float wid; flat out vec3 col; out float see;
  vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
  float fdiff(float t) { return 1.0 / (1.0 + 0.12 * t) - exp(-0.12 * t); }
  void main() {
    int c = int[6](0, 1, 2, 2, 1, 3)[gl_VertexID];
    vec3 A = (view * vec4(a, 1.0)).xyz, B = (view * vec4(b, 1.0)).xyz;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); d = vd = wid = see = 0.0; col = vec3(0.0);
    if (A.z > -near && B.z > -near) return;
    vec3 wa = a, wb = b; float k = (-near - A.z) / (B.z - A.z + (B.z == A.z ? 1e-6 : 0.0));       // (cut where it passes the camera)
    if (A.z > -near) { A = mix(A, B, k); wa = mix(a, b, k); } else if (B.z > -near) { B = mix(A, B, k); wb = mix(a, b, k); }
    vec2 pa = A.xy * proj / -A.z * 0.5 * res, pb = B.xy * proj / -B.z * 0.5 * res, t = pb - pa;
    float l = length(t); t = l > 1e-4 ? t / l : vec2(1.0, 0.0);
    bool far = c > 1; vec3 P = far ? B : A, w = (far ? wb : wa) - eyeO;
    float px = rad * proj.y * res.y / -P.z;                                                       // its width, pixels
    float pm = rad * proj.y * res.y / -(0.5 * (A.z + B.z));
    d = ((c & 1) == 0 ? -1.0 : 1.0) * (0.5 * max(px, pm) + 1.0); wid = pm;
    vec2 at = (far ? pb : pa) + vec2(-t.y, t.x) * d;
    vd = length(P) * toBox;
    gl_Position = vec4(at / (0.5 * res) * -P.z, 0.0, -P.z);
    float D = length(w); vec3 e = vec3(w.x, -w.z, w.y);                                            // (east, north, up)
    see = cN > 0 || dstK > 0.0 ? exp(-veil(e / max(D, 1.0), 0.0, D, 0.5)) : 1.0;
    // lit as the map's surfaces are (render.js mapL): the sun and the sky through the cloud over it
    vec2 lt = vec2(0.0);
    if (hasL == 1) lt = exp2(textureLod(lightT, vec3((e.xy - cb[0].xy) * cb[0].zw, (e.z + vE.x) / ct[0].x), 0.0).rg) - 1.0;
    vec3 L = sunG * (0.68 * exp(-lt.x) * day.x + 0.7 * fdiff(lt.x)) + 0.32 * (0.25 + 0.75 * exp(-0.45 * lt.y)) * skyG;
    col = pow(aces(alb * (L * day.y + 0.4 * flashC) * 0.85 * day.z), vec3(1.0 / 2.2));
  }`;
  const FS = `#version 300 es
  precision highp float;
  in float d; in float vd; flat in float wid; flat in vec3 col; in float see;
  uniform sampler2D geoT; uniform float slack; out vec4 o;` + COVER + `
  void main() {
    float g = abs(texelFetch(geoT, ivec2(gl_FragCoord.xy), 0).r), a = cover(d, wid) * see;
    if (a < 0.004 || (g > 0.0 && vd > g * 1.002 + slack)) discard;
    o = vec4(col, a);
  }`;
  let P = null, failed = false;
  const bufs = new Map();
  // the two ends of each of a family's wires (instance matrices: a wire 1 long down z, scaled), m from org
  function ends(m, n, org, out = new Float32Array(6 * n)) {
    for (let i = 0; i < n; i++) {
      const o = 16 * i, q = 6 * i;
      for (let k = 0; k < 3; k++) { const h = 0.5 * m[o + 8 + k], c = m[o + 12 + k] - org[k]; out[q + k] = c - h; out[q + 3 + k] = c + h; }
    }
    return out;
  }
  function ready(c) {
    if (P || failed) return !!P;
    try { const r = WildFx.make(c, 'wires', { wires: [vs(WildFx.veil.SRC), FS] }); P = r && r.wires; }
    catch (e) { failed = true; console.warn('chase: the wires stay solid:', e.message); }
    return !!P;
  }
  // c: as WildFx.over's (render.js wildCtx), and air: the sun's and the sky's light; w: the map's (world.js wires): { list: [{ name, m, n, version, rad, col }],
  // view, proj, eye, near, solid(on) }, scale: chase metres a map metre
  function draw(c, w, scale) {
    if (!w || !ready(c)) return;
    w.solid(false);
    const gl = c.gl, u = P.u, v = c.view, nt = v.night || {}, el = v.sun[2], sm = (a, b, x) => { x = Math.max(0, Math.min(1, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
    if (!w.list.some(f => f.n)) return;
    gl.useProgram(P);
    gl.uniform2f(u.proj, w.proj[0], w.proj[5]); gl.uniform2f(u.res, c.W, c.H); gl.uniform1f(u.near, w.near);
    gl.uniform1f(u.toBox, scale * c.s); gl.uniform1f(u.slack, 0.05 * c.s);
    const A = c.air, dayK = nt.dayK === undefined ? 1 : nt.dayK, up = 1 + 1.2 * sm(-0.05, 0.05, el) * (1 - sm(0.1, 0.4, el)), fl = v.flash && v.flash.amb || [0, 0, 0];
    gl.uniform3f(u.sunG, A.sun[0], A.sun[1], A.sun[2]); gl.uniform3f(u.skyG, ...Array.from(A.sky).slice(0, 3).map(q => Math.pow(Math.min(q, 1), 0.35) * up));
    gl.uniform4f(u.day, sm(-0.02, 0.2, el), dayK + (1 - dayK) * (0.03 + 0.03 * (nt.moonK || 0)), nt.expo || 1, 0); gl.uniform3f(u.flashC, ...fl);
    WildFx.veil.set(c, u, [3, 4, 5, 6, 11, 12]);
    const cl = c.clouds()[0], lit = cl && cl.light;
    gl.activeTexture(gl.TEXTURE8); gl.bindTexture(gl.TEXTURE_3D, lit || null); gl.uniform1i(u.lightT, 8); gl.uniform1i(u.hasL, lit ? 1 : 0);
    gl.activeTexture(gl.TEXTURE7); gl.bindTexture(gl.TEXTURE_2D, c.gb.dist); gl.uniform1i(u.geoT, 7);
    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    gl.disable(gl.CULL_FACE); gl.disable(gl.DEPTH_TEST);
    for (const f of w.list) {
      if (!f.n) continue;
      let b = bufs.get(f.name);
      if (!b) {
        bufs.set(f.name, b = { vao: gl.createVertexArray(), buf: gl.createBuffer(), version: -1, n: 0, org: [0, 0, 0] });
        gl.bindVertexArray(b.vao); gl.bindBuffer(gl.ARRAY_BUFFER, b.buf);
        for (const i of [0, 1]) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, 12 * i); gl.vertexAttribDivisor(i, 1); }
      }
      gl.bindVertexArray(b.vao);
      if (b.version !== f.version || b.n !== f.n) {
        b.org = [f.m[12], f.m[13], f.m[14]]; b.version = f.version; b.n = f.n;
        gl.bindBuffer(gl.ARRAY_BUFFER, b.buf); gl.bufferData(gl.ARRAY_BUFFER, ends(f.m, f.n, b.org), gl.DYNAMIC_DRAW);
      }
      const e = [0, 1, 2].map(k => w.eye[k] - b.org[k]), V = Float32Array.from(w.view);              // the camera, from org
      for (let k = 0; k < 3; k++) V[12 + k] = -(V[k] * e[0] + V[4 + k] * e[1] + V[8 + k] * e[2]);
      gl.uniformMatrix4fv(u.view, false, V); gl.uniform3f(u.eyeO, ...e);
      // (the map's light on it: the sky's all round and about half the sun's, as worldlink.js gives them)
      const day = Math.max(0, Math.min(1, (el + 0.02) / 0.32)), E = (0.95 * (0.45 + 0.55 * day) + 1.0 * day) / Math.PI;
      gl.uniform1f(u.rad, f.rad); gl.uniform3f(u.alb, ...f.col.map(q => q * E));
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, f.n);
    }
    gl.bindVertexArray(null); gl.disable(gl.BLEND);
  }
  return { draw, _cover: cover, _ends: ends, _src: { vs, FS } };
})();
if (typeof window !== 'undefined') window.Wires = Wires;
if (typeof module !== 'undefined') module.exports = Wires;
