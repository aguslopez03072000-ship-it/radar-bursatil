#!/usr/bin/env bash
# Pasa la memoria de los radares de Upstash a este servidor, para no depender de su tope mensual de operaciones.
# Uso (después de instalar.sh): sudo bash /opt/radar/servidor/memoria.sh
# Si algo falla antes del final, los radares vuelven a arrancar con Upstash, sin cambios. Ver servidor/README.md.
set -euo pipefail
CONF=/etc/radar
LOCAL="http://127.0.0.1:8079"
[ "$(id -u)" = 0 ] || { echo "Corré esto con sudo."; exit 1; }
[ -f "$CONF/bursatil.env" ] && [ -f "$CONF/tokens.env" ] || { echo "Primero hay que correr instalar.sh."; exit 1; }
valor() { sed -n "s/^$2=\"\(.*\)\"\$/\1/p" "$1" | head -n1; }
if [ "$(valor "$CONF/tokens.env" KV_REST_API_URL)" = "$LOCAL" ] || [ "$(valor "$CONF/bursatil.env" KV_REST_API_URL)" = "$LOCAL" ]; then echo "La memoria ya está en este servidor: no hay nada que hacer."; exit 0; fi
URL="$(valor "$CONF/tokens.env" KV_REST_API_URL)"; TOK="$(valor "$CONF/tokens.env" KV_REST_API_TOKEN)"
[ "$URL" = "$(valor "$CONF/bursatil.env" KV_REST_API_URL)" ] || { echo "Los dos radares usan bases distintas: avisale a Claude antes de seguir."; exit 1; }

echo "== Programa de memoria =="
export DEBIAN_FRONTEND=noninteractive
apt-get update -q; apt-get install -y -q redis-server
R=/etc/redis/redis.conf
poner() { sed -i "/^$1 /d" "$R"; echo "$1 $2" >> "$R"; }
poner bind "127.0.0.1"; poner protected-mode yes; poner appendonly yes; poner maxmemory 200mb; poner maxmemory-policy noeviction
systemctl enable -q redis-server; systemctl restart redis-server
for _ in $(seq 20); do redis-cli ping >/dev/null 2>&1 && break; sleep 0.5; done
redis-cli ping >/dev/null

MTOK="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
( umask 077; printf 'MEMORIA_TOKEN="%s"\nUPSTASH_URL="%s"\nUPSTASH_TOKEN="%s"\n' "$MTOK" "$URL" "$TOK" > "$CONF/memoria.env" )

cat > /etc/systemd/system/radar-memoria.service <<'U'
[Unit]
Description=Memoria local de los radares
After=redis-server.service
Requires=redis-server.service

[Service]
User=radar
EnvironmentFile=/etc/radar/memoria.env
ExecStart=/usr/bin/node --max-old-space-size=128 /opt/radar/servidor/memoria.js servir
Restart=always
RestartSec=2
MemoryMax=200M
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
ProtectSystem=strict

[Install]
WantedBy=multi-user.target
U
install -d /etc/systemd/system/radar@.service.d
cat > /etc/systemd/system/radar@.service.d/memoria.conf <<'U'
[Unit]
After=radar-memoria.service
Wants=radar-memoria.service
U
cat > /etc/systemd/system/radar-respaldo.service <<'U'
[Unit]
Description=Respaldo diario de la memoria de los radares en Upstash

[Service]
Type=oneshot
User=radar
EnvironmentFile=/etc/radar/memoria.env
ExecStart=/usr/bin/node /opt/radar/servidor/memoria.js respaldo
U
cat > /etc/systemd/system/radar-respaldo.timer <<'U'
[Unit]
Description=Respaldo diario de la memoria de los radares

[Timer]
OnCalendar=*-*-* 08:10:00 UTC
Persistent=true

[Install]
WantedBy=timers.target
U
systemctl daemon-reload

echo "== Copia de los datos (los radares frenan un momento) =="
HECHO=no
volver() {
  if [ "$HECHO" = no ]; then
    for s in bursatil tokens; do if [ -f "$CONF/$s.env.upstash" ]; then mv "$CONF/$s.env.upstash" "$CONF/$s.env"; fi; done
    systemctl start radar@bursatil radar@tokens || true
    echo "No se pudo completar: los radares siguen con Upstash, como antes. Copiale este mensaje a Claude."
  fi
}
trap volver EXIT
systemctl stop radar@bursatil radar@tokens
# Si quedó algo de un intento anterior que falló, se descarta: los datos buenos siguen en Upstash.
redis-cli flushall >/dev/null
con() { ( set -a; . "$CONF/memoria.env"; set +a; node /opt/radar/servidor/memoria.js "$1" ); }
con importar
systemctl enable -q radar-memoria; systemctl restart radar-memoria; sleep 2
PRUEBA="$(curl -fsS -m 10 -H "Authorization: Bearer $MTOK" -d '["PING"]' "$LOCAL")"
[[ "$PRUEBA" == *PONG* ]]
for s in bursatil tokens; do
  cp -p "$CONF/$s.env" "$CONF/$s.env.upstash"
  sed -i "s|^KV_REST_API_URL=.*|KV_REST_API_URL=\"$LOCAL\"|; s|^KV_REST_API_TOKEN=.*|KV_REST_API_TOKEN=\"$MTOK\"|" "$CONF/$s.env"
done
systemctl start radar@bursatil radar@tokens
sleep 4
systemctl is-active -q radar@bursatil && systemctl is-active -q radar@tokens
HECHO=si
rm -f "$CONF/bursatil.env.upstash" "$CONF/tokens.env.upstash"

echo "== Respaldo =="
con respaldo || echo "El primer respaldo falló; se reintenta solo cada día."
systemctl enable -q --now radar-respaldo.timer
echo
echo "Listo: la memoria de los radares está en este servidor, sin tope de operaciones."
echo "Claves guardadas: $(redis-cli dbsize)"
