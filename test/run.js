'use strict';
// Pruebas sin dependencias: node test/run.js
// 1) Clasificador local con casos reales en español.
// 2) Entrega de punta a punta: dos usuarios, un anuncio, solo uno lo recibe.

const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');
const parse = require('../lib/parse');

let pasadas = 0;
let falladas = 0;

function check(nombre, fn) {
  try { fn(); console.log('  ok  ' + nombre); pasadas++; }
  catch (e) { console.log('  MAL ' + nombre + ' -> ' + e.message); falladas++; }
}

console.log('Clasificador local');
check('cambio de puerta', () => {
  const r = parse('Atención pasajeros del vuelo LA2045 con destino Cusco: el vuelo cambia de puerta 12 a puerta 18.');
  assert.strictEqual(r.type, 'vuelo');
  assert.strictEqual(r.ref, 'LA2045');
  assert.strictEqual(r.fields.gate_from, '12');
  assert.strictEqual(r.fields.gate_to, '18');
  assert.strictEqual(r.fields.destination, 'Cusco');
  assert.ok(r.summary.includes('CAMBIO DE PUERTA'));
});

check('retraso no arrastra palabras', () => {
  const r = parse('El vuelo LA2001 con destino Arequipa está retrasado 40 minutos.');
  assert.strictEqual(r.fields.destination, 'Arequipa');
  assert.strictEqual(r.fields.status, 'retrasado');
});

check('cancelación', () => {
  const r = parse('El vuelo LA2045 con destino Cusco ha sido cancelado.');
  assert.strictEqual(r.fields.status, 'cancelado');
  assert.ok(r.summary.includes('CANCELADO'));
});

check('embarque por puerta', () => {
  const r = parse('El vuelo LA2045 inicia embarque por la puerta 18.');
  assert.strictEqual(r.fields.gate_to, '18');
  assert.ok(r.summary.includes('EMBARQUE'));
});

check('llamado por nombre', () => {
  const r = parse('Se solicita a Julio Ramos acercarse a la puerta 7.');
  assert.strictEqual(r.type, 'persona');
  assert.strictEqual(r.ref, 'JULIO RAMOS');
});

check('cita con turno', () => {
  const r = parse('Turno 12, pase a ventanilla 4.');
  assert.strictEqual(r.ref, '12');
  assert.ok(r.type === 'cita' || r.type === 'tramite');
});

