# Diseño · EcoVisual en AWS

## Servicios y por qué
| Servicio | Función | Evidencia que deja |
| --- | --- | --- |
| API Gateway (HTTP) | entrada del panel y del pasajero | rutas, códigos, latencia |
| API Gateway (WebSocket) | empuje de avisos y respuestas | conexiones por pasajero y por operador |
| Lambda ecovisual-core | interpreta, valida, entrega | logs estructurados por anuncio |
| Amazon Transcribe | audio a texto | job por anuncio |
| Amazon Bedrock (Nova Lite) | interpretación única | contador de llamadas |
| DynamoDB | usuarios, anuncios, confirmaciones, conexiones | items por vuelo y por establecimiento |
| S3 | audio y historial | objeto por anuncio |
| SNS | aviso al que no está mirando | MessageId |
| CloudWatch | métricas y logs | series por establecimiento |
| CloudFront | HTTPS del frontend | distribución |
| Translate | idioma del pasajero | una llamada por idioma |

## Flujo
1. Micrófono -> 2. Transcribe -> 3. Bedrock -> 4. Validación del operador ->
5. Lambda -> 6. DynamoDB -> 7. Distribución -> 8. Pasajeros -> 9. Confirmación o ayuda ->
10. Panel del operador (y cierre de la solicitud).

## Modelo de datos (DynamoDB)
- ecovisual_usuarios: pk = EST#<establecimiento>, sk = USER#<tipo>:<ref>:<nombre>.
  Para consultar por vuelo se agrega un índice con pk = REF#<establecimiento>#<ref>.
- ecovisual_anuncios: pk = EST#<est>, sk = ANN#<ts>#<id>.
- ecovisual_confirmaciones: pk = EST#<est>, sk = CONF#<ts>#<id>.
- ecovisual_conexiones: pk = USER#<clave> o OP#<est>, sk = CONN#<connectionId>.
- ecovisual_establecimientos: pk = EST, sk = <id>.

## Decisiones
- Una sola interpretación por anuncio; la traducción se hace una vez por idioma.
- El operador valida antes de publicar: sin validación no hay entrega.
- El contador que se muestra es el del código, no una afirmación.
- Si Bedrock falla, se responde con reglas locales y se dice en pantalla y en el pie.
