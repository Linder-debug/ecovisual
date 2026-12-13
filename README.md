# EcoVisual

Los anuncios de un aeropuerto, una clínica o una oficina se dan por audio. Una persona sorda no se entera. Subtitular todo tampoco sirve: llega tanto texto que el aviso que importa se pierde.

EcoVisual escucha los anuncios, entiende qué se está anunciando y a quién afecta, y le muestra a cada persona solo lo suyo, con la acción concreta. Los demás no reciben nada.

**Reto:** Hackathon AWS desde cero (Código Facilito + AWS), vertical **Impacto social**.
**Participación:** individual (equipo Individual D485).

## La vuelta que la hace distinta

No es subtitular: es filtrar por relevancia. Cada persona registra su vuelo, su cita o su trámite. Cuando el establecimiento emite un anuncio, el sistema decide a quién le toca y solo a esa persona le llega, vibrando, en su pantalla.

## Demo

- Demo en línea: http://98.90.248.47:3000 (EC2 t3.micro, us-east-1, IP elástica, con rol de instancia)
- Video: `{{VIDEO_URL}}`

Para verla en local: `node server.js` y abrir `http://localhost:3000/demo.html`.

## Cómo funciona

1. **Cabina del establecimiento** — el operador habla por el micrófono o escribe el anuncio. El audio se guarda y se transcribe.
2. **Clasificador** — entiende el anuncio: tipo (vuelo, cita, trámite, llamado por nombre), la referencia (LA2045, turno 4) y qué cambió (puerta 12 → 18, retraso, cancelación).
3. **Filtro de relevancia** — compara el anuncio con lo que cada persona registró y arma la lista de afectados. Este es el corazón del proyecto.
4. **Aviso** — al afectado le llega una tarjeta con el resumen y la acción ("Ve a la puerta 18 ahora"), con vibración. Al resto, nada.

## Cómo usa AWS

| Servicio | Para qué se usa | Dónde está |
| --- | --- | --- |
| **Amazon Transcribe** | Convertir el audio del anuncio en texto | `aws/transcribe.js` (`transcribeS3Object`), llamado desde `handleAnnounce` en `server.js` cuando llega audio |
| **Amazon Bedrock** | Entender el anuncio y decidir a quién afecta, devolviendo un JSON con tipo, referencia, resumen y acción. Modelo: **Amazon Nova Lite** por la API Converse | `aws/bedrock.js` (`classifyWithBedrock`), conectado en `aws/provider.js` (`classify`) |
| **Amazon S3** | Guardar el audio de cada anuncio y el historial en JSON | `aws/s3.js` (`putObject`), usado en `handleAnnounce` para `anuncios/` y `historial/` |
| **Amazon SNS** | Avisar al afectado aunque no tenga la pestaña abierta | `aws/sns.js` (`publish`), disparado en `handleAnnounce` después de calcular los afectados |

El proyecto usa **AWS como servicio principal**: sin AWS no hay transcripción, ni clasificación con modelo, ni historial, ni aviso al ausente. La demo además corre en modo local sin credenciales, para que cualquiera pueda probarla sin cuenta.

La firma de las cuatro llamadas está en `aws/sigv4.js`: el proyecto habla con AWS sin SDK, con Node puro, para que el repo corra en cualquier lado sin instalar dependencias.

`aws/provider.js` decide el cerebro: si hay bucket y `BEDROCK_MODEL_ID`, usa Bedrock; si no, usa las reglas locales de `lib/parse.js`. El campo `confidence` de cada anuncio dice cuál respondió (`bedrock`, `local` o `local-fallback`).

Las credenciales nunca se guardan en el servidor: `aws/creds.js` las toma del entorno o del **rol de la instancia** (IMDSv2). En el despliegue va el rol, no las claves.

Nota de modelo: con **Amazon Nova Lite** funciona sin trámite. Los modelos de Anthropic exigen llenar el formulario de caso de uso en la consola de Bedrock antes de invocarlos.

## Estado de verificación

Honesto, porque el jurado puede probarlo:

| Pieza | Estado |
| --- | --- |
| Registro por referencia (vuelo, cita, trámite, nombre) | Probado |
| Clasificación local del anuncio (cambio de puerta, retraso, cancelación, embarque, cita, trámite, llamado por nombre) | Probado con casos reales en español |
| Filtro de relevancia y entrega solo al afectado | Probado de punta a punta: dos usuarios conectados, un anuncio, solo uno lo recibe |
| Aviso en vivo en el navegador y vibración | Probado en escritorio; la vibración depende del teléfono |
| **Bedrock** (Amazon Nova Lite, API Converse) | Probado contra AWS: el anuncio vuelve con `confidence: "bedrock"` y el JSON del modelo |
| **S3** | Probado contra AWS: cada anuncio queda en `s3://ecovisual-1797203273606/historial/<id>.json` |
| **SNS** | Probado contra AWS: la publicación devuelve `MessageId` del tema `ecovisual-alertas` |
| **Transcribe** | Probado contra AWS con un audio real: el wav entra a S3, el job de Transcribe termina y el texto vuelve al clasificador (transcripción de prueba: "Hola. Hola, hola, hola.") |
| Credenciales | La instancia usa un rol de IAM (IMDSv2): no hay claves guardadas en el servidor |
| Modelos de Anthropic | Bloqueados en esta cuenta: Bedrock pide el formulario de caso de uso. Por eso el modelo es Nova Lite |

## Pruebas

```bash
node test/run.js
```

Sin dependencias. Prueba el clasificador con casos reales en español y la entrega de punta a punta: dos usuarios conectados, un anuncio, y solo el afectado lo recibe. Hoy pasa 7 de 7.

## Correr en local

```bash
node server.js
```

Sin variables de entorno arranca en modo local (reglas, sin AWS). Para usar AWS:

```bash
cp .env.example .env    # completar credenciales, bucket y modelo
node server.js
```

Rutas:

- `/demo.html` — las dos vistas en una pantalla: cabina y teléfono del usuario
- `/usuario.html` — la vista de la persona (registro y avisos)
- `/establecimiento.html` — la cabina que emite anuncios

## Estructura

```
.
├── server.js              # HTTP, registro, entrega en vivo, orquestación
├── lib/parse.js           # clasificador local por reglas
├── aws/
│   ├── config.js          # región, bucket, modelo, topic; awsEnabled()
│   ├── provider.js        # elige Bedrock o reglas locales
│   ├── bedrock.js         # entender el anuncio
│   ├── transcribe.js      # audio a texto
│   ├── s3.js              # audio e historial
│   ├── sns.js             # aviso al ausente
│   └── sigv4.js           # firma de las llamadas, sin SDK
├── public/                # demo, vista de usuario, cabina, estilos
├── docs/
│   ├── arquitectura.md
│   ├── despliegue.md
│   └── guion-video-5min.md
└── .env.example
```

## Autoría

Trabajo original, desarrollado de forma individual dentro del periodo oficial del hackathon (11–14 de diciembre de 2026). No se presenta en otro concurso.
