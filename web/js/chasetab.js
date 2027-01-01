'use strict';
// The main page's Chase tab: opens chase mode (/chase) and runs its hosting from here (arhtmodelviewer/chase.py
// through /api/c/host and /api/c/tunnel, this PC only): friends on or off, the code, the links, the internet link
// and who is in.  Polled every 3 s while the tab is open.
const ChaseTab = (() => {
  const $ = id => document.getElementById(id);
  const GPU = GpuChoice.query && '?' + GpuChoice.query;   // (chase mode on the renderer this page's address asks for)
  let timer = null, busy = false, acts = 0;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

  async function post(path, body) {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(await r.text());
    return r.json();
  }
  function link(u) {
    return `<div class="row buttons"><a href="${esc(u)}" target="_blank" rel="noopener" style="flex:1;word-break:break-all">${esc(u)}</a>` +
           `<button data-copy="${esc(u)}" title="Copy the link">Copy</button></div>`;
  }
  function show(d) {
    $('chHost').checked = !!d.on;
    $('chCodeRow').classList.toggle('hidden', !d.on);
    $('chCode').textContent = d.code || '';
    $('chUrls').innerHTML = d.on ? ((d.urls || []).map(link).join('') || '<span class="hint">No network address found on this PC.</span>') : '';
    const t = d.tunnel || {};
    $('chTunnel').checked = t.state === 'on' || t.state === 'starting';
    $('chTunnel').disabled = !d.on;
    // chase mode's page on the tunnel (its bare address is the viewer's own page, which friends may not have)
    $('chTunnelNote').innerHTML = t.state === 'on' && t.url ? link(t.url + '/chase') + link(t.url + '/chase?code=' + encodeURIComponent(d.code || ''))
      : t.state === 'starting' ? 'Starting the internet link…'
      : t.error ? esc(t.error) : d.on ? '' : 'Switch on Let friends join first.';
    // the drivers by score, then the spectators (no car, no score) with whom each is watching
    const all = d.players || [], P = all.filter(p => !p.spec), W = all.filter(p => p.spec);
    const pc = p => p.local ? ' <span class="hint">(this PC)</span>' : '';
    const who = id => (all.find(q => q.id === id) || {}).name;
    $('chPlayers').innerHTML = (P.length
      ? P.slice().sort((a, b) => (Number.isFinite(b.sc) ? b.sc : -1) - (Number.isFinite(a.sc) ? a.sc : -1))
         .map(p => `<div>${esc(p.name)}${pc(p)}${Number.isFinite(p.sc) ? ` <span class="hint">· ${p.sc.toLocaleString()} pts</span>` : ''}</div>`).join('')
      : `<span class="hint">${W.length ? 'Nobody driving.' : 'Nobody yet.'}</span>`)
      + W.map(p => `<div><span class="hint">Watching:</span> ${esc(p.name)}${pc(p)}${who(p.watch) ? ` <span class="hint">(→ ${esc(who(p.watch))})</span>` : ''}</div>`).join('');
  }
  // ---------------------------------------------------------------- chase replays (chaserec.py)
  const dur = s => { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`; };
  function showReplays(d, st) {
    const rec = st && st.chase_record;
    $('chRecNote').textContent = rec && rec.on
      ? `This run is being recorded: ${rec.snapshots} snapshots, ${rec.mb} MB so far${rec.error ? ` (${rec.error})` : ''}. Stop it when the storms are done, then load it below.`
      : '';
    const L = d.loaded;
    const list = d.recordings || [];
    $('chRecList').innerHTML = !list.length
      ? '<span class="hint">No recordings yet: tick "Record the next run for chase replay", then launch a run.</span>'
      : list.map(r => {
          const on = L && L.id === r.id;
          const where = r.map ? `${(+r.map.lat0).toFixed(2)}, ${(+r.map.lon0).toFixed(2)}` : '';
          const when = r.start_ms ? new Date(r.start_ms + (r.t0 || 0) * 1000).toISOString().slice(0, 16).replace('T', ' ') + 'Z' : '';
          return `<div class="row buttons" style="align-items:center">
            <span style="flex:1"><b>${esc(r.id)}</b>${on ? ' <span class="hint">(loaded)</span>' : ''}<br>
            <span class="hint">${esc(when)} · ${esc(dur((r.t1 || 0) - (r.t0 || 0)))} · ${r.dx ? (r.dx >= 1000 ? r.dx / 1000 + ' km' : r.dx + ' m') + ' grid · ' : ''}${r.snapshots} + ${r.fine} tornado snapshots · ${r.mb} MB${where ? ' · ' + esc(where) : ''}</span></span>
            ${on ? `<button data-rp-open="1" class="accent" title="Open chase mode on this replay">Chase it</button><button data-rp-unload="1" title="Put the replay away">Unload</button>`
                 : `<button data-rp-load="${esc(r.id)}" ${d.run_active ? 'disabled title="Stop the run first: a replay plays with no model running"' : 'title="Load this recording and open chase mode on it"'}>Load and chase</button>`}
          </div>`;
        }).join('');
  }
  async function replayAct(el) {
    try {
      if (el.dataset.rpLoad) {
        await post('/api/replay/load', { id: el.dataset.rpLoad });
        window.open('/chase' + GPU, '_blank');
      } else if (el.dataset.rpUnload) {
        await post('/api/replay/unload', {});
      } else if (el.dataset.rpOpen) {
        window.open('/chase' + GPU, '_blank');
      }
    } catch (e) { $('chRecNote').textContent = 'Replay: ' + e.message; }
    refresh();
  }

  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const n = acts;
      const [st, r, rp] = await Promise.all([
        fetch('/api/state').then(res => res.json()).catch(() => ({})),
        fetch('/api/c/host'),
        fetch('/api/replays').then(res => (res.ok ? res.json() : null)).catch(() => null),
      ]);
      if (rp) showReplays(rp, st);
      $('chRun').textContent = st.replay ? 'A chase replay is loaded: chase mode plays it back (no model running).'
        : !st.status || st.status === 'none'
        ? 'No run yet: launch one (or open a saved run) and chase mode drives in it. With no run going it shows the newest saved 3-D snapshot.'
        : st.status === 'running' || st.status === 'waiting' ? 'The run is going: chase mode follows it live.'
        : 'The run has stopped: chase mode shows its last 3-D snapshot.';
      if (r.status === 404) $('chTunnelNote').textContent = 'Hosting needs the viewer restarted (new in this version).';
      else if (r.ok) { const d = await r.json(); if (n === acts) show(d); }   // not if a click changed it meanwhile
    } catch (e) { /* the server is restarting */ }
    busy = false;
  }
  async function act(f) {
    acts++;
    try { show(await f()); } catch (e) { $('chTunnelNote').textContent = e.message; }
  }
  function init() {
    $('chOpen').onclick = () => window.open('/chase' + GPU, '_blank');
    $('chHost').onchange = e => act(() => post('/api/c/host', { on: e.target.checked }));
    $('chNewCode').onclick = () => act(() => post('/api/c/host', { new_code: true }));
    $('chTunnel').onchange = e => act(async () => {
      await post('/api/c/tunnel', { on: e.target.checked });
      return fetch('/api/c/host').then(r => r.json());
    });
    $('tab-chase').addEventListener('click', e => {
      const rb = e.target.closest('[data-rp-load],[data-rp-unload],[data-rp-open]');
      if (rb) { replayAct(rb); return; }
      const b = e.target.closest('[data-copy]');
      if (b) navigator.clipboard.writeText(b.dataset.copy).then(() => { b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy'), 1200); });
    });
    const tab = document.querySelector('.tabs button[data-tab="chase"]');
    const watch = () => {
      const on = tab.classList.contains('on');
      if (on && !timer) { refresh(); timer = setInterval(refresh, 3000); }
      if (!on && timer) { clearInterval(timer); timer = null; }
    };
    document.querySelectorAll('.tabs button').forEach(b => b.addEventListener('click', () => setTimeout(watch, 0)));
  }
  document.addEventListener('DOMContentLoaded', init);
  return { refresh };
})();
