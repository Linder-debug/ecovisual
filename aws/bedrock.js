'use strict';
// Bedrock entiende el anuncio y devuelve a quién afecta.
// Usa la API de mensajes de Anthropic sobre InvokeModel; el modelo se configura con BEDROCK_MODEL_ID.
// Punto de conexión: aws/provider.js, función classify().
const { signedRequest } = require('./sigv4');
const { REGION, BEDROCK_MODEL_ID } = require('./config');

const SYSTEM = [
  'Eres el cerebro de EcoVisual. Recibes la transcripción de un anuncio de un lugar',
  '(aeropuerto, clínica, oficina) y devuelves SOLO un JSON con esta forma:',
  '{"type":"vuelo|cita|tramite|persona|otro","ref":"código o número o nombre al que se refiere",',
  '"fields":{"gate_from":"","gate_to":"","destination":"","status":"","person":"","counter":""},',
  '"summary":"máximo 12 palabras, en mayúsculas, con la referencia y el cambio",',
  '"action":"una frase corta y concreta para la persona afectada"}',
  'No inventes datos que no estén en el anuncio. Si el anuncio no identifica a nadie, usa type "otro" y ref null.',
].join('\n');

async function classifyWithBedrock(transcript) {
  const payload = {
    anthropic_version: 'bedrock-2023-05-31',
    max_tokens: 400,
    system: SYSTEM,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Anuncio: ' + transcript }] }],
  };
  const body = JSON.stringify(payload);
  const { url, headers } = signedRequest({
    service: 'bedrock',
    region: REGION,
    method: 'POST',
    host: 'bedrock-runtime.' + REGION + '.amazonaws.com',
    path: '/model/' + encodeURIComponent(BEDROCK_MODEL_ID) + '/invoke',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body,
  });
  const r = await fetch(url, { method: 'POST', headers, body });
  const text = await r.text();
  if (!r.ok) throw new Error('Bedrock ' + r.status + ' ' + text.slice(0, 400));
  const data = JSON.parse(text);
  const out = (data.content || []).map(c => c.text || '').join('').trim();
  const json = out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1);
  return JSON.parse(json);
}

module.exports = { classifyWithBedrock };
