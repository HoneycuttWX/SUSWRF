// tests/temporal_sessions.cjs: the resource and endurance scenarios.
module.exports = ({ Player, sleep, step, ctl, near, opt, med, log, report }) => {
  const set = (p, o) => p.eval(`(()=>{const v=Chase.st.vis,o=${JSON.stringify(o)};for(const k in o){v[k]=o[k];Chase.camCut('settings: '+k)}return 1})()`);
  const size = (p, w, h) => p.c.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const counts = p => p.eval(`(()=>{const c=__ts.counts(),t=Render.temporalStats();return {...c,active:!!(t&&t.active),vramMB:t?+(t.vramBytes/1048576).toFixed(1):0,lw:t?t.lw:0}})()`);
  return {
    async life() {
      const p = new Player('host', opt.port + 1);
      await p.open(`http://127.0.0.1:${opt.port}/chase`, { vis: { temporal: 'off', temporalDiag: true } }); await p.start(); await ctl(p, { paused: true, seek: 4300 }); await sleep(2500); await near(p, 9); await sleep(3500);
      await p.eval(`__ts.checkGL=true,1`);
      const mem = async (name, extra) => { const c = await counts(p); step(name, { ...c, gpuMB: await p.gpuMB(), ...extra }); return c; };
      await mem('off, never on');
      await set(p, { temporal: 'balanced' }); await p.until(`(t=>t&&t.active)(Render.temporalStats())`, 60000); await sleep(1500); await mem('balanced 1st');
      await set(p, { temporal: 'off' }); await sleep(3500); await mem('off after 1st');
      for (let i = 0; i < 12; i++) { for (const m of ['balanced', 'performance', 'auto', 'quality', 'ultra']) { await set(p, { temporal: m }); await sleep(90); } await set(p, { temporal: 'off' }); await sleep(i % 3 === 2 ? 2400 : 120); }
      await sleep(2600); await mem('off after 60 switches');
      await set(p, { temporal: 'balanced' }); await sleep(800); await mem('balanced again');
      for (let i = 0; i < 8; i++) for (const s of ['0.5', '0.6', '0.67', '0.75', '0.85', '1', 'mode']) { await set(p, { cloudScale: s }); await sleep(60); }
      await sleep(700); await mem('balanced after 56 cloud resolutions');
      for (let i = 0; i < 25; i++) { await size(p, 900 + (i * 37) % 700, 520 + (i * 53) % 420); await sleep(80); }
      await size(p, 1280, 720); await sleep(900); await mem('balanced after 25 resizes');
      for (const d of ['depth', 'motion', 'rejected', 'resolved', 'off', 'valid', 'off']) { await set(p, { temporalDebug: d }); await sleep(120); }
      await sleep(500); await mem('balanced after debug views');
      for (const g of ['off', 'next', 'off', 'next']) { await set(p, { gfx: g }); await sleep(250); }
      await sleep(500); await mem('balanced after graphics switches');
      await set(p, { temporal: 'off' }); await sleep(3500); await mem('off at the end');
      step('health', await p.health());
      return [p];
    },
    // Temporal clouds when slow: Off, on a picture too large for its frame time; not with its own setting off, nor in time
    async slow() {
      const p = new Player('host', opt.port + 1), heavy = { fpsCap: '240', nestStep: '1' }, light = { fpsCap: '60', nestStep: '2' };
      await p.open(`http://127.0.0.1:${opt.port}/chase`, { vis: { temporal: 'off', dynRes: 'on', ...light } }); await p.start();
      const now = async name => { const d = await p.eval(`(()=>{const t=Render.temporalStats(),o=document.querySelector('[data-k=temporal]');return {over:Math.round(Render.overFor()),ms:+Render.gpuMs().toFixed(2),scale:Render.drawn().scale,help:!!Chase.st.tcHelp,active:!!(t&&t.active),mode:t&&t.mode,setting:Chase.st.vis.temporal,menu:o.options[o.selectedIndex].textContent,fps:+Chase.st.fps.toFixed(1),errors:__ts.errors.length}})()`); step(name, d); return d; };
      const ok = (c, what) => { if (!c) throw new Error('slow: ' + what); };
      await sleep(8000); let d = await now('in time'); ok(!d.help && !d.active, 'switched on though in time');
      await set(p, { temporalAuto: 'off', ...heavy }); await size(p, 5120, 2880); await p.until('Render.overFor()>6000', 20000, 'a load this GPU cannot keep up with');
      d = await now('too slow, its setting off'); ok(!d.help && !d.active, 'switched on against the setting');
      await set(p, { temporalAuto: 'on' }); await p.until(`(t=>t&&t.active)(Render.temporalStats())`, 60000); await sleep(2500); d = await now('too slow');
      ok(d.help && d.mode === 'balanced' && d.setting === 'off' && /Balanced now/.test(d.menu), 'not switched on'); await p.shot('slow_on');
      await set(p, light); await size(p, 1280, 720); await sleep(4000); d = await now('in time again'); ok(d.active, 'not kept');
      await set(p, { temporalAuto: 'off' }); await sleep(1000); d = await now('its setting off'); ok(!d.active, 'still on');
      step('health', await p.health());
      return [p];
    },
    async endure() {
      const p = new Player('host', opt.port + 1);
      await p.open(`http://127.0.0.1:${opt.port}/chase`); await p.start(); await ctl(p, { paused: false, speed: 2, loop: false, seek: 3900 }); await sleep(2500); await near(p, 9); await sleep(3000);
      await p.key('KeyW');
      await p.eval(`(()=>{__ts.resets=[];__ts.g=[];setInterval(()=>{const m=Render.gpuMs();if(m)__ts.g.push(m)},500);setInterval(()=>{const k=Chase.st.keys,l=k.has('KeyA');k.delete('KeyA');k.delete('KeyD');if(Math.random()<.5)k.add(l?'KeyD':'KeyA')},1700);return 1})()`);
      const t0 = Date.now(), end = t0 + opt.minutes * 60000; let n = 0;
      while (Date.now() < end) {
        await sleep(Math.min(30000, end - Date.now()));
        await p.c.send('HeapProfiler.collectGarbage').catch(() => {});
        const c = await counts(p), g = await p.eval(`__ts.g.splice(0)`), r = await p.resets();
        const why = {}; for (const x of r) why[x.why] = (why[x.why] || 0) + 1;
        const m = await p.eval(`(()=>{const c=Chase.st.car;const o={frames:__ts.frames,fps:+Chase.st.fps.toFixed(1),t:ChaseReplay.st.rp.t,speed:c.speed,errors:__ts.errors.length,lost:__ts.lost};return o})()`);
        const e = { min: +((Date.now() - t0) / 60000).toFixed(2), ...c, gpuMB: await p.gpuMB(), gpuMs: +(g.reduce((a, b) => a + b, 0) / Math.max(1, g.length)).toFixed(3), resetsIn30s: r.length, why, ...m };
        if (m.t > 4640) { await ctl(p, { seek: 3900 }); await sleep(1500); }
        const z = await near(p, 9); e.placed = !!(z && z.spawned); if (n % 3 === 2) await p.press('KeyC', 'c');
        if (++n % 4 === 0) { const s = await p.snap(`endure_${n}`, { png: n % 8 === 0 }); e.hist = s.hist; e.fresh = s.fresh; }
        step('minute', e);
      }
      step('health', await p.health()); report.enduranceMinutes = +((Date.now() - t0) / 60000).toFixed(2);
      return [p];
    },
  };
};
