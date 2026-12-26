'use strict';
// SUSWRF 3.4.8 temporal clouds: the cloud's own motion between two frames, and where history must not be trusted.
//
// The temporal resolve (cloudtemporal.js) reprojects a pixel's representative cloud point P (render/box space:
// x, y centred on the volume box's centre, z from the model's zero; 1 unit = 1/k km) into last frame with
//   Pprev = P - cmMotion(P)            (camera motion comes only from prevVP; cmMotion is the cloud's own motion)
// and lowers the history weight by cmReactive(P) near tornadoes, mesocyclones and nests that changed.
//
// What really moved on screen between two frames (render.js, see handoff I5.md):
//  * the coarse cloud of the box (volTex) moves only when advance() runs a main mix pass (MIX_FS carries it along the
//    newest's 3-D wind by (fMain_now - fMain_prev) * (tB - tA) model seconds), likewise each nest on a nest pass;
//  * the sub-grid detail (flowK, domain warp) rides the storm drift every frame: drift * (shownT_now - shownT_prev).
// So, in the box:  D = kPerM * (drift*dTShown + (W_box - drift)*dTMain)
//     in a nest i: D_i = kPerM * (drift*det_i*dTShown + (W_i - drift*det_i)*dTIns_i)   (det_i: the nest's detail
//                  share, 0 on the tornado's fine nests as gDet), blended coarsest to finest with the renderer's own
//                  nest weight (insW: 20 % border, finest wins), and faded to 0 just outside the box (far cloud:
//                  never carried).  dTMain / dTIns are 0 on frames without that pass: no double counting.
//
// Browser: global CloudMotion.  Node: module.exports (tests use the CPU reference below).
const CloudMotion = (() => {
  // ------------------------------------------------------------------------------------------------ GLSL
  // Needs `precision highp float;` from the host shader before it.  Samplers: 5 sampler3D (cmWind, cmWIns0..3),
  // bound by bind() at unitBase .. unitBase+4.  Every texture read is textureLod (non-uniform control flow).
  const STEPS = 0;                      // render.js MIX_FS STEPS (0: 3.4.9's one midpoint step)
  const GLSL = `
  // ---- CloudMotion (cloudmotion.js): the cloud's own motion between frames, and the reactive mask ----
  uniform highp sampler3D cmWind, cmWIns0, cmWIns1, cmWIns2, cmWIns3;   // RGB8 wind, (byte-128)*0.5 m/s, half-res
  uniform int cmOn, cmHasWind, cmInsN, cmVtxN, cmChgN, cmGradOn;
  uniform vec3 cmSize;                       // the box (box units): G.sx, G.sy, G.sz
  uniform float cmKPerM, cmKPerKm;           // box units per m, per km (G.k/1000, G.k)
  uniform vec2 cmDrift;                      // storm drift (m/s): head.drift
  uniform float cmDTShown, cmDTMain, cmBoxDet; // model s: shownT step, main-grid content step; box detail share
  uniform vec4 cmInsBox[4]; uniform float cmInsTop[4];   // nests (box units), finest first, as the cloud pass's
  uniform vec4 cmInsVel[4];                  // each nest's rotation travel (m/s), s to its wind's moment, s traced
  uniform vec2 cmInsGlide[4];                // each nest's travel since the last frame drawn between its blends (m)
  uniform vec4 cmInsDT, cmInsDet;            // per nest: its content step (model s, 0 = not carried), detail share
  uniform vec4 cmVtx[8];                     // vortices: x, y, core radius (box units), wind (m/s): <= 4 now, <= 4 last frame
  uniform vec4 cmChgBox[8]; uniform float cmChgK[8], cmChgTop[8];       // nest boxes that changed (old and new)
  vec3 cmDec(vec3 t) { return (t * 255.0 - 128.0) * 0.5; }
  // the renderer's nest weight (volume.js insW): 1 inside, 0 outside, over its outer 20 % (sides and top)
  float cmInsW(vec3 P, int i, out vec3 u) {
    vec4 b = cmInsBox[i];
    u = vec3((P.x - b.x) / (b.z - b.x), (P.y - b.y) / (b.w - b.y), P.z / cmInsTop[i]);
    if (any(lessThan(u, vec3(0.0))) || any(greaterThan(u, vec3(1.0)))) return 0.0;
    vec2 e = min(u.xy, 1.0 - u.xy);
    return smoothstep(0.0, 1.0, clamp(min(min(e.x, e.y), 1.0 - u.z) / 0.2, 0.0, 1.0));
  }
  // one nest's motion (m): the detail with the drift, the rest with its wind over its own content step
  // (that wind as render.js traceFlow shows it: read where the vortex is at the wind's own moment, and giving way to
  // the vortex's travel where the traced air would have turned too far)
  // (3.4.10: STEPS as render.js MIX_FS STEPS. A trace that follows the turn is the flow itself, and what it shows moves
  // with the wind at its own place, held back where a single step of the trace is.  cmInsGlide: the nest's own travel between two blends, m)
  vec3 cmNestD(highp sampler3D s, vec3 u, int i, float dT, float det) {
    vec3 dr = vec3(cmDrift, 0.0) * det, W = dr;
    if (dT != 0.0) {
      vec4 b = cmInsBox[i], q = cmInsVel[i];
      vec3 V = vec3(q.xy, 0.0), m = vec3(cmKPerM) / vec3(b.zw - b.xy, cmInsTop[i]);     // u per m
      u += V * q.z * m;
      vec3 d = cmDec(textureLod(s, u, 0.0).rgb) - V;
      float cell = 0.5 / (m.x * float(textureSize(s, 0).x)), run = dot(d.xy, d.xy) * q.w * q.w / (cell * cell);
      if (${STEPS} > 0) {
        if (cell < 200.0 && run > 0.25) {
          vec3 e = cmDec(textureLod(s, u + 0.5 * d * q.w / ${Math.max(1, STEPS)}.0 * m, 0.0).rgb) - V;
          d *= 1.0 - smoothstep(0.25, 1.0, run) * smoothstep(0.2, 0.6, length(e.xy - d.xy) / max(length(d.xy), 1e-3));
        }
      } else if (cell < 200.0 && run > 0.25) {
        vec3 e = cmDec(textureLod(s, u + 0.5 * d * q.w * m, 0.0).rgb) - V;
        d = mix(d, d * (1.0 - smoothstep(0.35, 1.0, length(e.xy - d.xy) / length(d.xy))), smoothstep(0.25, 1.0, run));
      }
      // (3.4.10) in and close round a tornado what shows is the funnel, and it goes with the vortex: the swirl past its
      // still outline is no motion of it
      vec2 at = b.xy + u.xy * (b.zw - b.xy);
      for (int j = 0; j < 4; j++) if (j < cmVtxN) d *= smoothstep(4.0, 12.0, length(at - cmVtx[j].xy) / max(cmVtx[j].z, 1e-6));
      W = V + d;
    }
    return dr * cmDTShown + (W - dr) * dT + vec3(cmInsGlide[i], 0.0);
  }
  bool cmBad(vec3 P) { return !(abs(P.x) < 1000.0 && abs(P.y) < 1000.0 && abs(P.z) < 1000.0); }
  // the displacement (box units) of the cloud at P since last frame: Pprev = P - cmMotion(P)
  vec3 cmMotion(vec3 P) {
    if (cmOn == 0 || cmBad(P)) return vec3(0.0);
    vec3 uvw = vec3(P.x / cmSize.x + 0.5, P.y / cmSize.y + 0.5, P.z / cmSize.z);
    vec2 e = min(uvw.xy, 1.0 - uvw.xy);
    float inB = smoothstep(-0.02, 0.0, min(e.x, e.y));       // the far cloud beyond the box is never carried
    if (inB <= 0.0) return vec3(0.0);
    vec3 dr = vec3(cmDrift, 0.0) * cmBoxDet;
    vec3 W = cmHasWind == 1 && cmDTMain != 0.0 ? cmDec(textureLod(cmWind, clamp(uvw, 0.0, 1.0), 0.0).rgb) : dr;
    vec3 D = dr * cmDTShown + (W - dr) * cmDTMain;
    if (cmInsN > 0) {                                        // coarsest to finest, as nested()
      vec3 u; float w;
      if (cmInsN > 3) { w = cmInsW(P, 3, u); if (w > 0.0) D = mix(D, cmNestD(cmWIns3, u, 3, cmInsDT.w, cmInsDet.w), w); }
      if (cmInsN > 2) { w = cmInsW(P, 2, u); if (w > 0.0) D = mix(D, cmNestD(cmWIns2, u, 2, cmInsDT.z, cmInsDet.z), w); }
      if (cmInsN > 1) { w = cmInsW(P, 1, u); if (w > 0.0) D = mix(D, cmNestD(cmWIns1, u, 1, cmInsDT.y, cmInsDet.y), w); }
      w = cmInsW(P, 0, u); if (w > 0.0) D = mix(D, cmNestD(cmWIns0, u, 0, cmInsDT.x, cmInsDet.x), w);
    }
    return D * (cmKPerM * inB);
  }
  // 0..1: how little the history at P is to be trusted -- tornado cores (3 core radii, fading to 6), the
  // mesocyclone round them, nests whose box changed this frame (old and new box, soft edges), and (finest nest)
  // strong rotation / shear of its wind
  float cmReactive(vec3 P) {
    if (cmOn == 0 || cmBad(P)) return 0.0;
    float r = 0.0, zkm = P.z / cmKPerKm;
    float zc = 1.0 - smoothstep(4.0, 8.0, zkm), zm = 1.0 - smoothstep(9.0, 14.0, zkm);
    for (int i = 0; i < 8; i++) {
      if (i >= cmVtxN) break;
      vec4 v = cmVtx[i];
      float d = length(P.xy - v.xy), R = v.z;
      float s = mix(0.8, 1.0, clamp((v.w - 20.0) / 40.0, 0.0, 1.0));   // EF0 0.8 .. 60 m/s 1
      r = max(r, 0.6 * s * zc * (1.0 - smoothstep(1.5 * R, 4.0 * R, d)));   // fix 1: peak 0.6, never history-free
      float Rm = clamp(8.0 * R, 1.2 * cmKPerKm, 3.0 * cmKPerKm);
      r = max(r, 0.2 * zm * (1.0 - smoothstep(Rm, 2.0 * Rm, d)));
    }
    for (int j = 0; j < 8; j++) {
      if (j >= cmChgN) break;
      vec4 b = cmChgBox[j];
      vec2 u = (P.xy - b.xy) / (b.zw - b.xy), e = min(u, 1.0 - u);
      float m = smoothstep(-0.15, 0.1, min(e.x, e.y)) * (1.0 - smoothstep(cmChgTop[j], 1.15 * cmChgTop[j], P.z));
      r = max(r, cmChgK[j] * m);
    }
    if (cmGradOn == 1 && cmInsN > 0) {
      vec3 u; float w = cmInsW(P, 0, u);
      if (w > 0.0) {
        vec2 h = 1.0 / vec2(textureSize(cmWIns0, 0).xy);
        vec3 ex = cmDec(textureLod(cmWIns0, u + vec3(h.x, 0.0, 0.0), 0.0).rgb) - cmDec(textureLod(cmWIns0, u - vec3(h.x, 0.0, 0.0), 0.0).rgb);
        vec3 ey = cmDec(textureLod(cmWIns0, u + vec3(0.0, h.y, 0.0), 0.0).rgb) - cmDec(textureLod(cmWIns0, u - vec3(0.0, h.y, 0.0), 0.0).rgb);
        vec2 hm = 2.0 * h * (cmInsBox[0].zw - cmInsBox[0].xy) / cmKPerM;   // metres across the central difference
        float dudx = ex.x / hm.x, dvdx = ex.y / hm.x, dudy = ey.x / hm.y, dvdy = ey.y / hm.y;
        float g = abs(dvdx - dudy) + 0.5 * length(vec2(dudx - dvdy, dvdx + dudy));   // |vorticity| + deformation/2
        r = max(r, 0.5 * w * zc * smoothstep(0.02, 0.1, g));
      }
    }
    return clamp(r, 0.0, 1.0);
  }
  // ---- end CloudMotion ----
`;

  // For the low-res march's out1.b (I1): per-sample reactivity, to be averaged with the same weights as tRep
  // (rAcc += w_i * cmMarchReactive(...); reactive = rAcc / max(wSum, 1e-4)).
  // cellKm: cellAt(p) * toKm.x; dustShare: gDust / sig(s) (dsh); flash: the flash light's share of the sample's light.
  const MARCH_GLSL = `
  float cmMarchReactive(float cellKm, float dustShare, float flash) {
    float rn = 0.35 * (1.0 - smoothstep(0.10, 0.18, cellKm)); // the tornado's own nests (cells under ~150 m): <= 0.35
    return clamp(max(max(rn, 2.0 * dustShare), flash), 0.0, 1.0);
  }
`;

  // ------------------------------------------------------------------------------------------------ uniforms (pure JS)
  const UNITS = 5;                      // samplers used: unitBase .. unitBase+4 (of the 8 reserved: 6..13)
  const NEST_K = 0.6;                   // reactive strength in a nest box that changed (nestChanged true)
  const fin = (v, d = 0) => (Number.isFinite(+v) ? +v : d);
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const coreR = w => Math.min(450, Math.max(80, 40 + 3 * fin(w)));   // render.js dustVortices: core radius (m)
  // Texture clocks survive a snapshot swap, whereas mix fractions start over at zero.
  // A held texture naturally gives zero, including when only the other grid ran.
  function textureStep(now, before) {
    return Number.isFinite(now) && Number.isFinite(before) && now > before ? now - before : 0;
  }
  // one preallocated set (bind() computes and consumes it at once: no allocation per frame)
  const U = {
    on: 0, hasWind: 0, insN: 0, vtxN: 0, chgN: 0, gradOn: 0, kPerM: 0, kPerKm: 0, dTShown: 0, dTMain: 0, boxDet: 0,
    size: new Float32Array(3), drift: new Float32Array(2), insBox: new Float32Array(16), insTop: new Float32Array(4),
    insDT: new Float32Array(4), insVel: new Float32Array(16), insGlide: new Float32Array(8), insDet: new Float32Array(4), vtx: new Float32Array(32), chgBox: new Float32Array(32),
    chgK: new Float32Array(8), chgTop: new Float32Array(8), insWind: [false, false, false, false]
  };
  // a box (m, world) -> box units
  function toUnits(b, cx, cy, k, out, o) {
    out[o] = (b[0] / 1000 - cx) * k; out[o + 1] = (b[1] / 1000 - cy) * k;
    out[o + 2] = (b[2] / 1000 - cx) * k; out[o + 3] = (b[3] / 1000 - cy) * k;
  }
  // state (render.js, per frame; see I5.md for where each comes from):
  //   k (G.k), cx, cy (box centre km), size [G.sx, G.sy, G.sz] (or box km + ztopKm), windB, wInsB[4], hasWind,
  //   insets (head.insets: box m, ztop m, dx m, wind) -- or insBox (F32 16, box units) + insTop (F32 4) + insN,
  //   insWarp[4], insVel[4] ([vx, vy, s to the wind's moment, s traced], optional), drift [mx, my], detail, dTShown, dTMain, dTIns (number or [4]),
  //   vortices [{x, y (world m), r (m, optional), wind}], prevVortices (optional, last frame's),
  //   nestChanged[4] (bool or 0..1), oldInsBox[4] (mixSt.insBoxA entries {box m, ztop m}, or box-unit arrays, or null),
  //   grad (default true), on (default true)
  function uniforms(state) {
    const s = state || {};
    const k = fin(s.k, 0.02), cx = fin(s.cx), cy = fin(s.cy);
    U.on = s.on === false || !state ? 0 : 1;
    U.kPerKm = k; U.kPerM = k / 1000;
    const sz = Array.isArray(s.size) || ArrayBuffer.isView(s.size) ? s.size : Array.isArray(s.sz) || ArrayBuffer.isView(s.sz) ? s.sz : null;
    if (sz) { U.size[0] = fin(sz[0], 2); U.size[1] = fin(sz[1], 2); U.size[2] = fin(sz[2], 0.36); }
    else if (s.box) { U.size[0] = (s.box[2] - s.box[0]) * k; U.size[1] = (s.box[3] - s.box[1]) * k; U.size[2] = fin(s.ztopKm, 18) * k; }
    else { U.size[0] = 2; U.size[1] = 2; U.size[2] = fin(s.ztopKm, 18) * k; }
    U.hasWind = s.hasWind !== false && !!(s.windB || s.hasWind === true) ? 1 : 0;
    const dr = s.drift || [0, 0];
    U.drift[0] = fin(dr[0]); U.drift[1] = fin(dr[1]);
    const det = s.detail === undefined ? 1 : fin(s.detail);
    U.boxDet = det > 0 ? 1 : 0;
    U.dTShown = fin(s.dTShown); U.dTMain = U.hasWind ? fin(s.dTMain) : 0;
    // nests
    U.insBox.fill(0); U.insTop.fill(1); U.insDT.fill(0); U.insVel.fill(0); U.insGlide.fill(0); U.insDet.fill(0);
    let n = 0;
    if (Array.isArray(s.insets)) {
      n = Math.min(4, s.insets.length);
      for (let i = 0; i < n; i++) {
        const ins = s.insets[i];
        toUnits(ins.box, cx, cy, k, U.insBox, 4 * i);
        U.insTop[i] = fin(ins.ztop, 5000) / 1000 * k;
        U.insWind[i] = !!ins.wind;
      }
    } else if (s.insBox) {
      n = Math.min(4, fin(s.insN, 0));
      for (let i = 0; i < 4 * n; i++) U.insBox[i] = fin(s.insBox[i]);
      for (let i = 0; i < n; i++) { U.insTop[i] = fin(s.insTop && s.insTop[i], 1); U.insWind[i] = !(s.insHasWind && s.insHasWind[i] === false); }
    }
    U.insN = n;
    for (let i = 0; i < n; i++) {
      const dx = fin(s.insDx ? s.insDx[i] : s.insets ? s.insets[i].dx : NaN, NaN);
      // (render.js gDet; s.insDetail[i] when given: the share of what shows in this nest that is noise on the drift. In a
      // vortex it stays small even with fine detail there: the funnel's outline is the model's)
      U.insDet[i] = s.insDetail ? fin(s.insDetail[i]) : det > 0 && Number.isFinite(dx) ? smooth(0.12, 0.35, dx / 1000) : 0;
      const dt = Array.isArray(s.dTIns) || ArrayBuffer.isView(s.dTIns) ? fin(s.dTIns[i]) : fin(s.dTIns);
      const carried = !s.insWarp || !!s.insWarp[i];
      U.insDT[i] = U.hasWind && U.insWind[i] && carried ? dt : 0;
      const q = s.insVel && s.insVel[i];
      if (q) for (let j = 0; j < 4; j++) U.insVel[4 * i + j] = fin(q[j]);
      const g = s.insGlide && s.insGlide[i];
      if (g) { U.insGlide[2 * i] = fin(g[0]); U.insGlide[2 * i + 1] = fin(g[1]); }
    }
    // vortices: the current ones first, then last frame's (both the funnel's new and old place)
    U.vtxN = 0;
    // (fix 1, M-9: 8 slots -- up to 4 current vortices, then up to 4 of last frame's: never crowded out)
    const addV = (list, cap) => {
      if (!list) return;
      for (const v of list) {
        if (U.vtxN >= cap) break;
        if (!v || !Number.isFinite(+v.x) || !Number.isFinite(+v.y)) continue;
        const o = 4 * U.vtxN++;
        U.vtx[o] = (v.x / 1000 - cx) * k; U.vtx[o + 1] = (v.y / 1000 - cy) * k;
        U.vtx[o + 2] = (Number.isFinite(+v.r) && v.r > 0 ? +v.r : coreR(v.wind)) / 1000 * k;
        U.vtx[o + 3] = fin(v.wind, 40);
      }
    };
    addV(s.vortices, 4); addV(s.prevVortices, U.vtxN + 4);
    // nest boxes that changed: the new box and the old one
    U.chgN = 0;
    const nc = s.nestChanged || [];
    for (let i = 0; i < 4; i++) {
      const c = nc[i];
      const kk = c === true ? NEST_K : Math.min(1, Math.max(0, fin(c)));
      if (!(kk > 0)) continue;
      if (i < n && U.chgN < 8) {
        const o = 4 * U.chgN;
        for (let j = 0; j < 4; j++) U.chgBox[o + j] = U.insBox[4 * i + j];
        U.chgTop[U.chgN] = U.insTop[i]; U.chgK[U.chgN++] = kk;
      }
      const old = s.oldInsBox && s.oldInsBox[i];
      if (old && U.chgN < 8) {
        const o = 4 * U.chgN;
        if (old.box) { toUnits(old.box, cx, cy, k, U.chgBox, o); U.chgTop[U.chgN] = fin(old.ztop, 5000) / 1000 * k; }
        else { for (let j = 0; j < 4; j++) U.chgBox[o + j] = fin(old[j]); U.chgTop[U.chgN] = fin(old[4], U.insTop[i] || 0.1); }
        U.chgK[U.chgN++] = kk;
      }
    }
    // the finest nest's shear/rotation (4 extra reads): only on a nest fine enough to hold a tornado
    const dx0 = n ? fin(s.insDx ? s.insDx[0] : s.insets ? s.insets[0].dx : NaN, NaN) : NaN;
    U.gradOn = s.grad !== false && U.hasWind && n > 0 && U.insWind[0] && (!Number.isFinite(dx0) || dx0 < 400) ? 1 : 0;
    return U;
  }

  // ------------------------------------------------------------------------------------------------ GL binding
  const NAMES = ['cmOn', 'cmHasWind', 'cmInsN', 'cmVtxN', 'cmChgN', 'cmGradOn', 'cmSize', 'cmKPerM', 'cmKPerKm',
    'cmDrift', 'cmDTShown', 'cmDTMain', 'cmBoxDet', 'cmInsBox', 'cmInsTop', 'cmInsVel', 'cmInsGlide', 'cmInsDT', 'cmInsDet', 'cmVtx', 'cmChgBox',
    'cmChgK', 'cmChgTop'];
  const SAMPLERS = ['cmWind', 'cmWIns0', 'cmWIns1', 'cmWIns2', 'cmWIns3'];
  const cache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  function locations(gl, prog) {
    let L = cache && cache.get(prog);
    if (L) return L;
    L = { unit: -1, s: SAMPLERS.map(n => gl.getUniformLocation(prog, n)) };
    for (const n of NAMES) L[n] = gl.getUniformLocation(prog, n);
    if (cache) cache.set(prog, L);
    return L;
  }
  // Sets this program's cm* uniforms and binds the winds at unitBase .. unitBase+4.  The program must be current
  // (gl.useProgram).  Returns the next free unit.  A sampler with nothing to read gets windB (never null: a
  // complete 3-D texture on every unit; its reads are skipped by the uniforms anyway).
  function bind(gl, prog, unitBase, state) {
    const base = unitBase === undefined || unitBase === null ? 6 : unitBase;
    const L = locations(gl, prog), u = uniforms(state);
    const s = state || {}, wb = s.windB || s.dummy3D || null, wi = s.wInsB || [];   // dummy3D: caller's 1x1x1 texture (no wind yet)
    for (let j = 0; j < UNITS; j++) {
      const t = j === 0 ? wb : (j - 1 < u.insN && wi[j - 1]) || wb;
      if (!t) continue;   // keep whatever complete texture the caller bound there (never bind null: driver warnings)
      gl.activeTexture(gl.TEXTURE0 + base + j); gl.bindTexture(gl.TEXTURE_3D, t);
    }
    if (L.unit !== base) { for (let j = 0; j < UNITS; j++) if (L.s[j]) gl.uniform1i(L.s[j], base + j); L.unit = base; }
    const i1 = (n, v) => { if (L[n]) gl.uniform1i(L[n], v); }, f1 = (n, v) => { if (L[n]) gl.uniform1f(L[n], v); };
    i1('cmOn', u.on); i1('cmHasWind', u.hasWind); i1('cmInsN', u.insN); i1('cmVtxN', u.vtxN); i1('cmChgN', u.chgN);
    i1('cmGradOn', u.gradOn);
    if (L.cmSize) gl.uniform3fv(L.cmSize, u.size);
    f1('cmKPerM', u.kPerM); f1('cmKPerKm', u.kPerKm); f1('cmDTShown', u.dTShown); f1('cmDTMain', u.dTMain);
    f1('cmBoxDet', u.boxDet);
    if (L.cmDrift) gl.uniform2fv(L.cmDrift, u.drift);
    if (L.cmInsBox) gl.uniform4fv(L.cmInsBox, u.insBox);
    if (L.cmInsTop) gl.uniform1fv(L.cmInsTop, u.insTop);
    if (L.cmInsVel) gl.uniform4fv(L.cmInsVel, u.insVel);
    if (L.cmInsGlide) gl.uniform2fv(L.cmInsGlide, u.insGlide);
    if (L.cmInsDT) gl.uniform4fv(L.cmInsDT, u.insDT);
    if (L.cmInsDet) gl.uniform4fv(L.cmInsDet, u.insDet);
    if (L.cmVtx) gl.uniform4fv(L.cmVtx, u.vtx);
    if (L.cmChgBox) gl.uniform4fv(L.cmChgBox, u.chgBox);
    if (L.cmChgK) gl.uniform1fv(L.cmChgK, u.chgK);
    if (L.cmChgTop) gl.uniform1fv(L.cmChgTop, u.chgTop);
    return base + UNITS;
  }

  // ------------------------------------------------------------------------------------------------ CPU reference
  // byte(s) -> m/s exactly as MIX_FS / the renderer: (byte - 128) * 0.5 (128: calm or no data)
  function decodeWind(r, g, b) {
    if (Array.isArray(r) || ArrayBuffer.isView(r)) [r, g, b] = r;
    return [(r - 128) * 0.5, (g - 128) * 0.5, (b - 128) * 0.5];
  }
  // a CPU stand-in for an RGB8 3-D texture read with LINEAR / CLAMP_TO_EDGE: dims [nx, ny, nz], bytes RGB x-fastest
  // (as alloc3D uploads it); returns (uvw) -> m/s.  (GPU filtering of 8-bit data is ~1/256 of a texel coarser.)
  function gridSampler(dims, bytes) {
    const [nx, ny, nz] = dims;
    const ax = (u, n) => { const x = Math.min(n - 1, Math.max(0, u * n - 0.5)), i = Math.min(n - 2, Math.floor(x)); return n === 1 ? [0, 0, 0] : [i, i + 1, x - i]; };
    return uvw => {
      const [x0, x1, fx] = ax(Math.min(1, Math.max(0, uvw[0])), nx), [y0, y1, fy] = ax(Math.min(1, Math.max(0, uvw[1])), ny),
        [z0, z1, fz] = ax(Math.min(1, Math.max(0, uvw[2])), nz);
      const out = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        const v = (x, y, z) => bytes[((z * ny + y) * nx + x) * 3 + c];
        const a = (v(x0, y0, z0) * (1 - fx) + v(x1, y0, z0) * fx) * (1 - fy) + (v(x0, y1, z0) * (1 - fx) + v(x1, y1, z0) * fx) * fy;
        const b = (v(x0, y0, z1) * (1 - fx) + v(x1, y0, z1) * fx) * (1 - fy) + (v(x0, y1, z1) * (1 - fx) + v(x1, y1, z1) * fx) * fy;
        out[c] = ((a * (1 - fz) + b * fz) - 128) * 0.5;
      }
      return out;
    };
  }
  function insW(u, P, i) {
    const o = 4 * i, b = u.insBox;
    const q = [(P[0] - b[o]) / (b[o + 2] - b[o]), (P[1] - b[o + 1]) / (b[o + 3] - b[o + 1]), P[2] / u.insTop[i]];
    if (q.some(v => !(v >= 0 && v <= 1))) return [0, q];
    const e = Math.min(q[0], 1 - q[0], q[1], 1 - q[1]);
    return [smooth(0, 1, Math.min(1, Math.max(0, Math.min(e, 1 - q[2]) / 0.2))), q];
  }
  const bad = P => !(Math.abs(P[0]) < 1000 && Math.abs(P[1]) < 1000 && Math.abs(P[2]) < 1000);
  // sampleFn(which, uvw) -> [east, north, up] m/s; which: -1 the box's wind, 0..3 nest i's
  function motionAt(state, P, sampleFn) {
    const u = uniforms(state);
    if (!u.on || bad(P)) return [0, 0, 0];
    const uvw = [P[0] / u.size[0] + 0.5, P[1] / u.size[1] + 0.5, P[2] / u.size[2]];
    const inB = smooth(-0.02, 0, Math.min(uvw[0], 1 - uvw[0], uvw[1], 1 - uvw[1]));
    if (inB <= 0) return [0, 0, 0];
    const dr = [u.drift[0] * u.boxDet, u.drift[1] * u.boxDet, 0];
    const W = u.hasWind && u.dTMain !== 0 ? sampleFn(-1, uvw.map(v => Math.min(1, Math.max(0, v)))) : dr;
    let D = [0, 1, 2].map(c => dr[c] * u.dTShown + (W[c] - dr[c]) * u.dTMain);
    for (let i = 3; i >= 0; i--) {
      if (i >= u.insN) continue;
      const [w, q] = insW(u, P, i);
      if (!(w > 0)) continue;
      const det = u.insDet[i], dT = u.insDT[i], d = [u.drift[0] * det, u.drift[1] * det, 0];
      let Wi = d;
      if (dT !== 0) {
        const o = 4 * i, V = [u.insVel[o], u.insVel[o + 1], 0], s = u.insVel[o + 3], b = u.insBox;
        const m = [u.kPerM / (b[o + 2] - b[o]), u.kPerM / (b[o + 3] - b[o + 1]), u.kPerM / u.insTop[i]];
        const at = q.map((v, c) => v + V[c] * u.insVel[o + 2] * m[c]);
        let r = sampleFn(i, at).map((v, c) => v - V[c]);
        const cell = 0.5 / (m[0] * ((state.insets && state.insets[i].wind && state.insets[i].wind[0]) || 80)), run = (r[0] * r[0] + r[1] * r[1]) * s * s / (cell * cell);
        if (STEPS > 0) {
          if (cell < 200 && run > 0.25) {
            const e = sampleFn(i, at.map((v, c) => v + 0.5 * r[c] * s / STEPS * m[c])).map((v, c) => v - V[c]);
            const k = 1 - smooth(0.25, 1, run) * smooth(0.2, 0.6, Math.hypot(e[0] - r[0], e[1] - r[1]) / Math.max(1e-3, Math.hypot(r[0], r[1])));
            r = r.map(v => v * k);
          }
        } else if (cell < 200 && run > 0.25) {
          const e = sampleFn(i, at.map((v, c) => v + 0.5 * r[c] * s * m[c])).map((v, c) => v - V[c]);
          const k = 1 - smooth(0.25, 1, run) * smooth(0.35, 1, Math.hypot(e[0] - r[0], e[1] - r[1]) / Math.hypot(r[0], r[1]));
          r = r.map(v => v * k);
        }
        for (let j = 0; j < Math.min(4, u.vtxN); j++) {          // (as cmNestD: the swirl fades out round a tornado)
          const k = smooth(4, 12, Math.hypot(b[o] + at[0] * (b[o + 2] - b[o]) - u.vtx[4 * j], b[o + 1] + at[1] * (b[o + 3] - b[o + 1]) - u.vtx[4 * j + 1]) / Math.max(u.vtx[4 * j + 2], 1e-6));
          r = r.map(v => v * k);
        }
        Wi = r.map((v, c) => v + V[c]);
      }
      const Di = [0, 1, 2].map(c => d[c] * u.dTShown + (Wi[c] - d[c]) * dT + (c < 2 ? u.insGlide[2 * i + c] : 0));
      D = D.map((v, c) => v * (1 - w) + Di[c] * w);
    }
    return D.map(v => v * u.kPerM * inB);
  }
  function reactiveAt(state, P, sampleFn) {
    const u = uniforms(state);
    if (!u.on || bad(P)) return 0;
    let r = 0;
    const zkm = P[2] / u.kPerKm, zc = 1 - smooth(4, 8, zkm), zm = 1 - smooth(9, 14, zkm);
    for (let i = 0; i < u.vtxN; i++) {
      const o = 4 * i, d = Math.hypot(P[0] - u.vtx[o], P[1] - u.vtx[o + 1]), R = u.vtx[o + 2];
      const s = 0.8 + 0.2 * Math.min(1, Math.max(0, (u.vtx[o + 3] - 20) / 40));
      r = Math.max(r, 0.6 * s * zc * (1 - smooth(1.5 * R, 4 * R, d)));
      const Rm = Math.min(3 * u.kPerKm, Math.max(1.2 * u.kPerKm, 8 * R));
      r = Math.max(r, 0.2 * zm * (1 - smooth(Rm, 2 * Rm, d)));
    }
    for (let j = 0; j < u.chgN; j++) {
      const o = 4 * j, b = u.chgBox;
      const qx = (P[0] - b[o]) / (b[o + 2] - b[o]), qy = (P[1] - b[o + 1]) / (b[o + 3] - b[o + 1]);
      const m = smooth(-0.15, 0.1, Math.min(qx, 1 - qx, qy, 1 - qy)) * (1 - smooth(u.chgTop[j], 1.15 * u.chgTop[j], P[2]));
      r = Math.max(r, u.chgK[j] * m);
    }
    if (u.gradOn && u.insN > 0 && sampleFn) {
      const [w, q] = insW(u, P, 0);
      if (w > 0) {
        const dims = (state.gradDims || [80, 80, 56]), h = [1 / dims[0], 1 / dims[1]];
        const S = (dx, dy) => sampleFn(0, [q[0] + dx, q[1] + dy, q[2]]);
        const a = S(h[0], 0), b = S(-h[0], 0), c = S(0, h[1]), d = S(0, -h[1]);
        const hm = [2 * h[0] * (u.insBox[2] - u.insBox[0]) / u.kPerM, 2 * h[1] * (u.insBox[3] - u.insBox[1]) / u.kPerM];
        const dudx = (a[0] - b[0]) / hm[0], dvdx = (a[1] - b[1]) / hm[0], dudy = (c[0] - d[0]) / hm[1], dvdy = (c[1] - d[1]) / hm[1];
        const g = Math.abs(dvdx - dudy) + 0.5 * Math.hypot(dudx - dvdy, dvdx + dudy);
        r = Math.max(r, 0.5 * w * zc * smooth(0.02, 0.1, g));
      }
    }
    return Math.min(1, Math.max(0, r));
  }
  function marchReactive(cellKm, dustShare, flash) {
    const rn = 0.35 * (1 - smooth(0.10, 0.18, cellKm));
    return Math.min(1, Math.max(0, Math.max(rn, 2 * dustShare, flash)));
  }

  return { STEPS, GLSL, MARCH_GLSL, UNITS, NAMES, SAMPLERS, bind, uniforms, decodeWind, gridSampler, motionAt, reactiveAt, textureStep,
    marchReactive, coreR };
})();
if (typeof module !== 'undefined') module.exports = CloudMotion;

