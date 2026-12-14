# EcoVisual

Los anuncios de un aeropuerto, una clínica o una oficina se dan por audio. Una persona sorda no se entera. Subtitular todo tampoco sirve: llega tanto texto que el aviso que importa se pierde.

EcoVisual escucha los anuncios, entiende qué se está anunciando y a quién afecta, y le muestra a cada persona solo lo suyo, con la acción concreta. Los demás no reciben nada.

**Reto:** Hackathon AWS desde cero (Código Facilito + AWS), vertical **Impacto social**.
**Participación:** individual (equipo Individual D485).

## Probar la demo en dos minutos

URL para el jurado: **http://98.90.248.47:3000**

1. Abre `/establecimiento.html` (o pulsa "Soy el establecimiento" en la portada). Es la cabina del aeropuerto.
2. En otra pestaña abre `/usuario.html` y regístrate con nombre "Rosa" y referencia de vuelo **LA2045**. Verás "Escuchando · Rosa · vuelo LA2045 · en línea".
3. En la cabina escribe: "Atención pasajeros del vuelo LA2045 con destino Cusco: el vuelo cambia de puerta 12 a puerta 18" y pulsa **Interpretar anuncio**.
4. La cabina muestra lo que entendió Nova Lite y te deja corregirlo. Pulsa **Validar y enviar**: la tarjeta aparece en la pantalla de Rosa.
5. Regístrate en otra pestaña con el vuelo **LA2001**: a esa persona no le llega nada.
6. En la pantalla de Rosa pulsa **Necesito ayuda**. La solicitud aparece en la cabina (sección 9); el operador acepta, responde y cierra. Rosa ve la respuesta y el cierre queda firmado con hora y responsable.
7. La sección 10 muestra los conectados en vivo, los contadores y las métricas de CloudWatch.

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

Video de la demo (3:14): https://youtu.be/0ZcOZ1mm34w

## Cómo funciona

1. **Cabina del establecimiento** — el operador habla por el micrófono o escribe el anuncio. El audio se guarda y se transcribe.
2. **Clasificador** — entiende el anuncio: tipo (vuelo, cita, trámite, llamado por nombre), la referencia (LA2045, turno 4) y qué cambió (puerta 12 → 18, retraso, cancelación).
3. **Filtro de relevancia** — compara el anuncio con lo que cada persona registró y arma la lista de afectados. Este es el corazón del proyecto.
4. **Validación del operador** — antes de salir, el operador ve lo que entendió la IA y puede corregirlo. Nada se envía sin su visto bueno: es la diferencia entre una demo de IA y algo que un aeropuerto usaría.
5. **Aviso** — al afectado le llega una tarjeta con el resumen y la acción ("Ve a la puerta 18 ahora"), con vibración. Al resto, nada.
6. **Vuelta** — la persona toca "Entendido" o "Necesito ayuda". Si pide ayuda, la solicitud aparece en la cabina, el operador la acepta, responde, y la persona ve la respuesta en su pantalla. Al cerrar queda registrado quién la atendió y a qué hora.

La entrega va por **WebSocket** (`server.on('upgrade')` en `server.js`, sin librerías): cada pantalla se une con su llave y recibe el aviso en el momento. Si el WebSocket no conecta, la pantalla sigue consultando cada 4 segundos, y el panel dice cuál de los dos está activo.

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
| **Transcribe** | Probado contra AWS con el anuncio completo del aeropuerto: el audio entra a S3 (`anuncios/…wav`), Transcribe devuelve el texto y Nova lo interpreta. Evidencia paso a paso en `docs/evidencia-audio.json` |
| Credenciales | La instancia usa un rol de IAM (IMDSv2): no hay claves guardadas en el servidor |
| Modelos de Anthropic | Bloqueados en esta cuenta: Bedrock pide el formulario de caso de uso. Por eso el modelo es Nova Lite |

## Benchmark de entrega en vivo

`bench/bench.js` conecta N personas por WebSocket, emite un anuncio y mide cuánto tarda la tarjeta en llegar a cada una, desde que el operador valida.

```bash
node bench/bench.js --base http://98.90.248.47:3000 --n 50
```

Dos escenarios medidos el 14/12/2026 en EC2 (t3.micro, us-east-1), con el mismo anuncio de cambio de puerta:

**A. Distribución masiva** — 50 personas del mismo vuelo, todas deben recibir.

| Métrica | Valor |
| --- | --- |
| Personas conectadas por WebSocket | 51 |
| Recibieron la tarjeta | 50 de 50 |
| Latencia mínima | 66 ms |
| **p50** | **67 ms** |
| **p95** | **72 ms** |
| Máxima | 73 ms |

