'use strict';
// The page's side of bench.cjs: builds one scene and times it.  The scenes are those of tests/webgpu/scene.js, with a
// camera that sways (the same cycle every batch) and the game's default temporal clouds at a fixed cloud scale.
// The same code times WebGL2 and WebGPU: a frame ends in gl.flush(), and "done" is a fence after the last draw.
(async function () {
  const q = new URLSearchParams(location.search), scene = q.get('name'), B = window.bench, FULL = scene === 'storm-full';
  const CYCLE = B.cycle, errors = [], warnings = [], r = { scene, errors, warnings, load: {} };
  const check = (ok, why) => { if (!ok) throw Error(why); };
  window.addEventListener('error', e => errors.push(e.error?.stack || e.message || 'script error'));
  window.addEventListener('unhandledrejection', e => errors.push(String(e.reason?.stack || e.reason)));
  console.error = (...a) => errors.push(a.map(String).join(' '));
  console.warn = (...a) => warnings.push(a.map(String).join(' '));
  const wall = performance.now.bind(performance);                 // (from the start of the navigation)
  const mark = k => { r.load[k] = wall(); };
  const sleep = ms => new Promise(f => setTimeout(f, ms));
  // a turn of the event loop without setTimeout's 4 ms
  const port = new MessageChannel(), waiting = [];
  port.port1.onmessage = () => waiting.shift()();
  const turn = () => new Promise(f => { waiting.push(f); port.port2.postMessage(0); });
  const ask = (path, body) => fetch('/bench/' + path, { method: 'POST', body: JSON.stringify(body || {}) }).then(x => x.json());

  // the page's clock goes by frames, and its random numbers from a seed: every run draws the same pictures
  let n = 0, seed = 1;
  Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  performance.now = () => 10000 + n * 1000 / 60;
  const NativeDate = Date;
  window.Date = class extends NativeDate {
    constructor(...a) { super(...(a.length ? a : [Date.now()])); }
    static now() { return 1780000000000 + Math.floor(performance.now()); }
  };
  // The renderer's context, seen as it is made.  Its own timer queries are hidden: only one can be open at a time.
  const TIMER = 'EXT_disjoint_timer_query_webgl2', getContext = HTMLCanvasElement.prototype.getContext;
  const contexts = new Map();
  function hideTimer(gl) {
    if (contexts.has(gl)) return;
    const own = gl.getExtension;
    contexts.set(gl, own.call(gl, TIMER));
    gl.getExtension = name => name === TIMER ? null : own.call(gl, name);
  }
  HTMLCanvasElement.prototype.getContext = function (kind, ...a) {
    const c = getContext.call(this, kind, ...a);
    if (c && kind === 'webgl2') { c.canvasOf = this; hideTimer(c); }
    return c;
  };
  const load = name => new Promise((ok, no) => {
    const el = document.createElement('script');
    el.src = '/static/js/' + name + '.js'; el.onload = ok; el.onerror = () => no(Error('missing ' + el.src));
    document.head.append(el);
  });
  window.unpack = buf => {
    const k = new DataView(buf).getUint32(0, true);
    return { header: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, k))), data: new Uint8Array(buf, 4 + k) };
  };
  const box = [-50, -50, 50, 50], css = `display:block;position:fixed;left:0;top:0;width:${B.width}px;height:${B.height}px`;

  // ---------------------------------------------------------------- the scenes: each gives { cv, gl, step(n) }
  async function volumeView(packet) {                             // the main page's 3-D view, turned by dragging the mouse
    const doc = new DOMParser().parseFromString(await (await fetch('/static/index.html')).text(), 'text/html');
    document.body.append(doc.getElementById('volWin'));
    window.$ = id => document.getElementById(id);
    window.S = { frames: [], live: false, product: 'fixture' };
    window.map = { redraw() {} };
    window.api = async url => {
      if (url.startsWith('/api/volume/roads')) return Response.json({ roads: [], pending: false });
      if (!url.startsWith('/api/volume?')) return fetch(url);
      const { header: h, data } = unpack(packet);                 // one channel, as the radar's volumes are
      const a = new Uint8Array(h.nx * h.ny * h.nz).map((_, i) => Math.max(data[i * 2], data[i * 2 + 1]));
      const head = new TextEncoder().encode(JSON.stringify({ ...h, channels: 1, field: 'dbz', units: 'dBZ', scale: 2, offset: 66, insets: [], wind: undefined }));
      const out = new Uint8Array(4 + head.length + a.length);
      new DataView(out.buffer).setUint32(0, head.length, true); out.set(head, 4); out.set(a, 4 + head.length);
      return new Response(out);
    };
    let queue = [];
    window.requestAnimationFrame = fn => queue.push(fn);
    window.ResizeObserver = class { observe() {} };
    const cv = $('volCanvas'), over = $('volOverlay');
    cv.style.cssText = over.style.cssText = css;
    mark('prepare');
    await Vol.init();
    $('volMode').value = 'vol'; $('volMode').onchange();
    Vol.open(box);
    for (const t = wall(); !$('volStatus').textContent.includes('points'); await sleep(5))
      check(wall() - t < 60000, 'Vol.open: ' + $('volStatus').textContent);
    mark('prepared');
    const gl = window.Vol.gl?.() || [...contexts.keys()].find(c => c.canvasOf === cv);
    check(gl, 'no context for the volume view (the WebGPU build has to offer Vol.gl())');
    over.dispatchEvent(new PointerEvent('pointerdown', { clientX: 500, clientY: 300 }));
    return { cv, gl, step(i) {
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 500 + 200 * Math.sin(2 * Math.PI * i / CYCLE) + i % 2, clientY: 300 }));
      const now = queue; queue = [];
      check(now.length === 1, 'the volume view asked for ' + now.length + ' frames');
      now[0](performance.now());
    } };
  }
  function town() {
    const mesh = [], lamps = [];
    const face = (a, b, c, d, nn, col) => { for (const p of [a, b, c, a, c, d]) mesh.push(...p, ...nn, ...col); };
    for (const side of [-1, 1]) for (let i = 0; i < 4; i++) {
      const x = side * 14, y = 12 + 22 * i, h = 6 + 2 * (i % 3);
      const corners = [[x - 6, y - 6, 0], [x + 6, y - 6, 0], [x + 6, y + 6, 0], [x - 6, y + 6, 0]], top = corners.map(([a, b]) => [a, b, h]);
      const normals = [[0, -1, 0], [1, 0, 0], [0, 1, 0], [-1, 0, 0]];
      for (let j = 0; j < 4; j++) face(corners[j], corners[(j + 1) % 4], top[(j + 1) % 4], top[j], normals[j], [.62, .42, .29]);
      face(...top, [0, 0, 1], [.25, .24, .23]);
      lamps.push(side * 5, y, 0.15, 5, 1, .67, .32, 2);
    }
    Render.setBuildings(new Float32Array(mesh), [0, 0]);
    Render.setLamps(new Float32Array(lamps), [0, 0]);
    return [-1, 1].map(side => {
      const car = new CarPhys.Car('suv', () => ({ h: 0, n: [0, 0, 1], mu: 1, crr: .01, rough: 0, C: 0, kpk: 0, apk: 0, name: 'flat' }));
      car.p = [side * 2, side > 0 ? 9 : 2, .8];
      return { kind: car.kind, color: side > 0 ? [24, 70, 180] : [180, 40, 30], p: car.p, M: car.matrix, wheels: car.wheelPoses() };
    });
  }
  function fire(v) {
    const smoke = new Uint8Array(64 * 64 * 24), glow = new Uint8Array(64 * 64);
    for (let k = 0; k < 24; k++) for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const d = ((x - 32 - k * .5) / 18) ** 2 + ((y - 32) / 5) ** 2;
      smoke[(k * 64 + y) * 64 + x] = 220 * Math.exp(-d - k / 15);
      if (!k) glow[y * 64 + x] = 255 * Math.exp(-d);
    }
    window.Wild = { burnMap: () => ({ key: 'fixture', cell: 4, x0: 0, y0: 0, fk: 5, t: 100 + (n % CYCLE) / 60,
      at(x, y, a, o) { a[o] = Math.abs(x) < 60 && Math.abs(y) < 14 ? 94 + y / 2 : -1; a[o + 1] = 6; } }) };
    v.wildGz = 0;
    v.wild = { wind: [4, 1], L: 1, snow: 0, rate: 1, seg: [[-60, 0, 60, 0, 6]],
      smoke: [{ id: 1, nx: 64, ny: 64, nz: 24, x0: -128, y0: -128, dx: 4, dz0: 2, r: 1.1, lo: .001, ext: 1, k: 25, t: 100, got: 10000, q: smoke, glow }] };
  }
  async function chase(packet) {
    const cv = document.body.appendChild(document.createElement('canvas'));
    cv.style.cssText = css;
    for (const name of ['carphys', 'carmesh', 'stars', 'cloudmotion', 'cloudtemporal', 'damage', 'render', 'priority']) await load('chase/' + name);
    const temporal = FULL ? 'off' : 'balanced';
    mark('prepare');
    await Render.prepare(cv, { temporal });                       // (as game.js starts)
    check(Render.init(cv, { temporal }), 'the renderer did not start');
    mark('prepared');
    Render.setVolume(box, packet, 0);
    check(Render.head()?.testdrive, 'no test drive volume');
    const gl = Render.gl(), tor = TDStorm.tornado(700), x = tor.x * 1000, y = tor.y * 1000;
    const v = { eye: [x + 5000, y - 8000, 200], target: [x, y, 2200], up: [0, 0, 1], fov: 1.1, scale: 1, dynRes: false,
      frameBudget: 1000 / 60, gfx: true, sun: [.5, .3, .81], density: 1, rain: 1, detail: .7, relief: .6, haze: 180, base: 'plain',
      wet: 0, contrast: 1.3, stormTint: 1, bounce: 1, quality: 1, blend: .3, trees: false, loadLevel: 0, nestStep: 2,
      tdust: 0, debrisDt: 0, vortices: [], camCut: { n: 1, reason: 'scene' }, temporal };
    let cars = [], sway = 25;
    if (scene === 'funnel') {
      v.eye = [x + 2600, y - 3600, 60]; v.target = [x, y, 800]; v.tdust = 1; v.debrisDt = 1 / 60; sway = 10;
      v.vortices = [{ id: tor.id, x, y, wind: tor.wind }];
    }
    if (scene === 'night') {
      v.eye = [0, -10, 3]; v.target = [0, 25, 4]; v.sun = [.6, .8, .035]; sway = 1; cars = town();
      v.night = { dayK: 0, expo: 8, moonDir: [.5, .3, .81], moonK: .3, lampK: 1 };
      v.flash = { I: 2, p: [20, 1600, 600], amb: [.09, .1, .12] };
      v.bolts = [{ pts: Array.from({ length: 17 }, (_, i) => [70 * Math.sin(2.7 * i), 1600, 900 * (1 - i / 16)]), I: 1, w: 2 }];
    }
    if (scene === 'fire') {
      await load('chase/flames'); await load('chase/wildfx');
      v.eye = [0, -36, 3]; v.target = [0, 0, 6]; sway = 1; fire(v);
    }
    const eye0 = v.eye;
    return { cv, gl, step(i) {
      v.seed = i % 64;
      v.eye = [eye0[0] + sway * Math.sin(2 * Math.PI * i / CYCLE), eye0[1], eye0[2]];
      if (scene === 'funnel') {
        if (i % CYCLE === CYCLE / 2) Render.clearDust();            // (the storm stands still: its dust would bury the funnel in a minute)
        Damage.step(v.debrisDt, () => [0, 0, 0], Render.terrain, [Math.round(eye0[0]), Math.round(eye0[1])],
          Render.debrisSources(v.vortices) || v.vortices, () => ({ score: 1.2, bld: .4, tree: .5, crop: .3 }), Render.debrisWind);
        Render.setDebris(Damage.state.inst, Damage.state.n, Damage.state.origin);
      }
      if (v.wild) v.wild.t = 100 + (i % CYCLE) / 60;
      const fr = Render.frame(v, cars);
      if (!fr || fr.renderScale !== 1 || !FULL !== !!fr.temporal?.active) throw Error('not the frame asked for: ' + JSON.stringify(fr?.temporal || null));
    }, async ready() {                                            // (the main program, made in the background for a fallback)
      for (const t = wall(); !Render.mainReady(); await sleep(20)) check(wall() - t < 90000, 'the main program never finished');
      mark('allShaders');
    }, verify() {
      if (scene === 'funnel') check(Damage.state.n > 0, 'no debris in the funnel scene');
      if (scene === 'fire') check(!WildFx.failed() && WildFx._smoke.cur && Flames.S.boxes.length, 'no flames or smoke');
    } };
  }

  // ---------------------------------------------------------------- timing
  try {
    check(devicePixelRatio === 1 && crossOriginIsolated, 'unexpected page set-up');
    await load('gpu/choice').catch(() => {});     // (builds from before WebGPU have none)
    for (const s of ['colors', 'volume', 'landscape', 'chase/testdrive-storm', 'chase/testdrive']) await load(s);
    check((await (await fetch('/api/state')).json()).testdrive, 'test drive inactive');
    TestDrive.setSpeed(0);
    const response = await fetch('/api/volume?field=cloud&x0=-50&y0=-50&x1=50&y1=50');
    check(response.ok, 'storm worker error ' + response.status);
    const packet = await response.arrayBuffer();
    const S = await (scene === 'volume' ? volumeView(packet) : chase(packet)), { cv, gl } = S;
    hideTimer(gl);
    const ext = contexts.get(gl);
    r.isWebGPU = gl.isWebGPU === true;
    check(r.isWebGPU === B.webgpu, B.webgpu ? 'WebGPU was asked for and this is WebGL2' : 'WebGL2 was asked for and this is WebGPU');
    if (r.isWebGPU) {
      const a = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }), i = a.info;
      r.renderer = ['WebGPU', i.vendor, i.architecture, i.device, i.description, i.backend].filter(Boolean).join(' ');
      r.software = !!(i.isFallbackAdapter || a.isFallbackAdapter);
    } else {
      const d = gl.getExtension('WEBGL_debug_renderer_info');
      r.renderer = String(gl.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    }
    r.software ||= /swiftshader|basic render|warp|llvmpipe|software/i.test(r.renderer);
    check(!r.software, 'software renderer: ' + r.renderer);

    // (the layer's flush() also shows the frame, which WebGL2's does not: both show theirs at the task's end)
    function benchFrame() { n++; S.step(n); if (gl.isWebGPU) gl.submit(); else gl.flush(); }
    const fence = () => { const f = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); return f; };
    async function passed(f) {
      for (const t = wall(); ; await turn()) {
        if (gl.getSyncParameter(f, gl.SYNC_STATUS) === gl.SIGNALED) break;
        check(wall() - t < 60000 && !gl.isContextLost(), 'the GPU never finished');
      }
      gl.deleteSync(f);
    }
    // the middle of the picture, copied by the GPU after the last draw and read here: the frames are done
    const pack = gl.createBuffer(), px = new Uint8Array(16 * 16 * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack); gl.bufferData(gl.PIXEL_PACK_BUFFER, px.length, gl.STREAM_READ); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    async function proof() {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
      gl.readPixels((cv.width >> 1) - 8, (cv.height >> 1) - 8, 16, 16, gl.RGBA, gl.UNSIGNED_BYTE, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      await passed(fence());
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack); px.fill(0); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      const at = wall();
      check(px.some(c => c) && !gl.isContextLost(), 'nothing came back from the GPU');
      return at;
    }
    const clean = where => { const e = gl.getError(); check(!e, `GL error ${e} (${where})`); };
    const frames = k => { for (let i = 0; i < k; i++) benchFrame(); };

    benchFrame(); r.load.firstFrame = await proof();
    await S.ready?.();
    check(cv.width === B.width && cv.height === B.height, `the picture is ${cv.width}x${cv.height}`);
    n = CYCLE - 1;                                                 // (from here every batch is a whole number of cycles)
    for (let i = 0; i < B.warm; i++) { frames(CYCLE); await proof(); }
    clean('warm-up');

    // 1. finished frames a second: batches back to back, each with its proof
    r.batches = [];
    const before = await ask('cpu'), t0 = wall();
    for (let i = 0; i < B.batches; i++) {
      const a = wall(); frames(CYCLE); const b = wall(), c = await proof();
      r.batches.push({ ms: (c - a) / CYCLE, calls: (b - a) / CYCLE });
    }
    r.batchWall = wall() - t0;
    const after = await ask('cpu'); r.cpu = {};
    for (const k in after) r.cpu[k] = (after[k] - (before[k] || 0)) * 1000 / (B.batches * CYCLE);
    clean('batches');

    // 2. the GPU's own time, frames back to back (null: no timer queries here)
    r.gpu = null;
    if (ext) {
      const qs = [];
      gl.getParameter(ext.GPU_DISJOINT_EXT);
      for (let i = 0; i < CYCLE; i++) {
        const t = gl.createQuery(); gl.beginQuery(ext.TIME_ELAPSED_EXT, t); benchFrame(); gl.endQuery(ext.TIME_ELAPSED_EXT); qs.push(t);
      }
      await proof();
      for (const t = wall(); !gl.getQueryParameter(qs[CYCLE - 1], gl.QUERY_RESULT_AVAILABLE); await turn()) check(wall() - t < 10000, 'timer queries never finished');
      r.gpuDisjoint = !!gl.getParameter(ext.GPU_DISJOINT_EXT);
      if (!r.gpuDisjoint) r.gpu = qs.map(t => gl.getQueryParameter(t, gl.QUERY_RESULT) / 1e6);
      qs.forEach(t => gl.deleteQuery(t));
      clean('timer queries');
    }

    // 3. the page's main thread: one frame at a time, so that it never waits for a full queue
    r.main = [];
    for (let i = 0; i < B.paced * CYCLE; i++) {
      const a = wall(); benchFrame(); r.main.push(wall() - a);
      await passed(fence());
    }
    clean('paced frames');

    // 4. calls a frame, counted from outside (a call made inside another one is not the renderer's)
    const counts = {}, undo = [];
    let depth = 0;
    function wrap(onCall) {
      const names = new Set();
      for (let o = gl; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) for (const k of Object.getOwnPropertyNames(o)) {
        const d = Object.getOwnPropertyDescriptor(o, k);
        if (k !== 'constructor' && typeof d.value === 'function') names.add(k);
      }
      for (const k of names) {
        const f = gl[k], own = Object.getOwnPropertyDescriptor(gl, k);
        gl[k] = function (...a) { if (depth) return f.apply(gl, a); depth++; try { return onCall(k, f, a); } finally { depth--; } };
        undo.push(() => { if (own) Object.defineProperty(gl, k, own); else delete gl[k]; });
      }
    }
    wrap((k, f, a) => { counts[k] = (counts[k] || 0) + 1; return f.apply(gl, a); });
    frames(CYCLE);
    undo.splice(0).forEach(f => f());
    r.calls = Object.fromEntries(Object.entries(counts).map(([k, c]) => [k, c / CYCLE]));
    await proof();

    // the picture, after the same number of frames in every run
    benchFrame(); if (gl.isWebGPU) gl.present();                   // (its canvas has the frame only once it is shown)
    const shot = new OffscreenCanvas(cv.width, cv.height), c2 = shot.getContext('2d', { willReadFrequently: true });
    c2.drawImage(cv, 0, 0);
    const bytes = c2.getImageData(0, 0, cv.width, cv.height).data, seen = new Set(new Uint32Array(bytes.buffer));
    r.colours = seen.size; r.frames = n;
    r.pictureHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
    check(seen.size > 200, 'the picture is blank: ' + seen.size + ' colours');
    S.verify?.();
    const jpeg = new Uint8Array(await (await shot.convertToBlob({ type: 'image/jpeg', quality: .85 })).arrayBuffer());
    let s = ''; for (let i = 0; i < jpeg.length; i += 8192) s += String.fromCharCode(...jpeg.subarray(i, i + 8192));
    r.image = btoa(s);

    // 5. --profile: where the main thread's time and the GPU's go.  After all that is reported, as it slows the page
    if (B.profile) {
      await ask('profile/start');
      for (let i = 0; i < 4 * CYCLE; i++) { benchFrame(); await passed(fence()); }
      r.profile = await ask('profile/stop');
      if (ext) {
        const draws = [], site = () => Error().stack.split('\n').slice(1).map(l => /at (?:Object\.)?([\w$.]+)/.exec(l)?.[1]).filter(f => f && !/^(site|gl\.|benchFrame|step|frames|new|tc)$|wrap|http|^gl/.test(f)).slice(0, 3).reverse().join(' > ');
        wrap((k, f, a) => {
          if (!/^(draw(Arrays|Elements)|blitFramebuffer|clear$|generateMipmap|clearBuffer)/.test(k)) return f.apply(gl, a);
          const t = gl.createQuery(), where = site() + ' ' + k;
          gl.beginQuery(ext.TIME_ELAPSED_EXT, t); f.apply(gl, a); gl.endQuery(ext.TIME_ELAPSED_EXT); draws.push([where, t]);
        });
        const K = 30; frames(K);
        undo.splice(0).forEach(f => f());
        await proof();
        for (const t = wall(); !gl.getQueryParameter(draws[draws.length - 1][1], gl.QUERY_RESULT_AVAILABLE); await turn()) check(wall() - t < 10000, 'timer queries never finished');
        r.gpuByDraw = {};
        for (const [w, t] of draws) { const e = r.gpuByDraw[w] ||= { draws: 0, ms: 0 }; e.draws += 1 / K; e.ms += gl.getQueryParameter(t, gl.QUERY_RESULT) / 1e6 / K; }
      }
    }
    check(!warnings.some(w => /chase |detailed map|shader error/i.test(w)), 'the renderer fell back: ' + warnings.join(', '));
    check(!errors.length, errors.join(', '));
  } catch (e) { r.error = String(e.stack || e); }
  await ask('result', r);
})();
