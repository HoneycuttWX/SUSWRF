'use strict';
// Which renderer draws the 3-D views: WebGL2 (the default) or WebGPU (gpu/gl2.js).  ?gpu=webgpu or ?gpu=webgl2 in the
// address decides; else the setting kept in this browser.  Read once as the page loads: a change is used from the next load.
const GpuChoice = (() => {
  const KEY = 'suswrf.renderer', FAILED = KEY + '.failed', ask = (/[?&]gpu=(webgpu|webgl2)(&|$)/.exec(location.search) || [])[1] || '';
  const usable = !!(globalThis.isSecureContext && navigator.gpu);      // (a friend on http://192.168... has no WebGPU)
  const saved = () => { try { return localStorage.getItem(KEY) === 'webgpu' ? 'webgpu' : 'webgl2'; } catch (e) { return 'webgl2'; } };
  // why WebGPU broke down earlier in this tab, once it had the page's canvas (giveUp): WebGL2 until the tab is closed or WebGPU picked again
  const broke = (() => { try { return sessionStorage.getItem(FAILED) || ''; } catch (e) { return ''; } })();
  let unkept = false;
  const me = {
    now: ask || (usable && !broke ? saved() : 'webgl2'),
    why: !ask && usable && saved() === 'webgpu' ? broke : '',       // why WebGPU, the setting, could not start
    usable, saved,
    query: ask ? 'gpu=' + ask : '',                // for the links from this page to the others
    save(v) {
      try { sessionStorage.removeItem(FAILED); } catch (e) { /* private */ }
      try { localStorage.setItem(KEY, v); } catch (e) { /* private: reload() takes it along */ }
    },
    // WebGPU did not start. true: WebGL2 draws instead; false: the address asked for WebGPU, so the page says why it failed
    fallBack(e) {
      if (ask) return false;
      me.now = 'webgl2'; me.why = String(e && e.message || e);
      return true;
    },
    // WebGPU broke down with the canvas already its own, which WebGL2 can no longer have. true: the next load
    // uses WebGL2 (reload() says so in the address if this browser keeps nothing); false: the address asked for WebGPU
    giveUp(e) {
      if (ask || me.now !== 'webgpu') return false;
      try { sessionStorage.setItem(FAILED, String(e && e.message || e).slice(0, 300)); } catch (x) { unkept = true; }
      return true;
    },
    // the page again, on the setting, not the address's own choice; v, just picked, goes into the address if this browser did not keep it
    reload(v) {
      const u = new URL(location.href);
      u.searchParams.delete('gpu');
      if (unkept && !v) v = 'webgl2';
      if (v && (unkept || v !== saved())) u.searchParams.set('gpu', v);
      if (u.href === location.href) location.reload(); else location.replace(u.href);
    },
    // a <select> for the setting; changed(v, other): v picked, other: not the one drawing now
    bind(el, changed) {
      el.value = ask || saved();
      if (!usable) { const o = el.querySelector('option[value=webgpu]'); o.disabled = true; o.textContent = 'WebGPU (not in this browser)'; el.value = me.now; }
      el.onchange = () => { me.save(el.value); changed(el.value, el.value !== me.now); el.blur(); };
    },
  };
  return me;
})();
