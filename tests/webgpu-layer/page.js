// Runs in Edge: every case on WebGL2 and on the layer, the differences sent back row by row.
import { create } from '/js/gpu/gl2.js';
import { cases, rules, cloud, helpers } from './cases.js';
const post = (u, x) => fetch(u, { method: 'POST', body: x instanceof Blob ? x : JSON.stringify(x) });
const S = await (await fetch('/settings')).json(), ATTR = { antialias: false, preserveDrawingBuffer: true };
const warnings = []; const { warn, error } = console; console.warn = (...a) => { warnings.push(a.join(' ')); warn(...a); }; console.error = (...a) => { warnings.push(a.join(' ')); error(...a); };

async function side(webgpu, f, attr, spoil) {
  const c = document.createElement('canvas'); c.width = c.height = 64; warnings.length = 0;
  const gl = webgpu ? await create(c, { powerPreference: 'high-performance', ...ATTR, ...attr }) : c.getContext('webgl2', { powerPreference: 'high-performance', ...ATTR, ...attr });
  if (!webgpu) for (const e of ['EXT_color_buffer_float', 'EXT_float_blend', 'OES_texture_float_linear']) gl.getExtension(e);
  if (webgpu && spoil) spoil(gl);
  try {
    const r = [await f(gl, helpers(gl))].flat(); if (webgpu) { await gl.device.queue.onSubmittedWorkDone(); await new Promise(r => setTimeout(r, 0)); }
    const e = gl.getError(); if (e || warnings.length) throw new Error(`${webgpu ? 'layer' : 'WebGL2'} error ${e}: ${[...new Set(warnings)].join(' | ').slice(0, 900)}`);
    return r;
  } finally { gl.getExtension('WEBGL_lose_context').loseContext(); }
}
function compare(a, b) {
  if (a.length !== b.length) return { why: 'another number of pictures' };
  let max = 0, pixels = 0, of = 0, sample = ''; const which = new Set();
  for (let i = 0; i < a.length; i++) {
    const x = a[i].data, y = b[i].data, ch = a[i].ch; if (x.length !== y.length) return { why: 'another size' };
    for (const [d, n] of [[x, 'WebGL2'], [y, 'the layer']]) if (!d.some(v => v)) return { why: `picture ${i} of ${n} is empty` };
    for (let p = 0; p < x.length; p += ch) {
      let hit = false; for (let c = 0; c < ch; c++) { const u = x[p + c], v = y[p + c]; if (Object.is(u, v) || u === v) continue; hit = true; const e = Number.isFinite(u) && Number.isFinite(v) ? Math.abs(u - v) : Infinity; if (e > max || !sample) { max = Math.max(max, e); sample = `#${i} at ${p / ch}: ${[...x.slice(p, p + ch)].map(k => +k.toPrecision(7))} | ${[...y.slice(p, p + ch)].map(k => +k.toPrecision(7))}`; } }
      if (hit) { pixels++; which.add(i); }
    }
    of += x.length / ch;
  }
  return { max, pixels, share: pixels / of, of, parts: a.length, which: [...which].join(), sample };
}
async function both(f, attr, spoil) { try { const a = await side(false, f, attr), b = await side(true, f, attr, spoil); return { ...compare(a, b), a, b }; } catch (e) { return { why: String(e.message || e).slice(0, 1200) }; } }
async function shot(name, d, w, h) { const c = new OffscreenCanvas(w, h), g = c.getContext('2d'), im = g.createImageData(w, h); for (let y = 0; y < h; y++) im.data.set(d.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4); for (let i = 3; i < im.data.length; i += 4) im.data[i] = 255; g.putImageData(im, 0, 0); await post(`/shot/${name}.png`, await c.convertToBlob()); }

const problem = e => ({ error: String(e.stack || e) });
try {
  const all = { ...cases, cloud_source: cloud(S.cloud) };
  if (S.three) Object.assign(all, (await import('./three.js')).cases);
  for (const [name, f] of Object.entries(all)) {
    if (S.only && !S.only.includes(name)) continue;
    const t = performance.now(), { a, b, ...r } = await both(f, f.attr);
    if (S.shots && a && f.size !== 0) { const n = a[0].data.length / 4, w = name === 'cloud_source' ? 640 : f.size?.[0] || 0; if (w && a[0].data instanceof Uint8Array) { await shot(name + '-gl', a[0].data, w, n / w); await shot(name + '-gpu', b[0].data, w, n / w); } }
    await post('/row', { name, ...r, ms: Math.round(performance.now() - t) });
  }
  if (!S.only || S.only.includes('rules')) for (const [name, f] of Object.entries(rules)) {
    let ok = true, note = ''; const c = document.createElement('canvas'); c.width = c.height = 64;
    try { const gl = await create(c, ATTR); note = await f(gl, helpers(gl)) || ''; gl.device.destroy(); } catch (e) { ok = false; note = String(e.message || e).slice(0, 500); }
    await post('/row', { rule: true, name, ok, note });
  }
  // the comparison has to see a wrong shade, a wrong place, an empty picture and an error
  const f = cases.uniforms_between_draws, P = {
    a_wrong_shade: [gl => { const u = gl.uniform4f; gl.uniform4f = function (l, r, ...v) { u.call(this, l, r + 1 / 255, ...v); }; }, r => r.pixels > 0 && r.max === 1],
    one_wrong_pixel: [gl => { const r = gl.readPixelsAsync; gl.readPixelsAsync = async function (...a) { await r.apply(this, a); a[6][37] ^= 1; }; }, r => r.pixels === 1],
    nothing_drawn: [gl => { gl.drawArrays = () => { }; }, r => /empty/.test(r.why)],
    an_error: [gl => { gl.drawArrays = function () { this.drawBuffers([this.BACK]); }; }, r => /error/.test(r.why)],
  };
  if (!S.only) for (const [name, [spoil, seen]] of Object.entries(P)) { const { a, b, ...r } = await both(f, undefined, spoil); await post('/row', { planted: true, name, ok: !!seen(r), note: r.why ? r.why.slice(0, 120) : `max ${r.max}, ${r.pixels} pixels` }); }
  await post('/end', {});
} catch (e) { await post('/end', problem(e)); }
