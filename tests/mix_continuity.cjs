'use strict';
// Run the shipped snapshot blend (setVolume, advance, mixInto and MIX_FS cut from render.js) in a headless browser and
// compare each picture shown between two packets with the storm's actual packet at that time.
//   node tests/mix_continuity.cjs [--web name=dir ...] [--rec dir] [--gaps 4,8,16] [--gpu] [--json file]
// Truth: Chase-Test's storm (testdrive-storm.js) at the shown time, or packets recorded from the model (--rec: p000.bin ...).
// Software rendering by default, so it needs no graphics card.  Without --web only this folder is tested, with limits.
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), { spawn } = require('child_process');
const A = process.argv.slice(2), arg = (k, d) => { const i = A.indexOf(k); return i < 0 ? d : A[i + 1]; };
const web = {}; A.forEach((a, i) => { if (a === '--web') { const [n, d] = A[i + 1].split('='); web[n] = path.resolve(d); } });
const own = !Object.keys(web).length; if (own) web.patch = path.resolve(__dirname, '../web');
const rec = arg('--rec', null), recN = rec ? fs.readdirSync(rec).filter(f => /^p\d+\.bin$/.test(f)).length : 0;
const cfg = { versions: Object.keys(web), rec: recN, gaps: arg('--gaps', own ? '8' : '4,8,16').split(',').map(Number),
  cases: arg('--cases', recN ? 'rec' : 'wedge,cone,rope').split(','), time: A.includes("--time"), gpu: A.includes("--gpu"), jumps: own || A.includes('--jumps') };
const page = `<!doctype html><meta charset=utf-8><canvas id=c></canvas><script src=/w/${cfg.versions[0]}/js/chase/testdrive-storm.js></script><script>(${client})(${JSON.stringify(cfg)})</script>`;

