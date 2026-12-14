# Tareas · EcoVisual en AWS

## Hecho
- [x] Bedrock Nova Lite con la API Converse y firma correcta del modelo con dos puntos
- [x] S3: audio e historial por anuncio
- [x] SNS: publicación con MessageId
- [x] Transcribe: protocolo JSON con x-amz-target, idioma es-US, lectura del transcript firmado
- [x] Entrega selectiva: Rosa recibe, Julio no
- [x] Validación del operador antes de publicar
- [x] QR por establecimiento
- [x] Contador real de llamadas a Bedrock y de entregas
- [x] Pie que dice el motor real (Bedrock o reglas locales)
- [x] Lambda + API Gateway HTTP y WebSocket + cinco tablas DynamoDB desplegadas
- [x] CloudFront con HTTPS sobre el sitio de S3

## Pendiente
- [ ] Índice DynamoDB por vuelo y consulta paginada (R6)
- [ ] Ciclo completo de ayuda: solicitud, operador ve, acepta, responde, cierre con evidencia (R4)
- [ ] Historial visible en la pantalla del pasajero (R3.2)
- [ ] Panel de seguimiento con conectados y solicitudes abiertas (R4.1)
- [ ] Prueba de punta a punta del stack serverless con capturas
- [ ] Documentar en el README el diagrama de servicios y las URLs
