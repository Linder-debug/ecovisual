'use strict';
// Benchmark de selectividad: varias personas conectadas, cada una con su vuelo,
// y un solo anuncio. Mide cuántas reciben lo suyo, cuántas no reciben nada,
// si hay duplicados, y la latencia real de entrega por WebSocket.
//
//   node bench/bench-mixto.js --base http://98.90.248.47:3000 \
//        --est bench-mixto --grupos LA2045:30,LA2001:15,LA3050:5 --anuncio LA2045
//
// Escribe bench/results-mixto-<fecha>.json
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 ? args[i + 1] : d; };

const BASE = opt('base', 'http://localhost:3000');
const EST = opt('est', 'bench-mixto');
const GRUPOS = opt('grupos', 'LA2045:30,LA2001:15,LA3050:5').split(',').map((g) => {
  const [ref, n] = g.split(':');
  return { ref: ref.trim().toUpperCase(), n: parseInt(n, 10) };
});
const ANUNCIO = opt('anuncio', 'LA2045').toUpperCase();
const OBSERVACION_MS = parseInt(opt('ventana', '12000'), 10);
const TEXTO = 'Atención pasajeros del vuelo ' + ANUNCIO + ' con destino Cusco: su puerta de embarque ha cambiado de la puerta 12 a la puerta 18.';
const WSURL = BASE.replace(/^http/, 'ws');

const post = (ruta, cuerpo) => fetch(BASE + ruta, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo),
}).then((r) => r.json());

const percentil = (orden, p) => orden.length ? orden[Math.min(orden.length - 1, Math.ceil(p / 100 * orden.length) - 1)] : null;

(async () => {
  const total = GRUPOS.reduce((n, g) => n + g.n, 0);
  console.log('Benchmark mixto · ' + total + ' personas · anuncio para ' + ANUNCIO + ' · ' + BASE);

  const gente = [];
  for (const g of GRUPOS) {
    for (let i = 0; i < g.n; i++) {
      const r = await post('/api/register', { name: g.ref + '-' + i, kind: 'vuelo', ref: g.ref, estId: EST, lang: 'es' });
      gente.push({ ...r.user, ref: g.ref });
    }
  }

  // Cada cliente guarda todo lo que recibe: sirve para contar duplicados y falsos positivos.
  const recibido = new Map(); // nombre -> [ {annId, ts} ]
  const clientes = [];
  let suscritos = 0;

  // Cada persona se conecta y espera la confirmación del servidor. Si una conexión
  // falla, se reintenta: el anuncio NO sale hasta tener las 50 suscripciones.
  const conectar = (u) => new Promise((resolver) => {
    let intentos = 0;
    const abrir = () => {
      intentos++;
      const ws = new WebSocket(WSURL);
      const clave = (u.kind + ':' + String(u.ref).toUpperCase() + ':' + u.name).toLowerCase();
      let listo = false;
      const rendirse = () => { if (!listo && intentos < 5) { try { ws.close(); } catch (e) {} setTimeout(abrir, 400); } else resolver(false); };
      ws.onopen = () => { ws.send(JSON.stringify({ action: 'join', key: clave, estId: EST })); };
      ws.onmessage = (ev) => {
        let d; try { d = JSON.parse(ev.data); } catch (e) { return; }
        if (d.kind === 'bienvenida') { listo = true; suscritos++; clientes.push(ws); resolver(true); return; }
        if (d.kind === 'alert' && d.announcement) {
          if (!recibido.has(u.name)) recibido.set(u.name, []);
          recibido.get(u.name).push({ annId: d.announcement.id, ref: d.announcement.ref, ts: Date.now() });
        }
      };
      ws.onerror = rendirse;
      setTimeout(() => { if (!listo) rendirse(); }, 5000);
    };
    abrir();
  });

  const resultados = await Promise.all(gente.map(conectar));
  const fallidos = resultados.filter((x) => !x).length;
  await new Promise((r) => setTimeout(r, 800));
  if (suscritos < gente.length) {
    console.log('ABORTA: solo ' + suscritos + ' de ' + gente.length + ' suscripciones confirmadas (' + fallidos + ' fallidas)');
    process.exit(2);
  }

  const online = await fetch(BASE + '/api/online?estId=' + EST).then((r) => r.json());
  console.log('suscritos confirmados: ' + suscritos + '/' + gente.length + ' · /api/online dice: ' + JSON.stringify(online));

  const ann = await post('/api/announce', { estId: EST, text: TEXTO });
  const t0 = Date.now();
  const val = await post('/api/validate', { estId: EST, annId: ann.announcement.id });
  const annId = ann.announcement.id;

  // Ventana de observación: esperar de más para ver si a los demás les llega algo tarde.
  await new Promise((r) => setTimeout(r, OBSERVACION_MS));

  const porRef = {};
  const latencias = [];
  let duplicados = 0;
  let conAnnIdCorrecto = 0;
  for (const u of gente) {
    const lista = recibido.get(u.name) || [];
    const deEsteAnuncio = lista.filter((x) => x.annId === annId);
    if (deEsteAnuncio.length > 1) duplicados += deEsteAnuncio.length - 1;
    if (deEsteAnuncio.length) conAnnIdCorrecto++;
    const g = porRef[u.ref] || (porRef[u.ref] = { esperados: 0, recibieron: 0 });
    g.esperados++;
    if (deEsteAnuncio.length) {
      g.recibieron++;
      latencias.push(deEsteAnuncio[0].ts - t0);
    }
  }
  latencias.sort((a, b) => a - b);
  const esperados = porRef[ANUNCIO] ? porRef[ANUNCIO].esperados : 0;
  const recibieronBien = porRef[ANUNCIO] ? porRef[ANUNCIO].recibieron : 0;
  const falsosPositivos = Object.entries(porRef).filter(([ref]) => ref !== ANUNCIO).reduce((n, [, g]) => n + g.recibieron, 0);

  const resumen = {
    fecha: new Date().toISOString(),
    base: BASE,
    establecimiento: EST,
    transporte: 'WebSocket',
    anuncio: { texto: TEXTO, ref: ANUNCIO, id: annId },
    inferencia: {
      motor: ann.announcement.confidence,
      intentos: ann.announcement.iaAttempts,
      inferencias: ann.announcement.iaInferences,
      latenciaMs: ann.announcement.latencyMs,
    },
    clientes: { registrados: gente.length, suscritos, conectadosWebSocket: online.porWebSocket },
    porVuelo: porRef,
    esperados,
    recibieron: recibieronBien,
    falsosPositivos,
    duplicados,
    conAnnIdCorrecto,
    deliveredTo: val.deliveredTo,
    ventanaObservacionMs: OBSERVACION_MS,
    latenciaEntregaMs: { min: latencias[0] ?? null, p50: percentil(latencias, 50), p95: percentil(latencias, 95), max: latencias[latencias.length - 1] ?? null },
  };
  clientes.forEach((ws) => { try { ws.close(); } catch (e) { /* ya cerrado */ } });

  const archivo = path.join(__dirname, 'results-mixto-' + resumen.fecha.replace(/[:.]/g, '-') + '.json');
  fs.writeFileSync(archivo, JSON.stringify(resumen, null, 2));
  console.log(JSON.stringify({ porVuelo: porRef, esperados, recibieron: recibieronBien, falsosPositivos, duplicados, conAnnIdCorrecto, deliveredTo: val.deliveredTo, latencia: resumen.latenciaEntregaMs, inferencias: resumen.inferencia.inferencias }));
  console.log('archivo: ' + archivo);
  process.exit(0);
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
