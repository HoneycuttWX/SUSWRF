'use strict';
// How fast a web folder draws, in headless Edge on this PC's GPU.  Plain Node 22.4+, no packages.
//   node bench.cjs run --web DIR --out FILE.json [--query gpu=webgpu] [--scenes a,b] [--size 1920x1080] [--repeat 5] [--profile 1]
//                      [--vs --web DIR --out FILE.json [--query ..]]     a second side, taken in turns with the first
//   node bench.cjs compare --a FILE --b FILE
// run adds to FILE when it holds the same folder, options and PC.  Each repeat is a new Edge with a new profile.  It exits 1
// if any run failed.  compare exits 0: no clear difference, 1: a clear one, 2: inconclusive.
// What is timed is in page.js.  Needed of a WebGPU build: Render.gl(), Vol.gl(), and the address option given by --query.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const crypto = require('node:crypto'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const SCENES = ['clear', 'storm', 'storm-full', 'funnel', 'night', 'fire', 'volume'];
const COUNTS = { cycle: 120, warm: 2, batches: 4, paced: 4 };     // frames in a cycle; cycles of each kind
const sha = (...parts) => { const h = crypto.createHash('sha256'); parts.forEach(p => h.update(p)); return h.digest('hex').slice(0, 16); };
const sorted = a => [...a].sort((x, y) => x - y);
const at = (a, p) => { const s = sorted(a); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
const median = a => { const s = sorted(a), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const fmt = x => x == null ? '-' : x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(3);

// the numbers of one run that are compared: all in ms, less is better
const METRICS = {
  frame: ['finished frame, back to back', r => median(r.batches.map(b => b.ms))],
  main: ['main thread, median', r => median(r.main)],
  main95: ['main thread, 95th pct', r => at(r.main, .95)],
  main99: ['main thread, 99th pct', r => at(r.main, .99)],
  gpu: ['GPU time (timer query)', r => r.gpu && median(r.gpu)],
  gpuProcess: ["GPU process's CPU, all threads", r => r.cpu.GPU ?? null],
  prepare: ['shader preparation, page 1', r => r.first ? r.load.prepared - r.load.prepare : null],
  load: ['page load to frame, page 1', r => r.first ? r.load.firstFrame : null],
  prepare2: ['shader preparation, later', r => r.first ? null : r.load.prepared - r.load.prepare],
  load2: ['page load to frame, later', r => r.first ? null : r.load.firstFrame],
};
const KINDS = [['draws', /^draw(Arrays|Elements)/], ['uniforms', /^uniform/], ['textures bound', /^(bindTexture|activeTexture|bindSampler)/],
  ['programs', /^useProgram/], ['targets', /[fF]ramebuffer|^(drawBuffers|readBuffer|viewport|scissor|clear)/], ['vertex state', /ertexA|^bindBuffer|^vertex/],
  ['uploads', /^(buffer(Sub)?Data|(tex|compressedTex).*Image)/], ['switches', /^(enable|disable|blend|depth|cull|color|stencil|polygon|front|pixelStore|texParameter)/]];
const kindOf = name => (KINDS.find(([, re]) => re.test(name)) || ['other'])[0];

function snapshot(root) {
  const files = new Map(), h = crypto.createHash('sha256');
  (function walk(rel) {
    for (const name of fs.readdirSync(path.join(root, rel)).sort()) {
      const key = rel + name, file = path.join(root, key);
      if (fs.statSync(file).isDirectory()) { walk(key + '/'); continue; }
      const data = fs.readFileSync(file);
      h.update(JSON.stringify([key, data.length])).update(data); files.set('/static/' + key, data);
    }
  })('');
  assert(files.has('/static/js/chase/render.js'), '--web has to be the web folder: ' + root);
  return { files, hash: h.digest('hex').slice(0, 16) };
}

// Edge's debugging socket: process times, the GPU and its driver, and the profiler
async function devtools(profile) {
  const file = path.join(profile, 'DevToolsActivePort');
  for (let i = 0; !fs.existsSync(file) || !fs.readFileSync(file, 'utf8').includes('/'); i++) { assert(i < 300, 'Edge opened no debugging port'); await new Promise(f => setTimeout(f, 50)); }
  const [port, where] = fs.readFileSync(file, 'utf8').trim().split('\n'), ws = new WebSocket(`ws://127.0.0.1:${port}${where}`);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(Error('no debugging socket')); });
  let id = 0; const open = new Map();
  const stop = () => { for (const [, no] of open.values()) no(Error('Edge closed')); open.clear(); };
  ws.onmessage = e => { const m = JSON.parse(e.data), p = open.get(m.id); if (!p) return; open.delete(m.id); m.error ? p[1](Error(m.error.message)) : p[0](m.result); };
  ws.onclose = stop;
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => { open.set(++id, [ok, no]); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  return { send, close: () => ws.close() };
}
// self times under the frame's function, by graphics call or "JavaScript"
function shares(profile) {
  const nodes = new Map(profile.nodes.map(x => [x.id, x])), up = new Map(), ms = {}, byName = {};
  for (const x of profile.nodes) for (const c of x.children || []) up.set(c, x.id);
  const total = { all: 0 };
  profile.samples.forEach((s, i) => {
    let p = s; while (p && nodes.get(p).callFrame.functionName !== 'benchFrame') p = up.get(p);
    if (!p) return;
    const f = nodes.get(s).callFrame, dt = profile.timeDeltas[i + 1] / 1000 || 0, native = !f.url && f.functionName;
    const kind = native ? /^\(/.test(f.functionName) ? f.functionName : kindOf(f.functionName) === 'other' ? 'other built-ins' : 'GL ' + kindOf(f.functionName) : 'JavaScript';
    ms[kind] = (ms[kind] || 0) + dt; total.all += dt;
    const name = f.functionName + (f.url ? ' ' + f.url.split('/').pop() + ':' + (f.lineNumber + 1) : ''); byName[name] = (byName[name] || 0) + dt;
  });
  const order = o => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => [k, v / total.all]));
  return { frameMs: total.all / (4 * COUNTS.cycle), kinds: order(ms), names: order(byName) };
}

