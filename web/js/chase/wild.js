'use strict';
// Winter mode and grass fires in chase mode (3.4.13-test; the model's side: winter.py, fire.py): the snow, visibility
// and fire near the car, asked for once a second (/api/c/wild), and what the game and the picture need of them:
//   snow     { vis km, snow cm, q g/kg falling, blow } or null       surface(): the ground's grip under snow
//   front()  the fire's edge now, as short pieces [x0, y0, x1, y1, flame height m, rate m/s], from the arrival times
//   smokeAt  the smoke's extinction (1/m) at a point, from the model's own smoke (smoke.py): its last two pictures are
//            fetched here (/api/c/smoke, one each 5 s of model time) and drawn by wildfx.js
//   view()   everything wildfx.js draws
// /chase?scene=snow and ?scene=fire show each with no run: a made-up whiteout, and fire.py's own spread in a made-up
// wind that shifts after seven minutes.
const Wild = (() => {
  const scene = new URLSearchParams(location.search).get('scene');
  const demo = scene === 'snow' || scene === 'fire' ? scene : '';
  const S = { snow: null, fire: null, grid: null, ver: -1, busy: false, at: 0, got: 0, t: 0, runId: null, seg: [], segT: -1,
              demoXY: null, texKey: 0, said: null, heat: 0, dead: false, near: null, smoke: 0,
              pics: [], sBusy: false, sAt: 0, picN: 0 };
  const clock = speed => S.t + Math.min(10, (performance.now() - S.got) / 1000 * speed);      // the model's time now
  let speed = 1;

  async function poll(api, x, y, run, sp) {
    if (S.busy || performance.now() - S.at < 1000) return;
    speed = demo ? 1 : sp;
    if (run !== S.runId) { S.runId = run; S.fire = S.grid = S.snow = null; S.ver = -1; S.seg = []; S.pics = []; S.fk = S.fc = 0; }
    if (demo === 'snow') { S.snow = demoSnow(); S.t = S.got = 0; return; }
    if (!demo && !run) return;
    S.busy = true; S.at = performance.now();
    try {
      if (demo && !S.demoXY) S.demoXY = [x - 1500, y - 1100];
      const p = demo ? S.demoXY : [x, y];
      const r = await api(`/api/c/wild?x=${p[0].toFixed(1)}&y=${p[1].toFixed(1)}&v=${S.ver}${demo ? '&demo=1' : ''}`);
      if (r.ok) {
        const d = await r.json();
        S.snow = d.winter || null;
        S.fire = d.fire || null;
        if (S.fire) {
          S.t = S.fire.t; S.got = performance.now();
          if (S.fire.grid) { S.grid = unpack(S.fire.grid); S.texKey++; }
          S.ver = S.fire.ver;
        } else { S.grid = null; S.ver = -1; S.seg = []; S.pics = []; }
      }
    } catch (e) { /* the next one */ }
    S.busy = false;
    if (S.fire) pollSmoke(api, run);
  }
  async function pollSmoke(api, run) {
    if (S.sBusy || performance.now() - S.sAt < 950) return;
    S.sBusy = true; S.sAt = performance.now();
    const last = S.pics[S.pics.length - 1];
    try {
      const r = await api(`/api/c/smoke?have=${last ? last.t : -1}${demo ? '&demo=1' : ''}`);
      if (r.status === 200) {
        const p = unpackSmoke(await r.arrayBuffer());
        if (S.fire && run === S.runId) take(p);
      }
    } catch (e) { /* the next one */ }
    S.sBusy = false;
  }
  // the newest two pictures; one from before them (a replay taken back) or long after starts afresh
  function take(p) {
    const last = S.pics[S.pics.length - 1];
    p.got = performance.now(); p.id = ++S.picN;
    S.pics = last && p.t > last.t && p.t - last.t < 120 ? [last, p] : [p];
  }
  // smoke.py packet(): a JSON header, a byte a cell (x fastest), a byte a column of the fire's light
  function unpackSmoke(buf) {
    const n = new DataView(buf).getUint32(0, true), h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))), N = h.nx * h.ny * h.nz;
    return { ...h, q: new Uint8Array(buf, 4 + n, N), glow: new Uint8Array(buf, 4 + n + N, h.nx * h.ny) };
  }
  function demoSnow() {                               // a ground blizzard with heavier bursts passing
    const t = performance.now() / 1000, k = 0.5 + 0.5 * Math.sin(t / 19) * Math.sin(t / 7.3 + 1);
    return { vis: 0.09 + 0.5 * k * k, blow: 8, snow: 14, q: 0.9 - 0.5 * k, wind: 17, t: -9 };
  }
  // what the air is in a scene (game.js weather(), as st.fake)
  function fake() {
    if (demo === 'snow') return { wind: [13, -9], gust: 22, t: -9, td: -11, rain: 0.75, dust: 0, hail: 0 };
    if (demo === 'fire' && S.fire) return { wind: [S.fire.u, S.fire.v], gust: 17, t: 33, td: -1, rain: 0, dust: 0.12, hail: 0 };
    return demo === 'fire' ? { wind: [8.5, 8.5], gust: 17, t: 33, td: -1, rain: 0, dust: 0.12, hail: 0 } : null;
  }
  function unpack(g) {
    const b = atob(g.arr), a = new Float32Array(g.nx * g.ny);
    for (let i = 0; i < a.length; i++) { const c = b.charCodeAt(2 * i) | b.charCodeAt(2 * i + 1) << 8; a[i] = c ? g.t0 + (c - 1) * g.tick : -1; }
    return { ...g, a, crown: g.crown ? Uint8Array.from(atob(g.crown), c => c.charCodeAt(0)) : null, cell: S.fire.cell };
  }

  // ---------------------------------------------------------------- the fire's edge
  // flames (m) of a front going at ros (m/s) with the share c of the crowns alight (fire.py _read)
  function flameOf(ros, c) {
    const f = S.fire, h = (f.fk || S.fk || 0) * Math.pow(ros, 0.46);
    return c > 0 ? h + c * Math.max(0, (f.fc || 0) * Math.pow(ros, 2 / 3) - h) : h;
  }
  // the line where the arrival time is now, between cell centres (marching squares); a corner not burnt yet is given
  // twice the time its burnt neighbour has had, so the line stands part way to it
  function trace(t, cx, cy, far) {
    const g = S.grid, out = [];
    if (!g || !S.fire) return out;
    const c = g.cell, head = Math.max(0.2, S.fire.ros), T = [0, 0, 0, 0], at = (i, j) => (i < 0 || j < 0 || i >= g.nx || j >= g.ny ? -1 : g.a[j * g.nx + i]);
    const i0 = Math.max(-1, Math.floor((cx - far - g.x0) / c)), i1 = Math.min(g.nx - 1, Math.ceil((cx + far - g.x0) / c));
    const j0 = Math.max(-1, Math.floor((cy - far - g.y0) / c)), j1 = Math.min(g.ny - 1, Math.ceil((cy + far - g.y0) / c));
    const crownAt = (i, j) => { let m = 0; for (let k = 0; k < 4; k++) { const p = i + (k & 1), q = j + (k >> 1); if (at(p, q) >= 0 && at(p, q) <= t) m = Math.max(m, g.crown[q * g.nx + p]); } return m / 255; };
    const P = [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      let nb = 0, last = -1, open = 0;
      for (let k = 0; k < 4; k++) { T[k] = at(i + P[k][0], j + P[k][1]); if (T[k] >= 0 && T[k] <= t) { nb++; last = Math.max(last, T[k]); } else open++; }
      if (!nb || !open) continue;
      const age = t - last;
      if (age > 5400) continue;
      let gap = Math.max(17, 2 * age);
      for (let k = 0; k < 4; k++) { if (T[k] < 0) T[k] = last + gap; else if (T[k] > t) gap = Math.min(gap, Math.max(4, T[k] - last)); }
      const q = [];
      for (let k = 0; k < 4; k++) {
        const a = T[k], b = T[(k + 1) % 4];
        if ((a <= t) === (b <= t)) continue;
        const f = (t - a) / (b - a), A = P[k], B = P[(k + 1) % 4];
        q.push([g.x0 + (i + 0.5 + A[0] + (B[0] - A[0]) * f) * c, g.y0 + (j + 0.5 + A[1] + (B[1] - A[1]) * f) * c]);
      }
      const ros = Math.min(head * 1.2, c / gap), cr = g.crown ? crownAt(i, j) : 0, h = Math.max(0.4, g.crown ? flameOf(ros, cr) : S.fire.flame_m * Math.pow(ros / head, 0.46));
      for (let k = 0; k + 1 < q.length; k += 2) out.push([q[k][0], q[k][1], q[k + 1][0], q[k + 1][1], h, ros, cr]);
    }
    return out;
  }
  function front(cx, cy) {
    const now = performance.now();
    if (now - S.segT > 300) { S.segT = now; S.seg = trace(clock(speed), cx, cy, 7000); }
    return S.seg;
  }
  const burntAt = (x, y) => {
    const g = S.grid;
    if (!g) return false;
    const i = Math.floor((x - g.x0) / g.cell), j = Math.floor((y - g.y0) / g.cell), a = i < 0 || j < 0 || i >= g.nx || j >= g.ny ? -1 : g.a[j * g.nx + i];
    return a >= 0 && a <= clock(speed);
  };
  // when the fire came and how high its flames were (m), for the trees and the grass (worldlink.js burn): at(x, y, out, o).
  // The rate from the earlier neighbours' times alone, so what a cell got does not change as the fire goes on.
  function burnMap() {
    const g = S.grid, f = S.fire;
    if (!g || !f) return null;
    if (f.fk) S.fk = Math.max(S.fk || 0, f.fk);
    else if (f.ros > 0.05) S.fk = Math.max(S.fk || 0, f.flame_m / Math.pow(f.ros, 0.46));
    S.fc = Math.max(S.fc || 0, f.fc || 0);
    const A = g.a, X = g.nx, Y = g.ny, c = g.cell, fk = S.fk || 0, C = g.crown, fc = S.fc;
    return { key: `${S.runId}|${S.texKey}`, cell: c, x0: g.x0, y0: g.y0, fk, t: clock(speed), at(x, y, out, o) {
      const i = Math.floor((x - g.x0) / c), j = Math.floor((y - g.y0) / c), k = j * X + i;
      out[o] = -1; out[o + 1] = 0;
      if (i < 0 || j < 0 || i >= X || j >= Y || !(A[k] >= 0)) return;
      const t = A[k], e = (q, ok) => (ok && A[q] >= 0 && A[q] < t ? t - A[q] : 0);
      const dx = Math.max(e(k - 1, i > 0), e(k + 1, i < X - 1)), dy = Math.max(e(k - X, j > 0), e(k + X, j < Y - 1));
      const ros = dx + dy > 0 ? Math.min(6, c / Math.hypot(dx, dy)) : 0.3;
      const h = fk * Math.pow(ros, 0.46);
      out[o] = t; out[o + 1] = C && C[k] ? h + C[k] / 255 * Math.max(0, fc * Math.pow(ros, 2 / 3) - h) : h;
    } };
  }
  // the smoke's extinction (1/m) at a point z m above the ground, in the last picture (between the cells' middles)
  function smokeAt(x, y, z) {
    const p = S.pics[S.pics.length - 1];
    if (!p || z < 0) return 0;
    const gx = (x - p.x0) / p.dx - 0.5, gy = (y - p.y0) / p.dx - 0.5, gz = Math.max(0, Math.log(1 + z * (p.r - 1) / p.dz0) / Math.log(p.r) - 0.5);
    if (gx < -0.5 || gy < -0.5 || gx > p.nx - 0.5 || gy > p.ny - 0.5 || gz > p.nz - 0.5) return 0;
    const i = Math.floor(gx), j = Math.floor(gy), k = Math.floor(gz);
    let e = 0;
    for (let c = 0; c < 8; c++) {
      const a = i + (c & 1), b = j + (c >> 1 & 1), d = k + (c >> 2);
      const w = (c & 1 ? gx - i : 1 - gx + i) * (c & 2 ? gy - j : 1 - gy + j) * (c & 4 ? gz - k : 1 - gz + k);
      const v = w > 0 && a >= 0 && b >= 0 && a < p.nx && b < p.ny && d < p.nz ? p.q[(d * p.ny + b) * p.nx + a] : 0;
      if (v) e += w * p.lo * (Math.pow(2, (v - 1) / p.k) - 1);
    }
    if (e > 0 && z < 150) {                              // (clear air drawn in under it by the flames: wildfx.js lift)
      let f = 0, n = 0;
      for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) { const q = Math.round(gx) + a, r = Math.round(gy) + b; if (q >= 0 && r >= 0 && q < p.nx && r < p.ny) { f += p.glow[r * p.nx + q]; n++; } }
      const s = (v, a, b) => { const k = Math.max(0, Math.min(1, (v - a) / (b - a))); return k * k * (3 - 2 * k); };
      e *= 1 - 0.93 * s(f / Math.max(n, 1) / 255, 0.01, 0.06) * (1 - s(z, 12, 150));
    }
    return e * p.ext;
  }

  // ---------------------------------------------------------------- driving
  // the ground's grip under snow: packed snow with icy patches on a road, soft snow that drags off it
  // (mu: the tyres multiply it by about 1.25, carphys.js, so 0.24 is a friction of 0.3)
  const ROADS = { snowroad: { name: 'Snowy road', mu: 0.24, crr: 0.02, kpk: 0.2, apk: 0.2, C: 1.15, rough: 0 },
                  ice: { name: 'Ice', mu: 0.1, crr: 0.012, kpk: 0.12, apk: 0.13, C: 1.1, rough: 0 },
                  snow: { name: 'Snow', mu: 0.3, crr: 0.07, crrV: 12, kpk: 0.22, apk: 0.22, C: 1.15, rough: 0.03 },
                  deep: { name: 'Deep snow', mu: 0.32, crr: 0.15, crrV: 6, kpk: 0.24, apk: 0.24, C: 1.12, rough: 0.04 } };
  const NOT = new Set(['water', 'marsh', 'wood']);
  function surface(key, paved, x, y, noise) {
    const w = S.snow;
    if (!w || w.snow < 0.5 || NOT.has(key)) return null;
    if (paved) return noise(x / 23 + 11, y / 23 - 5) > 0.7 ? ROADS.ice : ROADS.snowroad;
    return w.snow > 20 ? ROADS.deep : ROADS.snow;
  }

  // every frame: how near the fire is, the smoke at the car, its heat.  Returns something to say, or null
  function step(dt, x, y, z, u, v, inCar) {
    if (!S.fire || !S.grid) { S.near = null; S.smoke = 0; S.heat = Math.max(0, S.heat - dt / 20); return null; }
    let best = null, d0 = 1e9;
    for (const s of front(x, y)) {
      const ex = s[2] - s[0], ey = s[3] - s[1], L = ex * ex + ey * ey, f = L > 0 ? Math.max(0, Math.min(1, ((x - s[0]) * ex + (y - s[1]) * ey) / L)) : 0;
      const qx = s[0] + ex * f, qy = s[1] + ey * f, d = Math.hypot(qx - x, qy - y);
      if (d < d0) { d0 = d; best = { x: qx, y: qy, d, h: s[4], ros: s[5], crown: s[6] > 0.3, inside: false }; }
    }
    if (best) {
      best.inside = burntAt(x, y);
      // coming at you: you stand on unburnt ground downwind of that piece
      const W = Math.hypot(u, v) || 1;
      best.toward = !best.inside && best.d > 1 && ((x - best.x) * u + (y - best.y) * v) / (best.d * W) > 0.5;
    }
    S.near = best;
    S.smoke += (smokeAt(x, y, 1.5) - S.smoke) * Math.min(1, dt * 1.5);
    const hot = best && best.d < 4 + 1.5 * best.h ? Math.min(1, best.h / 5) : 0;
    S.heat = Math.max(0, Math.min(1, S.heat + (hot > 0 ? dt * hot / 9 : -dt / 25)));
    if (S.heat >= 1 && inCar && !S.dead) { S.dead = true; return ['The fire stopped the engine! Press R to start again on the road', 8000]; }
    if (hot > 0.2 && S.heat > 0.25 && S.said !== 'hot') { S.said = 'hot'; return ['The flames are on you: drive onto the burnt ground, or away across the wind', 5000]; }
    if (S.heat === 0 && S.said === 'hot') S.said = null;
    const f = S.fire;
    if (f.shift && f.shift.t !== S.shiftT && f.t - f.shift.t < 900) {
      S.shiftT = f.shift.t;
      return [`WIND SHIFT over the fire: now from ${compass(f.shift.wdir)}. Its flank is the new head`, 9000];
    }
    return null;
  }
  const compass = a => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(a / 45) % 8];
  const reset = () => { S.dead = false; S.heat = 0; S.said = null; };
  const power = () => (S.dead ? 0 : 1 - 0.5 * S.heat);

  const sight = (m, mph) => (mph ? (m < 640 ? `${Math.max(10, Math.round(m * 3.281 / 50) * 50)} ft` : `${(m / 1609).toFixed(1)} mi`) : m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`);
  function lines(mph, bearing, x, y) {
    const out = [], w = S.snow, n = S.near;
    if (w) {
      const v = w.vis, far = mph ? (v < 0.4 ? `${Math.round(v * 3281 / 50) * 50} ft` : `${(v / 1.609).toFixed(v < 5 ? 1 : 0)} mi`) : v < 1 ? `${Math.round(v * 100) * 10} m` : `${v.toFixed(0)} km`;
      out.push(`${v < 0.2 ? 'WHITEOUT · visibility' : 'Visibility'} ${far} · snow ${mph ? `${(w.snow / 2.54).toFixed(1)} in` : `${w.snow.toFixed(0)} cm`}`);
    }
    if (n && S.fire) {
      const d = mph ? (n.d < 400 ? `${Math.round(n.d * 3.281 / 10) * 10} ft` : `${(n.d / 1609).toFixed(1)} mi`) : n.d < 1000 ? `${Math.round(n.d / 10) * 10} m` : `${(n.d / 1000).toFixed(1)} km`;
      out.push(`${n.crown ? 'Crown fire' : 'Fire'} ${d} ${bearing(n.x - x, n.y - y)}${n.inside ? ' · you are on burnt ground' : n.toward ? ` · COMING YOUR WAY at ${mph ? `${Math.round(n.ros * 2.237)} mph` : `${Math.round(n.ros * 3.6)} km/h`}` : ''}${S.smoke > 0.002 ? ` · in the smoke, visibility ${sight(3.912 / S.smoke, mph)}` : ''}`);
    }
    return out;
  }

  // what wildfx.js draws, or null: { fog: { k 1/m, top m, col }, snow 0..1, scar, seg (the flames),
  // smoke (the pictures), wind }
  function view(eye, u, v, night) {
    const w = S.snow, L = 0.05 + 0.95 * (night ? night.dayK : 1);
    if (!w && !S.fire) return null;
    const out = { snow: 0, fog: null, L, wind: [u, v], t: clock(speed) };
    let k = 0;
    if (w) {
      out.snow = Math.max(0, Math.min(1, (w.snow - 0.2) / 4));
      if (w.vis < 40) k = 3.912 / (w.vis * 1000);
      out.top = w.q > 0.05 ? 1500 : 120;
    }
    if (S.fire) {
      if (S.grid) out.scar = { ...S.grid, key: S.texKey };
      out.seg = front(eye[0], eye[1]); out.burnt = burntAt;
      if (S.pics.length) { out.smoke = S.pics; out.rate = Math.min(12, speed); }
    }
    if (k > 5e-5) out.fog = { k, top: out.top, col: [0.80 * L, 0.83 * L, 0.87 * L] };
    return out;
  }
  return { S, demo, poll, fake, step, view, lines, surface, reset, power, burnMap, burntAt, smokeAt, ROADS, _trace: trace, _unpack: unpack, _unpackSmoke: unpackSmoke, _take: take, compass };
})();
if (typeof window !== 'undefined') window.Wild = Wild;
if (typeof module !== 'undefined') module.exports = Wild;
