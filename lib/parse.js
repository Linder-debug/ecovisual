'use strict';
// Clasificador local, por reglas. Es el que corre cuando no hay credenciales de AWS.
// Devuelve la misma forma que aws/bedrock.js para que el resto del código no sepa cuál respondió.

// Toma el nombre propio que sigue a una palabra clave, sin arrastrar la palabra siguiente.
// El regex de la clave va sin /i para no aceptar minúsculas como parte del nombre.
function properNameAfter(text, keywordRegex) {
  const m = keywordRegex.exec(text);
  if (!m) return null;
  const rest = text.slice(m.index + m[0].length);
  const nm = rest.match(/^([A-ZÁÉÍÓÚÑ][\wáéíóúñ]*(?:\s+[A-ZÁÉÍÓÚÑ][\wáéíóúñ]*)?)/);
  return nm ? nm[1].trim() : null;
}

function parseAnnouncement(raw) {
  const text = String(raw || '').replace(/\s+/g, ' ').trim();
  const up = text.toUpperCase();
  const out = { type: 'otro', ref: null, fields: {}, summary: '', action: '', confidence: 'local' };

  const flight = up.match(/\b([A-Z]{2})\s?(\d{3,4})\b/);
  if (flight) { out.type = 'vuelo'; out.ref = flight[1] + flight[2]; }

  const gate = up.match(/PUERTA\s*([0-9]{1,3}|[A-Z])\s*(?:A|→|HACIA|POR)\s*(?:LA\s*)?(?:PUERTA\s*)?([0-9]{1,3}|[A-Z])\b/);
  if (gate) { out.fields.gate_from = gate[1]; out.fields.gate_to = gate[2]; }

  // "embarque por la puerta 18": no hay cambio, solo la puerta donde es.
  if (!out.fields.gate_to) {
    const gateOnly = up.match(/(?:POR|EN)\s+LA\s+PUERTA\s*([0-9]{1,3}|[A-Z])\b/);
    if (gateOnly) out.fields.gate_to = gateOnly[1];
  }

  const destination = properNameAfter(text, /(?:con destino a|destino|hacia)\s+/i);
  if (destination) out.fields.destination = destination;

  if (/CANCEL/i.test(text)) out.fields.status = 'cancelado';
  else if (/RETRAS|DEMOR/i.test(text)) out.fields.status = 'retrasado';
  else if (/EMBARQUE|ABORD/i.test(text)) out.fields.status = 'embarque';

  const turn = text.match(/(?:TURNO|CITA|VENTANILLA|MODULO|MÓDULO)\s*(?:N[°º]?\s*)?([0-9]{1,4}|[A-Z][0-9]{1,3})/i);
  if (turn && out.type === 'otro') {
    out.type = /CITA/i.test(text) ? 'cita' : 'tramite';
    out.ref = turn[1].toUpperCase();
  }

  const person = properNameAfter(text, /(?:llamamos a|se solicita a|pasa a ventanilla)\s+/i);
  if (person) out.fields.person = person;

  if (out.type === 'vuelo' && out.fields.gate_from && out.fields.gate_to) {
    out.summary = 'CAMBIO DE PUERTA · ' + out.ref + ' · ' + out.fields.gate_from + ' → ' + out.fields.gate_to +
      (out.fields.destination ? ' · ' + out.fields.destination : '');
    out.action = 'Ve a la puerta ' + out.fields.gate_to + ' ahora.';
  } else if (out.type === 'vuelo' && out.fields.status === 'cancelado') {
    out.summary = 'VUELO CANCELADO · ' + out.ref + (out.fields.destination ? ' · ' + out.fields.destination : '');
    out.action = 'Acércate al mostrador de la aerolínea.';
  } else if (out.type === 'vuelo' && out.fields.status === 'retrasado') {
    out.summary = 'VUELO RETRASADO · ' + out.ref;
    out.action = 'Espera un nuevo aviso.';
  } else if (out.type === 'vuelo' && out.fields.status === 'embarque') {
    out.summary = 'EMBARQUE · ' + out.ref + (out.fields.gate_to ? ' · PUERTA ' + out.fields.gate_to : '');
    out.action = 'Dirígete al embarque.';
  } else if (out.type === 'cita' || out.type === 'tramite') {
    out.summary = (out.type === 'cita' ? 'CITA' : 'TRÁMITE') + ' · ' + out.ref +
      (out.fields.person ? ' · ' + out.fields.person : '');
    out.action = 'Acércate a la ventanilla indicada.';
  } else if (out.fields.person) {
    out.type = 'persona';
    out.ref = out.fields.person.toUpperCase();
    out.summary = 'TE LLAMAN · ' + out.fields.person.toUpperCase();
    out.action = 'Acércate al mostrador o a la ventanilla indicada.';
  } else {
    out.summary = 'AVISO GENERAL';
    out.action = '';
  }
  return out;
}

module.exports = parseAnnouncement;
