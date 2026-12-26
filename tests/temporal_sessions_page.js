// Injected by tests/temporal_sessions.cjs before the page's own scripts: WebGL object accounting, a log of the
// temporal clouds' resets, and captures of a temporal frame beside the native one of the same view.  Test only.
(() => {
  const TS = window.__ts = { gl: {}, live: {}, texBytes: 0, errors: [], glErrors: [], resets: [], jumps: [], frames: 0, lost: 0, want: null, result: null, checkGL: false, gpu: [] };
  window.addEventListener('error', e => TS.errors.push(`${e.message} @${e.filename}:${e.lineno}`));
  window.addEventListener('unhandledrejection', e => TS.errors.push(`rejection ${e.reason && e.reason.stack || e.reason}`));
  // ---- GL objects: created / deleted, what is alive, texture bytes (estimate)
  const P = WebGL2RenderingContext.prototype, bpp = {};
  for (const [k, v] of Object.entries({ R8: 1, RG8: 2, RGB8: 3, RGBA8: 4, R16F: 2, RG16F: 4, RGBA16F: 8, R32F: 4, RGBA32F: 16, RGBA: 4, RGB: 3, RED: 1, SRGB8_ALPHA8: 4, DEPTH_COMPONENT24: 4, DEPTH_COMPONENT32F: 4, DEPTH_COMPONENT16: 2 })) bpp[P[k]] = v;
  const size = new Map(), bound = new Map();
  let unit = 0;
  for (const k of ['Texture', 'Framebuffer', 'Renderbuffer', 'Buffer', 'VertexArray', 'Program', 'Shader', 'Query', 'Sampler']) {
    const c = P['create' + k], d = P['delete' + k], n = TS.gl[k] = { made: 0, freed: 0 }, set = TS.live[k] = new Set();
    P['create' + k] = function (...a) { const o = c.apply(this, a); if (o) { n.made++; set.add(o); } return o; };
    P['delete' + k] = function (o) { if (o && set.delete(o)) n.freed++; if (k === 'Texture') size.delete(o); return d.call(this, o); };
  }
  { const c = P.fenceSync, d = P.deleteSync, n = TS.gl.Sync = { made: 0, freed: 0 };
    P.fenceSync = function (...a) { n.made++; return c.apply(this, a); }; P.deleteSync = function (o) { if (o) n.freed++; return d.call(this, o); }; }
  const at = P.activeTexture; P.activeTexture = function (u) { unit = u; return at.call(this, u); };
  const bt = P.bindTexture; P.bindTexture = function (t, o) { bound.set(unit + ':' + t, o); return bt.call(this, t, o); };
  const note = (t, b) => { const o = bound.get(unit + ':' + t); if (o) size.set(o, b); };
  const w2 = (f, g) => { const o = P[f]; P[f] = function (...a) { g(...a); return o.apply(this, a); }; };
  w2('texStorage2D', (t, l, f, w, h) => note(t, w * h * (bpp[f] || 4)));
  w2('texImage2D', (t, l, f, w, h) => { if (l === 0 && typeof h === 'number' && w > 0 && t === P.TEXTURE_2D) note(t, w * h * (bpp[f] || 4)); });
  w2('texImage3D', (t, l, f, w, h, d) => { if (l === 0) note(t, w * h * d * (bpp[f] || 4)); });
  w2('texStorage3D', (t, l, f, w, h, d) => note(t, w * h * d * (bpp[f] || 4)));
  TS.counts = () => { const o = {}; for (const [k, v] of Object.entries(TS.gl)) o[k] = v.made - v.freed; let b = 0; for (const v of size.values()) b += v;
    o.texMB = +(b / 1048576).toFixed(2); o.queriesMade = TS.gl.Query.made; o.heapMB = performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null; return o; };
  // ---- the hooks on the page's own modules
  const len = v => Math.hypot(...v), sub = (a, b) => a.map((x, i) => x - b[i]);
  function pixels(cv) {
    const c = document.createElement('canvas'); c.width = cv.width; c.height = cv.height;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(cv, 0, 0);
    return { c, d: g.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height };
  }
  function diff(a, b, r) {           // luminance: mean |a - b|, the share of pixels over 16 / 255, and SSIM over 8 x 8 tiles
    const w = a.w, x0 = r ? Math.max(0, r[0] | 0) : 0, y0 = r ? Math.max(0, r[1] | 0) : 0, x1 = r ? Math.min(w, r[2] | 0) : w, y1 = r ? Math.min(a.h, r[3] | 0) : a.h;
    if (x1 - x0 < 8 || y1 - y0 < 8) return null;
    const L = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    let s = 0, n = 0, over = 0, ss = 0, m = 0;
    for (let ty = y0; ty + 8 <= y1; ty += 8) for (let tx = x0; tx + 8 <= x1; tx += 8) {
      let A = 0, B = 0, AA = 0, BB = 0, AB = 0;
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        const i = 4 * ((ty + y) * w + tx + x), p = L(a.d, i), q = L(b.d, i), e = Math.abs(p - q);
        s += e; n++; if (e > 16) over++; A += p; B += q; AA += p * p; BB += q * q; AB += p * q;
      }
      A /= 64; B /= 64; const va = AA / 64 - A * A, vb = BB / 64 - B * B, cv = AB / 64 - A * B;
      ss += ((2 * A * B + 6.5) * (2 * cv + 58.5)) / ((A * A + B * B + 6.5) * (va + vb + 58.5)); m++;
    }
    return { mae: +(s / n).toFixed(3), over: +(100 * over / n).toFixed(3), ssim: +(ss / m).toFixed(4) };
  }
  // a world point (m) on the picture (px), as render.js's lookAt / perspective (z up); null behind the eye
  TS.project = (view, p, W, H) => {
    const f = sub(view.target, view.eye), l = len(f), F = f.map(v => v / l), u = view.up || [0, 0, 1];
    let s = [F[1] * u[2] - F[2] * u[1], F[2] * u[0] - F[0] * u[2], F[0] * u[1] - F[1] * u[0]]; const sl = len(s); s = s.map(v => v / sl);
    const U = [s[1] * F[2] - s[2] * F[1], s[2] * F[0] - s[0] * F[2], s[0] * F[1] - s[1] * F[0]], d = sub(p, view.eye);
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], z = dot(d, F); if (z < 0.5) return null;
    const k = 1 / Math.tan(view.fov / 2);
    return { x: W * (0.5 + 0.5 * dot(d, s) * k * H / W / z), y: H * (0.5 - 0.5 * dot(d, U) * k / z), z, m: 0.5 * H * k / z };
  };
  const others = () => { try { return Chase.st.lastOthers || []; } catch (e) { return []; } };
  function carRect(view, W, H) {     // the nearest other car's surroundings on the picture (12 x 5 m)
    let best = null;
    for (const o of others()) { const q = TS.project(view, o.p, W, H); if (q && q.z < 120 && (!best || q.z < best.z)) best = q; }
    return best && best.x > 0 && best.x < W && best.y > 0 && best.y < H ? [best.x - 7 * best.m, best.y - 4 * best.m, best.x + 7 * best.m, best.y + 2 * best.m, best.z] : null;
  }
  function hook() {
    if (TS.hooked) return true;
    if (typeof CloudTemporal === 'undefined' || !window.Render) return false;
    TS.hooked = true;
    const step = CloudTemporal.step;
    CloudTemporal.step = function (state, info) {
      const p = step.call(this, state, info);
      TS.plan = p;
      if (p.active && p.reset && !TS.refFrame) TS.resets.push({ f: TS.frames, t: Math.round(performance.now()), why: p.reasons.join(','), after: TS.afterRef || 0 });
      return p;
    };
    const frame = Render.frame;
    let last = null, stage = 0, hold = null;
    Render.frame = function (view, cars) {
      TS.frames++;
      const t0 = performance.now(), r = frame.call(this, view, cars), cv = document.getElementById('view');
      TS.moved = TS.view ? len(sub(view.eye, TS.view.eye)) : 0;
      TS.view = { eye: view.eye.slice(), target: view.target.slice(), up: view.up, fov: view.fov, n: view.camCut && view.camCut.n };
      if (TS.checkGL) { const g = Render.gl(), e = g.getError(); if (e) TS.glErrors.push({ f: TS.frames, e }); }
      // a jump of the camera (over 15 m and 4 x what it did before, or over 12 deg) in a frame whose plan did not reset
      if (r && r.temporal && r.temporal.active) {
        const d = sub(view.target, view.eye), l = len(d), F = d.map(v => v / l), now = performance.now();
        if (last) {
          const mv = len(sub(view.eye, last.eye)), ang = Math.acos(Math.min(1, F[0] * last.F[0] + F[1] * last.F[1] + F[2] * last.F[2])) * 57.3;
          if ((mv > 15 && mv > 4 * last.mv + 5) || ang > 12) TS.jumps.push({ f: TS.frames, m: +mv.toFixed(1), deg: +ang.toFixed(1), reset: !!(TS.plan && TS.plan.reset), why: TS.plan ? TS.plan.reasons.join(',') : '' });
          last = { eye: view.eye.slice(), F, mv };
        } else last = { eye: view.eye.slice(), F, mv: 0 };
      }
      TS.afterRef = 0;
      const w = TS.want;
      if (w && r) {
        if (w.when && !w.when(r)) return r;
        const ref = () => { TS.refFrame = true; frame.call(this, { ...view, temporal: 'off', blend: 0, debrisDt: 0 }, cars); TS.refFrame = false; TS.afterRef = 1; return pixels(cv); };
        if (w.seq) {                 // consecutive temporal frames, each against the one before: stability
          const a = pixels(cv); (w.out ||= []).push(hold ? diff(a, hold) : null); hold = a;
          if (w.out.length > w.seq) { const b = ref(); TS.result = { seq: w.out.slice(1), ref: diff(a, b), png: w.png ? [a.c.toDataURL(), b.c.toDataURL()] : null }; TS.want = null; hold = null; }
          return r;
        }
        if (stage === 0) {           // this frame with its history, beside the native one
          const a = pixels(cv), rect = carRect(view, a.w, a.h), b = ref();
          hold = { hist: diff(a, b), car: rect && diff(a, b, rect), rect: rect && rect.map(Math.round), age: w.age, active: !!(r.temporal && r.temporal.active), plan: TS.plan && { reset: TS.plan.reset, why: TS.plan.reasons.join() }, png: w.png ? [a.c.toDataURL(), b.c.toDataURL()] : null };
          stage = 1;
        } else {                     // the next one: reset (the native frame in between), so this preset's error with no history
          const a = pixels(cv), rect = carRect(view, a.w, a.h), b = ref();
          TS.result = { ...hold, fresh: diff(a, b), carFresh: rect && diff(a, b, rect), freshReset: !!(TS.plan && TS.plan.reset) };
          stage = 0; hold = null; TS.want = null;
        }
      }
      return r;
    };
    const setV = Render.setVolume;
    TS.vols = [];
    Render.setVolume = function (b, buf, ms) { const m0 = Render.motion ? Render.motion().shown : null; const r = setV.call(this, b, buf, ms); TS.vols.push({ f: TS.frames, t: Math.round(performance.now()), ms: Math.round(ms || 0), shown: m0, model: Chase.st.volModelT }); return r; };
    return true;
  }
  const iv = setInterval(() => { try { if (hook()) clearInterval(iv); } catch (e) { TS.errors.push('hook ' + e); clearInterval(iv); } }, 5);
  document.addEventListener('DOMContentLoaded', () => { try { if (hook()) clearInterval(iv); } catch (e) { TS.errors.push('hook ' + e); } const v = document.getElementById('view'); if (v) v.addEventListener('webglcontextlost', () => TS.lost++); });
  TS.capture = (o = {}) => new Promise((res, rej) => { TS.result = null; TS.want = o; const t0 = performance.now(), h = setInterval(() => { if (TS.result) { clearInterval(h); res(TS.result); } else if (performance.now() - t0 > 8000) { clearInterval(h); TS.want = null; rej(new Error('capture timed out')); } }, 5); });
  // this page's car held `d` m ahead of the other one, weaving across the road, at its speed: sent as any car's
  TS.pace = (d, side = 3.5) => { clearInterval(TS.pacer); TS.pacer = setInterval(() => {
    const o = Net.others()[0], c = Chase.st.car; if (!o) return;
    const M = CarPhys.qmat(o.q), yaw = Math.atan2(M[0][1], M[0][0]), t = performance.now() / 1000, w = side * Math.sin(t * 1.7), vw = side * 1.7 * Math.cos(t * 1.7);
    const lag = (Net.st.delay || .15) + .05, C = Math.cos(yaw), S = Math.sin(yaw), x = o.p[0] + o.v[0] * lag + d * C - w * S, y = o.p[1] + o.v[1] * lag + d * S + w * C;
    if (Math.hypot(c.p[0] - x, c.p[1] - y) > 30) c.reset(x, y, yaw);
    c.p[0] = x; c.p[1] = y; for (let i = 0; i < 4; i++) c.q[i] = o.q[i]; c.v[0] = o.v[0] - vw * S; c.v[1] = o.v[1] + vw * C; }, 8); return 1; };
  // the car on the road `km` south of the storm's fine grids (or its patch), facing it
  TS.near = async (km, up = -0.25) => {
    const d = await (await fetch('/api/pmw/targets')).json(), z = d.zoom && Number.isFinite(d.zoom.x) ? d.zoom : (d.patches || [])[0]; if (!z) return null;
    const M = 1609.344, x = Math.round(z.x / M) * M, y = z.y - km * 1000 + 300;
    Chase.goTo(x, y); Chase.st.spawnHint.yaw = Math.PI / 2;
    for (let i = 0; i < 100 && !Chase.st.spawned; i++) await new Promise(r => setTimeout(r, 50));
    Chase.st.cam.pitch = up; return { z: [z.x, z.y], car: Chase.st.car.p, spawned: Chase.st.spawned, yaw: Chase.st.car.yaw };
  };
})();
