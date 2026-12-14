# EcoVisual

Los anuncios de un aeropuerto, una clínica o una oficina se dan por audio. Una persona sorda no se entera. Subtitular todo tampoco sirve: llega tanto texto que el aviso que importa se pierde.

EcoVisual escucha los anuncios, entiende qué se está anunciando y a quién afecta, y le muestra a cada persona solo lo suyo, con la acción concreta. Los demás no reciben nada.

**Reto:** Hackathon AWS desde cero (Código Facilito + AWS), vertical **Impacto social**.
**Participación:** individual (equipo Individual D485).

## La vuelta que la hace distinta

No es subtitular: es filtrar por relevancia. Cada persona registra su vuelo, su cita o su trámite. Cuando el establecimiento emite un anuncio, el sistema decide a quién le toca y solo a esa persona le llega, vibrando, en su pantalla.

## Demo

Dos despliegues, el mismo código:

| Dónde | URL | Qué corre |
| --- | --- | --- |
| EC2 (Node) | http://98.90.248.47:3000 | `server.js` en una t3.micro de us-east-1, con rol de instancia (sin claves guardadas) |
| Serverless | https://d2vle2mzd272pl.cloudfront.net | S3 + CloudFront para el frontend, API Gateway (HTTP y WebSocket) y Lambda `ecovisual-core` |
| API HTTP | https://goffk3hwki.execute-api.us-east-1.amazonaws.com | `/register`, `/announce`, `/validate`, `/confirm`, `/respond`, `/receipt`, `/metrics` |
| API WebSocket | wss://sbtbtkik1f.execute-api.us-east-1.amazonaws.com/prod | Sala del operador y de cada persona (serverless) |

Para verla en local: `node server.js` y abrir `http://localhost:3000/demo.html`.

Video de la demo: pendiente de subir.

## Cómo funciona

1. **Cabina del establecimiento** — el operador habla por el micrófono o escribe el anuncio. El audio se guarda y se transcribe.
2. **Clasificador** — entiende el anuncio: tipo (vuelo, cita, trámite, llamado por nombre), la referencia (LA2045, turno 4) y qué cambió (puerta 12 → 18, retraso, cancelación).
3. **Filtro de relevancia** — compara el anuncio con lo que cada persona registró y arma la lista de afectados. Este es el corazón del proyecto.
4. **Validación del operador** — antes de salir, el operador ve lo que entendió la IA y puede corregirlo. Nada se envía sin su visto bueno: es la diferencia entre una demo de IA y algo que un aeropuerto usaría.
5. **Aviso** — al afectado le llega una tarjeta con el resumen y la acción ("Ve a la puerta 18 ahora"), con vibración. Al resto, nada.
6. **Vuelta** — la persona toca "Entendido" o "Necesito ayuda". Si pide ayuda, la solicitud aparece en la cabina, el operador la acepta, responde, y la persona ve la respuesta en su pantalla. Al cerrar queda registrado quién la atendió y a qué hora.

## Cómo usa AWS