// One Edge, one scene after the other, each on a new page.  Only the first page finds no shader ready; the later ones
// take theirs from this Edge's cache.  each(result) hears every scene.
async function session(side, scenes, o, each) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'suswrf-bench-'));
  const page = fs.readFileSync(path.join(__dirname, 'page.js'));
  const conf = { ...COUNTS, width: o.width, height: o.height, profile: o.profile, webgpu: /(^|&)gpu=webgpu(&|$)/.test(side.query) };
  let child, tools, target, timer, done, fail, gone = '';
  const next = () => { const p = new Promise((ok, no) => { done = ok; fail = no; }); p.catch(() => {}); return p; };
  async function asked(what, body) {
    if (what === 'cpu') {
      const t = {};
      for (const p of (await tools.send('SystemInfo.getProcessInfo')).processInfo) t[p.type] = (t[p.type] || 0) + p.cpuTime;
      return t;
    }
    if (what === 'profile/start') {
      const { targetInfos } = await tools.send('Target.getTargets');
      target = (await tools.send('Target.attachToTarget', { targetId: targetInfos.find(t => t.url.includes('/scene?')).targetId, flatten: true })).sessionId;
      await tools.send('Profiler.enable', {}, target); await tools.send('Profiler.setSamplingInterval', { interval: 100 }, target); await tools.send('Profiler.start', {}, target);
      return {};
    }
    if (what === 'profile/stop') return shares((await tools.send('Profiler.stop', {}, target)).profile);
    assert.equal(what, 'result'); done(body); return {};
  }
  const server = http.createServer(async (req, res) => {
    try {
      const p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin'); res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');   // (a 5 us clock)
      const send = (type, body) => { res.setHeader('Content-Type', type); res.end(body); };
      if (p === '/scene') return send('text/html; charset=utf-8', `<!doctype html><meta charset=utf-8><body style="margin:0"><script>window.bench=${JSON.stringify(conf)}</script><script src="/page.js"></script>`);
      if (p === '/page.js') return send('text/javascript', page);
      if (p === '/api/state') return send('application/json', '{"status":"none"}');
      if (p === '/api/c/testdrive') return send('application/json', 'null');
      if (p.startsWith('/bench/') && req.method === 'POST') {
        const parts = []; for await (const c of req) parts.push(c);
        return send('application/json', JSON.stringify(await asked(p.slice(7), JSON.parse(Buffer.concat(parts)))));
      }
      if (side.files.has(p)) return send(p.endsWith('.js') ? 'text/javascript' : p.endsWith('.html') ? 'text/html' : p.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream', side.files.get(p));
      res.writeHead(404); res.end();
    } catch (e) { res.destroy(); fail(e); }
  });
  try {
    await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
    child = spawn(EDGE, ['--headless', '--edge-skip-compat-layer-relaunch', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
      '--disable-component-update', '--disable-background-networking', '--disable-renderer-backgrounding', '--force-device-scale-factor=1', '--remote-debugging-port=0',
      `--window-size=${o.width + 100},${o.height + 200}`, '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: 'ignore' });
    const left = why => { gone = why; fail(Error(why)); };
    next(); child.on('error', e => left(e.message)); child.on('exit', c => left('Edge exited: ' + c));
    tools = await devtools(profile);
    const info = await tools.send('SystemInfo.getInfo'), gpu = info.gpu.devices[0] || {};
    const machine = { gpu: gpu.deviceString, driver: gpu.driverVersion, edge: (await tools.send('Browser.getVersion')).product, cpu: os.cpus()[0].model, os: os.release() };
    for (const scene of scenes) {
      const url = `http://127.0.0.1:${server.address().port}/scene?name=${scene}&td=700` + (['clear', 'fire'].includes(scene) ? '&scene=fire' : '') + (side.query ? '&' + side.query : '');
      const result = next(); let r, tab;
      timer = setTimeout(() => fail(Error('no result in 200 s')), 200000);
      try {
        assert(!gone, gone);
        tab = (await tools.send('Target.createTarget', { url })).targetId;
        r = { ...await result, machine };
      } catch (e) { r = { scene, error: String(e.message || e) }; }
      clearTimeout(timer);
      if (tab && !gone) await tools.send('Target.closeTarget', { targetId: tab }).catch(() => {});
      each({ ...r, first: scene === scenes[0] });
    }
  } catch (e) { for (const scene of scenes) each({ scene, error: String(e.message || e) });
  } finally {
    clearTimeout(timer); tools?.close(); server.close(); server.closeAllConnections();
    if (child?.pid && child.exitCode === null) await new Promise(f => { child.once('exit', f); child.kill(); });
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.error('left behind: ' + profile); }
  }
}

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const good = (d, scene) => d.runs.filter(r => r.scene === scene && !r.error);
const spread = a => `${fmt(Math.min(...a))}-${fmt(Math.max(...a))}`;
function summary(d, scene) {
  const runs = good(d, scene), out = {};
  for (const [k, [, get]] of Object.entries(METRICS)) { const v = runs.map(get); out[k] = v.length && v.every(x => x != null) ? v : null; }
  return out;
}
function print(d) {
  for (const scene of SCENES.filter(s => d.runs.some(r => r.scene === s))) {
    const runs = good(d, scene), s = summary(d, scene), bad = d.runs.filter(r => r.scene === scene && r.error);
    console.log(`\n${scene}: ${runs.length} runs` + (bad.length ? `, ${bad.length} FAILED: ${bad[0].error.split('\n')[0]}` : ''));
    if (!runs.length) continue;
    console.log(`  ${fmt(1000 / median(s.frame))} finished frames a second`);
    for (const [k, [name]] of Object.entries(METRICS)) console.log(`  ${name.padEnd(30)}${s[k] ? fmt(median(s[k])).padStart(8) + ' ms   ' + spread(s[k]) : '   not measured here'}`);
    const kinds = {}; for (const [k, c] of Object.entries(runs[0].calls)) kinds[kindOf(k)] = (kinds[kindOf(k)] || 0) + c;
    console.log('  graphics calls a frame: ' + Object.values(kinds).reduce((a, b) => a + b, 0).toFixed(0) + '  (' + Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, c]) => `${k} ${c.toFixed(1)}`).join(', ') + ')');
    const jumps = runs.filter(r => { const b = r.batches.map(x => x.ms); return Math.max(...b) > 1.25 * Math.min(...b); }).length;
    if (jumps) console.log(`  UNSTEADY: in ${jumps} of ${runs.length} runs the frame time jumped between batches of the same frames`);
    console.log('  the picture is ' + (new Set(runs.map(r => r.pictureHash)).size === 1 ? 'the same in every run' : 'NOT the same in every run'));
  }
}

