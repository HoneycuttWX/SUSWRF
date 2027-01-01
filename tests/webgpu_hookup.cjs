// ?gpu=webgpu, the hookup, in headless Edge.  The WebGPU layer (web/js/gpu/gl2.js) is stood in for by a stub:
//  - refused: chase mode and the 3-D view show the reason, and without the option the layer is never asked for
//  - accepted: the stub is the WebGL2 context itself marked isWebGPU, with a readPixelsAsync that lands later; render.js's
//    testing readbacks (_peek, _dust, _gdeb) then give promises of what they give on WebGL2
// Run from the patch folder: node tests/webgpu_hookup.cjs [--gpu]   (without --gpu: SwiftShader)
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn, spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..'), WEB = path.join(ROOT, 'web');
const A = process.argv.slice(2);
const exe = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(p => fs.existsSync(p));
if (!exe) { console.log('SKIP webgpu_hookup: Edge not found'); process.exit(0); }

const REASON = 'no adapter (stub)';
const REFUSE = `export async function create() { throw new Error(${JSON.stringify(REASON)}); }`;
const ACCEPT = `export async function create(canvas, attributes) {
  const gl = canvas.getContext('webgl2', attributes);
  window.stubAttributes = attributes;
  gl.isWebGPU = true;
  gl.readPixelsAsync = (x, y, w, h, format, type, out) => {
    const now = new out.constructor(out.length);
    gl.readPixels(x, y, w, h, format, type, now);          // the copy, at call time
    return new Promise(r => setTimeout(() => { out.set(now); r(out); }, 20));
  };
  return gl;
}`;

// a layer that starts, takes the canvas and cannot make a shader
const LATE = `export async function create(canvas) {
  canvas.getContext('bitmaprenderer');
  return new Proxy({}, { get: (o, k) => k === 'then' ? undefined : () => { throw new Error('${REASON}'); } });
}`;

// ---- in the page: the named element's text once it holds the reason (or after 15 s)
async function watch(id, open) {
  const t0 = Date.now();
  if (open) open();
  const text = () => (document.getElementById(id) || {}).textContent || '';
  while (!/stub/.test(text()) && Date.now() - t0 < +new URLSearchParams(location.search).get('wait')) await new Promise(r => setTimeout(r, 100));
  fetch('/done', { method: 'POST', body: JSON.stringify({ text: text(), errors: window.seen, now: GpuChoice.now, why: GpuChoice.why,
    gl: typeof Render !== 'undefined' && Render.gl() ? (Render.gl().isWebGPU ? 'webgpu' : 'webgl2') : '' }) });
}
const SEEN = '<script>if(/[?&]saved=/.test(location.search))localStorage.setItem("suswrf.renderer",/saved=(\\w+)/.exec(location.search)[1]);window.seen=[];const was=console.error;console.error=(...a)=>{seen.push(a.map(String).join(" "));was(...a);};</script>';

// ---- in the page: the testing readbacks, through the stub
async function readbacks() {
  const post = r => fetch('/done', { method: 'POST', body: JSON.stringify(r) });
  try {
    const code = g => g > 0 ? Math.round((Math.log10(g) + 3) * 40 + 1) : 0;
    window.unpack = buf => { const m = new DataView(buf).getUint32(0, true);
      return { header: JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, m))), data: new Uint8Array(buf, 4 + m) }; };
    const cv = document.getElementById('c'), res = {};
    try { Render.init(cv); res.unprepared = 'init() went on'; } catch (e) { res.unprepared = e.message; }
    await Render.prepare(cv);
    if (!Render.init(cv)) throw Error('init');
    const gl = Render.gl();
    res.isStub = gl.isWebGPU === true && window.stubAttributes.preserveDrawingBuffer === true;
    TDStorm.setMode('always');
    let clk = performance.now() + 1e4; performance.now = () => clk;
    const tor = TDStorm.tornado(2700), x = tor.x * 1000, y = tor.y * 1000;
    Render.setVolume([-50, -50, 50, 50], TDStorm.volume([-50, -50, 50, 50], 2700), 0);
    window.Damage = { state: { src: [{ x, y, r: 300, k: 1, bld: 1, tree: 1, crop: 1 }] } };   // (debris raised at the tornado)
    for (let j = 0; j < 30; j++) {
      clk += 50;
      Render.frame({ eye: [x + 1500, y, 20], target: [x, y, 200], up: [0, 0, 1], fov: .9, scale: 1, gfx: false, sun: [.5, .3, .81],
        density: 1, rain: 1, detail: .7, relief: .6, haze: 180, base: 'plain', wet: 0, contrast: 1, bounce: 1, quality: 1, blend: 0, trees: false,
        loadLevel: 0, nestStep: 2, tdust: 1, debrisDt: .05, seed: 0, dynRes: false, temporal: 'off', vortices: [{ id: tor.id, x, y, wind: tor.wind }] }, []);
    }
    const flat = v => JSON.stringify(v, (k, a) => ArrayBuffer.isView(a) ? Array.from(a) : a);
    const calls = { peek: () => Render._peek('vol', 0, 3), dust: () => Render._dust(), slice: () => Render._dust(1), gdeb: () => Render._gdeb() };
    for (const [name, call] of Object.entries(calls)) {
      gl.isWebGPU = false; const sync = call();
      gl.isWebGPU = true; const later = call();
      const got = await later;
      res[name] = { sync: !(sync instanceof Promise), promised: later instanceof Promise, same: flat(sync) === flat(got),
                    size: name === 'peek' ? got.data.length : name === 'dust' ? (got.levels || []).length : name === 'slice' ? got.length : got.rows.length };
    }
    res.err = gl.getError(); post(res);
  } catch (e) { post({ error: String(e.stack || e) }); }
}

