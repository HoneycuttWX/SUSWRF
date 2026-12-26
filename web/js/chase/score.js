'use strict';
// Chase scoring (game.js drives it; Settings -> Scoring switches it off): points for staying close to tornadoes on
// the ground, for photos (P) with one in frame, for power flashes seen close by; penalties for being hit by one, for
// big hail and for rolling the car.  A streak of minutes within 5 km without a hit raises a multiplier up to x3.
// Per player, per session: reset when the run changes (or by Settings -> Reset score); the best session score is
// kept in this browser (localStorage chase.scoreBest).  Everyone's score goes out with the car's state (net.js sc).
const Score = (() => {
  const R_IN = 5000, STREAK_S = 60, GAP_S = 60, MULT_MAX = 3;       // m, s per streak step, s out of range ends it
  const HIT_PTS = 200, HAIL_PTS = 25, ROLL_PTS = 100, FLASH_PTS = 5, FLASH_CAP = 6;
  const st = { score: 0, best: 0, mult: 1, streakS: 0, outS: 0, run: null, last: '', lastT: -1e9, pops: [],
               tors: new Map(), photos: new Map(), hit: false, hitClear: 0, hail: false, rolled: false,
               flashN: 0, flashT0: -1e9, open: 0, accum: 0, accumS: 0, accumEF: 0, board: false, line: '', lineSc: -1, lineM: 0, lineT: 0, lineF: false };
  const opts = { dist: m => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`) };
  try { st.best = +localStorage.getItem('chase.scoreBest') || 0; } catch (e) { /* private */ }

  const efOf = t => {
    const e = Number.isFinite(t.ef) ? t.ef : !Number.isFinite(t.wind) ? 0 : t.wind < 38 ? 0 : t.wind < 50 ? 1 : t.wind < 61 ? 2 : t.wind < 74 ? 3 : t.wind < 89 ? 4 : 5;
    return Math.max(0, Math.min(5, e | 0));
  };
  const coreR = ef => 120 + 45 * ef;                // m: the vortex's damaging core, about (no radius in the tornado list)
  function saveBest() {
    if (st.score <= st.best) return;
    st.best = Math.round(st.score);
    try { localStorage.setItem('chase.scoreBest', String(st.best)); } catch (e) { /* private */ }
  }
  function pop(txt, up, now) { st.pops.push({ t: now, txt, up }); if (st.pops.length > 6) st.pops.shift(); }
  // a gain or a loss: the score, the last event line, a popup
  function add(pts, txt, now) {
    pts = Math.round(pts);
    if (!pts) return 0;
    st.score = Math.max(0, st.score + pts);
    st.last = `${pts > 0 ? '+' : ''}${pts} ${txt}`; st.lastT = now;
    pop(st.last, pts > 0, now);
    saveBest();
    return pts;
  }
  function reset(run) {
    st.score = 0; st.mult = 1; st.streakS = 0; st.outS = 0; st.last = ''; st.pops.length = 0;
    st.tors.clear(); st.open = 0; st.photos.clear(); st.hit = false; st.hail = false; st.rolled = false; st.flashN = 0;
    st.accum = 0; st.accumS = 0;
    if (run !== undefined) st.run = run;
  }
  // a frame: o = { car [x, y], tornadoes, gust (the model's gust at the car, m/s), dmg (Damage.gustAt at the car),
  // hail 0..1, rolled (on its side or roof), run (the run's id) }
  function step(dt, now, o) {
    if (o.run && o.run !== st.run) reset(o.run);
    if (!(dt > 0)) return;
    const T = o.tornadoes, x = o.car[0], y = o.car[1];
    let inRange = false, hitNow = false, rate = 0, nearEF = 0, seenOpen = 0;
    for (let i = 0; i < T.length; i++) {
      const t = T[i], d = Math.hypot(t.x - x, t.y - y), ef = efOf(t);
      let ts = st.tors.get(t.id);
      if (ts) ts.seen = now;
      if (d < R_IN) {
        inRange = true;
        const k = d < 1000 ? 4 : d < 2000 ? 2 : 1;
        if ((ef + 1) * k > rate) { rate = (ef + 1) * k; nearEF = ef; }
        if (!ts) { st.tors.set(t.id, ts = { minD: d, ef, done: false, seen: now }); st.open++; }
        if (d < ts.minD) { ts.minD = d; ts.ef = Math.max(ts.ef, ef); }
      }
      // the closest approach, once per tornado: paid when it is behind you (500 m further than your closest, or out of range)
      // (out of range without coming within 2 km: forgotten, so a later approach still counts)
      if (ts && !ts.done && ts.minD < 2000 && (d > ts.minD + 500 || d >= R_IN)) {
        ts.done = true; st.open--;
        const pf = ts.minD < 250 ? 4 : ts.minD < 500 ? 3 : ts.minD < 1000 ? 2 : 1;
        add(50 * (ts.ef + 1) * pf * st.mult, `closest approach EF${ts.ef} ${opts.dist(ts.minD)}`, now);
      } else if (ts && !ts.done && d >= R_IN) { st.tors.delete(t.id); st.open--; ts = null; }
      if (ts && !ts.done) seenOpen++;
      if (d < coreR(ef) || (d < 800 && Math.max(o.gust || 0, o.dmg || 0) >= 38.5)) hitNow = true;
    }
    // (a tornado that lifted while you were close, gone from the list 3 s: its closest approach paid now)
    if (st.open > seenOpen) for (const [id, ts] of st.tors) if (!ts.done && now - ts.seen > 3000) {
      ts.done = true; st.open--;
      if (ts.minD >= 2000) st.tors.delete(id);
      if (ts.minD < 2000) add(50 * (ts.ef + 1) * (ts.minD < 250 ? 4 : ts.minD < 500 ? 3 : ts.minD < 1000 ? 2 : 1) * st.mult, `closest approach EF${ts.ef} ${opts.dist(ts.minD)}`, now);
    }
    // intercept: points by the second, shown every 10 s
    if (rate) {
      st.accum += rate * st.mult * dt; st.accumS += dt; st.accumEF = Math.max(st.accumEF, nearEF);
      if (st.accumS >= 10) { add(st.accum, `intercept EF${st.accumEF}`, now); st.accum = 0; st.accumS = 0; st.accumEF = 0; }
    } else if (st.accum >= 1) { add(st.accum, `intercept EF${st.accumEF}`, now); st.accum = 0; st.accumS = 0; st.accumEF = 0; }
    // the streak: minutes within 5 km without a hit
    if (inRange) { st.outS = 0; st.streakS += dt; }
    else if ((st.outS += dt) > GAP_S) st.streakS = 0;
    const m = Math.min(MULT_MAX, 1 + 0.5 * Math.floor(st.streakS / STREAK_S));
    if (m > st.mult) { st.mult = m; pop(`Streak x${m}`, true, now); }
    st.mult = m;
    // hit: once per encounter (it ends 10 s after the last moment in the core or its winds)
    if (hitNow) {
      st.hitClear = 0;
      if (!st.hit) { st.hit = true; st.streakS = 0; st.mult = 1; add(-HIT_PTS, 'hit by the tornado · streak lost', now); }
    } else if (st.hit && (st.hitClear += dt) > 10) st.hit = false;
    // big hail at the car: once per episode
    if (!st.hail && o.hail >= 0.7) { st.hail = true; add(-HAIL_PTS, 'big hail', now); }
    else if (st.hail && o.hail < 0.4) st.hail = false;
    if (!st.rolled && o.rolled) { st.rolled = true; add(-ROLL_PTS, 'rolled over', now); }
    else if (st.rolled && !o.rolled) st.rolled = false;
  }
  // a photo (P): v = { eye, target, fov (vertical, rad), aspect }; the best tornado in frame, the best photo per
  // tornado per minute (a better one in that minute pays the difference)
  function photo(v, T, now) {
    const fx = v.target[0] - v.eye[0], fy = v.target[1] - v.eye[1], yaw = Math.atan2(fy, fx);
    const half = Math.atan(Math.tan(v.fov / 2) * (v.aspect || 1.6));
    let best = null, bp = 0;
    for (const t of T) {
      const dx = t.x - v.eye[0], dy = t.y - v.eye[1], d = Math.hypot(dx, dy);
      if (d > 15000) continue;
      const off = Math.abs(Math.atan2(Math.sin(Math.atan2(dy, dx) - yaw), Math.cos(Math.atan2(dy, dx) - yaw)));
      if (off > half) continue;
      const ef = efOf(t), p = Math.round(Math.max(25, Math.min(300, (25 + 275 * Math.exp(-d / 2500)) * (0.7 + 0.15 * ef))));
      if (p > bp) { bp = p; best = { t, d, ef }; }
    }
    if (!best) { pop('No tornado in the photo', false, now); return 0; }
    let ph = st.photos.get(best.t.id);
    if (!ph || now - ph.t0 > 60000) st.photos.set(best.t.id, ph = { t0: now, best: 0 });
    if (bp <= ph.best) { pop('Photo: not better than your last of it this minute', false, now); return 0; }
    const pay = (bp - ph.best) * st.mult;
    ph.best = bp;
    return add(pay, `photo EF${best.ef} ${opts.dist(best.d)}`, now);
  }
  // a power flash born (powerflash.js): seen within 3 km, a few points (6 a minute at most)
  function flash(f, now) {
    if (!(f && f.d < 3000)) return;
    if (now - st.flashT0 > 60000) { st.flashT0 = now; st.flashN = 0; }
    if (st.flashN >= FLASH_CAP) return;
    st.flashN++;
    add(FLASH_PTS, `power flash ${opts.dist(f.d)}`, now);
  }
  const net = () => Math.round(st.score);

  function rr(g, x, y, w, h, r) {
    g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  // the HUD: the score line (top right, under the menu button) and the popups floating up under it
  function draw(g, W, H, now) {
    const sc = Math.round(st.score), fresh = now - st.lastT < 15000;
    if (sc !== st.lineSc || st.mult !== st.lineM || st.lastT !== st.lineT || fresh !== st.lineF) {
      st.lineSc = sc; st.lineM = st.mult; st.lineT = st.lastT; st.lineF = fresh;
      st.line = `Score ${sc.toLocaleString()}${st.mult > 1 ? ` · x${st.mult}` : ''}${st.last && fresh ? ` · ${st.last}` : ''}`;
    }
    g.save();
    g.font = '600 13px Segoe UI'; g.textAlign = 'right';
    const w = g.measureText(st.line).width + 22, x = W - 16, y = 66;
    g.fillStyle = 'rgba(8,12,18,.55)'; rr(g, x - w, y, w, 24, 7); g.fill();
    g.fillStyle = st.hit ? '#ff8a7a' : '#ffe08a'; g.fillText(st.line, x - 11, y + 17);
    let n = 0;
    for (let i = st.pops.length - 1; i >= 0; i--) {
      const p = st.pops[i], a = (now - p.t) / 2200;
      if (a >= 1) { if (i === 0) st.pops.shift(); continue; }
      g.globalAlpha = Math.min(1, (1 - a) * 2);
      g.font = '700 15px Segoe UI'; g.fillStyle = p.up ? '#8dffa0' : '#ff7a6a';
      g.fillText(p.txt, x - 11, y + 46 + n * 20 - a * 18);
      n++;
    }
    g.globalAlpha = 1;
    g.restore();
  }
  // the scoreboard (Tab): you and every chaser, sorted; rows = [{ name, sc (null: scoring off / an older page), me, color }];
  // foot: a line under them (the spectators: 'N watching'); me false (a spectator): no best of yours in the title
  function board(g, W, H, rows, foot, me = true) {
    rows.sort((a, b) => (Number.isFinite(b.sc) ? b.sc : -1) - (Number.isFinite(a.sc) ? a.sc : -1));
    const w = 320, h = 70 + rows.length * 22 + (foot ? 22 : 0), x = W / 2 - w / 2, y = Math.max(110, H / 2 - h / 2 - 60);
    g.save();
    g.fillStyle = 'rgba(8,12,18,.82)'; rr(g, x, y, w, h, 10); g.fill();
    g.strokeStyle = 'rgba(255,224,138,.5)'; g.lineWidth = 1.5; g.stroke();
    g.font = '700 15px Segoe UI'; g.fillStyle = '#ffe08a'; g.textAlign = 'left'; g.fillText('Scoreboard', x + 16, y + 26);
    g.font = '12px Segoe UI'; g.fillStyle = '#93a2b2'; g.textAlign = 'right';
    g.fillText(me ? `your best ${st.best.toLocaleString()} · Tab: close` : 'Tab: close', x + w - 16, y + 26);
    rows.forEach((r, i) => {
      const yy = y + 54 + i * 22;
      g.textAlign = 'left'; g.font = r.me ? '700 13px Segoe UI' : '600 13px Segoe UI';
      g.fillStyle = r.color ? `rgb(${r.color.map(v => Math.min(255, v + 80)).join(',')})` : '#e6edf3';
      g.fillText(`${i + 1}. ${r.name}${r.me ? ' (you)' : ''}`, x + 16, yy);
      g.textAlign = 'right'; g.fillStyle = '#e6edf3';
      g.fillText(Number.isFinite(r.sc) ? r.sc.toLocaleString() : '—', x + w - 16, yy);
    });
    if (foot) { g.textAlign = 'left'; g.font = '12px Segoe UI'; g.fillStyle = '#93a2b2'; g.fillText(foot, x + 16, y + 54 + rows.length * 22); }
    g.restore();
  }
  return { st, opts, step, photo, flash, reset, net, draw, board, toggleBoard: () => (st.board = !st.board) };
})();
window.Score = Score;
