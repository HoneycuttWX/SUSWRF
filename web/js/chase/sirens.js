'use strict';
// Chase mode's tornado sirens (3.4.9): every Census town of 200 or more has siren stations on a staggered grid, about
// 1.6 km apart, from its centre out to its edge (more in a bigger town, always one).  The layout comes from the town's
// name and place alone, so every player hears and sees the same ones.  A station sounds while an active tornado warning
// covers it: 3 minutes in every 5 of the storm's time since the warning came in; all the time when the run is played
// faster than 4x; not in a paused replay.  Each is quieter and duller with distance, carried by the wind, gone past
// about 7 km; the loudest VOICES are played (sound.js sirens).  World metres.
const Sirens = (() => {
  const GAP = 1600, REACH = 7000, VOICES = 6, SEE = 1500, ON_S = 180, EVERY_S = 300, UP_S = 5, DOWN_S = 12, SWEEP = 0.75;
  const HEAR = 0.004;                                      // quieter than this: no voice
  const st = { towns: null, src: null, layouts: new Map(), near: [], at: null, heard: [], sounding: 0, clock: 0 };
  const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  function hash(s) {                                       // (FNV-1a)
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13;
    return h >>> 0;
  }
  const radius = pop => 18 * Math.sqrt(Math.max(0, pop));  // m: about 1000 people a km2

  // a town's stations: { x, y: [km] name, pop } -> [{ id, x, y m, town, ph 0..1, tune }]
  function layout(town) {
    const key = `${town.name}|${town.x}|${town.y}`;
    const h = hash(key), a = (h % 1000) / 1000 * Math.PI / 3, ca = Math.cos(a), sa = Math.sin(a);
    const R = radius(town.pop), row = GAP * Math.sqrt(3) / 2, n = Math.ceil(R / row), out = [];
    for (let j = -n; j <= n; j++) for (let i = -n - 1; i <= n + 1; i++) {
      const u = (i + (j & 1 ? 0.5 : 0)) * GAP, v = j * row;
      if ((i || j) && u * u + v * v > R * R) continue;
      const q = hash(`${key}|${i}|${j}`);
      out.push({ id: `${key}|${i}|${j}`, x: town.x * 1000 + u * ca - v * sa, y: town.y * 1000 + u * sa + v * ca, town: town.name,
                 ph: (q & 1023) / 1024, tune: 0.985 + 0.03 * ((q >>> 10) & 1023) / 1023, rev: 0, on: false, pole: null, tryAt: 0 });
    }
    return out;
  }

  function setTowns(list) {
    if (list === st.src) return;
    st.src = list; st.towns = Array.isArray(list) ? list.filter(t => t && t.pop >= 200 && isFinite(t.x) && isFinite(t.y)) : [];
    st.layouts.clear(); st.near = []; st.at = null; st.heard = [];
  }
  // the stations within reach of x, y; looked for again once it has moved 300 m
  const MARGIN = 300, KEEP_M = 13000;                      // (KEEP_M: as far as the minimap at 25 km shows)
  function gather(x, y) {
    if (!st.towns) return st.near;
    if (st.at && Math.hypot(x - st.at[0], y - st.at[1]) < MARGIN) return st.near;
    st.at = [x, y];
    const lim = KEEP_M + MARGIN, was = new Set(st.near), out = [], used = new Set();
    for (const t of st.towns) {
      const d = Math.hypot(t.x * 1000 - x, t.y * 1000 - y);
      if (d > lim + radius(t.pop)) continue;
      let L = st.layouts.get(t);
      if (!L) st.layouts.set(t, L = layout(t));
      used.add(t);
      for (const s of L) if (Math.hypot(s.x - x, s.y - y) < lim) out.push(s);
    }
    for (const t of [...st.layouts.keys()]) if (!used.has(t)) st.layouts.delete(t);
    const now = new Set(out);
    for (const s of was) if (!now.has(s)) { s.rev = 0; s.on = false; }
    return (st.near = out);
  }

  function inside(poly, xk, yk) {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > yk) !== (yj > yk) && xk < (xj - xi) * (yk - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  // in the sounding part of its cycle at model time t; speed: model s a s
  function cycleOn(t0, t, speed) {
    if (speed > 4 || !Number.isFinite(t0) || !Number.isFinite(t)) return true;
    return (((t - t0) % EVERY_S) + EVERY_S) % EVERY_S < ON_S;
  }
  // how loud a full-speed station is d m away (0..1), along: the wind from it toward the listener (m/s)
  function level(d, along = 0) {
    const e = d * Math.max(0.6, Math.min(1.8, 1 - 0.02 * along));
    return 0.9 / (1 + Math.pow(e / 260, 1.25)) * (1 - smooth(REACH * 0.6, REACH, e));
  }
  const horn = (s, clock) => s.ph * 6.283185 + clock * SWEEP;  // where its horn points (rad)

  // o: { x, y, z the listener, yaw where it looks, warnings, t model s, speed, paused, u, v wind m/s }
  // -> the voices for Sound.sirens: [{ id, g, lp Hz, rev 0..1, tune, pan -1..1 }], the loudest first
  let covAt = 0;
  function step(dt, o) {
    st.clock += dt;
    const L = gather(o.x, o.y), heard = [];
    covAt -= dt;
    if (covAt <= 0) {                                      // which are covered: four times a second
      covAt = 0.25;
      const W = [];
      if (!o.paused) for (const w of o.warnings || []) if (w.kind === 'TOR' && w.active && w.poly && cycleOn(w.t0, o.t, o.speed)) W.push(w);
      st.sounding = 0;
      for (const s of L) { s.on = W.some(w => inside(w.poly, s.x / 1000, s.y / 1000)); if (s.on) st.sounding++; }
    }
    for (const s of L) {
      s.rev = s.on ? Math.min(1, s.rev + dt / UP_S) : Math.max(0, s.rev - dt / DOWN_S);
      if (s.rev <= 0) continue;
      const p = s.pole || s, dx = o.x - p.x, dy = o.y - p.y, d = Math.max(1, Math.hypot(dx, dy, (s.pole ? s.pole.z + 13 : o.z || 0) - (o.z || 0)));
      if (d > REACH * 1.7) continue;
      const g0 = level(d, ((o.u || 0) * dx + (o.v || 0) * dy) / d);
      if (g0 * s.rev < HEAR) continue;
      const beam = Math.max(0, Math.cos(horn(s, st.clock) - Math.atan2(dy, dx)));   // its horn swinging past you
      const g = g0 * s.rev * (0.35 + 0.65 * beam * beam);
      const side = (-dx * Math.sin(o.yaw) + dy * Math.cos(o.yaw)) / d;               // + : it is to the right
      heard.push({ id: s.id, rank: g0 * s.rev, g, lp: 350 + 5200 / (1 + d / 700), rev: s.rev, tune: s.tune, pan: 0.8 * side * Math.min(1, d / 40) });
    }
    heard.sort((a, b) => b.rank - a.rank);
    if (heard.length > VOICES) heard.length = VOICES;
    return (st.heard = heard);
  }

  // ---------------------------------------------------------------- the poles: a wooden pole, a box on it, the horn
  let mesh = null;
  function meshes() {
    if (mesh) return mesh;
    const B = CarMesh.box, mk = f => { const a = []; f(a); return new Float32Array(a); };
    const wood = [0.2, 0.13, 0.08], steel = [0.5, 0.52, 0.54], yellow = [0.78, 0.55, 0.08], dark = [0.04, 0.045, 0.05];
    return (mesh = {
      pole: mk(a => {
        B(a, -0.17, 0.17, -0.17, 0.17, -1.5, 12.4, wood, [0.04, 0.04, 0.04]);
        B(a, 0.13, 0.42, -0.24, 0.24, 1.3, 2.2, steel); B(a, 0.14, 0.2, -0.03, 0.03, 2.2, 12.2, steel);
        B(a, -0.32, 0.32, -0.32, 0.32, 12.4, 12.55, steel);
      }),
      horn: mk(a => {
        B(a, -0.3, 0.3, -0.3, 0.3, 0, 0.75, yellow); B(a, -0.95, -0.3, -0.2, 0.2, 0.15, 0.6, steel);
        B(a, 0.3, 0.7, -0.25, 0.25, 0.12, 0.63, yellow); B(a, 0.7, 1.1, -0.42, 0.42, -0.05, 0.8, yellow);
        B(a, 1.1, 1.45, -0.6, 0.6, -0.22, 0.97, yellow); B(a, 1.45, 1.47, -0.52, 0.52, -0.14, 0.89, dark);
      }),
    });
  }
  // a clear spot for the pole at or round its place: free(x, y) -> true where one can stand
  function spot(s, free) {
    for (let k = 0; k < 40; k++) {
      const r = k ? 7 * Math.sqrt(k) : 0, a = s.ph * 6.283 + k * 2.39996, x = s.x + r * Math.cos(a), y = s.y + r * Math.sin(a);
      if (free(x, y)) return [x, y];
    }
    return null;
  }
  const yawM = a => [[Math.cos(a), Math.sin(a), 0], [-Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  // ground(x, y) -> m; key: another map or its ground (the poles stood up again)
  function parts(x, y, ground, free, key) {
    const out = [];
    for (const s of st.near) {
      if (Math.abs(s.x - x) > SEE || Math.abs(s.y - y) > SEE || Math.hypot(s.x - x, s.y - y) > SEE) continue;
      if (st.clock >= s.tryAt || s.poleKey !== key) {   // (looked at again every 3 s: the map loads in)
        s.tryAt = st.clock + 3;
        const q = s.pole && s.poleKey === key && free(s.pole.x, s.pole.y) ? [s.pole.x, s.pole.y] : spot(s, free);
        s.poleKey = key;
        s.pole = q ? { x: q[0], y: q[1], z: ground(q[0], q[1]) } : null;
      }
      if (!s.pole || !Number.isFinite(s.pole.z)) continue;
      const m = meshes(), p = s.pole;
      s.turn = s.rev > 0 ? horn(s, st.clock) : s.turn === undefined ? s.ph * 6.283185 : s.turn;
      out.push({ data: m.pole, M: yawM(s.ph * 6.283185), p: [p.x, p.y, p.z] }, { data: m.horn, M: yawM(s.turn), p: [p.x, p.y, p.z + 12.55] });
    }
    return out;
  }
  // the minimap's marks; P(x, y) -> [px, py]; clip: [x0, y0, size]
  function map(g, P, x0, y0, S) {
    g.save();
    for (const s of st.near) {
      const q = P(s.pole ? s.pole.x : s.x, s.pole ? s.pole.y : s.y);
      if (q[0] < x0 - 8 || q[0] > x0 + S + 8 || q[1] < y0 - 8 || q[1] > y0 + S + 8) continue;
      if (s.on) {
        const f = (st.clock * 0.8 + s.ph) % 1;
        g.strokeStyle = `rgba(255,70,70,${(1 - f).toFixed(2)})`; g.lineWidth = 1.5;
        g.beginPath(); g.arc(q[0], q[1], 3 + 8 * f, 0, 6.2832); g.stroke();
      }
      g.fillStyle = s.on ? '#ff4646' : '#b9a26a'; g.strokeStyle = '#111'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(q[0], q[1] - 4); g.lineTo(q[0] + 3.6, q[1] + 3); g.lineTo(q[0] - 3.6, q[1] + 3); g.closePath(); g.fill(); g.stroke();
    }
    g.restore();
  }
  function off() { for (const s of st.near) { s.rev = 0; s.on = false; } st.heard = []; st.sounding = 0; }
  return { setTowns, layout, radius, gather, inside, cycleOn, level, step, parts, map, off, state: st, GAP, REACH, VOICES };
})();
window.Sirens = Sirens;
