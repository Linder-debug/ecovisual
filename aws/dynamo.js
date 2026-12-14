'use strict';
// DynamoDB con el protocolo JSON de AWS (cabecera x-amz-target), sin SDK.
// Cada tabla tiene su nombre claro: usuarios, anuncios, confirmaciones, conexiones.
const { signedRequest } = require('./sigv4');
const { getCredentials } = require('./creds');
const { REGION } = require('./config');

const TARGET = 'DynamoDB_20120810.';
const HEADERS = { 'content-type': 'application/x-amz-json-1.0' };

async function call(operation, payload) {
  const body = JSON.stringify(payload);
  const headers = Object.assign({ 'x-amz-target': TARGET + operation }, HEADERS);
  const creds = await getCredentials();
  const { url, headers: firmadas } = signedRequest({
    service: 'dynamodb',
    region: REGION,
    method: 'POST',
    host: 'dynamodb.' + REGION + '.amazonaws.com',
    path: '/',
    headers,
    body,
  }, creds);
  const r = await fetch(url, { method: 'POST', headers: firmadas, body });
  const text = await r.text();
  if (!r.ok) throw new Error('DynamoDB ' + operation + ' ' + r.status + ' ' + text.slice(0, 300));
  return text ? JSON.parse(text) : {};
}

// Un item siempre tiene pk (establecimiento o persona) y sk (tipo#id).
function item(pk, sk, datos) {
  const out = { pk: { S: String(pk) }, sk: { S: String(sk) } };
  for (const [k, v] of Object.entries(datos || {})) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'number') out[k] = { N: String(v) };
    else if (typeof v === 'boolean') out[k] = { BOOL: v };
    else if (Array.isArray(v)) out[k] = { SS: v.map(String) };
    else out[k] = { S: String(v).slice(0, 4000) };
  }
  return out;
}

function valor(v) {
  if (!v) return null;
  if (v.S !== undefined) return v.S;
  if (v.N !== undefined) return Number(v.N);
  if (v.BOOL !== undefined) return v.BOOL;
  if (v.SS !== undefined) return v.SS;
  return null;
}

function fila(it) {
  const out = {};
  for (const [k, v] of Object.entries(it || {})) out[k] = valor(v);
  return out;
}

async function put(tabla, pk, sk, datos) {
  if (!tabla) throw new Error('DynamoDB sin tabla');
  await call('PutItem', { TableName: tabla, Item: item(pk, sk, datos) });
  return true;
}

async function get(tabla, pk, sk) {
  const data = await call('GetItem', {
    TableName: tabla,
    Key: { pk: { S: String(pk) }, sk: { S: String(sk) } },
  });
  return data.Item ? fila(data.Item) : null;
}

async function query(tabla, pk, prefijo, limite) {
  if (!tabla) throw new Error('DynamoDB sin tabla');
  const params = {
    TableName: tabla,
    KeyConditionExpression: 'pk = :pk',
    ExpressionAttributeValues: { ':pk': { S: String(pk) } },
    Limit: limite || 50,
    ScanIndexForward: false,
  };
  if (prefijo) {
    params.KeyConditionExpression += ' AND begins_with(sk, :sk)';
    params.ExpressionAttributeValues[':sk'] = { S: String(prefijo) };
  }
  const data = await call('Query', params);
  return (data.Items || []).map(fila);
}

// Consulta paginada: recorre todas las páginas hasta agotar los resultados.
async function queryAll(tabla, pk, prefijo, tope) {
  const filas = [];
  let inicio = null;
  for (let pagina = 0; pagina < 20; pagina++) {
    const params = {
      TableName: tabla,
      KeyConditionExpression: 'pk = :pk' + (prefijo ? ' AND begins_with(sk, :sk)' : ''),
      ExpressionAttributeValues: { ':pk': { S: String(pk) } },
      Limit: 100,
    };
    if (prefijo) params.ExpressionAttributeValues[':sk'] = { S: String(prefijo) };
    if (inicio) params.ExclusiveStartKey = inicio;
    const data = await call('Query', params);
    for (const it of data.Items || []) filas.push(fila(it));
    inicio = data.LastEvaluatedKey;
    if (!inicio) break;
    if (tope && filas.length >= tope) break;
  }
  return filas;
}

async function del(tabla, pk, sk) {
  await call('DeleteItem', { TableName: tabla, Key: { pk: { S: String(pk) }, sk: { S: String(sk) } } });
  return true;
}

module.exports = { put, get, query, queryAll, del, call };
