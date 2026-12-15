#!/bin/bash
# Instala DeepProxy como servicio, con su propio túnel. No toca DeepPlayer.
set -e
D="$(cd "$(dirname "$0")" && pwd)"
command -v node >/dev/null && command -v npm >/dev/null || sudo pacman -S --needed nodejs npm
CF="$(command -v cloudflared)" || { echo "Falta cloudflared"; exit 1; }
cd "$D" && npm install --omit=dev
if [ ! -f ~/.deepproxy.env ]; then
  P="$(tr -dc 'a-z' </dev/urandom | head -c 9)"
  (umask 077; echo "PROXY_PASS=$P" > ~/.deepproxy.env)
fi
sudo tee /etc/systemd/system/deepproxy.service >/dev/null <<UNIT
[Unit]
After=network-online.target
[Service]
User=$(id -un)
WorkingDirectory=$D
EnvironmentFile=$HOME/.deepproxy.env
ExecStart=$(command -v node) server.mjs
Restart=always
[Install]
WantedBy=multi-user.target
UNIT
sudo tee /etc/systemd/system/deepproxy-tunel.service >/dev/null <<UNIT
[Unit]
After=deepproxy.service network-online.target
[Service]
ExecStart=$CF tunnel --no-autoupdate --url http://127.0.0.1:8090
Restart=always
[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now deepproxy deepproxy-tunel
sleep 10
systemctl is-active deepproxy deepproxy-tunel
echo "Contraseña: $(cut -d= -f2 ~/.deepproxy.env)"
echo "Enlace: $(sudo journalctl -u deepproxy-tunel --no-pager -o cat | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1)"
