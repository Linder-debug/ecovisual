'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const parseAnnouncement = require('./lib/parse');
const { classify, awsEnabled } = require('./aws/provider');
const config = require('./aws/config');
const s3 = require('./aws/s3');
const sns = require('./aws/sns');
const dynamo = require('./aws/dynamo');
const cloudwatch = require('./aws/cloudwatch');
const { translate } = require('./aws/translate');
const { transcribeS3Object } = require('./aws/transcribe');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

const EST_DEFAULT = 'aero-jorge-chavez';
const EST_SEED = [
  { id: EST_DEFAULT, name: 'Aeropuerto Jorge Chávez', tipo: 'aeropuerto' },
  { id: 'clinica-san-pablo', name: 'Clínica San Pablo', tipo: 'clinica' },
  { id: 'banco-tramites', name: 'Banco · módulo de trámites', tipo: 'oficina' },
  // Lugar vacío y propio para el benchmark: así ningún pasajero de pruebas anterior
  // se mezcla con los 50 clientes que se conectan a medir.
  { id: 'bench-mixto', name: 'Sala de pruebas (benchmark)', tipo: 'pruebas' },
];

let state = { establishments: [], users: [], announcements: [], confirmations: [], pendientes: [] };
try {
  if (fs.existsSync(STATE_FILE)) state = Object.assign(state, JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')));
} catch (e) { console.error('no pude leer state.json', e.message); }

// Los lugares del código siempre existen, aunque el state.json guardado sea viejo.
for (const est of EST_SEED) {
  if (!state.establishments.some((e) => e.id === est.id)) state.establishments.push(est);
}
if (!state.establishments || !state.establishments.length) state.establishments = EST_SEED.slice();
if (!state.confirmations) state.confirmations = [];
if (!state.pendientes) state.pendientes = [];

function saveState() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// ---------- clientes en vivo (una conexión por pestaña) ----------
const clients = new Map();

// "Un vuelo" y "vuelo" son la misma cosa: la llave del pasajero tiene que coincidir
// entre el registro, el índice por vuelo y la conexión en vivo.
function normalizarKind(k) {
  return String(k || '').toLowerCase().trim().replace(/^(un|una|el|la)\s+/, '');
}

function userKey(u) {
  return (normalizarKind(u.kind) + ':' + String(u.ref || '').toUpperCase().replace(/\s+/g, '') + ':' + (u.name || '')).toLowerCase();
}

function push(target, payload) {
  const set = clients.get(target);
  if (!set) return 0;
  let n = 0;
  const texto = JSON.stringify(payload);
  for (const cliente of set) {
    try {
      if (cliente._ws) cliente.socket.write(wsFrame(texto));
      else cliente.write('data: ' + texto + '\n\n');
      n++;
    } catch (e) { /* conexión muerta */ }
  }
  return n;
}

// ---------- WebSocket sin dependencias (RFC 6455, lo justo) ----------
// El navegador abre ws://<host>/ y manda {action:'join', key, estId}. El servidor
// guarda esa conexión y le empuja los avisos. El sondeo cada 4 s queda de respaldo.
function wsFrame(texto) {
  const datos = Buffer.from(texto, 'utf8');
  const n = datos.length;
  let cabecera;
  if (n < 126) {
    cabecera = Buffer.from([0x81, n]);
  } else if (n < 65536) {
    cabecera = Buffer.alloc(4);
    cabecera[0] = 0x81; cabecera[1] = 126; cabecera.writeUInt16BE(n, 2);
  } else {
    cabecera = Buffer.alloc(10);
    cabecera[0] = 0x81; cabecera[1] = 127; cabecera.writeBigUInt64BE(BigInt(n), 2);
  }
  return Buffer.concat([cabecera, datos]);
}

function wsLeer(buffer) {
  // Devuelve {opcode, carga, resto} o null si el frame está incompleto.
  if (buffer.length < 2) return null;
  const opcode = buffer[0] & 0x0f;
  const enmascarado = (buffer[1] & 0x80) !== 0;
  let largo = buffer[1] & 0x7f;
  let offset = 2;
  if (largo === 126) { if (buffer.length < 4) return null; largo = buffer.readUInt16BE(2); offset = 4; }
  else if (largo === 127) { if (buffer.length < 10) return null; largo = Number(buffer.readBigUInt64BE(2)); offset = 10; }
  const mascara = enmascarado ? buffer.slice(offset, offset + 4) : null;
  if (enmascarado) offset += 4;
  if (buffer.length < offset + largo) return null;
  let carga = buffer.slice(offset, offset + largo);
  if (mascara) {
    carga = Buffer.from(carga);
    for (let i = 0; i < carga.length; i++) carga[i] ^= mascara[i % 4];
  }
  return { opcode, carga, resto: buffer.slice(offset + largo) };
}

function wsConectar(socket) {
  const cliente = { _ws: true, socket, key: null };
  let pendiente = Buffer.alloc(0);

  socket.on('data', (trozo) => {
    pendiente = Buffer.concat([pendiente, trozo]);
    for (;;) {
      const frame = wsLeer(pendiente);
      if (!frame) break;
      pendiente = frame.resto;
      if (frame.opcode === 0x8) { // cierre
        try { socket.end(Buffer.from([0x88, 0x00])); } catch (e) { /* ya cerrado */ }
        return;
      }
      if (frame.opcode === 0x9) { // ping -> pong
        try { socket.write(Buffer.concat([Buffer.from([0x8a, frame.carga.length]), frame.carga])); } catch (e) { /* ya cerrado */ }
        continue;
      }
      if (frame.opcode !== 0x1 && frame.opcode !== 0x2) continue;
      let mensaje;
      try { mensaje = JSON.parse(frame.carga.toString('utf8')); } catch (e) { continue; }
      if (mensaje && mensaje.action === 'join' && mensaje.key) {
        cliente.key = String(mensaje.key).toLowerCase();
        if (!clients.has(cliente.key)) clients.set(cliente.key, new Set());
        clients.get(cliente.key).add(cliente);
        try { socket.write(wsFrame(JSON.stringify({ kind: 'bienvenida', key: cliente.key }))); } catch (e) { /* ya cerrado */ }
      }
    }
  });

  const salir = () => {
    if (cliente.key && clients.has(cliente.key)) {
      clients.get(cliente.key).delete(cliente);
      if (!clients.get(cliente.key).size) clients.delete(cliente.key);
    }
  };
  socket.on('close', salir);
  socket.on('error', salir);
}



function slug(texto) {
  return String(texto || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

function establishment(id) {
  return state.establishments.find((e) => e.id === id) || null;
}

// ---------- relevancia: a quién le importa este anuncio ----------
function isRelevant(user, ann) {
  const ref = String(user.ref || '').toUpperCase().replace(/\s+/g, '');
  const kindMatch =
    (user.kind === 'vuelo' && ann.type === 'vuelo') ||
    (user.kind === 'cita' && ann.type === 'cita') ||
    (user.kind === 'tramite' && (ann.type === 'tramite' || ann.type === 'cita')) ||
    (user.kind === 'persona' && ann.type === 'persona');
  if (!kindMatch) return false;
  // La referencia se compara sin espacios: "JULIO RAMOS" y "JULIORAMOS" son la misma persona.
  return !!ann.ref && String(ann.ref).toUpperCase().replace(/\s+/g, '') === ref;
}

// ---------- persistencia: DynamoDB y S3, sin romper la demo si fallan ----------
async function guardarEnDynamo(ann, afectados) {
  if (!config.TABLES.usuarios) return 'sin tabla';
  try {
    await dynamo.put(config.TABLES.anuncios, 'EST#' + ann.estId, 'ANN#' + ann.ts + '#' + ann.id, {
      tipo: 'anuncio',
      summary: ann.summary,
      ref: ann.ref || '',
      entregas: ann.delivered.length,
      interpretaciones: 1,
      latenciaMs: ann.latencyMs,
      ts: ann.ts,
    });
    for (const u of afectados) {
      await dynamo.put(config.TABLES.usuarios, 'EST#' + ann.estId, 'USER#' + userKey(u), {
        tipo: 'preferencia',
        nombre: u.name,
        kind: u.kind,
        ref: u.ref,
        lang: u.lang || 'es',
        actualizado: new Date().toISOString(),
      });
    }
    return 'ok';
  } catch (e) {
    console.error('DynamoDB:', e.message);
    return e.message.slice(0, 160);
  }
}

async function metricas(ann) {
  const dims = { Establecimiento: ann.estId };
  try {
    await cloudwatch.putMetrics([
      { nombre: 'AnunciosProcesados', valor: 1, unidad: 'Count', dimensiones: dims },
      { nombre: 'EnviosWebSocket', valor: ann.delivered.length, unidad: 'Count', dimensiones: dims },
      { nombre: 'InterpretacionesIA', valor: 1, unidad: 'Count', dimensiones: dims },
      { nombre: 'LatenciaInterpretacion', valor: ann.latencyMs || 0, unidad: 'Milliseconds', dimensiones: dims },
    ]);
    return 'ok';
  } catch (e) {
    console.error('CloudWatch:', e.message);
    return e.message.slice(0, 160);
  }
}

// Traduce una sola vez por idioma, no una vez por persona.
async function traducirPara(ann, idiomas) {
  ann.translations = ann.translations || {};
  let llamadas = 0;
  for (const lang of idiomas) {
    if (!lang || lang === 'es' || ann.translations[lang]) continue;
    try {
      const summary = await translate(ann.summary, lang);
      const action = ann.action ? await translate(ann.action, lang) : '';
      ann.translations[lang] = { summary, action };
      llamadas++;
    } catch (e) {
      ann.translations[lang] = { error: e.message.slice(0, 120) };
      console.error('Translate:', e.message);
    }
  }
  return llamadas;
}

// ---------- paso 1-3: audio o texto -> interpretar -> queda pendiente ----------
async function interpretar(body) {
  const estId = establishment(body.estId) ? body.estId : EST_DEFAULT;
  let text = String(body.text || '').slice(0, 2000);
  let audioKey = null;

  // Con AWS configurado, el audio se guarda en S3 y se transcribe con Transcribe.
  if (!text && body.audioBase64 && awsEnabled()) {
    const buf = Buffer.from(body.audioBase64, 'base64');
    // El navegador manda webm/opus; también se acepta wav. Transcribe entiende los dos.
    const mime = String(body.audioMime || 'audio/wav').toLowerCase();
    const formato = mime.indexOf('webm') >= 0 ? 'webm' : (mime.indexOf('ogg') >= 0 ? 'ogg' : 'wav');
    audioKey = 'anuncios/' + Date.now() + '.' + formato;
    const uri = await s3.putObject(audioKey, buf, mime);
    text = await transcribeS3Object(uri, 'ecovisual-' + Date.now(), formato);
  }
  if (!text.trim()) {
    throw new Error(body.audioBase64
      ? 'El audio necesita AWS configurado (Transcribe). Escribe el anuncio o completa las credenciales.'
      : 'anuncio vacío');
  }

  // Una sola interpretación con IA por anuncio, sin importar cuántas personas escuchan.
  const t0 = Date.now();
  const parsed = await classify(text);
  const latencyMs = Date.now() - t0;
  // El último motor que respondió de verdad: bedrock, local-fallback o local.
  state.lastEngine = parsed.confidence || 'local';

  const ann = Object.assign({
    id: crypto.randomUUID(),
    estId,
    ts: new Date().toISOString(),
    raw: text,
    audioKey,
    latencyMs,
    iaAttempts: parsed.bedrockCalls || 0,
    iaInferences: parsed.bedrockInferences || 0,
    translateCalls: 0,
    delivered: [],
  }, parsed);

  const afectados = state.users.filter((u) => (u.estId || EST_DEFAULT) === estId && isRelevant(u, ann));
  ann.afectados = afectados.length;
  ann.estado = 'pendiente';

  // Queda guardado como pendiente: todavía no sale nada a nadie.
  state.pendientes = state.pendientes || [];
  state.pendientes.unshift(ann);
  state.pendientes = state.pendientes.slice(0, 50);
  saveState();
  return ann;
}

// ---------- paso 4-8: el operador valida y recién ahí se distribuye ----------
async function validar(body) {
  const id = body.annId;
  state.pendientes = state.pendientes || [];
  const idx = state.pendientes.findIndex((a) => a.id === id);
  if (idx < 0) throw new Error('ese anuncio ya no está pendiente');
  const ann = state.pendientes[idx];
  if (body.summary) ann.summary = String(body.summary).slice(0, 200);
  if (body.action) ann.action = String(body.action).slice(0, 200);
  if (body.ref) ann.ref = String(body.ref).toUpperCase().replace(/\s+/g, '').slice(0, 40);
  ann.estado = 'enviado';

  // Consulta directa por vuelo en DynamoDB (paginada). Si no responde, se usa la memoria.
  let afectados = [];
  let fuente = 'memoria';
  if (config.TABLES.usuarios && ann.ref) {
    try {
      const filas = await dynamo.queryAll(config.TABLES.usuarios, 'REF#' + ann.estId + '#' + ann.ref, 'USER#', 500);
      // La consulta se informa aunque devuelva 0 filas: así se ve que sí se preguntó
      // a DynamoDB y que la referencia no tenía a nadie, en vez de parecer que falló.
      fuente = 'dynamodb (REF#' + ann.estId + '#' + ann.ref + ', ' + filas.length + ' leidos)';
      if (filas.length) {
        afectados = filas
          .map((f) => ({ id: f.id, name: f.nombre, kind: f.kind, ref: f.ref, lang: f.lang, estId: f.estId || ann.estId }))
          .filter((u) => isRelevant(u, ann));
      }
    } catch (e) {
      console.error('DynamoDB por vuelo:', e.message);
    }
  }
  if (!afectados.length) {
    afectados = state.users.filter((u) => (u.estId || EST_DEFAULT) === ann.estId && isRelevant(u, ann));
  }
  ann.fuenteConsulta = fuente;
  ann.recipientsFound = afectados.length;
  const idiomas = [...new Set(afectados.map((u) => u.lang || 'es'))].filter((l) => l !== 'es');
  ann.translateCalls = await traducirPara(ann, idiomas);
  ann.delivered = [];

  for (const u of afectados) {
    const lang = u.lang || 'es';
    const t = (ann.translations && ann.translations[lang]) || null;
    const payload = {
      kind: 'alert',
      announcement: {
        id: ann.id, estId: ann.estId, ts: ann.ts,
        summary: (t && t.summary) || ann.summary,
        action: (t && t.action) || ann.action,
        ref: ann.ref, type: ann.type, fields: ann.fields,
        lang,
        iaCalls: ann.iaCalls || 0,
        deliveries: afectados.length,
      },
    };
    if (push(userKey(u), payload) > 0) ann.delivered.push(u.id);
  }

  // El aviso que tiene que llegar aunque la pestaña esté cerrada.
  if (config.SNS_TOPIC_ARN) {
    try {
      const r = await sns.publish(ann.summary, JSON.stringify({ summary: ann.summary, action: ann.action, ref: ann.ref, estId: ann.estId }));
      ann.snsMessageId = r.messageId;
    } catch (e) {
      ann.snsError = e.message.slice(0, 200);
      console.error('SNS:', e.message);
    }
  }

  // Historial en S3 y preferencias en DynamoDB.
  if (awsEnabled()) {
    try {
      ann.historial = await s3.putObject('historial/' + ann.id + '.json', JSON.stringify(ann), 'application/json');
    } catch (e) {
      ann.historialError = e.message.slice(0, 200);
      console.error('S3 historial:', e.message);
    }
  }
  ann.dynamo = await guardarEnDynamo(ann, afectados);
  ann.cloudwatch = await metricas(ann);

  state.pendientes = state.pendientes.filter((a) => a.id !== ann.id);
  state.announcements.unshift(ann);
  state.announcements = state.announcements.slice(0, 100);
  saveState();

  // El panel del operador ve el anuncio con su métrica de innovación.
  push('op:' + ann.estId, {
    kind: 'announcement',
    announcement: {
      id: ann.id, ts: ann.ts, summary: ann.summary, action: ann.action,
      ref: ann.ref, type: ann.type, deliveries: afectados.length,
      iaCalls: ann.iaCalls || 0, latencyMs: ann.latencyMs || 0, translateCalls: ann.translateCalls,
    },
  });
  return ann;
}

// ---------- confirmaciones: el pasajero responde, el operador lo ve ----------
function registrarConfirmacion(body) {
  const ann = state.announcements.find((a) => a.id === body.annId);
  const user = state.users.find((u) => u.id === body.userId);
  const accion = body.action === 'ayuda' ? 'ayuda' : 'entendido';
  const conf = {
    estado: accion === 'ayuda' ? 'abierta' : 'cerrada',
    respuesta: accion === 'ayuda' ? '' : 'El pasajero confirmó que entendió.',
    cerradaTs: accion === 'ayuda' ? null : new Date().toISOString(),
    id: crypto.randomUUID(),
    estId: (ann && ann.estId) || (user && user.estId) || EST_DEFAULT,
    annId: body.annId || null,
    userId: body.userId || null,
    userName: (user && user.name) || String(body.name || 'Anónimo').slice(0, 60),
    annSummary: (ann && ann.summary) || '',
    action: accion,
    ts: new Date().toISOString(),
  };
  state.confirmations.unshift(conf);
  state.confirmations = state.confirmations.slice(0, 200);
  saveState();
  push('op:' + conf.estId, { kind: 'confirmation', confirmation: conf });
  if (config.TABLES.confirmaciones) {
    dynamo.put(config.TABLES.confirmaciones, 'EST#' + conf.estId, 'CONF#' + conf.ts + '#' + conf.id, {
      tipo: 'confirmacion', accion, persona: conf.userName, anuncio: conf.annId || '', ts: conf.ts,
    }).catch((e) => console.error('DynamoDB confirmación:', e.message));
  }
  return conf;
}

// ---------- HTTP ----------
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => { b += c; if (b.length > 8e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch (e) { resolve({}); } });
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function resumenLocal(estId) {
  const anns = state.announcements.filter((a) => a.estId === estId);
  const entregas = anns.reduce((n, a) => n + a.delivered.length, 0);
  const lat = anns.length ? Math.round(anns.reduce((n, a) => n + (a.latencyMs || 0), 0) / anns.length) : 0;
  // Cada indicador con su propio número, para que ninguno contradiga a otro.
  const usuariosDelLugar = state.users.filter((u) => (u.estId || EST_DEFAULT) === estId);
  const personasConectadas = usuariosDelLugar.filter((u) => clients.has(userKey(u)));
  let conexionesActivas = 0;
  for (const u of personasConectadas) {
    const set = clients.get(userKey(u));
    if (set) conexionesActivas += set.size;
  }
  const anunciosDelLugar = new Set(anns.map((a) => a.id));
  const recibosDelLugar = (state.recibos || []).filter((r) => anunciosDelLugar.has(r.annId));
  const recepciones = new Set(recibosDelLugar.map((r) => String(r.annId) + '|' + String(r.userId))).size;
  const recepcionesAnuncios = new Set(recibosDelLugar.map((r) => String(r.annId))).size;
  const confsDelLugar = state.confirmations.filter((c) => c.estId === estId);
  const confirmaciones = new Set(confsDelLugar.filter((c) => c.action === 'entendido').map((c) => String(c.annId) + '|' + String(c.userId || c.userName))).size;
  const asistencias = confsDelLugar.filter((c) => c.action === 'ayuda').length;

  return {
    anuncios: anns.length,
    entregas,
    intentosIA: anns.reduce((n, a) => n + (a.iaAttempts || 0), 0),
    interpretaciones: anns.reduce((n, a) => n + (a.iaInferences || 0), 0),
    personasConectadas: personasConectadas.length,
    conexionesActivas,
    destinatarios: anns.reduce((n, a) => n + (a.recipientsFound || 0), 0),
    enviosWebSocket: entregas,
    recepciones,
    recepcionesAnuncios,
    confirmaciones,
    asistencias,
    recepcionesConfirmadas: recepciones,
    traducciones: anns.reduce((n, a) => n + (a.translateCalls || 0), 0),
    latenciaMs: lat,
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (p === '/api/status' && req.method === 'GET') {
    return json(res, 200, {
      engine: awsEnabled() ? 'aws' : 'local',
      region: config.REGION,
      bucket: config.BUCKET || null,
      model: config.BEDROCK_MODEL_ID || null,
      sns: !!config.SNS_TOPIC_ARN,
      dynamo: config.TABLES.usuarios || null,
      lastEngine: state.lastEngine || null,
      metrics: config.METRIC_NS || null,
      arquitectura: 'node en ec2 (respaldo)',
    });
  }

  if (p === '/api/est' && req.method === 'GET') {
    return json(res, 200, { establishments: state.establishments });
  }

  if (p === '/api/est' && req.method === 'POST') {
    const b = await readBody(req);
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) return json(res, 400, { error: 'falta el nombre' });
    let id = slug(name) || 'lugar';
    if (establishment(id)) id = id + '-' + String(Date.now()).slice(-4);
    const est = { id, name, tipo: String(b.tipo || 'otro').slice(0, 20), createdAt: new Date().toISOString() };
    state.establishments.push(est);
    saveState();
    return json(res, 200, { establishment: est });
  }

  if (p === '/api/register' && req.method === 'POST') {
    const b = await readBody(req);
    if (!b.name || !b.kind || !b.ref) return json(res, 400, { error: 'faltan datos' });
    const estId = establishment(b.estId) ? b.estId : EST_DEFAULT;
    const user = {
      id: crypto.randomUUID(),
      // El id se reusa si DynamoDB ya tiene el indice de esta persona: asi un
      // redespliegue no convierte a la misma persona en dos personas distintas.
      estId,
      name: String(b.name).slice(0, 60),
      kind: normalizarKind(b.kind),
      ref: String(b.ref).slice(0, 40).toUpperCase().replace(/\s+/g, ''),
      lang: String(b.lang || 'es').slice(0, 5),
      createdAt: new Date().toISOString(),
    };
    if (config.TABLES.usuarios) {
      try {
        const indice = await dynamo.get(config.TABLES.usuarios, 'REF#' + estId + '#' + user.ref, 'USER#' + userKey(user));
        if (indice && indice.id) user.id = indice.id;
      } catch (e) {
        console.error('DynamoDB id previo:', e.message);
      }
    }
    // Si la misma persona se registra dos veces, se actualiza en vez de duplicarse.
    const previo = state.users.find((u) => userKey(u) === userKey(user));
    if (previo) {
      Object.assign(previo, { name: user.name, ref: user.ref, kind: user.kind, estId, lang: user.lang, id: user.id });
      saveState();
      return json(res, 200, { user: previo, actualizado: true });
    }
    state.users.push(user);
    saveState();
    // Índice por vuelo: permite consultar solo los pasajeros de esa referencia.
    if (config.TABLES.usuarios) {
      dynamo.put(config.TABLES.usuarios, 'REF#' + estId + '#' + user.ref, 'USER#' + userKey(user), {
        id: user.id, nombre: user.name, kind: user.kind, ref: user.ref, lang: user.lang,
        estId, actualizado: user.createdAt,
      }).catch((e) => console.error('DynamoDB indice vuelo:', e.message));
    }
    return json(res, 200, { user });
  }

  if (p === '/api/users' && req.method === 'GET') {
    const estId = url.searchParams.get('estId');
    const users = estId ? state.users.filter((u) => u.estId === estId) : state.users;
    return json(res, 200, { users });
  }

  if (p === '/api/announce' && req.method === 'POST') {
    const b = await readBody(req);
    try {
      const ann = await interpretar(b);
      return json(res, 200, { announcement: ann, pendiente: true, afectados: ann.afectados });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  if (p === '/api/validate' && req.method === 'POST') {
    const b = await readBody(req);
    try {
      const ann = await validar(b);
      return json(res, 200, { announcement: ann, deliveredTo: ann.delivered.length });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  if (p === '/api/pending' && req.method === 'GET') {
    const estId = url.searchParams.get('estId') || EST_DEFAULT;
    return json(res, 200, { pendientes: (state.pendientes || []).filter((a) => a.estId === estId) });
  }

  if (p === '/api/confirm' && req.method === 'POST') {
    const b = await readBody(req);
    const conf = registrarConfirmacion(b);
    return json(res, 200, { confirmation: conf });
  }

  // El operador atiende una solicitud de ayuda: acepta, responde y cierra con evidencia.
  if (p === '/api/respond' && req.method === 'POST') {
    const b = await readBody(req);
    const conf = state.confirmations.find((c) => c.id === b.confId);
    if (!conf) return json(res, 404, { error: 'esa solicitud no existe' });
    const ahora = new Date().toISOString();
    // Cerrar no cambia la respuesta: solo firma quien cierra y a qué hora.
    if (b.respuesta && b.accion !== 'cerrar') conf.respuesta = String(b.respuesta).slice(0, 300);
    if (b.accion === 'aceptar') { conf.estado = 'atendiendo'; conf.atendidaTs = ahora; }
    if (b.accion === 'cerrar') {
      conf.estado = 'cerrada';
      conf.cerradaTs = ahora;
      conf.atendidaPor = String(b.operador || 'operador').slice(0, 60);
    }
    if (b.accion === 'responder') conf.estado = conf.estado === 'cerrada' ? 'cerrada' : 'atendiendo';
    saveState();
    if (config.TABLES.confirmaciones) {
      dynamo.put(config.TABLES.confirmaciones, 'EST#' + conf.estId, 'CONF#' + conf.ts + '#' + conf.id, {
        accion: conf.action, persona: conf.userName, anuncio: conf.annId || '', ts: conf.ts,
        estado: conf.estado, respuesta: conf.respuesta || '', cerradaTs: conf.cerradaTs || '',
      }).catch((e) => console.error('DynamoDB respuesta:', e.message));
    }
    const usuario = state.users.find((u) => u.id === conf.userId);
    if (usuario) {
      push(userKey(usuario), { kind: 'respuesta', confId: conf.id, annId: conf.annId || '', estado: conf.estado, respuesta: conf.respuesta || '' });
    }
    push('op:' + conf.estId, { kind: 'confirmation', confirmation: conf });
    return json(res, 200, { confirmation: conf });
  }

  // Recepcion confirmada por el navegador (quinto contador).
  if (p === '/api/receipt' && req.method === 'POST') {
    const b = await readBody(req);
    // Recepcion confirmada por el navegador: esta es la metrica que cuenta de verdad.
    cloudwatch.putMetrics([{ nombre: 'RecepcionesConfirmadas', valor: 1, unidad: 'Count', dimensiones: { Establecimiento: b.estId || EST_DEFAULT } }])
      .catch((e) => console.error('CloudWatch recibo:', e.message));
    state.recibos = state.recibos || [];
    // Clave única de recepción: la misma persona no cuenta dos veces el mismo anuncio,
    // aunque su pantalla avise varias veces.
    const claveRecibo = String(b.annId || '') + '|' + String(b.userId || b.key || b.name || '');
    const nombreRecibo = String(b.name || '').trim().toLowerCase();
    // Cuenta una sola vez por persona y anuncio, aunque su pantalla avise desde dos
    // sesiones o con dos identificadores distintos: la persona es la misma.
    const yaEstaba = state.recibos.some((r) => {
      if ((String(r.annId || '') + '|' + String(r.userId || '')) === claveRecibo) return true;
      return !!nombreRecibo
        && String(r.annId || '') === String(b.annId || '')
        && String(r.name || '').trim().toLowerCase() === nombreRecibo;
    });
    if (!yaEstaba) {
      state.recibos.unshift({ annId: b.annId || '', userId: b.userId || b.key || b.name || '', name: b.name || '', ts: new Date().toISOString() });
      state.recibos = state.recibos.slice(0, 500);
      saveState();
    }
    if (config.TABLES.anuncios) {
      dynamo.put(config.TABLES.anuncios, 'EST#' + (b.estId || EST_DEFAULT), 'RECIBO#' + (b.annId || '') + '#' + (b.userId || 'anon'), {
        anuncio: b.annId || '', persona: b.name || '', ts: new Date().toISOString(),
      }).catch((e) => console.error('DynamoDB recibo:', e.message));
    }
    return json(res, 200, { ok: true });
  }

  if (p === '/api/confirmations' && req.method === 'GET') {
    const estId = url.searchParams.get('estId') || EST_DEFAULT;
    return json(res, 200, { confirmations: state.confirmations.filter((c) => c.estId === estId).slice(0, 30) });
  }

  if (p === '/api/metrics' && req.method === 'GET') {
    const estId = url.searchParams.get('estId') || EST_DEFAULT;
    const salida = { estId, local: resumenLocal(estId), cloudwatch: null, cloudwatchError: null };
    if (awsEnabled()) {
      try {
        const dims = { Establecimiento: estId };
        salida.cloudwatch = {
          anuncios: await cloudwatch.sum('AnunciosProcesados', 3, dims),
          enviosWebSocket: await cloudwatch.sum('EnviosWebSocket', 3, dims),
          recepcionesConfirmadas: await cloudwatch.sum('RecepcionesConfirmadas', 3, dims),
          interpretaciones: await cloudwatch.sum('InterpretacionesIA', 3, dims),
        };
      } catch (e) {
        salida.cloudwatchError = e.message.slice(0, 160);
      }
    }
    return json(res, 200, salida);
  }

  // Lo que el servidor dice que recibio cada persona: el contador de la demo sale de aqui.
  // La persona consulta si el establecimiento respondio su solicitud (respaldo del WebSocket).
  if (p === '/api/miayuda' && req.method === 'GET') {
    const key = String(url.searchParams.get('key') || '');
    const usuario = state.users.find((u) => userKey(u) === key);
    if (!usuario) return json(res, 200, { ayuda: null });
    const conf = state.confirmations.find((c) => c.userId === usuario.id && c.action === 'ayuda');
    return json(res, 200, {
      ayuda: conf ? {
        id: conf.id, annId: conf.annId || '', estado: conf.estado,
        respuesta: conf.respuesta || '', operador: conf.atendidaPor || '',
        cerradaTs: conf.cerradaTs || '',
      } : null,
    });
  }

  if (p === '/api/alerts' && req.method === 'GET') {
    const key = String(url.searchParams.get('key') || '').toLowerCase();
    const desde = url.searchParams.get('since') || new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const estId = url.searchParams.get('estId') || EST_DEFAULT;
    const user = state.users.find((u) => (u.estId || EST_DEFAULT) === estId && userKey(u) === key);
    if (!user) return json(res, 200, { announcements: [] });
    const lista = state.announcements
      .filter((a) => a.estId === estId && a.ts > desde && isRelevant(user, a))
      // Mismo contenido que el aviso que viaja por WebSocket: la tarjeta se ve igual
      // llegue por el socket o por el sondeo de respaldo.
      .map((a) => ({ id: a.id, ts: a.ts, summary: a.summary, action: a.action, ref: a.ref, type: a.type, fields: a.fields || {} }));
    return json(res, 200, { announcements: lista });
  }

  // Quien esta conectado ahora mismo en cada establecimiento.
  if (p === '/api/online' && req.method === 'GET') {
    const estId = url.searchParams.get('estId') || EST_DEFAULT;
    const conectados = state.users.filter((u) => (u.estId || EST_DEFAULT) === estId && clients.has(userKey(u)));
    let porWebSocket = 0;
    for (const u of conectados) {
      const set = clients.get(userKey(u));
      if (set) for (const c of set) if (c._ws) porWebSocket++;
    }
    return json(res, 200, { estId, conectados: conectados.length, porWebSocket, personas: conectados.map((u) => u.name) });
  }

  if (p === '/api/history' && req.method === 'GET') {
    const estId = url.searchParams.get('estId');
    const lista = estId ? state.announcements.filter((a) => a.estId === estId) : state.announcements;
    return json(res, 200, { announcements: lista.slice(0, 20) });
  }

  if (p === '/api/stream' && req.method === 'GET') {
    const key = String(url.searchParams.get('key') || url.searchParams.get('op') || '').toLowerCase();
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': conectado\n\n');
    if (!clients.has(key)) clients.set(key, new Set());
    clients.get(key).add(res);
    const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) { /* ignore */ } }, 25000);
    req.on('close', () => { clearInterval(ping); const s = clients.get(key); if (s) s.delete(res); });
    return;
  }

  // Un QR por establecimiento: /e/<id> abre la pantalla de usuario ya unida a ese lugar.
  const m = p.match(/^\/e\/([a-z0-9-]+)\/?$/);
  let file = p === '/' ? '/index.html' : p;
  if (m) file = '/usuario.html';

  const full = path.join(PUBLIC_DIR, path.normalize(file).replace(/^(\.\.[\/\\])+/, ''));
  if (!full.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('no'); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('no encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(data);
  });
});

server.on('upgrade', (req, socket) => {
  const clave = req.headers['sec-websocket-key'];
  if (!clave) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(clave + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );
  wsConectar(socket);
});

server.listen(PORT, () => {
  console.log('EcoVisual en http://localhost:' + PORT + ' · motor: ' + (awsEnabled() ? 'AWS' : 'local'));
});