| Servicio | Para qué se usa | Dónde está |
| --- | --- | --- |
| **Amazon Transcribe** | Convertir el audio del anuncio en texto | `aws/transcribe.js` (`transcribeS3Object`), llamado desde `handleAnnounce` en `server.js` cuando llega audio |
| **Amazon Bedrock** | Entender el anuncio y decidir a quién afecta, devolviendo un JSON con tipo, referencia, resumen y acción. Modelo: **Amazon Nova Lite** por la API Converse | `aws/bedrock.js` (`classifyWithBedrock`), conectado en `aws/provider.js` (`classify`) |
| **Amazon S3** | Guardar el audio de cada anuncio y el historial en JSON | `aws/s3.js` (`putObject`), usado en `handleAnnounce` para `anuncios/` y `historial/` |
| **Amazon SNS** | Avisar al afectado aunque no tenga la pestaña abierta | `aws/sns.js` (`publish`), disparado en `handleAnnounce` después de calcular los afectados |
| **Amazon DynamoDB** | Cinco tablas: establecimientos, usuarios, anuncios, confirmaciones, conexiones. Índice por vuelo (`REF#<establecimiento>#<vuelo>`) para no recorrer listas enteras | `aws/dynamo.js`; consulta paginada en `lambda/index.js` (`queryAll`) |
| **Amazon CloudWatch** | Métricas por establecimiento: anuncios, envíos por WebSocket, recepciones confirmadas, intentos e inferencias de IA, latencia | `aws/cloudwatch.js`; el panel las lee con `GetMetricStatistics` |
| **Amazon Translate** | Traducir el aviso al idioma de cada persona (cuando no es español) | `aws/translate.js`, `traducirPara()` en `lambda/index.js` |
| **Amazon API Gateway** | API HTTP y WebSocket del despliegue serverless | `deploy/serverless.js` |
| **Amazon S3 + CloudFront** | Frontend estático y audio/historial, con HTTPS | `deploy/cloudfront.js`, bucket `ecovisual-web-041054049385` |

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
| Aviso en el navegador y vibración | Probado en escritorio: la tarjeta llega a la persona del vuelo y a nadie más. La entrega es por sondeo cada 4 s; la vibración depende del teléfono |
| Validación del operador antes de enviar | Probado: sin validar, el anuncio queda pendiente y no sale a nadie |
| Asistencia de ida y vuelta (pedir ayuda, responder, cerrar con hora y responsable) | Probado en EC2 y en la Lambda: la persona ve la respuesta en su pantalla y el cierre queda firmado |
| Código QR por establecimiento | Probado: el QR abre la pantalla de la persona ya unida a ese lugar |
| Serverless completo (Lambda + API Gateway + DynamoDB + S3) | Probado por API: `/register`, `/announce`, `/validate`, `/confirm`, `/respond`, `/receipt`, `/metrics` responden contra AWS |
| Contadores separados (intentos de invocación, inferencias exitosas, destinatarios, envíos aceptados, recepciones confirmadas) | Probado: una llamada fallida a Bedrock suma intento y cero inferencias |
| **Bedrock** (Amazon Nova Lite, API Converse) | Probado contra AWS: el anuncio vuelve con `confidence: "bedrock"` y el JSON del modelo |
| **S3** | Probado contra AWS: cada anuncio queda en `s3://ecovisual-1797203273606/historial/<id>.json` |
| **SNS** | Probado contra AWS: la publicación devuelve `MessageId` del tema `ecovisual-alertas` |
| **Transcribe** | Probado contra AWS con un audio real: el wav entra a S3, el job de Transcribe termina y el texto vuelve al clasificador (transcripción de prueba: "Hola. Hola, hola, hola.") |
| Credenciales | La instancia usa un rol de IAM (IMDSv2): no hay claves guardadas en el servidor |
| Modelos de Anthropic | Bloqueados en esta cuenta: Bedrock pide el formulario de caso de uso. Por eso el modelo es Nova Lite |

## Benchmark de entrega en vivo

`bench/bench.js` conecta N personas por WebSocket, emite un anuncio y mide cuánto tarda la tarjeta en llegar a cada una, desde que el operador valida.

```bash
node bench/bench.js --base http://98.90.248.47:3000 --n 50
```

Resultado del 14/12/2026 en EC2 (t3.micro, us-east-1), 50 personas conectadas a la vez, un anuncio de cambio de puerta:

| Métrica | Valor |
| --- | --- |
| Personas conectadas por WebSocket | 51 |
| Recibieron la tarjeta | 50 de 50 |
| Latencia mínima | 66 ms |
| **p50** | **67 ms** |
| **p95** | **72 ms** |
| Máxima | 73 ms |

Cada corrida deja su archivo en `bench/results-<fecha>.json` con el motor de IA usado, los intentos e inferencias, y los percentiles. La latencia se mide desde el pedido de validación del operador hasta que el mensaje llega a cada conexión, e incluye el viaje HTTP de esa validación.

## Pruebas

```bash
node test/run.js
```

```bash
node test/smoke.js
```

Sin dependencias. `test/run.js` prueba el clasificador con casos reales en español y la entrega de punta a punta (dos personas, un anuncio, solo el afectado lo recibe): hoy pasa 10 de 10. `test/smoke.js` levanta el servidor y comprueba las rutas y las tres pantallas: hoy pasa 17 de 17.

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
