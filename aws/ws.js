'use strict';
// Enviar un mensaje a un pasajero conectado: API Gateway WebSocket, endpoint de gestión.
// La firma es SigV4 con el servicio execute-api, igual que el resto del proyecto.
const { signedRequest } = require('./sigv4');
const { getCredentials } = require('./creds');
const { REGION, WS_ENDPOINT } = require('./config');

async function postToConnection(connectionId, payload) {
  if (!WS_ENDPOINT) throw new Error('sin WS_ENDPOINT');
  const sinEsquema = WS_ENDPOINT.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const partes = sinEsquema.split('/');
  const host = partes[0];
  const etapa = partes[1] ? '/' + partes[1] : '';
  const body = JSON.stringify(payload);
  const path = etapa + '/@connections/' + encodeURIComponent(connectionId);
  const creds = await getCredentials();
  const { url, headers } = signedRequest({
    service: 'execute-api',
    region: REGION,
    method: 'POST',
    host,
    path,
    headers: { 'content-type': 'application/json' },
    body,
  }, creds);
  const r = await fetch(url, { method: 'POST', headers, body });
  if (!r.ok) throw new Error('WS ' + r.status + ' ' + (await r.text()).slice(0, 160));
  return true;
}

module.exports = { postToConnection };