// The 3-D window while the layer starts: refused with the page, refused again on opening, then closed while waiting; and the tornado view.
async function windowSteps() {
  const $ = id => document.getElementById(id), nap = ms => new Promise(f => setTimeout(f, ms)), out = { errors: window.__errors || [] };
  addEventListener('error', e => out.errors.push(e.message)); addEventListener('unhandledrejection', e => out.errors.push(String(e.reason)));
  const until = async f => { for (let i = 0; i < 400 && !f(); i++) await nap(50); return !!f(); };
  const says = () => $('volStatus').textContent, hidden = () => $('volWin').classList.contains('hidden'), box = [-50, -50, 50, 50];
  try {
    await until(() => window.Vol || typeof Vol !== 'undefined'); await nap(500);
    const notes = [], was = window.notify; window.notify = m => notes.push(String(m));
    out.early = await until(() => window.__creates === 1);
    await nap(500); S.run = { ...(S.run || {}), tornado: { box: [0, 0, 4000, 4000] } };
    Vol.open(box);
    out.off = $('volCam').disabled && $('volMode').disabled && !$('volX').disabled; out.untouched = Vol.state().box === null;
    out.refused = await until(() => says().includes('could not start')) && window.__creates === 2;
    Vol.close(); Vol.openTornado(); out.again = await until(() => window.__creates === 3);
    out.told = hidden() && notes.some(n => n.includes('still starting')); Vol.openTornado();
    Vol.open(box); Vol.close(); window.__allow(); await nap(500);
    out.closed = hidden() && Vol.state().box === null; out.on = !$('volCam').disabled;
    Vol.openTornado(); out.tornado = !hidden() && !!Vol.state().box; Vol.close();
    Vol.open(box); out.opened = !hidden() && !!Vol.state().box && window.__creates === 3; window.notify = was;
  } catch (e) { out.errors.push(String(e.stack || e)); }
  fetch('/done', { method: 'POST', body: JSON.stringify(out) });
}
const TWICE = `window.__creates = 0; export async function create(cv, o) {
  if (++window.__creates < 3) { await new Promise(f => setTimeout(f, 200)); throw Error('no adapter'); }
  await new Promise(f => { window.__allow = f; });
  const gl = cv.getContext('webgl2', o); gl.isWebGPU = true; gl.readPixelsAsync = async (...a) => gl.readPixels(...a); return gl; }`;

const NAMES = ['gpu/choice.js', 'volume.js', 'landscape.js', 'chase/carphys.js', 'chase/carmesh.js', 'chase/stars.js', 'chase/testdrive-storm.js', 'chase/cloudmotion.js', 'chase/cloudtemporal.js', 'chase/render.js'];
function pageFor(url) {
  const html = f => fs.readFileSync(path.join(WEB, f), 'utf8').replace(/<head>|<meta charset[^>]*>/i, m => m + SEEN);
  const add = (f, js) => html(f) + `<script>addEventListener('load', () => (${watch})(${js}))</script>`;
  if (url === '/chase') return add('chase.html', "'startMsg'");
  if (url === '/viewer') return add('index.html', "'volStatus', () => Vol.open([-50, -50, 50, 50])");
  if (url === '/window') return html('index.html') + `<script>addEventListener('load', () => (${windowSteps})())</script>`;
  if (url === '/readbacks') return '<!doctype html><meta charset="utf-8"><style>canvas{width:192px;height:108px;display:block}</style><canvas id="c"></canvas>'
    + NAMES.map(n => `<script src="/static/js/${n}"></script>`).join('') + `<script>(${readbacks})()</script>`;
  return null;
}

