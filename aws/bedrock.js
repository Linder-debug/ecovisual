'use strict';
// Bedrock entiende el anuncio y devuelve a quién afecta.
// Usa la API Converse, que sirve igual para los modelos de Amazon y de Anthropic.
// El modelo se configura con BEDROCK_MODEL_ID.
// Punto de conexión: aws/provider.js, función classify().
const { signedRequest } = require('./sigv4');
const { getCredentials } = require('./creds');
const { rawRequest } = require('./http');
const { REGION, BEDROCK_MODEL_ID } = require('./config');

// Contador real de llamadas a Bedrock: es el dato que se muestra en pantalla.
let intentos = 0;      // invocaciones intentadas, aunque fallen
let inferencias = 0;   // respuestas válidas del modelo
function llamadasHechas() { return intentos; }
function inferenciasHechas() { return inferencias; }

const SYSTEM = [
  'Eres el cerebro de EcoVisual. Recibes la transcripción de un anuncio de un lugar',
  '(aeropuerto, clínica, oficina) y devuelves SOLO un JSON con esta forma:',
  '{"type":"vuelo|cita|tramite|persona|otro","ref":"código o número o nombre al que se refiere",',
  '"fields":{"gate_from":"","gate_to":"","destination":"","status":"","person":"","counter":""},',
  '"summary":"máximo 12 palabras, en mayúsculas, con la referencia y el cambio",',
  '"action":"una frase corta y concreta para la persona afectada"}',
  'No inventes datos que no estén en el anuncio. Si el anuncio no identifica a nadie, usa type "otro" y ref null.',
  'Escribe el summary y el action en español correcto y sin faltas de ortografía; revisa cada palabra antes de responder.',
].join('\n');

async function classifyWithBedrock(transcript) {
  const body = JSON.stringify({
    system: [{ text: SYSTEM }],
    messages: [{ role: 'user', content: [{ text: 'Anuncio: ' + transcript }] }],
    inferenceConfig: { maxTokens: 400, temperature: 0 },
  });

  // Rareza de la firma: el ':' del id del modelo va codificado (%3A) al firmar,
  // pero la ruta se envía con el ':' tal cual. Probado contra Bedrock: otra combinación da 403.
  const modeloCrudo = String(BEDROCK_MODEL_ID);
  const modelFirma = modeloCrudo.replace(/:/g, '%3A');
  const creds = await getCredentials();
  const req = signedRequest({
    service: 'bedrock',
    region: REGION,
    method: 'POST',
    host: 'bedrock-runtime.' + REGION + '.amazonaws.com',
    path: '/model/' + modelFirma + '/converse',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body,
  }, creds);

  intentos++;
  const res = await rawRequest({ host: 'bedrock-runtime.' + REGION + '.amazonaws.com', path: '/model/' + modeloCrudo + '/converse', method: 'POST', headers: req.headers, body });
  if (res.status < 200 || res.status >= 300) throw new Error('Bedrock ' + res.status + ' ' + res.text.slice(0, 400));
  const data = JSON.parse(res.text);
  const out = ((data.output && data.output.message && data.output.message.content) || [])
    .map((c) => c.text || '').join('').trim();
  const json = out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1);
  const limpio = limpiar(JSON.parse(json));
  inferencias++;
  return limpio;
}

// El modelo a veces escribe "embaracaque". La tarjeta la lee una persona sorda:
// una falta de ortografía en pantalla resta, así que se corrige antes de mostrarla.
const CORRECCIONES = [
  [/\bEMBARCAQUE\b/g, 'EMBARQUE'],
  [/\bembaracaque\b/g, 'embarque'],
  [/\bAEROLINEA\b/g, 'AEROLÍNEA'],
  [/\baerolinea\b/g, 'aerolínea'],
];

function limpiar(obj) {
  for (const campo of ['summary', 'action']) {
    if (typeof obj[campo] === 'string') {
      for (const [re, bien] of CORRECCIONES) obj[campo] = obj[campo].replace(re, bien);
    }
  }
  return obj;
}

module.exports = { classifyWithBedrock, llamadasHechas, inferenciasHechas };
