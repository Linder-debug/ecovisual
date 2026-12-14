'use strict';
// Prueba de humo del frontend: ninguna página puede romperse sin que esto falle.
// 1) El script de cada HTML compila.
// 2) Si una página usa API o WSURL, tiene que declararlos (el fallo F-1 de la auditoría).
// 3) El servidor entrega cada página con 200 y sin el marcador de plantilla sin reemplazar.
//
//   node test/smoke.js
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const RAIZ = path.join(__dirname, '..');
const PUBLICO = path.join(RAIZ, 'public');
const PAGINAS = ['index.html', 'usuario.html', 'establecimiento.html', 'demo.html'];
const PUERTO = 3998;
const base = 'http://127.0.0.1:' + PUERTO;

let pasadas = 0;
let falladas = 0;
function check(nombre, fn) {
  try { fn(); console.log('  ok  ' + nombre); pasadas++; }
  catch (e) { console.log('  MAL ' + nombre + ' -> ' + e.message); falladas++; }
}

function scripts(html) {
  const partes = [];
  const re = /<script(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) partes.push(m[1]);
  return partes;
}

console.log('Frontend · estático');
for (const pagina of PAGINAS) {
  const html = fs.readFileSync(path.join(PUBLICO, pagina), 'utf8');
  const codigo = scripts(html).join('\n');

  check(pagina + ' · el script compila', () => {
    new Function(codigo);
  });

  check(pagina + ' · API y WSURL declarados si se usan', () => {
    const usaAPI = /\bAPI\b/.test(codigo);
    const usaWS = /\bWSURL\b/.test(codigo);
    if (usaAPI && !/const API\s*=/.test(codigo)) throw new Error('usa API sin declararlo');
    if (usaWS && !/const WSURL\s*=/.test(codigo)) throw new Error('usa WSURL sin declararlo');
  });

  check(pagina + ' · las llamadas al servidor pasan por api() o por /api/', () => {
    // fetch('algo') que no empiece por /api/ ni sea una URL absoluta es casi siempre un error.
    const malas = [...codigo.matchAll(/fetch\('([^']+)'/g)].map((m) => m[1])
      .filter((u) => u.indexOf('/api/') !== 0 && u.indexOf('http') !== 0 && u.indexOf('?') !== 0 && u.indexOf('/') !== 0);
    if (malas.length) throw new Error('rutas sospechosas: ' + malas.join(', '));
  });
}

const servidor = spawn(process.execPath, [path.join(RAIZ, 'server.js')], {
  env: Object.assign({}, process.env, { PORT: String(PUERTO), DATA_DIR: '/tmp/ecovisual-smoke', AWS_ACCESS_KEY_ID: '', AWS_SECRET_ACCESS_KEY: '', AWS_S3_BUCKET: '', BEDROCK_MODEL_ID: '' }),
  stdio: 'ignore',
});
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('\nFrontend · servido');
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(base + '/api/status'); if (r.ok) break; } catch (e) { /* esperando */ }
    await dormir(150);
  }
  for (const pagina of PAGINAS) {
    const url = pagina === 'index.html' ? base + '/' : base + '/' + pagina;
    const r = await fetch(url);
    const texto = await r.text();
    try {
      if (r.status !== 200) throw new Error('responde ' + r.status);
      // El marcador puede quedar cuando sirve el Node local; en ese caso el script
      // tiene que normalizarlo (API_RAW.indexOf('__') === 0 -> mismo servidor).
      if (texto.includes('__API_URL__') && !texto.includes("API_RAW.indexOf('__')")) {
        throw new Error('marcador __API_URL__ sin normalizar en el script');
      }
      console.log('  ok  ' + pagina + ' responde 200'); pasadas++;
    } catch (e) {
      console.log('  MAL ' + pagina + ' -> ' + e.message); falladas++;
    }
  }
  // La pantalla del QR tiene que existir y traer el formulario del pasajero.
  const qr = await fetch(base + '/e/aero-jorge-chavez');
  const htmlQr = await qr.text();
  try {
    if (qr.status !== 200) throw new Error('responde ' + qr.status);
    if (!htmlQr.includes('Empezar a escuchar')) throw new Error('no trae el formulario del pasajero');
    console.log('  ok  /e/<establecimiento> sirve la pantalla del pasajero'); pasadas++;
  } catch (e) {
    console.log('  MAL pantalla del QR -> ' + e.message); falladas++;
  }

  servidor.kill();
  console.log('\n' + pasadas + ' pasadas, ' + falladas + ' falladas');
  process.exit(falladas ? 1 : 0);
})();
