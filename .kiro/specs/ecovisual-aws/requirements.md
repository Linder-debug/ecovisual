# Requisitos · EcoVisual en AWS

## Contexto
EcoVisual avisa solo a la persona afectada por un anuncio hablado en un lugar público
(aeropuerto, clínica, banco). El anuncio se interpreta una vez y se distribuye a quien
corresponde. El operador valida antes de que salga.

## R1 · Acceso del pasajero por QR
- R1.1 Cada establecimiento tiene un identificador estable y un QR que abre la pantalla del
  pasajero ya unida a ese lugar.
- R1.2 El pasajero registra nombre, tipo (vuelo, cita, trámite, nombre), referencia e idioma.
- R1.3 El registro se guarda en DynamoDB por establecimiento.

## R2 · Panel del operador
- R2.1 Graba o escribe el anuncio.
- R2.2 El audio va a S3 y se transcribe con Amazon Transcribe.
- R2.3 Bedrock interpreta el texto y devuelve tipo, referencia, resumen y acción.
- R2.4 El operador revisa, corrige y valida; sin validación no se entrega nada.
- R2.5 Al validar, se publica a los pasajeros que correspondan.

## R3 · Panel del pasajero
- R3.1 Recibe la alerta con resumen y acción, en su idioma.
- R3.2 Ve su historial de avisos.
- R3.3 Confirma que entendió o solicita ayuda.
- R3.4 La confirmación queda registrada con hora.

## R4 · Seguimiento del operador
- R4.1 Ve conectados, entregas, confirmaciones y solicitudes de ayuda.
- R4.2 Ve la solicitud de ayuda y puede aceptarla, responder y cerrarla.
- R4.3 El cierre queda con evidencia: quién, cuándo, qué respondió.

## R5 · Medición defendible
- R5.1 Se cuenta cada llamada real a Bedrock.
- R5.2 Se cuenta a cuántos pasajeros se entregó cada anuncio.
- R5.3 La pantalla muestra "N llamadas a Bedrock · M entregas" con datos medidos.

## R6 · Entrega selectiva por vuelo
- R6.1 La consulta de pasajeros se hace por la clave del vuelo/referencia, no filtrando
  todos los del establecimiento.
- R6.2 La consulta es paginada y no depende del tamaño del establecimiento.

## R7 · Operación
- R7.1 Frontend servido por HTTPS (CloudFront sobre S3).
- R7.2 Métricas en CloudWatch: anuncios, entregas, interpretaciones, latencia.
- R7.3 Registro estructurado por anuncio en CloudWatch Logs.
- R7.4 Si Bedrock falla, la respuesta lo dice y el pie de la página también.
