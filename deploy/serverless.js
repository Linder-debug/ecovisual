'use strict';
// Despliegue serverless completo, idempotente y sin SDK:
// rol de Lambda, cinco tablas DynamoDB, la función, API Gateway HTTP, API Gateway
// WebSocket y el frontend estático en S3. Se puede correr dos veces sin romper nada.
//
//   node deploy/serverless.js
//
// Imprime al final las URLs que hay que usar.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { signedRequest } = require('../aws/sigv4');

const REGION = process.env.AWS_REGION || 'us-east-1';
const CUENTA = process.env.AWS_ACCOUNT || '041054049385';
const ROLE = 'ecovisual-lambda';
const FUNCION = 'ecovisual-core';
const BUCKET_WEB = process.env.BUCKET_WEB || ('ecovisual-web-' + CUENTA);
const BUCKET_DATOS = process.env.AWS_S3_BUCKET || 'ecovisual-1797203273606';
const MODELO = process.env.BEDROCK_MODEL_ID || 'amazon.nova-lite-v1:0';
const TOPIC = process.env.SNS_TOPIC_ARN || 'arn:aws:sns:us-east-1:041054049385:ecovisual-alertas';
const RAIZ = path.join(__dirname, '..');
const ESTADO = path.join(__dirname, 'estado.json');

const TABLAS = ['ecovisual_establecimientos', 'ecovisual_usuarios', 'ecovisual_anuncios', 'ecovisual_confirmaciones', 'ecovisual_conexiones'];

let estado = {};
try { estado = JSON.parse(fs.readFileSync(ESTADO, 'utf8')); } catch (e) { estado = {}; }
function guardarEstado() { fs.writeFileSync(ESTADO, JSON.stringify(estado, null, 2)); }

async function firmar(opts) {
  const creds = {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
    sessionToken: process.env.AWS_SESSION_TOKEN,
  };
  return signedRequest(opts, creds);
}

async function pedir({ service, host, method = 'POST', path: ruta = '/', body = '', headers = {}, query, json = true }) {
  const payload = json && body && typeof body !== 'string' ? JSON.stringify(body) : (body || '');
  const h = Object.assign({}, headers);
  if (json && payload) h['content-type'] = h['content-type'] || 'application/json';
  const { url, headers: firmadas } = await firmar({ service, region: REGION, method, host, path: ruta, headers: h, body: payload, query });
  const r = await fetch(url, { method, headers: firmadas, body: method === 'GET' || method === 'HEAD' ? undefined : payload });
  const texto = await r.text();
  let datos = null;
  try { datos = texto ? JSON.parse(texto) : null; } catch (e) { datos = texto; }
  return { status: r.status, ok: r.ok, datos, texto };
}

const iam = (action, params) => pedir({
  service: 'iam', host: 'iam.amazonaws.com',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(Object.assign({ Action: action, Version: '2010-05-08' }, params)).toString(),
  json: false,
});

const lambda = (method, ruta, body) => pedir({ service: 'lambda', host: 'lambda.' + REGION + '.amazonaws.com', method, path: ruta, body });
const apigw = (method, ruta, body) => pedir({ service: 'apigateway', host: 'apigateway.' + REGION + '.amazonaws.com', method, path: ruta, body });
const ddb = (action, body) => pedir({
  service: 'dynamodb', host: 'dynamodb.' + REGION + '.amazonaws.com',
  headers: { 'content-type': 'application/x-amz-json-1.0', 'x-amz-target': 'DynamoDB_20120810.' + action }, body,
});

