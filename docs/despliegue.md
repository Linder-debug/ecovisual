# Despliegue del demo en línea

El reglamento pide un enlace de demo funcionando. Esto es un servidor Node con aviso en vivo (SSE), así que necesita un proceso que quede corriendo: no entra en hosting estático ni en funciones serverless.

## Ruta principal: AWS

Suma al 35% de uso de AWS y es lo que el jurado espera ver.

### Opción A — App Runner (la más corta)

1. Subir el repo a GitHub (público).
2. En la consola de AWS: App Runner → Create service → Source: repositorio de GitHub → rama principal.
3. Deployment: Automatic. Build: `Dockerfile` (ya está en el repo) o runtime Node 22 con `node server.js`.
4. Puerto: **3000**.
5. Variables de entorno: `AWS_REGION`, `AWS_S3_BUCKET`, `BEDROCK_MODEL_ID`, `SNS_TOPIC_ARN`. Las credenciales **no** se ponen a mano: se le da al servicio un rol de instancia con permisos sobre S3, Bedrock, Transcribe y SNS. Es lo correcto y además se ve bien en la arquitectura.
6. Al terminar, App Runner da la URL pública. Esa va al README y al formulario de entrega.

### Opción B — EC2 (si App Runner tarda)

1. Instancia `t4g.small` (o `t3.micro`), Amazon Linux 2023, con rol de instancia para S3/Bedrock/Transcribe/SNS.
2. Instalar Node 22, clonar el repo, correr con `nohup node server.js &` o systemd.
3. Abrir el puerto 3000 en el security group (o poner Nginx delante en el 80).
4. La URL pública es `http://<ip>:3000`.

## Respaldo: Render

Solo si la cuenta de AWS no está lista a tiempo. El archivo `render.yaml` ya está en el repo.

1. Render → New → Blueprint → elegir el repo.
2. Completar las variables de entorno cuando lo pida.
3. Plan free. La primera carga puede tardar por el arranque en frío; para el video conviene abrir la URL antes de grabar.

## Después de desplegar

- [ ] Abrir la URL en ventana privada y confirmar que carga la demo.
- [ ] Emitir un anuncio y ver que solo llega al usuario del vuelo.
- [ ] Pegar la URL en el README (`{{DEMO_URL}}`) y en el formulario de entrega.
- [ ] Borrar los recursos al terminar, para no dejar nada consumiendo créditos.
