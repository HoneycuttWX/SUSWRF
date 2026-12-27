'use strict';
// Chase mode's lightning, from the model: the flash rate in each storm column (arhtmodelviewer/chase.py lightning():
// McCaul et al. 2009, the graupel flux at -15 C and the column's ice) polled every few seconds, flashes drawn from
// it as a Poisson process (each column at its own rate), about one in four to the ground (the usual IC:CG of ~3).
// A flash: 1-4 strokes over a few tenths of a second, lighting the cloud round where it happens (at the -15 C level,
// render.js flashAt) and everything near (flashC); a cloud-to-ground one also a channel drawn from the cloud base to
// the ground, flickering with its strokes.  Thunder after the sound's travel time (sound.js thunder), strikes on
// the minimap for a minute and a half.  Some of the in-cloud flashes show their channel (Settings, Cloud-to-cloud
// lightning): an anvil crawler, a branching leader spreading for a second or two along the underside of the model's
// anvil, or a bolt through the clear air beside the tower.  Both are laid out in the displayed cloud (render.js
// cloudAt) and hidden by the cloud between them and the eye; where neither fits, the flash only lights the cloud.
// With a run or a replay the flashes are the host's (3.4.9, arhtmodelviewer/flashes.py): drawn there a few seconds ahead
// on its clock, each with a seed for its strokes and channel, so every player sees the same one at the same moment.  The
// test drive, a storm of each page's own, still draws them here.  World metres; times performance.now() ms.
const Lightning = (() => {
  const BOX_KM = 160, POLL_MS = 4000, CG_SHARE = 0.25, KEEP_MS = 90000, NEAR_KM = 80;
  const FEED_MS = 2000;
  const st = { shared: false, ep: null, due: [], ids: new Set(), off: null, offRtt: Infinity, cells: [], cum: null, total: 0, busy: false, last: 0, err: '', flashes: [], marks: [], t: null, next: 0 };

  async function poll(x, y) {
    const now = performance.now();
    if (st.busy || now - st.last < (st.shared ? FEED_MS : POLL_MS)) return;
    st.busy = true; st.last = now;
    try {
      const h = BOX_KM / 2, b = [x / 1000 - h, y / 1000 - h, x / 1000 + h, y / 1000 + h].map(v => v.toFixed(2));
      const r = await fetch(`/api/c/lightning?x0=${b[0]}&y0=${b[1]}&x1=${b[2]}&y1=${b[3]}&feed=1`, { headers: window.ChaseAuth ? window.ChaseAuth() : {} });
      if (r.status === 404) { const t = await r.text(); st.err = /no run/.test(t) ? '' : 'lightning needs the viewer restarted (new in this version)'; st.cells = []; st.total = 0; st.due = []; }
      else if (!r.ok) throw new Error(await r.text());
      else {
        const d = await r.json();
        st.shared = Array.isArray(d.flashes);
        if (st.shared) { feed(d, now, performance.now()); st.busy = false; return; }
        st.due = []; st.ep = null;
        st.cells = d.cells; st.t = d.t; st.err = '';
        const scale = d.half ? 1.0 : 0.5;
        const cum = new Float64Array(d.cells.length);
        let s = 0;
        d.cells.forEach((c, i) => { c[2] *= scale; s += c[2]; cum[i] = s; });
        st.cum = cum; st.total = s;
      }
    } catch (e) { st.err = e.message; }
    st.busy = false;
  }

  // the host's flashes (asked at t0, answered at t1, performance.now() ms) into the list of those due.  Its clock: the
  // one the other cars are drawn by (net.js), or before that from this exchange, the quickest so far
  function feed(d, t0, t1) {
    if (d.ep !== st.ep) { st.ep = d.ep; st.due = []; st.ids.clear(); st.off = null; st.offRtt = Infinity; }
    if (t1 - t0 <= st.offRtt) { st.offRtt = t1 - t0; st.off = d.now * 1000 - (t0 + t1) / 2; } else st.offRtt *= 1.05;
    st.t = d.t; st.err = ''; st.total = d.total; st.cells = [];
    const net = typeof Net !== 'undefined' && Net.st.joined && Number.isFinite(Net.st.offset) ? Net.st.offset * 1000 : st.off;
    for (const [id, ts, x, y, z, top, cg, u, seed, lv, air] of d.flashes) {
      if (st.ids.has(id)) continue;
      st.ids.add(id);
      st.due.push({ id, at: ts * 1000 - net, x, y, z, top, cg: !!cg, u, seed, lv, air });
    }
    st.due.sort((a, b) => a.at - b.at);
    if (st.ids.size > 6000) st.ids = new Set([...st.ids].slice(-3000));
  }
  // numbers from a seed (mulberry32): the same on every page
  function seeded(a) {
    return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  // the host's channel in the air, as this page draws it; null: not in this page's setting, or hidden from here
  function sharedAir(e, o) {
    if (!e.air || !o || !o.cloudAt || !o.eye || o.mode === 'off' || (e.lv === 2 && o.mode !== 'more')) return null;
    const a = { paths: e.air.paths.map(p => ({ pts: p.p, tb: p.t, vis: null, w: p.w })), ms: e.air.ms, crawl: !!e.air.crawl };
    return look(a, o.cloudAt, o.eye) > 0.03 ? a : null;
  }

  // a cloud-to-ground channel from the cloud base to the ground at x, y: a jagged walk with a branch or two (world m).
  // Walked from the ground up, the part in the cloud cut off after: the same shape whatever cloud base a page has
  const WALK_M = 6000;
  function channel(x, y, zTop, zGround, rnd = Math.random) {
    const up = [[x, y, 0]], br = [];
    let px = x, py = y, h = 0;
    while (h < WALK_M) {
      const dz = 40 + rnd() * 90;
      px += (rnd() - 0.5) * dz * 0.9; py += (rnd() - 0.5) * dz * 0.9; h += dz;
      up.push([px, py, h]);
      if (rnd() < 0.12 && h > 150) {
        const b = [[px, py, h]];
        let bx = px, by = py, bz = h;
        const ang = rnd() * 6.283, n = 3 + Math.floor(rnd() * 5);
        for (let k = 0; k < n; k++) { bz -= 40 + rnd() * 60; bx += Math.cos(ang) * 50 + (rnd() - 0.5) * 40; by += Math.sin(ang) * 50 + (rnd() - 0.5) * 40; if (bz > 0) b.push([bx, by, bz]); }
        br.push(b);
      }
    }
    const top = zTop - zGround, lift = q => [q[0], q[1], q[2] + zGround];
    return { pts: up.filter((q, i) => !i || q[2] <= top).map(lift).reverse(), br: br.filter(b => b[0][2] <= top && b.length > 1).map(b => b.map(lift)) };
  }

  // ---- channels in the air (f.air: { paths: [{ pts, tb: ms after t0 each point lights, vis: 0..1, w }], ms, crawl })
  const SHARE = { off: [0, 0], normal: [0.12, 0.3], more: [0.3, 0.45] };   // of the in-cloud flashes: crawlers, bolts
  const MAX_CRAWL = 3, MAX_PTS = 260, Q_CLOUD = 0.02, HIGH_M = 5000, EXT = 5;   // EXT: 1/km per g/kg, softer than the
                                                                               // picture's: a channel glows through thin cloud
  // the underside of the high cloud over x, y (world m), or null: the lowest cloudy level of the layer seen from its top
  function anvilBase(cloudAt, x, y) {
    let base = null;
    for (let z = 17000; z >= HIGH_M; z -= 250) {
      const q = cloudAt(x, y, z);
      if (q === null) return null;
      if (q >= Q_CLOUD) base = z; else if (base !== null) return base;
    }
    return null;                                    // cloud all the way down: the tower, no underside here
  }
  // how much of a point's light gets to the eye through the cloud (its own last 400 m left out)
  function seen(cloudAt, eye, p) {
    const dx = p[0] - eye[0], dy = p[1] - eye[1], dz = p[2] - eye[2], L = Math.hypot(dx, dy, dz);
    const n = Math.max(8, Math.min(48, Math.ceil(L / 500))), end = Math.max(0, 1 - 400 / Math.max(L, 1));
    let tau = 0;
    for (let k = 0; k < n; k++) {
      const s = (k + 0.5) / n * end;
      tau += (cloudAt(eye[0] + dx * s, eye[1] + dy * s, eye[2] + dz * s) || 0) * EXT * L * end / n / 1000;
      if (tau > 6) return 0;
    }
    return Math.exp(-tau);
  }
  function look(air, cloudAt, eye) {
    let s = 0, n = 0;
    for (const p of air.paths) { p.vis = p.pts.map(q => seen(cloudAt, eye, q)); for (const v of p.vis) { s += v; n++; } }
    air.eye = eye.slice();
    return n ? s / n : 0;
  }
  // an anvil crawler from the storm at x, y: the main leader the way the anvil reaches furthest (of ten tried, with
  // some chance in it), forking as it goes, each branch hugging the underside until the anvil ends
  function crawler(cloudAt, x, y) {
    let h0 = 0, bestS = 0;
    const a0 = Math.random() * 6.283;
    for (let k = 0; k < 10; k++) {
      const h = a0 + k * 0.6283;
      let run = 0;
      for (let s = 2000; s <= 40000; s += 2000) if (anvilBase(cloudAt, x + Math.cos(h) * s, y + Math.sin(h) * s) !== null) run++; else if (run) break;
      const v = run * (0.5 + Math.random());
      if (v > bestS) { bestS = v; h0 = h; }
    }
    if (!bestS) return null;
    // where that way comes out under the anvil
    let sx = x, sy = y, z0 = null;
    for (let s = 0; s <= 40000 && z0 === null; s += 500) { sx = x + Math.cos(h0) * s; sy = y + Math.sin(h0) * s; z0 = anvilBase(cloudAt, sx, sy); }
    if (z0 === null) return null;
    const speed = 14 + Math.random() * 14, paths = [];            // m/ms: a second or two across the anvil
    const todo = [{ p: [sx, sy, z0 - 120], h: h0, left: 15000 + Math.random() * 25000, t: 0, gen: 0 }];
    let total = 0, ms = 0;
    while (todo.length && total < MAX_PTS) {
      const b = todo.shift(), pts = [b.p], tb = [b.t];
      let [px, py, pz] = b.p, h = b.h, t = b.t, left = b.left, turn = 0;
      while (left > 0 && total + pts.length < MAX_PTS) {
        const ds = 180 + Math.random() * 320;
        turn = turn * 0.6 + (Math.random() - 0.5) * 0.5;
        const a = h + turn + (Math.random() - 0.5) * 0.9;
        const nx = px + Math.cos(a) * ds, ny = py + Math.sin(a) * ds, zb = anvilBase(cloudAt, nx, ny);
        if (zb === null) break;
        pz += Math.max(-150, Math.min(150, zb - 120 - pz)) + (Math.random() - 0.5) * 70;
        px = nx; py = ny; left -= ds; t += ds / speed;
        pts.push([px, py, pz]); tb.push(t);
        if (b.gen < 3 && left > 1500 && Math.random() < 0.13)
          todo.push({ p: [px, py, pz], h: h + (Math.random() < 0.5 ? -1 : 1) * (0.4 + Math.random() * 0.7), left: left * (0.3 + Math.random() * 0.4), t, gen: b.gen + 1 });
      }
      if (pts.length < 3) continue;
      paths.push({ pts, tb, vis: null, w: [1, 0.75, 0.6, 0.5][b.gen] });
      total += pts.length; ms = Math.max(ms, t);
    }
    const p = paths[0];
    if (!p || Math.hypot(p.pts[p.pts.length - 1][0] - sx, p.pts[p.pts.length - 1][1] - sy) < 3000) return null;
    return { paths, ms, crawl: true };
  }
  // a bolt from the storm at x, y (z: its charge region) out through the air beside it, bending back toward level
  function airBolt(x, y, z) {
    const h = Math.random() * 6.283, len = 9000 + Math.random() * 15000, n = Math.ceil(len / 420), paths = [];
    const pts = [[x, y, z]], tb = [0];
    let px = x, py = y, pz = z, turn = 0, up = (Math.random() - 0.4) * 0.7;
    for (let k = 1; k <= n; k++) {
      turn = turn * 0.7 + (Math.random() - 0.5) * 0.5; up *= 0.94;
      const a = h + turn + (Math.random() - 0.5) * 0.8, ds = len / n;
      px += Math.cos(a) * ds; py += Math.sin(a) * ds; pz = Math.max(2500, pz + up * ds + (Math.random() - 0.5) * 260);
      pts.push([px, py, pz]); tb.push(k * ds / 200);
      if (k > 3 && k < n - 2 && Math.random() < 0.14) {
        const b = [[px, py, pz]], bt = [tb[k]], ha = a + (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random() * 0.6);
        let bx = px, by = py, bz = pz;
        for (let m = 1, M = 4 + Math.floor(Math.random() * 7); m <= M; m++) {
          const c = ha + (Math.random() - 0.5) * 0.9;
          bx += Math.cos(c) * 380; by += Math.sin(c) * 380; bz += (Math.random() - 0.5) * 280;
          b.push([bx, by, bz]); bt.push(bt[m - 1] + 1.5);
        }
        paths.push({ pts: b, tb: bt, vis: null, w: 0.6 });
      }
    }
    paths.unshift({ pts, tb, vis: null, w: 1 });
    return { paths, ms: len / 200, crawl: false };
  }
  // an in-cloud flash's channel in the air, or null (none drawn for it, or none that could be seen)
  function airChannel(f, o) {
    const sh = SHARE[o && o.mode] || SHARE.normal, u = Math.random();
    if (!o || !o.cloudAt || !o.eye || u >= sh[0] + sh[1]) return null;
    if (u < sh[0] && st.flashes.filter(q => q.air && q.air.crawl).length < MAX_CRAWL) {
      const a = crawler(o.cloudAt, f.x, f.y);
      if (a && look(a, o.cloudAt, o.eye) > 0.03) return a;
    }
    // (of six, the one seen best: clear of the cloud, and across the view rather than along it)
    let best = null, bs = 0;
    for (let k = 0; k < 6; k++) {
      const a = airBolt(f.x, f.y, f.z), s = look(a, o.cloudAt, o.eye);
      if (s < 0.08) continue;
      const P = a.paths[0].pts, A = P[0], B = P[P.length - 1], ex = A[0] - o.eye[0], ey = A[1] - o.eye[1];
      const w = s * (0.1 + Math.abs(ex * (B[1] - A[1]) - ey * (B[0] - A[0])) / Math.max(ex * ex + ey * ey, 1e6));
      if (w > bs) { bs = w; best = a; }
    }
    return best;
  }
  // a point's brightness t ms into the flash, lit at tb: the bright tip, then a glow dying behind it
  const tip = (t, tb) => (t < tb ? 0 : 0.85 * Math.exp(-(t - tb) / 110) + 0.3 * Math.exp(-(t - tb) / 1100));

  // one flash: its strokes and channel from rnd, z15 the height of the -15 C level over the ground, airOf(f) its channel in
  // the air or null, e the host's flash (its id and seed kept)
  function flash(t0, x, y, z15, top, cg, rnd, airOf, car, g, base, onFlash, e) {
    const d = Math.hypot(x - car[0], y - car[1]), gz = g(x, y);
    const f = { t0, x, y, z: gz + z15, d, cg, top, strokes: [], I: 0 };
    if (e) { f.id = e.id; f.seed = e.seed; }
    const n = cg ? 1 + Math.floor(rnd() * 4) : 1 + Math.floor(rnd() * 2.5);
    let t = 0;
    for (let k = 0; k < n; k++) { f.strokes.push(t); t += 40 + rnd() * 110; }
    f.dur = t + 120;
    f.peak = cg ? 1 : 0.55 + 0.4 * rnd();
    if (cg) {
      const cb = base(x, y);
      f.ch = channel(x, y, gz + (cb !== null && cb > 200 ? cb : 1500) + 300, gz, rnd);
      f.gz = gz;
    } else if (d < NEAR_KM * 1000 && ((f.air = airOf(f)) || (e && e.air))) {
      // (a host's channel hidden from here or switched off: its light still flickers as it does for the others)
      const A = f.air || e.air;
      f.hid = !f.air && !!A.crawl;
      if (A.crawl) {                              // the leader's run, then the whole channel pulsing once or twice more
        f.strokes = [0];
        for (let k = 0, t1 = A.ms * 0.55; k < 3; k++) { f.strokes.push(t1); t1 += 150 + rnd() * 350; }
        f.dur = Math.max(A.ms, f.strokes[3]) + 450;
      } else {                                        // two to four strokes down the same channel, half a second or so
        f.strokes = [0];
        for (let k = 0, t1 = 0, m = 1 + Math.floor(rnd() * 3); k < m; k++) { t1 += 90 + rnd() * 160; f.strokes.push(t1); }
        f.dur = f.strokes[f.strokes.length - 1] + 330;
      }
      f.peak = 0.75 + 0.25 * rnd();
      if (f.air) f.d = Infinity;                      // (the thunder's: from the nearest of the channel)
      if (f.air) for (const p of f.air.paths) for (const q of p.pts) f.d = Math.min(f.d, Math.hypot(q[0] - car[0], q[1] - car[1], q[2] - gz));
    }
    if (d < NEAR_KM * 1000) st.flashes.push(f);
    st.marks.push({ t: t0, x, y, cg });
    if (onFlash && f.d < 30000) onFlash(f);
  }
  // the flashes now: new ones drawn from the rates (rate.total per s), old ones let go; g(x, y) the ground height,
  // base(x, y) the cloud base over the ground (m) or null
  function step(now, car, g, base, onFlash, intensity = 1, air = null) {
    if (!st.next) st.next = now;
    const kI = Math.max(0, Number.isFinite(intensity) ? intensity : 1);
    const R = st.total * (0.35 + 0.65 * kI);
    if (st.shared) {
      while (st.due.length && st.due[0].at <= now) {
        const e = st.due.shift();
        if (e.u >= 0.35 + 0.65 * kI || now - e.at > KEEP_MS) continue;
        flash(e.at, e.x, e.y, e.z, e.top, e.cg, seeded(e.seed), () => sharedAir(e, air), car, g, base, now - e.at < 1500 ? onFlash : null, e);
      }
      st.next = now;
    }
    let budget = 8;
    while (!st.shared && R > 0 && st.next <= now && budget-- > 0) {
      st.next += -Math.log(1 - Math.random()) / R * 1000;
      const u = Math.random() * R, cum = st.cum;
      let lo = 0, hi = cum.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < u) lo = m + 1; else hi = m; }
      const c = st.cells[lo];
      if (!c) continue;
      const x = c[0] * 1000 + 900 * (Math.random() - 0.5), y = c[1] * 1000 + 900 * (Math.random() - 0.5);
      flash(st.next, x, y, c[3], c[4], Math.random() < CG_SHARE, Math.random, f => airChannel(f, air), car, g, base, onFlash, null);
    }
    if (st.next < now - 2000) st.next = now;          // (no backlog after a pause)
    st.flashes = st.flashes.filter(f => now - f.t0 < f.dur);
    // (the eye moved: what the cloud hides of a long channel looked at again)
    if (air && air.cloudAt && air.eye) for (const f of st.flashes)
      if (f.air && Math.hypot(air.eye[0] - f.air.eye[0], air.eye[1] - f.air.eye[1], air.eye[2] - f.air.eye[2]) > 150) look(f.air, air.cloudAt, air.eye);
    while (st.marks.length && now - st.marks[0].t > KEEP_MS) st.marks.shift();
  }
  // how bright flash f is now (0..1): each stroke a sharp peak decaying in ~60 ms, a glow between them
  function bright(f, now) {
    const t = now - f.t0;
    if (t < 0 || t > f.dur) return 0;
    let b = 0;
    for (const s of f.strokes) if (t >= s) b = Math.max(b, Math.exp(-(t - s) / 55));
    // (the glow fades out over the flash's last quarter second: cut off in one frame, the whole sky stepped down with it)
    return f.peak * Math.max(b, ((f.air && f.air.crawl) || f.hid ? 0.35 : 0.12) * Math.max(0, Math.min(1, (f.dur - 120 - t) / 250)));
  }
  // where flash f lights the cloud from now: a crawler's light goes with the tip of its main leader
  function place(f, now) {
    if (!f.air || !f.air.crawl) return [f.x, f.y, f.z];
    const p = f.air.paths[0], t = now - f.t0;
    let i = 0;
    while (i + 1 < p.tb.length && p.tb[i + 1] <= t) i++;
    return p.pts[i];
  }
  // (a flash whose channel shows lights the cloud less: at a buried flash's full light the channel is lost in the glare)
  // (hid: a crawler that is hidden from here lights the cloud as it does for those who see it, not five times as much for two seconds)
  const glow = f => (f.hid ? 0.22 : !f.air ? 1 : f.air.crawl ? 0.22 : 0.4);
  // render.js's flash: the two brightest flashes now, where they are and how bright, and the light round the eye
  function light(now, eye, intensity = 1) {
    const kI = Math.max(0, Number.isFinite(intensity) ? intensity : 1);
    let best = null, bb = 0, amb = 0, next = null, nb = 0;
    for (const f of st.flashes) {
      const b = bright(f, now) * kI * glow(f);
      if (b <= 0) continue;
      const q = place(f, now), d = Math.hypot(q[0] - eye[0], q[1] - eye[1], (q[2] - eye[2]) * 0.5) / 1000;
      amb += b * 0.22 / (1 + (d / 5) * (d / 5));
      const v = b / (1 + d / 20);
      if (v > bb) { nb = bb; next = best; bb = v; best = f; } else if (v > nb) { nb = v; next = f; }
    }
    const a = Math.min(amb, 2.5 * Math.max(1, kI));
    // (the two brightest: with one alone a stroke far off put out the glow of a flash near by for its length)
    const at = f => f ? place(f, now) : [0, 0, 0], I = f => f ? bright(f, now) * glow(f) * 30 * kI : 0;
    return { p: at(best), I: I(best), p2: at(next), I2: I(next), amb: [a * 0.78, a * 0.83, a * 1.0] };
  }
  // the channels for render.js (drawBolts), to the ground and in the air: through the rain they fade with
  // distance (rainI 0..1 at the eye)
  function bolts(now, eye, rainI, intensity = 1) {
    const kI = Math.max(0, Number.isFinite(intensity) ? intensity : 1);
    const out = [];
    for (const f of st.flashes) {
      if (f.air) airBolts(f, now, eye, rainI, kI, out);
      if (!f.ch) continue;
      const b = bright(f, now) * kI;
      if (b < 0.05) continue;
      const d = Math.hypot(f.x - eye[0], f.y - eye[1]), I = b / (1 + rainI * d / 3000);
      const w = Math.max(0.8, d * 0.0011);
      out.push({ pts: f.ch.pts, I, w });
      for (const br of f.ch.br) out.push({ pts: br, I: I * 0.6, w: w * 0.7 });
    }
    return out;
  }
  function airBolts(f, now, eye, rainI, kI, out) {
    const t = now - f.t0, pulse = bright(f, now), end = Math.max(0, Math.min(1, (f.dur - t) / 250));
    if (t < 0 || end <= 0) return;
    for (const p of f.air.paths) {
      let n = 0;
      while (n < p.tb.length && p.tb[n] <= t) n++;
      if (n < 2) continue;                            // (not lit this far yet)
      const q = p.pts[n >> 1], d = Math.hypot(q[0] - eye[0], q[1] - eye[1], q[2] - eye[2]);
      const A = [];
      let top = 0;
      for (let i = 0; i < n; i++) { const a = Math.min(1, tip(t, p.tb[i]) + 0.6 * pulse) * p.vis[i]; A.push(a); if (a > top) top = a; }
      const I = kI * f.peak * end * (0.55 + 0.45 * p.w) / (1 + rainI * d / 3000);
      if (top * I >= 0.03) out.push({ pts: p.pts.slice(0, n), A, I, w: Math.max(0.8, d * 0.0011) * p.w });
    }
  }
  // (the channels on a 2-D canvas: project(world) -> [px, py] or null)
  function draw(g, now, project) {
    for (const f of st.flashes) {
      if (!f.ch) continue;
      const b = bright(f, now);
      if (b < 0.08) continue;
      const line = pts => {
        g.beginPath();
        let on = false;
        for (const p of pts) {
          const s = project(p);
          if (!s) { on = false; continue; }
          if (on) g.lineTo(s[0], s[1]); else { g.moveTo(s[0], s[1]); on = true; }
        }
        g.stroke();
      };
      const near = Math.max(0.6, Math.min(3.2, 8000 / Math.max(f.d, 500)));
      g.save();
      g.globalCompositeOperation = 'lighter';
      g.lineJoin = 'round'; g.lineCap = 'round';
      g.shadowColor = 'rgba(170,190,255,0.9)'; g.shadowBlur = 18 * Math.min(1.5, near);
      g.strokeStyle = `rgba(200,215,255,${0.55 * b})`; g.lineWidth = 4 * near; line(f.ch.pts);
      g.shadowBlur = 0;
      g.strokeStyle = `rgba(255,255,255,${Math.min(1, 1.2 * b)})`; g.lineWidth = 1.4 * near; line(f.ch.pts);
      g.strokeStyle = `rgba(225,232,255,${0.6 * b})`; g.lineWidth = 0.8 * near;
      for (const br of f.ch.br) line(br);
      g.restore();
    }
  }
  // the strikes on a map (P(x, y) -> [px, py])
  function map(g, P, now) {
    for (const m of st.marks) {
      const age = (now - m.t) / KEEP_MS, s = P(m.x, m.y);
      g.globalAlpha = Math.max(0, 1 - age);
      if (m.cg) {
        g.strokeStyle = age < 0.1 ? '#ffffff' : '#ffd84a'; g.lineWidth = 2;
        g.beginPath(); g.moveTo(s[0] - 4, s[1]); g.lineTo(s[0] + 4, s[1]); g.moveTo(s[0], s[1] - 4); g.lineTo(s[0], s[1] + 4); g.stroke();
      } else { g.fillStyle = '#9ad0ff'; g.fillRect(s[0] - 1, s[1] - 1, 2, 2); }
    }
    g.globalAlpha = 1;
  }
  return { poll, step, light, bolts, draw, map, bright, state: st, _air: { anvilBase, seen, crawler, airBolt, channel, feed, seeded } };
})();
window.Lightning = Lightning;
