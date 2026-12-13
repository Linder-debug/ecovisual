# Arquitectura — EcoVisual

## Diagrama

```
[Operador] --voz/texto--> [Cabina web]
                              |
                              v
                     [API Node (server.js)]
                        |            |
            audio -> [S3]      texto ya listo
                        |            |
                 [Transcribe]        |
                        \            /
                         v          v
                     [Bedrock: entiende el anuncio]
                              |
                     [Filtro de relevancia]
                     (cada usuario registró su vuelo/cita)
                              |
                +-------------+-------------+
                |                           |
        [Aviso en vivo (SSE)]        [SNS: aviso al ausente]
                |
        [Teléfono del afectado]
```

## Servicios de AWS y por qué cada uno

- **Transcribe**: el anuncio nace como voz. Transcribir con AWS evita depender del reconocimiento del navegador, que en un aeropuerto con ruido falla y que no existe en todos los teléfonos.
- **Bedrock**: entender un anuncio no es buscar palabras. Hay que distinguir "el vuelo LA2045 cambia de puerta 12 a 18" de "el vuelo LA2045 inicia embarque", y decidir a quién afecta. Un modelo de lenguaje lo resuelve sin entrenar nada propio.
- **S3**: guardar el audio original y el historial permite auditar qué se anunció y volver a procesarlo si el clasificador mejora.
- **SNS**: el aviso tiene que llegar aunque el usuario no tenga la app abierta. Es el canal para el que ya salió de la sala de espera.

## Decisiones

- **Sin SDK de AWS.** La firma SigV4 está escrita a mano en `aws/sigv4.js`. El repo corre con Node puro, sin `npm install`, lo que hace el despliegue trivial y deja el código de AWS visible para el jurado.
- **Dos cerebros.** `aws/provider.js` usa Bedrock si hay credenciales y reglas locales si no. Así la demo nunca se cae por una credencial vencida, y el campo `confidence` deja claro qué respondió.
- **El filtro es el producto.** La transcripción y la clasificación son medios; lo que hace distinto a EcoVisual es decidir a quién le importa cada anuncio y no mandarle nada al resto.

## Costos y límites

Con el plan gratuito de AWS (hasta USD 200 en créditos) el uso del hackatón entra de sobra: Transcribe por minuto de audio, Bedrock por token, S3 por almacenamiento y SNS por notificación. Nada de esto corre 24/7: solo cuando se emite un anuncio.
