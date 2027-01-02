// Thin cloud and dust with debris flying through it, in the temporal clouds' resolve (chase/cloudtemporal.js) as shipped, in a
// headless browser (software GL): where a piece has just been, the cloud round it goes on, and the sky does not shine through.
//   node tests/debris_clouds.cjs [--browser path] [--src a cloudtemporal.js]
'use strict';
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), os = require('os'), { spawnSync } = require('child_process');
const A = process.argv.slice(2), arg = (k, d) => A.includes(k) ? A[A.indexOf(k) + 1] : d;
const exe = arg('--browser', ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(f => fs.existsSync(f)));
if (!exe) { console.log('SKIP debris clouds: no browser'); process.exit(0); }
const code = f => fs.readFileSync(f, 'utf8'), W = path.join(__dirname, '../web/js/chase');

function page() {
  const N = 48, out = {};
  const gl = document.createElement('canvas').getContext('webgl2');
  gl.getExtension('EXT_color_buffer_float');
  const ctx = CloudTemporal.create(gl);
  if (!ctx || ctx.supported === false) throw Error('unsupported: ' + (ctx && ctx.reason));
  // a camera at the origin looking along +y, 60 degrees wide: rd for ndc (x, y) is (x t, 1, y t); clip w = y
  const t = Math.tan(Math.PI / 6), n = 0.01, f = 100, a = (f + n) / (f - n), b = -2 * f * n / (f - n);
  const VP = (ex) => [1 / t, 0, 0, 0, 0, 0, a, 1, 0, 1 / t, 0, 0, -ex / t, 0, b, 0];
  const inv = (ex) => [t, 0, 0, 0, 0, 0, t, 0, ex / b, 0, 0, 1 / b, -a * ex / b, 1, 0, -a / b];
  const tex = (ifmt, w, h) => { const x = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, x); gl.texStorage2D(gl.TEXTURE_2D, 1, ifmt, w, h);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST); return x; };
  const gb = tex(gl.RGBA16F, N, N);
  let seed = 7; const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let q = Math.imul(seed ^ seed >>> 15, 1 | seed); q = q + Math.imul(q ^ q >>> 7, 61 | q) ^ q; return ((q ^ q >>> 14) >>> 0) / 4294967296; };
  // A wisp that hides `op` on average and a share `hit` of the rays meet, behind and around pieces of
  // debris (`cover` of the picture, size x size pixels) that stand somewhere else every frame: what the sky's pixels show of it
  function run({ op, hit, cover, size = 2, near = false, frames = 90, from = 40, mode = 'balanced' }) {
    const P = CloudTemporal.PRESETS[mode], [lw, lh] = CloudTemporal.lowSize(N, N, P.scale), T0 = 0.5, PD = near ? 0.45 : 0.55;
    ctx.release(); ctx.frameTargets(N, N, lw, lh); ctx.invalidate();
    const c = new Float32Array(lw * lh * 4), d = new Float32Array(lw * lh * 4), g = new Float32Array(N * N * 4), px = new Float32Array(N * N * 4);
    let s = 0, s2 = 0, k = 0, holes = 0;
    for (let i = 0; i < frames; i++) {
      g.fill(0);
      for (let q = Math.round(cover * N * N / size / size); q > 0; q--) {
        const x = Math.floor(rnd() * N), y = Math.floor(rnd() * N);
        for (let b = 0; b < size; b++) for (let a = 0; a < size; a++) if (x + a < N && y + b < N) g[4 * ((y + b) * N + x + a)] = PD;
      }
      const J = CloudTemporal.jitter(i, P.phases);
      for (let v = 0; v < lh; v++) for (let u = 0; u < lw; u++) {
        const q = v * lw + u, X = Math.min(N - 1, Math.max(0, Math.floor((u + 0.5 + J[0]) / lw * N))), Y = Math.min(N - 1, Math.max(0, Math.floor((v + 0.5 + J[1]) / lh * N)));
        const pd = g[4 * (Y * N + X)], o = rnd() < hit && !(pd && near) ? op / hit : 0;      // (a piece before the wisp: its ray ends there)
        c.set([o * 0.2, o * 0.2, o * 0.2, 1 - o], 4 * q); d.set([o ? T0 : 1e4, o ? T0 : 1e4, 0.3, pd || 1e4], 4 * q);
      }
      gl.bindTexture(gl.TEXTURE_2D, gb); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, N, N, gl.RGBA, gl.FLOAT, g);
      // (as render.js cloudLoSource packs them: two half floats to a word)
      const lo = new Float16Array(8 * lw * lh);
      for (let q = 0; q < lw * lh; q++) { lo.set(c.subarray(4 * q, 4 * q + 4), 8 * q); lo.set(d.subarray(4 * q, 4 * q + 4), 8 * q + 4); }
      gl.bindTexture(gl.TEXTURE_2D, ctx.loTex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, lw, lh, gl.RGBA_INTEGER, gl.UNSIGNED_INT, new Uint32Array(lo.buffer));
      ctx.resolve({ gbDist: gb, prevVP: VP(0), invVP: inv(0), eye: [0, 0, 0], prevEye: [0, 0, 0], W: N, H: N, lw, lh, jitter: J, plan: { ...P, reset: i === 0 }, motion: null });
      gl.readPixels(0, 0, N, N, gl.RGBA, gl.FLOAT, px);
      if (i >= from) for (let y = 8; y < N - 8; y++) for (let x = 8; x < N - 8; x++) {
        const q = 4 * (y * N + x); if (g[q]) continue;
        const o = (1 - px[q + 3]) / op; s += o; s2 += o * o; k++; if (o < 0.4) holes++;
      }
    }
    const m = s / k;
    return { share: +m.toFixed(3), rough: +Math.sqrt(Math.max(s2 / k - m * m, 0)).toFixed(3), holes: +(holes / k).toFixed(4) };
  }
  for (const [name, o] of Object.entries({ clear: { cover: 0 }, few: { cover: 0.05 }, many: { cover: 0.2 }, big: { cover: 0.2, size: 4 }, before: { cover: 0.2, near: true } })) {
    out[name] = run({ op: 0.3, hit: 0.5, ...o });
    out[name + 'Faint'] = run({ op: 0.1, hit: 0.25, ...o });
    out[name + 'Thick'] = run({ op: 0.9, hit: 1, ...o });
  }
  out.err = gl.getError();
  return out;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'debcl-'));