async function run(o, sides) {
  const tool = sha(fs.readFileSync(path.join(__dirname, 'page.js')), String(session), JSON.stringify(COUNTS));   // (what the numbers depend on)
  for (const s of sides) {
    assert(s.web && s.out, 'run --web DIR --out FILE.json');
    Object.assign(s, snapshot(path.resolve(s.web)));
    s.data = { tool, webHash: s.hash, web: path.resolve(s.web), query: s.query, size: `${o.width}x${o.height}`, counts: COUNTS, machine: null, runs: [] };
    if (fs.existsSync(s.out)) {
      const old = read(s.out);
      for (const k of ['tool', 'webHash', 'query', 'size']) assert.equal(old[k], s.data[k], `${s.out} holds runs with another ${k}: use a new file`);
      s.data = old;
    }
  }
  assert(new Set(sides.map(s => path.resolve(s.out))).size === sides.length, 'each side needs its own --out');
  const group = new Date().toISOString(), done = Math.floor(sides[0].data.runs.length / o.scenes.length); let failed = 0;
  for (let i = done; i < done + o.repeat; i++) {          // (the order turns round every time, over several commands too)
    // (the first scene stays first: its page is the one that finds no shader ready)
    const scenes = i % 2 ? [o.scenes[0], ...o.scenes.slice(1).reverse()] : o.scenes, order = i % 2 ? [...sides].reverse() : sides;
    for (const s of order) await session(s, scenes, o, ({ image, machine, ...r }) => {
      const scene = r.scene;
      r.group = group; r.at = new Date().toISOString();
      if (machine) {
        machine.renderer = r.renderer; s.data.machine ||= machine;
        if (!r.error && JSON.stringify(machine) !== JSON.stringify(s.data.machine)) r.error = 'another GPU, driver or Edge than the runs before';
      }
      if (r.error) failed++;
      if (image) fs.writeFileSync(s.out.replace(/\.json$/, '') + '-' + scene + '.jpg', Buffer.from(image, 'base64'));
      s.data.runs.push(r);
      fs.writeFileSync(s.out, JSON.stringify(s.data, (k, v) => typeof v === 'number' ? +v.toFixed(4) : v) + '\n');
      console.log(path.basename(s.out), scene, r.error ? 'FAILED: ' + r.error : `${fmt(METRICS.frame[1](r))} ms a finished frame, main thread ${fmt(median(r.main))}, GPU ${fmt(METRICS.gpu[1](r))}`);
    });
  }
  for (const s of sides) { console.log(`\n== ${s.out}  web ${s.hash}  ${s.data.size}  ${JSON.stringify(s.data.machine)}`); print(s.data); }
  return failed ? 1 : 0;
}

