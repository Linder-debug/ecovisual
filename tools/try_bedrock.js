const { signedRequest } = require('/downloads/ecovisual/aws/sigv4');
const { getCredentials } = require('/downloads/ecovisual/aws/creds');
const { rawRequest } = require('/downloads/ecovisual/aws/http');

const MODELO = 'amazon.nova-lite-v1:0';
const body = JSON.stringify({ messages: [{ role: 'user', content: [{ text: 'di OK' }] }], inferenceConfig: { maxTokens: 20 } });

(async () => {
  const creds = await getCredentials();
  const combos = [
    ['firma ":"  envío ":"', '/model/' + MODELO + '/converse', '/model/' + MODELO + '/converse'],
    ['firma ":"  envío %3A', '/model/' + MODELO + '/converse', '/model/' + MODELO.replace(/:/g, '%3A') + '/converse'],
    ['firma %3A envío %3A', '/model/' + MODELO.replace(/:/g, '%3A') + '/converse', '/model/' + MODELO.replace(/:/g, '%3A') + '/converse'],
    ['firma %3A envío ":"', '/model/' + MODELO.replace(/:/g, '%3A') + '/converse', '/model/' + MODELO + '/converse'],
  ];
  for (const [nombre, signPath, sendPath] of combos) {
    const req = signedRequest({
      service: 'bedrock', region: 'us-east-1', method: 'POST',
      host: 'bedrock-runtime.us-east-1.amazonaws.com', path: signPath,
      headers: { 'content-type': 'application/json', accept: 'application/json' }, body,
    }, creds);
    const res = await rawRequest({ host: 'bedrock-runtime.us-east-1.amazonaws.com', path: sendPath, method: 'POST', headers: req.headers, body });
    console.log(nombre, '->', res.status, res.status === 200 ? 'OK' : res.text.slice(0, 90).replace(/\n/g, ' '));
  }
})();
