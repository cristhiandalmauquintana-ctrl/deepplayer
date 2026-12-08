#!/bin/sh
# Arranca el servidor y lo publica por https con Tailscale Funnel
cd "$(dirname "$0")"
F="$HOME/.deepplayer_key"
[ -s "$F" ] || (umask 077; python3 -c 'import secrets;print(secrets.token_urlsafe(18))' > "$F")
export KEY="$(cat "$F")"
tailscale funnel --bg 8000 || exit 1
tailscale funnel status
echo "En Perfil > Servidor de video pega:  https://TU-NOMBRE.ts.net/$KEY"
exec python3 server.py
