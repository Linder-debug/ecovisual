'use strict';
// Firma SigV4 mínima, sin dependencias. Sirve para llamar Bedrock, S3, SNS y Transcribe
// con las credenciales del entorno. No usa el SDK de AWS a propósito: el repo corre con Node puro.
const crypto = require('crypto');

function sha256Hex(data) { return crypto.createHash('sha256').update(data).digest('hex'); }
function hmac(key, data) { return crypto.createHmac('sha256', key).update(data).digest(); }

function amzDate(d = new Date()) {
  const iso = d.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { long: iso, short: iso.slice(0, 8) };
}

/**
 * signedRequest({ service, region, method, host, path, query, headers, body })
 * Devuelve { url, headers } listos para fetch().
 */
function signedRequest(opts, creds) {
  const { service, region, method = 'GET', host, path = '/', query = {}, headers = {}, body = '' } = opts;
  const c = creds || {};
  const accessKey = c.accessKeyId || process.env.AWS_ACCESS_KEY_ID;
  const secretKey = c.secretAccessKey || process.env.AWS_SECRET_ACCESS_KEY;
  const sessionToken = c.sessionToken || process.env.AWS_SESSION_TOKEN;
  if (!accessKey || !secretKey) throw new Error('Sin credenciales de AWS: ni entorno ni rol de instancia');

  const { long, short } = amzDate();
  const payloadHash = sha256Hex(body || '');

  const allHeaders = Object.assign({}, headers, {
    host,
    'x-amz-date': long,
    'x-amz-content-sha256': payloadHash,
  });
  if (sessionToken) allHeaders['x-amz-security-token'] = sessionToken;

  const sortedKeys = Object.keys(allHeaders).map(k => k.toLowerCase()).sort();
  const lower = {};
  for (const k of Object.keys(allHeaders)) lower[k.toLowerCase()] = String(allHeaders[k]).trim();
  const canonicalHeaders = sortedKeys.map(k => k + ':' + lower[k] + '\n').join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalQuery = Object.keys(query).sort()
    .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(query[k]))
    .join('&');

  const canonicalRequest = [method, path, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = short + '/' + region + '/' + service + '/aws4_request';
  const stringToSign = ['AWS4-HMAC-SHA256', long, scope, sha256Hex(canonicalRequest)].join('\n');

  let key = hmac('AWS4' + secretKey, short);
  key = hmac(key, region);
  key = hmac(key, service);
  key = hmac(key, 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(stringToSign).digest('hex');

  const authorization = 'AWS4-HMAC-SHA256 Credential=' + accessKey + '/' + scope +
    ', SignedHeaders=' + signedHeaders + ', Signature=' + signature;

  const url = 'https://' + host + path + (canonicalQuery ? '?' + canonicalQuery : '');
  const outHeaders = Object.assign({}, headers, {
    'x-amz-date': long,
    'x-amz-content-sha256': payloadHash,
    Authorization: authorization,
  });
  if (sessionToken) outHeaders['x-amz-security-token'] = sessionToken;
  return { url, headers: outHeaders };
}

module.exports = { signedRequest, sha256Hex };
