'use strict';
// Chase mode's scenery, made on this computer from real data:
//  - trees: wherever ESA WorldCover has tree cover (thinner in shrubland, wetland, yards in town, the odd one in
//    grassland) around the car, a low-poly trunk and lumpy crown each, drawn instanced, every tree out to
//    NEAR m then fewer and bigger with distance; none on the roads or in buildings;
//  - buildings: OpenStreetMap's footprints (chase.py through /api/volume/buildings): small ones as houses and sheds
//    (their footprint's best rectangle, walls and a gable roof), the rest extruded to their height with a flat roof;
//  - both are solid: the car hits trunks and walls (solid(x, y, z) for carphys.js).
// Positions are world metres; meshes are stored relative to an origin near the car.
// The buildings are kept one part each (its footprint made ready, its mesh), packed into CHUNK m chunks (bMesh:
// [{ id, ver, mesh }] for render.js setBuildings); the damage builds again only the parts it reached and repacks
// only their chunks.  Built a few ms at a time (the frame goes on in between).
const Scenery = (() => {
  const NEAR_MESH = 650, NEAR = 450, TREE_KM = 3.4, TRUNK_M = 1200, CELL = 32, B_FETCH_KM = 7, B_REFETCH_KM = 2.2, CHUNK = 750;
  const SLICE_MS = 5, TREE_DMG_MS = 2500;
  const PER_M2 = { 10: 1 / 38, 20: 1 / 220, 30: 1 / 2500, 50: 1 / 450, 60: 1 / 6000, 90: 1 / 160, 95: 1 / 60, 100: 1 / 4000 };
  const st = {
    trees: null, treeN: 0, treeOrigin: [0, 0], treeKey: '', treeGen: 0, treeAt: 0, trunks: new Map(),
    treeAux: null, treeTrunk: null, treeDGen: 0, treeDmgAt: 0, treeSkipGen: 0,
    bOrigin: [0, 0], bMesh: null, bGen: 0, bShapeGen: 0, bCentre: null, bBusy: false, bPending: 0, bLast: 0, bN: -1, polys: [], bGrid: new Map(),
    bParts: [], bChunks: new Map(), bCache: null, skipGen: 0, skipDirty: false,
    budget: 70000,
  };
  // what to leave out (skip(x, y) world m: true under a gas station)
  let skip = null;
  const key = (i, j) => i * 73856093 ^ j * 19349663;
  const hash = (a, b, c = 0) => {
    let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 2147483647)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const tick = () => new Promise(r => setTimeout(r, 0));
  const dGenNow = () => (window.Damage ? Damage.state.gen : 0);

  // ---------------------------------------------------------------- buildings
  function pip(x, y, P) {
    let inside = false;
    for (let i = 0, j = P.length - 2; i < P.length; j = i, i += 2) {
      const xi = P[i], yi = P[i + 1], xj = P[j], yj = P[j + 1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  // the smallest rectangle around a small footprint: its centre, axes and half sizes
  function rect(P) {
    let best = null;
    for (let i = 0; i < P.length; i += 2) {
      const j = (i + 2) % P.length, ex = P[j] - P[i], ey = P[j + 1] - P[i + 1], l = Math.hypot(ex, ey);
      if (l < 0.5) continue;
      const ux = ex / l, uy = ey / l;
      let a0 = 1e9, a1 = -1e9, b0 = 1e9, b1 = -1e9;
      for (let k = 0; k < P.length; k += 2) {
        const a = P[k] * ux + P[k + 1] * uy, b = -P[k] * uy + P[k + 1] * ux;
        a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
      }
      const area = (a1 - a0) * (b1 - b0);
      if (!best || area < best.area) {
        const ca = (a0 + a1) / 2, cb = (b0 + b1) / 2;
        best = { area, cx: ca * ux - cb * uy, cy: ca * uy + cb * ux, ux, uy, ha: (a1 - a0) / 2, hb: (b1 - b0) / 2 };
      }
    }
    return best;
  }
  // ear clipping of a simple counter-clockwise polygon: triangle index triples
  function earcut(P) {
    const n = P.length / 2, idx = [...Array(n).keys()], out = [];
    const cross = (a, b, c) => (P[2 * b] - P[2 * a]) * (P[2 * c + 1] - P[2 * a + 1]) - (P[2 * b + 1] - P[2 * a + 1]) * (P[2 * c] - P[2 * a]);
    let guard = 0;
    while (idx.length > 3 && guard++ < 4 * n * n) {
      let cut = false;
      for (let i = 0; i < idx.length; i++) {
        const a = idx[(i + idx.length - 1) % idx.length], b = idx[i], c = idx[(i + 1) % idx.length];
        if (cross(a, b, c) <= 1e-9) continue;
        let ear = true;
        for (const p of idx) {
          if (p === a || p === b || p === c) continue;
          if (cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0) { ear = false; break; }
        }
        if (!ear) continue;
        out.push(a, b, c); idx.splice(i, 1); cut = true; break;
      }
      if (!cut) break;
    }
    if (idx.length === 3) out.push(...idx);
    return out;
  }
  const WALLS = [[232, 226, 210], [214, 205, 186], [190, 176, 150], [236, 236, 232], [176, 184, 190], [200, 186, 168], [160, 120, 96], [222, 214, 196]];
  const ROOFS = [[62, 62, 66], [80, 72, 66], [96, 64, 52], [48, 50, 54], [110, 104, 96], [70, 80, 92]];
  const srgb = c => c.map(v => v / 255);

  const mix3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  // the vertices being written (9 floats each: position, normal, colour), from 0 to wn, grown as needed
  let W = new Float32Array(1 << 18), wn = 0;
  function put(p, n, c) {
    if (wn + 9 > W.length) { const N = new Float32Array(W.length * 2); N.set(W); W = N; }
    W[wn] = p[0]; W[wn + 1] = p[1]; W[wn + 2] = p[2]; W[wn + 3] = n[0]; W[wn + 4] = n[1]; W[wn + 5] = n[2];
    W[wn + 6] = c[0]; W[wn + 7] = c[1]; W[wn + 8] = c[2]; wn += 9;
  }
  const tri = (a, b, c, n, col) => { put(a, n, col); put(b, n, col); put(c, n, col); };
  const quad = (a, b, c, d, n, col) => { tri(a, b, c, n, col); tri(a, c, d, n, col); };
  const norm = (a, b, c) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1;
    return n.map(x => x / l);
  };
  // heaps of what fell (degree 6 up): boxes of roof, wall and timber over the footprint (C(a, b, z): its frame)
  function rubble(C, la, lb, z0, dg, roofC, wallC, id) {
    const n = 3 + Math.min(9, Math.round((la * lb) / 12)) + (dg - 6) * 2;
    for (let k = 0; k < n; k++) {
      const a = (hash(id, k, 70) * 2 - 1) * la * 0.85, b = (hash(id, k, 71) * 2 - 1) * lb * 0.85;
      const w = 0.6 + 1.6 * hash(id, k, 72), d = 0.5 + 1.2 * hash(id, k, 73), hgt = 0.25 + (dg >= 9 ? 0.5 : 0.9) * hash(id, k, 74);
      const col = [roofC, wallC, [0.5, 0.4, 0.28], [0.36, 0.33, 0.3]][Math.floor(hash(id, k, 75) * 4)];
      const p = [C(a - w, b - d, z0), C(a + w, b - d, z0), C(a + w, b + d, z0), C(a - w, b + d, z0)];
      const q = p.map(v => [v[0], v[1], v[2] + hgt]);
      quad(q[0], q[1], q[2], q[3], [0, 0, 1], col.map(v => v * 0.85));
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4, ex = p[j][0] - p[i][0], ey = p[j][1] - p[i][1], l = Math.hypot(ex, ey) || 1;
        quad(p[i], p[j], q[j], q[i], [ey / l, -ex / l, 0], col.map(v => v * 0.7));
      }
    }
  }

  // a footprint of the list ([h m, kind, xy km]) made ready to build, relative to origin: null when too small.  Its
  // id (the random windows, colours and rubble) comes from where it is, so it stays as the list changes.
  function prep(h, kind, xy, origin, terrain) {
    const P = [];
    for (let i = 0; i < xy.length; i += 2) P.push(xy[i] * 1000 - origin[0], xy[i + 1] * 1000 - origin[1]);
    if (P.length >= 4 && Math.hypot(P[0] - P[P.length - 2], P[1] - P[P.length - 1]) < 0.05) P.splice(P.length - 2, 2);
    if (P.length < 6) return null;
    let sx = 0, sy = 0;                          // its centre, world m (for skip)
    for (let i = 0; i < P.length; i += 2) { sx += P[i]; sy += P[i + 1]; }
    sx = sx / (P.length / 2) + origin[0]; sy = sy / (P.length / 2) + origin[1];
    let A = 0;
    for (let i = 0, j = P.length - 2; i < P.length; j = i, i += 2) A += P[j] * P[i + 1] - P[i] * P[j + 1];
    A /= 2;
    if (Math.abs(A) < 6) return null;
    if (A < 0) { const Q = []; for (let i = P.length - 2; i >= 0; i -= 2) Q.push(P[i], P[i + 1]); P.splice(0, P.length, ...Q); }
    const s = hash(Math.round(P[0] * 10), Math.round(P[1] * 10), 3);
    const id = Math.floor(hash(Math.round(xy[0] * 1e4), Math.round(xy[1] * 1e4), 5) * 0x1000000);
    let bx0 = 1e9, bx1 = -1e9, by0 = 1e9, by1 = -1e9;
    for (let i = 0; i < P.length; i += 2) { bx0 = Math.min(bx0, P[i]); bx1 = Math.max(bx1, P[i]); by0 = Math.min(by0, P[i + 1]); by1 = Math.max(by1, P[i + 1]); }
    let zb = 1e9;
    for (let i = 0; i < P.length; i += 2) zb = Math.min(zb, terrain(P[i] + origin[0], P[i + 1] + origin[1]));
    zb -= 0.3;
    const barn = kind === 2 && Math.abs(A) < 1500 && s < 0.45;
    const wall = srgb(barn ? [150, 42, 34] : kind === 2 ? [178, 182, 186] : kind === 3 ? [184, 176, 166] : kind === 1 ? WALLS[Math.floor(s * 3) + 4] || WALLS[5] : WALLS[Math.floor(s * WALLS.length)]);
    const roof = srgb(kind === 2 && !barn ? [150, 156, 162] : ROOFS[Math.floor(hash(id, 9) * ROOFS.length)]);
    const R = (kind === 0 || kind === 4 || barn) && Math.abs(A) < (barn ? 1500 : 450) ? rect(P) : null;
    return { P, h, kind, kd: barn ? 4 : kind, barn, id, bx0, bx1, by0, by1, zb, wall, roof, R, T: null, sx, sy,
             sid: `${Math.round(bx0 + origin[0])},${Math.round(by0 + origin[1])}`,
             chunk: `${Math.floor((bx0 + bx1) / 2 / CHUNK)},${Math.floor((by0 + by1) / 2 / CHUNK)}`, part: null };
  }
  // its degree of damage (EF scale, damage.js) where it stands
  function dgOf(g, o) {
    if (!window.Damage) return 0;
    const gust = Damage.gustOver(g.bx0 + o[0], g.by0 + o[1], g.bx1 + o[0], g.by1 + o[1]);
    return gust > 0 ? Damage.degree(g.kd, gust) : 0;
  }
  // a prepared footprint's triangles at degree dg, into W from 0 (wn after): its top m
  function emit(g, dg) {
    wn = 0;
    const { P, h, kind, R, id, zb, wall } = g, roof0 = g.roof;
    let roof = roof0;
    // roof cover stripped (2-3), decking gone (4-5), roof off (6), walls down (7-9), swept off its slab (10)
    if (dg >= 2) roof = mix3(roof, [0.42, 0.33, 0.24], Math.min(1, (dg - 1) / 3));
    const keep = [1, 1, 1, 1, 1, 1, 1, 0.6, 0.32, 0.12, 0][dg];      // the walls' share still standing
    const lit = dg < 3;                                               // the power's out where it is damaged
    let top = zb + 0.3 + h;
    if (R && R.ha > 0.8 && R.hb > 0.8) {
      // a house / shed / barn: walls up to the eaves, a gable roof along the long side
      const along = R.ha >= R.hb, la = along ? R.ha : R.hb, lb = along ? R.hb : R.ha;
      const ux = along ? R.ux : -R.uy, uy = along ? R.uy : R.ux, vx = -uy, vy = ux;
      const rise = Math.min(lb * (kind === 4 ? 0.35 : 0.6), kind === 4 ? 1.0 : 3.2), eave = Math.max(2.3, h - rise);
      const ze = zb + 0.3 + eave, zr = ze + rise, ov = kind === 4 ? 0.15 : 0.45;
      const C = (a, b, z) => [R.cx + ux * a + vx * b, R.cy + uy * a + vy * b, z];
      const c0 = C(-la, -lb, zb), c1 = C(la, -lb, zb), c2 = C(la, lb, zb), c3 = C(-la, lb, zb);
      // walls standing to their share (each its own, broken unevenly), the roof as far as it is left
      const zw = k => zb + 0.3 + Math.max(0, eave * keep * (dg >= 7 ? 0.6 + 0.8 * hash(id, k, 65) : 1));
      const e0 = C(-la, -lb, zw(0)), e1 = C(la, -lb, zw(0)), e2 = C(la, lb, zw(1)), e3 = C(-la, lb, zw(1));
      const e1b = C(la, -lb, zw(2)), e2b = C(la, lb, zw(2)), e3b = C(-la, lb, zw(3)), e0b = C(-la, -lb, zw(3));
      if (keep > 0) {
        quad(c0, c1, e1, e0, [vx * -1, vy * -1, 0], wall);
        quad(c2, c3, e3, e2, [vx, vy, 0], wall);
        quad(c1, c2, e2b, e1b, [ux, uy, 0], wall);
        quad(c3, c0, e0b, e3b, [-ux, -uy, 0], wall);
      }
      if (dg < 6) {
        const g0 = C(-la, 0, zr), g1 = C(la, 0, zr);
        tri(e1, e2, g1, [ux, uy, 0], wall); tri(e3, e0, g0, [-ux, -uy, 0], wall);
        const o0 = C(-la - ov, -lb - ov, ze - ov * rise / lb), o1 = C(la + ov, -lb - ov, ze - ov * rise / lb);
        const o2 = C(la + ov, lb + ov, ze - ov * rise / lb), o3 = C(-la - ov, lb + ov, ze - ov * rise / lb);
        const r0 = C(-la - ov, 0, zr), r1 = C(la + ov, 0, zr);
        const upn = n => (n[2] < 0 ? n.map(v => -v) : n);
        // the decking gone (4-5): one side's roof off
        if (dg < 4 || hash(id, 7, 66) < 0.5) quad(o0, o1, r1, r0, upn(norm(o0, o1, r1)), roof);
        if (dg < 4 || hash(id, 7, 66) >= 0.5) quad(o2, o3, r0, r1, upn(norm(o2, o3, r0)), roof);
      }
      if (dg >= 6) rubble(C, la, lb, zb + 0.3, dg, roof0, wall, id);
      // its windows on the long sides, some lit at night (scenery's colour + 10: render.js MESH_FS)
      if (kind === 0 && lit) for (let sb = -1; sb <= 1; sb += 2) for (let fa = -0.5; fa <= 0.5; fa += 1) {
        if (hash(id, sb * 3 + fa * 4 + 9, 61) > 0.5) continue;
        const a0 = fa * la - 0.6, a1 = fa * la + 0.6, b = sb * (lb + 0.04), wz0 = zb + 0.3 + 0.9, wz1 = zb + 0.3 + 2.1;
        const wc = hash(id, 5, 62) < 0.8 ? [11.0, 10.78, 10.45] : [10.85, 10.9, 11.0];
        quad(C(a0, b, wz0), C(a1, b, wz0), C(a1, b, wz1), C(a0, b, wz1), [vx * sb, vy * sb, 0], wc);
      }
      top = dg < 6 ? zr : zb + 0.3 + Math.max(0.35, eave * keep);
    } else {
      // walls round the footprint, a flat roof (with a parapet colour band on big ones)
      const kf = dg >= 6 ? [0.85, 0.85, 0.6, 0.32, 0.12, 0][dg - 5] : 1, zt = zb + 0.3 + h * kf;
      // the windows (lit ones only: colour + 10), floor by floor, on the bigger buildings' walls
      const floors = lit ? Math.min(6, Math.floor((h - 0.6) / 3.2)) : 0, litP = kind === 2 || kind === 4 ? 0.04 : kind === 0 ? 0.4 : 0.28;
      const wc = hash(id, 1, 63) < 0.6 ? [11.0, 10.8, 10.5] : [10.86, 10.92, 11.0];
      for (let i = 0; i < P.length; i += 2) {
        const j = (i + 2) % P.length, ex = P[j] - P[i], ey = P[j + 1] - P[i + 1], l = Math.hypot(ex, ey) || 1;
        const n = [ey / l, -ex / l, 0];
        if (kf > 0) quad([P[i], P[i + 1], zb], [P[j], P[j + 1], zb], [P[j], P[j + 1], zt], [P[i], P[i + 1], zt], n, wall);
        const nw = floors > 0 ? Math.floor(l / 3.4) : 0, ox = n[0] * 0.05, oy = n[1] * 0.05;
        for (let w = 0; w < nw; w++) for (let f = 0; f < floors; f++) {
          if (hash(id * 7 + i, w * 13 + f, 64) > litP) continue;
          const c0 = (w + 0.5) / nw - 0.65 / l, c1 = (w + 0.5) / nw + 0.65 / l, z0 = zb + 1.3 + f * 3.2, z1 = z0 + 1.4;
          const A = [P[i] + ex * c0 + ox, P[i + 1] + ey * c0 + oy], Bq = [P[i] + ex * c1 + ox, P[i + 1] + ey * c1 + oy];
          quad([A[0], A[1], z0], [Bq[0], Bq[1], z0], [Bq[0], Bq[1], z1], [A[0], A[1], z1], n, wc);
        }
      }
      // the roof (off from degree 6: then the floor slab, and the rubble on it)
      const T = g.T || (g.T = earcut(P)), zr = dg >= 6 ? zb + 0.32 : zt, rc = dg >= 6 ? [0.5, 0.49, 0.47] : kind === 0 ? roof : dg >= 2 ? mix3(srgb([128, 128, 124]), [0.4, 0.33, 0.26], Math.min(1, (dg - 1) / 3)) : srgb([128, 128, 124]);
      const up = [0, 0, 1];
      for (let k = 0; k < T.length; k += 3) {
        const a = [P[2 * T[k]], P[2 * T[k] + 1], zr], b = [P[2 * T[k + 1]], P[2 * T[k + 1] + 1], zr], c = [P[2 * T[k + 2]], P[2 * T[k + 2] + 1], zr];
        tri(a, b, c, up, rc);
      }
      if (dg >= 6) {
        const cx = (g.bx0 + g.bx1) / 2, cy = (g.by0 + g.by1) / 2, la = (g.bx1 - g.bx0) / 2, lb = (g.by1 - g.by0) / 2;
        rubble((a, b, z) => [cx + a, cy + b, z], la * 0.8, lb * 0.8, zb + 0.3, dg, roof0, wall, id);
      }
      top = dg >= 6 ? zb + 0.3 + Math.max(0.35, h * kf) : zt;
    }
    return top;
  }
  // a prepared footprint built: { g, mesh, b (the car's polygon: building()), dg, chunk, dGen (damage gen seen) }
  function makePart(g, o) {
    const dGen = dGenNow(), dg = dgOf(g, o), top = emit(g, dg);
    const b = { P: g.P, top, zb: g.zb, x0: g.bx0, x1: g.bx1, y0: g.by0, y1: g.by1, dg, kind: g.kd, roof: g.roof, wall: g.wall, id: g.sid };
    return { g, mesh: W.slice(0, wn), b, dg, chunk: g.chunk, dGen };
  }
  // a part's damage looked at again when box (world m) reaches it: true when its degree (so its mesh) changed; what
  // it lost within 3 km of (x, y) shed (Damage.shed).  Its polygon changed in place (st.polys and st.bGrid hold it).
  function redamage(p, box, o, x, y) {
    const g = p.g;
    p.dGen = dGenNow();
    if (g.bx1 + o[0] < box[0] || g.bx0 + o[0] > box[2] || g.by1 + o[1] < box[1] || g.by0 + o[1] > box[3]) return false;
    const dg = dgOf(g, o);
    if (dg === p.dg) return false;
    const d0 = p.dg, top = emit(g, dg);
    p.mesh = W.slice(0, wn); p.dg = dg;
    Object.assign(p.b, { dg, top });
    if (dg > d0) {
      const cx = o[0] + (g.bx0 + g.bx1) / 2, cy = o[1] + (g.by0 + g.by1) / 2, dd = Math.hypot(cx - x, cy - y);
      if (dd < 3000) Damage.shed(p.b, o, d0, dg, p.b.kind, p.b.roof, p.b.wall, dd < 1500);
    }
    return true;
  }
  // a chunk's parts' meshes in one (a new ver for render.js)
  let verSeq = 0;
  function pack(c) {
    let n = 0;
    for (const p of c.parts) n += p.mesh.length;
    const m = new Float32Array(n);
    let k = 0;
    for (const p of c.parts) { m.set(p.mesh, k); k += p.mesh.length; }
    c.mesh = m; c.meshes = c.parts.map(p => p.mesh); c.ver = ++verSeq;
  }
  const packed = (c, l) => c.parts.length === l.length && l.every((p, i) => p === c.parts[i] && p.mesh === c.meshes[i]);

  // the list built round origin, a few ms at a time: the footprints already made ready (the same origin) kept, the
  // damage looked at again on those it reached since.  True when the meshes changed.
  async function rebuild(list, origin, terrain, x, y) {
    const same = !!st.bCache && st.bOrigin[0] === origin[0] && st.bOrigin[1] === origin[1] && st.bTerrain === terrain;
    const cache = same ? st.bCache : new Map(), next = new Map(), parts = [], boxes = new Map();
    const gen0 = dGenNow();
    const boxSince = gen => {
      if (!window.Damage) return null;
      if (!boxes.has(gen)) boxes.set(gen, Damage.dirtySince(gen));
      return boxes.get(gen);
    };
    let t = performance.now();
    const slice = async () => { if (performance.now() - t > SLICE_MS) { await tick(); t = performance.now(); } };
    for (let i = 0; i < list.length; i++) {
      await slice();
      const [h, kind, xy] = list[i];
      const k = `${xy[0]},${xy[1]},${xy.length},${h},${kind}`;
      if (next.has(k)) continue;
      let g = cache.get(k);
      if (g === undefined) g = prep(h, kind, xy, origin, terrain);
      next.set(k, g);
      if (!g || (skip && skip(g.sx, g.sy))) continue;     // under a gas station (stations.js builds its own store)
      if (!g.part) g.part = makePart(g, origin);
      else { const box = boxSince(g.part.dGen); if (box) redamage(g.part, box, origin, x, y); }
      parts.push(g.part);
    }
    // the chunks: those whose parts are as they were kept as they are
    const byC = new Map();
    for (const p of parts) { let l = byC.get(p.chunk); if (!l) byC.set(p.chunk, l = []); l.push(p); }
    const old = same ? st.bChunks : new Map(), chunks = new Map();
    let meshChanged = !same || old.size !== byC.size;
    for (const [id, l] of byC) {
      await slice();
      let c = old.get(id);
      if (!c) { c = { id, ver: 0, mesh: null, parts: l, meshes: null }; pack(c); meshChanged = true; }
      else if (!packed(c, l)) { c.parts = l; pack(c); meshChanged = true; }
      chunks.set(id, c);
    }
    const prev = st.bParts;
    const shape = !same || parts.length !== prev.length || parts.some((p, i) => p !== prev[i]);
    if (shape) {
      // for the car: the footprints, hashed
      const polys = [], grid = new Map();
      for (const p of parts) {
        const b = p.b;
        polys.push(b);
        for (let i = Math.floor(b.x0 / CELL); i <= Math.floor(b.x1 / CELL); i++) for (let j = Math.floor(b.y0 / CELL); j <= Math.floor(b.y1 / CELL); j++) {
          const kk = key(i, j);
          let l = grid.get(kk);
          if (!l) grid.set(kk, l = []);
          l.push(b);
        }
      }
      st.polys = polys; st.bGrid = grid; st.bShapeGen++;
    }
    Object.assign(st, { bOrigin: origin, bTerrain: terrain, bList: list, bN: list.length, bCache: next, bChunks: chunks, bParts: parts });
    st.dGen = gen0;
    if (shape || meshChanged) { st.bMesh = [...chunks.values()]; st.bGen++; }
    return shape || meshChanged;
  }

  async function updateBuildings(x, y, terrain, done) {
    if (st.bBusy) return;
    const far = !st.bCentre || Math.hypot(x - st.bCentre[0], y - st.bCentre[1]) > B_REFETCH_KM * 1000;
    const now = performance.now();
    const due = st.bPending && now - st.bLast > 7000;
    if (!far && !st.skipDirty && !due) return;
    st.bBusy = true;
    try {
      let list = st.bList, fetched = false;
      if (far || due || !list) {
        st.bLast = now;
        const h = B_FETCH_KM / 2, cx = x / 1000, cy = y / 1000;
        const b = [cx - h, cy - h, cx + h, cy + h].map(v => v.toFixed(3));
        const r = await fetch(`/api/volume/buildings?x0=${b[0]}&y0=${b[1]}&x1=${b[2]}&y1=${b[3]}`, { headers: window.ChaseAuth ? window.ChaseAuth() : {} });
        if (!r.ok) throw new Error(r.status === 404 ? 'buildings need the viewer restarted (new in this version)' : await r.text());
        const d = await r.json();
        st.bPending = d.pending; st.bOsmBusy = !!d.busy;
        fetched = true;
        if (far || st.skipDirty || d.b.length !== st.bN) list = d.b;
        else list = null;                              // nothing new
      }
      if (list) {
        st.skipDirty = false;
        // the same origin (and so the parts already built) while the car stays near it
        const keep = !far && st.bCache && Math.hypot(x - st.bOrigin[0], y - st.bOrigin[1]) < 3000;
        const origin = keep ? st.bOrigin : [Math.round(x), Math.round(y)];
        if (await rebuild(list, origin, terrain, x, y) && done) done();
      }
      if (fetched) st.bCentre = [x, y];
      st.bErr = '';
    } catch (e) { st.bErr = e.message; st.bPending = st.bPending || 0; st.bCentre = st.bCentre || [x, y]; }
    st.bBusy = false;
  }
  function building(x, y) {
    const lx = x - st.bOrigin[0], ly = y - st.bOrigin[1];
    const l = st.bGrid.get(key(Math.floor(lx / CELL), Math.floor(ly / CELL)));
    if (!l) return null;
    for (const b of l) if (lx >= b.x0 && lx <= b.x1 && ly >= b.y0 && ly <= b.y1 && pip(lx, ly, b.P)) return { b, lx, ly };
    return null;
  }
  // what stands round (x, y) (world m) within r m: { bld: buildings whose middle is within r + 35 m, trunk: tree
  // trunks within r m } (for the tornado's debris: game.js); r held to 300 m
  let nearStamp = 0;
  function near(x, y, r) {
    r = Math.max(0, Math.min(300, r || 0));
    let bld = 0, trunk = 0;
    const R = r + 35, lx = x - st.bOrigin[0], ly = y - st.bOrigin[1], stamp = ++nearStamp;
    if (st.bGrid.size) {
      for (let i = Math.floor((lx - R) / CELL); i <= Math.floor((lx + R) / CELL); i++)
        for (let j = Math.floor((ly - R) / CELL); j <= Math.floor((ly + R) / CELL); j++) {
          const l = st.bGrid.get(key(i, j));
          if (l) for (const b of l) {
            if (b._near === stamp) continue;
            b._near = stamp;
            if (Math.hypot((b.x0 + b.x1) / 2 - lx, (b.y0 + b.y1) / 2 - ly) <= R) bld++;
          }
        }
    }
    if (st.trunks.size) {
      for (let i = Math.floor((x - r) / 8); i <= Math.floor((x + r) / 8); i++)
        for (let j = Math.floor((y - r) / 8); j <= Math.floor((y + r) / 8); j++) {
          const l = st.trunks.get(key(i, j));
          if (l) for (const tr of l) if (tr[2] > 0 && Math.hypot(tr[0] - x, tr[1] - y) <= r) trunk++;
        }
    }
    return { bld, trunk };
  }

  // ---------------------------------------------------------------- trees
  // a tree's height and crown after a gust of tg mph (into BR): debarked stubs, snapped (below its own threshold:
  // r80), large branches gone
  const BR = [0, 0];
  function broken(hgt, crown, tg, r80, r81) {
    if (tg >= 143) { BR[0] = hgt * 0.3; BR[1] = 0.01; }                                   // debarked stubs
    else if (tg >= 91 - 12 * r80) { BR[0] = hgt * (0.35 + 0.2 * r81); BR[1] = crown * 0.18; }   // snapped
    else if (tg >= 74) { BR[0] = hgt; BR[1] = crown * 0.55; }                             // large branches gone
    else { BR[0] = hgt; BR[1] = crown; }
    return BR;
  }
  const trunkR = hgt => (hgt > 6 ? 0.12 + hgt * 0.018 : 0);       // (0: not solid)
  // around the car (world m), out of the close-up land cover (Land.cover); terrain(x, y) m.  True when the trees
  // changed (render.js setTrees them): made again when the car has gone on or the land, buildings or roads changed;
  // in between, the damage (and a new gas station) changes the ones it reaches in place.
  function updateTrees(x, y, terrain, budget, trunksOnly = false) {
    const lc = Land.cover();
    if (!lc) return false;
    const now = performance.now();
    const k = `${lc.box.join(',')}/${st.bShapeGen}/${Roads.state.gen}/${budget}/${trunksOnly}`;
    const moved = Math.hypot(x - st.treeOrigin[0], y - st.treeOrigin[1]) > 900;
    if ((k === st.treeKey && !moved) || now - st.treeAt < 2500) return treeEdits(now);
    st.treeKey = k; st.treeAt = now;
    st.treeDGen = dGenNow(); st.treeSkipGen = st.skipGen; st.treeDmgAt = now;
    const origin = [Math.round(x), Math.round(y)];
    const [bx0, by0, bx1, by1] = lc.box.map(v => v * 1000), dx = (bx1 - bx0) / lc.W, dy = (by1 - by0) / lc.H;
    const out = new Float32Array(budget * 6), aux0 = new Float32Array(budget * 4), tr0 = [], trunks = new Map();
    let n = 0;
    const R = trunksOnly ? TRUNK_M : TREE_KM * 1000;
    const i0 = Math.max(0, Math.floor((x - R - bx0) / dx)), i1 = Math.min(lc.W - 1, Math.ceil((x + R - bx0) / dx));
    const j0 = Math.max(0, Math.floor((by1 - (y + R)) / dy)), j1 = Math.min(lc.H - 1, Math.ceil((by1 - (y - R)) / dy));
    const fill = budget / 70000;
    const fine = !!(window.Damage && Damage.state.fine.size);
    const lodAt = r => (r < NEAR ? 1 : (NEAR / r) ** 2), per0 = dx * dy * Math.min(1, fill * 1.4);
    // more than the budget (thick forest): thinned alike on every side -- filled from the north, it ran out before the south
    let all = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const per = PER_M2[lc.a[j * lc.W + i]], r = per ? Math.hypot(bx0 + (i + 0.5) * dx - x, by1 - (j + 0.5) * dy - y) : 0;
      if (per && r <= R) all += per * per0 * lodAt(r);
    }
    const thin = Math.min(1, 0.98 * budget / Math.max(1, all));
    for (let j = j0; j <= j1 && n < budget; j++) {
      for (let i = i0; i <= i1 && n < budget; i++) {
        const c = lc.a[j * lc.W + i], per = PER_M2[c];
        if (!per) continue;
        const px = bx0 + (i + 0.5) * dx, py = by1 - (j + 0.5) * dy;
        const r = Math.hypot(px - x, py - y);
        if (r > R) continue;
        const lod = lodAt(r);
        const want = per * per0 * lod * thin;
        const gi = Math.round(px / dx), gj = Math.round(py / dy);
        let m = Math.floor(want) + (hash(gi, gj, 1) < want - Math.floor(want) ? 1 : 0);
        for (let t = 0; t < m && n < budget; t++) {
          const tx = px + (hash(gi, gj, 10 + t) - 0.5) * dx, ty = py + (hash(gi, gj, 20 + t) - 0.5) * dy;
          const rd = Roads.at(tx, ty);
          if (rd.raise > 0.005 || rd.seg >= 0) continue;
          if (building(tx, ty) || (skip && skip(tx, ty))) continue;
          const s = hash(gi, gj, 30 + t);
          const big = Math.min(2.2, 1 / Math.sqrt(lod));
          const hgt0 = (c === 10 || c === 95 ? 9 + 9 * s : c === 20 ? 3.5 + 3 * s : 6 + 7 * s) * Math.min(1.3, Math.sqrt(big));
          const crown0 = hgt0 * (0.3 + 0.14 * hash(gi, gj, 40 + t)) * Math.min(1.6, big);
          const r80 = hash(gi, gj, 80 + t), r81 = hash(gi, gj, 81 + t);
          const tg = fine ? Damage.gustAt(tx, ty) * 2.23694 : 0;
          const B = broken(hgt0, crown0, tg, r80, r81), hgt = B[0], crown = B[1];
          const z = terrain(tx, ty);
          out[6 * n] = tx - origin[0]; out[6 * n + 1] = ty - origin[1]; out[6 * n + 2] = z;
          out[6 * n + 3] = hgt; out[6 * n + 4] = crown; out[6 * n + 5] = hash(gi, gj, 50 + t);
          aux0[4 * n] = hgt0; aux0[4 * n + 1] = crown0; aux0[4 * n + 2] = r80; aux0[4 * n + 3] = r81;
          // its trunk solid for the car (when tall, not too far): kept even when broken low, then not solid (r 0),
          // so the damage can change it in place
          if (hgt0 > 6 && Math.hypot(tx - x, ty - y) < TRUNK_M) {
            const kk = key(Math.floor(tx / 8), Math.floor(ty / 8));
            let l = trunks.get(kk);
            if (!l) trunks.set(kk, l = []);
            const e = [tx, ty, trunkR(hgt), z + hgt];
            l.push(e); tr0[n] = e;
          }
          n++;
        }
      }
    }
    // the close ones first (they get the detailed tree)
    let nn = 0;
    for (let i = 0; i < n; i++) if (Math.hypot(out[6 * i], out[6 * i + 1]) < NEAR_MESH) nn++;
    const sorted = new Float32Array(6 * n), aux = new Float32Array(4 * n), tref = new Array(n).fill(null);
    let a = 0, b = nn;
    for (let i = 0; i < n; i++) {
      const kk = Math.hypot(out[6 * i], out[6 * i + 1]) < NEAR_MESH ? a++ : b++;
      sorted.set(out.subarray(6 * i, 6 * i + 6), 6 * kk);
      aux.set(aux0.subarray(4 * i, 4 * i + 4), 4 * kk);
      tref[kk] = tr0[i] || null;
    }
    st.trees = sorted; st.treeN = n; st.treeNear = nn; st.treeOrigin = origin; st.trunks = trunks; st.treeGen++;
    st.treeAux = aux; st.treeTrunk = tref;
    return true;
  }
  // the trees changed in place (at most every TREE_DMG_MS): those under a new gas station gone, those the damage
  // reached since (Damage.dirtySince) broken from how they stood; true when any changed
  function treeEdits(now) {
    const T = st.trees, X = st.treeAux, n = st.treeN;
    if (!T || !X || !n || now - st.treeDmgAt < TREE_DMG_MS) return false;
    const o = st.treeOrigin, TR = st.treeTrunk;
    let changed = false;
    if (st.treeSkipGen !== st.skipGen) {
      st.treeSkipGen = st.skipGen; st.treeDmgAt = now;
      if (skip) for (let i = 0; i < n; i++) {
        if (!(X[4 * i] > 0) || !skip(T[6 * i] + o[0], T[6 * i + 1] + o[1])) continue;
        X[4 * i] = 0; X[4 * i + 1] = 0; T[6 * i + 3] = 0; T[6 * i + 4] = 0;
        if (TR[i]) TR[i][2] = 0;
        changed = true;
      }
    }
    const box = window.Damage ? Damage.dirtySince(st.treeDGen) : null;
    if (box) {
      st.treeDGen = Damage.state.gen; st.treeDmgAt = now;
      const fine = Damage.state.fine.size > 0;
      for (let i = 0; i < n; i++) {
        const wx = T[6 * i] + o[0], wy = T[6 * i + 1] + o[1];
        if (wx < box[0] || wx > box[2] || wy < box[1] || wy > box[3] || !(X[4 * i] > 0)) continue;
        const tg = fine ? Damage.gustAt(wx, wy) * 2.23694 : 0;
        const B = broken(X[4 * i], X[4 * i + 1], tg, X[4 * i + 2], X[4 * i + 3]);
        const fh = Math.fround(B[0]), fc = Math.fround(B[1]);
        if (T[6 * i + 3] === fh && T[6 * i + 4] === fc) continue;
        T[6 * i + 3] = fh; T[6 * i + 4] = fc;
        if (TR[i]) { TR[i][2] = trunkR(B[0]); TR[i][3] = T[6 * i + 2] + B[0]; }
        changed = true;
      }
    }
    if (changed) st.treeGen++;
    return changed;
  }

  // ---------------------------------------------------------------- solid things for the car
  // a point (world m) inside a wall or a trunk: { n: outward [x, y, 0], d: how deep m } or null
  function solid(x, y, z) {
    // (a mapped road through a footprint is a way through -- an arcade, a carport, a footprint drawn over the street:
    // its walls don't stop a car on the road, as on the detailed map)
    const hit = window.Roads && Roads.at(x, y).seg >= 0 ? null : building(x, y);
    if (hit && z < hit.b.top && z > hit.b.zb - 1) {
      const P = hit.b.P;
      let best = 1e9, n = null;
      for (let i = 0; i < P.length; i += 2) {
        const j = (i + 2) % P.length, ax = P[i], ay = P[i + 1], ex = P[j] - ax, ey = P[j + 1] - ay, l2 = ex * ex + ey * ey;
        if (l2 < 1e-6) continue;
        const t = Math.max(0, Math.min(1, ((hit.lx - ax) * ex + (hit.ly - ay) * ey) / l2));
        const d = Math.hypot(hit.lx - ax - t * ex, hit.ly - ay - t * ey);
        if (d < best) { best = d; const l = Math.sqrt(l2); n = [ey / l, -ex / l, 0]; }
      }
      if (n) return { n, d: Math.min(best, 1.5) };
    }
    const l = st.trunks.get(key(Math.floor(x / 8), Math.floor(y / 8)));
    if (l) for (const [tx, ty, r, top] of l) {
      const d = Math.hypot(x - tx, y - ty);
      if (d < r && z < top) { const k = d > 1e-4 ? 1 / d : 0; return { n: [(x - tx) * k || 1, (y - ty) * k, 0], d: r - d }; }
    }
    // trunks across a cell edge
    for (const [ox, oy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const l2 = st.trunks.get(key(Math.floor(x / 8) + ox, Math.floor(y / 8) + oy));
      if (l2) for (const [tx, ty, r, top] of l2) {
        const d = Math.hypot(x - tx, y - ty);
        if (d < r && z < top) { const k = d > 1e-4 ? 1 / d : 0; return { n: [(x - tx) * k || 1, (y - ty) * k, 0], d: r - d }; }
      }
    }
    return null;
  }

  // the buildings as the damage rises (damage.js gen), at most every 1.5 s: only those in the boxes it changed
  // since looked at again, built again when their degree changed, their chunks repacked; true when any changed
  // (st.bMesh's chunks with a new ver).  Each that lost more near (x, y) sheds its pieces (Damage.shed).
  function damageUpdate(x, y) {
    if (!window.Damage || !st.bParts.length || st.bBusy || st.dGen === Damage.state.gen) return false;
    const now = performance.now();
    if (now - (st.dAt || 0) < 1500) return false;
    st.dAt = now;
    const box = Damage.dirtySince(st.dGen);
    st.dGen = Damage.state.gen;
    if (!box) return false;
    const dirty = new Set(), o = st.bOrigin;
    for (const p of st.bParts) if (redamage(p, box, o, x, y)) dirty.add(p.chunk);
    if (!dirty.size) return false;
    for (const id of dirty) { const c = st.bChunks.get(id); if (c) pack(c); }
    st.bMesh = [...st.bChunks.values()];
    st.bGen++;
    return true;
  }
  // what to leave out: the buildings built again from what is fetched already (only those it changed), the trees
  // under it taken away
  function setSkip(f) { skip = f; st.skipDirty = true; st.skipGen++; }
  return { updateTrees, updateBuildings, damageUpdate, solid, building, near, setSkip, state: st };
})();
window.Scenery = Scenery;
