// The WebGPU layer against WebGL2, in headless Edge:  node tests/webgpu-layer/run.cjs [--only name,name] [--three] [--json FILE] [--shots DIR]
// Every case runs on both and its numbers are compared; no difference is forgiven here, and each is reported.  A case that
// errs or gives an empty picture is INCONCLUSIVE.  --three adds a three.js r170 scene, from the address the game's page loads it from.
// Exit code: 1 when a case is INCONCLUSIVE, a rule fails or a planted fault is missed; differences alone are 0 and are to be read.
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http'), { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../..'), web = path.join(root, 'web'), EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const arg = k => { const i = process.argv.indexOf(k); return i < 0 ? null : process.argv[i + 1] || ''; };
const gpu = path.resolve(arg('--gpu') || path.join(web, 'js/gpu'));     // (--gpu DIR: another copy of the layer, such as one before a change)
const THREE = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';

function cloudSource() {
  const T = require('../_tlib.cjs'), CM = T.loadModule('cloudmotion.js', 'CloudMotion').mod, CT = T.loadModule('cloudtemporal.js', 'CloudTemporal').mod;
  const src = T.loadRender(root, ['cloudSource'], { CloudMotion: CM, CloudTemporal: CT }).fns.cloudSource();
  return { fs: src, vs: '#version 300 es\n  out vec2 ndc;\n  void main() {\n    vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;\n    ndc = p; gl_Position = vec4(p, 0.0, 1.0);\n  }' };
}
const settings = { only: arg('--only')?.split(',') || null, three: process.argv.includes('--three'), shots: !!arg('--shots'), cloud: cloudSource() };
const page = `<!doctype html><script type="importmap">${JSON.stringify({ imports: { three: THREE } })}</script><script type="module" src="/t/page.js"></script>`;
const TYPES = { '.js': 'text/javascript', '.wasm': 'application/wasm' };
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gl2-layer-')), t0 = Date.now(), rows = [];
let child, finished = false;
function end(code) { finished = true; server.close(); child?.kill(); if (arg('--json')) fs.writeFileSync(arg('--json'), JSON.stringify(rows, null, 1)); console.log(`${((Date.now() - t0) / 1000).toFixed(1)} s`); setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch { } process.exit(code); }, 600); }
function report(all) {
  let bad = 0, exact = 0, differ = 0;
  for (const r of rows) {
    if (r.rule) { if (!r.ok) bad++; console.log(`${r.ok ? 'HOLDS       ' : 'BROKEN      '} ${r.name}${r.note ? '  ' + r.note : ''}`); }
    else if (r.planted) { if (!r.ok) bad++; console.log(`${r.ok ? 'CAUGHT      ' : 'MISSED      '} ${r.name}  ${r.note}`); }
    else if (r.why) { bad++; console.log(`INCONCLUSIVE ${r.name}  ${r.why}`); }
    else { r.pixels ? differ++ : exact++; console.log(`${r.pixels ? 'DIFFERS     ' : 'SAME        '} ${r.name}  max ${+r.max.toPrecision(4)}  ${(100 * r.share).toFixed(3)} % of ${r.of} pixels${r.parts > 1 ? `, in ${r.parts} pictures${r.pixels ? ' (' + r.which + ')' : ''}` : ''}${r.pixels ? `  values ${r.sample}` : ''}`); }
  }
  if (!all) { bad++; console.log('INCONCLUSIVE the run did not end'); }
  console.log(`${exact} the same, ${differ} differ, ${bad} problems`); end(bad ? 1 : 0);
}
const server = http.createServer((q, w) => {
  const u = new URL(q.url, 'http://x').pathname;
  if (q.method === 'POST') {
    const b = []; q.on('data', x => b.push(x)); q.on('end', () => {
      w.end(); const body = Buffer.concat(b);
      if (u === '/row') { rows.push(JSON.parse(body)); if (process.argv.includes('-v')) console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}]`, rows.at(-1).name); }
      else if (u.startsWith('/shot/')) { fs.mkdirSync(arg('--shots'), { recursive: true }); fs.writeFileSync(path.join(arg('--shots'), path.basename(u)), body); }
      else if (u === '/end' && !finished) { const e = JSON.parse(body); if (e.error) console.log('PAGE', e.error); report(!e.error); }
    }); return;
  }
  if (u === '/') { w.setHeader('content-type', 'text/html'); return w.end(page); }
  if (u === '/settings') return w.end(JSON.stringify(settings));
  const dir = u.startsWith('/t/') ? __dirname : u.startsWith('/js/gpu/') ? gpu : web, f = path.join(dir, u.replace(/^\/(t|js\/gpu)\//, '/'));
  if (!f.startsWith(dir) || !fs.existsSync(f)) { w.statusCode = 404; return w.end(); }
  w.setHeader('content-type', TYPES[path.extname(f)] || 'application/octet-stream'); w.end(fs.readFileSync(f));
}).listen(0, '127.0.0.1', () => {
  child = spawn(EDGE, ['--headless=new', '--no-first-run', '--force_high_performance_gpu', '--user-data-dir=' + profile, `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' });
});
setTimeout(() => { if (!finished) report(false); }, 240000).unref();
