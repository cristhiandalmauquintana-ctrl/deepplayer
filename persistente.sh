#!/bin/sh
# DeepPlayer: servidor persistente (arranca al encender, se reinicia solo y publica su URL nueva)
set -e
GH=cristhiandalmauquintana-ctrl
ME=$(id -un); H=$HOME
REPO="$H/Descargas/repo"
[ -d "$REPO/.git" ] || { echo "No encuentro $REPO"; exit 1; }
CF=$(command -v cloudflared) || { echo "Falta cloudflared (sudo pacman -S cloudflared)"; exit 1; }
sudo -v

# 1) token de GitHub (solo se pide una vez)
if [ ! -s /etc/deepplayer.token ]; then
  printf "Pega tu token de GitHub (no se ve al escribir) y Enter: "
  stty -echo; read T; stty echo; echo
  printf '%s\n' "$T" | sudo tee /etc/deepplayer.token >/dev/null
  sudo chmod 600 /etc/deepplayer.token
fi
TOKEN=$(sudo cat /etc/deepplayer.token)

# 2) clave fija del servidor
if [ ! -s "$H/.deepplayer.env" ]; then
  (umask 077; echo "KEY=$(python3 -c 'import secrets;print(secrets.token_hex(12))')" > "$H/.deepplayer.env")
fi

# 3) la página lee la URL del servidor desde GitHub
cd "$REPO"
git pull -q --rebase --autostash origin main || true
cat > /tmp/pagina.py <<'EOF_PY'
import re
p='js/api.js'; s=open(p).read()
if 'remoteReady' in s: print('pagina ya parcheada'); raise SystemExit
NEW = """  const isRender = location.hostname.endsWith('.onrender.com');
  let remoteBase = '', remoteAt = 0;
  // En Render la dirección del servidor se lee de server.json (rama "url"), que el servidor mantiene al día solo.
  const loadRemote = () => {
    remoteAt = Date.now();
    return fetch('https://raw.githubusercontent.com/cristhiandalmauquintana-ctrl/deepplayer/url/server.json?t=' + Math.floor(Date.now() / 60000), { cache: 'no-store' })
      .then(r => r.json())
      .then(j => { if (/^https:\\/\\/[a-z0-9.-]+\\/\\w+$/i.test((j && j.url) || '')) remoteBase = j.url; })
      .catch(() => {});
  };
  const remoteReady = isRender ? loadRemote() : Promise.resolve();
  const localBase = () => remoteBase || trim(Store.get('local', ''));
"""
s,n=re.subn(r"  const localBase = .*\n", lambda m: NEW, s, count=1)
assert n==1
a="""    if (Date.now() - aliveAt < 10000) return aliveVal;
    aliveAt = Date.now();
    aliveVal = await fetch(localBase() + '/api/ping', { signal: AbortSignal.timeout(7000) }).then(r => r.ok).catch(() => false);
    return aliveVal;"""
b="""    if (Date.now() - aliveAt < 10000) return aliveVal;
    aliveAt = Date.now();
    await remoteReady;
    const ping = () => fetch(localBase() + '/api/ping', { signal: AbortSignal.timeout(7000) }).then(r => r.ok).catch(() => false);
    aliveVal = await ping();
    if (!aliveVal && isRender && Date.now() - remoteAt > 60000) { await loadRemote(); aliveVal = await ping(); }
    return aliveVal;"""
assert s.count(a)==1; s=s.replace(a,b)
open(p,'w').write(s); print('pagina parcheada')
EOF_PY
python3 /tmp/pagina.py
git add -A
git commit -qm "URL del servidor automatica" || true
git push -q "https://$GH:$TOKEN@github.com/$GH/deepplayer.git" HEAD:main

# 4) programa que publica la URL y vigila el túnel
sudo tee /usr/local/bin/deepplayer-url.sh >/dev/null <<'EOF_PUB'
#!/bin/sh
. @ENV@
GH=@GH@
T=$(cat /etc/deepplayer.token)
D=/var/lib/deepplayer-url
mkdir -p "$D"; cd "$D"
[ -d .git ] || git init -q -b url
LAST=""; FAILS=0
while true; do
  URL=$(journalctl -u tunel --no-pager -o cat -n 300 | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1)
  if [ -n "$URL" ]; then
    FULL="$URL/$KEY"
    if curl -sf -m 15 "$FULL/api/ping" >/dev/null; then
      FAILS=0
      if [ "$FULL" != "$LAST" ]; then
        printf '{"url":"%s"}\n' "$FULL" > server.json
        git add server.json
        git -c user.name=deepplayer -c user.email=deepplayer@localhost commit -qm "url $(date +%s)" || true
        if git push -q -f "https://$GH:$T@github.com/$GH/deepplayer.git" url; then LAST="$FULL"; echo "publicado $URL"; else echo "fallo el push (revisa el token)"; fi
      fi
    else
      FAILS=$((FAILS+1)); echo "ping falla ($FAILS)"
      if [ "$FAILS" -ge 3 ]; then systemctl restart tunel; FAILS=0; sleep 20; fi
    fi
  fi
  sleep 30
done
EOF_PUB
sudo sed -i "s#@ENV@#$H/.deepplayer.env#; s#@GH@#$GH#" /usr/local/bin/deepplayer-url.sh
sudo chmod 755 /usr/local/bin/deepplayer-url.sh

# 5) servicios (arrancan al encender y se reinician si fallan)
sudo systemctl stop deepplayer tunel 2>/dev/null || true
sudo tee /etc/systemd/system/deepplayer.service >/dev/null <<EOF
[Unit]
Description=DeepPlayer servidor
After=network-online.target
Wants=network-online.target
[Service]
User=$ME
WorkingDirectory=$REPO
EnvironmentFile=$H/.deepplayer.env
ExecStart=/usr/bin/systemd-inhibit --what=sleep:idle:handle-lid-switch --who=DeepPlayer --why=servidor /usr/bin/python3 server.py
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
EOF
sudo tee /etc/systemd/system/tunel.service >/dev/null <<EOF
[Unit]
Description=DeepPlayer tunel Cloudflare
After=deepplayer.service network-online.target
Wants=network-online.target
[Service]
User=$ME
ExecStart=$CF tunnel --no-autoupdate --url http://127.0.0.1:8000
Restart=always
RestartSec=5
[Install]
WantedBy=multi-user.target
EOF
sudo tee /etc/systemd/system/deepplayer-url.service >/dev/null <<EOF
[Unit]
Description=DeepPlayer publica la URL del tunel
After=tunel.service
[Service]
ExecStart=/usr/local/bin/deepplayer-url.sh
Restart=always
RestartSec=10
[Install]
WantedBy=multi-user.target
EOF

# 6) que no se suspenda
sudo systemctl mask sleep.target suspend.target hibernate.target hybrid-sleep.target
sudo mkdir -p /etc/systemd/logind.conf.d
printf '[Login]\nHandleLidSwitch=ignore\nHandleLidSwitchExternalPower=ignore\nIdleAction=ignore\n' | sudo tee /etc/systemd/logind.conf.d/tapa.conf >/dev/null

sudo systemctl daemon-reload
sudo systemctl enable --now deepplayer tunel deepplayer-url
echo
echo "Esperando a que el tunel se publique (45 s)..."
sleep 45
systemctl is-active deepplayer tunel deepplayer-url
sudo journalctl -u deepplayer-url --no-pager -n 5 -o cat
echo "Listo. Reinicia la compu para probar que arranca sola: sudo reboot"