**B. Selectividad (el escenario que importa)** — 50 personas conectadas a la vez en un lugar exclusivo de pruebas, repartidas en tres vuelos: 30 en LA2045, 15 en LA2001, 5 en LA3050. Un solo anuncio, para LA2045.

```bash
node bench/bench-mixto.js --base http://98.90.248.47:3000 \
     --est bench-mixto --grupos LA2045:30,LA2001:15,LA3050:5 --anuncio LA2045
```

| Métrica | Valor |
| --- | --- |
| Suscripciones confirmadas antes de emitir | 50 de 50 |
| Conexiones observadas por el servidor (`/api/online`) | 50 conectados, 50 por WebSocket |
| **Inferencias de Bedrock para ese anuncio** | **1** (1 intento, 1 inferencia) |
| Destinatarios LA2045 | 30 de 30 |
| LA2001 | 0 de 15 |
| LA3050 | 0 de 5 |
| Falsos positivos | 0 |
| Duplicados | 0 |
| Llegadas con el `announcementId` correcto | 30 de 30 |
| Ventana de observación extra | 12 s sin entregas tardías |
| Latencia mínima / p50 / p95 / máxima | 72 / 73 / 78 / 79 ms |

Frase que sostiene este resultado: **con 50 clientes conectados, EcoVisual interpretó el anuncio una sola vez y lo entregó solo a los 30 destinatarios correspondientes.**

Sobre los números: "50 clientes" son las personas registradas y conectadas para la prueba; las "conexiones observadas" son las que el servidor cuenta en `/api/online`, que es lo que ve el panel. En el escenario B coinciden (50 y 50). En el A aparece 51 porque Rosa, del escenario de demo, seguía conectada en ese establecimiento.

Los dos archivos quedan en `bench/`: `results-...json` (escenario A) y `results-mixto-...json` (escenario B), con el motor de IA, los intentos e inferencias y los percentiles de cada corrida.

Cada corrida deja su archivo en `bench/results-<fecha>.json` con el motor de IA usado, los intentos e inferencias, y los percentiles. La latencia se mide desde el pedido de validación del operador hasta que el mensaje llega a cada conexión, e incluye el viaje HTTP de esa validación.

## Qué está medido en EC2 y qué en serverless

| Pieza | Dónde se probó |
| --- | --- |
| WebSocket, entrega selectiva y benchmark de latencia | **EC2** (`server.js`), con 50 clientes reales |
| Bedrock, S3, Transcribe, SNS, CloudWatch, DynamoDB | **EC2**, con rol de instancia y llamadas reales a AWS |
| `/register`, `/announce`, `/validate`, `/confirm`, `/respond`, `/receipt`, `/metrics` | **Lambda** (`ecovisual-core`), por API contra AWS |
| WebSocket gestionado (API Gateway + DynamoDB de conexiones) | **Serverless**: creado y desplegado; la entrega medida con clientes reales se hizo en EC2 |

## Kiro

El repo tiene la especificación del proyecto escrita en Kiro, en `.kiro/specs/ecovisual-aws/` (`requirements.md`, `design.md`, `tasks.md`), y la app de Kiro Agent conectada solo a este repositorio.

## Prueba de audio completa

Se generó una vez el audio del anuncio con Amazon Polly (voz Lupe, español latinoamericano; 132 caracteres, USD 0,0005). Polly **no** es parte de la arquitectura: solo se usó para tener el audio de prueba, igual que se usaría una grabación del aeropuerto.

Cadena real, con la instancia de EC2:

| Paso | Resultado |
| --- | --- |
| Audio → S3 | `anuncios/1797212162113.wav` |
| Transcribe | "Atención, pasajeros del vuelo L 2045 con destino a Cuzco. Su puerta de embarque ha cambiado de la puerta 12 a la puerta 18." |
| Nova Lite | tipo `vuelo`, puerta 12 → 18, destino Cuzco, referencia oída "L 2045", 1 intento / 1 inferencia, 883 ms |
| Validación del operador | corrige la referencia a `LA2045` y valida |
| Entrega | consulta por índice `REF#aero-jorge-chavez#LA2045` (82 leídos), 81 destinatarios posibles, 1 conectado recibió |
| Historial | `s3://ecovisual-1797203273606/historial/baa46e62-….json` |

El detalle importa: Transcribe oyó "L 2045" y no "LA2045", así que sin la corrección del operador el anuncio no habría llegado a nadie. Es exactamente el caso que justifica el paso de validación humana.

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
