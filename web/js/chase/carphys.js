'use strict';
// Chase mode's car (web/chase.html): a rigid body on four raycast wheels, stepped at a fixed 240 Hz.
//  - suspension: spring + damper (stiffer in rebound) and anti-roll bars, so weight moves onto the outside and
//    the front wheels by itself when the car corners and brakes;
//  - tyres: a combined-slip curve (Pacejka-like: grip rises with slip, peaks, then falls away into a slide), the
//    friction shared between braking/driving and cornering, grip and rolling drag set by the surface under each
//    wheel; each wheel's spin is solved semi-implicitly so wheelspin and lock-ups stay stable at any speed;
//  - drivetrain: a torque curve, a torque converter, an automatic gearbox with shift times, open differentials
//    with a viscous limited slip, ABS and traction control;
//  - air: drag, side force and lift from the air's motion relative to the car (the model's wind when given),
//    the side force acting high and behind the middle, so a strong crosswind leans, slides and turns the car;
//  - the body's corners touch the ground too: a car that rolls lands on its side or roof.
// World axes: x east, y north, z up, metres.  Body axes: x forward, y left, z up.
(function (root) {
  const G = 9.81, RHO = 1.2, DT = 1 / 240, KEY_SLIP = 0.85;

  const SPECS = {
    __proto__: null,          // looked up by a name another player sends: 'toString' is no car
    suv: {
      name: 'Chase SUV', mass: 2150, dims: [4.95, 1.98, 1.86], cgH: 0.68, wheelbase: 2.95, cgFront: 1.38, track: 1.68,
      wheelR: 0.38, wheelI: 1.9, rest: 0.34, travel: 0.17, k: [58000, 54000], zeta: 0.37, arb: [34000, 15000],
      maxSteer: 0.58, steerRate: 3.1, idle: 750, redline: 5900, peakT: 560, peakRpm: 4000, engI: 0.22,
      gears: [4.03, 2.36, 1.53, 1.15, 0.85, 0.67], final: 3.42, rev: 3.6, split: 0.42, lsd: 75,
      brake: 3100, brakeBias: 0.63, cdA: 1.2, cyA: 6.5, clA: 2.2, cy: 0.8, cls: 0.33, ground: 0.24, tire: 1.25,
    },
    sedan: {
      name: 'Sedan', mass: 1480, dims: [4.75, 1.84, 1.45], cgH: 0.50, wheelbase: 2.78, cgFront: 1.12, track: 1.58,
      wheelR: 0.33, wheelI: 1.2, rest: 0.30, travel: 0.13, k: [42000, 36000], zeta: 0.38, arb: [25000, 11000],
      maxSteer: 0.62, steerRate: 3.4, idle: 700, redline: 6600, peakT: 340, peakRpm: 4600, engI: 0.15,
      gears: [3.54, 2.06, 1.40, 1.03, 0.84, 0.69], final: 3.62, rev: 3.3, split: 1.0, lsd: 25,
      brake: 2300, brakeBias: 0.66, cdA: 0.68, cyA: 4.6, clA: 1.4, cy: 0.66, cls: 0.26, ground: 0.15, tire: 1.25,
    },
    truck: {
      name: 'Heavy pickup', mass: 5200, dims: [5.9, 2.25, 2.55], cgH: 0.90, wheelbase: 3.6, cgFront: 1.7, track: 1.9,
      wheelR: 0.46, wheelI: 4.5, rest: 0.40, travel: 0.22, k: [135000, 155000], zeta: 0.42, arb: [88000, 66000],
      maxSteer: 0.55, steerRate: 2.45, idle: 650, redline: 4200, peakT: 1350, peakRpm: 2400, engI: 0.6,
      gears: [4.7, 2.21, 1.53, 1.0, 0.76, 0.67], final: 4.1, rev: 4.3, split: 0.38, lsd: 280,
      brake: 7900, brakeBias: 0.61, cdA: 2.9, cyA: 13, clA: 1.5, cy: 0.7, cls: 0.22, ground: 0.34, tire: 1.20,
    },
    // the mesonet probe cars (the user's models, probes.js)
    p_suv: {
      name: 'Probe 1 SUV (4WD)', mass: 2600, dims: [5.72, 2.0, 2.2], cgH: 0.52, wheelbase: 3.15, cgFront: 1.48, track: 1.661,
      wheelR: 0.40, wheelI: 2.1, rest: 0.34, travel: 0.17, k: [70000, 65000], zeta: 0.37, arb: [40000, 18000],
      maxSteer: 0.58, steerRate: 3.1, idle: 750, redline: 5800, peakT: 640, peakRpm: 4000, engI: 0.24,
      gears: [4.03, 2.36, 1.53, 1.15, 0.85, 0.67], final: 3.42, rev: 3.6, split: 0.42, lsd: 85,
      brake: 3750, brakeBias: 0.63, cdA: 1.3, cyA: 7, clA: 2.2, cy: 0.8, cls: 0.33, ground: 0.24, tire: 1.25,
      model: { hubF: 1.70, eye: [0.05, 0.37, 1.42], hood: [1.55, 1.66] },
    },
    p_pickup: {
      name: 'Probe 2 Pickup (4WD)', mass: 2700, dims: [6.27, 2.02, 2.25], cgH: 0.53, wheelbase: 3.70, cgFront: 1.67, track: 1.671,
      wheelR: 0.41, wheelI: 2.3, rest: 0.36, travel: 0.19, k: [72000, 70000], zeta: 0.38, arb: [40000, 17500],
      maxSteer: 0.55, steerRate: 2.85, idle: 700, redline: 5600, peakT: 680, peakRpm: 3800, engI: 0.26,
      gears: [4.17, 2.34, 1.52, 1.14, 0.87, 0.69], final: 3.55, rev: 3.6, split: 0.42, lsd: 95,
      brake: 3950, brakeBias: 0.64, cdA: 1.4, cyA: 7.6, clA: 2.0, cy: 0.78, cls: 0.3, ground: 0.26, tire: 1.23,
      model: { hubF: 1.95, eye: [0.15, 0.37, 1.56], hood: [1.8, 1.67] },
    },
    p_sedan: {
      name: 'Probe 3 Sedan (RWD)', mass: 1900, dims: [5.65, 1.92, 1.8], cgH: 0.47, wheelbase: 2.91, cgFront: 1.40, track: 1.661,
      wheelR: 0.345, wheelI: 1.4, rest: 0.30, travel: 0.13, k: [53000, 46000], zeta: 0.38, arb: [31000, 13500],
      maxSteer: 0.62, steerRate: 3.4, idle: 700, redline: 6200, peakT: 470, peakRpm: 4400, engI: 0.17,
      gears: [3.54, 2.06, 1.40, 1.03, 0.84, 0.69], final: 3.27, rev: 3.3, split: 0, lsd: 65,
      brake: 2900, brakeBias: 0.64, cdA: 0.8, cyA: 5.0, clA: 1.4, cy: 0.68, cls: 0.27, ground: 0.15, tire: 1.25,
      model: { hubF: 1.62, eye: [-0.45, 0.37, 1.24], hood: [1.3, 1.32] },
    },
    p_van: {
      name: 'Probe 4 Minivan (FWD)', mass: 2100, dims: [5.35, 2.0, 2.05], cgH: 0.48, wheelbase: 3.03, cgFront: 1.27, track: 1.701,
      wheelR: 0.35, wheelI: 1.5, rest: 0.31, travel: 0.14, k: [59000, 50000], zeta: 0.38, arb: [34000, 14500],
      maxSteer: 0.6, steerRate: 3.15, idle: 700, redline: 6300, peakT: 400, peakRpm: 4700, engI: 0.17,
      gears: [4.48, 2.87, 1.84, 1.41, 1.0, 0.74], final: 3.24, rev: 3.6, split: 1.0, lsd: 25,
      brake: 3100, brakeBias: 0.66, cdA: 0.95, cyA: 6.2, clA: 1.6, cy: 0.74, cls: 0.3, ground: 0.16, tire: 1.25,
      model: { hubF: 1.58, eye: [0.25, 0.37, 1.36], hood: [1.8, 1.5] },
    },
  };

  // ---------------------------------------------------------------- small vector / quaternion helpers
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const scl = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const len = a => Math.hypot(a[0], a[1], a[2]);
  const nrm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  // rotation matrix (columns: body x, y, z in world) of a unit quaternion [w, x, y, z]
  function qmat(q) {
    const [w, x, y, z] = q;
    return [
      [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)],
      [2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x)],
      [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)],
    ];
  }
  const toWorld = (M, v) => add(add(scl(M[0], v[0]), scl(M[1], v[1])), scl(M[2], v[2]));
  const toBody = (M, v) => [dot(M[0], v), dot(M[1], v), dot(M[2], v)];
  function qyaw(yaw) { return [Math.cos(yaw / 2), 0, 0, Math.sin(yaw / 2)]; }

  // the tyre's grip against its combined slip s (1 = the peak): rises, peaks, falls to `tail` in a full slide
  function grip(s, C) {
    const B = Math.tan(Math.PI / (2 * C));
    return Math.sin(C * Math.atan(B * s));
  }

  // a car's body seen from above: its middle c, unit vectors forward f and left s, half its length l and width w
  function footprint(S, p, M) {
    const h = Math.hypot(M[0][0], M[0][1]) || 1, f = [M[0][0] / h, M[0][1] / h], mid = S.cgFront - S.wheelbase / 2;
    return { c: [p[0] + f[0] * mid, p[1] + f[1] * mid], f, s: [-f[1], f[0]], l: S.dims[0] / 2, w: S.dims[1] / 2 };
  }
  const reach = (R, x, y) => R.l * Math.abs(R.f[0] * x + R.f[1] * y) + R.w * Math.abs(R.s[0] * x + R.s[1] * y);
  const corners = R => [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, b]) => [R.c[0] + a * R.l * R.f[0] + b * R.w * R.s[0], R.c[1] + a * R.l * R.f[1] + b * R.w * R.s[1]]);
  const holds = (R, q, slack) => {
    const x = q[0] - R.c[0], y = q[1] - R.c[1];
    return Math.abs(x * R.f[0] + y * R.f[1]) <= R.l + slack && Math.abs(x * R.s[0] + y * R.s[1]) <= R.w + slack;
  };

  class Car {
    constructor(kind, ground) {
      const S = this.spec = SPECS[kind] || SPECS.suv;
      this.kind = SPECS[kind] ? kind : 'suv';
      this.ground = ground;                     // (x, y) -> { h, n: [nx, ny, nz], mu, crr, rough, C, kpk, apk, name }
      this.wind = [0, 0, 0];                    // the air's motion here (m/s, world)
      this.windAt = null;                       // (x, y, z) -> [u, v, w] m/s: the wind at the car, every step (game.js)
      const L = S.wheelbase, a = S.cgFront, b = L - a, m = S.mass;
      const [dl, dw, dh] = S.dims;
      this.I = [m * (dw * dw + dh * dh) / 14, m * (dl * dl + dh * dh) / 13, m * (dl * dl + dw * dw) / 13];
      const load = [m * G * b / L / 2, m * G * a / L / 2];
      this.wheels = [];
      for (let i = 0; i < 4; i++) {
        const front = i < 2, left = i % 2 === 0, k = S.k[front ? 0 : 1], ms = load[front ? 0 : 1] / G;
        const s0 = load[front ? 0 : 1] / k;
        this.wheels.push({
          front, left, k, c: 2 * S.zeta * Math.sqrt(k * ms),
          mount: [front ? a : -b, left ? S.track / 2 : -S.track / 2, S.wheelR + S.rest - s0 - S.cgH],
          driven: (front ? S.split : 1 - S.split) > 0, x: 0, L: S.rest, w: 0, spin: 0, Fz: 0, slip: 0, kappa: 0,
          alpha: 0, steer: 0, surf: null, contact: false, Fx: 0, Fy: 0,
        });
      }
      // the body's corners (from the CG): what touches the ground when the car rolls over
      const zb = S.ground - S.cgH, zt = dh - S.cgH, x0 = -b - (dl - L) / 2, x1 = a + (dl - L) / 2;
      this.corners = [];
      for (const x of [x0, x1, (x0 + x1) / 2]) for (const y of [-dw / 2, dw / 2]) for (const z of [zb, zt]) this.corners.push([x, y, z]);
      // where the body meets walls and trunks (solid()): a ring round it at bumper height, the roof's corners
      const zl = S.ground + 0.3 - S.cgH, zu = dh * 0.75 - S.cgH;
      this.probes = [];
      for (const [x, y] of [[x1, 0], [x1, dw / 2], [x1, -dw / 2], [x0, 0], [x0, dw / 2], [x0, -dw / 2],
                            [(x0 + x1) / 2, dw / 2], [(x0 + x1) / 2, -dw / 2], [x1 - (x1 - x0) / 4, dw / 2], [x1 - (x1 - x0) / 4, -dw / 2],
                            [x0 + (x1 - x0) / 4, dw / 2], [x0 + (x1 - x0) / 4, -dw / 2], [x1, dw / 4], [x1, -dw / 4]]) this.probes.push([x, y, zl]);
      for (const x of [x0 + 0.4, x1 - 0.6]) for (const y of [-dw / 2 + 0.1, dw / 2 - 0.1]) this.probes.push([x, y, zu]);
      this.solid = null;                        // (x, y, z) -> { n, d } inside a wall or a trunk (scenery.js)
      this.reset(0, 0, 0);
    }

    reset(x, y, yaw) {
      const S = this.spec;
      const g = this.ground(x, y);
      this.p = [x, y, g.h + S.cgH + 0.05];
      this.v = [0, 0, 0]; this.w = [0, 0, 0]; this.q = qyaw(yaw);
      this.gear = 1; this.rpm = S.idle; this.shift = 0; this.steer = 0; this.clutchLock = false;
      this.in = { thr: 0, brk: 0, steer: 0, hand: false };
      this.abs = true; this.tc = true; this.auto = true;
      for (const wh of this.wheels) { wh.w = 0; wh.x = 0; wh.L = S.rest; wh.spin = 0; }
      this.prevPose = null; this.acc = 0; this.t = 0; this.impact = 0; this.lastV = [0, 0, 0]; this.gforce = [0, 0];
    }

    // driver input: accel and brake 0..1 (S / down arrow drives backwards once stopped), steer -1..1 (+ left); keys: the
    // steer is a key's, all or nothing (keyLimit)
    control(accel, brake, steer, hand, keys) {
      const vfw = dot(this.v, qmat(this.q)[0]);
      if (this.gear === -1) {
        if (accel > 0.1 && vfw > -0.8) this.gear = 1;
      } else if (brake > 0.1 && accel < 0.1 && vfw < 0.8 && this.stopT > 0.25) this.gear = -1;
      const rev = this.gear === -1;
      this.in = { thr: rev ? brake : accel, brk: rev ? accel : brake, steer, hand: !!hand, keys: !!keys };
    }

    // How far a held key turns the front wheels, toward side s (+1 left): as far as the tyres hold.  A key is the whole
    // lock at once, two to three times the slip of the tyres' best grip at any speed but a walk, so every turn was a
    // slide.  The front wheels keep KEY_SLIP of that slip from the way the front axle moves, less when the rear slides
    // out.  Steering against a slide, that leaves the whole lock; so do parking speeds and the handbrake.
    keyLimit(s, vfw, yawRate) {
      const S = this.spec, vy = dot(this.v, qmat(this.q)[1]), vx = Math.max(vfw, 3);
      const f = this.wheels.filter(w => w.front && w.contact && w.surf);
      if (!f.length) return S.maxSteer;
      const apk = Math.min(...f.map(w => w.surf.apk));
      const front = Math.atan((vy + S.cgFront * yawRate) / vx), rear = -s * (vy - (S.wheelbase - S.cgFront) * yawRate) / vx;
      const lim = s * front + KEY_SLIP * apk - 1.5 * Math.max(0, rear - KEY_SLIP * apk);
      return Math.max(0, lim) + S.maxSteer * clamp((4 - vfw) / 2, 0, 1);
    }

    torqueCurve(rpm) {
      const S = this.spec;
      if (rpm < S.peakRpm) return S.peakT * (0.62 + 0.38 * Math.sin(Math.PI / 2 * clamp((rpm - S.idle * 0.5) / (S.peakRpm - S.idle * 0.5), 0, 1)));
      return S.peakT * (1 - 0.22 * clamp((rpm - S.peakRpm) / (S.redline - S.peakRpm), 0, 1.4));
    }

    // advance by dt seconds of real time (fixed sub-steps)
    update(dt) {
      // Retain fractional time and the last two poses for the renderer.
      // Treat a long background suspension as a pause.
      this.acc += Math.max(0, Math.min(dt, .25));
      while (this.acc + 1e-10 >= DT) {
        if (this.acc < 2*DT - 1e-10) this.prevPose = {p:this.p.slice(), q:this.q.slice()};
        this.step(DT);
        this.acc = Math.max(0, this.acc - DT);
      }
    }

    renderPose(fraction = this.acc / DT) {
      const a = this.prevPose;
      if (!a || Math.hypot(...a.p.map((v,i)=>v-this.p[i])) > 2) return this;
      const f = Math.max(0,Math.min(1,fraction)), pose = Object.create(this);
      pose.p = a.p.map((v,i)=>v+(this.p[i]-v)*f);
      const sign = a.q.reduce((sum,v,i)=>sum+v*this.q[i],0)<0 ? -1 : 1;
      const q = a.q.map((v,i)=>v+(sign*this.q[i]-v)*f), norm = Math.hypot(...q)||1;
      pose.q = q.map(v=>v/norm);
      return pose;
    }

    step(dt) {
      const S = this.spec, M = qmat(this.q), up = M[2], fwdB = M[0];
      const inp = this.in;
      this.t += dt;
      const speed = len(this.v), vfw = dot(this.v, fwdB);
      this.stopT = Math.abs(vfw) < 0.8 ? (this.stopT || 0) + dt : 0;

      // steering: slower at speed, responsive return/counter-steer, subtle yaw-rate counter-steer assist, Ackermann
      const sf = 1 / (1 + (speed * speed) / 640);
      const wbYaw = dot(M[2], this.w);
      const yawAssist = vfw > 3 ? clamp(-wbYaw * 0.075 * clamp((vfw - 3) / 12, 0, 1), -0.14, 0.14) : 0;
      let want = inp.steer * S.maxSteer * sf;
      if (inp.keys && inp.steer && !inp.hand && vfw > 2) want = Math.sign(want) * Math.min(Math.abs(want), this.keyLimit(Math.sign(want), vfw, wbYaw));
      const target = clamp(want + yawAssist, -S.maxSteer, S.maxSteer);
      const unwinding = Math.abs(target) < Math.abs(this.steer) || target * this.steer < 0;
      const rate = S.steerRate * (unwinding ? 1.95 : 1);
      this.steer += clamp(target - this.steer, -rate * dt, rate * dt);
      const d = this.steer, L = S.wheelbase, T = S.track;
      let dl = d, dr = d;
      if (Math.abs(d) > 1e-4) {
        const R = L / Math.tan(Math.abs(d));
        const inner = Math.atan(L / Math.max(R - T / 2, 0.5)), outer = Math.atan(L / (R + T / 2));
        if (d > 0) { dl = inner; dr = outer; } else { dl = -outer; dr = -inner; }
      }

      // the drivetrain: engine speed from the driven wheels (through the converter when slipping)
      const drv = this.wheels.filter(w => w.driven);
      const ratio = this.gear === -1 ? -S.rev * S.final : this.gear === 0 ? 0 : S.gears[this.gear - 1] * S.final;
      const wW = drv.reduce((s, w) => s + w.w, 0) / Math.max(1, drv.length);
      const rpmC = Math.abs(wW * ratio) * 60 / (2 * Math.PI);
      const stall = S.idle + 1650 * inp.thr;
      let rpm = Math.max(rpmC, S.idle);
      let mult = 1;
      if (rpmC < stall) { rpm = rpmC + (stall - rpmC) * (1 - rpmC / Math.max(stall, 1)) ; mult = 1 + 0.9 * clamp(1 - rpmC / stall, 0, 1); }
      this.rpm += (Math.max(rpm, S.idle) - this.rpm) * Math.min(1, dt * 18);
      let Te;
      if (this.shift > 0) { this.shift -= dt; Te = 0; }
      else if (this.rpm >= S.redline) Te = -0.12 * S.peakT;
      else Te = inp.thr * this.torqueCurve(this.rpm) - (1 - inp.thr) * (0.05 * S.peakT + 0.012 * S.peakT * this.rpm / 1000) * clamp((rpmC - S.idle) / 600, 0, 1);
      // the automatic: up near the top of the rev range under power, early when cruising; down when lugging
      if (this.auto && this.gear >= 1 && this.shift <= 0) {
        const upAt = S.idle + (S.redline - S.idle) * (0.45 + 0.5 * inp.thr), downAt = S.idle * 1.35 + (S.peakRpm - S.idle) * 0.55 * inp.thr;
        if (rpmC > upAt && this.gear < S.gears.length) { this.gear++; this.shift = 0.28; }
        else if (this.gear > 1) {
          const lower = rpmC * S.gears[this.gear - 2] / S.gears[this.gear - 1];
          if (rpmC < downAt && lower < S.redline * 0.88) { this.gear--; this.shift = 0.22; }
        }
      }
      let Tw = Te * ratio * mult * 0.9;                       // at the wheels, both axles
      // traction control: driven wheels slipping well past the peak cut the engine back
      if (this.tc && inp.thr > 0) {
        const worst = drv.reduce((s, w) => Math.max(s, w.contact ? Math.abs(w.kappa) / (w.surf ? w.surf.kpk : 0.12) : 0), 0);
        if (worst > 1.4) Tw *= clamp(1 - (worst - 1.4) * 0.8, 0.25, 1);
      }
      const Ieng = rpmC > stall * 0.9 && this.shift <= 0 ? S.engI * ratio * ratio / Math.max(1, drv.length) : 0;

      let F = [0, -0, -S.mass * G], Tq = [0, 0, 0];
      const apply = (f, at) => { F = add(F, f); Tq = add(Tq, cross(sub(at, this.p), f)); };

      // ---- the wheels
      const comp = [];
      for (let i = 0; i < 4; i++) {
        const wh = this.wheels[i];
        const p = add(this.p, toWorld(M, wh.mount));
        const g = this.ground(p[0], p[1]);
        wh.surf = g;
        const n = g.n, un = Math.max(dot(up, n), 0.2);
        const t = (p[2] - g.h) * n[2] / un;                   // along -up from the mount to the ground
        let Lw = t - S.wheelR;
        wh.contact = Lw < S.rest;
        Lw = clamp(Lw, S.rest - S.travel - 0.06, S.rest);
        const x = S.rest - Lw;
        wh.L = Lw; wh.x = x; comp.push(x);
      }
      for (let i = 0; i < 4; i++) {
        const wh = this.wheels[i], other = this.wheels[i ^ 1];
        const p = add(this.p, toWorld(M, wh.mount));
        const n = wh.surf.n;
        const vp = add(this.v, cross(this.w, sub(p, this.p)));
        let Fs = 0;
        if (wh.contact) {
          const xd = -dot(vp, up);
          Fs = wh.k * wh.x + wh.c * xd * (xd > 0 ? 0.75 : 1.35);
          if (wh.x > S.travel) Fs += wh.k * 12 * (wh.x - S.travel) + wh.c * 4 * Math.max(xd, 0);
          Fs += S.arb[wh.front ? 0 : 1] * (wh.x - (other.contact ? other.x : 0));
          Fs = Math.max(Fs, 0);
        }
        const Fz = Fs * Math.max(dot(up, n), 0);
        wh.Fz = Fz;
        const centre = sub(p, scl(up, wh.L));
        const c = sub(centre, scl(n, S.wheelR));
        const dl_ = wh.front ? (wh.left ? dl : dr) : 0;
        wh.steer = dl_;
        const fb = add(scl(fwdB, Math.cos(dl_)), scl(cross(up, fwdB), Math.sin(dl_)));
        const fwd = nrm(sub(fb, scl(n, dot(fb, n))));
        const side = cross(n, fwd);
        const vc = add(this.v, cross(this.w, sub(c, this.p)));
        const vx = dot(vc, fwd), vy = dot(vc, side);
        const sf_ = wh.surf;
        const mu = sf_.mu * S.tire, kpk = sf_.kpk, apk = sf_.apk, C = sf_.C;
        const den = Math.max(Math.abs(vx), 3);
        const r = S.wheelR;
        const sy = -vy / den;
        const force = w => {
          const kap = (w * r - vx) / den;
          const nx = kap / kpk, ny = sy / apk, s = Math.hypot(nx, ny);
          if (s < 1e-9) return [0, 0, kap];
          const f = mu * Fz * grip(s, C) / s;
          return [f * nx, f * ny, kap];
        };
        // drive torque to this wheel: the axle's share, split by an open diff with a viscous limited slip
        const share = wh.front ? S.split : 1 - S.split;
        let Td = Tw * share / 2;
        if (wh.driven && S.lsd) Td += S.lsd * (other.w - wh.w);
        // brakes: the pedal (front-biased) and the handbrake on the rear; ABS backs off a wheel locking up
        let Tb = inp.brk * S.brake * (wh.front ? S.brakeBias : 1 - S.brakeBias) * 2;
        if (!wh.front && inp.hand) Tb = Math.max(Tb, S.brake * 1.2);
        if (!wh.front && this.stopT > 0.5 && inp.thr < 0.05) Tb = Math.max(Tb, S.brake * 0.4);   // auto-hold when stopped
        if (this.abs && Tb > 0 && !(inp.hand && !wh.front) && wh.contact && wh.kappa < -kpk * 1.2 && Math.abs(vx) > 2) Tb *= 0.35;
        const I = S.wheelI + (wh.driven ? Ieng : 0);
        let w0 = wh.w;
        let fx = 0, fy = 0;
        if (wh.contact && Fz > 0) {
          const f0 = force(w0)[0], eps = 0.05;
          const slope = Math.max(0, (force(w0 + eps)[0] - force(w0 - eps)[0]) / (2 * eps));
          let wn = w0 + dt * (Td - r * f0) / (I + dt * r * slope);
          const dB = dt * Tb / (I + dt * r * slope);
          wn = Math.abs(wn) <= dB ? 0 : wn - Math.sign(wn) * dB;
          wh.w = wn;
          const ff = force(wn);
          fx = ff[0]; fy = ff[1]; wh.kappa = ff[2];
          // rolling resistance of the surface, smooth through zero
          fx -= Math.tanh(vx / 0.6) * sf_.crr * Fz * (sf_.crrV ? 1 + Math.abs(vx) / sf_.crrV : 1);
          wh.alpha = Math.atan2(-vy, Math.max(Math.abs(vx), 0.5));
          wh.slip = Math.hypot(wh.kappa / kpk, sy / apk);
        } else {
          let wn = w0 + dt * Td / I;
          const dB = dt * Tb / I;
          wh.w = Math.abs(wn) <= dB ? 0 : wn - Math.sign(wn) * dB;
          wh.w *= 1 - dt * 0.4;
          wh.kappa = 0; wh.slip = 0; wh.alpha = 0;
        }
        wh.Fx = fx; wh.Fy = fy;
        wh.spin += wh.w * dt;
        if (Fs > 0) apply(scl(up, Fs), centre);
        if (fx || fy) apply(add(scl(fwd, fx), scl(side, fy)), c);
      }

      // ---- the air, from its motion past the car (the wind from windAt every step: the model's, a tornado's):
      //  drag on the front; a side force on the whole side (a box broadside: Cy ~1), acting at the side's middle --
      //  above the centre of gravity, so a crosswind leans the car onto its downwind wheels; lift, from the speed
      //  along it and the crosswind over the roof (Cl ~0.6), centred toward the windward side; an updraft lifting
      //  the floor.  A broadside SUV starts to slide at ~50 m/s on grass and tips onto its downwind wheels at
      //  ~52-55 (a sedan, lower and flatter, slides first and tips later); gusts and a tornado's turning, changing
      //  wind roll it over.
      if (this.windAt) this.wind = this.windAt(this.p[0], this.p[1], this.p[2]);
      const va = toBody(M, sub(this.v, this.wind));
      const [dl0, dw0, dh0] = S.dims, aSide = dl0 * (dh0 - S.ground) * 0.9, aTop = dl0 * dw0 * 0.9;
      const ax = -0.5 * RHO * S.cdA * va[0] * Math.abs(va[0]);
      const ay = -0.5 * RHO * (S.cy || 0.85) * aSide * va[1] * Math.abs(va[1]);
      const lift = 0.5 * RHO * (S.clA * va[0] * va[0] + (S.cls || 0.35) * aTop * va[1] * va[1]);
      const az = lift - 0.5 * RHO * aTop * 0.9 * va[2] * Math.abs(va[2]);
      const zSide = (S.ground + dh0) / 2 - S.cgH;
      apply(toWorld(M, [ax, ay, 0]), add(this.p, toWorld(M, [-0.08 * dl0, 0, zSide])));
      // the lift toward the windward side (where the air comes from: against the side force)
      apply(toWorld(M, [0, 0, az]), add(this.p, toWorld(M, [0, ay ? -Math.sign(ay) * 0.22 * dw0 : 0, dh0 - S.cgH])));
      // strong tornado updraft and vortex suction lofting (30% tighter lofting radius)
      this.airW = Math.hypot(this.wind[0], this.wind[1]);
      const wUp = (this.wind[2] || 0) - this.v[2];
      if (wUp > 0 || this.airW > 52) {
        const vortLift = this.airW > 52 ? S.mass * G * Math.min(2.2, Math.pow((this.airW - 52) / 25, 1.6)) : 0;
        const updraftForce = S.mass * Math.max(0, wUp * 1.65) + vortLift;
        apply([0, 0, updraftForce], add(this.p, toWorld(M, [0.05 * dl0, 0, 0.15])));
      }
      // the air damps a car turning over in it, plus subtle high-speed yaw stability damping when wheels are planted
      const wl = len(this.w);
      if (wl > 0.5) Tq = add(Tq, scl(this.w, -RHO * dl0 * dl0 * dw0 * 0.6 * wl));
      const grounded = this.wheels.reduce((s, w) => s + (w.contact ? 1 : 0), 0);
      if (grounded >= 3 && speed > 5) Tq = add(Tq, scl(up, -S.mass * 1.45 * Math.min(speed, 35) * wbYaw));

      // ---- the body against the ground (rolled over, nosed into a ditch, bottomed out)
      let hit = 0;
      for (const cb of this.corners) {
        const p = add(this.p, toWorld(M, cb));
        const g = this.ground(p[0], p[1]);
        const pen = (g.h - p[2]) * g.n[2];
        if (pen <= 0) continue;
        const vp = add(this.v, cross(this.w, sub(p, this.p)));
        const vn = dot(vp, g.n);
        // (the push fades as the body comes out at 2-4 m/s: ground that rose under the car, or a step driven into,
        // sets it on top instead of throwing it -- 1 m threw it 9 m up, 4 m 190)
        const Fn = Math.max(0, 9 * S.mass * 12 * pen * clamp((4 - vn) / 2, 0, 1) - S.mass * 2.5 * vn);
        const vt = sub(vp, scl(g.n, vn)), vtl = len(vt);
        const Ff = vtl > 1e-3 ? scl(vt, -Math.min(0.6 * Fn, S.mass * 3 * vtl) / vtl) : [0, 0, 0];
        apply(add(scl(g.n, Fn), Ff), p);
        hit = Math.max(hit, -vn);
      }
      // ---- walls, trunks, props and other cars
      if (this.solid) {
        for (const cb of this.probes) {
          const p = add(this.p, toWorld(M, cb));
          const s = this.solid(p[0], p[1], p[2]);
          if (!s) continue;
          const sv = s.v || [0, 0, 0];
          const vp = sub(add(this.v, cross(this.w, sub(p, this.p))), sv);
          const vn = dot(vp, s.n);
          const Fn = Math.max(0, S.mass * 300 * s.d - S.mass * 35 * Math.min(vn, 0));
          const vt = sub(vp, scl(s.n, vn)), vtl = len(vt);
          const Ff = vtl > 1e-3 ? scl(vt, -Math.min(0.45 * Fn, S.mass * 4 * vtl) / vtl) : [0, 0, 0];
          apply(add(scl(s.n, Fn), Ff), p);
          hit = Math.max(hit, -vn);
        }
      }
      this.impact = Math.max(this.impact * Math.exp(-dt * 3), hit);

      // ---- integrate
      const a = scl(F, 1 / S.mass);
      this.v = add(this.v, scl(a, dt));
      this.p = add(this.p, scl(this.v, dt));
      // angular: in body axes (diagonal inertia), with the gyroscopic term
      const wb = toBody(M, this.w), tb = toBody(M, Tq), I = this.I;
      const Iw = [I[0] * wb[0], I[1] * wb[1], I[2] * wb[2]];
      const gy = cross(wb, Iw);
      const wbn = [wb[0] + dt * (tb[0] - gy[0]) / I[0], wb[1] + dt * (tb[1] - gy[1]) / I[1], wb[2] + dt * (tb[2] - gy[2]) / I[2]];
      this.w = toWorld(M, wbn);
      const [qw, qx, qy, qz] = this.q, [wx, wy, wz] = this.w, h = 0.5 * dt;
      const q = [qw + h * (-wx * qx - wy * qy - wz * qz), qx + h * (wx * qw + wy * qz - wz * qy),
                 qy + h * (wy * qw + wz * qx - wx * qz), qz + h * (wz * qw + wx * qy - wy * qx)];
      const ql = Math.hypot(...q);
      this.q = q.map(v => v / ql);
      // the driver's g (body axes, for the HUD and camera sway)
      const ab = toBody(M, a);
      this.gforce[0] += (ab[0] / G - this.gforce[0]) * Math.min(1, dt * 8);
      this.gforce[1] += (ab[1] / G - this.gforce[1]) * Math.min(1, dt * 8);
    }

    // OBB probe check against another vehicle (multiplayer chasers or traffic/parked cars)
    probeOtherCar(x, y, z, o) {
      if (!o || !o.p) return null;
      const S2 = SPECS[o.kind] || SPECS.suv;
      const [dl, dw, dh] = S2.dims;
      const dz = z - (o.p[2] - S2.cgH);
      if (dz < 0 || dz > dh) return null;
      const M2 = o.M || (o.q ? qmat(o.q) : [[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
      const rel = [x - o.p[0], y - o.p[1], z - o.p[2]];
      const bx = dot(M2[0], rel), by = dot(M2[1], rel);
      const a = S2.cgFront, b = S2.wheelbase - a;
      const x0 = -b - (dl - S2.wheelbase) / 2, x1 = a + (dl - S2.wheelbase) / 2, hw = dw / 2;
      if (bx < x0 || bx > x1 || by < -hw || by > hw) return null;
      const pens = [x1 - bx, bx - x0, hw - by, by + hw];
      const idx = pens.indexOf(Math.min(...pens));
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]][idx];
      const nx = M2[0][0] * dirs[0] + M2[1][0] * dirs[1];
      const ny = M2[0][1] * dirs[0] + M2[1][1] * dirs[1];
      return { n: [nx, ny, 0], d: Math.min(pens[idx], 1.5), v: o.v || [0, 0, 0] };
    }

    // Direct hull-to-hull impulse & separation against other vehicles: the two bodies seen from above, as rectangles.
    // They touch unless some side of one has the whole other beyond it; pushed apart along the side they overlap least
    collideCars(others) {
      if (!others || !others.length) return;
      const S1 = this.spec, A = footprint(S1, this.p, qmat(this.q));
      for (const o of others) {
        if (!o || !o.p || Math.abs(this.p[2] - o.p[2]) > 2.2) continue;
        const S2 = SPECS[o.kind] || SPECS.suv;
        if (Math.hypot(this.p[0] - o.p[0], this.p[1] - o.p[1]) > S1.dims[0] + S2.dims[0]) continue;
        const B = footprint(S2, o.p, o.q ? qmat(o.q) : qmat(qyaw(0)));
        const dx = A.c[0] - B.c[0], dy = A.c[1] - B.c[1];
        let pen = Infinity, nx = 0, ny = 0;
        for (const [ax, ay] of [A.f, A.s, B.f, B.s]) {
          const d = dx * ax + dy * ay, over = reach(A, ax, ay) + reach(B, ax, ay) - Math.abs(d);
          if (over < pen) { pen = over; nx = d < 0 ? -ax : ax; ny = d < 0 ? -ay : ay; }
        }
        if (pen <= 0) continue;
        this.p[0] += nx * pen * 0.85; this.p[1] += ny * pen * 0.85;
        A.c[0] += nx * pen * 0.85; A.c[1] += ny * pen * 0.85;
        const ov = o.v || [0, 0, 0];
        const vn = (this.v[0] - ov[0]) * nx + (this.v[1] - ov[1]) * ny;
        if (vn < 0) {
          // where they touch: the middle of the corners of either that are in the other
          const at = corners(A).filter(q => holds(B, q, pen)).concat(corners(B).filter(q => holds(A, q, pen)));
          const n = at.length || 1, rx = at.reduce((s, q) => s + q[0], 0) / n - this.p[0], ry = at.reduce((s, q) => s + q[1], 0) / n - this.p[1];
          const e = 0.35, m1 = S1.mass, m2 = S2.mass, arm = at.length ? rx * ny - ry * nx : 0;
          const j = -(1 + e) * vn / (1 / m1 + 1 / m2 + arm * arm / this.I[2]);
          this.v[0] += (j / m1) * nx;
          this.v[1] += (j / m1) * ny;
          this.w[2] += arm * j / this.I[2];
          this.impact = Math.max(this.impact, -vn);
        }
      }
    }

    // what the HUD and the renderer need
    get speed() { return len(this.v); }
    get forwardSpeed() { return dot(this.v, qmat(this.q)[0]); }
    get matrix() { return qmat(this.q); }
    get yaw() { const f = qmat(this.q)[0]; return Math.atan2(f[1], f[0]); }
    get upright() { return qmat(this.q)[2][2]; }
    // the wheels' centres (world) and their spin and steer, for drawing
    wheelPoses() {
      const M = qmat(this.q), up = M[2];
      return this.wheels.map(wh => ({ c: sub(add(this.p, toWorld(M, wh.mount)), scl(up, wh.L)), steer: wh.steer, spin: wh.spin, left: wh.left }));
    }
  }

  const api = { Car, SPECS, DT, qmat, toWorld, toBody };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CarPhys = api;
})(typeof window !== 'undefined' ? window : globalThis);
