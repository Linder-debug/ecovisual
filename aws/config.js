'use strict';
// Toda la configuración sale del entorno para que el mismo código corra en local y en AWS.
const REGION = process.env.AWS_REGION || 'us-east-1';
const BUCKET = process.env.AWS_S3_BUCKET || '';
const BEDROCK_MODEL_ID = process.env.BEDROCK_MODEL_ID || '';
const SNS_TOPIC_ARN = process.env.SNS_TOPIC_ARN || '';
const TRANSCRIBE_LANGUAGE = process.env.TRANSCRIBE_LANGUAGE || 'es-US';
const METRIC_NS = process.env.CLOUDWATCH_NS || 'EcoVisual';
const WS_ENDPOINT = process.env.WS_ENDPOINT || '';

// Una tabla por cosa, con nombre claro.
const TABLES = {
  establecimientos: process.env.TABLA_ESTABLECIMIENTOS || '',
  usuarios: process.env.TABLA_USUARIOS || '',
  anuncios: process.env.TABLA_ANUNCIOS || '',
  confirmaciones: process.env.TABLA_CONFIRMACIONES || '',
  conexiones: process.env.TABLA_CONEXIONES || '',
};

// El motor AWS se enciende cuando hay bucket y modelo: sin eso no hay Bedrock ni historial.
function awsEnabled() {
  return !!(BUCKET && BEDROCK_MODEL_ID);
}

module.exports = { REGION, BUCKET, BEDROCK_MODEL_ID, SNS_TOPIC_ARN, TRANSCRIBE_LANGUAGE, METRIC_NS, WS_ENDPOINT, TABLES, awsEnabled };
