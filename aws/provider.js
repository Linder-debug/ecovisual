'use strict';
// Elige el cerebro: Bedrock si hay credenciales configuradas; reglas locales si no.
// Este es el único archivo que hay que mirar para saber si la demo está usando AWS.
const { awsEnabled, BEDROCK_MODEL_ID } = require('./config');
const { classifyWithBedrock, llamadasHechas, inferenciasHechas } = require('./bedrock');
const localParse = require('../lib/parse');

async function classify(text) {
  if (awsEnabled() && BEDROCK_MODEL_ID) {
    const antesIntentos = llamadasHechas();
    const antesInferencias = inferenciasHechas();
    try {
      const out = await classifyWithBedrock(text);
      return Object.assign({
        confidence: 'bedrock',
        bedrockCalls: llamadasHechas() - antesIntentos,          // intentos
        bedrockInferences: inferenciasHechas() - antesInferencias, // respuestas válidas
      }, out);
    } catch (e) {
      console.error('Bedrock falló, sigo con reglas locales:', e.message);
      return Object.assign({
        confidence: 'local-fallback',
        bedrockCalls: llamadasHechas() - antesIntentos,
        bedrockInferences: inferenciasHechas() - antesInferencias,
        bedrockError: e.message.slice(0, 160),
      }, localParse(text));
    }
  }
  return Object.assign({ confidence: 'local', bedrockCalls: 0, bedrockInferences: 0 }, localParse(text));
}

module.exports = { classify, awsEnabled };
