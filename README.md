# DeepPlayer

Reproductor web con videos de YouTube sin anuncios, música, biblioteca (historial y listas) y favoritos.
Es una página estática (HTML/CSS/JS, sin build). El servidor propio `server.py` es opcional y solo sirve en tu equipo.

## Probar en local (con servidor propio)

Requisitos: `yt-dlp` (ejecutable oficial) y Deno (o Node 20+).

```bash
python3 server.py
```

Abre `http://localhost:8000`. `server.py` sirve la web y hace de puente con YouTube usando tu conexión. Solo escucha en `127.0.0.1`.

## Publicar en GitHub y Render

```bash
git init && git branch -M main
git add . && git commit -m "DeepPlayer"
git remote add origin https://github.com/TU_USUARIO/deepplayer.git
git push -u origin main
```

En Render: **New + → Static Site** → elige el repo → Build Command vacío → Publish Directory `.` (o usa `render.yaml`).
El nombre del servicio define la URL (`https://NOMBRE.onrender.com`).

## Google Sites

Insertar → Incorporar → Por URL → pega la URL de Render.
El botón **Abrir en página completa** abre DeepPlayer en una pestaña `about:blank` (un iframe con la URL pública). No funciona desde `localhost` ni desde una IP, por diseño.

## Qué esperar de los videos

- Con `server.py` corriendo en el mismo equipo, los videos pasan por tu conexión y funcionan mejor.
- La versión publicada en Render no tiene `server.py`: usa Piped e Invidious públicos, que YouTube bloquea a menudo.
- Para que la versión publicada use tu equipo hace falta exponer `server.py` con un túnel https y pegar esa URL en **Perfil → Servidor de video**. Todo el tráfico de video pasaría por tu conexión.
- Saltarse los anuncios va contra los términos de servicio de YouTube.

## Novedades (v2)
- **Canales**: busca un youtuber (o `@usuario`) y mira su página: videos, **Shorts** y directos, sin cuenta ni seguir a nadie. En cada tarjeta, el nombre del canal es un enlace.
- **Visor de Shorts**: pantalla vertical; flechas ↑/↓ (o `j`/`k`), rueda o deslizar para cambiar; `m` silencia; `Esc` cierra.
- **Enlace directo a un canal**: `https://TU-SITIO/#c/@usuario`.
- Nuevo diseño: barra lateral (barra inferior en móvil), tarjetas más limpias y carga con esqueletos.
- Con el servidor propio los canales usan yt-dlp; sin él se intenta con Invidious (puede fallar).
