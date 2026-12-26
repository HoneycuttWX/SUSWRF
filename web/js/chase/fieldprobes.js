'use strict';
// Chase mode's field probes: small, heavy instrument packages you leave on the ground in a storm's path (as storm
// researchers do), each with a camera.  Key 2 puts one down or picks it up again, 3 looks through their cameras, one
// after the other, Shift+2 saves what they measured as CSV.  A probe logs the model's air where it lies about once a
// second: the same values the car's mesonet gets (arhtmodelviewer/chase.py air()), asked for together with the car's.
// They stay where they are put (no wind moves them, nothing collides with them) and are only on your own screen.
// World axes: x east, y north, z up, metres; the mesh's: x forward (where the camera looks), y left, z up.
const FieldProbes = (() => {
  const MAX = 6, KEEP = 7200, REACH = 2.5, EYE = 0.62;
  const st = { list: [], next: 1 };
  const get = id => st.list.find(p => p.id === id) || null;

  function drop(x, y, z, yaw) {
    if (st.list.length >= MAX || ![x, y, z, yaw].every(Number.isFinite)) return null;
    let id = 1;
    while (get(id)) id++;                          // (the lowest free number: 1 to MAX, as painted on it)
    const p = { id, no: st.next++, p: [x, y, z], yaw, log: [], last: null, maxGust: 0, minP: null, spin: 0, t: 0, aim: null };
    st.list.push(p); st.list.sort((a, b) => a.id - b.id);
    return p;
  }
  function pickup(id) {
    const i = st.list.findIndex(p => p.id === id);
    return i < 0 ? null : st.list.splice(i, 1)[0];
  }
  function nearest(x, y, r = REACH) {
    let best = null, d0 = r;
    for (const p of st.list) { const d = Math.hypot(p.p[0] - x, p.p[1] - y); if (d <= d0) { d0 = d; best = p; } }
    return best;
  }
  // the camera after id (0: your own view), 0 after the last one
  function after(id) {
    const n = st.list.find(p => p.id > (id || 0));
    return n ? n.id : 0;
  }
  const clear = () => { st.list.length = 0; };

  // one sample: a = the air reply for its place ({ t, td, u, v, gust, p }), mt = model time s
  function record(p, a, mt, now = performance.now()) {
    if (!p || !a || !Number.isFinite(a.t) || !Number.isFinite(a.u) || !Number.isFinite(a.v)) return false;
    if (p.last && (now - p.t < 900 || (mt !== null && mt === p.last.mt))) return false;   // (a paused model: nothing new)
    p.t = now;
    const W = Math.hypot(a.u, a.v), gust = Math.max(a.gust || W, W);
    p.last = { wall: Date.now(), mt, t: a.t, td: Number.isFinite(a.td) ? a.td : null, u: a.u, v: a.v, W, gust,
               dir: (Math.atan2(-a.u, -a.v) * 180 / Math.PI + 360) % 360, p: Number.isFinite(a.p) ? a.p : null };
    p.maxGust = Math.max(p.maxGust, gust);
    if (p.last.p !== null) p.minP = p.minP === null ? p.last.p : Math.min(p.minP, p.last.p);
    p.log.push(p.last);
    if (p.log.length > KEEP) p.log.shift();
    return true;
  }

  // ---------------------------------------------------------------- the camera
  // It follows the nearest tornado (tor: { x, y } world m, or null) until you look elsewhere: the drag (cam.look,
  // cam.pitch) is added to that.  Without one it looks the way it was put down.
  function camera(p, cam, dt, tor, zoom = 1) {
    let want = p.yaw, tilt = 0.06;
    if (tor) {
      const dx = tor.x - p.p[0], dy = tor.y - p.p[1], d = Math.hypot(dx, dy);
      if (d > 5) want = Math.atan2(dy, dx);
      tilt = Math.max(0.06, Math.min(0.3, Math.atan2(150, Math.max(d, 1))));   // (its foot stays in the picture)
    }
    if (!p.aim) p.aim = { yaw: want, tilt };
    const k = 1 - Math.exp(-Math.max(0, dt) * 1.5), a = p.aim;
    a.yaw += Math.atan2(Math.sin(want - a.yaw), Math.cos(want - a.yaw)) * k; a.tilt += (tilt - a.tilt) * k;
    const yaw = a.yaw + cam.look, pitch = Math.max(-0.5, Math.min(1.3, a.tilt + cam.pitch));
    const eye = [p.p[0] + Math.cos(yaw) * 0.16, p.p[1] + Math.sin(yaw) * 0.16, p.p[2] + EYE];
    const dir = [Math.cos(yaw) * Math.cos(pitch), Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch)];
    return { eye, target: eye.map((v, i) => v + dir[i] * 10), up: [0, 0, 1], fov: 1.15 / zoom };
  }

  // ---------------------------------------------------------------- the model: a squat orange base, a short mast with
  // turning cups and, on its front, the camera
  let mesh = null;
  function meshes() {
    if (mesh) return mesh;
    const B = CarMesh.box, mk = f => { const a = []; f(a); return new Float32Array(a); };
    const orange = [0.86, 0.3, 0.05], steel = [0.45, 0.47, 0.5], dark = [0.05, 0.055, 0.06], white = [0.8, 0.8, 0.78];
    return (mesh = {
      body: mk(a => {
        B(a, -0.42, 0.42, -0.42, 0.42, 0, 0.05, dark);
        B(a, -0.38, 0.38, -0.38, 0.38, 0.05, 0.3, orange, [0.2, 0.2, 0.2]);
        B(a, -0.17, 0.17, -0.17, 0.17, 0.3, 0.33, white);
        B(a, -0.12, -0.07, -0.025, 0.025, 0.33, 0.95, steel);
      }),
      head: mk(a => { B(a, -0.02, 0.09, -0.075, 0.075, 0.34, 0.52, white); B(a, 0.09, 0.13, -0.04, 0.04, 0.39, 0.47, dark); }),
      cups: mk(a => {
        B(a, -0.02, 0.02, -0.02, 0.02, 0, 0.05, steel);
        for (const [x, y] of [[0.17, 0], [-0.17, 0], [0, 0.17], [0, -0.17]]) {
          B(a, Math.min(0, x) - 0.008, Math.max(0, x) + 0.008, Math.min(0, y) - 0.008, Math.max(0, y) + 0.008, 0.02, 0.035, steel);
          B(a, x - 0.035, x + 0.035, y - 0.035, y + 0.035, 0, 0.06, dark);
        }
      }),
    });
  }
  const yawM = a => [[Math.cos(a), Math.sin(a), 0], [-Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  // the probes' parts for render.js: [{ data, M (rows: axes in world), p }]; skip: the one whose camera you look through
  function parts(dt, skip = 0) {
    const out = [];
    for (const p of st.list) {
      p.spin = (p.spin + (p.last ? p.last.W : 0) * Math.max(0, dt) / 0.17 * 0.35) % (Math.PI * 2);
      if (p.id === skip) continue;
      const m = meshes(), M = yawM(p.yaw), at = p.p;
      out.push({ data: m.body, M, p: at }, { data: m.head, M: p.aim ? yawM(p.aim.yaw) : M, p: at },
               { data: m.cups, M: yawM(p.yaw + p.spin), p: [at[0] - Math.cos(p.yaw) * 0.095, at[1] - Math.sin(p.yaw) * 0.095, at[2] + 0.95] });
    }
    return out;
  }

  // ---------------------------------------------------------------- what they measured, as text and as CSV
  function line(p, units) {
    const s = p.last, mph = units === 'mph', W = v => Math.round(v * (mph ? 2.23694 : 3.6)), T = v => Math.round(mph ? v * 9 / 5 + 32 : v);
    if (!s) return 'waiting for the model…';
    const card = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(s.dir / 45) % 8];
    return `${card} ${W(s.W)} gust ${W(s.gust)} ${mph ? 'mph' : 'km/h'} · ${T(s.t)}°/${s.td === null ? '–' : T(s.td) + '°'}${s.p === null ? '' : ` · ${s.p.toFixed(1)} hPa`} · peak ${W(p.maxGust)}`;
  }
  // the HUD's small box: one probe's wind and pressure, each as short text
  function reading(p, units) {
    const s = p.last, mph = units === 'mph';
    if (!s) return ['waiting…', ''];
    return [`${Math.round(s.W * (mph ? 2.23694 : 3.6))} ${mph ? 'mph' : 'km/h'}`, s.p === null ? '– hPa' : `${s.p.toFixed(1)} hPa`];
  }
  function csv() {
    const rows = ['probe,wall_time_utc,model_time_s,x_km,y_km,temp_c,dewpoint_c,wind_ms,gust_ms,dir_deg,pressure_hpa'];
    for (const p of st.list) for (const s of p.log) {
      rows.push([p.id, new Date(s.wall).toISOString(), Number.isFinite(s.mt) ? s.mt.toFixed(0) : '', (p.p[0] / 1000).toFixed(3), (p.p[1] / 1000).toFixed(3),
        s.t.toFixed(2), s.td === null ? '' : s.td.toFixed(2), s.W.toFixed(2), s.gust.toFixed(2), s.dir.toFixed(0), s.p === null ? '' : s.p.toFixed(2)].join(','));
    }
    return rows.join('\n');
  }
  function save() {
    if (!st.list.some(p => p.log.length)) return false;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv()], { type: 'text/csv' }));
    a.download = `probes-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return true;
  }
  return { MAX, REACH, state: st, get, drop, pickup, nearest, after, clear, record, camera, parts, line, reading, csv, save };
})();
window.FieldProbes = FieldProbes;
