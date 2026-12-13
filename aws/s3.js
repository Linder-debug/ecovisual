'use strict';
const { signedRequest } = require('./sigv4');
const { getCredentials } = require('./creds');
const { REGION, BUCKET } = require('./config');

// S3 guarda el audio de cada anuncio y el historial en JSON.
// Punto de conexión: server.js, en handleAnnounce(), después de clasificar el anuncio.
async function putObject(key, buffer, contentType) {
  const body = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const creds = await getCredentials();
  const { url, headers } = signedRequest({
    service: 's3',
    region: REGION,
    method: 'PUT',
    host: BUCKET + '.s3.' + REGION + '.amazonaws.com',
    path: '/' + key,
    headers: { 'content-type': contentType || 'application/octet-stream' },
    body,
  }, creds);
  const r = await fetch(url, { method: 'PUT', headers, body });
  if (!r.ok) throw new Error('S3 putObject ' + r.status + ' ' + (await r.text()).slice(0, 300));
  return 's3://' + BUCKET + '/' + key;
}

async function getObjectText(key) {
  const creds = await getCredentials();
  const { url, headers } = signedRequest({
    service: 's3',
    region: REGION,
    method: 'GET',
    host: BUCKET + '.s3.' + REGION + '.amazonaws.com',
    path: '/' + key,
  }, creds);
  const r = await fetch(url, { headers });
  if (!r.ok) throw new Error('S3 getObject ' + r.status);
  return await r.text();
}

module.exports = { putObject, getObjectText };