const s3 = (method, ruta, { body = '', headers = {}, query, bucket = BUCKET_WEB } = {}) => pedir({
  service: 's3', host: bucket + '.s3.' + REGION + '.amazonaws.com', method, path: ruta, body, headers, query, json: false,
});

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 1. rol de la Lambda ----------
async function crearRol() {
  const confianza = JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }] });
  const r = await iam('CreateRole', { RoleName: ROLE, AssumeRolePolicyDocument: confianza });
  if (r.status === 200) console.log('rol creado:', ROLE);
  else if (/EntityAlreadyExists/.test(r.texto)) console.log('rol ya existía:', ROLE);
  else throw new Error('CreateRole ' + r.texto.slice(0, 200));

  const politicas = [
    'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole',
    'arn:aws:iam::aws:policy/AmazonS3FullAccess',
    'arn:aws:iam::aws:policy/AmazonBedrockFullAccess',
    'arn:aws:iam::aws:policy/AmazonTranscribeFullAccess',
    'arn:aws:iam::aws:policy/AmazonSNSFullAccess',
    'arn:aws:iam::aws:policy/AmazonDynamoDBFullAccess',
    'arn:aws:iam::aws:policy/CloudWatchFullAccess',
    'arn:aws:iam::aws:policy/TranslateFullAccess',
    'arn:aws:iam::aws:policy/AmazonAPIGatewayInvokeFullAccess',
  ];
  for (const pol of politicas) {
    const a = await iam('AttachRolePolicy', { RoleName: ROLE, PolicyArn: pol });
    if (a.status !== 200 && !/EntityAlreadyExists|LimitExceeded/.test(a.texto)) console.log('  política', pol.split('/').pop(), a.status);
  }
  const g = await iam('GetRole', { RoleName: ROLE });
  const arn = (g.texto.match(/<Arn>([^<]+)<\/Arn>/) || [])[1];
  console.log('rol listo:', arn);
  await esperar(12000); // IAM tarda en propagar
  return arn;
}

// ---------- 2. tablas ----------
async function crearTablas() {
  for (const tabla of TABLAS) {
    const d = await ddb('DescribeTable', { TableName: tabla });
    if (d.ok) { console.log('tabla ya existía:', tabla); continue; }
    const c = await ddb('CreateTable', {
      TableName: tabla,
      AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }],
      BillingMode: 'PAY_PER_REQUEST',
    });
    console.log('tabla creada:', tabla, c.status);
  }
  // esperar a que estén activas
  for (let i = 0; i < 30; i++) {
    let listas = 0;
    for (const tabla of TABLAS) {
      const d = await ddb('DescribeTable', { TableName: tabla });
      if (d.ok && /"TableStatus":"ACTIVE"/.test(d.texto)) listas++;
    }
    if (listas === TABLAS.length) return;
    await esperar(2000);
  }
  throw new Error('las tablas no llegaron a ACTIVE');
}

// ---------- 3. paquete y función ----------
function empaquetar() {
  const zip = '/tmp/ecovisual-lambda.zip';
  try { fs.unlinkSync(zip); } catch (e) { /* no estaba */ }
  const stage = '/tmp/ecovisual-paquete';
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  // index.js tiene que quedar en la raiz del zip: el handler es index.handler.
  fs.copyFileSync(path.join(RAIZ, 'lambda/index.js'), path.join(stage, 'index.js'));
  fs.cpSync(path.join(RAIZ, 'aws'), path.join(stage, 'aws'), { recursive: true });
  fs.cpSync(path.join(RAIZ, 'lib'), path.join(stage, 'lib'), { recursive: true });
  execFileSync('zip', ['-r', '-q', zip, '.'], { cwd: stage });
  return fs.readFileSync(zip);
}

