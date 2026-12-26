'use strict';
// Chase mode's sound, made in the browser (Web Audio, no recordings):
//  - the engine: its firing pulses at the revs (a band-limited pulse whose harmonics fall away quickly -- no square
//    wave -- plus the half-order lope, a little cylinder-to-cylinder unevenness, two exhaust resonances, a soft
//    clipper and a low-pass that opens with the throttle), intake noise, the tyres squealing past their grip, the
//    road's rumble;
//  - the wind: the model's ground-relative wind at the car (chase.py air(), gusting about its mean towards the
//    gust): a broadband rush that grows and brightens with it, a howl (two resonances) from a gale up, and the
//    deep roar of a tornado's winds -- or of a tornado near the car -- from about 35 m/s;
//  - the rain: a hiss and the drops' patter at the model's rain rate, on the roof and muffled from inside the car;
//    snow falls nearly silent (it only damps the rain's share).
// update(s) once a frame with the state; start() from a click (browsers start audio only on a gesture).
const Sound = (() => {
  let ac = null, out = null, cabin = null, n = {}, drop = null, nextDrop = 0, nextHail = 0, gustT = 0;
  const lvl = { wind: 0, rain: 0, hail: 0 };
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  // looped noise: white, pink (Voss-McCartney-ish, Paul Kellet's filter) or brown
  function noise(kind, secs = 4) {
    const len = Math.round(ac.sampleRate * secs), b = ac.createBuffer(1, len, ac.sampleRate), d = b.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (kind === 'white') d[i] = w * 0.5;
      else if (kind === 'pink') {
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856; b4 = 0.55000 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.0168980;
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11; b6 = w * 0.115926;
      } else { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
    }
    // no click at the loop's seam
    const f = Math.round(ac.sampleRate * 0.05);
    for (let i = 0; i < f; i++) { const a = i / f; d[i] = d[i] * a + d[len - f + i] * (1 - a); }
    return b;
  }
  function src(buf) { const s = ac.createBufferSource(); s.buffer = buf; s.loop = true; s.start(ac.currentTime + Math.random() * 0.1, Math.random() * buf.duration); return s; }
  const gain = v => { const g = ac.createGain(); g.gain.value = v; return g; };
  function filt(type, f, Q = 0.7) { const x = ac.createBiquadFilter(); x.type = type; x.frequency.value = f; x.Q.value = Q; return x; }
  const chain = (...a) => { for (let i = 0; i < a.length - 1; i++) a[i].connect(a[i + 1]); return a[a.length - 1]; };
  function shaper(k) {
    const s = ac.createWaveShaper(), c = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; c[i] = Math.tanh(k * x) / Math.tanh(k); }
    s.curve = c; return s;
  }

  function start() {
    if (ac) { if (ac.state === 'suspended') ac.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ac = new AC();
    out = gain(0.7); out.connect(ac.destination);
    const comp = ac.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4; comp.connect(out);
    // what comes from outside the car goes through the cabin (muffled from the hood and driver's seat)
    cabin = filt('lowpass', 20000, 0.5); cabin.connect(comp);
    const W = noise('white'), P = noise('pink'), B = noise('brown');
    // ---- the engine
    // the firing pulse: harmonics falling as k^-1.5 (a sawtooth's fall as k^-1 -- buzzy -- and a square's carry
    // every odd one), with a gentle ripple in the spectrum, so it reads as a pulse of exhaust gas, not a synth wave
    const re = new Float32Array(48), im = new Float32Array(48);
    for (let k = 1; k < 48; k++) im[k] = Math.pow(k, -1.5) * (0.75 + 0.25 * Math.cos(k * 1.1));
    n.saw = ac.createOscillator(); n.saw.setPeriodicWave(ac.createPeriodicWave(re, im));
    n.sub = ac.createOscillator(); n.sub.type = 'sine';                 // the half order: the engine's lope
    n.tri = ac.createOscillator(); n.tri.type = 'triangle';             // a soft octave above, for body at high revs
    n.mixE = gain(1);
    chain(n.saw, gain(0.5), n.mixE); chain(n.sub, gain(0.42), n.mixE); chain(n.tri, gain(0.12), n.mixE);
    // cylinder-to-cylinder unevenness: the pitch wanders a few cents, the level pulses at the half order
    n.jit1 = ac.createOscillator(); n.jit1.frequency.value = 3.1;
    n.jit2 = ac.createOscillator(); n.jit2.frequency.value = 7.3;
    const jg = gain(5);
    n.jit1.connect(jg); n.jit2.connect(jg); jg.connect(n.saw.detune); jg.connect(n.sub.detune);
    n.lope = ac.createOscillator(); n.lope.type = 'sine'; n.lopeG = gain(0);
    n.lope.connect(n.lopeG);
    n.drive = shaper(1.6);
    // the exhaust's resonances (fixed by the pipe, not the revs)
    n.ex1 = ac.createBiquadFilter(); n.ex1.type = 'peaking'; n.ex1.frequency.value = 105; n.ex1.Q.value = 1.4; n.ex1.gain.value = 5;
    n.ex2 = ac.createBiquadFilter(); n.ex2.type = 'peaking'; n.ex2.frequency.value = 230; n.ex2.Q.value = 1.6; n.ex2.gain.value = 3.5;
    n.eLP = filt('lowpass', 500, 0.9);
    n.eG = gain(0);
    n.lopeG.connect(n.eG.gain);
    chain(n.mixE, n.drive, n.ex1, n.ex2, n.eLP, n.eG, comp);
    n.intake = filt('bandpass', 400, 1.5); n.inG = gain(0);
    chain(src(W), n.intake, n.inG, comp);
    for (const o of [n.saw, n.sub, n.tri, n.jit1, n.jit2, n.lope]) o.start();
    // ---- the tyres and the road
    n.sq1 = filt('bandpass', 1150, 7); n.sq2 = filt('bandpass', 2350, 9); n.sqG = gain(0);
    const tw = src(W); tw.connect(n.sq1); tw.connect(n.sq2); n.sq1.connect(n.sqG); n.sq2.connect(n.sqG); n.sqG.connect(comp);
    n.roadLP = filt('lowpass', 220, 0.8); n.roadG = gain(0);
    chain(src(B), n.roadLP, n.roadG, comp);
    // ---- the wind
    n.rushLP = filt('lowpass', 400, 0.6); n.rushHP = filt('highpass', 60, 0.5); n.rushG = gain(0);
    chain(src(P), n.rushHP, n.rushLP, n.rushG, cabin);
    n.howl1 = filt('bandpass', 420, 10); n.howl2 = filt('bandpass', 760, 12); n.howlG = gain(0);
    const hp = src(P); hp.connect(n.howl1); hp.connect(n.howl2); n.howl1.connect(n.howlG); n.howl2.connect(n.howlG); n.howlG.connect(cabin);
    n.roarLP = filt('lowpass', 110, 0.9); n.roarG = gain(0);
    chain(src(B), n.roarLP, n.roarG, comp);              // the roar comes through the car's body: not muffled
    // ---- the rain
    n.hissHP = filt('highpass', 1400, 0.5); n.hissLP = filt('lowpass', 9000, 0.5); n.hissG = gain(0);
    chain(src(W), n.hissHP, n.hissLP, n.hissG, cabin);
    n.patG = gain(1); n.patG.connect(comp);
    // one drop: a tick of noise that dies away in a few ms
    const len = Math.round(ac.sampleRate * 0.03);
    drop = ac.createBuffer(1, len, ac.sampleRate);
    const d = drop.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ac.sampleRate * 0.0035));
  }

  // a smooth wander in -1..1 (for the gusts)
  const wander = t => 0.55 * Math.sin(t * 0.37) + 0.3 * Math.sin(t * 0.93 + 1.3) + 0.15 * Math.sin(t * 2.1 + 0.4);

  // s: { rpm, idle, redline, thr, cyl, speed m/s, slip (the most-slipping tyre, 1 = its peak), rough, wind m/s,
  //      gust m/s, tornado (0..1: a tornado's roar from nearby), rain 0..1, snow 0..1, inside (hood / driver view),
  //      vol 0..1, dt s }
  function update(s) {
    if (!ac || ac.state !== 'running') return;
    const t = ac.currentTime, k = 0.06;            // the time constant every level glides with
    const set = (p, v, tc = k) => p.setTargetAtTime(v, t, tc);
    set(out.gain, clamp(s.vol, 0, 1) * 0.9, 0.05);
    set(cabin.frequency, s.inside ? 1300 : 18000, 0.15);
    // ---- the engine
    const rf = clamp((s.rpm - s.idle) / (s.redline - s.idle), 0, 1);
    const fire = s.rpm / 60 * (s.cyl / 2);
    set(n.saw.frequency, fire, 0.02); set(n.sub.frequency, fire / 2, 0.02); set(n.tri.frequency, fire * 2, 0.02);
    set(n.lope.frequency, Math.max(1, s.rpm / 120), 0.05);
    const eg = (0.04 + 0.085 * s.thr + 0.04 * rf) * (s.inside ? 1.05 : 0.8);
    set(n.eLP.frequency, 150 + fire * 1.8 + 1100 * s.thr * (0.35 + rf), 0.03);
    set(n.eG.gain, eg, 0.03);
    // the lope pulses the level by 12-24 % of itself (never past it: the level cannot go negative), most off the throttle
    set(n.lopeG.gain, eg * (0.12 + 0.12 * (1 - s.thr)), 0.1);
    set(n.intake.frequency, 300 + fire * 3, 0.03); set(n.inG.gain, 0.035 * s.thr * (0.3 + rf), 0.04);
    set(n.sqG.gain, 0.22 * smooth(1.0, 1.6, s.slip) * smooth(1, 6, s.speed), 0.04);
    set(n.roadG.gain, (0.05 + 0.25 * s.rough) * smooth(0.5, 35, s.speed), 0.1);
    set(n.roadLP.frequency, 140 + 6 * s.speed, 0.1);
    // ---- the wind: gusting between the mean and the gust
    gustT += s.dt;
    const g = clamp(wander(gustT * (0.6 + s.wind / 40)), -1, 1) * 0.5 + 0.5;
    const W = s.wind + (Math.max(s.gust, s.wind) - s.wind) * g;
    lvl.wind = W;
    set(n.rushG.gain, 0.5 * Math.pow(smooth(0, 45, W), 1.3), 0.12);
    set(n.rushLP.frequency, 260 + 55 * W, 0.12);
    set(n.howlG.gain, 0.32 * smooth(12, 38, W), 0.15);
    set(n.howl1.frequency, 300 + 9 * W + 40 * g, 0.2); set(n.howl2.frequency, 560 + 14 * W + 70 * g, 0.2);
    const roar = Math.max(smooth(32, 80, W), clamp(s.tornado, 0, 1));
    set(n.roarG.gain, 0.9 * roar, 0.25); set(n.roarLP.frequency, 80 + 70 * roar, 0.25);
    // ---- the rain (snow damps it)
    const R = clamp(s.rain, 0, 1) * (1 - 0.85 * clamp(s.snow, 0, 1));
    lvl.rain = R;
    set(n.hissG.gain, 0.32 * R, 0.3);
    // the patter: Poisson drops, a few hundred a second at the heaviest (on the roof from inside: lower, louder)
    const rate = (s.inside ? 260 : 140) * R * R + 6 * R;
    if (nextDrop < t) nextDrop = t;
    let budget = 60;
    while (rate > 0.5 && nextDrop < t + 0.12 && budget-- > 0) {
      nextDrop += -Math.log(1 - Math.random()) / rate;
      const b = ac.createBufferSource(); b.buffer = drop;
      b.playbackRate.value = s.inside ? 0.35 + 0.3 * Math.random() : 0.7 + 0.8 * Math.random();
      const gd = gain((s.inside ? 0.3 : 0.12) * (0.3 + Math.random()));
      chain(b, gd, n.patG); b.start(nextDrop);
    }
    // ---- the hail: sharp resonant metallic thuds on the roof/hood when inside, crisp ice impacts outside
    const H = clamp(s.hail || 0, 0, 1);
    lvl.hail = H;
    const hRate = (s.inside ? 95 : 55) * H * H + 4 * H;
    if (nextHail < t) nextHail = t;
    let hBudget = 35;
    while (hRate > 0.3 && nextHail < t + 0.12 && hBudget-- > 0) {
      nextHail += -Math.log(1 - Math.random()) / hRate;
      const b = ac.createBufferSource(); b.buffer = drop;
      const big = Math.random() < 0.25 + 0.5 * H;
      b.playbackRate.value = s.inside ? (big ? 0.18 + 0.15 * Math.random() : 0.28 + 0.25 * Math.random())
                                      : (0.55 + 0.65 * Math.random());
      const bp = filt('bandpass', s.inside ? (big ? 420 : 780) + 450 * Math.random() : 1400 + 900 * Math.random(), s.inside ? 2.4 : 1.5);
      const gd = gain((s.inside ? (big ? 0.85 : 0.45) : 0.22) * (0.4 + 0.6 * H) * (0.5 + 0.5 * Math.random()));
      chain(b, bp, gd, n.patG);
      b.start(nextHail);
    }
  }

  // thunder from a flash d m away, heard d / 343 s later: close ones a crack first, then the rumble rolling for
  // several seconds, darker and weaker with distance (nothing past ~25 km); in the cloud quieter than to the ground
  let thBrown = null, thWhite = null;
  function thunder(d, cg) {
    if (!ac || ac.state !== 'running' || d > 25000) return;
    if (!thBrown) { thBrown = noise('brown', 12); thWhite = noise('white', 2); }
    const t0 = ac.currentTime + d / 343, len = 5 + Math.min(7, d / 2200) + Math.random() * 2;
    const A = Math.min(1.1, 1.5 / (1 + d / 1600)) * (cg ? 1 : 0.6);
    const r = ac.createBufferSource(); r.buffer = thBrown;
    const lp = filt('lowpass', Math.max(110, 2600 / (1 + d / 1500)), 0.5), g = gain(0);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(A * 0.8, t0 + 0.06 + d / 9000);
    let t = t0 + 0.2 + d / 9000;
    for (let k = 0; k < 5 && t < t0 + len - 0.5; k++) {
      t += 0.3 + Math.random() * 1.3;
      g.gain.linearRampToValueAtTime(A * (0.2 + 0.7 * Math.random()) * Math.exp(-(t - t0) / (len * 0.5)), Math.min(t, t0 + len - 0.4));
    }
    g.gain.linearRampToValueAtTime(0, t0 + len);
    chain(r, lp, g, cabin);
    r.start(t0, Math.random() * 5); r.stop(t0 + len + 0.1);
    if (cg && d < 3000) {                                 // the crack of a close strike
      const c = ac.createBufferSource(); c.buffer = thWhite;
      const hp = filt('highpass', 600, 0.5), gc = gain(0), Ac = 0.9 / (1 + d / 500);
      gc.gain.setValueAtTime(0, t0); gc.gain.linearRampToValueAtTime(Ac, t0 + 0.004);
      gc.gain.exponentialRampToValueAtTime(0.001, t0 + 0.35);
      chain(c, hp, gc, cabin);
      c.start(t0, Math.random()); c.stop(t0 + 0.4);
    }
  }

  // a power flash (a transformer blowing, a downed line arcing) d m away at strength I 0..1, heard d / 343 s later:
  // close ones a sharp bang with a metallic ring, then a buzzing arc (the mains hum's 60 Hz harmonics and crackle)
  // for 0.3-1.5 s; from ~1.5 km a muffled thump with a little crackle; past ~6 km a faint low thump; nothing past
  // ~12 km. At most 4 heard at once (a flash is dropped when 4 others sound over its own moment: a far one waiting
  // for its sound to arrive does not crowd out a near one), at most 24 waiting or sounding; every node is
  // disconnected when its voice ends.
  let pfVoices = 0, pfHum = null;
  const pfWin = [];                                       // [from, to] (ac time) of each voice waiting or sounding
  function powerFlash(d, I) {
    if (!ac || ac.state !== 'running' || !(d >= 0) || d > 12000 || pfVoices >= 24) return;
    const now = ac.currentTime, f0 = now + d / 343, f1 = f0 + 1.6;
    for (let i = pfWin.length - 1; i >= 0; i--) if (pfWin[i][1] < now) pfWin.splice(i, 1);
    let over = 0;
    for (const w of pfWin) if (w[0] < f1 && w[1] > f0) over++;
    if (over >= 4) return;
    I = clamp(+I || 0, 0, 1);
    if (I <= 0.01) return;
    if (!thBrown) { thBrown = noise('brown', 12); thWhite = noise('white', 2); }
    if (!pfHum) {                                         // the arc's buzz: 60 Hz and its harmonics, odd ones strong
      const re = new Float32Array(32), im = new Float32Array(32);
      for (let k = 1; k < 32; k++) im[k] = Math.pow(k, -0.8) * (k % 2 ? 1 : 0.55) * (k === 2 ? 1.6 : 1);
      pfHum = ac.createPeriodicWave(re, im);
    }
    const t0 = ac.currentTime + d / 343, nodes = [];
    let end = t0, last = null;
    const mk = x => { nodes.push(x); return x; };
    const play = (s, a, b, off) => {                      // start/stop a source, keeping the voice's last one
      if (off === undefined) s.start(a); else s.start(a, off);
      s.stop(b);
      if (b >= end) { end = b; last = s; }
    };
    const noiseSrc = buf => { const s = mk(ac.createBufferSource()); s.buffer = buf; s.loop = true; return s; };
    // a gate that snaps between silence and random levels: crackle
    const bursts = (g, a, b, lv, step) => {
      g.gain.setValueAtTime(0, a);
      for (let t = a; t < b; t += step * (0.4 + 1.2 * Math.random()))
        g.gain.setValueAtTime(Math.random() < 0.45 ? lv * (0.3 + 0.7 * Math.random()) : 0, t);
      g.gain.setValueAtTime(0, b);
    };
    // the voice's bus: darker with distance
    const bus = mk(filt('lowpass', d < 1500 ? Math.max(1500, 16000 / (1 + d / 400)) : Math.max(220, 3000 / (1 + d / 1500)), 0.5));
    bus.connect(cabin);
    if (d < 1500) {
      const A = I * Math.min(1, 1.4 / (1 + d / 250));
      // the bang: a broadband transient, a low thump under it and a metallic ring after it
      const c = noiseSrc(thWhite), hp = mk(filt('highpass', 300, 0.5)), gc = mk(gain(0));
      gc.gain.setValueAtTime(0, t0); gc.gain.linearRampToValueAtTime(A, t0 + 0.002);
      gc.gain.exponentialRampToValueAtTime(0.001, t0 + 0.25);
      chain(c, hp, gc, bus);
      const ring = mk(filt('bandpass', 1800 + 1500 * Math.random(), 18)), gr = mk(gain(0));
      gr.gain.setValueAtTime(0, t0); gr.gain.linearRampToValueAtTime(A * 2.5, t0 + 0.003);
      gr.gain.exponentialRampToValueAtTime(0.001, t0 + 0.6);
      chain(c, ring, gr, bus);
      play(c, t0, t0 + 0.65, Math.random());
      const th = noiseSrc(thBrown), tl = mk(filt('lowpass', 180, 0.7)), gt = mk(gain(0));
      gt.gain.setValueAtTime(0, t0); gt.gain.linearRampToValueAtTime(A * 1.2, t0 + 0.01);
      gt.gain.exponentialRampToValueAtTime(0.001, t0 + 0.5);
      chain(th, tl, gt, bus);
      play(th, t0, t0 + 0.55, Math.random() * 5);
      // the arc: a gritty, fluttering mains buzz with crackle, longer the stronger the flash
      const a0 = t0 + 0.03, L = 0.3 + 1.2 * I * (0.4 + 0.6 * Math.random()), a1 = a0 + L;
      const o = mk(ac.createOscillator());
      o.setPeriodicWave(pfHum); o.frequency.value = 60 * (1 + (Math.random() - 0.5) * 0.01);
      const sh = mk(shaper(3)), gh = mk(gain(0)), Ah = A * 0.35;
      gh.gain.setValueAtTime(0, a0); gh.gain.linearRampToValueAtTime(Ah, a0 + 0.02);
      for (let t = a0 + 0.05; t < a1 - 0.08; t += 0.04 + 0.08 * Math.random())
        gh.gain.setValueAtTime(Ah * (0.35 + 0.65 * Math.random()), t);
      gh.gain.linearRampToValueAtTime(0, a1);
      chain(o, sh, gh, bus);
      play(o, a0, a1 + 0.05);
      const cr = noiseSrc(thWhite), cb = mk(filt('bandpass', 3000, 0.7)), gk = mk(gain(0));
      bursts(gk, a0, a1, A * 0.6, 0.02);
      chain(cr, cb, gk, bus);
      play(cr, a0, a1 + 0.05, Math.random());
    } else if (d < 6000) {
      const A = I * 0.7 / (1 + d / 1500);
      // a muffled boom and a little crackle
      const th = noiseSrc(thBrown), tl = mk(filt('lowpass', 160, 0.7)), gt = mk(gain(0));
      gt.gain.setValueAtTime(0, t0); gt.gain.linearRampToValueAtTime(A * 1.3, t0 + 0.015);
      gt.gain.exponentialRampToValueAtTime(0.001, t0 + 0.9);
      chain(th, tl, gt, bus);
      play(th, t0, t0 + 0.95, Math.random() * 5);
      const L = 0.3 + 0.5 * I * Math.random();
      const cr = noiseSrc(thWhite), cb = mk(filt('bandpass', 1200, 0.8)), gk = mk(gain(0));
      bursts(gk, t0 + 0.02, t0 + 0.02 + L, A * 0.3, 0.03);
      chain(cr, cb, gk, bus);
      play(cr, t0, t0 + 0.07 + L, Math.random());
    } else {
      const A = I * 0.25 / (1 + d / 3000) * smooth(12000, 6000, d);
      if (A < 0.004) { bus.disconnect(); return; }
      // a faint low thump
      const th = noiseSrc(thBrown), tl = mk(filt('lowpass', 110, 0.7)), gt = mk(gain(0));
      gt.gain.setValueAtTime(0, t0); gt.gain.linearRampToValueAtTime(A, t0 + 0.04);
      gt.gain.exponentialRampToValueAtTime(0.001, t0 + 1.4);
      chain(th, tl, gt, bus);
      play(th, t0, t0 + 1.45, Math.random() * 5);
    }
    pfVoices++;
    pfWin.push([t0, end]);
    last.onended = () => { pfVoices = Math.max(0, pfVoices - 1); for (const x of nodes) x.disconnect(); };
  }

  // the tornado sirens (sirens.js): list [{ id, g 0..1, lp Hz, rev 0..1, tune, pan -1..1 }], each frame; one not in it
  // any more fades out and its nodes are let go.  A mechanical siren: a chopped tone whose pitch follows its rotor
  const svoices = new Map();
  let sirenWave = null;
  function sirens(list) {
    if (!ac) return;
    const t = ac.currentTime, run = ac.state === 'running';
    if (run) for (const s of list) {
      let v = svoices.get(s.id);
      if (!v) {
        if (!sirenWave) {
          const re = new Float32Array(16), im = new Float32Array(16);
          for (let k = 1; k < 16; k++) im[k] = Math.pow(k, -1.25) * (k % 2 ? 1 : 0.6);
          sirenWave = ac.createPeriodicWave(re, im);
        }
        const o = ac.createOscillator(), lp = filt('lowpass', s.lp, 0.5), g = gain(0), pan = ac.createStereoPanner ? ac.createStereoPanner() : null;
        o.setPeriodicWave(sirenWave); o.frequency.value = 470 * s.tune * (0.25 + 0.75 * s.rev);
        if (pan) chain(o, lp, g, pan, cabin); else chain(o, lp, g, cabin);
        o.start();
        svoices.set(s.id, v = { o, lp, g, pan });
      }
      v.o.frequency.setTargetAtTime(470 * s.tune * (0.25 + 0.75 * s.rev), t, 0.08);
      v.lp.frequency.setTargetAtTime(s.lp, t, 0.2);
      v.g.gain.setTargetAtTime(0.3 * s.g, t, 0.08);
      if (v.pan) v.pan.pan.setTargetAtTime(clamp(s.pan, -1, 1), t, 0.1);
    }
    for (const [id, v] of svoices) {
      if (list.some(s => s.id === id)) continue;
      svoices.delete(id);
      v.g.gain.cancelScheduledValues(t); v.g.gain.setTargetAtTime(0, t, 0.12);
      v.o.onended = () => { for (const x of [v.o, v.lp, v.g, v.pan]) if (x) x.disconnect(); };
      v.o.stop(t + 0.8);
    }
  }

  function toggle() { if (!ac) return true; if (ac.state === 'running') { ac.suspend(); return false; } ac.resume(); return true; }
  return { start, update, toggle, thunder, powerFlash, sirens, sirenVoices: () => svoices.size, levels: lvl, ctx: () => ac, nodes: n };
})();
window.Sound = Sound;