function client(cfg) {
  const post = d => fetch('/report', { method: 'POST', body: JSON.stringify(d) });
  window.onerror = (m, s, l, c, e) => post({ error: String(e && e.stack || m) });
  window.onunhandledrejection = e => post({ error: String(e.reason && e.reason.stack || e.reason) });
  const gl = document.getElementById('c').getContext('webgl2');
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) throw Error('no float targets');
  let clock = 0;
  const unpack = buf => { const n = new DataView(buf).getUint32(0, true); return { header: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), data: new Uint8Array(buf, 4 + n) }; };
  function build(src) {
    const shader = n => { const i = src.indexOf('  const ' + n + ' ='); return i < 0 ? `const ${n} = null;\n` : src.slice(i, src.indexOf('`;', i) + 2) + '\n'; };
    const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i + 1); if (i < 0 || j < 0) throw Error('cut ' + a); return src.slice(i, j) + '\n'; };
    const body = `
      let volTex=gl.createTexture(),gndTex=gl.createTexture(),lightTex=gl.createTexture(),loadSeq=0,vao=gl.createVertexArray();
      const insTex=[],perf={},dsim={slot:[0,1,2,3].map(()=>({a:null,b:null}))};
      const dustVolume=()=>{},buildLight=()=>{mixSt.lightB=loadSeq;return false;};
      const L=()=>({VS:'#version 300 es\\nout vec2 ndc;void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));ndc=p*2.0-1.0;gl_Position=vec4(ndc,0,1);}'});
      ` + cut('  let volA = null', '  // the far cloud (setFar') + cut('  function compile(type, src)', '  // ---------------------------------------------------------------- bloom') +
      shader('MIX_FS') + shader('COMPOSE_FS') + cut('  function alloc3D', '  function init(canvas)') +
      cut('  function checkPacket', "  // The tornado's dust, simulated") + (src.includes('  function swirlVolume(') ? cut('  function windSlice(', '  function insideWind(') + cut('  function readWind(', '  function debrisWind(') : '') + cut(src.includes('  // where each nest\'s sub-grid detail') ? '  // where each nest\'s sub-grid detail' : '  // the model time of the picture shown now', "  // the ground's height (m above") + `
      mixProg=program(L().VS,MIX_FS);mixFbo=gl.createFramebuffer();
      volA=gl.createTexture();volB=gl.createTexture();lightA=gl.createTexture();lightB=gl.createTexture();windA=gl.createTexture();windB=gl.createTexture();
      for(let i=0;i<4;i++){insTex.push(gl.createTexture());insA.push(gl.createTexture());insB.push(gl.createTexture());wInsA.push(gl.createTexture());wInsB.push(gl.createTexture());}
      return {setVolume,advance:()=>{mixSt.dirty=true;advance({},[0,0,1],1,1);},st:mixSt,head:()=>head,insTex,volTex:()=>volTex,boxes:${src.includes('winOf =')}?()=>winBoxes(head.insets):null};`;
    return new Function('gl', 'performance', 'unpack', 'console', body)(gl, { now: () => clock }, unpack, console);
  }
  const rfb = gl.createFramebuffer();
  // a nest's weight as the cloud shader has it (insW): the window it fades from, the one it fades into
  const winsOf = R => R.boxes ? R.boxes() : { a: R.head().insets.map(m => m.box), b: R.head().insets.map(m => m.box), k: 1 };
  const shown = (W, i, x, y, top) => { const w = b => { const a = (x - b[0]) / (b[2] - b[0]), c = (y - b[1]) / (b[3] - b[1]), e = Math.max(0, Math.min(1, Math.min(a, 1 - a, c, 1 - c, 1 - top) / .2)); return e * e * (3 - 2 * e); };
    return W.k < 1 ? w(W.a[i]) * (1 - W.k) + w(W.b[i]) * W.k : w(W.b[i]); };
  function read(tex, nx, ny, nz) {
    const out = new Uint8Array(nx * ny * nz * 2), p = new Uint8Array(nx * ny * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, rfb);
    for (let k = 0; k < nz; k++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, k); gl.readPixels(0, 0, nx, ny, gl.RGBA, gl.UNSIGNED_BYTE, p);
      for (let i = 0, o = k * nx * ny * 2; i < nx * ny; i++) { out[o++] = p[4 * i]; out[o++] = p[4 * i + 1]; }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); return out;
  }
  const g = c => c < .5 ? 0 : Math.pow(10, (c - 1) / 40 - 3);
  const at = (d, m, x, y, z) => {      // cloud code, trilinear, at world m
    const cl = (v, n) => Math.min(n - 1.0001, Math.max(0, v));
    const X = cl((x - m.box[0]) / (m.box[2] - m.box[0]) * m.nx - .5, m.nx), Y = cl((y - m.box[1]) / (m.box[3] - m.box[1]) * m.ny - .5, m.ny), Z = cl(z / m.ztop * m.nz - .5, m.nz);
    const i = X | 0, j = Y | 0, k = Z | 0, a = X - i, b = Y - j, c = Z - k, q = (i, j, k) => d[2 * ((k * m.ny + j) * m.nx + i)];
    const L = k => (q(i, j, k) * (1 - a) + q(i + 1, j, k) * a) * (1 - b) + (q(i, j + 1, k) * (1 - a) + q(i + 1, j + 1, k) * a) * b;
    return L(k) * (1 - c) + L(k + 1) * c;
  };
  // the finest nest of a packet, and the strongest rotation's place on it (truth: where to look)
  function truth(buf) {
    const { header: h, data } = unpack(buf), m = h.insets[0]; let o = h.nx * h.ny * h.nz * 2 + (h.ground ? 2 * h.nx * h.ny : 0);
    const cloud = data.subarray(o, o + m.nx * m.ny * m.nz * 2);
    for (const s of h.insets) o += s.nx * s.ny * s.nz * 2;
    const wd = h.wind.dims; o += wd[0] * wd[1] * wd[2] * 3;
    const [wx, wy, wz] = m.wind, w = data.subarray(o, o + wx * wy * wz * 3), Z = new Float32Array(wx * wy);
    for (let k = 0; k < Math.max(1, Math.round(600 / m.ztop * wz)); k++) for (let j = 3; j < wy - 3; j++) for (let i = 3; i < wx - 3; i++) {
      const q = (i, j, c) => w[3 * ((k * wy + j) * wx + i) + c]; let s = 0;
      for (let e = -2; e <= 2; e++) s += q(i + 2, j + e, 1) - q(i - 2, j + e, 1) - q(i + e, j + 2, 0) + q(i + e, j - 2, 0);
      Z[j * wx + i] += s;
    }
    let b = 0; for (let i = 0; i < Z.length; i++) if (Z[i] > Z[b]) b = i;
    return { m, cloud, t: h.t, x: m.box[0] + (b % wx + .5) / wx * (m.box[2] - m.box[0]), y: m.box[1] + ((b / wx | 0) + .5) / wy * (m.box[3] - m.box[1]) };
  }
  // the funnel seen side on: every level's most opaque line of sight, shown and true
  function compare(T, d, m) {
    const R = Math.min(700, (T.m.box[2] - T.m.box[0]) * .33), dx = Math.max(20, T.m.dx), n = Math.floor(R / dx), nk = Math.min(T.m.nz, Math.round(1000 / T.m.ztop * T.m.nz)), dz = T.m.ztop / T.m.nz;
    let mt = 0, ms = 0, l1 = 0, I = 0, U = 0; const lv = [];
    for (let k = 0; k < nk; k++) {
      let bt = 0, bs = 0;
      for (let i = -n; i <= n; i++) {
        let ct = 0, cs = 0;
        for (let j = -n; j <= n; j++) {
          const x = T.x + i * dx, y = T.y + j * dx, z = (k + .5) * dz, a = g(at(T.cloud, T.m, x, y, z)), b = g(at(d, m, x, y, z));
          mt += a; ms += b; l1 += Math.abs(a - b); I += a > .1 && b > .1; U += a > .1 || b > .1; ct += a; cs += b;
        }
        bt = Math.max(bt, ct); bs = Math.max(bs, cs);
      }
      const op = c => 1 - Math.exp(-25 * c * dx / 1000); lv.push([op(bt), op(bs)]);
    }
    const fun = lv.filter(v => v[0] > .3);
    return { water: mt, mass: ms / Math.max(mt, 1e-9), l1: l1 / Math.max(mt, 1e-9), iou: U ? I / U : 1, levels: fun.length, neck: fun.length ? Math.min(...fun.map(v => v[1] / v[0])) : null,
             gaps: fun.filter(v => v[1] < .5 * v[0]).length, extra: lv.filter(v => v[0] < .1 && v[1] > .3).length };
  }
  (async () => {
    const S = {}; for (const v of cfg.versions) S[v] = await (await fetch('/w/' + v + '/js/chase/render.js')).text();
    // The funnel's surroundings as the cloud pass would see them: the box and its nests, water summed on a fixed grid
    const view = (R, c) => {
      const h = R.head(), W = winsOf(R), D = R.st.dims || h, G = [[read(R.volTex(), D.nx, D.ny, D.nz), { box: h.box, nx: D.nx, ny: D.ny, nz: D.nz, ztop: h.ztop }], ...h.insets.map((m, i) => [read(R.insTex[i], m.nx, m.ny, m.nz), m])];
      const n = 48, out = new Float32Array(n * n * 24);
      for (let k = 0; k < 24; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const x = c[0] + (i / n - .5) * 1600, y = c[1] + (j / n - .5) * 1600, z = (k + .5) * 40; let v = at(G[0][0], G[0][1], x, y, z);
        for (let q = G.length - 1; q > 0; q--) { const m = G[q][1], w = shown(W, q - 1, x, y, z / m.ztop); if (w > 0) v += (at(G[q][0], m, x, y, z) - v) * w; }
        out[(k * n + j) * n + i] = 1 - Math.exp(-2 * g(v));        // opacity over 80 m
      }
      return out;
    };
    const jump = (a, b) => { let d = 0, s = 0; for (let i = 0; i < a.length; i++) { d += Math.abs(a[i] - b[i]); s += a[i]; } return d / Math.max(s, 1e-6); };
    // change of the picture at an arrival, and over the whole blend after it, for packets that change shape or come late
    if (cfg.jumps) for (const v of cfg.versions) for (const kind of ['same', 'tier', 'lost', 'new', 'late']) {
      TDStorm.setMode('cycle'); clock = 0; const R = build(S[v]), p0 = TDStorm.tornado(700), bx = [Math.round(p0.x) - 5, Math.round(p0.y) - 5, Math.round(p0.x) + 5, Math.round(p0.y) + 5];
      const pack = (t, n, drop) => { const b = TDStorm.volume(bx, t, { nx: n, ny: n, nz: n }); if (!drop) return b;
        const { header: h, data } = unpack(b), len = m => m.nx * m.ny * m.nz * 2, wl = m => m[0] * m[1] * m[2] * 3, main = h.nx * h.ny * h.nz * 2, off = main + len(h.insets[0]) + len(h.insets[1]), w1 = off + wl(h.wind.dims) + wl(h.insets[0].wind);
        const parts = [data.subarray(0, main), data.subarray(main + len(h.insets[0]), off), data.subarray(off, off + wl(h.wind.dims)), data.subarray(w1, w1 + wl(h.insets[1].wind))];
        h.insets.splice(0, 1); const H = new TextEncoder().encode(JSON.stringify(h)), o = new Uint8Array(4 + H.length + parts.reduce((s, q) => s + q.length, 0));
        new DataView(o.buffer).setUint32(0, H.length, true); o.set(H, 4); let k = 4 + H.length; for (const q of parts) { o.set(q, k); k += q.length; } return o.buffer; };
      const seq = { same: [], tier: [0, 0, 1], lost: [0, 0, 2], new: [2, 2, 0], late: [] }[kind], T = n => kind === 'late' && n > 1 ? 706.5 + (n - 2) * 1.5 : 700 + 5 * n;
      const steps = [], times = []; let prev = null;
      for (let n = 0; n < 5; n++) {
        const late = kind === 'late' && n === 2 ? 700 : 0; if (late) { clock += late; R.advance(); prev = view(R, [p0.x * 1000 + 180, p0.y * 1000 + 85]); }
        const q = n > 2 ? kind === 'new' ? 0 : seq[2] || 0 : seq[n] || 0; clock += 1;
        R.setVolume(bx, pack(T(n), q === 1 ? 26 : 40, q === 2), n ? 1150 : 0); R.advance(); times.push(R.st.tMain);
        const now = view(R, [p0.x * 1000 + 180, p0.y * 1000 + 85]); if (n) steps.push(jump(prev, now));
        let last = now, most = 0; for (let k = 1; k <= 8; k++) { clock += 124; R.advance(); times.push(R.st.tMain); const w = view(R, [p0.x * 1000 + 180, p0.y * 1000 + 85]); most = Math.max(most, jump(last, w)); last = w; }
        prev = last; if (n) steps.push(most);
      }
      if (gl.getError()) throw Error('GL error');
      await post({ jump: { version: v, kind, arrival: steps.filter((_, i) => !(i % 2)), between: steps.filter((_, i) => i % 2), back: times.some((t, i) => i && t !== undefined && t < times[i - 1] - 1e-6) } });
    }
    // A storm that does not change at all, seen through nests that do: any change of the picture is the renderer's own.  The coarser
    // the grid the more of the clear slot beside the tornado it fills with rain, as the model's do.  full: another nest takes the place of one
    // of four; hop: the nests recentred; crowd: two gone and two new at once; few: the tier's four nests down to two
    if (cfg.jumps) for (const v of cfg.versions) for (const kind of ['full', 'hop', 'crowd', 'few', 'diag', 'early']) {
      const water = (x, y, z, dx) => {
        const r = Math.hypot(x, y), s = Math.max(40, dx), step = (a, w) => 1 / (1 + Math.exp(-a / w));
        const rain = step(r - 900, s) * step(9000 - r, 400) * step(4000 - z, 300) * (1 - step(x, s) * step(5500 - r, s) * (dx < 200 ? 1 : dx < 400 ? .6 : 0));
        return [z > 1200 && r < 12000 || r < 250 + .15 * z ? 1 : 0, 2 * rain];
      };
      const code = q => q < 1e-3 ? 0 : Math.max(1, Math.min(255, Math.round((Math.log10(q) + 3) * 40 + 1)));
      const nest = (x, y, half, dx, ztop) => ({ box: [x - half, y - half, x + half, y + half], nx: 32, ny: 32, nz: 24, ztop, dx, wind: [16, 16, 12] });
      const pack = (t, ins) => {
        const h = { field: 'cloud', units: '', nx: 48, ny: 48, nz: 24, box: [-20000, -20000, 20000, 20000], ztop: 18000, scale: 40, offset: 121, channels: 2, ground: false, insets: ins, wind: { dims: [24, 24, 12], scale: 2, offset: 128 }, t, drift: [0, 0] };
        const grids = [{ ...h, dx: 833 }, ...ins], winds = [h.wind.dims, ...ins.map(m => m.wind)].map(d => 3 * d[0] * d[1] * d[2]);
        const H = new TextEncoder().encode(JSON.stringify(h)), o = new Uint8Array(4 + H.length + grids.reduce((s, m) => s + 2 * m.nx * m.ny * m.nz, 0) + winds.reduce((a, b) => a + b));
        new DataView(o.buffer).setUint32(0, H.length, true); o.set(H, 4); let q = 4 + H.length;
        for (const m of grids) for (let k = 0; k < m.nz; k++) for (let j = 0; j < m.ny; j++) for (let i = 0; i < m.nx; i++)
          for (const w of water(m.box[0] + (i + .5) / m.nx * (m.box[2] - m.box[0]), m.box[1] + (j + .5) / m.ny * (m.box[3] - m.box[1]), (k + .5) / m.nz * m.ztop, m.dx)) o[q++] = code(w);
        o.fill(128, q); return o.buffer;
      };
      const F = (x = 0, y = 0) => nest(x, y, 1500, 37, 5000), M = (x = 0, y = 0) => nest(x, y, 4000, 111, 5000), P = () => nest(2000, 0, 7000, 333, 8000), Q = () => nest(-16000, 12000, 3500, 333, 8000), S1 = () => nest(15000, 12000, 3500, 333, 8000), T2 = () => nest(15000, -14000, 3500, 333, 8000);
      const [was, now] = { full: [() => [F(), M(), P(), Q()], () => [F(), M(), Q(), S1()]], hop: [() => [F(), M()], () => [F(900), M(1600)]], crowd: [() => [F(), M(), P(), Q()], () => [F(), M(), S1(), T2()]], few: [() => [F(), M(), P(), Q()], () => [F(), M()]], diag: [() => [F(), M()], () => [F(900, 900), M(1600, 1600)]], early: [() => [F(), M(), P(), Q()], () => [F(), M(), S1(), T2()]] }[kind];
      const jump = (a, b) => a.reduce((s, q, i) => s + Math.abs(q - b[i]), 0) / a.length;      // mean change of the opacity over the slot
      const eye = R => { const h = R.head(), D = R.st.dims || h, B = winsOf(R), G = [[read(R.volTex(), D.nx, D.ny, D.nz), { box: h.box, nx: D.nx, ny: D.ny, nz: D.nz, ztop: h.ztop }], ...h.insets.map((m, i) => [read(R.insTex[i], m.nx, m.ny, m.nz), m])];
        const n = 36, out = new Float32Array(n * n * 12);
        for (let k = 0; k < 12; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
          const x = 300 + i / n * 5000, y = (j / n - .5) * 9000, z = 100 + k * 250, rainAt = (d, m) => at(d.subarray(1), m, x, y, z); let v = rainAt(G[0][0], G[0][1]);
          for (let q = G.length - 1; q > 0; q--) { const m = G[q][1], w = shown(B, q - 1, x, y, z / m.ztop); if (w > 0) v += (rainAt(G[q][0], m) - v) * w; }
          out[(k * n + j) * n + i] = 1 - Math.exp(-2 * g(v));
        }
        return out; };
      clock = 0; const R = build(S[v]), bx = [-20, -20, 20, 20], arrival = [], between = []; let prev = null;
      const N = kind === 'early' ? 7 : 6; let missing = 0;      // (early: the packets come before the blends are through)
      for (let n = 0; n < N; n++) {
        const ins = n < 2 || n === 4 && kind !== 'early' ? was() : now();
        clock += 1; R.setVolume(bx, pack(100 + 1.5 * n, ins), n ? kind === 'early' ? 2600 : 1725 : 0); R.advance();
        if (n === N - 1) missing = ins.filter(m => !R.head().insets.some(q => !q.ghost && q.dx === m.dx && Math.hypot(q.box[0] - m.box[0], q.box[1] - m.box[1]) < 9e3)).length;
        const a = eye(R); if (n > 1) arrival.push(jump(prev, a)); let last = a, most = 0;
        for (let k = 0; k < 15; k++) { clock += 100; R.advance(); const w = eye(R); most = Math.max(most, jump(last, w)); last = w; }
        prev = last; if (n > 1) between.push(most);
      }
      if (gl.getError()) throw Error('GL error');
      await post({ jump: { version: v, kind, arrival, between, back: false, missing } });
    }
    if (cfg.time) for (let round = 0; round < 3; round++) for (const v of cfg.versions) {     // ms a blend pass (box and nests), GPU caught up
      TDStorm.setMode('cycle'); clock = 0; const R = build(S[v]), p = TDStorm.tornado(700), bx = [Math.round(p.x) - 50, Math.round(p.y) - 50, Math.round(p.x) + 50, Math.round(p.y) + 50], px = new Uint8Array(4), ms = {};
      for (let n = 0; n < 3; n++) { clock = n * 1000 + 1; R.setVolume(bx, TDStorm.volume(bx, 700 + 5 * n), n ? 1150 : 0); R.advance(); }
      for (const f of [.4, .9]) { clock = 2001 + f * 1150; const run = k => { const a = performance.now(); for (let i = 0; i < k; i++) R.advance(); read(R.insTex[0], 4, 4, 1); return (performance.now() - a) / k; }; run(5); const k = cfg.gpu ? 500 : 20, r = [0, 0, 0, 0, 0].map(() => run(k)).sort((a, b) => a - b); ms[f] = r[2]; }
      await post({ time: { version: v, ms } });
    }
    const recs = []; for (let i = 0; i < cfg.rec; i++) recs.push(await (await fetch('/rec/' + i)).arrayBuffer());
    const recT = recs.map(b => unpack(b).header.t);
    const out = [];
    for (const cs of cfg.cases.filter(q => q !== 'none')) for (const gap of cfg.gaps) {
      let packet, t0;
      if (cs === 'rec') { t0 = recT[0]; packet = t => { let b = 0; recT.forEach((q, i) => { if (Math.abs(q - t) < Math.abs(recT[b] - t)) b = i; }); return recs[b]; }; }
      else { const [mode, T0] = { wedge: ['always', 2700], cone: ['cycle', 650], rope: ['cycle', 1270], tier: ['cycle', 650], nests: ['cycle', 650], slow: ['cycle', 650] }[cs]; TDStorm.setMode(mode); t0 = T0; const box = [-50, -50, 50, 50], memo = {};
        const at0 = TDStorm.tornado(t0); if (!at0) throw Error('no tornado in ' + cs);
        const b = [Math.round(at0.x) - 5, Math.round(at0.y) - 5, Math.round(at0.x) + 5, Math.round(at0.y) + 5]; box.splice(0, 4, ...b);
        packet = t => memo[t] = memo[t] || TDStorm.volume(box, t, { nx: 40, ny: 40, nz: 40 }); }
      const N = cs === 'rec' ? Math.min(6, Math.floor((recT[recT.length - 1] - t0 - .75 * gap) / gap)) : 3; if (N < 2) continue;
      for (const v of cfg.versions) {
        clock = 0; const R = build(S[v]), wall = 1000; let bx; const rows = [];
        for (let n = 0; n <= N; n++) {
          clock = n * wall + 1; const buf = packet(t0 + n * gap); bx = unpack(buf).header.box.map(q => q / 1000);
          R.setVolume(bx, buf, n ? 1.15 * wall : 0); R.advance();
          if (!n) continue;
          const s = R.st, tA = s.tA, tB = s.tB, start = s.t0;
          for (const f of n < N ? [.25, .5, .75] : [.25, .5, .75, 1, 1.25, 1.5]) {
            const T = truth(packet(tA + f * (tB - tA))), fw = (T.t - tA) / (tB - tA);
            if (n < N && start + fw * s.dur > n * wall + wall) continue;
            clock = start + Math.max(0, fw) * s.dur; R.advance();
            const m = R.head().insets[0]; rows.push({ n, f: +fw.toFixed(2), ...compare(T, read(R.insTex[0], m.nx, m.ny, m.nz), m) });
          }
          clock = n * wall + wall - 1; R.advance();
        }
        if (gl.getError()) throw Error('GL error');
        out.push({ case: cs, gap, version: v, vel: R.st.insVel ? R.st.insVel[0] : null, rows });
        await post({ row: out[out.length - 1] });
      }
    }
    await post({ done: true });
  })();
}