async function crearFuncion(roleArn) {
  const zip = empaquetar();
  console.log('paquete:', Math.round(zip.length / 1024) + ' KB');
  const entorno = {
    Variables: {
      AWS_S3_BUCKET: BUCKET_DATOS,
      BEDROCK_MODEL_ID: MODELO,
      SNS_TOPIC_ARN: TOPIC,
      CLOUDWATCH_NS: 'EcoVisual',
      TABLA_ESTABLECIMIENTOS: 'ecovisual_establecimientos',
      TABLA_USUARIOS: 'ecovisual_usuarios',
      TABLA_ANUNCIOS: 'ecovisual_anuncios',
      TABLA_CONFIRMACIONES: 'ecovisual_confirmaciones',
      TABLA_CONEXIONES: 'ecovisual_conexiones',
      WS_ENDPOINT: estado.wsEndpoint || '',
      NODE_OPTIONS: '--enable-source-maps',
    },
  };
  const existente = await lambda('GET', '/2015-03-31/functions/' + FUNCION);
  for (let i = 0; i < 40 && existente.ok; i++) {
    const st = (existente.datos && existente.datos.Configuration && existente.datos.Configuration.LastUpdateStatus) || 'Successful';
    if (st !== 'InProgress') break;
    await esperar(3000);
    Object.assign(existente, await lambda('GET', '/2015-03-31/functions/' + FUNCION));
  }
  if (existente.ok) {
    console.log('función ya existía, actualizando código y configuración');
    const u = await lambda('PUT', '/2015-03-31/functions/' + FUNCION + '/code', { ZipFile: zip.toString('base64') });
    if (!u.ok) throw new Error('UpdateFunctionCode ' + u.texto.slice(0, 300));
    let c = null;
    for (let i = 0; i < 20; i++) {
      c = await lambda('PUT', '/2015-03-31/functions/' + FUNCION + '/configuration', {
        FunctionName: FUNCION, Role: roleArn, Handler: 'index.handler', Runtime: 'nodejs20.x',
        Timeout: 60, MemorySize: 512, Environment: entorno,
      });
      if (c.ok) break;
      if (!/update is in progress/.test(c.texto)) break;
      await esperar(5000);
    }
    if (!c.ok) throw new Error('UpdateFunctionConfiguration ' + c.texto.slice(0, 300));
  } else {
    const c = await lambda('POST', '/2015-03-31/functions', {
      FunctionName: FUNCION, Runtime: 'nodejs20.x', Role: roleArn, Handler: 'index.handler',
      Code: { ZipFile: zip.toString('base64') }, Timeout: 60, MemorySize: 512, Environment: entorno,
      Architectures: ['x86_64'],
    });
    if (!c.ok) throw new Error('CreateFunction ' + c.texto.slice(0, 400));
    console.log('función creada:', FUNCION);
  }
  for (let i = 0; i < 40; i++) {
    const g = await lambda('GET', '/2015-03-31/functions/' + FUNCION);
    const d = g.datos || {};
    if (d.Configuration && (d.Configuration.State === 'Active') && d.Configuration.LastUpdateStatus !== 'InProgress') {
      console.log('función activa:', d.Configuration.FunctionArn);
      return d.Configuration.FunctionArn;
    }
    await esperar(2000);
  }
  throw new Error('la función no quedó activa');
}

// ---------- 4. API Gateway HTTP ----------
async function apiHttp(functionArn) {
  if (estado.httpApiId) {
    const g = await apigw('GET', '/v2/apis/' + estado.httpApiId);
    if (g.ok) { console.log('API HTTP ya existía:', estado.httpApiUrl); return estado.httpApiUrl; }
  }
  // API Gateway v2 usa camelCase en el cable (protocolType, corsConfiguration...).
  const api = await apigw('POST', '/v2/apis', {
    name: 'ecovisual-http', protocolType: 'HTTP',
    corsConfiguration: { allowOrigins: ['*'], allowMethods: ['GET', 'POST', 'OPTIONS'], allowHeaders: ['content-type'] },
  });
  if (!api.ok) throw new Error('CreateApi ' + api.texto.slice(0, 300));
  const apiId = api.datos.apiId || api.datos.ApiId;
  const integ = await apigw('POST', '/v2/apis/' + apiId + '/integrations', {
    integrationType: 'AWS_PROXY', integrationUri: functionArn, payloadFormatVersion: '2.0', timeoutInMillis: 29000,
  });
  if (!integ.ok) throw new Error('CreateIntegration ' + integ.texto.slice(0, 300));
  const integId = integ.datos.integrationId || integ.datos.IntegrationId;
  const ruta = await apigw('POST', '/v2/apis/' + apiId + '/routes', {
    routeKey: '$default', target: 'integrations/' + integId,
  });
  if (!ruta.ok) throw new Error('CreateRoute ' + ruta.texto.slice(0, 300));
  const stage = await apigw('POST', '/v2/apis/' + apiId + '/stages', { stageName: '$default', autoDeploy: true });
  if (!stage.ok) throw new Error('CreateStage ' + stage.texto.slice(0, 300));
  const permiso = await lambda('POST', '/2015-03-31/functions/' + FUNCION + '/policy', {
    StatementId: 'apigw-http-' + apiId,
    Action: 'lambda:InvokeFunction',
    Principal: 'apigateway.amazonaws.com',
    SourceArn: 'arn:aws:execute-api:' + REGION + ':' + CUENTA + ':' + apiId + '/*/*',
  });
  if (!permiso.ok && !/ResourceConflictException/.test(permiso.texto)) console.log('permiso HTTP:', permiso.texto.slice(0, 160));
  estado.httpApiId = apiId;
  estado.httpApiUrl = 'https://' + apiId + '.execute-api.' + REGION + '.amazonaws.com';
  guardarEstado();
  console.log('API HTTP creada:', estado.httpApiUrl);
  return estado.httpApiUrl;
}

