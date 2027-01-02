'use strict';
// Chase mode's damage, from the model's own winds: the run's peak 3-s gusts at 10 m where they could do damage
// (arhtmodelviewer/chase.py damage(): each grid's lowest level taken down to 10 m plus its turbulence, 25 m cells
// from the tornado nests), polled as they rise.  Each building's peak gust over its footprint gives its degree of
// damage on the EF scale's tables for its kind; scenery.js builds it so and stops the car accordingly.
// As a tornado hits buildings, trees, farms or fences (or as a building near the car loses more), superficial
// debris particles (shingles, boards, panels, sheet metal, tree branches, foliage, crop/soil clumps) are lofted
// into the vortex proportionally to how much the tornado is hitting, swirling up in its 3-D corner flow and
// centrifuging outward before raining down.  World metres; gusts m/s.
const Damage = (() => {
  const POLL_MS = 1500, BOX_KM = 8, STEP_KM = 2, MAX = 4200, REST_MS = 180000;
  // newly damaged cells burst a frame; pieces past FAR_M from you moved every third frame (by the time since)
  const CELLS_PER_FRAME = 10, FAR_M = 2500;
  // in the air at once from a tornado's own sweep: raised slower over the last 40% toward it, so none is taken out of the air to make
  // room (3.4.9: at 2400 a second a violent one's were gone after 2 s, 26 m up, a flat ring round its foot).  With the
  // small ones on the GPU (render.js gdeb) only the big are left to this
  const AIR = 4000, AIR_GPU = 800, LIFE_MS = 35000;
  const EF_V = [32, 43, 55, 67, 80, 95];               // (a tornado's wind by its EF rating, when it has none)
  const st = { ver: -1, fine: new Map(), coarse: new Map(), cell: [25, 250], busy: false, last: 0, gen: 0, err: '',
               deg: new Map(), debris: [], inst: null, look: null, made: 0, n: 0, newCells: [], cellN: 0, frame: 0,
               // the debris' model clock (advance): integrated (ms), and whether the last frame's clock jumped
               clock: 0, jump: false,
               // for render.js's small debris: the tornadoes raising it now ({ x, y, r m, k 0..1 how much, bld, tree, crop }),
               // and how far this map's ground lies over the model's round the first (3 x 3 points, dx m apart)
               src: [], gfix: null, air: 0,
               // where the damage changed: one entry per gen, [gen, x0, y0, x1, y1] world m (all of it on a reset), the
               // last 64 kept; consumers keep the last gen they saw and redo only what lies in the newer boxes
               dirty: [] };
  // the boxes (world m) changed since gen `since`, merged into one: null when none; [-1e12, ..., 1e12] when too old
  function dirtySince(since) {
    const D = st.dirty;
    if (!D.length || since >= st.gen) return null;
    if (since < D[0][0] - 1) return [-1e12, -1e12, 1e12, 1e12];
    let b = null;
    for (const e of D) if (e[0] > since) b = b ? [Math.min(b[0], e[1]), Math.min(b[1], e[2]), Math.max(b[2], e[3]), Math.max(b[3], e[4])] : e.slice(1);
    return b;
  }
  // degrees of damage by kind (0 house, 1 shop / office, 2 farm / industrial, 3 tall, 4 shed / garage, 5 civic;
  // barns as 4): the expected 3-s gust (mph) at which each of DOD 1..10 is reached
  const DOD = {
    0: [65, 79, 81, 97, 104, 121, 132, 152, 170, 200],      // FR12
    1: [65, 83, 92, 101, 110, 121, 133, 150, 170, 196],     // SRB / SMB
    2: [67, 83, 95, 99, 110, 124, 137, 150, 165, 185],      // MBS
    3: [70, 88, 98, 110, 125, 140, 150, 165, 185, 210],     // ASR / MFR (mid-rise)
    4: [62, 72, 81, 91, 98, 110, 125, 140, 155, 170],       // SBO
    5: [68, 85, 97, 108, 120, 132, 145, 160, 178, 205],     // ES / IB
  };
  const MPH = 2.23694;
  const key = (i, j) => i * 2000003 + j;

  async function poll(x, y) {
    const now = performance.now();
    if (st.busy || now - st.last < POLL_MS) return;
    st.busy = true; st.last = now;
    try {
      const h = BOX_KM / 2, cx = Math.round(x / 1000 / STEP_KM) * STEP_KM, cy = Math.round(y / 1000 / STEP_KM) * STEP_KM;
      const b = [cx - h, cy - h, cx + h, cy + h].map(v => v.toFixed(2));
      const box = b.join(',');
      const since = box === st.box ? st.ver : -1;
      const r = await fetch(`/api/c/damage?x0=${b[0]}&y0=${b[1]}&x1=${b[2]}&y1=${b[3]}&since=${since}`, { headers: window.ChaseAuth ? window.ChaseAuth() : {} });
      if (r.status === 404) { const t = await r.text(); st.err = /no run/.test(t) ? '' : 'damage needs the viewer restarted (new in this version)'; }
      else if (!r.ok) throw new Error(await r.text());
      else {
        const d = await r.json();
        if (d.fine) {
          let changed = false;
          let all = false, bx0 = 1e12, by0 = 1e12, bx1 = -1e12, by1 = -1e12;
          if (d.reset && (since >= 0 || d.ver < st.ver)) {
            changed = st.fine.size > 0 || st.coarse.size > 0;
            all = changed;
            st.fine.clear(); st.coarse.clear(); st.newCells.length = 0;
          }
          st.cell = d.cell;
          const fcell = d.cell[0] || 25;
          for (const [M, cells, isFine] of [[st.fine, d.fine, true], [st.coarse, d.coarse, false]]) for (const [i, j, g] of cells) {
            const k = key(i, j), v = g / 10, prev = M.get(k) || 0;
            if (prev !== v) {
              M.set(k, v);
              changed = true;
              const cs = isFine ? fcell : (d.cell[1] || 250);
              if (i * cs < bx0) bx0 = i * cs; if (j * cs < by0) by0 = j * cs;
              if ((i + 1) * cs > bx1) bx1 = (i + 1) * cs; if ((j + 1) * cs > by1) by1 = (j + 1) * cs;
              // Record newly intensified fine damage cells (when polling incrementally) for burst debris
              if (isFine && !d.reset && since >= 0 && v >= 30 && v > prev + 1.5) {
                // (an even sample of a big update's cells: its first 120, in row order, were one straight-edged strip)
                const c = [(i + 0.5) * fcell, (j + 0.5) * fcell, v, prev, st.clock], C = st.newCells;
                if (!C.length) st.cellN = 0;
                st.cellN++;
                if (C.length < 120) C.push(c);
                else { const r = Math.floor(Math.random() * st.cellN); if (r < 120) C[r] = c; }
              }
            }
          }
          if (changed) {
            st.gen++;
            st.dirty.push(all ? [st.gen, -1e12, -1e12, 1e12, 1e12] : [st.gen, bx0, by0, bx1, by1]);
            if (st.dirty.length > 64) st.dirty.shift();
          }
          st.box = box;
        }
        st.ver = d.ver; st.err = '';
      }
    } catch (e) { st.err = e.message; }
    st.busy = false;
  }

  function gustAt(x, y) {
    const [f, c] = st.cell;
    return Math.max(st.fine.get(key(Math.floor(x / f), Math.floor(y / f))) || 0, st.coarse.get(key(Math.floor(x / c), Math.floor(y / c))) || 0);
  }
  function gustOver(x0, y0, x1, y1) {
    if (!st.fine.size && !st.coarse.size) return 0;
    const [f, c] = st.cell;
    let g = 0;
    for (let i = Math.floor(x0 / f); i <= Math.floor(x1 / f); i++) for (let j = Math.floor(y0 / f); j <= Math.floor(y1 / f); j++) {
      const v = st.fine.get(key(i, j));
      if (v > g) g = v;
    }
    for (let i = Math.floor(x0 / c); i <= Math.floor(x1 / c); i++) for (let j = Math.floor(y0 / c); j <= Math.floor(y1 / c); j++) {
      const v = st.coarse.get(key(i, j));
      if (v > g) g = v;
    }
    return g;
  }
  function degree(kind, gust) {
    const T = DOD[kind] || DOD[0], mph = gust * MPH;
    let d = 0;
    while (d < 10 && mph >= T[d]) d++;
    return d;
  }
  const ef = g => { const m = g * MPH; return m < 65 ? -1 : m < 86 ? 0 : m < 111 ? 1 : m < 136 ? 2 : m < 166 ? 3 : m < 201 ? 4 : 5; };

  // ---------------------------------------------------------------- debris
  // d: the drag per m, rho Cd A / 2m of a tumbling piece from its mass over its area (a shingle ~12 kg/m2, a 2x4 ~19,
  // sheathing ~8, a brick ~120, a limb ~35, foliage ~5): it falls at sqrt(g / d), 9 (foliage) to 40 m/s (a brick)
  const PIECES = [
    { s: [0.45, 0.34, 0.025], k: 0.92, d: 0.055 },  // 0: shingle / light siding (carried high & far)
    { s: [2.5, 0.16, 0.05], k: 0.38, d: 0.035 },    // 1: 2x4 board / stud / rafter
    { s: [1.35, 0.72, 0.03], k: 0.62, d: 0.08 },   // 2: plywood sheathing / roof panel / sheet metal
    { s: [0.52, 0.28, 0.14], k: 0.18, d: 0.006 },   // 3: heavy block / brick / masonry chunk
    { s: [1.9, 0.22, 0.18], k: 0.48, d: 0.02 },    // 4: snapped tree branch / limb
    { s: [0.85, 0.65, 0.45], k: 0.78, d: 0.12 },   // 5: leafy crown / shrub / crop bale cluster
  ];
  // what a piece looks like close by (render.js nearMeshes): its kind above (7: a torn scrap, for the crops' thin ones) +
  // 0..1, which of the kind's shapes and markings.  Counted, not drawn at random: the motion's random numbers stay the same (3.4.11)
  const lookOf = (P, col) => {
    const k = PIECES.indexOf(P), f = (++st.made * 0.6180339887) % 1;
    return k === 0 && CROP_COLS.includes(col) ? 7 + f : k === 2 && WOOD_COLS.includes(col) ? 2.5 + 0.499 * f : k + 0.999 * f;
  };
  const ROOF_COLS = [[0.24, 0.23, 0.22], [0.36, 0.25, 0.20], [0.42, 0.38, 0.34], [0.52, 0.22, 0.18], [0.30, 0.34, 0.38]];
  const WALL_COLS = [[0.82, 0.80, 0.75], [0.68, 0.56, 0.44], [0.58, 0.24, 0.20], [0.72, 0.74, 0.76], [0.62, 0.50, 0.36]];
  const WOOD_COLS = [[0.64, 0.51, 0.35], [0.55, 0.43, 0.29], [0.46, 0.35, 0.24]];
  const TREE_COLS = [[0.34, 0.26, 0.18], [0.28, 0.38, 0.19], [0.38, 0.45, 0.23], [0.42, 0.33, 0.22]];
  const CROP_COLS = [[0.58, 0.50, 0.30], [0.44, 0.38, 0.24], [0.36, 0.42, 0.22], [0.48, 0.40, 0.30]];
  const BRICK = [0.45, 0.4, 0.36];
  const pick = arr => arr[Math.floor(Math.random() * arr.length)];

  // the pieces are kept and used again: none made or thrown away while the debris flies
  const pool = [];
  const rnd = m => (Math.random() - 0.5) * m;
  function piece(P, sc, x, y, z, vx, vy, vz, spin, col) {
    const q = pool.pop() || { p: [0, 0, 0], v: [0, 0, 0], a: [0, 0, 0], w: [0, 0, 0], s: [0, 0, 0], k: 0, d: 0, col: null,
                              look: 0, rest: false, t: 0, born: 0, g: NaN, gx: 0, gy: 0, ph: 0, acc: 0 };
    q.p[0] = x; q.p[1] = y; q.p[2] = z; q.v[0] = vx; q.v[1] = vy; q.v[2] = vz;
    for (let i = 0; i < 3; i++) { q.a[i] = Math.random() * 6.283185; q.w[i] = rnd(spin); q.s[i] = P.s[i] * sc; }
    q.k = P.k; q.d = P.d; q.col = col; q.look = lookOf(P, col); q.rest = false; q.t = q.born = st.clock;
    q.g = NaN; q.ph = (Math.random() * 3) | 0; q.acc = 0;
    st.debris.push(q);
  }
  // all the debris gone (all: false: only what is in the air), and what was still to be thrown up
  function clear(all = true) {
    const D = st.debris;
    let w = 0;
    for (let r = 0; r < D.length; r++) if (!all && D[r].rest) D[w++] = D[r]; else pool.push(D[r]);
    D.length = w; st.newCells.length = 0;
    if (all) { st.n = 0; clockAt = null; backlog = ahead = 0; }
  }
  function trimDebris() {
    const D = st.debris;
    if (D.length <= MAX) return;
    // the resting pieces first so the debris in the air is kept, then the oldest
    let drop = D.length - MAX, w = 0;
    for (let r = 0; r < D.length; r++) { if (drop > 0 && D[r].rest) { drop--; pool.push(D[r]); } else D[w++] = D[r]; }
    D.length = w;
    if (w > MAX) { drop = w - MAX; for (let r = 0; r < w; r++) if (r < drop) pool.push(D[r]); else D[r - drop] = D[r]; D.length = MAX; }
  }

  function shed(b, o, d0, d1, kind, roof, wall, near) {
    if (d1 <= d0 || d1 < 2) return;
    const area = Math.abs((b.x1 - b.x0) * (b.y1 - b.y0));
    let n = Math.round(Math.min(110, area / 20) * (d1 - d0) / 3.5 * (near ? 1 : 0.4));
    for (let k = 0; k < n; k++) {
      const P = PIECES[d1 < 4 ? 0 : d1 < 6 ? (Math.random() < 0.55 ? 0 : 2) : Math.floor(Math.random() * 4)];
      const x = o[0] + b.x0 + Math.random() * (b.x1 - b.x0), y = o[1] + b.y0 + Math.random() * (b.y1 - b.y0);
      const z = b.zb + 0.3 + (b.top - b.zb) * (0.5 + 0.5 * Math.random());
      const sc = 0.75 + 0.65 * Math.random();
      piece(P, sc, x, y, z, rnd(8), rnd(8), 3 + 8 * Math.random(), 14,
            P === PIECES[0] ? roof : P === PIECES[3] ? BRICK : Math.random() < 0.5 ? wall : pick(WOOD_COLS));
    }
    trimDebris();
  }

  // Spawn one superficial debris particle at (x, y, z) matched to the target type ('bld', 'tree', 'crop')
  function spawnPiece(x, y, z, vx, vy, vz, kindTag, scaleBoost = 1) {
    let P, col;
    if (kindTag === 'bld') {
      const r = Math.random();
      const idx = r < 0.38 ? 0 : r < 0.68 ? 1 : r < 0.92 ? 2 : 3;
      P = PIECES[idx];
      col = idx === 0 ? pick(ROOF_COLS) : idx === 1 ? pick(WOOD_COLS) : idx === 2 ? (Math.random() < 0.6 ? pick(WALL_COLS) : pick(WOOD_COLS)) : BRICK;
    } else if (kindTag === 'tree') {
      const idx = Math.random() < 0.62 ? 4 : 5;
      P = PIECES[idx];
      col = idx === 4 ? TREE_COLS[0] : pick(TREE_COLS.slice(1));
    } else {
      const idx = Math.random() < 0.45 ? 0 : Math.random() < 0.75 ? 1 : 5;
      P = PIECES[idx];
      col = pick(CROP_COLS);
    }
    piece(P, (0.75 + 0.75 * Math.random()) * scaleBoost, x, y, z, vx + rnd(6), vy + rnd(6), vz + 2 + 6 * Math.random(), 16, col);
  }

  // The debris on the clock of the picture shown (shown: its model time, s; null: none known, then real, the frame's
  // seconds).  The mix steps back up to 125 ms at each new volume: held there, not lived twice.  What a frame cannot
  // take in (a stall, a volume swapped in at once) is made up over the next ones, so nothing is left behind the
  // tornado; a jump past JUMP_S (a seek, a rollback) drops what is in the air.  Where the picture waits for its next
  // volume while the run goes on (speed: model s a s; 0 paused), up to HELD_S are lived ahead of it, taken off when it
  // moves again: debris does not hang in the air.  Returns the model seconds stepped.
  const JUMP_S = 10, SUB = 1 / 20, SUB_MAX = 6, FRAME_MAX = 1, HELD_S = 3;
  let clockAt = null, backlog = 0, ahead = 0;
  function advance(shown, real, wind, ground, o, tornadoes, hitProbe, volumeWind, speed = 0) {
    let dt = real;
    st.jump = false;
    if (Number.isFinite(shown)) {
      const d = clockAt === null ? real : shown - clockAt;
      if (clockAt === null || d > 0 || d < -JUMP_S) clockAt = shown;
      if (Math.abs(d) > JUMP_S) { st.jump = true; clear(false); backlog = dt = ahead = 0; }
      else if (d > 0) { const lived = Math.min(ahead, d); ahead -= lived; dt = d - lived; }
      else { dt = Math.min(real * speed, Math.max(0, HELD_S - ahead)); ahead += dt; }
    }
    backlog += dt;
    if (backlog > JUMP_S) { st.jump = true; clear(false); backlog = 0; }
    const T = Math.min(FRAME_MAX, backlog), n = Math.min(SUB_MAX, Math.ceil(T / SUB - 1e-6));
    backlog -= T;
    for (let i = 0; i < n; i++) step(T / n, wind, ground, o, tornadoes, hitProbe, volumeWind);
    if (st.jump && !n) step(0, wind, ground, o, NONE, hitProbe, volumeWind);
    return T;
  }
  const NONE = [];
  function groundFix(x, y, ground) {
    const f = st.gfix || (st.gfix = { x: NaN, y: NaN, dx: 500, v: new Float32Array(9), at: 0 }), sx = Math.round(x / 250) * 250, sy = Math.round(y / 250) * 250;
    if (f.x === sx && f.y === sy && st.clock - f.at < 2000 && st.clock >= f.at) return;
    f.x = sx; f.y = sy; f.at = st.clock;
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
      const px = sx + (i - 1) * f.dx, py = sy + (j - 1) * f.dx, d = ground(px, py) - (window.Render.terrain ? window.Render.terrain(px, py) : 0);
      f.v[3 * j + i] = Number.isFinite(d) ? d : 0;
    }
  }

  // step(dt, wind, ground, o, tornadoes, hitProbe):
  // - tornadoes: [{ id, x, y, wind, ef }]
  // - hitProbe(x, y, r): returns { score, bld, tree, crop } measuring how much the tornado is hitting at (x, y)
  // - tornadoes' vx, vy: how they move (m/s), where the wind's grid is too coarse to hold them
  const sampled = [0, 0, 0, 0], CELL_WAIT = 8000;
  function step(dt, wind, ground, o, tornadoes, hitProbe, volumeWind) {
    st.origin = o;
    const now = st.clock += dt * 1000, tors = tornadoes || NONE;
    // (the tracks only say where to look for sources: the wind carries what is in the air, whatever the tracker does)
    st.frame = (st.frame + 1) % 3;
    // 1. Burst debris from newly damaged 25 m fine grid cells (when structures/trees are hit): at most CELLS_PER_FRAME
    // of them a step.  The damage is a second or three ahead of the picture (which blends up to it): a cell waits
    // until the wind shown there is the one that did it, and is forgotten if that never comes
    const NC = st.newCells;
    if (dt > 0 && NC.length) {
      let w = 0, done = 0;
      for (let r = 0; r < NC.length; r++) {
        const c = NC[r], cx = c[0], cy = c[1], gVal = c[2];
        if (done >= CELLS_PER_FRAME) { NC[w++] = c; continue; }
        if (now - c[4] > CELL_WAIT || Math.hypot(cx - o[0], cy - o[1]) > 5500) continue;
        const gz = ground(cx, cy), local = !!volumeWind && volumeWind(cx, cy, gz + 8, sampled, gz);
        const w0 = local ? sampled : wind(cx, cy, gz + 8, sampled);
        if (local && sampled[3] < 150 && Math.hypot(w0[0], w0[1]) < Math.max(22, 0.6 * gVal)) { NC[w++] = c; continue; }
        const wx = w0[0], wy = w0[1], wz = (w0[2] || 0) + 4;
        done++;
        const hit = hitProbe ? hitProbe(cx, cy, 45) : HIT_CELL;
        if (hit.score <= 0.02) continue;
        const count = Math.min(18, Math.round(hit.score * (gVal - Math.max(28, c[3])) * 0.45));
        for (let k = 0; k < count; k++) {
          const vk = 0.2 + 0.6 * Math.random();        // (each its own share of the wind: a cell's do not fly on as one clump)
          const tag = tagOf(hit), th = Math.random() * 6.283185, rad = (st.cell[0] || 25) * 0.6 * Math.sqrt(Math.random());
          const px = cx + rad * Math.cos(th), py = cy + rad * Math.sin(th);
          spawnPiece(px, py, ground(px, py) + 0.4 + Math.random() * (tag === 'crop' ? 0.8 : 6), wx * vk, wy * vk, wz * (0.6 + 0.8 * Math.random()), tag, 1.05);
        }
      }
      NC.length = w;
    }

    const gpu = !!(window.Render && window.Render.gpuDebris && window.Render.gpuDebris()), room = Math.max(0, Math.min(1, 2.5 * (1 - st.air / (gpu ? AIR_GPU : AIR))));
    if (dt > 0) st.src.length = 0;
    // 2. Continuous superficial tornado debris proportional to how much each tornado is currently hitting
    for (let ti = 0; dt > 0 && ti < tors.length; ti++) {
      const tor = tors[ti], distPlayer = Math.hypot(tor.x - o[0], tor.y - o[1]);
      if (distPlayer > 11000) continue;
      const V = tor.wind ?? EF_V[Math.max(0, tor.ef || 0)];
      if (!(V >= 29)) continue;
      const rCore = Math.max(65, Math.min(240, (V - 20) * 2.8));
      const hit = hitProbe ? hitProbe(tor.x, tor.y, rCore) : HIT_TOR;
      if (hit.score <= 0.01) continue;
      // Strength factor (EF0 -> EF5) x how much the tornado is hitting (buildings, trees, farmsteads, crops)
      const vFac = Math.pow(Math.max(0, (V - 27) / 38), 1.45);
      const distFade = distPlayer < 4500 ? 1 : Math.max(0.25, 1 - (distPlayer - 4500) / 6500);
      if (gpu && st.src.length < 2) {
        st.src.push({ x: tor.x, y: tor.y, r: rCore * 1.7, k: Math.min(1, 1.3 * hit.score * vFac), bld: hit.bld, tree: hit.tree, crop: hit.crop });
        if (st.src.length === 1) groundFix(tor.x, tor.y, ground);
      }
      // the ground under the circulation, tried at random over a disc wider than its core (AREA x as big): what comes up is where the wind there is strong enough, not where the tracker puts its middle
      const fine = !!volumeWind && volumeWind(tor.x, tor.y, ground(tor.x, tor.y) + 2, sampled, ground(tor.x, tor.y)) && sampled[3] < 150;
      const AREA = fine ? 2.6 : 1, expect = 165 * hit.score * vFac * distFade * dt * (fine ? 1.6 : 1) * room * (gpu ? 0.3 : 1);
      const nSpawn = Math.floor(expect) + (Math.random() < expect - Math.floor(expect) ? 1 : 0);
      for (let k = 0; k < nSpawn; k++) {
        const ang = Math.random() * 6.283185, ca = Math.cos(ang), sa = Math.sin(ang);
        const rad = fine ? rCore * Math.sqrt(AREA * Math.random()) : rCore * (0.18 + 0.82 * Math.sqrt(Math.random()));
        const px = tor.x + ca * rad, py = tor.y + sa * rad, gz = ground(px, py), tag = tagOf(hit);
        const z = gz + 0.4 + Math.random() * (tag === 'crop' ? 0.8 : 6);
        if (volumeWind && volumeWind(px, py, gz + 2, sampled, gz) && sampled[3] < 150) {
          // Favor the locally damaging side of the resolved circulation.
          // Never seed suspended clusters aloft to match a condensation funnel.
          const speed = Math.hypot(sampled[0], sampled[1]);
          if (speed < 26 + Math.random() * 16) continue;
          spawnPiece(px, py, z, sampled[0] * .65, sampled[1] * .65, Math.max(0, sampled[2]) + 0.18 * speed, tag);
          continue;
        }
        if (fine) continue;                          // (off the fine nest's edge: no made-up vortex beside a real one)
        // Initial cyclonic tangential + inflow + updraft velocity, on the tornado's own motion
        const vt = (tor.anti ? -V : V) * (0.55 + 0.35 * Math.random()), vin = -V * 0.22;
        const vx = -sa * vt + ca * vin + (tor.vx || 0), vy = ca * vt + sa * vin + (tor.vy || 0);
        const vz = (V - 26) * (0.35 + 0.45 * Math.random());
        // Slightly larger visual scale at distance so debris cloud reads clearly from chasing range
        const scBoost = Math.min(1.85, 1.0 + Math.max(0, distPlayer - 400) / 2800) * (tag === 'bld' ? 1.15 : 1.0);
        spawnPiece(px, py, z, vx, vy, vz, tag, scBoost);
      }
    }

    trimDebris();
    const D = st.debris, L = D.length;
    if (!L) { st.n = st.air = 0; return; }
    if (!st.inst || st.inst.length < L * 12) st.inst = new Float32Array(Math.max(L * 1.5 | 0, 256, Math.min(MAX, L * 2)) * 12);
    if (!st.look || st.look.length * 12 < st.inst.length) st.look = new Float32Array(st.inst.length / 12);
    const I = st.inst, FAR2 = FAR_M * FAR_M;
    let n = 0, air = 0;
    for (let r = 0; r < L; r++) {
      const q = D[r], p = q.p, v = q.v, ex = p[0] - o[0], ey = p[1] - o[1], e2 = ex * ex + ey * ey;
      // old and far pieces dropped in place
      if ((q.rest ? now - q.t > REST_MS : now - q.born > LIFE_MS) || e2 > 144e6) { pool.push(q); continue; }
      // (past FAR_M: moved in one step of three, its own, by the time since it last moved)
      let h = 0;
      if (!q.rest) {
        q.acc += dt;
        if (e2 <= FAR2 || q.ph === st.frame) { h = Math.min(0.3, q.acc); q.acc = 0; }
      }
      if (h > 0) {
        // (the ground under it: asked again once it has moved an eighth of its height over it)
        let gz = q.g, hz = p[2] - gz;
        const gx = p[0] - q.gx, gy = p[1] - q.gy;
        if (!(64 * (gx * gx + gy * gy) < hz * hz)) { gz = q.g = ground(p[0], p[1]); q.gx = p[0]; q.gy = p[1]; hz = p[2] - gz; }
        hz = Math.max(0.2, hz);
        const local = !!volumeWind && volumeWind(p[0], p[1], p[2], sampled, gz);
        const w = local ? sampled : wind(p[0], p[1], p[2], sampled);
        // (the wind's drop to the ground under 10 m: the nest's lowest level is no lower)
        const f = local && hz >= 10 ? 1 : Math.min(1.65, Math.pow(hz / 10, 0.14));
        let wx = w[0] * f, wy = w[1] * f, wz = w[2] || 0;

        // 3-D tornado vortex swirl + corner-flow inflow + updraft lofting + upper-level centrifuging
        if (!local || sampled[3] >= 150) for (let ti = 0; ti < tors.length; ti++) {
          const tor = tors[ti], dx = p[0] - tor.x, dy = p[1] - tor.y, rr = Math.hypot(dx, dy);
          if (rr > 520 || rr < 0.5) continue;
          const V = tor.wind ?? EF_V[Math.max(0, tor.ef || 0)];
          if (!(V >= 29)) continue;
          const rmw = Math.max(35, Math.min(130, (V - 20) * 1.45)), x = rr / rmw;
          // Burgers-Rott tangential profile peaking at r = rmw
          const vTheta = (tor.anti ? -V : V) * 1.15 * (2 * x / (1 + x * x)) * Math.exp(-hz / 650);
          // Corner flow: strong radial inflow below 70 m, centrifuging outward above 95 m (heavier pieces centrifuge faster)
          const centrifuging = (1.15 - 0.65 * q.k) * Math.min(1, Math.max(0, (hz - 70) / 140));
          const inflow = Math.max(0, 1 - hz / 85) * (1 / (1 + x * x));
          const vRad = V * (0.28 * centrifuging * Math.min(1.2, x) - 0.36 * inflow);
          const nx = dx / rr, ny = dy / rr, blend = Math.max(0, 1 - rr / 520);
          // (on the tornado's own motion: the coarse wind it stands in for is what moved it)
          wx = wx * (1 - blend) + (-ny * vTheta + nx * vRad + (tor.vx || 0)) * blend;
          wy = wy * (1 - blend) + (nx * vTheta + ny * vRad + (tor.vy || 0)) * blend;
          // Updraft in the vortex annulus, tapering above 280-480 m so debris forms a lofted debris ball and rains out
          const hCap = 180 + (V - 25) * 5.2 * (0.65 + 0.55 * q.k);
          const c = (rr - rmw * 0.75) / (rmw * 1.15);
          wz = Math.max(wz, (V - 24) * 0.68 * Math.exp(-c * c) * Math.max(0, 1 - hz / hCap));
        }

        // drag toward the wind (implicit: never past it, whatever the step), gravity, the lift of a tumbling flat piece
        const rx = wx - v[0], ry = wy - v[1], rz = wz - v[2], K = q.d * h;
        const drag = K * Math.sqrt(rx * rx + ry * ry + rz * rz), g = drag / (1 + drag);
        v[0] += rx * g; v[1] += ry * g;
        v[2] += rz * g + (Math.min(10.5, 0.3 * q.d * (rx * rx + ry * ry)) - 9.81) * h;
        p[0] += v[0] * h; p[1] += v[1] * h; p[2] += v[2] * h;
        q.a[0] += q.w[0] * h; q.a[1] += q.w[1] * h; q.a[2] += q.w[2] * h;
        const half = q.s[2] / 2;
        if (p[2] - gz < 1 + Math.abs(v[0] * h) + Math.abs(v[1] * h)) { gz = q.g = ground(p[0], p[1]); q.gx = p[0]; q.gy = p[1]; }
        if (p[2] <= gz + half) {
          // on the ground: what an impact takes, then sliding friction (both by the second, not by the frame)
          p[2] = gz + half;
          if (now - q.born > 4000) q.born -= 4000 * h;       // (what only skids along behind the tornado is done sooner)
          const hitV = Math.max(0, -v[2]), sp = Math.hypot(v[0], v[1]);
          const keep = (1 - 0.35 * Math.min(1, hitV / 4)) * Math.max(0, 1 - 5 * h / Math.max(sp, 1e-3));
          v[0] *= keep; v[1] *= keep; v[2] = hitV > 1 ? 0.25 * hitV : 0;
          // lies still once the wind there cannot push it along (or the last of a gust has let it go)
          if (sp * keep < 1.5 && q.d * (wx * wx + wy * wy) < 5 && wz < 4) { q.rest = true; q.t = now; q.a[1] = rnd(0.2); q.a[2] = rnd(0.2); }
        }
      }
      const m = 12 * n, s = q.s, c = q.col, a = q.a;
      // (one not moved this step is drawn on its way; each comes and goes over a moment, not in one frame)
      const late = q.rest ? 0 : q.acc, v2 = q.v, w2 = q.w, left = q.rest ? REST_MS - (now - q.t) : LIFE_MS - (now - q.born);
      const z = Math.min(1, 0.2 + (now - q.born) / 250, Math.max(0, left / 1200));
      if (!q.rest) air++;
      I[m] = p[0] + v2[0] * late - o[0]; I[m + 1] = p[1] + v2[1] * late - o[1]; I[m + 2] = p[2] + v2[2] * late;
      I[m + 3] = a[0] + w2[0] * late; I[m + 4] = a[1] + w2[1] * late; I[m + 5] = a[2] + w2[2] * late;
      I[m + 6] = s[0] * z; I[m + 7] = s[1] * z; I[m + 8] = s[2] * z;
      I[m + 9] = c[0]; I[m + 10] = c[1]; I[m + 11] = c[2]; st.look[n] = q.look;
      D[n++] = q;
    }
    D.length = st.n = n; st.air = air;
  }
  const HIT_CELL = { score: 0.35, bld: 0.4, tree: 0.4, crop: 0.2 }, HIT_TOR = { score: 0.3, bld: 0.35, tree: 0.4, crop: 0.25 };
  const tagOf = h => { const u = Math.random() * (h.bld + h.tree + h.crop + 1e-6); return u < h.bld ? 'bld' : u < h.bld + h.tree ? 'tree' : 'crop'; };
  return { poll, gustAt, gustOver, degree, ef, shed, step, advance, clear, dirtySince, state: st, DOD };
})();
window.Damage = Damage;
