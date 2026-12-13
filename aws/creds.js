'use strict';
// De dónde salen las credenciales de AWS.
// 1) Variables de entorno (desarrollo local o despliegue con claves).
// 2) El rol de la instancia, por el servicio de metadatos (EC2, IMDSv2).
// Así el servidor desplegado no guarda ninguna clave.

let cache = null;

function fromEnv() {
  const ak = process.env.AWS_ACCESS_KEY_ID;
  const sk = process.env.AWS_SECRET_ACCESS_KEY;
  if (!ak || !sk) return null;
  return { accessKeyId: ak, secretAccessKey: sk, sessionToken: process.env.AWS_SESSION_TOKEN || undefined };
}

async function imdsGet(path, token) {
  const url = 'http://169.254.169.254' + path;
  const headers = token ? { 'x-aws-ec2-metadata-token': token } : {};
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(2000) });
  if (!r.ok) throw new Error('IMDS ' + r.status);
  return await r.text();
}

async function fromInstanceRole() {
  // IMDSv2: primero el token, después los datos.
  const tr = await fetch('http://169.254.169.254/latest/api/token', {
    method: 'PUT',
    headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '21600' },
    signal: AbortSignal.timeout(2000),
  });
  if (!tr.ok) throw new Error('IMDS token ' + tr.status);
  const token = await tr.text();
  const role = (await imdsGet('/latest/meta-data/iam/security-credentials/', token)).trim().split('\n')[0];
  if (!role) throw new Error('la instancia no tiene rol');
  const data = JSON.parse(await imdsGet('/latest/meta-data/iam/security-credentials/' + role, token));
  return {
    accessKeyId: data.AccessKeyId,
    secretAccessKey: data.SecretAccessKey,
    sessionToken: data.Token,
  };
}

async function getCredentials() {
  const env = fromEnv();
  if (env) return env;
  if (cache && cache.exp > Date.now()) return cache.creds;
  const creds = await fromInstanceRole();
  cache = { creds, exp: Date.now() + 5 * 60 * 1000 };
  return creds;
}

function hasCredentials() {
  return !!fromEnv();
}

module.exports = { getCredentials, hasCredentials };
