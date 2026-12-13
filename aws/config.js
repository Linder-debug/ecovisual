'use strict';
const REGION = process.env.AWS_REGION || 'us-east-1';
const BUCKET = process.env.AWS_S3_BUCKET || '';
const BEDROCK_MODEL_ID = process.env.BEDROCK_MODEL_ID || '';
const SNS_TOPIC_ARN = process.env.SNS_TOPIC_ARN || '';
const TRANSCRIBE_LANGUAGE = process.env.TRANSCRIBE_LANGUAGE || 'es-PE';

// Con credenciales, bucket y modelo configurados, el proyecto usa AWS.
// Sin ellas, cae a las reglas locales y la demo sigue funcionando.
function awsEnabled() {
  return !!(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY && BUCKET && BEDROCK_MODEL_ID);
}

module.exports = { REGION, BUCKET, BEDROCK_MODEL_ID, SNS_TOPIC_ARN, TRANSCRIBE_LANGUAGE, awsEnabled };
