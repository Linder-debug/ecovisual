'use strict';
// Transcribe convierte el audio del anuncio en texto.
// Trabajo por lotes: el audio ya está en S3, se lanza el job y se consulta hasta que termina.
// Punto de conexión: server.js, handleAnnounce(), cuando llega audio en vez de texto.
const { signedRequest } = require('./sigv4');
const { getCredentials } = require('./creds');
const { REGION, TRANSCRIBE_LANGUAGE } = require('./config');

// Transcribe usa el protocolo JSON de AWS: la operacion viaja en la cabecera
// x-amz-target y el cuerpo es JSON, no XML. Probado contra el servicio real.
const AMZ_HEADERS = { 'content-type': 'application/x-amz-json-1.1' };

async function transcribeCall(operation, payload) {
  const body = JSON.stringify(payload);
  const headers = Object.assign({ 'x-amz-target': 'Transcribe.' + operation }, AMZ_HEADERS);
  const creds = await getCredentials();
  const { url, headers: firmadas } = signedRequest({
    service: 'transcribe',
    region: REGION,
    method: 'POST',
    host: 'transcribe.' + REGION + '.amazonaws.com',
    path: '/',
    headers,
    body,
  }, creds);
  const r = await fetch(url, { method: 'POST', headers: firmadas, body });
  const text = await r.text();
  if (!r.ok) throw new Error('Transcribe ' + operation + ' ' + r.status + ' ' + text.slice(0, 300));
  return JSON.parse(text);
}

async function startJob(jobName, mediaUri, formato) {
  await transcribeCall('StartTranscriptionJob', {
    TranscriptionJobName: jobName,
    LanguageCode: TRANSCRIBE_LANGUAGE,
    MediaFormat: formato || 'wav',
    Media: { MediaFileUri: mediaUri },
  });
  return jobName;
}

async function waitForJob(jobName, opts) {
  const tries = (opts && opts.tries) || 30;
  const delayMs = (opts && opts.delayMs) || 2000;
  for (let i = 0; i < tries; i++) {
    const data = await transcribeCall('GetTranscriptionJob', { TranscriptionJobName: jobName });
    const job = data.TranscriptionJob || {};
    const status = job.TranscriptionJobStatus;
    if (status === 'COMPLETED') {
      const uri = job.Transcript && job.Transcript.TranscriptFileUri;
      if (!uri) throw new Error('Transcribe sin TranscriptFileUri');
      // TranscriptFileUri ya viene firmado por Transcribe: se lee tal cual.
      const r = await fetch(uri);
      if (!r.ok) throw new Error('Transcribe transcript ' + r.status);
      return await r.text();
    }
    if (status === 'FAILED') {
      throw new Error('Transcribe FAILED: ' + (job.FailureReason || 'sin motivo'));
    }
    await new Promise(function (res) { setTimeout(res, delayMs); });
  }
  throw new Error('Transcribe: tiempo de espera agotado');
}

async function transcribeS3Object(mediaUri, jobName, formato) {
  const name = jobName || ('ecovisual-' + Date.now());
  await startJob(name, mediaUri, formato);
  const raw = await waitForJob(name);
  try {
    const parsed = JSON.parse(raw);
    return ((parsed.results && parsed.results.transcripts) || []).map(function (t) { return t.transcript; }).join(' ').trim();
  } catch (e) {
    return String(raw).trim();
  }
}

module.exports = { transcribeS3Object };