// ---------- 5. API Gateway WebSocket ----------
async function apiWs(functionArn) {
  if (estado.wsApiId) {
    const g = await apigw('GET', '/v2/apis/' + estado.wsApiId);
    if (g.ok) { console.log('API WebSocket ya existía:', estado.wsEndpoint); return estado.wsEndpoint; }
  }
  const api = await apigw('POST', '/v2/apis', {
    name: 'ecovisual-ws', protocolType: 'WEBSOCKET', routeSelectionExpression: '$request.body.action',
  });
  if (!api.ok) throw new Error('CreateApi WS ' + api.texto.slice(0, 300));
  const apiId = api.datos.apiId || api.datos.ApiId;

  const integ = await apigw('POST', '/v2/apis/' + apiId + '/integrations', {
    integrationType: 'AWS_PROXY', integrationUri: 'arn:aws:apigateway:' + REGION + ':lambda:path/2015-03-31/functions/' + functionArn + '/invocations',
    payloadFormatVersion: '1.0', timeoutInMillis: 29000,
  });
  if (!integ.ok) throw new Error('CreateIntegration WS ' + integ.texto.slice(0, 300));
  const integId = integ.datos.integrationId || integ.datos.IntegrationId;

  for (const ruta of ['$connect', '$disconnect', '$default']) {
    const r = await apigw('POST', '/v2/apis/' + apiId + '/routes', { routeKey: ruta, target: 'integrations/' + integId });
    if (!r.ok) throw new Error('CreateRoute WS ' + ruta + ' ' + r.texto.slice(0, 200));
  }
  const stage = await apigw('POST', '/v2/apis/' + apiId + '/stages', { stageName: 'prod', autoDeploy: true });
  if (!stage.ok) throw new Error('CreateStage WS ' + stage.texto.slice(0, 300));

  const permiso = await lambda('POST', '/2015-03-31/functions/' + FUNCION + '/policy', {
    StatementId: 'apigw-ws-' + apiId,
    Action: 'lambda:InvokeFunction',
    Principal: 'apigateway.amazonaws.com',
    SourceArn: 'arn:aws:execute-api:' + REGION + ':' + CUENTA + ':' + apiId + '/*',
  });
  if (!permiso.ok && !/ResourceConflictException/.test(permiso.texto)) console.log('permiso WS:', permiso.texto.slice(0, 160));

  estado.wsApiId = apiId;
  estado.wsEndpoint = 'https://' + apiId + '.execute-api.' + REGION + '.amazonaws.com/prod';
  guardarEstado();
  console.log('API WebSocket creada:', estado.wsEndpoint);
  return estado.wsEndpoint;
}

// ---------- 6. frontend en S3 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
};

