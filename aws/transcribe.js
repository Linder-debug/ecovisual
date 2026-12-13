'use strict';
// Transcribe convierte el audio del anuncio en texto.
// Trabajo por lotes: el audio ya está en S3, se lanza el job y se consulta hasta que termina.
// Punto de conexión: server.js, handleAnnounce(), cuando llega audio en vez de texto.
const { signedRequest } = require('./sigv4');
const { getCredentials } = require('./creds');
const { getObjectText } = require('./s3');
const { REGION, TRANSCRIBE_LANGUAGE } = require('./config');

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function startJob(jobName, mediaUri) {
  const body = '<?xml version="1.0" encoding="UTF-8"?>' +
    '<StartTranscriptionJobRequest>' +
    '<TranscriptionJobName>' + xmlEscape(jobName) + '</TranscriptionJobName>' +
    '<LanguageCode>' + TRANSCRIBE_LANGUAGE + '</LanguageCode>' +
    '<MediaFormat>wav</MediaFormat>' +
    '<Media><MediaFileUri>' + xmlEscape(mediaUri) + '</MediaFileUri></Media>' +
    '</StartTranscriptionJobRequest>';
  const creds = await getCredentials();
  const { url, headers } = signedRequest({
    service: 'transcribe',
    region: REGION,
    method: 'POST',
    host: 'transcribe.' + REGION + '.amazonaws.com',
    path: '/',
    headers: { 'content-type': 'application/x-amz-json-1.1' },
    body,
  }, creds);
  const r = await fetch(url, { method: 'POST', headers, body });
  if (!r.ok) throw new Error('Transcribe start ' + r.status + ' ' + (await r.text()).slice(0, 300));
  return jobName;
}

async function waitForJob(jobName, opts) {
  const tries = (opts && opts.tries) || 30;
  const delayMs = (opts && opts.delayMs) || 2000;
  for (let i = 0; i < tries; i++) {
    const creds = await getCredentials();
  const { url, headers } = signedRequest({
      service: 'transcribe',
      region: REGION,
      method: 'GET',
      host: 'transcribe.' + REGION + '.amazonaws.com',
      path: '/transcription-jobs/' + encodeURIComponent(jobName),
    }, creds);
    const r = await fetch(url, { headers });
    const text = await r.text();
    if (!r.ok) throw new Error('Transcribe get ' + r.status + ' ' + text.slice(0, 300));
    const status = (text.match(/<TranscriptionJobStatus>([^<]+)</) || [])[1];
    if (status === 'COMPLETED') {
      const uri = (text.match(/<TranscriptFileUri>([^<]+)</) || [])[1];
      if (!uri) throw new Error('Transcribe sin TranscriptFileUri');
      const key = decodeURIComponent(uri.split('.amazonaws.com/')[1] || '');
      return await getObjectText(key);
    }
    if (status === 'FAILED') {
      throw new Error('Transcribe FAILED: ' + (text.match(/<FailureReason>([^<]+)</) || [])[1]);
    }
    await new Promise(function (res) { setTimeout(res, delayMs); });
  }
  throw new Error('Transcribe: tiempo de espera agotado');
}

async function transcribeS3Object(mediaUri, jobName) {
  const name = jobName || ('ecovisual-' + Date.now());
  await startJob(name, mediaUri);
  const raw = await waitForJob(name);
  try {
    const parsed = JSON.parse(raw);
    return ((parsed.results && parsed.results.transcripts) || []).map(function (t) { return t.transcript; }).join(' ').trim();
  } catch (e) {
    return String(raw).trim();
  }
}

module.exports = { transcribeS3Object };