function run(target, stub) {
  return new Promise((ok, no) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hookup-')), asked = []; let browser, timer;
    const srv = http.createServer((q, r) => {
      const url = q.url.split('?')[0];
      if (url === '/done') { let b = ''; q.on('data', d => b += d).on('end', () => { r.end('{}'); stop(null, { ...JSON.parse(b), asked }); }); return; }
      if (url === '/static/js/gpu/gl2.js') { asked.push(url); r.setHeader('Content-Type', 'text/javascript'); return r.end(stub); }
      const page = pageFor(url);
      if (page) { r.setHeader('Content-Type', 'text/html; charset=utf-8'); return r.end(page); }
      if (url.startsWith('/api/')) { r.setHeader('Content-Type', 'application/json'); return r.end(url === '/api/state' ? '{"status":"none"}' : url === '/api/setups' ? '[]' : '{}'); }
      const file = path.join(WEB, url.replace(/^\/static\//, ''));
      if (!url.startsWith('/static/') || !file.startsWith(WEB) || !fs.existsSync(file)) { r.statusCode = 404; return r.end(); }
      r.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'application/octet-stream');
      r.end(fs.readFileSync(file));
    });
    const stop = (e, d) => {
      clearTimeout(timer); srv.close(); srv.closeAllConnections();
      browser.kill();                              // (and by its own profile folder: Edge may have started itself again)
      if (process.platform === 'win32') spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(tmp)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`]);
      try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (_) { /* still closing */ }
      if (e || d.error) no(Error(e || d.error)); else ok(d);
    };
    srv.listen(0, '127.0.0.1', () => {
      timer = setTimeout(() => stop('no answer from the browser in 150 s'), 150000);
      browser = spawn(exe, ['--headless', '--edge-skip-compat-layer-relaunch', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
        '--disable-component-update', '--disable-background-networking', ...(A.includes('--gpu') ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
        '--user-data-dir=' + tmp, `http://127.0.0.1:${srv.address().port}${target}`], { stdio: 'ignore' });
    });
  });
}

let failed = 0;
const check = (name, pass, got) => { console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${pass ? '' : ': ' + JSON.stringify(got)}`); if (!pass) failed++; };
(async () => {
  for (const [page, name] of [['/chase', 'chase mode'], ['/viewer', '3-D view']]) {
    const on = await run(page + '?gpu=webgpu&wait=60000', REFUSE);
    check(`${name}, layer refused: the reason is on the page`, on.text.includes(`WebGPU could not start: ${REASON}`), on);
    check(`${name}, layer refused: the reason is on the console`, on.errors.some(e => e.includes(REASON)), on);
    const off = await run(page + '?wait=8000', REFUSE);
    check(`${name}, no option: the layer is never loaded`, off.asked.length === 0 && !off.text.includes('WebGPU'), off);
    const kept = await run(page + '?saved=webgpu&wait=8000', REFUSE);
    check(`${name}, WebGPU kept as the setting, layer refused: WebGL2 takes over`, kept.asked.length > 0 && kept.now === 'webgl2' && kept.why.includes(REASON)
      && (page !== '/chase' || kept.gl === 'webgl2' && kept.text.includes('Drawing with WebGL2')), kept);
    const late = await run(page + '?saved=webgpu&wait=8000', LATE);
    check(`${name}, WebGPU kept as the setting, broken after it took the canvas: ${page === '/chase' ? 'the page comes back on WebGL2' : 'told to reload'}`,
      page === '/chase' ? late.now === 'webgl2' && late.why.includes(REASON) && late.gl === 'webgl2' : late.text.includes(REASON) && late.text.includes('Reload the page'), late);
    const over = await run(page + '?saved=webgpu&gpu=webgl2&wait=3000', REFUSE);
    check(`${name}, the address's gpu=webgl2 beats the setting`, over.asked.length === 0 && over.now === 'webgl2', over);
  }
  const w = await run('/window?gpu=webgpu', TWICE);
  check('3-D window: the layer starts with the page', w.early, w);
  check('3-D window, waiting: its controls are off, close is not, nothing has changed', w.off && w.untouched, w);
  check('3-D window, refused: the reason is on the page', w.refused, w);
  check('3-D window, tornado view before the layer is there: said so, tried again, nothing opened', w.told && w.again, w);
  check('3-D window, closed while waiting: it stays closed, its controls are on', w.closed && w.on, w);
  check('3-D window, tornado view with the layer there: at once', w.tornado, w);
  check('3-D window, opened with the layer there: at once', w.opened, w);
  check('3-D window: no error but the refusal', w.errors.length === 0, w.errors);
  const r = await run('/readbacks?gpu=webgpu', ACCEPT);
  check('init() without prepare() says so', /could not start: Render\.prepare\(\)/.test(r.unprepared), r.unprepared);
  check('prepare() makes the context through the layer', r.isStub && r.asked.length === 1, r);
  for (const k of ['peek', 'dust', 'slice', 'gdeb'])
    check(`_${k}: at once on WebGL2, a promise of the same on WebGPU`, r[k].sync && r[k].promised && r[k].same && r[k].size > 0, r[k]);
  check('no GL error', r.err === 0, r.err);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e.message); process.exit(2); });
