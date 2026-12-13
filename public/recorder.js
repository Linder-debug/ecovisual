'use strict';
// Grabación del anuncio en la cabina.
// Con AWS configurado (motor "aws"), el audio viaja al servidor y se transcribe con Transcribe.
// Sin AWS, se usa el reconocimiento del navegador, para que la demo funcione igual.

async function engineIsAws() {
  try {
    const r = await fetch('/api/status');
    const d = await r.json();
    return d.engine === 'aws';
  } catch (e) {
    return false;
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1]);
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });
}

// Graba hasta que se llama a stop(); devuelve { base64, mime }.
async function recordAudio(onState) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const rec = new MediaRecorder(stream);
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.start();
  if (onState) onState('recording');
  return {
    stop: () => new Promise((resolve) => {
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        resolve({ base64: await blobToBase64(blob), mime: blob.type });
      };
      rec.stop();
    }),
  };
}

// Reconoce voz con el navegador. Devuelve el texto.
function browserSpeech() {
  return new Promise((resolve, reject) => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return reject(new Error('Este navegador no tiene reconocimiento de voz'));
    const rec = new SR();
    rec.lang = 'es-PE';
    rec.interimResults = false;
    rec.onresult = (e) => resolve(e.results[0][0].transcript);
    rec.onerror = (e) => reject(new Error(e.error));
    rec.start();
  });
}

window.EcoRecorder = { engineIsAws, recordAudio, browserSpeech };