// A difference is clear only when the two sides' runs do not overlap and the medians lie further apart than the wider
// side's own runs do.
function compare(fa, fb) {
  const a = read(fa), b = read(fb); let code = 0;
  const worse = c => { code = Math.max(code, c); };
  for (const k of ['tool', 'size']) if (a[k] !== b[k]) { console.log(`INCONCLUSIVE: the two were measured with another ${k}`); return 2; }
  for (const k of ['gpu', 'driver', 'edge', 'cpu']) if (a.machine?.[k] !== b.machine?.[k]) { console.log(`INCONCLUSIVE: another ${k}: ${a.machine?.[k]} and ${b.machine?.[k]}`); return 2; }
  const scenes = SCENES.filter(s => [a, b].some(d => d.runs.some(r => r.scene === s)));
  if (!scenes.length) { console.log('INCONCLUSIVE: no runs'); return 2; }
  console.log(`A ${a.webHash} ${a.query || 'default'}: ${a.machine.renderer}\nB ${b.webHash} ${b.query || 'default'}: ${b.machine.renderer}`);
  for (const scene of scenes) {
    const ra = good(a, scene), rb = good(b, scene), failed = [a, b].some(d => d.runs.some(r => r.scene === scene && r.error));
    if (failed || Math.min(ra.length, rb.length) < 5) { console.log(`\n${scene}: INCONCLUSIVE, ${failed ? 'a run failed' : 'fewer than 5 runs of each'}`); worse(2); continue; }
    const groups = r => [...new Set(r.map(x => x.group))].sort().join();
    console.log(`\n${scene}: ${ra.length} and ${rb.length} runs` + (groups(ra) === groups(rb) ? '' : ', NOT TAKEN IN TURNS (use run .. --vs ..): the PC may have changed between them'));
    const sa = summary(a, scene), sb = summary(b, scene);
    for (const [k, [name]] of Object.entries(METRICS)) {
      const x = sa[k], y = sb[k];
      if (!x || !y) { console.log(`  ${name.padEnd(30)} not available on ${!x && !y ? 'either side' : x ? 'B' : 'A'}`); continue; }
      const mx = median(x), my = median(y), width = Math.max(Math.max(...x) - Math.min(...x), Math.max(...y) - Math.min(...y));
      const apart = (Math.min(...x) > Math.max(...y) || Math.min(...y) > Math.max(...x)) && Math.abs(mx - my) > width;
      if (apart) worse(1);
      console.log(`  ${name.padEnd(30)}${fmt(mx).padStart(8)} (${spread(x)}) -> ${fmt(my).padStart(7)} (${spread(y)}) ms  ${apart ? `B ${my < mx ? 'FASTER' : 'SLOWER'}, ${(my / mx).toFixed(2)} x the time` : 'no clear difference'}`);
    }
    const calls = r => Object.values(r[0].calls).reduce((p, c) => p + c, 0);
    console.log(`  graphics calls a frame: ${calls(ra).toFixed(1)} -> ${calls(rb).toFixed(1)}`);
  }
  return code;
}