console.log('\nEntrega de punta a punta');
const PORT = 3999;
try { require('fs').rmSync('/tmp/ecovisual-test-data', { recursive: true, force: true }); } catch (e) { /* limpio */ }
const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
  env: Object.assign({}, process.env, { PORT: String(PORT), DATA_DIR: '/tmp/ecovisual-test-data', AWS_ACCESS_KEY_ID: '', AWS_SECRET_ACCESS_KEY: '' }),
  stdio: 'ignore',
});
const base = 'http://127.0.0.1:' + PORT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(base + '/api/status'); if (r.ok) break; } catch (e) { /* esperando */ }
    await sleep(150);
  }

  const reg = (b) => fetch(base + '/api/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());

  const rosa = (await reg({ name: 'Rosa', kind: 'vuelo', ref: 'LA2045' })).user;
  const julio = (await reg({ name: 'Julio', kind: 'vuelo', ref: 'LA2001' })).user;
  assert.ok(rosa && julio, 'no se registraron los usuarios');

  const recibidos = { rosa: 0, julio: 0 };
  async function escuchar(user, marca) {
    const key = (user.kind + ':' + String(user.ref).toUpperCase().replace(/\s+/g, '') + ':' + user.name).toLowerCase();
    const res = await fetch(base + '/api/stream?key=' + encodeURIComponent(key));
    const reader = res.body.getReader();
    (async () => {
      const dec = new TextDecoder();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (dec.decode(value).includes('"kind":"alert"')) recibidos[marca]++;
      }
    })();
  }
  await escuchar(rosa, 'rosa');
  await escuchar(julio, 'julio');
  await sleep(600);

  const pend = await fetch(base + '/api/announce', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Atención pasajeros del vuelo LA2045 con destino Cusco: el vuelo cambia de puerta 12 a puerta 18.' }),
  }).then((x) => x.json());
  const r = await fetch(base + '/api/validate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ annId: pend.announcement.id }),
  }).then((x) => x.json());

  await sleep(600);
  try {
    assert.strictEqual(r.deliveredTo, 1, 'el servidor dice entregado a ' + r.deliveredTo);
    assert.strictEqual(recibidos.rosa, 1, 'Rosa recibió ' + recibidos.rosa);
    assert.strictEqual(recibidos.julio, 0, 'Julio recibió ' + recibidos.julio + ' (no debería recibir nada)');
    console.log('  ok  solo la persona del vuelo LA2045 recibe el aviso'); pasadas++;
  } catch (e) {
    console.log('  MAL entrega filtrada -> ' + e.message); falladas++;
  }

  // Sin la validación del operador no sale nada a nadie.
  const antes = { rosa: recibidos.rosa };
  const sinValidar = await fetch(base + '/api/announce', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'El vuelo LA2045 cambia de puerta 18 a puerta 20.' }),
  }).then((x) => x.json());
  await sleep(400);
  try {
    assert.ok(sinValidar.pendiente, 'el anuncio no quedó pendiente');
    assert.strictEqual(recibidos.rosa, antes.rosa, 'salió un aviso sin validación del operador');
    console.log('  ok  sin validación del operador no se entrega nada'); pasadas++;
  } catch (e) {
    console.log('  MAL validación previa -> ' + e.message); falladas++;
  }

  // Un anuncio de un establecimiento no debe llegar a quien está en otro.
  const enClinica = (await reg({ name: 'Ana', kind: 'vuelo', ref: 'LA2045', estId: 'clinica-san-pablo' })).user;
  const recibidos2 = { ana: 0 };
  const res2 = await fetch(base + '/api/stream?key=' + encodeURIComponent('vuelo:LA2045:Ana'));
  const reader2 = res2.body.getReader();
  (async () => {
    const dec = new TextDecoder();
    while (true) {
      const { value, done } = await reader2.read();
      if (done) break;
      if (dec.decode(value).includes('"kind":"alert"')) recibidos2.ana++;
    }
  })();
  await sleep(500);
  const p2 = await fetch(base + '/api/announce', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ estId: 'aero-jorge-chavez', text: 'El vuelo LA2045 cambia de puerta 12 a puerta 18.' }),
  }).then((x) => x.json());
  const r2 = await fetch(base + '/api/validate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ annId: p2.announcement.id }),
  }).then((x) => x.json());
  await sleep(500);
  try {
    assert.ok(enClinica, 'no se registró la persona de la clínica');
    assert.strictEqual(recibidos2.ana, 0, 'la persona de la clínica recibió un anuncio del aeropuerto');
    console.log('  ok  el anuncio se queda en su establecimiento'); pasadas++;
  } catch (e) {
    console.log('  MAL aislamiento por establecimiento -> ' + e.message); falladas++;
  }

  // Confirmación: la persona responde y queda registrada para el panel.
  const conf = await fetch(base + '/api/confirm', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ annId: r2.announcement.id, userId: rosa.id, name: 'Rosa', action: 'entendido' }),
  }).then((x) => x.json());
  try {
    assert.strictEqual(conf.confirmation.action, 'entendido');
    const lista = await fetch(base + '/api/confirmations?estId=aero-jorge-chavez').then((x) => x.json());
    assert.ok(lista.confirmations.length >= 1, 'el panel no ve la confirmación');
    console.log('  ok  la respuesta de la persona llega al panel'); pasadas++;
  } catch (e) {
    console.log('  MAL confirmación -> ' + e.message); falladas++;
  }

  server.kill();
  console.log('\n' + pasadas + ' pasadas, ' + falladas + ' falladas');
  process.exit(falladas ? 1 : 0);
}

run().catch((e) => { console.error(e); server.kill(); process.exit(1); });
