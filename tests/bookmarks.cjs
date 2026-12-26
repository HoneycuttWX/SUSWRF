// Replay bookmarks in the page (replay.js): stops and stepping, clustering, the flash store, labels, keys, polling.
// node tests/bookmarks.cjs
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync(path.resolve(__dirname, '../web/js/chase/replay.js'), 'utf8');
const tick = () => new Promise(r => setImmediate(r));
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('PASS ' + name); } catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + (e.stack || e)); }
}
// a small DOM: enough for the bar (its innerHTML is only searched for ids)
function page({ rp, events = [], store = {}, status = 200, width = 416 }) {
  const els = new Map(), P = { now: 10000, posts: [], gets: [], said: [], cuts: [], rp, status, store, width };
  const make = tag => {
    const e = { tagName: tag.toUpperCase(), style: {}, dataset: {}, kids: [], ls: {}, attrs: {}, textContent: '', offsetHeight: 20,
      classes: new Set(), appendChild(c) { this.kids.push(c); if (c.id) els.set(c.id, c); }, setAttribute(k, v) { this.attrs[k] = v; },
      addEventListener(k, f) { (this.ls[k] = this.ls[k] || []).push(f); }, insertAdjacentHTML() {}, blur() {},
      getBoundingClientRect: () => ({ left: 100, top: 500, width: 12 }), get offsetWidth() { return this.id === 'rpSeek' ? P.width : 80; } };
    e.classList = { toggle: (c, on) => (on ? e.classes.add(c) : e.classes.delete(c)) };
    let text = '';
    Object.defineProperty(e, 'textContent', { get: () => text, set: v => { text = String(v); e.kids = []; } });
    Object.defineProperty(e, 'innerHTML', { set(v) { for (const m of v.matchAll(/<(\w+) id="(\w+)"/g)) { const k = make(m[1]); k.id = m[2]; els.set(k.id, k); } } });
    return e;
  };
  const win = {};
  const ctx = { console, Math, JSON, Date, Number, Object, Array, Set, Map, String, performance: { now: () => P.now }, innerWidth: 1280,
    setTimeout: f => { P.timer = f; return 1; }, clearTimeout() {}, setInterval() {}, requestAnimationFrame() {},
    addEventListener(k, f) { (win[k] = win[k] || []).push(f); }, PowerFlash: { onBorn: null },
    localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } },
    document: { readyState: 'complete', body: make('body'), head: make('head'), createElement: make, getElementById: k => els.get(k) || null,
      querySelector: q => (q === 'kbd.wait' && P.binding ? {} : null), addEventListener() {} },
    fetch: async (u, o) => {
      if (o && o.method === 'POST') {
        const b = JSON.parse(o.body); P.posts.push(b);
        if (P.hold) await new Promise(r => { P.release = r; });
        if (P.status !== 200) return { ok: false, status: P.status, text: async () => 'no' };
        if (b.seek !== undefined) P.rp.t = Math.max(P.rp.t0, Math.min(P.rp.t1, b.seek));
        return { ok: true, status: 200, json: async () => ({ ...P.rp }) };
      }
      P.gets.push(u);
      return { ok: true, status: 200, json: async () => (u.includes('marks=1') ? { id: P.rp.id, v: P.rp.marks, events } : P.rp && { ...P.rp }) };
    } };
  ctx.window = ctx;
  vm.runInNewContext('const Chase = { st: { units: "mph" }, say: m => __said.push(m), camCut: r => __cuts.push(r) };\n' + src + '\nwindow.CR = ChaseReplay;',
    Object.assign(ctx, { __said: P.said, __cuts: P.cuts }), { filename: 'replay.js' });
  P.key = (code, o) => { const e = { code, target: { tagName: 'BODY' }, hit: false, preventDefault() { this.hit = true; }, stopPropagation() {}, ...o }; win.keydown.forEach(f => f(e)); return e.hit; };
  return Object.assign(P, { ctx, els, win, CR: ctx.CR, settle: async () => { for (let i = 0; i < 12; i++) await tick(); } });
}
const RP = o => ({ id: 'run1', t: 0, t0: 0, t1: 1000, speed: 1, paused: true, loop: false, start_ms: 0, marks: 1, ...o });
const ev = (k, t, o) => ({ k, t, n: 1, id: 1, ef: 2, wind: 50, ...o });
const T = page({ rp: null }).CR._t;
const same = (a, b) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), b);

