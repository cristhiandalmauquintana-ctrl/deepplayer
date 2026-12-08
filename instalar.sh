#!/bin/sh
# Ejecutar una vez como root en DeepSystemOS (Alpine, con el repo "community" activado)
set -e
apk update
apk add python3 yt-dlp nodejs tailscale
rc-update add tailscale default
rc-service tailscale start
tailscale up
echo "Listo. Ahora ejecuta: sh iniciar.sh"
