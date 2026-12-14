'use strict';
// Amazon Translate: el mismo aviso, en el idioma de cada persona.
// Una llamada por idioma distinto, no una por persona (eso es lo que se muestra en el panel).
const { signedRequest } = require('./sigv4');
const { getCredentials } = require('./creds');
const { REGION } = require('./config');

async function translate(text, target, source) {
  const body = JSON.stringify({
    Text: String(text).slice(0, 4500),
    SourceLanguageCode: source || 'es',
    TargetLanguageCode: target,
  });
  const headers = {
    'content-type': 'application/x-amz-json-1.1',
    'x-amz-target': 'AWSShineFrontendService_20170701.TranslateText',
  };
  const creds = await getCredentials();
  const { url, headers: firmadas } = signedRequest({
    service: 'translate',
    region: REGION,
    method: 'POST',
    host: 'translate.' + REGION + '.amazonaws.com',
    path: '/',
    headers,
    body,
  }, creds);
  const r = await fetch(url, { method: 'POST', headers: firmadas, body });
  const text2 = await r.text();
  if (!r.ok) throw new Error('Translate ' + r.status + ' ' + text2.slice(0, 300));
  const data = JSON.parse(text2);
  return data.TranslatedText || '';
}

module.exports = { translate };