try {
  const html = `<!doctype html><body><script>${code(path.join(W, 'cloudmotion.js'))}</script><script>${code(arg('--src', path.join(W, 'cloudtemporal.js')))}</script>
<script>let r; try { r = (${page})(); } catch (e) { r = { error: String(e && e.stack || e) }; } document.body.innerHTML = '<pre>@@' + JSON.stringify(r).replace(/</g, ' ') + '@@</pre>';</script>`;
  fs.writeFileSync(path.join(dir, 'p.html'), html);
  const p = spawnSync(exe, ['--headless=new', '--no-first-run', '--use-mock-keychain', '--password-store=basic', '--user-data-dir=' + path.join(dir, 'u'),
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--dump-dom', 'file://' + path.join(dir, 'p.html')], { encoding: 'utf8', timeout: 110000, maxBuffer: 1 << 26 });
  const m = /@@(.*?)@@<\/pre>/.exec(p.stdout || '');
  assert(m, 'the page gave nothing: ' + String(p.error || p.stderr).slice(-400));
  const r = JSON.parse(m[1].replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
  console.log(JSON.stringify(r));
  assert(!r.error && r.err === 0, r.error || 'a GL error');
  for (const k of ['clear', 'few', 'many', 'big', 'before']) for (const w of ['', 'Faint', 'Thick']) {
    const v = r[k + w], base = r['clear' + w];
    assert(v.share > 0.85 && v.share < 1.2, `${k + w}: shown at ${v.share} of its strength`);
    assert(v.holes < 0.01, `${k + w}: the sky shines through ${(100 * v.holes).toFixed(1)} % of it`);
    assert(v.rough < base.rough + 0.12, `${k + w}: blotched, ${v.rough} against ${base.rough} without debris`);
  }
  console.log('PASS debris leaves no holes in thin cloud');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
