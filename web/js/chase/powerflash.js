'use strict';
// Chase mode's power flashes: the blue-green arcs of transformers and lines going down as a tornado takes the poles
// (or the wind past ~35 m/s the lines: lights.js puts the lamps out there).  Two sources: near the car, the damage
// cells (damage.js) newly past GUST m/s where there is power (a road close by, buildings, built-up land), a flash at
// a pole on the road's edge; farther, each tornado on the ground within FAR_M at a rate by its strength and by how
// built up its path is (land cover, the detailed map, buildings, roads: sampled a few times a second and kept).  A
// flash: 1-5 pulses over 0.3-2.5 s, each a sharp onset and a 15-40 Hz flicker, now and then a long sustained arc.
// render.js lights them (lights()), the minimap marks them (marks()).  World metres; times performance.now() ms.
const PowerFlash = (() => {
  const GUST = 35, FAR_M = 25000, NEAR_M = 3000, KEEP_MS = 60000, MAX_LIVE = 64, MAX_LIT = 16;
  const RATE = 0.55;                                  // flashes/s for a strong tornado (strength 1) in a town (score 1)
  const LAND_MS = 400;                                // a tornado's path sampled at most this often
  const NEAR_DMG_M = 3500, NEAR_DMG_K = 0.35;         // (b) toned down where the damage cells (a) already cover it
  const A_CAP = 3, A_SPREAD_MS = 1400;                // (a) at most this many per damage update, spread over this
  const EF_V = [32, 43, 55, 67, 80, 95];
  const R_CELL = 32, rKey = (i, j) => i * 73856093 ^ j * 19349663;   // roads.js's segment hash
  const st = { flashes: [], pending: [], marks: [], dGen: -1, dBox: null, seen: new Set(), tor: new Map(), n: 0 };
  const EMPTY = [];
  const noise = i => { const s = Math.sin(i * 12.9898) * 43758.5453; return s - Math.floor(s); };

  // the nearest road (classes up to 6) to x, y within r m (roads.js's segments): { x, y (a pole on its edge, on
  // x, y's side), k, d } or null
  function road(x, y, r) {
    if (!window.Roads) return null;
    const S = Roads.state.segs, G = Roads.state.grid;
    if (!S || !G) return null;
    let best = null, bd = r;
    for (let i = Math.floor((x - r) / R_CELL); i <= Math.floor((x + r) / R_CELL); i++)
      for (let j = Math.floor((y - r) / R_CELL); j <= Math.floor((y + r) / R_CELL); j++) {
        const l = G.get(rKey(i, j));
        if (l) for (const s of l) {
          const k = S.cls[s];
          if (k > 6) continue;
          const ax = S.ax[s], ay = S.ay[s], dx = S.bx[s] - ax, dy = S.by[s] - ay, l2 = dx * dx + dy * dy;
          if (l2 < 1) continue;
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
          const fx = ax + t * dx, fy = ay + t * dy, d = Math.hypot(x - fx, y - fy);
          if (d < bd) { bd = d; best = { fx, fy, dx, dy, k, d }; }
        }
      }
    if (!best) return null;
    const l = Math.hypot(best.dx, best.dy);
    let nx = -best.dy / l, ny = best.dx / l;
    if (nx * (x - best.fx) + ny * (y - best.fy) < 0) { nx = -nx; ny = -ny; }
    const off = (Roads.HALF ? Roads.HALF[best.k] : 4) + 1.6;
    return { x: best.fx + nx * off, y: best.fy + ny * off, k: best.k, d: best.d };
  }
  // built-up land under x, y: 1 urban, 0 not, -1 unknown
  function urban(x, y) {
    if (window.WorldLink && WorldLink.ready && WorldLink.ready()) {
      const g = WorldLink.ground(x, y);
      if (g) return g.land === 'urban' ? 1 : 0;
    }
    if (window.Land && Land.coverAt) { const lc = Land.coverAt(x / 1000, y / 1000); if (lc) return lc === 50 ? 1 : 0; }
    return -1;
  }
  const blds = (x, y, r) => {
    if (!window.Scenery || !Scenery.near || !Scenery.state.bGrid) return 0;
    try { return Scenery.near(x, y, r).bld; } catch (e) { return 0; }
  };

  // a flash event at x, y, z of strength peak (0..1): its pulses [start, end, Hz, phase, amp] (ms from t0)
  function make(now, x, y, z, peak, car) {
    // how strong it is and how far its light reaches into the cloud (sp, km; the user 2026-12-19: vary them, and few
    // light the cloud base): most are small pops to bright arcs lighting the tornado and the wall cloud over them
    // (~0.35-0.6 km); a rare big one (a transmission line, a substation) lights the base for a couple of km round
    const big = Math.random() < 0.06;
    peak *= big ? 1.0 + 0.3 * Math.random() : 0.3 + 1.0 * Math.pow(Math.random(), 1.6);
    const sp = big ? 1.6 + 0.8 * Math.random() : 0.35 + 0.25 * Math.random();
    const pulses = [];
    let t = 0;
    if (Math.random() < 0.15) {                                    // a long sustained arc, maybe a pop after
      const e = 800 + Math.random() * 1200;
      pulses.push([0, e, 15 + Math.random() * 25, Math.random() * 6.28, 0.85 + 0.2 * Math.random()]);
      t = e;
      if (Math.random() < 0.5) { t += 80 + Math.random() * 200; pulses.push([t, t + 60 + Math.random() * 120, 25 + Math.random() * 15, 0, 1.1 + 0.3 * Math.random()]); t = pulses[1][1]; }
    } else {
      const n = 1 + Math.floor(Math.pow(Math.random(), 1.4) * 5);
      for (let k = 0; k < n && t < 2200; k++) {
        if (k) t += 60 + Math.random() * 380;                      // the gap (a recloser trying again)
        const len = Math.min(Math.max(30, 2400 - t), 40 + Math.random() * (Math.random() < 0.25 ? 600 : 260));
        const amp = k === 0 && Math.random() < 0.3 ? 1.15 + 0.25 * Math.random() : 0.7 + 0.35 * Math.random();
        pulses.push([t, t + len, 15 + Math.random() * 25, Math.random() * 6.28, amp]);
        t += len;
      }
    }
    const dur = Math.max(300, t + 160);
    const u = Math.random();
    let col;
    if (u < 0.72) { const s = Math.random(); col = [0.3 + 0.15 * s, 1.0 - 0.05 * s, 0.8 + 0.2 * s]; }
    else if (u < 0.9) col = [0.72, 0.86, 1.0];                     // blue-white
    else col = [0.55, 0.6, 1.0];                                   // a hint of violet
    const f = { t0: now, x, y, z, peak, pulses, dur, col, sp, r: 60 + 120 * Math.min(1, peak), d: Math.hypot(x - car[0], y - car[1]), seed: Math.random() * 1000 };
    st.flashes.push(f);
    if (st.flashes.length > MAX_LIVE) st.flashes.splice(0, st.flashes.length - MAX_LIVE);
    st.marks.push({ t: now, x, y });
    return { x, y, z, d: f.d, I: peak, near: f.d < NEAR_M };
  }
  // how bright flash f is now (0..~1.5): the brightest pulse, each a sharp onset, a flicker, a ~60 ms fade after
  function bright(f, now) {
    const t = now - f.t0;
    if (t < 0 || t > f.dur) return 0;
    let b = 0;
    for (const p of f.pulses) {
      if (t < p[0]) break;
      const env = t <= p[1] ? Math.min(1, (t - p[0]) / 8) : Math.exp(-(t - p[1]) / 60);
      if (env < 0.01) continue;
      const fl = 0.5 + 0.5 * Math.sin(6.2832 * p[2] * t / 1000 + p[3]);
      const nz = noise(f.seed + Math.floor(t / 22));
      const v = p[4] * env * (0.35 + 0.65 * fl) * (0.7 + 0.3 * nz);
      if (v > b) b = v;
    }
    return f.peak * b;
  }

  // (a) the damage cells near the car newly past GUST where there is power: flashes queued over the next poll
  function fromDamage(now) {
    if (!window.Damage) return;
    const D = Damage.state;
    if (D.gen === st.dGen) return;
    const box = Damage.dirtySince(st.dGen), fresh = st.dGen < 0 || D.box !== st.dBox || !box || box[0] < -1e11;
    st.dGen = D.gen; st.dBox = D.box;
    if (!box) return;
    if (st.seen.size > 60000 || box[0] < -1e11) st.seen.clear();          // (a reset: all of it again)
    const f = (D.cell && D.cell[0]) || 25, cand = [];
    for (const [k, v] of D.fine) {
      if (v < GUST) continue;
      const i = Math.round(k / 2000003), j = k - i * 2000003, x = (i + 0.5) * f, y = (j + 0.5) * f;
      if (x < box[0] || x > box[2] || y < box[1] || y > box[3]) continue;
      if (st.seen.has(k)) continue;
      st.seen.add(k);
      if (!fresh) cand.push([x, y, v]);                // (a new box or a reset: what was there already, no flashes)
    }
    let n = 0;
    for (let c = cand.length - 1; c > 0; c--) { const r = Math.floor(Math.random() * (c + 1)), t = cand[c]; cand[c] = cand[r]; cand[r] = t; }
    for (const [x, y, v] of cand) {
      if (n >= A_CAP) break;
      let p = null, chance = 0;
      const rd = road(x, y, 25);
      if (rd) { p = rd; chance = 0.3; }
      else if (blds(x, y, 20) > 0) { p = { x: x + (Math.random() - 0.5) * 20, y: y + (Math.random() - 0.5) * 20 }; chance = 0.2; }
      else if (urban(x, y) === 1) { p = { x, y }; chance = 0.12; }
      if (!p || Math.random() >= chance) continue;
      const peak = (0.6 + 0.4 * Math.random()) * Math.max(0.7, Math.min(1, 0.75 + (v - GUST) / 80));
      st.pending.push({ at: now + Math.random() * A_SPREAD_MS, x: p.x, y: p.y, peak });
      n++;
    }
    if (st.pending.length > 32) st.pending.splice(0, st.pending.length - 32);
  }

  // how built up a tornado's path is (0..~1.3), kept per tornado and remade every LAND_MS
  function pathScore(c, x, y, hd, rc) {
    let urb = 0, known = 0, rds = 0;
    const P = [[0, 0], [1.5, 0], [0.7, 1.2], [0.7, -1.2], [-1, 0]];
    for (const [a, b] of P) {
      const ca = Math.cos(hd), sa = Math.sin(hd), px = x + (ca * a - sa * b) * rc, py = y + (sa * a + ca * b) * rc;
      const u = urban(px, py);
      if (u >= 0) { known++; urb += u; }
      if (road(px, py, 60)) rds++;
    }
    const bld = blds(x + Math.cos(hd) * rc * 0.5, y + Math.sin(hd) * rc * 0.5, Math.min(300, 1.5 * rc));
    const town = Math.max(known ? urb / known : 0, Math.min(1, bld / 25));
    const hasData = known > 0 || rds > 0 || bld > 0;
    c.score = hasData ? Math.min(1.3, town + 0.25 * rds / P.length + (rds ? 0.02 : 0)) : 0.04;
  }
  // (b) each tornado on the ground within FAR_M: flashes as a Poisson process in its damage path
  function fromTornadoes(now, ctx, born) {
    const car = ctx.car, live = new Set();
    for (const tor of ctx.tornadoes || EMPTY) {
      const dc = Math.hypot(tor.x - car[0], tor.y - car[1]);
      if (dc > FAR_M) continue;
      const V = tor.wind || EF_V[Math.max(0, Math.min(5, tor.ef | 0))];
      if (!(V >= 32)) continue;
      const id = tor.id !== undefined ? tor.id : `${Math.round(tor.x / 2000)},${Math.round(tor.y / 2000)}`;
      live.add(id);
      let c = st.tor.get(id);
      if (!c) { c = { at: -1e9, score: 0, next: 0, px: tor.x, py: tor.y, hd: Math.random() * 6.28 }; st.tor.set(id, c); }
      // its heading: from where it was, else its track
      const mx = tor.x - c.px, my = tor.y - c.py;
      if (Math.hypot(mx, my) > 5) { c.hd = Math.atan2(my, mx); c.px = tor.x; c.py = tor.y; }
      else if (tor.pts && tor.pts.length >= 2) { const p = tor.pts[tor.pts.length - 1], q = tor.pts[tor.pts.length - 2]; if (p[1] !== q[1] || p[2] !== q[2]) c.hd = Math.atan2(p[2] - q[2], p[1] - q[1]); }
      const rc = Math.max(65, Math.min(240, (V - 20) * 2.8));
      if (now - c.at > LAND_MS) { c.at = now; pathScore(c, tor.x, tor.y, c.hd, rc); }
      const sf = Math.max(0.15, Math.min(1.3, (V - 30) / 50));
      let rate = RATE * sf * c.score;
      if (dc < NEAR_DMG_M && window.Damage && Damage.state.fine.size) rate *= NEAR_DMG_K;
      if (rate <= 0) { c.next = 0; continue; }
      if (!c.next || c.next < now - 2000) c.next = now - Math.log(1 - Math.random()) / rate * 1000;
      let budget = 3;
      while (c.next <= now && budget-- > 0) {
        c.next += -Math.log(1 - Math.random()) / rate * 1000;
        // in the path: ahead of and round it, out to ~1.5-3 core radii
        const ahead = rc * 1.5 * Math.random(), ang = Math.random() * 6.2832, rad = rc * (0.3 + 1.2 * Math.sqrt(Math.random()));
        let x = tor.x + Math.cos(c.hd) * ahead + Math.cos(ang) * rad, y = tor.y + Math.sin(c.hd) * ahead + Math.sin(ang) * rad;
        const rd = road(x, y, 40);
        if (rd) { x = rd.x; y = rd.y; }
        const peak = (0.6 + 0.4 * Math.random()) * (0.75 + 0.25 * Math.min(1, (V - 32) / 50));
        born.push(make(now, x, y, gz(ctx.ground, x, y) + 8 + 2 * Math.random(), peak, car));
      }
    }
    for (const id of st.tor.keys()) if (!live.has(id)) st.tor.delete(id);
  }
  const gz = (g, x, y) => { const z = g ? g(x, y) : 0; return Number.isFinite(z) ? z : 0; };

  // once a frame: flashes born and let go; returns those born now
  function step(now, ctx) {
    const born = [], car = ctx.car;
    try { fromDamage(now); } catch (e) { /* (the damage mid-update) */ }
    if (st.pending.length) {
      let w = 0;
      for (const p of st.pending) {
        if (p.at <= now) born.push(make(now, p.x, p.y, gz(ctx.ground, p.x, p.y) + 8 + 2 * Math.random(), p.peak, car));
        else st.pending[w++] = p;
      }
      st.pending.length = w;
    }
    fromTornadoes(now, ctx, born);
    if (st.flashes.length) {
      let w = 0;
      for (const f of st.flashes) if (now - f.t0 <= f.dur) { f.d = Math.hypot(f.x - car[0], f.y - car[1]); st.flashes[w++] = f; }
      st.flashes.length = w;
    }
    while (st.marks.length && now - st.marks[0].t > KEEP_MS) st.marks.shift();
    if (st.marks.length > 400) st.marks.splice(0, st.marks.length - 400);
    st.n = st.flashes.length;
    if (born.length && api.onBorn) { try { api.onBorn(born); } catch (e) { /* (only bookmarks) */ } }
    return born;
  }
  // render.js's lights: at most MAX_LIT lit now, the brightest for their distance first
  function lights(now, eye) {
    if (!st.flashes.length) return [];
    const out = [];
    for (const f of st.flashes) {
      const I = bright(f, now);
      if (I < 0.02) continue;
      const d = Math.hypot(f.x - eye[0], f.y - eye[1], f.z - eye[2]);
      out.push({ x: f.x, y: f.y, z: f.z, I, col: f.col, r: f.r, sp: f.sp, k: I / (1 + d / 3000) });
    }
    if (out.length > 1) out.sort((a, b) => b.k - a.k);
    if (out.length > MAX_LIT) out.length = MAX_LIT;
    return out;
  }
  // the minimap's: the last minute's flashes, age 0..1
  function marks(now) {
    const out = [];
    for (const m of st.marks) { const age = (now - m.t) / KEEP_MS; if (age >= 0 && age <= 1) out.push({ x: m.x, y: m.y, age }); }
    return out;
  }
  const api = { step, lights, marks, bright, state: st, onBorn: null };    // onBorn(born): replay.js's bookmarks
  return api;
})();
window.PowerFlash = PowerFlash;