// ---------------------------------------------------------------------------------------------------- self check
if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  const CM = CloudMotion;
  let fails = 0;
  const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
  const near = (a, b, e) => Math.abs(a - b) <= e;
  const k = 0.02, cx = 500, cy = 300;              // a 100 km box centred at (500, 300) km
  // random but fixed wind everywhere: box and nests
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const randW = () => (which, uvw) => [Math.sin(uvw[0] * 9 + which) * 30, Math.cos(uvw[1] * 7 - which) * 25, Math.sin(uvw[2] * 5) * 8];
  const nestM = [495000, 295000, 501000, 301000];    // a 6 km nest (m)
  const base = { k, cx, cy, size: [2, 2, 0.36], windB: {}, hasWind: true, drift: [12, 7], detail: 1,
    insets: [{ box: nestM, ztop: 5000, dx: 37, wind: [80, 80, 56] }], insWarp: [true] };
  const P = (xm, ym, zm) => [(xm / 1000 - cx) * k, (ym / 1000 - cy) * k, zm / 1000 * k];

  // 1. zero motion when nothing ran and the shown time did not move
  {
    const st = { ...base, dTShown: 0, dTMain: 0, dTIns: 0 };
    let mx = 0;
    for (let i = 0; i < 2000; i++) {
      const p = [(rnd() - 0.5) * 2.2, (rnd() - 0.5) * 2.2, rnd() * 0.36];
      const d = CM.motionAt(st, p, randW());
      mx = Math.max(mx, Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2]));
    }
    const pn = P(498000, 298000, 1500);
    const dn = CM.motionAt(st, pn, randW());
    ok(mx === 0 && dn.every(v => v === 0), `zero motion with dTMain=dTIns=dTShown=0 (max |D| ${mx})`);
  }
  // 2. pure drift translation: no pass ran, shownT moved 2 s -> exactly drift*2 s outside the nests
  {
    const st = { ...base, dTShown: 2, dTMain: 0, dTIns: 0 };
    const d = CM.motionAt(st, P(470000, 280000, 3000), randW());
    const e = [12 * 2 * k / 1000, 7 * 2 * k / 1000, 0];
    ok(d.every((v, i) => near(v, e[i], 1e-12)), `pure drift: D=(${d.map(v => v.toExponential(3))}) want (${e.map(v => v.toExponential(3))})`);
    // and the same storm with the wind equal to the drift and a main pass over the same time: still drift*dt
    const st2 = { ...base, dTShown: 0.5, dTMain: 0.5, dTIns: 0 };
    const d2 = CM.motionAt(st2, P(470000, 280000, 3000), () => [12, 7, 0]);
    ok(d2.every((v, i) => near(v, e[i] / 4, 1e-12)), 'wind = drift, main pass over the shown step: pure translation');
    // the box's coarse step on a main-pass frame: drift*dTShown + (W-drift)*dTMain
    const st3 = { ...base, dTShown: 0.016, dTMain: 0.125, dTIns: 0 };
    const d3 = CM.motionAt(st3, P(470000, 280000, 3000), () => [20, -4, 3]);
    const e3 = [(12 * 0.016 + 8 * 0.125) * k / 1000, (7 * 0.016 - 11 * 0.125) * k / 1000, 3 * 0.125 * k / 1000];
    ok(d3.every((v, i) => near(v, e3[i], 1e-12)), 'main-pass frame: drift*dTShown + (W - drift)*dTMain');
    // far cloud beyond the box: never carried
    const d4 = CM.motionAt(st, P(560000, 300000, 3000), randW());
    ok(d4.every(v => v === 0), 'beyond the box (far cloud): no motion');
  }
  // 3. nest blend continuity across its 20 % border (box wind and nest wind differ strongly)
  {
    const st = { ...base, dTShown: 0.016, dTMain: 0, dTIns: 0.05 };
    const S = (which) => which < 0 ? [5, 0, 0] : [-40, 30, 10];
    let prev = null, maxStep = 0, x0 = 490000;
    const xs = [];
    for (let x = x0; x <= 498000; x += 10) xs.push(x);
    for (const x of xs) {
      const d = CM.motionAt(st, P(x, 298000, 1000), S);
      if (prev) maxStep = Math.max(maxStep, Math.hypot(d[0] - prev[0], d[1] - prev[1], d[2] - prev[2]));
      prev = d;
    }
    const out = CM.motionAt(st, P(490000, 298000, 1000), S), inn = CM.motionAt(st, P(498000, 298000, 1000), S);
    const eOut = [12 * 0.016 * k / 1000, 7 * 0.016 * k / 1000, 0], eIn = [-40 * 0.05 * k / 1000, 30 * 0.05 * k / 1000, 10 * 0.05 * k / 1000];
    const span = Math.hypot(inn[0] - out[0], inn[1] - out[1], inn[2] - out[2]);
    ok(out.every((v, i) => near(v, eOut[i], 1e-12)), 'outside the nest: the box rule');
    ok(inn.every((v, i) => near(v, eIn[i], 1e-12)), 'deep in the fine nest: W_nest*dTIns (no drift: det 0 at 37 m)');
    // the 20 % border is 1.2 km = 120 steps of 10 m; smoothstep's steepest slope is 1.5x the mean: < 3 % a step
    ok(maxStep < 0.03 * span, `continuous across the border: max step ${(maxStep / span * 100).toFixed(2)} % of the jump`);
    // reactive mask continuity at a changed nest's edge
    const st2 = { ...st, nestChanged: [true], oldInsBox: [{ box: [494000, 295000, 500000, 301000], ztop: 5000 }] };
    let pr = null, mr = 0;
    for (let x = 486000; x <= 506000; x += 10) { const r = CM.reactiveAt(st2, P(x, 298000, 1000)); if (pr !== null) mr = Math.max(mr, Math.abs(r - pr)); pr = r; }
    ok(mr < 0.01 && near(CM.reactiveAt(st2, P(498000, 298000, 1000)), 0.6, 1e-6), `changed-nest mask smooth (max step ${mr.toFixed(4)}) and 0.6 inside`);
  }
  // 4. a cyclonic vortex: east of its centre the cloud moves north, north of it west (counter-clockwise, NH)
  {
    const c = [498000, 298000], R = 150, V = 60;
    const toM = (q) => [nestM[0] + q[0] * (nestM[2] - nestM[0]), nestM[1] + q[1] * (nestM[3] - nestM[1])];
    const S = (which, q) => {
      if (which < 0) return [0, 0, 0];
      const [x, y] = toM(q), dx = x - c[0], dy = y - c[1], rr = Math.max(1, Math.hypot(dx, dy));
      const vt = V * (rr < R ? rr / R : R / rr);
      return [-dy / rr * vt, dx / rr * vt, 0];          // render.js vortexW's sense: vec2(-d.y, d.x)
    };
    const st = { ...base, dTShown: 0, dTMain: 0, dTIns: 0.05, vortices: [{ x: c[0], y: c[1], wind: V }] };
    const air = { ...st, vortices: [] }, dE = CM.motionAt(air, P(c[0] + 300, c[1], 800), S), dN = CM.motionAt(air, P(c[0], c[1] + 300, 800), S);
    const dV = CM.motionAt({ ...st, insVel: [[12, 7, 0, 0]] }, P(c[0] + 300, c[1], 800), S), mV = 0.05 * k / 1000;
    ok(near(dV[0], 12 * mV, 1e-12) && near(dV[1], 7 * mV, 1e-12), 'close to a tornado: its own travel, no swirl');
    ok(dE[1] > 0 && Math.abs(dE[0]) < 1e-3 * Math.abs(dE[1]), 'cyclonic: east of the core it moves north');
    ok(dN[0] < 0 && Math.abs(dN[1]) < 1e-3 * Math.abs(dN[0]), 'cyclonic: north of the core it moves west');
    const pn = P(c[0] + 300, c[1], 800), pp = pn.map((v, i) => v - dE[i]);
    // reprojecting back rotates the point clockwise (to the south-east of where it is now)
    ok(pp[1] < pn[1], 'Pprev = P - D lies upstream (clockwise) of P');
    const rCore = CM.reactiveAt(st, P(c[0] + 200, c[1], 800), S), rFar = CM.reactiveAt(st, P(c[0] + 2900, c[1], 800), S);
    const rOut = CM.reactiveAt({ ...st, insets: [] }, P(c[0] - 40000, c[1], 800), S);
    ok(near(rCore, 0.6, 1e-6) && rFar < rCore && rOut === 0, `reactive (fix 1): core ${rCore.toFixed(2)} (0.6), 2.9 km ${rFar.toFixed(2)}, far away ${rOut}`);
    // fix 1 (I-3): 0.6 out to 1.5 R, 0 by 4 R (only the 0.2 halo past it), EF0 core 0.48; never history-free
    const stV = { ...st, insets: [] }, Rm = CM.coreR(V);
    const rv = d => CM.reactiveAt(stV, P(c[0] + d, c[1], 800));
    ok(near(rv(1.4 * Rm), 0.6, 1e-6) && near(rv(4 * Rm), 0.2, 1e-6) && rv(2.5 * Rm) < 0.6 && rv(2.5 * Rm) > 0.2,
      `core profile: 1.4R ${rv(1.4 * Rm).toFixed(2)}, 2.5R ${rv(2.5 * Rm).toFixed(2)}, 4R ${rv(4 * Rm).toFixed(2)} (halo 0.2)`);
    const rEF0 = CM.reactiveAt({ ...stV, vortices: [{ x: c[0], y: c[1], wind: 20 }] }, P(c[0], c[1], 800));
    ok(near(rEF0, 0.48, 1e-6), `EF0 core ${rEF0.toFixed(3)} (0.48)`);
    const rGrad = CM.reactiveAt({ ...st, vortices: [], gradDims: [80, 80, 56] }, P(c[0] + 200, c[1], 800), S);
    ok(rGrad > 0.4 && rGrad <= 0.5 + 1e-9, `velocity-gradient term near the core, capped at 0.5: ${rGrad.toFixed(2)}`);
    let rMax = 0;
    for (let x = -3000; x <= 3000; x += 25) rMax = Math.max(rMax, CM.reactiveAt(st, P(c[0] + x, c[1] + 0.37 * x, 800), S));
    ok(rMax <= 0.6 + 1e-6, `no tornado point above 0.6 without a nest change: max ${rMax.toFixed(3)}`);
    // M-9: four tornadoes and their four previous places all held (8 slots)
    const four = [0, 1, 2, 3].map(i => ({ x: 470000 + 8000 * i, y: 280000, wind: 60 }));
    const prev4 = four.map(v => ({ ...v, x: v.x - 1500 }));
    const u8 = CM.uniforms({ ...stV, vortices: four, prevVortices: prev4 });
    ok(u8.vtxN === 8 && prev4.every(v => near(CM.reactiveAt({ ...stV, vortices: four, prevVortices: prev4 }, P(v.x, v.y, 800)), 0.6, 1e-6)),
      `4 tornadoes + 4 previous places: ${u8.vtxN} slots, every old place masked`);
    const u5 = CM.uniforms({ ...stV, vortices: [...four, four[0]], prevVortices: prev4 });
    ok(u5.vtxN === 8, 'more than 4 current: capped at 4, the previous ones still get their 4');
  }
  // 5. decoding, sampler, GLSL / name consistency
  {
    const w = CM.decodeWind(128, 255, 1);
    ok(w[0] === 0 && w[1] === 63.5 && w[2] === -63.5, 'decodeWind: (byte-128)*0.5');
    const bytes = new Uint8Array(4 * 4 * 2 * 3).fill(128); for (let i = 0; i < bytes.length; i += 3) bytes[i] = 148;
    const g = CM.gridSampler([4, 4, 2], bytes)([0.3, 0.7, 0.5]);
    ok(g[0] === 10 && g[1] === 0, 'gridSampler: uniform 10 m/s east');
    const src = CM.GLSL;
    const bal = (o, c) => src.split(o).length === src.split(c).length;
    ok(bal('{', '}') && bal('(', ')') && bal('[', ']'), 'GLSL brackets balanced');
    ok([...CM.NAMES, ...CM.SAMPLERS].every(n => new RegExp('\\b' + n + '\\b').test(src)), 'every bound uniform is declared in GLSL');
    const decl = (src.match(/uniform[^;]+;/g) || []).join(' ');
    const used = decl.match(/\bcm[A-Z]\w*/g) || [];
    ok(used.every(n => CM.NAMES.includes(n) || CM.SAMPLERS.includes(n)), 'every GLSL cm uniform is bound');
    ok(!/\btexture\(/.test(src) && /textureLod/.test(src), 'GLSL reads with textureLod only');
    ok(CM.UNITS <= 8, `samplers used: ${CM.UNITS} of 8`);
    ok(CM.marchReactive(0.037, 0, 0) === 0.35 && CM.marchReactive(0.5, 0, 0) === 0 && CM.marchReactive(0.037, 0.5, 0) === 1, 'march reactive: fine nests 0.35 (fix 1), box 0, dust 1');
    // a fake GL: bind() calls and no throw; locations cached
    const calls = []; const gl = new Proxy({ TEXTURE0: 33984, TEXTURE_3D: 32879 }, { get: (t, p) => p in t ? t[p] : (...a) => { calls.push(p); return p === 'getUniformLocation' ? { n: a[1] } : undefined; } });
    const prog = {};
    const next = CM.bind(gl, prog, 6, { ...base, dTShown: 0.016, dTMain: 0.125, dTIns: [0.05], vortices: [{ x: 498000, y: 298000, wind: 60 }] });
    const nLoc = calls.filter(c => c === 'getUniformLocation').length;
    calls.length = 0; CM.bind(gl, prog, 6, base);
    ok(next === 11 && nLoc === CM.NAMES.length + CM.SAMPLERS.length && !calls.includes('getUniformLocation'),
      `bind: units 6..10, next free ${next}, ${nLoc} locations looked up once`);
  }
  console.log(fails ? `${fails} FAILED` : 'all cloudmotion checks passed');
  process.exit(fails ? 1 : 0);
}
