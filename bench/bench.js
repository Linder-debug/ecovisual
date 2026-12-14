'use strict';
// Benchmark reproducible: N personas conectadas por WebSocket, un anuncio,
// y la latencia real de entrega (del validate hasta que la tarjeta llega).
//
//   node bench/bench.js --base http://98.90.248.47:3000 --n 50
//
// Escribe bench/results-<fecha>.json y resume p50 / p95 por consola.
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const opt = (nombre, porDefecto) => {
  const i = args.indexOf('--' + nombre);
  return i >= 0 ? args[i + 1] : porDefecto;
};

const BASE = opt('base', 'http://localhost:3000');
const N = parseInt(opt('n', '50'), 10);
const EST = opt('est', 'aero-jorge-chavez');
const REF = opt('ref', 'LA2045');
const WSURL = BASE.replace(/^http/, 'ws');

const texto = 'Atención pasajeros del vuelo ' + REF + ' con destino Cusco: el vuelo cambia de puerta 12 a puerta 18.';

const post = (ruta, cuerpo) => fetch(BASE + ruta, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo),
}).then((r) => r.json());

const percentil = (ordenados, p) => {
  if (!ordenados.length) return null;
  const i = Math.min(ordenados.length - 1, Math.max(0, Math.ceil((p / 100) * ordenados.length) - 1));
  return ordenados[i];
};

(async () => {
  console.log('Benchmark EcoVisual · ' + N + ' personas · ' + BASE);
  const gente = [];
  for (let i = 0; i < N; i++) {
    const r = await post('/api/register', { name: 'Cliente' + i, kind: 'vuelo', ref: REF, estId: EST, lang: 'es' });
    gente.push(r.user);
  }
  console.log('registrados: ' + gente.length);

  const llegadas = new Map();
  const clientes = [];
  await Promise.all(gente.map((u) => new Promise((resolver) => {
    const ws = new WebSocket(WSURL);
    const clave = (u.kind + ':' + String(u.ref).toUpperCase() + ':' + u.name).toLowerCase();
    ws.onopen = () => { ws.send(JSON.stringify({ action: 'join', key: clave, estId: EST })); resolver(); };
    ws.onerror = () => resolver();
    ws.onmessage = (ev) => {
      let d; try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (d.kind === 'alert' && d.announcement) llegadas.set(u.name, Date.now());
    };
    clientes.push(ws);
  })));

  await new Promise((r) => setTimeout(r, 500));
  const online = await fetch(BASE + '/api/online?estId=' + EST).then((r) => r.json());
  console.log('conectados por WebSocket: ' + online.porWebSocket + ' de ' + online.conectados);

  const ann = await post('/api/announce', { estId: EST, text: texto });
  const t0 = Date.now();
  const val = await post('/api/validate', { estId: EST, annId: ann.announcement.id });

  const limite = Date.now() + 15000;
  while (llegadas.size < N && Date.now() < limite) await new Promise((r) => setTimeout(r, 20));

  const latencias = [...llegadas.values()].map((t) => t - t0).sort((a, b) => a - b);
  const resumen = {
    fecha: new Date().toISOString(),
    base: BASE,
    transporte: 'WebSocket',
    clientes: N,
    conectados: online.porWebSocket,
    recibieron: latencias.length,
    deliveredTo: val.deliveredTo,
    inferencia: {
      motor: ann.announcement.confidence,
      intentos: ann.announcement.iaAttempts,
      inferencias: ann.announcement.iaInferences,
      latenciaMs: ann.announcement.latencyMs,
    },
    latenciaEntregaMs: {
      min: latencias[0] ?? null,
      p50: percentil(latencias, 50),
      p95: percentil(latencias, 95),
      max: latencias[latencias.length - 1] ?? null,
    },
  };
  clientes.forEach((ws) => { try { ws.close(); } catch (e) { /* ya cerrado */ } });

  const archivo = path.join(__dirname, 'results-' + resumen.fecha.replace(/[:.]/g, '-') + '.json');
  fs.writeFileSync(archivo, JSON.stringify(resumen, null, 2));
  console.log(JSON.stringify(resumen.latenciaEntregaMs));
  console.log('recibieron ' + resumen.recibieron + '/' + N + ' · deliveredTo ' + resumen.deliveredTo + ' · ' + archivo);
  process.exit(0);
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
