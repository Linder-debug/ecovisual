'use strict';
// EcoVisual · núcleo serverless.
// Todo entra por API Gateway (HTTP y WebSocket) y se resuelve aquí, en una Lambda:
// audio -> Transcribe, interpretación -> Bedrock, datos -> DynamoDB, aviso -> SNS
// y WebSocket, métricas -> CloudWatch, idioma -> Translate.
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
const { postToConnection } = require('./aws/ws');

const EST_DEFAULT = 'aero-jorge-chavez';
const EST_SEED = [
  { id: EST_DEFAULT, nombre: 'Aeropuerto Jorge Chávez', tipo: 'aeropuerto' },
  { id: 'clinica-san-pablo', nombre: 'Clínica San Pablo', tipo: 'clinica' },
  { id: 'banco-tramites', nombre: 'Banco · módulo de trámites', tipo: 'oficina' },
];

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};

function respuesta(code, obj) {
  return {
    statusCode: code,
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, CORS),
    body: JSON.stringify(obj),
  };
}

function cuerpo(event) {
  try { return JSON.parse(event.body || '{}'); } catch (e) { return {}; }
}

function slug(texto) {
  return String(texto || '')
    .toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

function userKey(u) {
  return (u.kind + ':' + String(u.ref || '').toUpperCase().replace(/\s+/g, '') + ':' + (u.name || '')).toLowerCase();
}

function isRelevant(user, ann) {
  const ref = String(user.ref || '').toUpperCase().replace(/\s+/g, '');
  const kindMatch =
    (user.kind === 'vuelo' && ann.type === 'vuelo') ||
    (user.kind === 'cita' && ann.type === 'cita') ||
    (user.kind === 'tramite' && (ann.type === 'tramite' || ann.type === 'cita')) ||
    (user.kind === 'persona' && ann.type === 'persona');
  if (!kindMatch) return false;
  return !!ann.ref && String(ann.ref).toUpperCase().replace(/\s+/g, '') === ref;
}

// ---------- establecimientos ----------
async function establecimientos() {
  const T = config.TABLES.establecimientos;
  if (!T) return EST_SEED.slice();
  const filas = await dynamo.query(T, 'EST', '', 50);
  if (!filas.length) {
    for (const e of EST_SEED) await dynamo.put(T, 'EST', e.id, { nombre: e.nombre, tipo: e.tipo });
    return EST_SEED.slice();
  }
  return filas.map((f) => ({ id: f.sk, name: f.nombre, tipo: f.tipo })).reverse();
}

// ---------- entrega: WebSocket a los conectados + SNS de respaldo ----------
async function entregar(ann, afectados) {
  const entregados = [];
  const T = config.TABLES.conexiones;
  for (const u of afectados) {
    const lang = u.lang || 'es';
    const t = (ann.translations && ann.translations[lang]) || null;
    const payload = {
      kind: 'alert',
      announcement: {
        id: ann.id, estId: ann.estId, ts: ann.ts,
        summary: (t && t.summary) || ann.summary,
        action: (t && t.action) || ann.action,
        ref: ann.ref, type: ann.type, lang,
        iaCalls: ann.iaInferences || 0, deliveries: ann.recipientsFound || 0,
      },
    };
    if (!T || !config.WS_ENDPOINT) continue;
    try {
      const conexiones = await dynamo.query(T, userKey(u), 'CONN#', 10);
      for (const c of conexiones) {
        try {
          await postToConnection(c.sk.replace('CONN#', ''), payload);
          entregados.push(u.id);
        } catch (e) {
          console.error('WS entrega:', e.message);
        }
      }
    } catch (e) {
      console.error('WS query:', e.message);
    }
  }
  return [...new Set(entregados)];
}

async function traducirPara(ann, idiomas) {
  ann.translations = {};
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

// ---------- paso 1-3: el anuncio se interpreta y queda pendiente ----------
// El operador valida antes de que salga (paso 4 del flujo).
async function interpretar(body) {
  const estId = body.estId || EST_DEFAULT;
  let text = String(body.text || '').slice(0, 2000);
  let audioKey = null;

  if (!text && body.audioBase64 && awsEnabled()) {
    const buf = Buffer.from(body.audioBase64, 'base64');
    // El navegador manda webm/opus; también se acepta ogg y wav. Transcribe necesita
    // el formato correcto en el job, si no, falla con "media format".
    const mime = String(body.audioMime || 'audio/webm').toLowerCase();
    const formato = mime.indexOf('webm') >= 0 ? 'webm'
      : (mime.indexOf('ogg') >= 0 ? 'ogg'
        : (mime.indexOf('mp4') >= 0 || mime.indexOf('m4a') >= 0 ? 'mp4' : 'wav'));
    audioKey = 'anuncios/' + Date.now() + '.' + formato;
    const uri = await s3.putObject(audioKey, buf, mime);
    text = await transcribeS3Object(uri, 'ecovisual-' + Date.now(), formato);
  }
  if (!text.trim()) throw new Error('anuncio vacío');

  const t0 = Date.now();
  const parsed = await classify(text);
  const latencyMs = Date.now() - t0;

  const ann = Object.assign({
    id: crypto.randomUUID(), estId, ts: new Date().toISOString(),
    raw: text, audioKey, latencyMs, translateCalls: 0, estado: 'pendiente',
    iaAttempts: parsed.bedrockCalls || 0,
    iaInferences: parsed.bedrockInferences || 0,
    recipientsFound: 0,
    sendsAccepted: 0,
    receiptsConfirmed: 0,
  }, parsed);

  // Todos los de ese lugar; la relevancia decide a quién llegaría.
  // Consulta directa por la clave del vuelo, paginada; si no hay índice se cae al
  // establecimiento, sin filtrar listas gigantes.
  let afectados = [];
  let fuente = 'establecimiento';
  try {
    const filas = await dynamo.queryAll(config.TABLES.usuarios, 'REF#' + estId + '#' + ann.ref, 'USER#', 1000);
    if (filas.length) {
      afectados = filas
        .map((f) => ({ id: f.id, name: f.nombre, kind: f.kind, ref: f.ref, lang: f.lang, estId: f.estId || estId }))
        .filter((u) => isRelevant(u, ann));
      fuente = 'dynamodb REF#' + estId + '#' + ann.ref + ' (' + filas.length + ' leidos, paginado)';
    }
  } catch (e) { console.error('DynamoDB por vuelo:', e.message); }
  // Si el índice existe y no hay coincidencias, no hay destinatarios: NO se cae a
  // los 200 del establecimiento (eso sería entregar de más).
  ann.fuenteConsulta = fuente;
  ann.recipientsFound = afectados.length;
  ann.afectados = afectados.length;

  // Queda guardado como pendiente: todavía no sale nada a nadie.
  try {
    await dynamo.put(config.TABLES.anuncios, 'EST#' + estId, 'ANN#' + ann.ts + '#' + ann.id, {
      summary: ann.summary, action: ann.action || '', ref: ann.ref || '', tipo: ann.type,
      raw: text, ts: ann.ts, estado: 'pendiente', entregas: 0, interpretaciones: ann.iaInferences, intentosIA: ann.iaAttempts,
      latenciaMs: latencyMs, confidence: ann.confidence || '',
    });
  } catch (e) { console.error('DynamoDB pendiente:', e.message); }

  console.log(JSON.stringify({ evt: 'interpretado', estId, id: ann.id, confidence: ann.confidence, latenciaMs: latencyMs, afectados: afectados.length }));
  return { announcement: ann, pendiente: true, afectados: afectados.length };
}

// ---------- paso 4-8: el operador valida y recién ahí se distribuye ----------
async function validar(body) {
  const estId = body.estId || EST_DEFAULT;
  const id = body.annId;
  if (!id) throw new Error('falta el anuncio a validar');

  const filas = await dynamo.query(config.TABLES.anuncios, 'EST#' + estId, 'ANN#', 60);
  const fila = filas.find((f) => (f.sk || '').endsWith('#' + id));
  if (!fila) throw new Error('ese anuncio ya no está pendiente');
  if (fila.estado === 'enviado') return { yaEnviado: true, deliveredTo: fila.entregas || 0 };

  // El operador puede corregir lo que entendió la IA antes de enviarlo.
  const ann = {
    id, estId, ts: fila.ts, raw: fila.raw,
    summary: String(body.summary || fila.summary || '').slice(0, 200),
    action: String(body.action || fila.action || '').slice(0, 200),
    ref: String(body.ref || fila.ref || '').toUpperCase().slice(0, 40),
    type: fila.tipo || 'otro',
    latencyMs: fila.latenciaMs || 0,
    iaAttempts: fila.intentosIA || 0,
    iaInferences: fila.interpretaciones || 0,
    recipientsFound: fila.destinatarios || 0,
    estado: 'enviado',
  };

  // Consulta directa por la clave del vuelo, paginada; si no hay índice se cae al
  // establecimiento, sin filtrar listas gigantes.
  let afectados = [];
  let fuente = 'establecimiento';
  try {
    const filas = await dynamo.queryAll(config.TABLES.usuarios, 'REF#' + estId + '#' + ann.ref, 'USER#', 1000);
    if (filas.length) {
      afectados = filas
        .map((f) => ({ id: f.id, name: f.nombre, kind: f.kind, ref: f.ref, lang: f.lang, estId: f.estId || estId }))
        .filter((u) => isRelevant(u, ann));
      fuente = 'dynamodb REF#' + estId + '#' + ann.ref + ' (' + filas.length + ' leidos, paginado)';
    }
  } catch (e) { console.error('DynamoDB por vuelo:', e.message); }
  // Si el índice existe y no hay coincidencias, no hay destinatarios: NO se cae a
  // los 200 del establecimiento (eso sería entregar de más).
  ann.fuenteConsulta = fuente;
  ann.recipientsFound = afectados.length;
  const idiomas = [...new Set(afectados.map((u) => u.lang || 'es'))].filter((l) => l !== 'es');
  ann.translateCalls = await traducirPara(ann, idiomas);

  ann.delivered = await entregar(ann, afectados);

  if (config.SNS_TOPIC_ARN && afectados.length) {
    try {
      const r = await sns.publish(ann.summary, JSON.stringify({ summary: ann.summary, action: ann.action, ref: ann.ref, estId }));
      ann.snsMessageId = r.messageId;
    } catch (e) { ann.snsError = e.message.slice(0, 160); }
  }

  try {
    ann.historial = await s3.putObject('historial/' + ann.id + '.json', JSON.stringify(ann), 'application/json');
  } catch (e) { ann.historialError = e.message.slice(0, 160); }

  try {
    await dynamo.put(config.TABLES.anuncios, 'EST#' + estId, 'ANN#' + ann.ts + '#' + ann.id, {
      summary: ann.summary, action: ann.action || '', ref: ann.ref || '', tipo: ann.type,
      entregas: ann.delivered.length, interpretaciones: ann.iaInferences,
      intentosIA: ann.iaAttempts, destinatarios: ann.recipientsFound, envios: ann.delivered.length,
      latenciaMs: ann.latencyMs, ts: ann.ts,
      raw: ann.raw || '', estado: 'enviado', confidence: 'validado',
    });
  } catch (e) { console.error('DynamoDB anuncio:', e.message); }

  try {
    const dims = { Establecimiento: estId };
    await cloudwatch.putMetrics([
      { nombre: 'AnunciosProcesados', valor: 1, unidad: 'Count', dimensiones: dims },
      { nombre: 'EnviosWebSocket', valor: ann.delivered.length, unidad: 'Count', dimensiones: dims },
      { nombre: 'InterpretacionesIA', valor: ann.iaInferences, unidad: 'Count', dimensiones: dims },
      { nombre: 'IntentosIA', valor: ann.iaAttempts, unidad: 'Count', dimensiones: dims },
      { nombre: 'Destinatarios', valor: ann.recipientsFound, unidad: 'Count', dimensiones: dims },
      { nombre: 'LatenciaInterpretacion', valor: ann.latencyMs || 0, unidad: 'Milliseconds', dimensiones: dims },
      { nombre: 'Validaciones', valor: 1, unidad: 'Count', dimensiones: dims },
    ]);
    ann.cloudwatch = 'ok';
  } catch (e) { ann.cloudwatch = e.message.slice(0, 160); }

  // El panel del operador recibe el anuncio con su métrica de innovación.
  const T = config.TABLES.conexiones;
  if (T && config.WS_ENDPOINT) {
    const ops = await dynamo.query(T, 'OP#' + estId, 'CONN#', 10).catch(() => []);
    for (const c of ops) {
      await postToConnection(c.sk.replace('CONN#', ''), {
        kind: 'announcement',
        announcement: { id: ann.id, ts: ann.ts, summary: ann.summary, action: ann.action, ref: ann.ref,
          deliveries: ann.delivered.length, iaCalls: ann.iaInferences, latencyMs: ann.latencyMs, translateCalls: ann.translateCalls },
      }).catch(() => {});
    }
  }

  console.log(JSON.stringify({
    evt: 'validado', estId, id: ann.id,
    intentosIA: ann.iaAttempts, inferenciasIA: ann.iaInferences,
    destinatarios: ann.recipientsFound, enviosAceptados: ann.delivered.length,
    traducciones: ann.translateCalls,
  }));

  return { announcement: ann, deliveredTo: ann.delivered.length };
}

// ---------- rutas HTTP ----------
async function http(event) {
  const ruta = (event.requestContext && event.requestContext.http && event.requestContext.http.path) || event.rawPath || '/';
  const metodo = (event.requestContext && event.requestContext.http && event.requestContext.http.method) || event.httpMethod || 'GET';
  const q = event.queryStringParameters || {};
  if (metodo === 'OPTIONS') return respuesta(204, {});

  if (ruta === '/status') {
    return respuesta(200, {
      engine: awsEnabled() ? 'aws' : 'local',
      region: config.REGION,
      bucket: config.BUCKET || null,
      model: config.BEDROCK_MODEL_ID || null,
      sns: !!config.SNS_TOPIC_ARN,
      dynamo: config.TABLES.usuarios || null,
      metrics: config.METRIC_NS,
      websocket: !!config.WS_ENDPOINT,
      arquitectura: 'api-gateway + lambda',
    });
  }

  if (ruta === '/est' && metodo === 'GET') return respuesta(200, { establishments: await establecimientos() });

  if (ruta === '/est' && metodo === 'POST') {
    const b = cuerpo(event);
    const name = String(b.name || '').trim().slice(0, 60);
    if (!name) return respuesta(400, { error: 'falta el nombre' });
    let id = slug(name) || 'lugar';
    const T = config.TABLES.establecimientos;
    if (T) {
      const existe = await dynamo.get(T, 'EST', id);
      if (existe) id = id + '-' + String(Date.now()).slice(-4);
      await dynamo.put(T, 'EST', id, { nombre: name, tipo: String(b.tipo || 'otro').slice(0, 20) });
    }
    return respuesta(200, { establishment: { id, name } });
  }

  if (ruta === '/register' && metodo === 'POST') {
    const b = cuerpo(event);
    if (!b.name || !b.kind || !b.ref) return respuesta(400, { error: 'faltan datos' });
    const user = {
      id: crypto.randomUUID(),
      estId: b.estId || EST_DEFAULT,
      name: String(b.name).slice(0, 60),
      kind: String(b.kind),
      ref: String(b.ref).slice(0, 40).toUpperCase().replace(/\s+/g, ''),
      lang: String(b.lang || 'es').slice(0, 5),
      createdAt: new Date().toISOString(),
    };
    await dynamo.put(config.TABLES.usuarios, 'EST#' + user.estId, 'USER#' + userKey(user), {
      id: user.id, nombre: user.name, kind: user.kind, ref: user.ref, lang: user.lang, actualizado: user.createdAt,
    });
    await dynamo.put(config.TABLES.usuarios, 'REF#' + user.estId + '#' + user.ref, 'USER#' + userKey(user), {
      id: user.id, nombre: user.name, kind: user.kind, ref: user.ref, lang: user.lang,
      estId: user.estId, actualizado: user.createdAt,
    });
    return respuesta(200, { user });
  }

  if (ruta === '/announce' && metodo === 'POST') {
    try {
      const r = await interpretar(cuerpo(event));
      return respuesta(200, r);
    } catch (e) {
      console.error('announce:', e.message);
      return respuesta(400, { error: e.message });
    }
  }

  if (ruta === '/validate' && metodo === 'POST') {
    try {
      const r = await validar(cuerpo(event));
      return respuesta(200, r);
    } catch (e) {
      console.error('validate:', e.message);
      return respuesta(400, { error: e.message });
    }
  }

  if (ruta === '/pending' && metodo === 'GET') {
    const estId = q.estId || EST_DEFAULT;
    const filas = await dynamo.query(config.TABLES.anuncios, 'EST#' + estId, 'ANN#', 30);
    return respuesta(200, {
      pendientes: filas.filter((f) => f.estado === 'pendiente').map((f) => ({
        id: (f.sk || '').split('#').pop(), ts: f.ts, summary: f.summary, action: f.action,
        ref: f.ref, type: f.tipo, raw: f.raw, latencyMs: f.latenciaMs, confidence: f.confidence,
      })),
    });
  }

  if (ruta === '/confirm' && metodo === 'POST') {
    const b = cuerpo(event);
    const ayuda = b.action === 'ayuda';
    const conf = {
      id: crypto.randomUUID(),
      estId: b.estId || EST_DEFAULT,
      annId: b.annId || null,
      userId: b.userId || null,
      userName: String(b.name || 'Anónimo').slice(0, 60),
      action: ayuda ? 'ayuda' : 'entendido',
      estado: ayuda ? 'abierta' : 'cerrada',
      respuesta: ayuda ? '' : 'El pasajero confirmó que entendió.',
      cerradaTs: ayuda ? null : new Date().toISOString(),
      ts: new Date().toISOString(),
    };
    await dynamo.put(config.TABLES.confirmaciones, 'EST#' + conf.estId, 'CONF#' + conf.ts + '#' + conf.id, {
      accion: conf.action, persona: conf.userName, anuncio: conf.annId || '', ts: conf.ts,
      estado: conf.estado, respuesta: conf.respuesta, cerradaTs: conf.cerradaTs || '', userId: conf.userId || '',
    });
    const T = config.TABLES.conexiones;
    if (T && config.WS_ENDPOINT) {
      const ops = await dynamo.query(T, 'OP#' + conf.estId, 'CONN#', 10).catch(() => []);
      for (const c of ops) {
        await postToConnection(c.sk.replace('CONN#', ''), { kind: 'confirmation', confirmation: conf }).catch(() => {});
      }
    }
    console.log(JSON.stringify({ evt: 'confirmacion', estId: conf.estId, accion: conf.action }));
    return respuesta(200, { confirmation: conf });
  }

  // El operador atiende la solicitud: acepta, responde y cierra con evidencia.
  if (ruta === '/respond' && metodo === 'POST') {
    const b = cuerpo(event);
    const estId = b.estId || EST_DEFAULT;
    const filas = await dynamo.query(config.TABLES.confirmaciones, 'EST#' + estId, 'CONF#', 50);
    const fila = filas.find((f) => (f.sk || '').endsWith('#' + b.confId));
    if (!fila) return respuesta(404, { error: 'esa solicitud no existe' });
    const ahora = new Date().toISOString();
    const conf = Object.assign({}, fila, { id: b.confId });
    if (b.respuesta) conf.respuesta = String(b.respuesta).slice(0, 300);
    if (b.accion === 'aceptar') { conf.estado = 'atendiendo'; conf.atendidaTs = ahora; }
    if (b.accion === 'responder') conf.estado = conf.estado === 'cerrada' ? 'cerrada' : 'atendiendo';
    if (b.accion === 'cerrar') {
      conf.estado = 'cerrada';
      conf.cerradaTs = ahora;
      conf.atendidaPor = String(b.operador || 'operador').slice(0, 60);
    }
    await dynamo.put(config.TABLES.confirmaciones, 'EST#' + estId, fila.sk, {
      accion: conf.accion || conf.action, persona: conf.persona || conf.userName,
      anuncio: conf.anuncio || '', ts: fila.ts, estado: conf.estado,
      respuesta: conf.respuesta || '', cerradaTs: conf.cerradaTs || '', userId: conf.userId || '',
    });
    // El pasajero ve la respuesta del establecimiento en su pantalla.
    const T = config.TABLES.conexiones;
    if (T && config.WS_ENDPOINT && (conf.userId || conf.persona)) {
      const clave = String(b.userKey || '').toLowerCase();
      const conexiones = clave ? await dynamo.query(T, clave, 'CONN#', 10).catch(() => []) : [];
      for (const c of conexiones) {
        await postToConnection(c.sk.replace('CONN#', ''), {
          kind: 'respuesta', confId: conf.id, estado: conf.estado, respuesta: conf.respuesta || '',
        }).catch(() => {});
      }
    }
    const ops = config.TABLES.conexiones && config.WS_ENDPOINT
      ? await dynamo.query(config.TABLES.conexiones, 'OP#' + estId, 'CONN#', 10).catch(() => []) : [];
    for (const c of ops) {
      await postToConnection(c.sk.replace('CONN#', ''), { kind: 'confirmation', confirmation: conf }).catch(() => {});
    }
    console.log(JSON.stringify({ evt: 'respuesta_operador', estId, confId: conf.id, accion: b.accion, estado: conf.estado }));
    return respuesta(200, { confirmation: conf });
  }

  // El navegador confirma que la tarjeta llegó: recepciones confirmadas.
  if (ruta === '/receipt' && metodo === 'POST') {
    const b = cuerpo(event);
    const estId = b.estId || EST_DEFAULT;
    try {
      await dynamo.put(config.TABLES.anuncios, 'EST#' + estId, 'RECIBO#' + (b.annId || '') + '#' + (b.userId || b.key || 'anon'), {
        anuncio: b.annId || '', persona: b.name || '', ts: new Date().toISOString(),
      });
      const dims = { Establecimiento: estId };
      await cloudwatch.putMetrics([
        { nombre: 'RecepcionesConfirmadas', valor: 1, unidad: 'Count', dimensiones: dims },
      ]);
    } catch (e) { console.error('receipt:', e.message); }
    return respuesta(200, { ok: true });
  }

  if (ruta === '/confirmations' && metodo === 'GET') {
    const estId = q.estId || EST_DEFAULT;
    const filas = await dynamo.query(config.TABLES.confirmaciones, 'EST#' + estId, 'CONF#', 30);
    return respuesta(200, {
      confirmations: filas.map((f) => ({ userName: f.persona, action: f.accion, annId: f.anuncio, ts: f.ts })),
    });
  }

  if (ruta === '/history' && metodo === 'GET') {
    const estId = q.estId || EST_DEFAULT;
    const filas = await dynamo.query(config.TABLES.anuncios, 'EST#' + estId, 'ANN#', 20);
    return respuesta(200, {
      announcements: filas.map((f) => ({
        id: (f.sk || '').split('#').pop(), ts: f.ts, summary: f.summary, ref: f.ref,
        deliveries: f.entregas, iaCalls: f.interpretaciones || 0, latencyMs: f.latenciaMs,
      })),
    });
  }

  // Respaldo de la entrega: si el WebSocket no está disponible, la pantalla consulta aquí.
  if (ruta === '/alerts' && metodo === 'GET') {
    const key = String(q.key || '').toLowerCase();
    const desde = q.since || new Date(Date.now() - 10 * 60 * 1000).toISOString();
    const estId = q.estId || EST_DEFAULT;
    const usuarios = await dynamo.query(config.TABLES.usuarios, 'EST#' + estId, 'USER#', 200);
    const user = usuarios.find((u) => userKey(u) === key);
    if (!user) return respuesta(200, { announcements: [] });
    const filas = await dynamo.query(config.TABLES.anuncios, 'EST#' + estId, 'ANN#', 50);
    const alerts = filas
      .filter((f) => f.ts > desde)
      .map((f) => ({ id: (f.sk || '').split('#').pop(), ts: f.ts, summary: f.summary, ref: f.ref, type: f.tipo }))
      .filter((a) => isRelevant(user, a));
    return respuesta(200, { announcements: alerts });
  }

  if (ruta === '/metrics' && metodo === 'GET') {
    const estId = q.estId || EST_DEFAULT;
    const anns = await dynamo.query(config.TABLES.anuncios, 'EST#' + estId, 'ANN#', 100);
    const recibos = await dynamo.query(config.TABLES.anuncios, 'EST#' + estId, 'RECIBO#', 200).catch(() => []);
    const confs = await dynamo.query(config.TABLES.confirmaciones, 'EST#' + estId, 'CONF#', 100);
    const salida = {
      estId,
      local: {
        anuncios: anns.length,
        entregas: anns.reduce((n, a) => n + (a.entregas || 0), 0),
        intentosIA: anns.reduce((n, a) => n + (a.intentosIA || 0), 0),
        interpretaciones: anns.reduce((n, a) => n + (a.interpretaciones || 0), 0),
        destinatarios: anns.reduce((n, a) => n + (a.destinatarios || 0), 0),
        enviosWebSocket: anns.reduce((n, a) => n + (a.envios || 0), 0),
        recepcionesConfirmadas: recibos.length,
        latenciaMs: anns.length ? Math.round(anns.reduce((n, a) => n + (a.latenciaMs || 0), 0) / anns.length) : 0,
        confirmaciones: confs.length,
      },
      cloudwatch: null,
      cloudwatchError: null,
    };
    try {
      const dims = { Establecimiento: estId };
      salida.cloudwatch = {
        anuncios: await cloudwatch.sum('AnunciosProcesados', 3, dims),
        enviosWebSocket: await cloudwatch.sum('EnviosWebSocket', 3, dims),
        recepcionesConfirmadas: await cloudwatch.sum('RecepcionesConfirmadas', 3, dims),
        interpretaciones: await cloudwatch.sum('InterpretacionesIA', 3, dims),
      };
    } catch (e) { salida.cloudwatchError = e.message.slice(0, 160); }
    return respuesta(200, salida);
  }

  return respuesta(404, { error: 'no encontrado', ruta });
}

// ---------- rutas WebSocket ----------
async function websocket(event) {
  const ruta = event.requestContext.routeKey;
  const id = event.requestContext.connectionId;
  const T = config.TABLES.conexiones;

  if (ruta === '$connect') {
    return { statusCode: 200 };
  }
  if (ruta === '$disconnect') {
    // Indice por connectionId para poder borrar la conexion al cerrarse.
    try {
      const idx = await dynamo.get(T, 'IDX', id);
      if (idx && idx.pk) await dynamo.del(T, idx.pk, 'CONN#' + id);
      await dynamo.del(T, 'IDX', id);
    } catch (e) { /* ya no estaba */ }
    return { statusCode: 200 };
  }
  // $default: la pantalla se identifica al abrir el socket.
  let b = {};
  try { b = JSON.parse(event.body || '{}'); } catch (e) { b = {}; }
  if (b.action === 'join') {
    const pk = b.op ? 'OP#' + b.op : String(b.key || '').toLowerCase();
    if (pk) {
      await dynamo.put(T, pk, 'CONN#' + id, { estId: b.op || b.estId || '', ts: new Date().toISOString() });
      await dynamo.put(T, 'IDX', id, { pk });
    }
  }
  return { statusCode: 200 };
}

exports.handler = async (event) => {
  // Ojo: las rutas HTTP de API Gateway v2 también traen routeKey ("$default").
  // WebSocket se distingue porque NO trae requestContext.http.
  const ctx = event.requestContext || {};
  if (ctx.routeKey && !ctx.http) return websocket(event);
  try {
    return await http(event);
  } catch (e) {
    console.error('handler:', e.stack || e.message);
    return respuesta(500, { error: e.message });
  }
};
