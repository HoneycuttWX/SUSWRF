'use strict';
// node tests/start_recovery.cjs [--browser path] [--gpu]   (Node 22+, no packages or model)
// The real chase page in three headless browsers at once. Crash each browser's GPU process while
// the start panel counts shaders. SwiftShader by default, --gpu for the machine's graphics card.
const fs = require('fs'), http = require('http'), os = require('os'), path = require('path'), assert = require('assert/strict');
const { spawn, spawnSync } = require('child_process'), sleep = ms => new Promise(r => setTimeout(r, ms));
const args = process.argv.slice(2), web = path.resolve(__dirname, '../web');
const exe = args.includes('--browser') ? args[args.indexOf('--browser') + 1] :
  ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
   '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium'].find(f => fs.existsSync(f));
if (!exe) { console.log('SKIP no browser'); process.exit(0); }

const srv = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost').pathname, file = url === '/chase' ? 'chase.html' : url.match(/^\/static\/([\w./-]+)$/)?.[1];
  if (!file || file.includes('..')) { res.writeHead(404); res.end(); return; }
  fs.readFile(path.join(web, file), (e, data) => {
    if (e) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream');
    res.end(data);
  });
});

// The panel timer can repeat the old count after a restore. Wait for the new start's own progress.
function watch(temporal, crashes) {
  localStorage.setItem('chase.vis', JSON.stringify({ temporal }));
  document.addEventListener('DOMContentLoaded', () => {
    const cv = document.getElementById('view'), msg = document.getElementById('startMsg'), go = document.getElementById('go');
    let lost = 0, back = 0, sent = 0, last;
    cv.addEventListener('webglcontextlost', () => lost++);
    cv.addEventListener('webglcontextrestored', () => back++);
    const obs = new MutationObserver(() => {
      const text = msg.textContent, m = text.match(/(\d+) of (\d+) ready/);
      if (go.disabled && m && +m[1] >= 3 && sent < crashes && sent === back && sent === lost && Render.startLog() !== last) {
        last = Render.startLog(); sent++; reportStart(JSON.stringify({ crash: text }));
      }
      const fail = document.getElementById('gfxFail');
      if (go.disabled && fail.classList.contains('hidden')) return;
      obs.disconnect();
      const gl = cv.getContext('webgl2');
      reportStart(JSON.stringify({ text, fail: fail.classList.contains('hidden') ? '' : fail.querySelector('pre').textContent, head: fail.querySelector('h2').textContent, label: go.textContent, drive: !go.disabled, lost, back, live: !!gl && !gl.isContextLost(), error: gl?.getError(),
        saved: JSON.parse(localStorage.getItem('chase.vis')).temporal, auto: JSON.parse(localStorage.getItem('chase.vis')).temporalAuto, control: document.querySelector('[data-k=temporal]').value }));
    });
    obs.observe(msg, { childList: true });
    obs.observe(document.getElementById('gfxFail'), { attributes: true, attributeFilter: ['class'] });
    obs.observe(go, { attributes: true, attributeFilter: ['disabled'] });
  });
}

async function run(temporal, crashes) {
  const name = temporal + '/' + crashes, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chase-start-'));
  const proc = spawn(exe, ['--headless', '--edge-skip-compat-layer-relaunch', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking', '--remote-debugging-port=0',
    ...(args.includes('--gpu') ? [] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--user-data-dir=' + dir, 'about:blank'], { stdio: 'ignore' });
  let ws, timer, id = 0, sent = 0;
  try {
    const result = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('timed out after ' + sent + ' crashes')), 100000);
      proc.on('error', reject);
      async function connect() {
        const file = path.join(dir, 'DevToolsActivePort');
        for (let i = 0; i < 150 && !fs.existsSync(file); i++) await sleep(100);
        const [port, endpoint] = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
        ws = new WebSocket('ws://127.0.0.1:' + port + endpoint);
        const pending = new Map();
        const send = (method, params, sessionId) => new Promise(r => {
          pending.set(++id, r); ws.send(JSON.stringify({ id, method, params, sessionId }));
        });
        ws.onerror = () => reject(Error('DevTools connection failed'));
        ws.onclose = () => reject(Error('DevTools connection closed'));
        ws.onmessage = e => {
          const m = JSON.parse(e.data);
          if (m.error) return reject(Error(m.error.message));
          if (m.id) { pending.get(m.id)?.(m.result); pending.delete(m.id); }
          if (m.method !== 'Runtime.bindingCalled' || m.params.name !== 'reportStart') return;
          const d = JSON.parse(m.params.payload);
          if (!d.crash) return resolve(d);
          sent++; console.log(name, d.crash);
          send('Browser.crashGpuProcess').catch(reject);
        };
        await new Promise(r => { ws.onopen = r; });
        const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        await send('Page.enable', {}, sessionId);
        await send('Runtime.enable', {}, sessionId);
        await send('Runtime.addBinding', { name: 'reportStart' }, sessionId);
        await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${watch})('${temporal}', ${crashes})` }, sessionId);
        await send('Page.navigate', { url: `http://127.0.0.1:${srv.address().port}/chase?testdrive=0` }, sessionId);
      }
      connect().catch(reject);
    });
    const d = await result;
    console.log(name, d);
    assert.doesNotMatch(d.text + d.fail, /link failed|null/i);
    assert.equal(sent, crashes);
    if (crashes === 2) {
      assert.equal(d.drive, false);
      assert.equal(d.text, ''); assert.equal(d.head, 'The graphics driver stopped');
      assert.equal(d.fail, 'the graphics driver stopped while the shaders were compiling. Close other programs that use the graphics card, or pause the run, then reload the page (F5).');
    } else {
      assert.ok(d.drive && d.live); assert.equal(d.fail, ''); assert.equal(d.label, 'Drive');
      assert.equal(d.lost, 1); assert.equal(d.back, 1); assert.equal(d.error, 0);
      if (temporal !== 'off') assert.equal(d.auto, 'off');      // (nor switched on by themselves on a slow card)
      assert.equal(d.saved, 'off'); assert.equal(d.control, 'off');
      assert.equal(d.text, temporal === 'off' ? '' : 'The graphics driver stopped while preparing Temporal clouds, so they are now Off. You can turn them on again in Settings.');
    }
    console.log('PASS', name);
  } catch (e) { console.error('FAIL', name, e); process.exitCode = 1; }
  finally {
    clearTimeout(timer);
    if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify({ id: ++id, method: 'Browser.close' })); await sleep(300); }
    ws?.close(); proc.kill();
    // Edge can relaunch itself. Only stop processes with this case's unique profile.
    if (process.platform === 'win32') spawnSync('powershell', ['-NoProfile', '-Command',
      `Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(dir)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
      { stdio: 'ignore', windowsHide: true });
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch (_) { /* browser file still held */ }
  }
}
srv.listen(0, '127.0.0.1', async () => {
  try { await Promise.all([run('off', 1), run('balanced', 1), run('off', 2)]); }
  finally { srv.close(); }
});
