'use strict';
// Chase mode's weather radio: when a warning comes in for where you are, an alert in the manner of the Emergency
// Alert System on a weather radio -- three bursts of data-like warble, the two-tone attention signal, a voice
// reading the warning, three short bursts to end it -- all through a small radio speaker (band-limited, a touch of
// crunch and hiss).  Made in the browser (Web Audio and the browser's own speech), on chase mode's sound context
// (sound.js), so N mutes it with everything else.
//  - the warble is random bits, frequency shifted at about the EAS data rate but on its own tones: it sounds the
//    part and carries no real alert header, so no real decoder can take it for one;
//  - the attention signal: 853 Hz and 960 Hz together (5 s for a tornado warning, 3 s for a severe thunderstorm);
//  - a special weather statement gets a short chime and no tones.
// game.js decides when (radioCheck) and draws the banner; this plays.
const WxRadio = (() => {
  const BAUD = 520.83, F_MARK = 2000, F_SPACE = 1500;      // (not EAS's own 2083.3 / 1562.5 Hz)
  let cur = null;                                          // the alert sounding: { nodes, timers, utter }

  // a burst of frequency-shift warble, phase continuous, soft at both ends
  function warble(ac, secs) {
    const sr = ac.sampleRate, n = Math.round(sr * secs), b = ac.createBuffer(1, n, sr), d = b.getChannelData(0);
    const per = sr / BAUD, ramp = Math.round(sr * 0.006);
    let ph = 0, bit = 0;
    for (let i = 0; i < n; i++) {
      if (i % Math.round(per) === 0) bit = Math.random() < 0.5 ? 1 : 0;
      ph += 2 * Math.PI * (bit ? F_MARK : F_SPACE) / sr;
      const env = Math.min(1, i / ramp, (n - 1 - i) / ramp);
      d[i] = Math.sin(ph) * 0.5 * env;
    }
    return b;
  }
  // the attention signal: the two tones together
  function attention(ac, secs) {
    const sr = ac.sampleRate, n = Math.round(sr * secs), b = ac.createBuffer(1, n, sr), d = b.getChannelData(0);
    const ramp = Math.round(sr * 0.02);
    for (let i = 0; i < n; i++) {
      const t = i / sr, env = Math.min(1, i / ramp, (n - 1 - i) / ramp);
      d[i] = (Math.sin(2 * Math.PI * 853 * t) + Math.sin(2 * Math.PI * 960 * t)) * 0.27 * env;
    }
    return b;
  }
  function hissBuf(ac) {
    const sr = ac.sampleRate, n = sr * 2, b = ac.createBuffer(1, n, sr), d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * 0.5;
    return b;
  }

  // the radio's little speaker: what every part of an alert goes through
  function speaker(ac, vol, nodes) {
    const g = ac.createGain(); g.gain.value = 0.55 * vol;
    const hp = ac.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 380; hp.Q.value = 0.8;
    const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3300; lp.Q.value = 0.9;
    const pk = ac.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 1700; pk.gain.value = 5; pk.Q.value = 1.2;
    const sh = ac.createWaveShaper(), c = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; c[i] = Math.tanh(1.8 * x) / Math.tanh(1.8); }
    sh.curve = c;
    hp.connect(lp); lp.connect(pk); pk.connect(sh); sh.connect(g); g.connect(ac.destination);
    nodes.push(hp, lp, pk, sh, g);
    return hp;
  }
  function play(ac, buf, at, to, nodes) {
    const s = ac.createBufferSource(); s.buffer = buf; s.connect(to); s.start(at); nodes.push(s);
    return at + buf.duration;
  }

  function stop() {
    if (!cur) return;
    for (const t of cur.timers) clearTimeout(t);
    for (const x of cur.nodes) { try { if (x.stop) x.stop(); } catch (e) { /* not started */ } try { x.disconnect(); } catch (e) { /* gone */ } }
    if (cur.utter && window.speechSynthesis) window.speechSynthesis.cancel();
    cur = null;
  }

  // a voice for the message: an English one, a lower, plainer one where the browser has a choice
  function voice() {
    const vs = (window.speechSynthesis && window.speechSynthesis.getVoices()) || [];
    const en = vs.filter(v => /^en(-|_|$)/i.test(v.lang));
    return en.find(v => /david|guy|mark|george|daniel|male/i.test(v.name)) || en.find(v => /us/i.test(v.lang)) || en[0] || null;
  }

  // alert({ kind: 'TOR' | 'SVR' | 'SPS', text: what the voice reads, vol 0..1, voice: false for tones only })
  // -> false when there is no sound to play it on (the banner is still game.js's to show)
  function alert(a) {
    const ac = window.Sound && Sound.ctx();
    if (!ac || ac.state !== 'running') return false;
    stop();
    const vol = Math.max(0, Math.min(1, a.vol === undefined ? 0.7 : +a.vol));
    if (vol <= 0.01) return false;
    const me = cur = { nodes: [], timers: [], utter: null };
    const spk = speaker(ac, vol, me.nodes);
    // the static under it all, quiet
    const hs = ac.createBufferSource(); hs.buffer = hissBuf(ac); hs.loop = true;
    const hg = ac.createGain(); hg.gain.value = 0.035;
    hs.connect(hg); hg.connect(spk); hs.start(); me.nodes.push(hs, hg);
    let t = ac.currentTime + 0.15;
    if (a.kind === 'SPS') {                                // a statement: a two-note chime, no tones
      for (const [f, d] of [[880, 0.22], [660, 0.4]]) {
        const o = ac.createOscillator(), g = ac.createGain();
        o.frequency.value = f; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.35, t + 0.01); g.gain.exponentialRampToValueAtTime(0.001, t + d);
        o.connect(g); g.connect(spk); o.start(t); o.stop(t + d + 0.02); me.nodes.push(o, g);
        t += d * 0.7;
      }
      t += 0.5;
    } else {
      const wb = warble(ac, 0.62);
      for (let i = 0; i < 3; i++) t = play(ac, wb, t, spk, me.nodes) + 0.5;
      t = play(ac, attention(ac, a.kind === 'TOR' ? 5 : 3), t + 0.3, spk, me.nodes) + 0.8;
    }
    const end = () => {                                    // three short bursts, then the static goes
      if (cur !== me) return;
      let e = ac.currentTime + 0.4;
      if (a.kind !== 'SPS') { const eb = warble(ac, 0.3); for (let i = 0; i < 3; i++) e = play(ac, eb, e, spk, me.nodes) + 0.45; }
      me.timers.push(setTimeout(() => { if (cur === me) stop(); }, (e - ac.currentTime + 0.3) * 1000));
    };
    const ms = (t - ac.currentTime) * 1000;
    if (a.voice !== false && a.text && window.speechSynthesis && window.SpeechSynthesisUtterance) {
      me.timers.push(setTimeout(() => {
        if (cur !== me) return;
        const u = new SpeechSynthesisUtterance(a.text);
        const v = voice(); if (v) u.voice = v;
        u.rate = 0.95; u.pitch = 0.85; u.volume = vol;
        u.onend = u.onerror = () => { if (cur === me) end(); };
        me.utter = u;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(u);
      }, ms));
      // (a voice that never says it ended: the end tones after a minute whatever)
      me.timers.push(setTimeout(() => { if (cur === me && me.utter) end(); }, ms + 60000));
    } else me.timers.push(setTimeout(end, ms));
    return true;
  }

  // (some browsers fill the voice list only after asking once)
  if (window.speechSynthesis) { try { window.speechSynthesis.getVoices(); } catch (e) { /* none */ } }

  return { alert, stop, playing: () => !!cur };
})();
