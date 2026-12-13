'use strict';
// SNS es el aviso que llega al teléfono aunque la pestaña esté cerrada.
// En la demo el aviso viaja por el canal en vivo del navegador (SSE); SNS queda para el usuario ausente.
// Punto de conexión: server.js, handleAnnounce(), después de decidir a quién afecta.
const { signedRequest } = require('./sigv4');
const { getCredentials } = require('./creds');
const { REGION, SNS_TOPIC_ARN } = require('./config');

async function publish(subject, message) {
  if (!SNS_TOPIC_ARN) return { skipped: true };
  const params = new URLSearchParams({
    Action: 'Publish',
    TopicArn: SNS_TOPIC_ARN,
    Subject: String(subject).slice(0, 100),
    Message: message,
    'Version': '2010-03-31',
  });
  const body = params.toString();
  const creds = await getCredentials();
  const { url, headers } = signedRequest({
    service: 'sns',
    region: REGION,
    method: 'POST',
    host: 'sns.' + REGION + '.amazonaws.com',
    path: '/',
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body,
  }, creds);
  const r = await fetch(url, { method: 'POST', headers, body });
  if (!r.ok) throw new Error('SNS ' + r.status + ' ' + (await r.text()).slice(0, 300));
  const text = await r.text();
  const id = (text.match(/<MessageId>([^<]+)<\/MessageId>/) || [])[1] || null;
  return { published: true, messageId: id };
}

module.exports = { publish };
