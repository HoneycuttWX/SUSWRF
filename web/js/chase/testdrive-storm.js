'use strict';
// Chase mode's test drive (3.3.2-test): a made-up supercell to drive under with no run loaded, so the graphics can
// be tried without running the model.  Nothing here is the model: it is shapes and noise, drawn to look like a
// classic Plains supercell moving northeast:
//  - the updraft tower (tilted downshear, an overshooting top) and the anvil spreading out ahead of it;
//  - the forward flank's rain and hail core north and northeast of the updraft, the hook wrapping round its back,
//    a lowered base with a rotating wall cloud on the hook's tip, a flanking line of towers to the southwest;
//  - a tornado, its funnel in a fine nest as the model's are: by default down a minute after the start and on the
//    ground from then on (setMode('always')), or one every 45 minutes, on the ground for 15 (setMode('cycle')).
//    Settings, "Test storm tornado".
// The same file is the volume's worker (new Worker(this file): builds the cloud box off the page's thread) and, as a
// plain script, TDStorm for the page (the storm's track, the tornado, the air and the lightning at a point).
// Distances in km unless named; the volumes in the server's format (arhtmodelviewer/volume.py, render.js unpack).
const TDStorm = (() => {
  const V = [11.0, 8.0];                              // the storm's motion, m/s (toward the northeast)
  const P0 = [-30.0, -22.0];                          // where its updraft is at t = 0, km from the map's centre
  const LOOP = 7200;                                  // s: then it starts again from the southwest
  const TOR_FIRST = 420, TOR_EVERY = 2700, TOR_LIFE = 900;
  const SP = Math.hypot(V[0], V[1]), F = [V[0] / SP, V[1] / SP], R = [F[1], -F[0]];   // ahead, to its right

  const loopT = t => ((t % LOOP) + LOOP) % LOOP;
  const ALWAYS_AT = 60;                               // 'always': down this long (s) after the storm's start
  let MODE = 'always';
  function setMode(m) { MODE = m === 'cycle' ? 'cycle' : 'always'; }
  // the updraft's centre at model time t (s), km
  function centre(t) { const s = loopT(t) / 1000; return [P0[0] + V[0] * s, P0[1] + V[1] * s]; }
  // the tornado now: { id, x, y (km), wind m/s, k 0..1 (spin-up / rope-out) } or null; the cycle it is in
  function tornado(t) {
    const tl = loopT(t);
    let n, age, k;
    if (MODE === 'always') {
      if (tl < ALWAYS_AT) return null;
      n = 0; age = tl - ALWAYS_AT; k = Math.min(1, age / 90);
    } else {
      if (tl < TOR_FIRST) return null;
      n = Math.floor((tl - TOR_FIRST) / TOR_EVERY); age = tl - TOR_FIRST - n * TOR_EVERY;
      if (age > TOR_LIFE) return null;
      k = Math.min(1, age / 90, (TOR_LIFE - age) / 120);
    }
    const c = centre(t);
    // on the hook's tip, under the wall cloud: behind and right of the updraft, wobbling as it goes
    const wob = 0.25 * Math.sin(age / 37), wob2 = 0.2 * Math.cos(age / 53);
    const a = -1.3 + wob, b = 1.1 + wob2;
    // EF2, EF3, EF1-ish; on the ground all the time: a violent EF5 wedge, 210-225 mph once it has spun up (the user
    // 2026-12-19: "a huge ef5 wedge")
    const peak = MODE === 'always' ? 96 + 4 * Math.sin(age / 400) : [58, 72, 50][n % 3];
    const wind = Math.max(30, peak * (0.55 + 0.45 * k));
    // wedge: 0 a cone, 1 a wedge (from ~170 mph: wider than it is tall, its core ~450 m across the ground)
    const wedge = Math.max(0, Math.min(1, (wind - 75) / 15));
    return { id: 1 + n + 10 * Math.floor(t / LOOP), x: c[0] + F[0] * a + R[0] * b, y: c[1] + F[1] * a + R[1] * b,
             wind, k, age, n, wedge };
  }
  // the next tornado's start (s of model time) after t, and the current cycle's
  function torStart(t) {
    const tl = loopT(t), base = t - tl;
    if (MODE === 'always') return { now: base + ALWAYS_AT, next: base + LOOP + ALWAYS_AT, n: 0, always: true };
    const n = Math.max(0, Math.floor((tl - TOR_FIRST) / TOR_EVERY));
    return { now: base + TOR_FIRST + n * TOR_EVERY, next: base + TOR_FIRST + (n + 1) * TOR_EVERY, n };
  }

  // ---------------------------------------------------------------- noise
  const P = new Uint8Array(512);
  { let s = 1234567; const p = [...Array(256).keys()];
    for (let i = 255; i > 0; i--) { s = (s * 1103515245 + 12345) & 0x7fffffff; const j = s % (i + 1); [p[i], p[j]] = [p[j], p[i]]; }
    for (let i = 0; i < 512; i++) P[i] = p[i & 255]; }
  const fade = t => t * t * (3 - 2 * t);
  function vnoise(x, y, z) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = fade(x - xi), yf = fade(y - yi), zf = fade(z - zi);
    const X = xi & 255, Y = yi & 255, Z = zi & 255;
    const h = (i, j, k) => P[P[P[(X + i) & 255] + ((Y + j) & 255)] + ((Z + k) & 255)] / 255;
    const l = (a, b, t) => a + (b - a) * t;
    return l(l(l(h(0, 0, 0), h(1, 0, 0), xf), l(h(0, 1, 0), h(1, 1, 0), xf), yf),
             l(l(h(0, 0, 1), h(1, 0, 1), xf), l(h(0, 1, 1), h(1, 1, 1), xf), yf), zf);
  }
  // 0..1, about 0.5 on average
  function fbm(x, y, z, oct) {
    let s = 0, a = 0.5, w = 0;
    for (let i = 0; i < oct; i++) { s += a * vnoise(x, y, z); w += a; x *= 2.03; y *= 2.03; z *= 2.03; a *= 0.5; }
    return s / w;
  }
  const sstep = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

  // ---------------------------------------------------------------- the storm's water at a point
  // (x, y km on the map, z km above the ground, t s) -> [cloud g/kg, precipitation g/kg]; fine: the funnel too
  // (worth it only in the tornado's nest)
  function water(x, y, z, t, fine, tor) {
    const c = centre(t), dx = x - c[0], dy = y - c[1];
    const a = dx * F[0] + dy * F[1], b = dx * R[0] + dy * R[1];           // km ahead of the updraft, to its right
    const tm = t / 600;                                                   // the noise's slow change
    let qc = 0, qp = 0;
    // the updraft tower: tilted downshear (ahead) with height, round, from the base to the overshooting top
    if (z > 0.9 && z < 16.5) {
      const ta = a - 0.32 * z, rr = Math.hypot(ta, b);
      const Rz = z < 2 ? 3.6 : z < 9 ? 3.6 + 0.25 * (z - 2) : 5.3 - 0.9 * Math.max(0, z - 11);
      const top = 13.2 + 2.0 * Math.exp(-(rr * rr) / 6.0);                // the overshooting dome
      if (rr < Rz + 2.5 && z < top + 0.6) {
        const n = fbm(x * 0.55 + 3.1, y * 0.55, z * 0.55 - tm, 4);
        const edge = 1 - sstep(Rz - 1.4, Rz + 1.6, rr + (n - 0.5) * 3.2);
        const cap = 1 - sstep(top - 0.6, top + 0.5, z + (n - 0.5) * 1.2);
        const base = sstep(1.05, 1.45, z + (n - 0.5) * 0.3);
        qc = Math.max(qc, 1.8 * edge * cap * base);
      }
    }
    // the anvil: spreading ahead and a little left of the motion, flat on top, thinning far downstream
    if (z > 8.0 && z < 13.6) {
      const aa = a * 0.94 + b * 0.34, bb = -a * 0.34 + b * 0.94;          // turned ~20 deg left
      if (aa > -10 && aa < 85) {
        const half = 7 + 0.42 * Math.max(0, aa) - 0.15 * Math.max(0, -aa) * 4;
        const n = fbm(x * 0.18, y * 0.18 + 7.7, z * 0.4 - tm * 0.5, 4);
        const side = 1 - sstep(half * 0.75, half * 1.05, Math.abs(bb) + (n - 0.5) * 8);
        const topZ = 12.6 - 0.008 * Math.max(0, aa), botZ = 10.2 - 0.9 * Math.exp(-Math.max(0, aa) / 12) + 0.012 * Math.max(0, aa);
        const mam = aa > 8 && aa < 45 ? 0.45 * Math.max(0, fbm(x * 0.9, y * 0.9, 3.3 + tm, 2) - 0.55) * 4 : 0;   // mammatus lobes
        const v = sstep(botZ - mam - 0.2, botZ + 0.4, z + (n - 0.5) * 0.8) * (1 - sstep(topZ - 0.3, topZ + 0.2, z));
        const far = 1 - sstep(40, 85, aa);
        qc = Math.max(qc, 0.4 * side * v * far * (0.6 + 0.8 * n));
      }
    }
    // the base: a broad lowered base round the updraft and over the forward flank, the wall cloud under it
    if (z < 3.2) {
      const fa = a - 3, fb = b + 2.5, br = Math.hypot(fa / 1.5, fb);
      if (br < 11) {
        const n = fbm(x * 0.7 + 11, y * 0.7, z - tm, 3);
        const zb = 1.35 + 0.25 * (n - 0.5);
        const v = sstep(zb - 0.1, zb + 0.15, z) * (1 - sstep(2.3, 3.2, z)) * (1 - sstep(7, 11, br + (n - 0.5) * 3));
        qc = Math.max(qc, 0.9 * v);
      }
      // the wall cloud: rotating, under the updraft's back edge, a tail toward the rain
      const wa = a + 1.3, wb = b - 1.0, wr = Math.hypot(wa, wb);
      if (wr < 4.5 && z > 0.35) {
        const ang = Math.atan2(wb, wa) + t * 0.012, n = fbm(Math.cos(ang) * 2 * wr + 5, Math.sin(ang) * 2 * wr, z * 1.5, 3);
        const zb = 0.62 + 0.12 * wr + (n - 0.5) * 0.25;
        const v = sstep(zb - 0.05, zb + 0.12, z) * (1 - sstep(2.6, 4.2, wr + (n - 0.5) * 1.5));
        qc = Math.max(qc, 1.1 * v * (1 - sstep(1.4, 1.6, z)) + 0.0);
        // the tail cloud, toward the forward flank's rain
        const ta = a - 0.5, tb = b + 2.0, along = ta * 0.7 - tb * 0.7, across = ta * 0.7 + tb * 0.7;
        if (along > 0 && along < 5 && Math.abs(across) < 1.2) qc = Math.max(qc, 0.6 * sstep(0.7 + 0.1 * along, 0.85 + 0.1 * along, z) * (1 - sstep(1.3, 1.5, z)) * (1 - along / 5));
      }
    }
    // the flanking line: towers stepping down to the southwest along the gust front
    if (z > 1.2 && z < 10) {
      const la = a * -0.62 + b * 0.78, lb = a * 0.78 + b * 0.62;           // along the line (to the SW), across
      if (la > 2 && la < 24 && Math.abs(lb) < 4) {
        const k = Math.round((la - 2) / 3.2), ca = 2 + k * 3.2, d = Math.hypot(la - ca, lb * 1.3);
        const h = 9.2 - 0.33 * la + 1.2 * (vnoise(k * 1.7, 2.2, tm) - 0.5), rad = 1.9 - 0.04 * la;
        const n = fbm(x * 0.9, y * 0.9 + 2, z * 0.8 - tm * 2, 3);
        const v = (1 - sstep(rad * 0.6, rad * 1.2, d + (n - 0.5) * 1.5 + Math.max(0, z - h + 1.5) * 0.9)) * sstep(1.3, 1.6, z);
        qc = Math.max(qc, 1.2 * v * (1 - sstep(h - 0.3, h + 0.4, z)));
      }
    }
    // the forward flank's core: rain and hail north and northeast of the updraft, highest by it
    {
      const fa = a - 6.5, fb = b + 6.0, r2 = (fa / 8.5) ** 2 + (fb / 6.0) ** 2;
      if (r2 < 2.4 && z < 10) {
        const n = fbm(x * 0.35 + 20, y * 0.35, z * 0.3 - tm, 4);
        const top = 8.5 - 3.5 * sstep(0, 1.5, r2);
        const v = Math.exp(-r2 * 1.6) * (1 - sstep(top - 1, top, z)) * (0.55 + 0.9 * n);
        qp = Math.max(qp, 3.2 * v);
        if (z > 2 && z < top) qc = Math.max(qc, 0.5 * sstep(0.1, 0.5, v));
      }
      // light rain falling out of the anvil, ahead of the core
      const aa = a * 0.94 + b * 0.34, bb = -a * 0.34 + b * 0.94;
      if (aa > 8 && aa < 30 && Math.abs(bb) < 10 && z < 9) qp = Math.max(qp, 0.06 * (1 - sstep(6, 10, Math.abs(bb))) * (1 - sstep(20, 30, aa)) * fbm(x * 0.4, y * 0.4, 9 + tm, 2) * 2);
    }
    // the hook: rain wrapping round the back of the updraft, cyclonically, ending at the wall cloud
    if (z < 5) {
      const ha = a - 0.3, hb = b - 0.2, hr = Math.hypot(ha, hb);
      let ang = Math.atan2(hb, ha);                                       // 0 ahead, +pi/2 right, +-pi behind
      // from the forward flank's left (-1.2) round the back (+-pi) to the right side's tip (+1.9 rad, behind-right)
      let s = (-ang - 1.2 + 4 * Math.PI) % (2 * Math.PI);                 // 0 at the core, growing round the back
      if (s < 3.5 && hr > 1.2 && hr < 7.5) {
        const rad = 4.6 - 0.85 * s, w = 1.0 + 0.4 * Math.max(0, 3.5 - s);
        const n = fbm(x * 0.8, y * 0.8 + 40, z * 0.5 - tm * 2, 3);
        const v = (1 - sstep(w * 0.4, w, Math.abs(hr - rad) + (n - 0.5) * 1.2)) * (1 - sstep(2.9, 3.5, s)) * (1 - sstep(3.0, 5.0, z));
        // the clear slot: the rear flank's downdraft clears the air round the wall cloud and the tornado, so they are
        // seen with the hook's rain wrapping round outside them
        const wa = a + 1.3, wb = b - 1.0, wr = Math.hypot(wa, wb);
        let cs = sstep(0.5, 1.5, wr);
        // and the inflow side (ahead and right of the wall cloud) open: the tornado is seen from the southeast with
        // the hook's rain wrapping round behind it, as chasers see it
        const ia = (wa + wb) * 0.7071;
        if (ia > -0.3) cs *= 1 - sstep(-0.3, 0.8, ia) * (1 - sstep(3.5, 5.5, wr));
        qp = Math.max(qp, 2.6 * v * cs * (0.6 + 0.7 * n));
      }
    }
    // the tornado: the condensation funnel (only where the nest is fine enough for it); its debris cloud is the page's
    // dust, raised by the nests' wind (vortex, volume)
    if (tor && z < 2.2) {
      const tx = x - tor.x, ty = y - tor.y, zz = Math.max(0, z);
      const lean = 0.12 * zz;                                             // leaning back toward the wall cloud
      const dd = Math.hypot(tx + F[0] * lean, ty + F[1] * lean) * 1000;   // m from its axis
      if (fine && dd < 1500) {
        // a funnel that reads against a bright sky as well as a dark one: dense (the light goes no more than a few
        // metres into it), a sharp, ragged edge, helical bands winding up it, a narrow rope at the ground widening
        // into the wall cloud; the pattern turns slowly (it is made again with each volume, every second or two, and
        // a fast spin would only blur between them)
        const k = tor.k, zw = 0.72;                                       // the wall cloud's base (km)
        const zn = Math.min(1, zz / zw), size = 0.6 + 0.5 * tor.wind / 70;
        // m: at the ground, at the wall cloud; a wedge (tor.wedge) about as wide at the ground as it is tall, ~0.8 km,
        // flaring into a ~1.3 km wall cloud -- inside the 20 m nest (1.2 km each way) even ragged and leaning: at
        // 520 / 900 m its sides ran past the nest and were cut off in straight walls (the user 2026-12-19)
        const wg = tor.wedge || 0;
        const r0 = 38 * size + (400 - 38 * size) * wg, rw = 430 * size + (660 - 430 * size) * wg;
        const rz = r0 + (rw - r0) * Math.pow(zn, 2.4 - 1.6 * wg);
        // (0.15 rad/s: twice that jumped between volumes, several seconds apart -- the page carries it along the nests'
        // wind in between)
        const ang = Math.atan2(ty, tx) - t * 0.15;
        // the bands: a few, winding up counter-clockwise; and finer ragged tufts on the edge
        const band = 0.5 + 0.5 * Math.sin(5 * ang + zz * 1000 / (rz * 0.9 + 40) * 1.6 - t * 0.2);
        const cr = Math.cos(ang), sr = Math.sin(ang);
        const rag = fbm(cr * 2.2 + 9, sr * 2.2, zz * 22 - t * 0.05, 3);
        const tuft = vnoise(cr * 7, sr * 7, zz * 60 + 3);
        // a wedge's side: not a smooth wall but lumpy -- broad lobes ~200 m across (fixed to the tornado), stronger the
        // wider it is (the user 2026-12-19: "the sides look artificial")
        // (kept gentle, slow and two octaves: stronger, faster and finer, they changed from one volume to the next
        // and the sides looked wispy and jumpy -- the user 2026-12-19; a wedge's finer tufts damped for the same)
        const lump = wg > 0 ? fbm(tx * 5 + 3, ty * 5, zz * 5 - t * 0.02, 2) : 0.5;
        const edge = rz * (1 + 0.24 * (1 - 0.5 * wg) * (band - 0.5) + 0.34 * (1 - 0.4 * wg) * (rag - 0.5)
                              + 0.14 * (1 - 0.7 * wg) * (tuft - 0.5) + 0.18 * wg * (lump - 0.5));
        // spin-up: it comes down from the wall cloud as k grows (the dust whirl at the ground first: the page raises
        // the debris cloud itself, from the nests' wind -- no painted blob here)
        const bottom = zw * (1 - Math.min(1, k * 1.15));
        const down = sstep(bottom - 0.03, bottom + 0.04, zz + 0.05 * (rag - 0.5));
        // (a wedge's edge softer: ~80 m of thinning, the cut of a 20 m grid not showing)
        const v = (1 - sstep(edge - 6 - (0.04 + 0.12 * wg) * rz, edge + 6 + 0.05 * wg * rz, dd)) * down;
        // denser in the middle, still dense at the edge; a little thinner where the bands part
        qc = Math.max(qc, (6 + 6 * (1 - Math.min(1, dd / Math.max(1, edge)))) * (0.75 + 0.25 * band) * v);
      }
      // the rain-wrapped curtain round it
      if (dd < 2600 && dd > 1700) qp = Math.max(qp, 0.25 * (1 - Math.abs(dd - 2150) / 450) * fbm(x * 3, y * 3, z * 2 + t * 0.05, 2));
    }
    return [qc, qp];
  }

  // ---------------------------------------------------------------- volumes
  const code = q => (q < 1e-3 ? 0 : Math.max(1, Math.min(255, Math.round((Math.log10(q) + 3) * 40 + 1))));
  // a grid of the box b (km) at time t: nx * ny * nz points, 2 bytes each, x fastest, levels evenly to ztop (km)
  function grid(b, nx, ny, nz, ztop, t, fine, tor) {
    const out = new Uint8Array(nx * ny * nz * 2), dx = (b[2] - b[0]) / nx, dy = (b[3] - b[1]) / ny, dz = ztop / nz;
    const c = centre(t);
    for (let j = 0; j < ny; j++) {
      const y = b[1] + (j + 0.5) * dy;
      for (let i = 0; i < nx; i++) {
        const x = b[0] + (i + 0.5) * dx;
        // nothing past the anvil's reach: the column skipped
        const ddx = x - c[0], ddy = y - c[1], a = ddx * F[0] + ddy * F[1], r = Math.hypot(ddx, ddy);
        if (r > 36 && (a < -5 || r > 95)) continue;
        for (let k = 0; k < nz; k++) {
          const z = (k + 0.5) * dz;
          const w = water(x, y, z, t, fine, tor);
          if (w[0] < 1e-3 && w[1] < 1e-3) continue;
          const o = ((k * ny + j) * nx + i) * 2;
          out[o] = code(w[0]); out[o + 1] = code(w[1]);
        }
      }
    }
    return out;
  }
  // the wind under a grid of nx, ny, nz points over the box b (km) to ztop (km), as volume.py _wind_codes has it: every
  // second point (WIND_STRIDE 2: ceil(n / 2) a side, 2 at least), each the middle of its own cell, 3 bytes a point
  // (east, north, up: m/s x 2 + 128, 1..255; +-63.5 m/s), x fastest; { dims: [wx, wy, wz], data }.  fine: the
  // tornado's gusts too (its nests); not fine (the box): calm (128, volume.py's "no data") where grid() has no cloud
  function windGrid(b, nx, ny, nz, ztop, t, fine, tor) {
    const wx = Math.max(2, Math.ceil(nx / 2)), wy = Math.max(2, Math.ceil(ny / 2)), wz = Math.max(2, Math.ceil(nz / 2));
    const out = new Uint8Array(wx * wy * wz * 3).fill(128), dx = (b[2] - b[0]) / wx, dy = (b[3] - b[1]) / wy, dz = ztop / wz;
    const enc = v => Math.max(1, Math.min(255, Math.round(v * 2 + 128)));
    const c = centre(t);
    for (let j = 0; j < wy; j++) {
      const y = b[1] + (j + 0.5) * dy;
      for (let i = 0; i < wx; i++) {
        const x = b[0] + (i + 0.5) * dx;
        if (!fine) {
          const ddx = x - c[0], ddy = y - c[1], r = Math.hypot(ddx, ddy);
          if (r > 36 && (ddx * F[0] + ddy * F[1] < -5 || r > 95)) continue;
        }
        const low = air(x, y, t, true);                                   // the column's surface air, once
        for (let k = 0; k < wz; k++) {
          const w = wind3(x, y, (k + 0.5) * dz, t, tor, fine, low), o = ((k * wy + j) * wx + i) * 3;
          out[o] = enc(w[0]); out[o + 1] = enc(w[1]); out[o + 2] = enc(w[2]);
        }
      }
    }
    return { dims: [wx, wy, wz], data: out };
  }
  // the box b (km) at time t in the server's volume format, with the tornado's nest when one is in the box, and the
  // wind as volume.py extract(..., wind=True) sends it (chase mode's: the cloud carried along it between volumes,
  // the tornado's dust raised by it): the box's in the header's "wind", each nest's size in its own "wind", the
  // bytes after the nests' points, the box's first
  function volume(b, t, opts = {}) {
    if (opts.mode) setMode(opts.mode);
    const nx = opts.nx || 200, ny = opts.ny || 200, nz = opts.nz || 60, ZT = 18;
    const tor = tornado(t);
    const parts = [grid(b, nx, ny, nz, ZT, t, false, tor)];
    const insets = [], bw = windGrid(b, nx, ny, nz, ZT, t, false, tor), winds = [bw.data];
    if (tor && tor.x > b[0] + 2 && tor.x < b[2] - 2 && tor.y > b[1] + 2 && tor.y < b[3] - 2) {
      // two nests, finest first (render.js): the funnel's own at 20 m (2.4 km across, 1 km up: the EF5 wedge's ~1 km
      // and its debris cloud inside it), then the wall cloud's at 62.5 m (5 km across, 2.4 km up)
      for (const [h, n, inz, izt] of [[1.2, 120, 50, 1.0], [2.5, 80, 40, 2.4]]) {
        const ib = [tor.x - h, tor.y - h, tor.x + h, tor.y + h], iw = windGrid(ib, n, n, inz, izt, t, true, tor);
        parts.push(grid(ib, n, n, inz, izt, t, true, tor));
        winds.push(iw.data);
        insets.push({ box: ib.map(v => v * 1000), nx: n, ny: n, nz: inz, ztop: izt * 1000, dx: 1000 * 2 * h / n, wind: iw.dims });
      }
    }
    parts.push(...winds);
    const head = new TextEncoder().encode(JSON.stringify({
      field: 'cloud', units: 'log10 g/kg', nx, ny, nz, box: b.map(v => v * 1000), ztop: ZT * 1000, scale: 40, offset: 121,
      channels: 2, ground: false, insets, wind: { dims: bw.dims, scale: 2.0, offset: 128.0 }, t, drift: [V[0], V[1]],
      testdrive: true }));
    const len = parts.reduce((s, p) => s + p.length, 0), buf = new Uint8Array(4 + head.length + len);
    new DataView(buf.buffer).setUint32(0, head.length, true);
    buf.set(head, 4);
    let o = 4 + head.length;
    for (const p of parts) { buf.set(p, o); o += p.length; }
    return buf.buffer;
  }

  // ---------------------------------------------------------------- the air and the lightning, for the page
  // the air at (x, y km) at t: { u, v (m/s), gust, t, td (deg C) }; noTor: without the tornado's own winds (wind3
  // adds its fuller vortex)
  function air(x, y, t, noTor) {
    const c = centre(t), dx = x - c[0], dy = y - c[1];
    const a = dx * F[0] + dy * F[1], b = dx * R[0] + dy * R[1];
    // the warm, moist inflow from the south-southeast, faster close in, drawn toward the updraft
    let u = 3, v = 9, T = 30.5, Td = 21.5, gust = 0;
    const r = Math.hypot(dx, dy);
    if (r < 15 && r > 0.1) { const k = 7 * Math.exp(-r / 6); u -= dx / r * k; v -= dy / r * k; }
    // the forward flank's outflow: cool, from the northeast, under the rain
    const ff = Math.exp(-(((a - 6.5) / 9) ** 2 + ((b + 6) / 7) ** 2));
    // the rear flank's downdraft: behind and right, from the west-northwest, gusty and drier
    const rf = Math.exp(-(((a + 3.5) / 4) ** 2 + ((b - 2.5) / 4) ** 2));
    const mix = (k, U, Vv, Tt, D) => { u += (U - u) * k; v += (Vv - v) * k; T += (Tt - T) * k; Td += (D - Td) * k; };
    mix(Math.min(1, ff * 1.3), -9, -7, 21.5, 19.5);
    mix(Math.min(1, rf * 1.2), 17, -6, 25, 17.5);
    gust = Math.hypot(u, v) * (1.25 + 0.6 * rf);
    // the tornado's own winds close to it
    const tor = noTor ? null : tornado(t);
    if (tor) {
      const tx = (x - tor.x) * 1000, ty = (y - tor.y) * 1000, d = Math.hypot(tx, ty), rm = 120;
      if (d < 3000 && d > 1) {
        const vt = tor.wind * (d < rm ? d / rm : Math.pow(rm / d, 0.8));
        u += -ty / d * vt; v += tx / d * vt;                              // counter-clockwise
        u -= tx / d * vt * 0.3; v -= ty / d * vt * 0.3;                   // drawn in
        gust = Math.max(gust, Math.hypot(u, v) * 1.2);
      }
    }
    return { u, v, gust, t: T, td: Td };
  }
  // the lightning: [[x km, y km, flashes/s, z of -15 C m, cloud top m], ...] round the core and the updraft
  function lightning(t) {
    const c = centre(t), out = [];
    const at = (a, b, rate) => out.push([c[0] + F[0] * a + R[0] * b, c[1] + F[1] * a + R[1] * b, rate, 6400, 13500]);
    at(0.5, 0, 0.30); at(2.5, -2, 0.35); at(5, -4.5, 0.30); at(8, -6.5, 0.22); at(11, -7.5, 0.12);
    at(3.5, -6, 0.18); at(-2, 2.5, 0.08); at(15, -6, 0.06); at(22, -5, 0.03);
    return out;
  }
  // ---------------------------------------------------------------- the radar (the minimap's), from the same storm
  // reflectivity (dBZ) at a point: the rain's (43.1 + 17.5 log10 of its water content, g/m3), hail where the core is
  // heaviest, a weak echo off the anvil's ice; null where there is no echo
  function dbz(x, y, z, t, tor) {
    const w = water(x, y, z, t, false, tor), qp = w[1], qc = w[0];
    let Z = 0;
    if (qp > 0.005) {
      let d = 43.1 + 17.5 * Math.log10(1.1 * qp);
      if (qp > 2.5) d += Math.min(10, 6 * (qp - 2.5));                    // hail
      Z += Math.pow(10, d / 10);
    }
    if (qc > 0.05 && z > 7) Z += 3 * qc;
    return Z > 1 ? 10 * Math.log10(Z) : null;
  }
  // the wind (m/s, on the map's grid) at a point: the environment's (backed at the ground, veering and strengthening
  // with height), the mesocyclone round the tilted updraft, the tornado's (vortex); near the ground the air() outflows
  const ENV = [[0, 3, 9], [1, 8, 14], [3, 14, 12], [6, 20, 6], [10, 28, 4], [18, 25, 2]];
  function wind(x, y, z, t, tor) { const w = wind3(x, y, z, t, tor, false); return [w[0], w[1]]; }
  // the same in 3-D: [u east, v north, w up] m/s, ground-relative (the volumes' wind); the storm's updraft and its
  // downdrafts too, and fine: the tornado's gusts (its nests' wind, the dust's); low: air(x, y, t, true) if known
  function wind3(x, y, z, t, tor, fine, low) {
    let u, v;
    if (z < 0.6) { const a = low || air(x, y, t, true); u = a.u; v = a.v; }
    else {
      let k = 0;
      while (k < ENV.length - 2 && z > ENV[k + 1][0]) k++;
      const f = Math.max(0, Math.min(1, (z - ENV[k][0]) / (ENV[k + 1][0] - ENV[k][0])));
      u = ENV[k][1] + (ENV[k + 1][1] - ENV[k][1]) * f; v = ENV[k][2] + (ENV[k + 1][2] - ENV[k][2]) * f;
    }
    // the mesocyclone: counter-clockwise round the updraft (tilted with it), strongest 2-6 km up
    const c = centre(t), mx = x - (c[0] + F[0] * 0.32 * z), my = y - (c[1] + F[1] * 0.32 * z), r = Math.hypot(mx, my);
    if (r > 0.05 && r < 14 && z < 9) {
      const vt = 26 * (r < 3 ? r / 3 : Math.pow(3 / r, 0.9)) * sstep(0, 1.5, z) * (1 - sstep(6, 9, z));
      u += -my / r * vt; v += mx / r * vt;
    }
    // the updraft rising through the tower (from the base, strongest mid-levels), the rear flank's downdraft behind and
    // right of it and the forward flank's under the rain, both spreading out at the ground (air())
    let w = 0;
    if (r < 9 && z > 0.3 && z < 15) w += 32 * Math.exp(-(r * r) / 7.8) * sstep(0.3, 2.5, z) * (1 - sstep(10.5, 14.5, z)) * (0.55 + 0.45 * sstep(2.5, 6, z));
    {
      const dx = x - c[0], dy = y - c[1], a = dx * F[0] + dy * F[1], b = dx * R[0] + dy * R[1];
      const rf = Math.exp(-(((a + 3.5) / 4) ** 2 + ((b - 2.5) / 4) ** 2)), ff = Math.exp(-(((a - 6.5) / 9) ** 2 + ((b + 6) / 7) ** 2));
      const low = sstep(0, 0.6, z);                                       // to nothing at the ground, where it spreads
      w -= (8 * rf * (1 - sstep(2.5, 4.5, z)) + 5 * ff * (1 - sstep(3.5, 6, z))) * low;
    }
    if (tor) {
      const tv = vortex(x, y, z, t, tor, fine);
      if (tv) {
        // close in the air goes with the vortex (its own motion, the storm's), not the inflow round it
        const g = tv[3];
        u += (V[0] - u) * g + tv[0]; v += (V[1] - v) * g + tv[1]; w += tv[2];
      }
    }
    return [u, v, w];
  }
  // the tornado's own wind at (x, y km, z km above the ground) at t, round its axis (leaning back toward the wall
  // cloud as its funnel does: water()): [u, v, w] m/s added to the air round it, and how far (0..1) the air there
  // goes with the vortex; null far from it.  Like a real one's (the radar's and the simulations' picture):
  //  - the swirl: a Burgers-Rott vortex, counter-clockwise, its strongest (tor.wind x k) at rm, 55-120 m with its
  //    strength and widening up into the wall cloud, inside a broader tornado cyclone (0.15 of it, at 600 m); slowed
  //    a little by the ground in the lowest ~50 m, fading out 1.5-3 km up into the mesocyclone;
  //  - the corner flow: the ground's drag on the swirl lets the air in -- radial inflow in the lowest ~150 m,
  //    strongest just outside the core (~0.6 of the swirl at 1.5-2 rm), nothing on the axis, little past ~5 rm;
  //    above it, where the inflow turns up, a weak outflow;
  //  - the updraft: the inflow's air rising in and round the core (~0.55 of the swirl, by rough continuity: 2 r_in
  //    depth v_in / r_core^2) from the ground up through the vortex into the storm's updraft, a ring with a
  //    weak downdraft on the axis aloft in the strong ones (two-cell), a little sinking round it;
  //  - the rear flank's surge wrapping round its south side, gusting (the strongest ground winds outside the core);
  //  - fine: turbulence (fbm, ~+-10-20 % of the wind), turning with the vortex, so the dust it raises is ragged.
  function vortex(x, y, z, t, tor, fine) {
    const zz = Math.max(0, z);
    if (zz > 3.2) return null;
    const lean = 0.12 * zz;
    const tx = (x - tor.x + F[0] * lean) * 1000, ty = (y - tor.y + F[1] * lean) * 1000, r = Math.hypot(tx, ty);
    // the rear flank's surge: centred 0.5 km behind and 0.6 km right of it, from the west-northwest (air()'s)
    const sa = (x - tor.x) * F[0] + (y - tor.y) * F[1] + 0.5, sb = (x - tor.x) * R[0] + (y - tor.y) * R[1] - 0.6;
    const surge = tor.k * Math.exp(-(sa * sa + sb * sb) / 0.45) * (1 - sstep(0.25, 0.8, zz));
    if (r > 3500 && surge < 0.01) return null;
    // (a wedge's radius of the strongest wind ~450 m: its core as wide as its funnel)
    const k = tor.k, Vm = tor.wind * k, rm1 = 55 + 65 * Math.max(0, Math.min(1, (tor.wind - 30) / 42));
    const rm0 = rm1 + (450 - rm1) * (tor.wedge || 0);
    const rm = rm0 * (1 + 0.9 * sstep(0.1, 1.0, zz));
    const ex = r > 0.5 ? tx / r : 0, ey = r > 0.5 ? ty / r : 0;            // outward; counter-clockwise: (-ey, ex)
    const far = 1 - sstep(2500, 3500, r);
    // the swirl
    const burgers = q => (q > 1e-3 ? (1 - Math.exp(-1.256 * q * q)) / (0.715 * q) : 1.756 * q);
    const burg = burgers(r / rm), s6 = r / 600, cyc = 2 * s6 / (1 + s6 * s6);
    const vz = (0.8 + 0.2 * sstep(0, 0.05, zz)) * (1 - 0.15 * sstep(0.2, 1.2, zz)) * (1 - sstep(1.5, 3.0, zz));
    const vt = Vm * (0.92 * burg + 0.15 * cyc) * vz * far;
    // the corner flow's inflow (0.8 of the ground's swirl, none on the axis, dying off past 1.5 rm over 2.5 rm: most
    // of it is drawn in close to the core), the outflow above it
    const g = burgers(r / rm0) * (1 - Math.exp(-((r / (1.2 * rm0)) ** 2))) * Math.exp(-Math.max(0, r - 1.5 * rm0) / (2.5 * rm0));
    const hin = 1 - sstep(0.06, 0.16, zz), hout = sstep(0.12, 0.22, zz) * (1 - sstep(0.35, 0.7, zz));
    const vr = Vm * g * (-0.8 * hin + 0.1 * hout) * far;
    // the updraft: a ring round the core (on the axis in the weaker ones), its foot and the low-level convergence
    const two = sstep(45, 70, tor.wind), up = sstep(0, 0.14, zz) * (1 - sstep(2.0, 3.0, zz)), aloft = sstep(0.15, 0.4, zz);
    const ra = rm * 0.8 * two * aloft, Wm = 0.55 * Vm;
    let w = Wm * up * (Math.exp(-(((r - ra) / (0.9 * rm)) ** 2)) + 0.25 * Math.exp(-((r / (2.5 * rm0)) ** 2)) * (1 - aloft));
    w -= 0.3 * Wm * two * Math.exp(-((r / (0.45 * rm)) ** 2)) * aloft * up;
    w -= 0.05 * Vm * Math.exp(-(((r - 900) / 500) ** 2)) * sstep(0.05, 0.3, zz) * (1 - sstep(1.5, 2.5, zz));
    let u = -ey * vt + ex * vr, v = ex * vt + ey * vr;
    // the surge: 16 m/s at its middle (on top of air()'s rear-flank outflow), slowed a little at the ground, sinking
    // above it
    const sg = 16 * surge * (0.85 + 0.15 * sstep(0, 0.05, zz));
    u += 0.943 * sg; v -= 0.333 * sg; w -= 6 * surge * sstep(0.1, 0.5, zz);
    if (fine) {
      // the gusts: noise turning with the vortex (slowly, as the funnel's bands: the volume comes every second or two;
      // all of it as one, a slower turn further out would wind the noise ever tighter with time) and changing
      const th = (-0.15 * t) % (2 * Math.PI), ct = Math.cos(th), st = Math.sin(th);
      const px = (tx * ct - ty * st) / 90, py = (tx * st + ty * ct) / 90, pz = zz * 1000 / 60 - t * 0.4;
      const S = Math.hypot(u, v) + 4;
      u += 0.6 * S * (fbm(px + 17.3, py, pz, 2) - 0.5);
      v += 0.6 * S * (fbm(px, py + 31.7, pz + 5.1, 2) - 0.5);
      w += 0.25 * S * (fbm(px + 3.9, py + 8.2, pz + 12.6, 2) - 0.5);
    }
    return [u, v, w, k * Math.exp(-((r / 900) ** 2)) * far];
  }
  const dbzCode = d => (d === null || d < 0 ? 0 : Math.max(1, Math.min(255, Math.round(d * 2 + 66))));
  // a gridded product at time t round the storm, in the server's frame format (products.py; minimap.js /api/frame):
  // cref (the column's most), ref1km (1 km up), reflow (250 m up)
  function frame(product, t) {
    const c = centre(t), half = 70, n = 140, tor = tornado(t);
    const b = [c[0] - half, c[1] - half, c[0] + half, c[1] + half], codes = new Uint8Array(n * n), dk = 2 * half / n;
    const levels = product === 'cref' ? Array.from({ length: 22 }, (_, k) => 0.25 + 0.5 * k) : [product === 'ref1km' ? 1.0 : 0.25];
    for (let j = 0; j < n; j++) {                                         // row 0 the south
      const y = b[1] + (j + 0.5) * dk;
      for (let i = 0; i < n; i++) {
        const x = b[0] + (i + 0.5) * dk;
        const dx = x - c[0], dy = y - c[1], a = dx * F[0] + dy * F[1];
        if (Math.hypot(dx, dy) > 36 && a < -5) continue;
        let best = null;
        for (const z of levels) { const d = dbz(x, y, z, t, tor); if (d !== null && (best === null || d > best)) best = d; }
        codes[j * n + i] = dbzCode(best);
      }
    }
    return pack({ t, codec: [2.0, 66.0], product, patches: [{ x0: b[0] * 1000, y0: b[1] * 1000, x1: b[2] * 1000, y1: b[3] * 1000, nx: n, ny: n, offset: 0 }] }, [codes]);
  }
  // the radar's lowest sweep (0.5 deg) at time t from the site at (rx, ry km): REF, VEL (radial wind, away +) or SRV
  // (less the storm's motion), in the server's PPI format (minimap.js /api/ppi); azimuths on the map's grid (conv 0)
  function ppi(rx, ry, t, moment) {
    const nrad = 360, ng = 600, first = 2.0, gate = 0.25, el = 0.5 * Math.PI / 180, tor = tornado(t);
    const codes = new Uint8Array(nrad * ng), c = centre(t), vel = moment !== 'REF', srv = moment === 'SRV';
    for (let k = 0; k < nrad; k++) {
      const az = (k + 0.5) * Math.PI / 180, sx = Math.sin(az), sy = Math.cos(az);
      for (let gi = 0; gi < ng; gi++) {
        const r = first + gi * gate, x = rx + sx * r, y = ry + sy * r;
        const dx = x - c[0], dy = y - c[1], a = dx * F[0] + dy * F[1];
        if (Math.hypot(dx, dy) > 36 && (a < -5 || Math.hypot(dx, dy) > 95)) continue;
        const z = r * Math.sin(el) + r * r / (2 * 8494);                  // the beam's height (4/3 earth)
        const d = dbz(x, y, z, t, tor);
        if (d === null || d < (vel ? 5 : 0)) continue;
        if (!vel) { codes[k * ng + gi] = dbzCode(d); continue; }
        const w = wind(x, y, z, t, tor);
        let vr = w[0] * sx + w[1] * sy;
        if (srv) vr -= V[0] * sx + V[1] * sy;
        codes[k * ng + gi] = Math.max(1, Math.min(255, Math.round(vr * 2 + 128)));
      }
    }
    const head = { x: rx * 1000, y: ry * 1000, nrad, ngate: ng, first: first * 1000, gate: gate * 1000, elev: 0.5, conv: 0,
                   scale: 2.0, offset: vel ? 128.0 : 66.0, moment, t };
    return pack(head, [codes]);
  }
  function pack(head, parts) {
    const h = new TextEncoder().encode(JSON.stringify(head)), len = parts.reduce((s, p) => s + p.length, 0);
    const buf = new Uint8Array(4 + h.length + len);
    new DataView(buf.buffer).setUint32(0, h.length, true);
    buf.set(h, 4);
    let o = 4 + h.length;
    for (const p of parts) { buf.set(p, o); o += p.length; }
    return buf.buffer;
  }

  return { V, F, R, LOOP, centre, tornado, torStart, setMode, frame, ppi, get mode() { return MODE; }, water, volume, air, lightning,
           wind3 };
})();

// as the volume's worker: { id, box (km), t } -> { id, buf }
if (typeof window === 'undefined' && typeof self !== 'undefined') {
  self.onmessage = e => {
    const { id, box, t, opts = {}, kind } = e.data;
    try {
      if (opts.mode) TDStorm.setMode(opts.mode);
      const buf = kind === 'frame' ? TDStorm.frame(opts.product, t)
        : kind === 'ppi' ? TDStorm.ppi(opts.rx, opts.ry, t, opts.moment)
        : TDStorm.volume(box, t, opts);
      self.postMessage({ id, buf }, [buf]);
    } catch (err) { self.postMessage({ id, err: String(err && err.message || err) }); }
  };
}
