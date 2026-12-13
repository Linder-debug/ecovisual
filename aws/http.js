'use strict';
// Petición HTTPS con la ruta tal cual se escribe.
// fetch() normaliza la ruta y vuelve a codificar el '%', y eso rompe la firma
// cuando el modelo lleva ':' (por ejemplo amazon.nova-lite-v1:0). Con https.request
// la ruta viaja exactamente como la firmamos.
const https = require('https');

function rawRequest(opts) {
  const { host, path, method = 'POST', headers = {}, body = '' } = opts;
  return new Promise((resolve, reject) => {
    const req = https.request({ host, path, method, headers }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, text: data }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

module.exports = { rawRequest };
