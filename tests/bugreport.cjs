'use strict';
// The bug report (web/js/chase/bugreport.js): nothing personal can reach the file.  node tests/bugreport.cjs [web folder]
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert');
const WEB = path.resolve(process.argv[2] || path.join(__dirname, '..', 'web')), B = require(path.join(WEB, 'js/chase/bugreport.js')), T = B._test;
let n = 0; const test = (name, f) => { f(); n++; console.log('PASS', name); };

const SECRET = { name: 'Zebulon Quartz', chat: 'meet me at the old barn', ip: '192.168.77.231', ip6: 'fe80::1c2d:77ff:fe31:9a02', token: 'tok_9f3ab77c21e0d4', code: 'XKQ-7731', user: 'marguerite',
  path: 'C:\\Users\\marguerite\\Documents\\storm.npz', posix: '/home/marguerite/runs', url: 'http://192.168.77.231:8830/chase?join=XKQ-7731', host: 'quartz-pc.tail1234.ts.net', run: '20261219-Zebulon' };
const all = Object.values(SECRET), PARTS = ['zebulon', 'quartz', 'barn', 'meet', '192', '77.231', 'fe80', '9a02', 'tok_', '9f3ab', 'xkq', '7731', 'marguerite', 'documents', 'npz', 'users', '8830', 'tail1234', '20261219'];
const clean = (text, what) => { const t = text.toLowerCase(); for (const p of PARTS) assert(!t.includes(p), `${what}: "${p}" is in the file`); };
const known = new Set(['chase/game.js', 'chase/bugreport.js']);
const gl = r => ({ RENDERER: 1, MAX_TEXTURE_IMAGE_UNITS: 2, MAX_TEXTURE_SIZE: 3, MAX_DRAW_BUFFERS: 4, getExtension: k => (k === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 9 } : {}),
  getParameter: k => (k === 9 ? r : 16), isContextLost: () => false, getError: () => 0 });
const CARD = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Ti (0x00002782) Direct3D11 vs_5_0 ps_5_0, D3D11)';
const src = o => ({ now: Date.UTC(2026, 11, 25, 20, 5), ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0', dpr: 1.25, host: true, view: { width: 1920, height: 1080 }, gl: gl(CARD),
  vis0: { density: 0.5, temporal: 'balanced', temporalDiag: false, mmSite: 'nearest', base: 'plain' }, options: { temporal: ['off', 'balanced'], base: ['plain', 'sat'] },
  st: { started: true, fps: 60, run: { model_ms: Date.UTC(2026, 11, 19, 21, 0), t: 3600, status: 'running' }, vis: { density: 0.8, temporal: 'off', temporalDiag: false, mmSite: 'KTLX', base: 'sat' } }, render: null, ...o });

