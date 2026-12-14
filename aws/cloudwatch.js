'use strict';
// CloudWatch: las métricas que el jurado puede ver en la consola, no solo en pantalla.
// Se publican con la API Query de CloudWatch (form-encoded), firmada como todo lo demás.
const { signedRequest } = require('./sigv4');
const { getCredentials } = require('./creds');
const { REGION, METRIC_NS } = require('./config');

const HOST = 'monitoring.' + REGION + '.amazonaws.com';

async function call(params) {
  const body = new URLSearchParams(Object.assign({ Version: '2010-08-01' }, params)).toString();
  const creds = await getCredentials();
  const { url, headers } = signedRequest({
    service: 'monitoring',
    region: REGION,
    method: 'POST',
    host: HOST,
    path: '/',
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body,
  }, creds);
  const r = await fetch(url, { method: 'POST', headers, body });
  const text = await r.text();
  if (!r.ok) throw new Error('CloudWatch ' + r.status + ' ' + text.slice(0, 300));
  return text;
}

// metricas = [{ nombre, valor, unidad, dimensiones: { k: v } }]
async function putMetrics(metricas) {
  if (!METRIC_NS || !metricas.length) return false;
  const params = { Action: 'PutMetricData', Namespace: METRIC_NS };
  metricas.forEach((m, i) => {
    const n = i + 1;
    params['MetricData.member.' + n + '.MetricName'] = m.nombre;
    params['MetricData.member.' + n + '.Value'] = String(m.valor);
    params['MetricData.member.' + n + '.Unit'] = m.unidad || 'Count';
    let d = 1;
    for (const [k, v] of Object.entries(m.dimensiones || {})) {
      params['MetricData.member.' + n + '.Dimensions.member.' + d + '.Name'] = k;
      params['MetricData.member.' + n + '.Dimensions.member.' + d + '.Value'] = String(v);
      d++;
    }
  });
  await call(params);
  return true;
}

// Suma de una métrica en las últimas `horas` horas, para mostrarla en el panel.
async function sum(metrica, horas, dimensiones) {
  const ahora = new Date();
  const desde = new Date(ahora.getTime() - (horas || 3) * 3600 * 1000);
  const params = {
    Action: 'GetMetricStatistics',
    Namespace: METRIC_NS,
    MetricName: metrica,
    'StartTime': desde.toISOString(),
    'EndTime': ahora.toISOString(),
    'Period': '3600',
    'Statistics.member.1': 'Sum',
  };
  let d = 1;
  for (const [k, v] of Object.entries(dimensiones || {})) {
    params['Dimensions.member.' + d + '.Name'] = k;
    params['Dimensions.member.' + d + '.Value'] = String(v);
    d++;
  }
  const xml = await call(params);
  const puntos = [...xml.matchAll(/<Sum>([\d.]+)<\/Sum>/g)].map((m) => Number(m[1]));
  return puntos.reduce((a, b) => a + b, 0);
}

module.exports = { putMetrics, sum };