const results = [], jumps = [], mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;
let browser, finished = false;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mixc-'));
// Edge may start itself again, so the process we spawned is not the browser: find it by its own profile folder
const closeBrowser = dir => { if (process.platform === 'win32') require('child_process').spawnSync('powershell', ['-NoProfile', '-Command',
  `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(dir)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`]); };
function finish(err) {
  if (finished) return; finished = true;
  if (browser) { browser.kill(); closeBrowser(tmp); }
  srv.close(); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* a browser file still held */ }
  if (err) { console.log('FAIL ' + err); process.exit(1); }
  const js = arg('--json', null); if (js) fs.writeFileSync(js, JSON.stringify(results, null, 1));
  let bad = 0;
  if (own) for (const r of results) {
    const mid = r.rows.filter(q => q.f <= 1), ok = mid.every(q => q.neck === null || q.neck > .55) && Math.min(...mid.map(q => q.mass)) > .6 && Math.max(...mid.map(q => q.mass)) < 1.35;
    if (!ok) bad++; console.log((ok ? 'PASS ' : 'FAIL ') + `${r.case} ${r.gap} s: the funnel stays whole between packets (its own water went ${mid[0].water.toFixed(0)} -> ${mid[mid.length - 1].water.toFixed(0)}, shown ${(mid[mid.length - 1].water * mid[mid.length - 1].mass).toFixed(0)})`);
  }
  if (own) for (const J of jumps) {
    const ok = !J.back && !J.missing && Math.max(...J.arrival) < (J.missing === undefined ? 0.06 : 0.02); if (!ok) bad++;
    console.log((ok ? 'PASS ' : 'FAIL ') + `${J.kind}: no jump as a packet arrives${J.missing ? `, but ${J.missing} nests never came in` : ''}`);
  }
  process.exit(bad ? 1 : 0);
}
const srv = http.createServer((q, r) => {
  const send = (b, t) => { r.writeHead(200, { 'Content-Type': t, 'Cache-Control': 'no-store' }); r.end(b); };
  if (q.url === '/') return send(page, 'text/html');
  if (q.method === 'POST') { let b = ''; q.on('data', c => b += c); q.on('end', () => { send('{}', 'application/json'); const d = JSON.parse(b);
    if (d.jump) { const J = d.jump, f = a => a.map(v => v.toFixed(3)).join(' '); jumps.push(J);
      console.log(`${J.kind.padEnd(5)} ${J.version.padEnd(9)} change at each arrival ${f(J.arrival)}; largest 1/8 step between ${f(J.between)}${J.back ? '; TIME RUNS BACK' : ''}`); return; }
    if (d.time) return console.log(`${d.time.version.padEnd(9)} ms a pass, start still showing ${d.time.ms[.4].toFixed(2)}, newest alone ${d.time.ms[.9].toFixed(2)}`);
    if (d.error) return finish(d.error); if (d.done) return finish();
    const R = d.row; results.push(R); const mid = R.rows.filter(x => x.f <= 1), ov = R.rows.filter(x => x.f > 1), f2 = v => v === null || !Number.isFinite(v) ? '  - ' : v.toFixed(2);
    const line = a => `mass ${f2(mean(a.map(x => x.mass)))} min ${f2(Math.min(...a.map(x => x.mass)))}  L1 ${f2(mean(a.map(x => x.l1)))}  IoU ${f2(mean(a.map(x => x.iou)))}  neck ${f2(Math.min(...a.map(x => x.neck ?? 9)))}  gaps ${a.reduce((s, x) => s + x.gaps, 0)}/${a.reduce((s, x) => s + x.levels, 0)} extra ${a.reduce((s, x) => s + x.extra, 0)}`;
    console.log(`${R.case} ${String(R.gap).padStart(4)} s ${R.version.padEnd(9)} blend: ${line(mid)}` + (ov.length ? `\n${' '.repeat(18 + R.case.length - 4)} late : ${line(ov)}` : '') + (R.vel ? `  vel ${R.vel.map(v => v.toFixed(1))}` : '')); }); return; }
  const m = /^\/w\/([^/]+)\/(js\/chase\/[\w.-]+)$/.exec(q.url), p = /^\/rec\/(\d+)$/.exec(q.url);
  if (m && web[m[1]]) return send(fs.readFileSync(path.join(web[m[1]], m[2])), 'text/javascript');
  if (p && rec) return send(fs.readFileSync(path.join(rec, `p${p[1].padStart(3, '0')}.bin`)), 'application/octet-stream');
  r.writeHead(404); r.end();
}).listen(0, '127.0.0.1', () => {
  const exe = arg('--browser', ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(f => fs.existsSync(f)));
  if (!exe) { console.log('SKIP no browser'); process.exit(0); }
  browser = spawn(exe, ['--headless', '--edge-skip-compat-layer-relaunch', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking',
    ...(A.includes('--gpu') ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--user-data-dir=' + tmp, `http://127.0.0.1:${srv.address().port}/`], { stdio: 'ignore' });
  setTimeout(() => finish('timed out'), +arg('--timeout', 900) * 1000).unref();
});
