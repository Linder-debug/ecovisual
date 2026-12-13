'use strict';
// Prueba de humo del navegador: abre la cabina, hace clic en "Emitir anuncio"
// y comprueba que el anuncio llegó al servidor. Uso: node tools/click_test.js
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PORT = 4111;
const APP = path.join(__dirname, '..');
const DATA = '/tmp/ecovisual-click-data';

try { fs.rmSync(DATA, { recursive: true, force: true }); } catch (e) {}

const server = spawn(process.execPath, [path.join(APP, 'server.js')], {
  env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: DATA, AWS_ACCESS_KEY_ID: '', AWS_SECRET_ACCESS_KEY: '' }),
  stdio: 'ignore',
});

const chrome = spawn('google-chrome', [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=9333',
  '--user-data-dir=/tmp/chrome-click-profile', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch('http://127.0.0.1:' + PORT + '/api/status'); if (r.ok) break; } catch (e) {}
    await sleep(200);
  }
  let targets = null;
  for (let i = 0; i < 40; i++) {
    try { targets = await (await fetch('http://127.0.0.1:9333/json')).json(); if (targets.length) break; } catch (e) {}
    await sleep(250);
  }
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
  });
  const send = (method, params) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  await new Promise((r) => ws.addEventListener('open', r));
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/establecimiento.html' });
  await sleep(2500);

  const click = await send('Runtime.evaluate', {
    expression: "document.querySelector('#send').click(); 'clic hecho'",
    returnByValue: true,
  });
  console.log('clic:', click && click.result && click.result.value);
  await sleep(1500);

  const hist = await (await fetch('http://127.0.0.1:' + PORT + '/api/history')).json();
  const total = (hist.announcements || []).length;
  const resumen = total ? hist.announcements[0].summary : '(nada)';
  console.log('anuncios registrados:', total, '·', resumen);
  const out = await send('Runtime.evaluate', { expression: "document.querySelector('#out').innerText", returnByValue: true });
  console.log('mensaje en pantalla:', out && out.result && out.result.value);

  ws.close(); chrome.kill(); server.kill();
  process.exit(total >= 1 ? 0 : 1);
})().catch((e) => { console.error(e); chrome.kill(); server.kill(); process.exit(1); });
