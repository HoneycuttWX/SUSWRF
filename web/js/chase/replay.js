'use strict';
// Chase replays (arhtmodelviewer/chaserec.py): a run recorded for chase mode, played back with no model running.
// While one is loaded (the main page's Chase tab, or the list here) this bar shows the replay's clock and lets the
// host pause, seek and change its speed; the storm, the tornado, the air at the car and the minimap all follow it,
// while the car itself always drives in real time.
// Keys: End play / pause, PgUp faster, PgDn slower, Home back 1 minute (Shift+Home: forward 1 minute), Insert / Delete
// the previous / next bookmark.  A key the player has given a driving action (Controls) stays that action's.
// 3.4.9: bookmarks over the seek bar: the tornadoes' touchdowns, peaks and ends (read by the server from the recording,
// /api/replay?marks=1) and the power flashes.  A recording holds no power flashes: powerflash.js makes them up by chance
// as the page draws, so only those this page showed are marked, kept in this browser for each recording.
const ChaseReplay = (() => {
  const $ = id => document.getElementById(id);
  const SPEEDS = [0.1, 0.25, 0.5, 1, 2, 4, 8, 16, 32, 60];
  const LEAD = 5;                                      // s of model time before a bookmark's event a jump lands
  const F_KEY = 'chase.rpFlashes', F_MAX = 200, F_RUNS = 12;   // flash bookmarks kept: a recording's, and recordings
  const F_GAP = 20, F_SPEED = 10;                      // s: closer flashes are one bookmark; faster replays: too blurred in time
  const MARK_PX = 12;                                  // closer markers become one
  const st = { rp: null, list: null, busy: false, drag: false, shown: false, err: '',
               seq: 0, aim: null, cur: null, quiet: 0,     // controls sent, a jump on its way (s), the last jump, no flashes kept until (ms)
               ev: [], evKey: '', evBusy: false, evAt: -1e9, fl: [], flId: null, flTimer: 0, mv: 0, drawn: '' };
  const hdr = () => (window.ChaseAuth ? window.ChaseAuth() : {});
  const fmt = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  const clock = ms => { const d = new Date(ms); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}Z`; };
  const fmtSpeed = v => (v < 1 ? `${+v.toFixed(2)}×` : `${+v.toFixed(1)}×`);

  // ---- bookmarks: { k: down | peak | end | flash, t, n, ef, wind }
  const finite = v => typeof v === 'number' && Number.isFinite(v);
  // where a jump to an event lands, and the events that share a landing as one stop
  const landOf = (t, t0, t1) => Math.max(t0, Math.min(t1, t) - LEAD);
  function stops(evs, t0, t1) {
    const out = [];
    for (const e of [...evs].sort((a, b) => a.t - b.t)) {
      const land = landOf(e.t, t0, t1), s = out[out.length - 1];
      if (s && land - s.land <= 0.5) s.evs.push(e); else out.push({ land, t: e.t, evs: [e] });
    }
    return out;
  }
  // the stop after t (by where it lands, so a jump just made is never made again), and the one before: cur, the stop
  // last jumped to, counts from itself (the clock is still short of its event, or has only just run past it)
  const nextStop = (S, t) => S.find(s => s.land > t + 0.25) || null;
  function prevStop(S, t, cur) {
    let r = null;
    for (const s of S) if (cur ? s.land < cur.land - 0.25 : s.t < t - 0.25) r = s;
    return r;
  }
  const weight = e => (e.k === 'flash' ? 10 * (e.I || 0) : (e.k === 'peak' ? 100 : e.k === 'down' ? 90 : 40) + 10 * (e.ef || 0) + (e.wind || 0) / 100);
  // the markers on a bar w px wide: the strongest first, each weaker one within MARK_PX of a kept one goes under it
  function cluster(evs, t0, t1, w) {
    const out = [], px = t => (t - t0) / Math.max(t1 - t0, 1e-6) * w;
    for (const e of [...evs].sort((a, b) => weight(b) - weight(a) || a.t - b.t)) {
      const x = px(e.t);
      let near = null;
      for (const m of out) if (Math.abs(m.x - x) < MARK_PX && (!near || Math.abs(m.x - x) < Math.abs(near.x - x))) near = m;
      if (near) near.more.push(e); else out.push({ x, e, more: [] });
    }
    for (const m of out) m.more.sort((a, b) => a.t - b.t);
    return out.sort((a, b) => a.x - b.x);
  }
  // a flash at t of brightness I into the kept list [[t, I]]: true if it changed
  function addFlash(list, t, I) {
    const f = list.find(o => Math.abs(o[0] - t) < F_GAP);
    if (f) { if (I <= f[1] + 0.05) return false; f[1] = I; return true; }
    list.push([t, I]);
    list.sort((a, b) => a[0] - b[0]);
    if (list.length > F_MAX) list.splice(list.reduce((k, o, i) => (o[1] < list[k][1] ? i : k), 0), 1);
    return true;
  }
  function flashStore() {
    try { const d = JSON.parse(localStorage.getItem(F_KEY) || '{}'); return d && typeof d === 'object' && !Array.isArray(d) ? d : {}; } catch (e) { return {}; }
  }
  function flashLoad(id) {
    flashSave();                                       // (the recording before's, if it still waits)
    const o = flashStore()[id];
    st.flId = id; st.mv++;
    st.fl = (o && Array.isArray(o.f) ? o.f : []).filter(f => Array.isArray(f) && finite(f[0]) && finite(f[1])).slice(0, F_MAX).map(f => [f[0], f[1]]);
  }
  function flashSave() {
    if (!st.flTimer) return;
    clearTimeout(st.flTimer); st.flTimer = 0;
    const d = flashStore();
    d[st.flId] = { at: Date.now(), f: st.fl };
    const ids = Object.keys(d).sort((a, b) => (+(d[b] || {}).at || 0) - (+(d[a] || {}).at || 0));
    for (const id of ids.slice(F_RUNS)) delete d[id];
    try { localStorage.setItem(F_KEY, JSON.stringify(d)); } catch (e) { /* private, or full */ }
  }
  // powerflash.js: flashes shown now.  Not while paused (time stands still), just after a jump (the tornadoes on the
  // page are still the old time's) or at high speed (the tornadoes' polls are too far apart to say when)
  function onFlash(born) {
    const rp = st.rp;
    if (!rp || rp.paused || rp.id !== st.flId || st.aim !== null || rp.speed > F_SPEED || performance.now() < st.quiet) return;
    const I = Math.max(...born.map(f => +f.I || 0));
    if (!addFlash(st.fl, Math.round(rp.t * 10) / 10, Math.round(I * 100) / 100)) return;
    st.mv++;
    if (!st.flTimer) st.flTimer = setTimeout(flashSave, 2000);
  }
  // the server's list, once it has read the recording (rp.marks: its version, 0 until then)
  async function marksPoll() {
    const rp = st.rp;
    if (!rp) return;
    if (rp.id !== st.flId) { flashLoad(rp.id); st.ev = []; st.evKey = ''; st.evAt = -1e9; st.cur = null; }
    const key = rp.id + ':' + rp.marks;
    if (!rp.marks || key === st.evKey || st.evBusy || performance.now() - st.evAt < 5000) return;
    st.evBusy = true; st.evAt = performance.now();
    try {
      const r = await fetch('/api/replay?marks=1', { headers: hdr() });
      const d = r.ok ? await r.json() : null;
      if (d && d.v && st.rp && d.id === st.rp.id) {
        st.ev = (Array.isArray(d.events) ? d.events : []).filter(e => e && finite(e.t) && ['down', 'peak', 'end'].includes(e.k));
        st.evKey = d.id + ':' + d.v; st.mv++;
        draw();
      }
    } catch (e) { /* asked again */ }
    st.evBusy = false;
  }
  const allMarks = () => st.ev.concat(st.fl.map(f => ({ k: 'flash', t: f[0], I: f[1] })));
  function evLabel(e) {
    if (e.k === 'flash') return 'Power flash seen here (they come by chance: it may differ this time)';
    const T = `Tornado ${finite(e.n) ? e.n : '?'}`, ef = finite(e.ef) ? `EF${e.ef}` : '';
    if (e.k === 'down') return e.approx ? `${T} first seen` : `${T} touchdown${ef ? ` (${ef} at its strongest)` : ''}`;
    if (e.k === 'end') return `${T} ended`;
    const mph = !(typeof Chase !== 'undefined' && Chase && Chase.st && Chase.st.units !== 'mph');
    const wind = finite(e.wind) ? `${Math.round(e.wind * (mph ? 2.23694 : 3.6))} ${mph ? 'mph' : 'km/h'}` : '';
    return [`${T} ${e.open ? 'at its strongest so far' : 'peak'}`, ef, wind].filter(Boolean).join(' · ');
  }
  const evText = e => `${evLabel(e)}\n${clock(st.rp.start_ms + e.t * 1000)}  ·  +${fmt(e.t - st.rp.t0)}`;
  function jump(s) {
    st.cur = { land: s.land, t: s.t, at: performance.now() };
    control({ seek: s.land }, true);
  }
  function step(dir) {
    const rp = st.rp;
    if (!rp) return;
    const S = stops(allMarks(), rp.t0, rp.t1), t = st.aim !== null ? st.aim : rp.t, c = st.cur;
    const cur = c && t >= c.land - 0.5 && (t <= c.t || performance.now() - c.at < 4000) ? c : null;
    const s = dir > 0 ? nextStop(S, t) : prevStop(S, t, cur);
    if (!s) { note(!S.length ? (rp.marks ? 'No bookmarks in this replay' : 'Still looking for bookmarks') : dir > 0 ? 'No later bookmark' : 'No earlier bookmark'); return; }
    jump(s);
    note(evLabel(s.evs.reduce((a, b) => (weight(b) > weight(a) ? b : a))) + (s.evs.length > 1 ? ` (+${s.evs.length - 1} more)` : ''));
  }
  // the markers (text only ever set as text)
  function drawMarks() {
    const rp = st.rp, box = $('rpMarks'), w = $('rpSeek').offsetWidth;
    if (!rp || !w) return;
    const key = [rp.id, rp.t0, rp.t1, w, st.mv, rp.marks].join('|');
    if (key === st.drawn) return;
    st.drawn = key;
    const evs = allMarks().filter(e => e.t >= rp.t0 && e.t <= rp.t1);
    tip(null);
    box.textContent = '';
    for (const m of cluster(evs, rp.t0, rp.t1, w - 16)) {          // (the slider's thumb is 16 px: its middle travels w - 16)
      const b = document.createElement('button');
      b.className = 'rp-m rp-' + m.e.k + (m.more.length ? ' rp-many' : '');
      b.style.left = `${(8 + m.x).toFixed(1)}px`;
      b.tabIndex = -1;                                             // (the keyboard has the previous / next buttons)
      b.setAttribute('aria-label', evLabel(m.e));
      b.onclick = () => { if (st.rp) { tip(null); jump({ land: landOf(m.e.t, st.rp.t0, st.rp.t1), t: m.e.t }); } };
      b.onpointerenter = () => { if (st.rp) tip(b, [evText(m.e), ...m.more.slice(0, 4).map(evText), ...(m.more.length > 4 ? [`+${m.more.length - 4} more here`] : [])].join('\n')); };
      b.onpointerleave = () => tip(null);
      box.appendChild(b);
    }
    $('rpTrack').classList.toggle('has', evs.length > 0);
    const why = evs.length ? '' : rp.marks ? ': none in this replay' : ': still being looked for';
    $('rpPrev').title = `Previous bookmark (Insert)${why}`;
    $('rpNext').title = `Next bookmark (Delete)${why}`;
    $('rpPrev').disabled = $('rpNext').disabled = !evs.length;
  }
  function tip(at, text) {
    const el = $('rpTip');
    el.classList.toggle('on', !!at);
    if (!at) return;
    el.textContent = text;
    const r = at.getBoundingClientRect(), w = el.offsetWidth;
    el.style.left = `${Math.max(6, Math.min(innerWidth - w - 6, r.left + r.width / 2 - w / 2))}px`;
    el.style.top = `${Math.max(6, r.top - el.offsetHeight - 6)}px`;
  }
  // a key the player bound to a driving action, or one the Controls page waits for, is not the replay's
  function keyTaken(code) {
    if (document.querySelector('kbd.wait')) return true;
    try { return Object.values(JSON.parse(localStorage.getItem('chase.keys') || '{}') || {}).includes(code); } catch (e) { return false; }
  }

  async function control(body, jumped) {
    const my = ++st.seq, seeks = body.seek !== undefined || body.step !== undefined;
    if (seeks) { st.quiet = performance.now() + 3000; if (!jumped) st.cur = null; }
    st.aim = body.seek !== undefined ? +body.seek : seeks ? null : st.aim;
    const ok = await send(body, my);
    if (!ok && jumped) st.cur = null;
    if (my === st.seq) st.aim = null;
  }
  async function send(body, my) {
    try {
      const r = await fetch('/api/replay/control', { method: 'POST', headers: { 'Content-Type': 'application/json', ...hdr() }, body: JSON.stringify(body) });
      if (r.status === 403) { note('Only the host PC controls the replay'); return false; }
      if (!r.ok) throw new Error(await r.text());
      const rp = await r.json();
      if (my === st.seq) st.rp = rp;                   // (a later control's answer is the one that counts)
      if (body.seek !== undefined || body.step !== undefined) cut('replay seek');
      draw();
      return true;
    } catch (e) { note('Replay: ' + e.message); return false; }
  }
  // 3.4.8: the storm jumps to another time (a seek, a step, the loop starting again): a cut for the temporal clouds
  // (game.js's Chase is a script-level const, not a window property)
  function cut(reason) {
    st.quiet = performance.now() + 3000;
    if (typeof Chase !== 'undefined' && Chase && typeof Chase.camCut === 'function') Chase.camCut(reason);
  }
  function note(m) {
    if (typeof Chase !== 'undefined' && Chase && Chase.say) Chase.say(m, 2200);   // (a script-level const, as in cut)
    else console.warn(m);
  }
  async function poll() {
    if (st.busy) return;
    st.busy = true;
    const seq = st.seq;
    try {
      const r = await fetch('/api/replay', { headers: hdr() });
      const rp = r.ok ? await r.json() : null, was = st.rp;
      if (seq !== st.seq) { st.busy = false; return; }     // (asked before a control went out: an old clock)
      st.rp = rp;
      // (the clock off from where this page ran it by more than a poll's worth: the loop started again, or another
      // page seeked; the clock here runs on between polls, so a playing replay is a few tenths off at most)
      if (was && st.rp && Number.isFinite(was.t) && Number.isFinite(st.rp.t) && Math.abs(st.rp.t - was.t) > 5 + 2 * (+st.rp.speed || 1)) cut('replay jump');
    } catch (e) { /* the server is restarting */ }
    st.busy = false;
    marksPoll();
    draw();
  }

  function build() {
    const bar = document.createElement('div');
    bar.id = 'replayBar';
    bar.innerHTML = `
      <button id="rpPlay" title="Play / pause the replay (End)">⏸</button>
      <button id="rpBack" title="Back 1 minute of model time (Home)">−1m</button>
      <button id="rpPrev" title="Previous bookmark (Insert)" aria-label="Previous bookmark" disabled>|◂</button>
      <span id="rpTrack"><span id="rpMarks"></span><input id="rpSeek" type="range" min="0" max="1" step="1" value="0" title="Seek: where in the recorded run"></span>
      <button id="rpNext" title="Next bookmark (Delete)" aria-label="Next bookmark" disabled>▸|</button>
      <button id="rpFwd" title="Forward 1 minute of model time (Shift+Home)">+1m</button>
      <span id="rpTime"></span>
      <button id="rpSlower" title="Slower (PgDn)">−</button>
      <span id="rpSpeed" title="Replay speed: model time per real second. The car still drives in real time"></span>
      <button id="rpFaster" title="Faster (PgUp)">+</button>
      <label title="Start again from the beginning at the end"><input id="rpLoop" type="checkbox"> Loop</label>`;
    document.body.appendChild(bar);
    const tipEl = document.createElement('div');
    tipEl.id = 'rpTip';
    document.body.appendChild(tipEl);
    const css = document.createElement('style');
    css.textContent = `
      #replayBar{position:fixed;left:50%;bottom:10px;transform:translateX(-50%);z-index:40;display:none;align-items:center;gap:6px;
        padding:6px 10px;border-radius:10px;background:rgba(12,16,22,.78);color:#e8eef5;font:12px/1.2 system-ui,sans-serif;
        box-shadow:0 2px 12px rgba(0,0,0,.4);backdrop-filter:blur(6px);user-select:none;
        box-sizing:border-box;width:max-content;max-width:calc(100vw - 16px);flex-wrap:wrap;justify-content:center}
      #replayBar.on{display:flex}
      #replayBar button{background:rgba(255,255,255,.1);color:inherit;border:1px solid rgba(255,255,255,.18);border-radius:6px;
        padding:3px 8px;cursor:pointer;font:inherit;min-width:28px}
      #replayBar button:hover{background:rgba(255,255,255,.2)}
      #replayBar button:disabled{opacity:.4;cursor:default}
      #rpTrack{position:relative;display:block;width:min(34vw,420px)}
      #rpTrack.has{padding-top:13px}
      #replayBar input[type=range]{display:block;width:100%;margin:0}
      #rpMarks{position:absolute;left:0;right:0;top:0;height:14px;display:none}
      #rpTrack.has #rpMarks{display:block}
      #replayBar .rp-m{position:absolute;top:0;width:12px;height:14px;min-width:0;margin-left:-6px;padding:0;border:0;background:none}
      #replayBar .rp-m::before{content:'';position:absolute;left:1px;top:2px;width:10px;height:10px;background:#ff5b4d;clip-path:polygon(0 0,100% 0,50% 100%)}
      #replayBar .rp-peak::before{background:#ffb347;clip-path:polygon(50% 0,100% 50%,50% 100%,0 50%)}
      #replayBar .rp-end::before{background:#a9b6c4;clip-path:polygon(15% 15%,85% 15%,85% 85%,15% 85%)}
      #replayBar .rp-flash::before{background:#5ff0e0;clip-path:polygon(60% 0,15% 58%,45% 58%,35% 100%,85% 40%,52% 40%)}
      #replayBar .rp-m:hover{background:none}
      #replayBar .rp-m:hover::before{filter:brightness(1.35)}
      #replayBar .rp-many::after{content:'';position:absolute;left:3px;right:3px;bottom:0;height:1px;background:#e8eef5}
      #rpTip{position:fixed;z-index:41;display:none;max-width:min(340px,calc(100vw - 12px));padding:5px 8px;border-radius:6px;box-sizing:border-box;
        background:rgba(12,16,22,.92);color:#e8eef5;font:12px/1.35 system-ui,sans-serif;white-space:pre-line;pointer-events:none}
      #rpTip.on{display:block}
      @media (max-width:900px){#rpTrack{order:-1;width:100%}}
      #rpTime{min-width:150px;text-align:center;font-variant-numeric:tabular-nums}
      #rpSpeed{min-width:44px;text-align:center;font-weight:600;font-variant-numeric:tabular-nums}
      #replayBar label{display:flex;align-items:center;gap:3px;opacity:.85}
      #replayBar .rp-tag{font-weight:700;color:#ffb347;letter-spacing:.06em;margin-right:2px}`;
    document.head.appendChild(css);
    bar.insertAdjacentHTML('afterbegin', '<span class="rp-tag" title="A recorded run played back: no model is running">REPLAY</span>');
    $('rpPlay').onclick = () => st.rp && control({ paused: !st.rp.paused });
    $('rpBack').onclick = () => control({ step: -60 });
    $('rpFwd').onclick = () => control({ step: 60 });
    $('rpPrev').onclick = () => step(-1);
    $('rpNext').onclick = () => step(1);
    $('rpSlower').onclick = () => bump(-1);
    $('rpFaster').onclick = () => bump(1);
    $('rpLoop').onchange = e => control({ loop: e.target.checked });
    const seek = $('rpSeek');
    seek.oninput = () => { st.drag = true; if (st.rp) $('rpTime').textContent = label(+seek.value); };
    seek.onchange = () => { st.drag = false; control({ seek: +seek.value }); };
    // (the bar's clicks and keys are its own: not the car's)
    bar.addEventListener('keydown', e => e.stopPropagation());
    bar.addEventListener('mousedown', e => e.stopPropagation());
    // (a button clicked with the mouse lets go of the keyboard: the driving keys go to the car again)
    bar.addEventListener('click', e => { const b = e.detail && e.target.closest && e.target.closest('button'); if (b) b.blur(); });
    window.addEventListener('pagehide', flashSave);
    if (window.PowerFlash) PowerFlash.onBorn = onFlash;
    window.addEventListener('keydown', e => {
      if (!st.rp) return;
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
      if (!['End', 'PageUp', 'PageDown', 'Home', 'Insert', 'Delete'].includes(e.code) || keyTaken(e.code)) return;
      let done = true;
      if (e.code === 'Insert' || e.code === 'Delete') {
        if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;     // (copy, cut and paste)
        if (!e.repeat) step(e.code === 'Delete' ? 1 : -1);
      } else if (e.code === 'End') control({ paused: !st.rp.paused });
      else if (e.code === 'PageUp') bump(1);
      else if (e.code === 'PageDown') bump(-1);
      else if (e.code === 'Home') control({ step: e.shiftKey ? 60 : -60 });
      else done = false;
      if (done) { e.preventDefault(); e.stopPropagation(); }
    }, true);
  }
  function bump(dir) {
    if (!st.rp) return;
    const cur = st.rp.speed;
    let i = SPEEDS.findIndex(v => v >= cur - 1e-6);
    if (i < 0) i = SPEEDS.length - 1;
    if (dir > 0 && SPEEDS[i] <= cur + 1e-6) i++;
    if (dir < 0) i--;
    const v = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i))];
    control({ speed: v });
    note(`Replay at ${fmtSpeed(v)}`);
  }
  function label(t) {
    const rp = st.rp;
    return `${clock(rp.start_ms + t * 1000)}  ·  +${fmt(t - rp.t0)} / ${fmt(rp.t1 - rp.t0)}`;
  }
  function draw() {
    const bar = $('replayBar');
    if (!bar) return;
    const rp = st.rp;
    bar.classList.toggle('on', !!rp);
    if (!rp) return;
    $('rpPlay').textContent = rp.paused ? '▶' : '⏸';
    $('rpSpeed').textContent = fmtSpeed(rp.speed);
    $('rpLoop').checked = !!rp.loop;
    const seek = $('rpSeek');
    seek.min = String(rp.t0); seek.max = String(rp.t1);
    if (!st.drag) { seek.value = String(rp.t); $('rpTime').textContent = label(rp.t); }
    drawMarks();
  }
  // between polls the clock is run here, so the bar moves smoothly
  let last = performance.now();
  function tick() {
    const now = performance.now(), dt = (now - last) / 1000;
    last = now;
    if (st.rp && !st.rp.paused) {
      st.rp.t = Math.min(st.rp.t1, st.rp.t + dt * st.rp.speed);
      if (!st.drag) { $('rpSeek').value = String(st.rp.t); $('rpTime').textContent = label(st.rp.t); }
    }
    requestAnimationFrame(tick);
  }
  function init() {
    build();
    poll();
    setInterval(poll, 1000);
    requestAnimationFrame(tick);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  return { st, control, poll, step, _t: { stops, nextStop, prevStop, cluster, addFlash, landOf, evLabel } };
})();
