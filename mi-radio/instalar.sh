#!/bin/bash
# Uso en un VPS Ubuntu 24: sudo bash instalar.sh radio.tudominio.com
set -e
DOM="$1"; [ -n "$DOM" ] || { echo "Falta el dominio"; exit 1; }
apt-get update && apt-get install -y nodejs ffmpeg caddy
id radio >/dev/null 2>&1 || useradd -r -s /usr/sbin/nologin radio
mkdir -p /opt/radio /var/backups/radio
cp -r server.js sala.js public /opt/radio/
for d in musica jingles grabaciones; do mkdir -p /opt/radio/$d; [ -d $d ] && cp -rn $d/. /opt/radio/$d/; done
[ -f /opt/radio/.env ] || printf 'DOMINIO=%s\nCLAVE_ADMIN=%s\nSUPABASE_URL=\nSUPABASE_KEY=\n' "$DOM" "$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')" > /opt/radio/.env
chown -R radio:radio /opt/radio; chmod 600 /opt/radio/.env
cat > /etc/systemd/system/radio.service <<FIN
[Unit]
After=network-online.target
[Service]
User=radio
WorkingDirectory=/opt/radio
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
FIN
printf '%s {\n reverse_proxy 127.0.0.1:3000 {\n  flush_interval -1\n }\n}\n' "$DOM" > /etc/caddy/Caddyfile
cat > /etc/cron.daily/radio-copia <<'FIN'
#!/bin/sh
cd /opt/radio && tar czf /var/backups/radio/radio-$(date +%F).tgz musica jingles grabaciones $(ls datos.json 2>/dev/null)
find /var/backups/radio -name '*.tgz' -mtime +7 -delete
FIN
chmod +x /etc/cron.daily/radio-copia
systemctl daemon-reload; systemctl enable --now radio; systemctl restart radio caddy
echo "Listo: https://$DOM/control  (usuario: cualquiera)"; grep CLAVE_ADMIN /opt/radio/.env