async function publicarWeb(httpUrl, wsUrl) {
  const c = await s3('PUT', '/', { bucket: BUCKET_WEB });
  if (c.status !== 200 && !/BucketAlreadyOwnedByYou|BucketAlreadyExists/.test(c.texto)) console.log('bucket web:', c.status, c.texto.slice(0, 120));
  else console.log('bucket web listo:', BUCKET_WEB);

  const sitio = '<WebsiteConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><IndexDocument><Suffix>index.html</Suffix></IndexDocument><ErrorDocument><Key>index.html</Key></ErrorDocument></WebsiteConfiguration>';
  const w = await s3('PUT', '/', { query: { website: '' }, body: sitio, headers: { 'content-type': 'application/xml' } });
  if (w.status !== 200) throw new Error('PutBucketWebsite ' + w.status + ' ' + w.texto.slice(0, 200));

  const politica = JSON.stringify({
    Version: '2012-10-17',
    Statement: [{ Sid: 'PublicRead', Effect: 'Allow', Principal: '*', Action: 's3:GetObject', Resource: 'arn:aws:s3:::' + BUCKET_WEB + '/*' }],
  });
  const p = await s3('PUT', '/', { query: { policy: '' }, body: politica, headers: { 'content-type': 'application/json' } });
  if (p.status !== 204 && p.status !== 200) console.log('política pública:', p.status, p.texto.slice(0, 160));

  const publico = path.join(RAIZ, 'public');
  const archivos = [];
  (function recorrer(dir, prefijo) {
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      if (fs.statSync(full).isDirectory()) recorrer(full, prefijo + f + '/');
      else archivos.push([full, prefijo + f]);
    }
  })(publico, '');

  for (const [full, clave] of archivos) {
    let datos = fs.readFileSync(full);
    // El frontend habla con API Gateway, no con el servidor local.
    if (clave.endsWith('.html') || clave.endsWith('.js')) {
      let texto = datos.toString('utf8');
      texto = texto.replace(/__API_URL__/g, httpUrl).replace(/__WS_URL__/g, wsUrl || '');
      datos = Buffer.from(texto, 'utf8');
    }
    const r = await s3('PUT', '/' + clave, {
      body: datos,
      headers: { 'content-type': MIME[path.extname(clave)] || 'application/octet-stream', 'cache-control': 'no-cache' },
    });
    if (r.status !== 200) throw new Error('PutObject ' + clave + ' ' + r.status + ' ' + r.texto.slice(0, 160));
  }
  console.log('frontend subido:', archivos.length, 'archivos');
  return 'http://' + BUCKET_WEB + '.s3-website-' + REGION + '.amazonaws.com';
}

(async () => {
  const roleArn = await crearRol();
  await crearTablas();
  const functionArn = await crearFuncion(roleArn);
  const httpUrl = await apiHttp(functionArn);
  const wsUrl = await apiWs(functionArn);
  // La Lambda necesita conocer el endpoint del WebSocket para empujar avisos.
  const conf = await lambda('GET', '/2015-03-31/functions/' + FUNCION + '/configuration');
  const vars = (conf.datos && conf.datos.Environment && conf.datos.Environment.Variables) || {};
  if (vars.WS_ENDPOINT !== wsUrl) {
    vars.WS_ENDPOINT = wsUrl;
    const u = await lambda('PUT', '/2015-03-31/functions/' + FUNCION + '/configuration', {
      FunctionName: FUNCION, Environment: { Variables: vars },
    });
    console.log('WS_ENDPOINT actualizado en la Lambda:', u.status);
    await esperar(8000);
  }
  const webUrl = await publicarWeb(httpUrl, wsUrl);
  console.log('\n=== LISTO ===');
  console.log('API HTTP      :', httpUrl);
  console.log('WebSocket     :', wsUrl);
  console.log('Frontend      :', webUrl);
  console.log('Función       :', functionArn);
})().catch((e) => { console.error('FALLÓ:', e.message); process.exit(1); });
