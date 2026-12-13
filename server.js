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
const { transcribeS3Object } = require('./aws/transcribe');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

let state = { users: [], announcements: [] };
try {
  if (fs.existsSync(STATE_FILE)) state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
} catch (e) { console.error('no pude leer state.json', e.message); }

function saveState() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// ---------- clientes en vivo (una conexión por pestaña) ----------
const clients = new Map();

function userKey(u) {
  return (u.kind + ':' + String(u.ref || '').toUpperCase().replace(/\s+/g, '') + ':' + (u.name || '')).toLowerCase();
}

function push(target, payload) {
  const set = clients.get(target);
  if (!set) return 0;
  let n = 0;
  for (const res of set) {
    try { res.write('data: ' + JSON.stringify(payload) + '\n\n'); n++; } catch (e) { /* conexión muerta */ }
  }
  return n;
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

// ---------- un anuncio: audio o texto -> clasificar -> entregar ----------
async function handleAnnounce(body) {
  let text = String(body.text || '').slice(0, 2000);
  let audioKey = null;

  // Con AWS configurado, el audio se guarda en S3 y se transcribe con Transcribe.
  if (!text && body.audioBase64 && awsEnabled()) {
    const buf = Buffer.from(body.audioBase64, 'base64');
    audioKey = 'anuncios/' + Date.now() + '.wav';
    const uri = await s3.putObject(audioKey, buf, 'audio/wav');
    text = await transcribeS3Object(uri, 'ecovisual-' + Date.now());
  }
  if (!text.trim()) {
    throw new Error(body.audioBase64
      ? 'El audio necesita AWS configurado (Transcribe). Escribe el anuncio o completa las credenciales.'
      : 'anuncio vacío');
  }

  const parsed = await classify(text);
  const ann = Object.assign({ id: crypto.randomUUID(), ts: new Date().toISOString(), raw: text, audioKey }, parsed, { delivered: [] });

  for (const u of state.users) {
    if (!isRelevant(u, ann)) continue;
    const payload = {
      kind: 'alert',
      announcement: {
        id: ann.id, ts: ann.ts, summary: ann.summary, action: ann.action,
        ref: ann.ref, type: ann.type, fields: ann.fields,
      },
    };
    if (push(userKey(u), payload) > 0) ann.delivered.push(u.id);
  }

  // El aviso que tiene que llegar aunque la pestaña esté cerrada.
  if (config.SNS_TOPIC_ARN) {
    try {
      const r = await sns.publish(ann.summary, JSON.stringify({ summary: ann.summary, action: ann.action, ref: ann.ref }));
      ann.snsMessageId = r.messageId;
    } catch (e) {
      ann.snsError = e.message.slice(0, 200);
      console.error('SNS:', e.message);
    }
  }

  // Historial: en S3 si hay bucket configurado. Se espera la respuesta para
  // poder mostrar en /api/status y en el propio anuncio que S3 respondió.
  if (awsEnabled()) {
    try {
      ann.historial = await s3.putObject('historial/' + ann.id + '.json', JSON.stringify(ann), 'application/json');
    } catch (e) {
      ann.historialError = e.message.slice(0, 200);
      console.error('S3 historial:', e.message);
    }
  }

  state.announcements.unshift(ann);
  state.announcements = state.announcements.slice(0, 100);
  saveState();
  return ann;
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
    });
  }

  if (p === '/api/register' && req.method === 'POST') {
    const b = await readBody(req);
    if (!b.name || !b.kind || !b.ref) return json(res, 400, { error: 'faltan datos' });
    const user = {
      id: crypto.randomUUID(),
      name: String(b.name).slice(0, 60),
      kind: String(b.kind),
      ref: String(b.ref).slice(0, 40).toUpperCase(),
      createdAt: new Date().toISOString(),
    };
    // Si la misma persona se registra dos veces, se actualiza en vez de duplicarse.
    const previo = state.users.find((u) => userKey(u) === userKey(user));
    if (previo) {
      previo.name = user.name;
      previo.ref = user.ref;
      previo.kind = user.kind;
      saveState();
      return json(res, 200, { user: previo, actualizado: true });
    }
    state.users.push(user);
    saveState();
    return json(res, 200, { user });
  }

  if (p === '/api/users' && req.method === 'GET') return json(res, 200, { users: state.users });

  if (p === '/api/announce' && req.method === 'POST') {
    const b = await readBody(req);
    try {
      const ann = await handleAnnounce(b);
      return json(res, 200, { announcement: ann, deliveredTo: ann.delivered.length });
    } catch (e) {
      return json(res, 400, { error: e.message });
    }
  }

  if (p === '/api/history' && req.method === 'GET') {
    return json(res, 200, { announcements: state.announcements.slice(0, 20) });
  }

  if (p === '/api/stream' && req.method === 'GET') {
    const key = String(url.searchParams.get('key') || '').toLowerCase();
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

  let file = p === '/' ? '/index.html' : p;
  const full = path.join(PUBLIC_DIR, path.normalize(file).replace(/^(\.\.[\/\\])+/, ''));
  if (!full.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('no'); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('no encontrado'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log('EcoVisual en http://localhost:' + PORT + ' · motor: ' + (awsEnabled() ? 'AWS' : 'local'));
});
