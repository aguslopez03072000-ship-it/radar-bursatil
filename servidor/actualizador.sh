#!/usr/bin/env bash
# Instala o renueva el programa que baja los cambios de GitHub cada minuto. Lo llama instalar.sh y también se puede
# correr solo: sudo bash actualizador.sh
# Solo escribe ese programa y sus dos archivos de systemd. No pide ni cambia claves, no toca la memoria (Redis o
# Upstash) y no reinicia los radares, así que no corta ninguna operación.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Corré esto con sudo."; exit 1; }
[ -d /opt/radar/.git ] || { echo "Primero hay que correr instalar.sh."; exit 1; }

# El código que está ahora en el servidor es el punto de partida.
runuser -u radar -- git -C /opt/radar rev-parse -q --verify refs/radar/codigo-ok >/dev/null ||
  runuser -u radar -- git -C /opt/radar update-ref refs/radar/codigo-ok HEAD

cat > /usr/local/bin/radar-actualizar.nuevo <<'U'
#!/usr/bin/env bash
# Baja los cambios de main. El código nuevo se prueba antes (revisar.js) y, después de reiniciar, el radar tiene que
# responder: si no, vuelve solo al código anterior. Los datos y las órdenes se actualizan en todos los casos.
set -euo pipefail
cd /opt/radar
CONF=/etc/radar
ESPERA=5
g() { runuser -u radar -- git "$@"; }
valor() { sed -n "s/^$2=\"\(.*\)\"\$/\1/p" "$CONF/$1.env" | head -n1; }
# El aviso se guarda hasta que sale: si Telegram está caído, se reintenta cada minuto sin volver a probar la versión.
mandar_aviso() {
  [ -f "$CONF/aviso" ] || return 0
  if printf 'url = "https://api.telegram.org/bot%s/sendMessage"\n' "$(valor bursatil TELEGRAM_TOKEN)" |
    curl -fsS -m 20 -o /dev/null -K - --data-urlencode "chat_id=$(valor bursatil TELEGRAM_CHAT_ID)" --data-urlencode "text@$CONF/aviso"; then
    rm -f "$CONF/aviso"
  else
    echo "No pude avisar por Telegram: se reintenta"
  fi
}
avisar() { printf '%s\n' "$1" > "$CONF/aviso"; mandar_aviso; }
# Actualiza todo menos el código, que queda en la versión que funciona.
quedarse() {
  g update-ref refs/radar/codigo-ok "$bueno"
  g reset -q "$ahora"
  g checkout -q --no-overlay "$ahora" -- . ':(exclude)api' ':(exclude)tokens/api' ':(exclude)servidor'
  g checkout -q --no-overlay "$bueno" -- api tokens/api servidor
}
# Solo importa que el radar arranque y responda, no que BingX, Telegram o la memoria anden bien.
# Bursátil: /api/health?dry=1, que contesta 200 aunque algo de afuera falle y no manda avisos.
# Tokens: no tiene health; /api/data da error si falla la memoria, así que vale cualquier respuesta.
responde() {
  local puerto ruta=/api/data estricto=""
  if [ "$1" = bursatil ]; then ruta="/api/health?dry=1"; estricto="-f"; fi
  puerto="$(valor "$1" PORT)"
  for _ in 1 2 3 4 5 6; do
    sleep "$ESPERA"
    if systemctl is-active -q "radar@$1" && curl -sS $estricto -m 30 -o /dev/null "http://127.0.0.1:$puerto$ruta"; then return 0; fi
  done
  return 1
}
# systemctl espera a que termine la revisión en curso antes de apagar (ver servidor.js).
reiniciar() { local r; for r in $lista; do systemctl restart "radar@$r" || true; done; }
sanos() { local r; for r in $lista; do responde "$r" || { mal="$r"; return 1; }; done; }

mandar_aviso