test('what is wanted is in the file', () => {
  const h = T.html(T.facts(src()), 'data:image/png;base64,AAAA');
  for (const w of [B.VERSION, 'RTX 4070 Ti', '2026-12-19 21:00 UTC', '0.8  (changed)', 'off  (changed)', 'Edge 143 on Windows', 'data:image/png;base64,AAAA']) assert(h.includes(w), 'missing: ' + w);
  assert(!h.includes('KTLX'));
});
test('a name, chat, addresses, a token, a code and folders planted in everything it reads', () => {
  T.errs.length = 0;
  for (const s of all) {
    T.note('error', `Error: ${s}`, T.place(`at f (${s}/static/js/chase/game.js?join=${SECRET.code}:120:8)`, known));
    T.note('promise', `Could not join: ${s} (${s}) "${s}" <${s}> at ${s}:12:3`, T.place(`${s}:5:5`, known));
    T.note('warning', s, T.place(`http://${s}/static/js/${s}.js:1:1`, known));
  }
  const st = { name: SECRET.name, started: true, spec: { name: SECRET.name }, msg: SECRET.chat, fps: SECRET.ip, glLost: SECRET.name, kind: SECRET.user,
    run: { run_id: SECRET.run, status: SECRET.name, model_ms: SECRET.path, t: SECRET.token, error: SECRET.path, settings: SECRET }, vis: { density: SECRET.name, temporal: SECRET.token, temporalDiag: SECRET.ip, mmSite: SECRET.name, base: SECRET.path, [SECRET.name]: 1 } };
  for (const s of all) {
    const f = T.facts(src({ st, ua: s, dpr: s, host: s, view: { width: s, height: s }, gl: gl('NVIDIA ' + s + ' C:\\Users\\marguerite'), token: s, Net: SECRET,
      render: { gpuMs: () => s, temporalStats: () => ({ active: s, reason: 'temporal: ' + s, lw: s, lh: s, ...SECRET }), startLog: () => ({ ready: s, [s]: 5 }) } }));
    clean(T.html(f, 'data:image/png;base64,AAAA'), s); clean(T.html(f, `data:image/png;base64,AAAA" alt="${s}`), 'picture ' + s);
  }
  clean(T.fileName(Date.UTC(2026, 11, 25)).replace('20261225', ''), 'file name');
  assert(T.errs.length > 0 && T.errs.length <= 20); T.errs.length = 0;
});
test('a useful error stays useful', () => {
  assert.equal(T.words("TypeError: Cannot read properties of undefined (reading 'zebulon')"), 'typeerror: cannot read properties of undefined reading …');
  assert.equal(T.place('at x (http://10.0.0.5:8830/static/js/chase/game.js:120:8)', known), 'chase/game.js:120:8');
  assert.equal(T.place('at x (http://10.0.0.5:8830/static/js/chase/other.js:1:8)', known), null);
});
test('an outside graphics name with a folder or markup is not told', () => {
  assert.equal(T.card(CARD), CARD); assert.equal(T.card('ANGLE (Intel, Intel(R) UHD Graphics 770 (0x00004680) Direct3D11 vs_5_0 ps_5_0, D3D11)').slice(0, 5), 'ANGLE');
  assert.equal(T.card('NVIDIA <img src=x>'), 'not told'); assert.equal(T.card(SECRET.path), 'not told'); assert.equal(T.card(SECRET.name), 'not told');
});
test('a Mac\'s graphics name is told; a folder or an address behind it is not', () => {
  const mac = 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)';
  assert.equal(T.card(mac), mac);
  for (const s of ['C:\\Users\\marguerite', '/Users/marguerite/x', 'http://10.0.0.5:8830', 'a: b']) assert.equal(T.card(`ANGLE (Apple, ANGLE Metal Renderer: Apple M2 ${s})`), 'not told', s);
});
test('how the last frame was drawn is in the file, as numbers only', () => {
  const d = { w: 2160, h: 1085, scale: 0.625, timer: true, timerMs: 122.214, frameMs: 40.2, nests: 3, drops: 9000, tornadoKm: 4.84 };
  const h = T.html(T.facts(src({ render: { drawn: () => d } })), null);
  for (const w of ['2160 x 1085', '0.625', '122.21 ms', '40.2 ms', '9000', '4.8 km']) assert(h.includes(w), 'missing: ' + w);
  for (const s of all) clean(T.html(T.facts(src({ view: {}, render: { drawn: () => Object.fromEntries(Object.keys(d).map(k => [k, s])) } })), null), s);
});
test('everything written is escaped; the file runs and loads nothing', () => {
  const h = T.html([['<script>a</script>', [['"><img src=x onerror=1>', "'`&"]]]], 'data:text/html;base64,AAAA');
  assert(!/<script|<img|onerror=1>/.test(h)); assert(h.includes("default-src 'none'")); assert(h.includes('No picture'));
  const real = T.html(T.facts(src()), null); assert(!/https?:|<script|<link|url\(/i.test(real));
});
test('no upload: the module has no way to the network, and reads neither the HUD, the chat nor Net', () => {
  const s = fs.readFileSync(path.join(WEB, 'js/chase/bugreport.js'), 'utf8').replace(/\/\/.*$/gm, '');
  for (const w of ['fetch(', 'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'EventSource', 'RTCPeer', 'localStorage', 'sessionStorage', 'cookie', "'hud'", 'Net.', 'innerHTML', 'location.']) assert(!s.includes(w), w);
});
test('the version is the change log\'s', () => {
  const c = path.join(WEB, '..', 'CHANGELOG.md');
  if (!fs.existsSync(c)) return console.log('  (no CHANGELOG.md beside this web folder: not checked)');
  assert.equal(fs.readFileSync(c, 'utf8').match(/^# (\d+(?:\.\d+)+)/m)[1], B.VERSION);
});
console.log(`bugreport: ${n} passed`);