(async () => {
  await test('stops: lead-in, clamped to the start, shared landings joined', () => {
    const S = T.stops([ev('end', 300), ev('down', 100), ev('peak', 100.2), ev('down', 2), ev('peak', 4)], 0, 1000);
    same(S.map(s => [s.land, s.evs.length]), [[0, 2], [95, 2], [295, 1]]);
    same(T.stops([], 0, 10), []);
    assert.strictEqual(T.stops([ev('end', 1000)], 0, 1000)[0].land, 995);
  });
  await test('next / previous reach every stop once, both ways, and end', () => {
    const S = T.stops([2, 50, 53, 54, 300, 999].map(t => ev('down', t)), 0, 1000), seen = [];
    let t = 0, s;
    while ((s = T.nextStop(S, t)) && seen.length < 20) { seen.push(s.land); t = s.land; }
    same(seen, [45, 48, 49, 295, 994]);
    let cur = S[S.length - 1]; seen.length = 0;
    while ((s = T.prevStop(S, t, cur)) && seen.length < 20) { seen.push(s.land); t = s.land; cur = s; }
    same(seen, [295, 49, 48, 45, 0]);
    assert.strictEqual(T.prevStop(S, 60, null).t, 54);       // played past it: back to it
  });
  await test('cluster: the strongest kept, nothing lost, markers apart', () => {
    const evs = [];
    for (let i = 0; i < 600; i++) evs.push(i % 3 ? { k: 'flash', t: i * 1.6, I: (i % 7) / 7 } : ev(i % 2 ? 'down' : 'peak', i * 1.6, { ef: i % 6 }));
    const C = T.cluster(evs, 0, 1000, 400);
    assert.strictEqual(C.reduce((n, m) => n + 1 + m.more.length, 0), 600);
    for (let i = 1; i < C.length; i++) assert(C[i].x - C[i - 1].x >= 12);
    const D = T.cluster([{ k: 'flash', t: 500, I: 1 }, ev('end', 501), ev('peak', 502)], 0, 1000, 400);
    same(D.map(m => [m.e.k, m.more.map(e => e.k)]), [['peak', ['flash', 'end']]]);
  });
  await test('flashes: joined within 20 s, at most 200, the weakest dropped', () => {
    const l = [];
    assert(T.addFlash(l, 100, 0.4) && !T.addFlash(l, 110, 0.3) && T.addFlash(l, 90, 0.9));
    same(l, [[100, 0.9]]);
    for (let i = 0; i < 400; i++) T.addFlash(l, 200 + i * 30, 0.5 + (i % 10) / 20);
    assert.strictEqual(l.length, 200);
    assert(l.every((f, i) => !i || f[0] > l[i - 1][0]) && l.some(f => f[0] === 100));
  });
  await test('the list is fetched once, and only when the server has it', async () => {
    const P = page({ rp: RP({ marks: 0 }), events: [ev('down', 100)] });
    await P.settle();
    assert(!P.gets.some(u => u.includes('marks')) && P.els.get('rpNext').disabled);
    P.rp.marks = 1;
    for (let i = 0; i < 4; i++) { P.now += 6000; await P.CR.poll(); await P.settle(); }
    assert.strictEqual(P.gets.filter(u => u.includes('marks')).length, 1);
    assert.strictEqual(P.els.get('rpMarks').kids.length, 1);
    assert(!P.els.get('rpNext').disabled);
  });
  await test('keys and clicks seek (with the cloud cut), quick presses included', async () => {
    const P = page({ rp: RP({ t: 20 }), events: [ev('down', 100), ev('peak', 200), ev('end', 300)] });
    await P.settle();
    assert(P.key('Delete')); assert(P.key('Delete')); assert(P.key('Delete'));       // before any answer
    await P.settle();
    same(P.posts.map(p => p.seek), [95, 195, 295]);
    assert.strictEqual(P.cuts.filter(c => c === 'replay seek').length, 3);
    P.key('Delete'); await P.settle();
    assert.strictEqual(P.posts.length, 3); assert.strictEqual(P.said.pop(), 'No later bookmark');
    P.rp.t = 297; await P.CR.poll();
    P.key('Insert'); await P.settle(); assert.strictEqual(P.posts.pop().seek, 195);     // not the same one again
    P.now += 60000; P.rp.t = 240; await P.CR.poll();
    P.key('Insert'); await P.settle(); assert.strictEqual(P.posts.pop().seek, 195);     // long past it: back to it
    P.els.get('rpMarks').kids[0].onclick(); await P.settle(); assert.strictEqual(P.posts.pop().seek, 95);
  });
  await test('fast playback: previous does not stick on the event just jumped to', async () => {
    const P = page({ rp: RP({ t: 500, speed: 16, paused: false }), events: [ev('down', 100), ev('peak', 200)] });
    await P.settle();
    P.key('Insert'); await P.settle(); assert.strictEqual(P.posts.pop().seek, 195);
    P.now += 1000; P.rp.t = 211; await P.CR.poll();
    P.key('Insert'); await P.settle(); assert.strictEqual(P.posts.pop().seek, 95);
  });
  await test('an answer to a poll sent before a jump is dropped', async () => {
    const P = page({ rp: RP({ t: 20 }), events: [ev('down', 100), ev('peak', 200)] });
    await P.settle();
    const q = P.CR.poll();
    P.key('Delete'); await q; await P.settle();
    assert.strictEqual(P.CR.st.rp.t, 95);
    P.key('Delete'); await P.settle(); assert.strictEqual(P.posts.pop().seek, 195);
  });
  await test('keys stay out of typing, clipboard, other bindings and the Controls page', async () => {
    const P = page({ rp: RP(), events: [ev('down', 100)], store: { 'chase.keys': '{"KeyW":"Delete"}' } });
    await P.settle();
    assert(!P.key('Delete'));                                           // bound to the throttle
    P.store['chase.keys'] = '{}';
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) assert(!P.key('Delete', { target: { tagName } }));
    assert(!P.key('Delete', { target: { tagName: 'DIV', isContentEditable: true } }));
    assert(!P.key('Insert', { ctrlKey: true }) && !P.key('Delete', { shiftKey: true }));
    for (const k of ['KeyW', 'ArrowUp', 'Space', 'BracketLeft', 'Comma']) assert(!P.key(k));
    P.binding = true; assert(!P.key('Delete') && !P.key('End')); P.binding = false;
    await P.settle(); same(P.posts, []);
    assert(P.key('End')); P.key('Delete', { repeat: true }); await P.settle(); same(P.posts, [{ paused: false }]);
  });
  await test('a guest is told no, and nothing moves', async () => {
    const P = page({ rp: RP({ t: 20 }), events: [ev('down', 100)], status: 403 });
    await P.settle(); P.key('Delete'); await P.settle();
    assert.strictEqual(P.CR.st.rp.t, 20); assert.strictEqual(P.CR.st.aim, null); assert.strictEqual(P.CR.st.cur, null);
    assert.strictEqual(P.said.pop(), 'Only the host PC controls the replay'); same(P.cuts, []);
  });
  await test('flashes seen are kept for their recording; paused, fast or just after a seek they are not', async () => {
    const P = page({ rp: RP({ t: 500, paused: false }), events: [] });
    await P.settle();
    const born = I => P.ctx.PowerFlash.onBorn([{ I }]), n = () => P.CR.st.fl.length;
    born(0.5); assert.strictEqual(n(), 1);
    P.rp.t = 600; P.rp.paused = true; await P.CR.poll(); P.now += 5000; born(1); assert.strictEqual(n(), 1);
    P.rp.paused = false; P.rp.speed = 60; await P.CR.poll(); born(1); assert.strictEqual(n(), 1);
    P.rp.speed = 1; await P.CR.control({ seek: 700 }); born(1); assert.strictEqual(n(), 1);
    P.now += 3500; born(1); assert.strictEqual(n(), 2);
    P.timer();
    const Q = page({ rp: RP(), store: P.store }); await Q.settle(); assert.strictEqual(Q.CR.st.fl.length, 2);
    const R = page({ rp: RP({ id: 'run2' }), store: P.store }); await R.settle(); assert.strictEqual(R.CR.st.fl.length, 0);
    const B = page({ rp: RP(), store: { 'chase.rpFlashes': '{"run1":{"f":[[1],["x",2],null,[5,0.5]]}}' } }); await B.settle(); same(B.CR.st.fl, [[5, 0.5]]);
  });
  await test('labels: missing values, units, hostile text only as text', async () => {
    assert.strictEqual(T.evLabel(ev('peak', 1, { ef: 3, wind: 65 })), 'Tornado 1 peak · EF3 · 145 mph');
    assert.strictEqual(T.evLabel({ k: 'down', t: 1, n: 2, ef: null, wind: null }), 'Tornado 2 touchdown');
    assert(!T.evLabel({ k: 'peak', t: 1, n: '<b>', ef: '<img>', wind: '<i>' }).includes('<'));
    assert(!/innerHTML/.test(src.replace(/bar\.innerHTML = `[^$]*?`;/, '')), 'innerHTML with data');
  });
  console.log(`bookmarks: ${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
})();
