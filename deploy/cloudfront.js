'use strict';
// CloudFront delante del sitio de S3 para tener HTTPS (el QR y el micrófono lo necesitan).
// El origen es el endpoint web del bucket; CloudFront sirve al mundo por HTTPS.
const fs = require('fs');
const { signedRequest } = require('../aws/sigv4');

const REGION = process.env.AWS_REGION || 'us-east-1';
const BUCKET = process.env.BUCKET_WEB || 'ecovisual-web-041054049385';
const ORIGEN = BUCKET + '.s3-website-' + REGION + '.amazonaws.com';
const ESTADO = __dirname + '/cloudfront.json';

async function cf(method, ruta, body, tipo) {
  const headers = {};
  if (body) headers['content-type'] = tipo || 'application/xml';
  const { url, headers: h } = signedRequest({
    service: 'cloudfront', region: 'us-east-1', method,
    host: 'cloudfront.amazonaws.com', path: ruta, headers, body: body || '',
  }, { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY });
  const r = await fetch(url, { method, headers: h, body: method === 'GET' ? undefined : body });
  return { status: r.status, texto: await r.text() };
}

(async () => {
  let guardado = null;
  try { guardado = JSON.parse(fs.readFileSync(ESTADO, 'utf8')); } catch (e) { guardado = null; }
  if (guardado && guardado.id) {
    const g = await cf('GET', '/2020-05-31/distribution/' + guardado.id);
    if (g.status === 200) {
      console.log('ya existe:', guardado.domain, '· estado:', (g.texto.match(/<Status>([^<]+)</) || [])[1]);
      return;
    }
  }
  const config = `<?xml version="1.0" encoding="UTF-8"?>
<DistributionConfig xmlns="http://cloudfront.amazonaws.com/doc/2020-05-31/">
  <CallerReference>ecovisual-${Date.now()}</CallerReference>
  <Comment>EcoVisual demo</Comment>
  <Enabled>true</Enabled>
  <Origins>
    <Quantity>1</Quantity>
    <Items>
      <Origin>
        <Id>s3web</Id>
        <DomainName>${ORIGEN}</DomainName>
        <CustomOriginConfig>
          <HTTPPort>80</HTTPPort>
          <HTTPSPort>443</HTTPSPort>
          <OriginProtocolPolicy>http-only</OriginProtocolPolicy>
        </CustomOriginConfig>
      </Origin>
    </Items>
  </Origins>
  <DefaultCacheBehavior>
    <TargetOriginId>s3web</TargetOriginId>
    <ViewerProtocolPolicy>redirect-to-https</ViewerProtocolPolicy>
    <TrustedSigners><Enabled>false</Enabled><Quantity>0</Quantity></TrustedSigners>
    <ForwardedValues>
      <QueryString>true</QueryString>
      <Cookies><Forward>none</Forward></Cookies>
    </ForwardedValues>
    <MinTTL>0</MinTTL>
  </DefaultCacheBehavior>
  <DefaultRootObject>index.html</DefaultRootObject>
</DistributionConfig>`;
  const c = await cf('POST', '/2020-05-31/distribution', config);
  if (c.status !== 201) { console.error('FALLÓ', c.status, c.texto.slice(0, 400)); process.exit(1); }
  const id = (c.texto.match(/<Id>([^<]+)</) || [])[1];
  const domain = (c.texto.match(/<DomainName>([^<]+)</) || [])[1];
  fs.writeFileSync(ESTADO, JSON.stringify({ id, domain }, null, 2));
  console.log('distribución creada:', id, domain, '(tarda unos minutos en desplegar)');
})();
