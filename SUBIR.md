# Subir el repo (lo hace él o main, no el agente)

Nombre del repositorio: **ecovisual**

## Opción 1 — desde GitHub web

1. github.com → New repository → nombre `ecovisual` → **Public** → sin README, sin .gitignore, sin licencia (ya vienen en el paquete).
2. Subir los archivos del zip, o seguir la opción 2.

## Opción 2 — desde la terminal

```bash
unzip ecovisual.zip -d ecovisual
cd ecovisual
git init
git add -A
git commit -m "EcoVisual: anuncios filtrados por relevancia para personas sordas"
git branch -M main
git remote add origin https://github.com/Linder-debug/ecovisual.git
git push -u origin main
```

## Antes de subir, verificar

- [ ] El repo queda **público** (el reglamento lo exige).
- [ ] No hay archivo `.env` ni credenciales. El `.gitignore` ya los excluye.
- [ ] El README no tiene datos personales más allá del nombre del autor.
- [ ] Después de subir, abrir el repo en ventana privada para confirmar que se ve sin sesión.

## Después de subir

- [ ] Pegar la URL del repo en el formulario de entrega.
- [ ] Completar en el README los dos marcadores que faltan: `{{DEMO_URL}}` y `{{VIDEO_URL}}`.