antes="$(g rev-parse HEAD)"
g fetch -q --depth 1 origin main
ahora="$(g rev-parse FETCH_HEAD)"
# "probando" queda si la máquina se cortó antes de comprobar el código: se vuelve a comprobar.
[ "$antes" != "$ahora" ] || [ -f "$CONF/probando" ] || exit 0
bueno="$(g rev-parse -q --verify refs/radar/codigo-ok || echo "$antes")"
cambios="$(g diff --name-only "$bueno" "$ahora" -- api tokens/api servidor)"

if [ -z "$cambios" ]; then
  g reset -q --hard "$ahora"
  g update-ref refs/radar/codigo-ok "$ahora"
  rm -f "$CONF/probando" "$CONF/rechazado"
  echo "Actualizado a ${ahora:0:7}"
  exit 0
fi

version="$(g ls-tree "$ahora" api tokens/api servidor | sha256sum | cut -c1-16)"
if [ "$version" = "$(cat "$CONF/rechazado" 2>/dev/null || true)" ]; then
  quedarse; rm -f "$CONF/probando"
  echo "Actualizado a ${ahora:0:7}, salvo el código, que ya había fallado"
  exit 0
fi

# Prueba antes de usarlo, con el revisor de la versión que funciona.
if g cat-file -e "$bueno:servidor/revisar.js" 2>/dev/null; then
  prueba="$(mktemp -d)"; trap 'rm -rf "$prueba"' EXIT
  mkdir "$prueba/codigo"
  g show "$bueno:servidor/revisar.js" > "$prueba/revisar.js"
  chown -R radar "$prueba"
  g archive "$ahora" | runuser -u radar -- tar -x -C "$prueba/codigo"
  if ! falla="$(runuser -u radar -- timeout 150 node "$prueba/revisar.js" "$prueba/codigo" 2>&1)"; then
    quedarse; rm -f "$CONF/probando"
    echo "$version" > "$CONF/rechazado"
    echo "Código rechazado en ${ahora:0:7}, sigue el de ${bueno:0:7}: $falla"
    avisar "⚠️ RADAR: el código nuevo (${ahora:0:7}) falla y no lo puse. Sigue andando la versión anterior. Pasale esto a Claude:
${falla:0:600}"
    exit 0
  fi
fi

lista=""
if grep -qE '^(api/|servidor/servidor\.js)' <<< "$cambios"; then lista="bursatil"; fi
if grep -qE '^(tokens/api/|servidor/servidor\.js)' <<< "$cambios"; then lista="$lista tokens"; fi
touch "$CONF/probando"
g reset -q --hard "$ahora"
reiniciar
mal=""
if sanos; then
  g update-ref refs/radar/codigo-ok "$ahora"
  rm -f "$CONF/probando" "$CONF/rechazado"
  echo "Actualizado a ${ahora:0:7}"
  exit 0
fi

fallado="$mal"
echo "El radar $fallado no responde con ${ahora:0:7}: vuelvo al código de ${bueno:0:7}"
quedarse
reiniciar
rm -f "$CONF/probando"
# Esta versión no se vuelve a probar, ande o no la anterior.
echo "$version" > "$CONF/rechazado"
if sanos; then
  avisar "⚠️ RADAR: con el código nuevo (${ahora:0:7}) el radar $fallado no respondía. Volví solo a la versión anterior y ya responde. Pasale esto a Claude."
else
  avisar "⚠️ RADAR: el radar $mal no responde, ni con el código nuevo (${ahora:0:7}) ni con el anterior. Dejé el anterior. Puede ser la máquina: entrá a mirar (journalctl -u radar@$mal -n 50)."
fi
U
chmod 755 /usr/local/bin/radar-actualizar.nuevo
mv /usr/local/bin/radar-actualizar.nuevo /usr/local/bin/radar-actualizar

cat > /etc/systemd/system/radar-actualizar.service <<'U'
[Unit]
Description=Bajar cambios del Radar desde GitHub
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/radar-actualizar
TimeoutStartSec=1200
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
systemctl daemon-reload
systemctl enable -q radar-actualizar.timer
systemctl start radar-actualizar.timer
echo "Listo: actualizador instalado. No se reinició ningún radar."
