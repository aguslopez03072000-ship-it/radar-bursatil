#!/usr/bin/env bash
# Instala los dos radares en un servidor propio con Ubuntu (pensado para la máquina gratuita de Oracle Cloud).
# Uso: curl -fsSL https://raw.githubusercontent.com/aguslopez03072000-ship-it/radar-bursatil/main/servidor/instalar.sh -o instalar.sh && sudo bash instalar.sh
# Se puede volver a correr: Enter en una clave deja la que ya estaba. Ver servidor/README.md.
set -euo pipefail

REPO="https://github.com/aguslopez03072000-ship-it/radar-bursatil"
DIR=/opt/radar
CONF=/etc/radar

[ "$(id -u)" = 0 ] || { echo "Corré el instalador con sudo."; exit 1; }
. /etc/os-release
[ "${ID:-}" = ubuntu ] || { echo "Este instalador es para Ubuntu."; exit 1; }
export DEBIAN_FRONTEND=noninteractive

echo "== Memoria de respaldo =="
if [ "$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)" -lt 2000 ] && [ -z "$(swapon --show)" ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== Programas =="
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg git debian-keyring debian-archive-keyring apt-transport-https
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource.gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/nodesource.gpg
  echo "deb [signed-by=/usr/share/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" > /etc/apt/sources.list.d/nodesource.list
  apt-get update -q; apt-get install -y -q nodejs
fi
if ! command -v caddy >/dev/null; then
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q; apt-get install -y -q caddy
fi

echo "== Código =="
id radar >/dev/null 2>&1 || useradd --system --home-dir "$DIR" --shell /usr/sbin/nologin radar
if [ ! -d "$DIR/.git" ]; then
  install -d -o radar -g radar "$DIR"
  runuser -u radar -- git clone -q --depth 1 --branch main "$REPO" "$DIR"
else
  runuser -u radar -- git -C "$DIR" fetch -q --depth 1 origin main
  runuser -u radar -- git -C "$DIR" reset -q --hard FETCH_HEAD
fi
# Lo que se instala a mano es el punto de partida de la prueba de código.
runuser -u radar -- git -C "$DIR" update-ref refs/radar/codigo-ok HEAD

echo "== Dirección =="
install -d -m 700 "$CONF"
if [ -n "${RADAR_DOMINIO:-}" ]; then BASE="$RADAR_DOMINIO"
elif [ -s "$CONF/dominio" ]; then BASE="$(cat "$CONF/dominio")"
else
  IP="$(curl -4 -fsS -m 15 https://api.ipify.org)"
  [[ "$IP" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || { echo "No pude averiguar la dirección pública."; exit 1; }
  BASE="${IP//./-}.sslip.io"
fi
[[ "$BASE" =~ ^[a-z0-9.-]+$ ]] || { echo "Dirección inválida: $BASE"; exit 1; }
echo "$BASE" > "$CONF/dominio"
H_BUR="bursatil.$BASE"; H_TOK="tokens.$BASE"

echo "== Claves =="
echo "Pegá cada clave y tocá Enter. No se ven al escribir. Enter sin nada: deja la que estaba (o la saltea)."
valor() { [ -f "$1" ] && sed -n "s/^$2=\"\(.*\)\"\$/\1/p" "$1" | head -n1 || true; }
pedir() { # archivo, variable, descripción, obligatoria (si/no)
  local viejo nuevo=""
  viejo="$(valor "$1" "$2")"
  while :; do
    read -r -s -p "  $2 ($3)$([ -n "$viejo" ] && echo ' [ya cargada]')$([ "$4" = no ] && echo ' [opcional]'): " nuevo < /dev/tty; echo > /dev/tty
    nuevo="${nuevo//[$'\r\t']/}"; nuevo="${nuevo#"${nuevo%%[! ]*}"}"; nuevo="${nuevo%"${nuevo##*[! ]}"}"
    if [[ "$nuevo" == *[\"\\]* ]]; then echo "  Esa clave tiene comillas o barras invertidas: copiala de nuevo, sin comillas."; continue; fi
    [ -n "$nuevo" ] || nuevo="$viejo"
    [ -n "$nuevo" ] || [ "$4" = no ] && break
    echo "  Esta clave hace falta."
  done
  [ -z "$nuevo" ] || printf '%s="%s"\n' "$2" "$nuevo" >> "$TMP"
}
armar() { # nombre, puerto, dirección; después lee las variables de la entrada 3
  local f="$CONF/$1.env" v d o
  TMP="$(mktemp "$CONF/.nuevo.XXXXXX")"
  printf 'PORT="%s"\nPUBLIC_HOST="%s"\n' "$2" "$3" > "$TMP"
  while IFS='|' read -r -u 3 v d o; do pedir "$f" "$v" "$d" "$o"; done
  # Las variables agregadas a mano y la clave interna se conservan.
  if [ -f "$f" ]; then
    while IFS= read -r v; do grep -q "^${v%%=*}=" "$TMP" || printf '%s\n' "$v" >> "$TMP"; done < <(grep -E '^[A-Z_]+=' "$f")
  fi
  chmod 600 "$TMP"; mv "$TMP" "$f"
}
echo; echo "Radar bursátil:"
armar bursatil 8081 "$H_BUR" 3<<'V'
TELEGRAM_TOKEN|bot del Radar bursátil|si
TELEGRAM_CHAT_ID|tu número de chat|si
KV_REST_API_URL|dirección de la base Upstash|si
KV_REST_API_TOKEN|clave de la base Upstash|si
RAPID_KEY|solo si la tenías en Vercel|no
BINGX_API_KEY|BingX, solo lectura|no
BINGX_API_SECRET|BingX, solo lectura|no
BINGX_DEMO_KEY|BingX demo, la clave que opera la cuenta demo|no
BINGX_DEMO_SECRET|BingX demo, su clave secreta|no
SEC_USER_AGENT|nombre y mail para la SEC|no
NTFY_TOPIC|solo si usabas ntfy|no
V
echo; echo "Radar de tokens:"
armar tokens 8082 "$H_TOK" 3<<'V'
TELEGRAM_TOKEN|bot del Radar de tokens, es otro|si
TELEGRAM_CHAT_ID|tu número de chat|si
KV_REST_API_URL|dirección de la base Upstash|si
KV_REST_API_TOKEN|clave de la base Upstash|si
SOLANATRACKER_KEY|Solana Tracker|no
V
# La clave de /api/scan la usa solo este servidor: se inventa una y se conserva.
grep -q '^SCAN_KEY=' "$CONF/tokens.env" || printf 'SCAN_KEY="%s"\n' "$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')" >> "$CONF/tokens.env"

echo "== Servicios =="
cat > /etc/systemd/system/radar@.service <<'U'
[Unit]
Description=Radar %i
After=network-online.target
Wants=network-online.target

[Service]
User=radar
WorkingDirectory=/opt/radar
EnvironmentFile=/etc/radar/%i.env
ExecStart=/usr/bin/node --max-old-space-size=256 /opt/radar/servidor/servidor.js %i
Restart=always
RestartSec=5
TimeoutStopSec=70
MemoryMax=450M
NoNewPrivileges=yes
PrivateTmp=yes
ProtectHome=yes
ProtectSystem=strict

[Install]
WantedBy=multi-user.target
U

# Cada minuto baja los cambios de GitHub (antes Vercel publicaba solo). Reinicia un radar solo si cambió su código.
# El código nuevo se prueba antes (servidor/revisar.js). Si falla, se sigue con el anterior y los datos se actualizan igual.
cat > /usr/local/bin/radar-actualizar <<'U'
#!/usr/bin/env bash
set -euo pipefail
cd /opt/radar
g() { runuser -u radar -- git "$@"; }
antes="$(g rev-parse HEAD)"
g fetch -q --depth 1 origin main
ahora="$(g rev-parse FETCH_HEAD)"
[ "$antes" != "$ahora" ] || exit 0
# Último commit cuyo código pasó la prueba: es el que está en uso.
bueno="$(g rev-parse -q --verify refs/radar/codigo-ok || echo "$antes")"
cambios="$(g diff --name-only "$bueno" "$ahora" -- api tokens/api servidor)"

if [ -n "$cambios" ] && [ -f servidor/revisar.js ]; then
  prueba="$(mktemp -d)"; trap 'rm -rf "$prueba"' EXIT
  chown radar "$prueba"
  g archive "$ahora" | runuser -u radar -- tar -x -C "$prueba"
  if ! falla="$(runuser -u radar -- timeout 150 node servidor/revisar.js "$prueba" 2>&1)"; then
    # Se actualiza todo menos el código: las órdenes y los datos no tienen que esperar.
    g update-ref refs/radar/codigo-ok "$bueno"
    g reset -q "$ahora"
    g checkout -q --no-overlay "$ahora" -- . ':(exclude)api' ':(exclude)tokens/api' ':(exclude)servidor'
    echo "Código rechazado en ${ahora:0:7}, sigue el de ${bueno:0:7}: $falla"
    # Un solo aviso por cada versión del código.
    version="$(g ls-tree "$ahora" api tokens/api servidor | sha256sum | cut -c1-16)"
    if [ "$version" != "$(cat /etc/radar/rechazado 2>/dev/null || true)" ]; then
      valor() { sed -n "s/^$1=\"\(.*\)\"\$/\1/p" /etc/radar/bursatil.env | head -n1; }
      texto="⚠️ RADAR: el código nuevo (${ahora:0:7}) falla y no lo puse. Sigue andando la versión anterior. Pasale esto a Claude:
${falla:0:600}"
      if printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$(valor TELEGRAM_TOKEN)" |
        curl -fsS -m 20 -o /dev/null -K - --data-urlencode "chat_id=$(valor TELEGRAM_CHAT_ID)" --data-urlencode "text=$texto"; then
        echo "$version" > /etc/radar/rechazado
      fi
    fi
    exit 0
  fi
fi

g reset -q --hard "$ahora"
g update-ref refs/radar/codigo-ok "$ahora"
rm -f /etc/radar/rechazado
echo "Actualizado a ${ahora:0:7}"
if grep -qE '^(api/|servidor/servidor\.js)' <<< "$cambios"; then systemctl restart radar@bursatil; fi
if grep -qE '^(tokens/api/|servidor/servidor\.js)' <<< "$cambios"; then systemctl restart radar@tokens; fi
U
chmod 755 /usr/local/bin/radar-actualizar
cat > /etc/systemd/system/radar-actualizar.service <<'U'
[Unit]
Description=Bajar cambios del Radar desde GitHub
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/radar-actualizar
TimeoutStartSec=200
U
cat > /etc/systemd/system/radar-actualizar.timer <<'U'
[Unit]
Description=Bajar cambios del Radar cada minuto

[Timer]
OnBootSec=1min
OnUnitInactiveSec=1min
AccuracySec=5s

[Install]
WantedBy=timers.target
U

cat > /etc/caddy/Caddyfile <<U
$H_BUR {
	encode gzip
	reverse_proxy 127.0.0.1:8081
}
$H_TOK {
	encode gzip
	reverse_proxy 127.0.0.1:8082
}
U
# Los radares leen sus propias órdenes por la dirección pública: adentro de la máquina, que vaya directo a Caddy.
sed -i '/# radar$/d' /etc/hosts
echo "127.0.0.1 $H_BUR $H_TOK # radar" >> /etc/hosts

# Las imágenes de Ubuntu de Oracle traen los puertos 80 y 443 cerrados.
REGLAS="$(iptables -S INPUT 2>/dev/null || true)"
for p in 80 443; do
  if [[ "$REGLAS" == *REJECT* ]] && ! iptables -C INPUT -p tcp --dport "$p" -j ACCEPT 2>/dev/null; then iptables -I INPUT 1 -p tcp --dport "$p" -j ACCEPT; fi
done
if command -v netfilter-persistent >/dev/null; then netfilter-persistent save >/dev/null 2>&1 || true; fi

systemctl daemon-reload
systemctl enable -q caddy radar@bursatil radar@tokens radar-actualizar.timer
systemctl restart caddy radar@bursatil radar@tokens radar-actualizar.timer

echo "== Comprobación =="
sleep 5
for s in caddy radar@bursatil radar@tokens; do printf '  %-16s %s\n' "$s" "$(systemctl is-active "$s" || true)"; done
echo
echo "Listo. Tus direcciones nuevas:"
echo "  https://$H_BUR"
echo "  https://$H_TOK"
echo "El candado (https) puede tardar un par de minutos. Cuando abran, conectá los bots entrando una vez a:"
echo "  https://$H_BUR/api/telegram?setup=1"
echo "  https://$H_TOK/api/telegram?setup=1"
