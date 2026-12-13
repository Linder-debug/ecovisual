# Guion del video de presentación — EcoVisual

Reglas del reglamento: **un solo video por equipo**, **5 minutos como máximo** (pasarse descalifica), y debe mostrar objetivos de la solución, componentes principales, demo funcional y **cómo se usaron los servicios de AWS**. Se entrega como enlace no listado de YouTube o enlace externo.

Objetivo real: **4:35 de video**. Deja 25 segundos de margen.

## Antes de grabar

- Demo ensayada con las dos vistas en pantalla, sin pasos de más.
- Cerrar pestañas y notificaciones; subir el zoom del navegador para que el texto se lea.
- Grabar con el audio del micrófono del establecimiento si se va a mostrar el flujo de voz.
- Si se usa el avatar de HeyGen con su voz, que el avatar haga la presentación y la demo vaya grabada aparte: el reglamento exige demo funcional, no solo presentación.

## Guion

| Tiempo | Bloque | Qué se dice / qué se ve |
| --- | --- | --- |
| 0:00–0:20 | Gancho | "En un aeropuerto, un anuncio de cambio de puerta es solo sonido. Si no lo oyes, pierdes el vuelo." Sin presentación personal larga. |
| 0:20–0:50 | Objetivo | Qué es EcoVisual: cada persona registra su vuelo o su cita y solo le llega el anuncio que le toca, con la acción concreta. |
| 0:50–1:25 | Problema y a quién sirve | Quién queda fuera hoy (personas sordas), por qué subtitular todo no resuelve, y el tamaño del problema: en un terminal se emiten decenas de anuncios por hora y solo uno importa. |
| 1:25–2:05 | Componentes principales | Recorrido por las cuatro piezas con el diagrama en pantalla: cabina que emite, clasificador que entiende, filtro de relevancia, aviso al afectado. Mencionar que el filtro es la diferencia. |
| 2:05–3:35 | Demo funcional | Pantalla real: la cabina emite "el vuelo LA2045 cambia de puerta 12 a puerta 18". El teléfono de Rosa (LA2045) vibra y muestra "CAMBIO DE PUERTA · LA2045 · 12 → 18 · Cusco". Mostrar que Julio (LA2001) no recibe nada. Repetir con un segundo tipo de anuncio: un llamado por nombre o una cita. |
| 3:35–4:15 | Cómo usa AWS | Un servicio por bloque, corto: Transcribe convierte el audio en texto; Bedrock entiende el anuncio y decide a quién afecta; S3 guarda el audio y el historial; SNS avisa aunque la pestaña esté cerrada. Mostrar el archivo de cada uno o la consola. |
| 4:15–4:35 | Cierre | Impacto: la misma persona puede moverse sola, sin depender de que alguien le avise. Enlace del repo y de la demo en pantalla. |

## Checklist de grabación

- [ ] Cronometrado una vez en voz alta; si pasa de 4:35, se corta texto, no se acelera la voz.
- [ ] La demo muestra las dos vistas en el mismo cuadro: el anuncio y el aviso que llega.
- [ ] Se ve que el otro usuario NO recibe nada. Es el punto que hace distinto al proyecto.
- [ ] El bloque de AWS nombra los cuatro servicios y muestra dónde están en el código.
- [ ] Audio limpio; sin música que tape la voz.
- [ ] Video subido a YouTube como **no listado**, enlace probado en ventana privada.
- [ ] Un solo video por equipo.