async function main([cmd, ...args]) {
  const sides = [{ query: '' }], o = { scenes: SCENES, width: 1920, height: 1080, repeat: 5, profile: false }, f = {};
  for (let i = 0; i < args.length; i++) {
    const k = args[i], side = sides[sides.length - 1];
    if (k === '--vs') { sides.push({ query: '' }); continue; }
    const v = args[++i]; assert(v, 'no value for ' + k);
    if (k === '--web' || k === '--out' || k === '--query') side[k.slice(2)] = v;
    else if (k === '--scenes') { o.scenes = v.split(','); assert(o.scenes.every(s => SCENES.includes(s)), 'scenes: ' + SCENES); }
    else if (k === '--size') { [o.width, o.height] = v.split('x').map(Number); assert(o.width > 0 && o.height > 0, '--size 1920x1080'); }
    else if (k === '--repeat') { o.repeat = +v; assert(o.repeat > 0, '--repeat 5'); }
    else if (k === '--profile') o.profile = true;
    else if (k === '--a' || k === '--b') f[k.slice(2)] = v;
    else throw Error('unknown option ' + k);
  }
  if (cmd === 'run') return run(o, sides);
  if (cmd === 'compare' && f.a && f.b) return compare(f.a, f.b);
  throw Error('run --web DIR --out FILE.json [--query Q] [--scenes a,b] [--size 1920x1080] [--repeat 5] [--profile 1] [--vs --web DIR --out FILE.json] | compare --a FILE --b FILE');
}
main(process.argv.slice(2)).then(c => process.exitCode = c).catch(e => { console.error(e.message); process.exitCode = 2; });
