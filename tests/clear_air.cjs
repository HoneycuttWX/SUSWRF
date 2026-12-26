'use strict';
// The clear-air skipping of the Chase cloud march (render.js occUpdate, clearAhead), run as shipped in a headless
// browser (software GL unless --gpu).  A rope one voxel wide, a rain shaft in front of it and a cloud deck, in a nest:
//  - every stretch a ray skipped is read again with media() at 12 points: none may hold anything;
//  - no ray goes back over a stretch it has counted (dust before a funnel was drawn twice, with a hard edge);
//  - the same with the distance overstated by three blocks must be caught (the check can fail);
//  - the same round a test-drive tornado while its dust runs far ahead of the wall clock (accelerated replay);
//  - the rope seen through rain must have no holes against a march with steps a seventh as long.
//   node tests/clear_air.cjs [--gpu] [--browser path] [--shot file-prefix]
const assert = require('node:assert/strict');
const http = require('http'), fs = require('fs'), path = require('path'), os = require('os'), { spawn, spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..'), A = process.argv.slice(2), arg = (k, d) => A.includes(k) ? A[A.indexOf(k) + 1] : d;

const exe = arg('--browser', ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium'].find(f => fs.existsSync(f)));
if (!exe) { console.log('SKIP clear air: no browser'); process.exit(0); }

const hop = '          if (run > go) {\n', out = "src = src.replace(outHook, '    frag = ", over = 'max(code * 255.0 - 1.02, vec2(0.0))';
function render(broken) {
  let s = fs.readFileSync(path.join(ROOT, 'web/js/chase/render.js'), 'utf8').replace(/\r\n/g, '\n');
  const put = (a, b) => { assert.equal(s.split(a).length, 2, 'render.js changed: ' + a.trim()); s = s.replace(a, () => b); };
  put(hop, hop + `            for (int q = 0; q < 12; q++) {
              float tq = t + run * (float(q) + 0.5) / 12.0;
              if (tq < tf && sig(media(ro + rd * tq, 2)) > 1e-3) nBad++;
            }
            nHop++;\n`);
  put(out, "src = src.replace('  void main() {', '  int nBad = 0, nHop = 0;\\n  void main() {').replace(outHook, '    frag = vec4(float(min(nBad, 255)) / 255.0, float(min(nHop, 255)) / 255.0, T, 1.0); if (nHop < 0) frag = ");
  // (and a ray that goes back over a stretch it has counted: bad too)
  put('srch = nearStep.w; t = mix(back, hit, 0.5); continue; }', 'srch = nearStep.w; t = mix(back, hit, 0.5); if (t < tDone - 1e-6) nBad++; continue; }');
  put('T -= wS; t += stride; continue;', 'T -= wS; t += stride; tDone = t; continue;');
  put("'        t += stride;\\n'", "'        t += stride; tDone = t;\\n'");
  put('      bool entering = true;\n', '      bool entering = true; float tDone = 0.0;\n');
  if (broken) put(over, 'max(code * 255.0 + 2.0, vec2(0.0))');
  return s;
}
function page() {
  const post = d => fetch('/done', { method: 'POST', body: JSON.stringify(d) });
  window.onerror = (m, s, l, c, e) => post({ error: String(e && e.stack || m) });
  try {
    const code = g => g > 0 ? Math.round((Math.log10(g) + 3) * 40 + 1) : 0;
    const main = { nx: 40, ny: 40, nz: 24 }, n = { nx: 80, ny: 80, nz: 48, ztop: 5000, dx: 56, box: [-2240, -2240, 2240, 2240] };
    const packet = rain => {
      const h = { ...main, ztop: 18000, channels: 2, t: 100, box: [-50000, -50000, 50000, 50000], insets: [n] };
      const a = new Uint8Array(2 * main.nx * main.ny * main.nz), b = new Uint8Array(2 * n.nx * n.ny * n.nz);
      for (let k = 14; k < 18; k++) for (let j = 4; j < 9; j++) for (let i = 4; i < 9; i++) a[2 * ((k * main.ny + j) * main.nx + i)] = code(.5);
      for (let k = 0; k < n.nz; k++) for (let j = 0; j < n.ny; j++) for (let i = 0; i < n.nx; i++) {
        const at = 2 * ((k * n.ny + j) * n.nx + i), x = 40 + Math.round(k / 6);
        if (k >= 24 && k < 30 && Math.hypot(i - 40, j - 40) < 14) b[at] = code(1);
        if (k < 24 && i === x && j === 40) b[at] = code(3);                       // the rope
        if (rain && k < 24 && Math.abs(j - 40) < 9 && Math.abs(i - 40) < 12) b[at + 1] = code(.08);
      }
      const hb = new TextEncoder().encode(JSON.stringify(h)), o = new Uint8Array(4 + hb.length + a.length + b.length);
      new DataView(o.buffer).setUint32(0, hb.length, true); o.set(hb, 4); o.set(a, 4 + hb.length); o.set(b, 4 + hb.length + a.length);
      return o.buffer;
    };
    window.unpack = buf => { const m = new DataView(buf).getUint32(0, true);
      return { header: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, m))), data: new Uint8Array(buf, 4 + m) }; };
    const cv = document.getElementById('c'), gl = cv.getContext('webgl2', { antialias: false, preserveDrawingBuffer: true });
    if (!Render.init(cv)) throw Error('init');
    const W = 192, H = 108, res = { views: [] };
    const draw = (k, nestStep) => {
      const a = 2 * Math.PI * k / 6 + .2, r = [2600, 4500, 8000][k % 3];
      Render.frame({ eye: [r * Math.cos(a), r * Math.sin(a), 20], target: [0, 0, 1100], up: [0, 0, 1], fov: .7, scale: 1, gfx: false, sun: [.5, .3, .81],
        density: 1, rain: 1, detail: .7, relief: .6, haze: 180, base: 'plain', wet: 0, contrast: 1, bounce: 1, quality: 1, blend: 0, trees: false,
        loadLevel: 0, nestStep, tdust: 0, seed: 0, dynRes: false, temporal: 'off' }, []);
      const px = new Uint8Array(cv.width * cv.height * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(0, 0, cv.width, cv.height, gl.RGBA, gl.UNSIGNED_BYTE, px); return px;
    };
    for (const rain of [0, 1]) {
      Render.setVolume([-50, -50, 50, 50], packet(rain), 0);
      for (let k = 0; k < 6; k++) {
        const p = draw(k, 2), q = draw(k, .3); let bad = 0, hops = 0, holes = 0, solid = 0;
        for (let i = 0; i < p.length; i += 4) { if (p[i]) bad++; hops += p[i + 1]; if (q[i + 2] < 51) { solid++; if (p[i + 2] > 140) holes++; } }
        res.views.push({ rain, k, px: p.length / 4, bad, hops, solid, holes });
      }
    }
    // dust: 60 ticks of 50 ms with the wall clock all but still
    let clk = performance.now() + 1e4; performance.now = () => clk;
    TDStorm.setMode('always');
    const tor = TDStorm.tornado(2700), x = tor.x * 1000, y = tor.y * 1000;
    Render.setVolume([-50, -50, 50, 50], TDStorm.volume([-50, -50, 50, 50], 2700), 0);
    res.dust = [];
    for (let j = 0; j <= 60; j++) {
      clk += 1; const a = j * .4;
      Render.frame({ eye: [x + 2000 * Math.cos(a), y + 2000 * Math.sin(a), 20], target: [x, y, 200], up: [0, 0, 1], fov: .9, scale: 1, gfx: false, sun: [.5, .3, .81],
        density: 1, rain: 1, detail: .7, relief: .6, haze: 180, base: 'plain', wet: 0, contrast: 1, bounce: 1, quality: 1, blend: 0, trees: false, loadLevel: 0,
        nestStep: 2, tdust: 1, debrisDt: .05, seed: 0, dynRes: false, temporal: 'off', vortices: [{ id: tor.id, x, y, wind: tor.wind }] }, []);
      if (j % 6) continue;
      const p = new Uint8Array(cv.width * cv.height * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.readPixels(0, 0, cv.width, cv.height, gl.RGBA, gl.UNSIGNED_BYTE, p); let bad = 0, hops = 0;
      for (let i = 0; i < p.length; i += 4) { if (p[i]) bad++; hops += p[i + 1]; }
      res.dust.push({ j, bad, hops, steps: Render._dust && Render._dust().steps, max: Render._dust && Render._dust().max });
    }
    res.err = gl.getError(); post(res);
  } catch (e) { post({ error: String(e.stack || e) }); }
}
const names = ['volume.js', 'landscape.js', 'chase/carphys.js', 'chase/carmesh.js', 'chase/stars.js', 'chase/testdrive-storm.js', 'chase/cloudmotion.js', 'chase/cloudtemporal.js', 'chase/render.js'];
function run(broken) {
  return new Promise((ok, no) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clearair-')); let browser, timer;
    const srv = http.createServer((q, r) => {
      if (q.url === '/done') { let b = ''; q.on('data', d => b += d).on('end', () => { r.end('{}'); stop(null, JSON.parse(b)); }); return; }
      if (q.url === '/') { r.setHeader('Content-Type', 'text/html'); return r.end('<!doctype html><meta charset="utf-8"><style>html,body{margin:0}canvas{width:192px;height:108px;display:block}</style><canvas id="c"></canvas>'
        + names.map(n => `<script src="/${n}"></script>`).join('') + `<script>(${page})()</script>`); }
      const n = q.url.slice(1); if (!names.includes(n)) { r.statusCode = 404; return r.end(); }
      r.setHeader('Content-Type', 'text/javascript'); r.end(n.endsWith('render.js') ? render(broken) : fs.readFileSync(path.join(ROOT, 'web/js', n)));
    });
    const stop = (e, d) => {
      clearTimeout(timer); srv.close(); srv.closeAllConnections();
      browser.kill();                              // (and by its own profile folder: Edge may have started itself again)
      if (process.platform === 'win32') spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(tmp)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`]);
      try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (_) { /* still closing */ }
      if (e || d.error) no(Error(e || d.error)); else ok(d);
    };
    srv.listen(0, '127.0.0.1', () => {
      timer = setTimeout(() => stop('no answer from the browser in 240 s'), 240000);
      browser = spawn(exe, ['--headless', '--edge-skip-compat-layer-relaunch', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
        '--disable-component-update', '--disable-background-networking', ...(A.includes('--gpu') ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
        '--user-data-dir=' + tmp, `http://127.0.0.1:${srv.address().port}/`], { stdio: 'ignore' });
    });
  });
}
(async () => {
  const sum = (d, k, f = () => true) => d.views.filter(f).reduce((a, v) => a + v[k], 0);
  const good = await run(false);
  if (A.includes('--verbose')) { console.table(good.views); console.table(good.dust); }
  assert.equal(good.err, 0);
  assert(sum(good, 'hops') > 1000, 'nothing was skipped: the test shows nothing');
  assert.equal(sum(good, 'bad'), 0, 'a skipped stretch held cloud or rain');
  console.log(`PASS ${sum(good, 'hops')} skipped stretches over ${sum(good, 'px')} pixels, none held anything`);
  const late = good.dust.reduce((a, v) => a + v.bad, 0);
  assert(good.dust.at(-1).max > .5, 'the tornado raised no dust: the test shows nothing');
  assert.equal(late, 0, 'dust moved into air still marked clear');
  console.log('PASS dust ahead of the wall clock: none skipped');
  const wrong = await run(true);
  assert(sum(wrong, 'bad') > 0, 'an overstated distance went unnoticed');
  console.log(`PASS an overstated distance is caught (${sum(wrong, 'bad')} pixels)`);
  for (const rain of [0, 1]) {
    const solid = sum(good, 'solid', v => v.rain === rain), holes = sum(good, 'holes', v => v.rain === rain);
    assert(solid > 200, 'the rope and deck are not in view');
    assert(holes <= solid * .01, `${holes} holes in ${solid} solid pixels (rain ${rain})`);
    console.log(`PASS ${holes} holes in ${solid} solid pixels, ${rain ? 'behind rain' : 'clear air'}`);
  }
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
