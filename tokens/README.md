# Radar de tokens

Página aparte del Radar bursátil para seguir los tokens de Solana que se gradúan de pump.fun. Vive en esta carpeta del mismo repositorio y corre en el mismo servidor propio (Oracle Cloud), como un proceso aparte (`radar@tokens`), con su propio bot y sus propias claves.

## Dónde corre

- **Dirección:** https://tokens.157-151-157-152.sslip.io
- **Despliegue:** el servidor baja `main` cada minuto. Ver [`servidor/README.md`](../servidor/README.md).
- **Revisión de cada minuto:** la corre el propio servidor (`servidor/servidor.js`), no cron-job.org.

**No volver a activar Vercel ni la tarea de revisión de cron-job.org mientras el servidor esté andando:** comparten datos y se repetirían compras y avisos. La tarea de cron-job.org que llama a `/api/health` del radar bursátil es otra cosa (el control externo) y sí queda activada.

## Qué hace

- `/api/scan` (cada minuto, lo llama el servidor con `?key=<SCAN_KEY>`): busca graduados de pump.fun que se mueven (GeckoTerminal, DexScreener, pump.fun), mide su mercado, les pide el informe a RugCheck y, cuando uno pasa **todos** los controles por primera vez, avisa por Telegram. Sigue cómo les va a los avisados (máximo y múltiplo a 1, 6 y 24 horas). Mueve la cartera de prueba de Claude.
- `/api/data`: lo que muestra la página. `/api/token?mint=<dirección>`: análisis a pedido (buscador de la página y bot).
- `/api/telegram`: el bot nuevo. Comandos: /token, /ultimos, /cartera, /avisos, /silencio, /controles, /estado, /ayuda. Pegarle una dirección sola también la analiza.
- Controles (`api/_checks.js`, se cambian con /controles): graduado y con 15 minutos en un pool real; sin permiso de emitir ni de congelar; 10 mayores < 25%, mayor < 5%, creador < 3% (sin contar el pool); sin grupo de billeteras conectadas ni alertas graves de RugCheck; liquidez ≥ US$25.000 y no mayor que la capitalización (si la supera, el pool está armado a mano y su precio es falso; esos avisos viejos tampoco cuentan para las estadísticas ni el aprendizaje); 120+ compradores distintos en la última hora, más compradores que vendedores y sin caída de más de 40% en la hora. Para avisar (y para que compre la estrategia), además: capitalización de entre US$100.000 y US$5 millones y graduado hace menos de 24 horas.
- Señales de salida (`api/_extra.js`): durante 48 horas después de cada aviso, una vez por motivo: caída de 50% desde el máximo, liquidez que baja 40%, 1,5 vendedores por comprador, el creador que vende, tenencia que se concentra, billeteras conectadas nuevas o estafa en RugCheck. /salidas si|no.
- Control de francotiradores, compras en bloque y billeteras nuevas (Solana Tracker, plan gratis de 2.500 consultas por mes, variable `SOLANATRACKER_KEY`): si entre todos tienen 10% o más, no pasa. Se consulta solo para los tokens que están por pasar y en el análisis a pedido, con tope diario (`SOLANATRACKER_DAILY`, 75 por defecto). Sin clave, el control se muestra sin dato y no frena los avisos.
- Control de copias: si ya existía otro token de Solana con la misma sigla, más viejo y con capitalización de al menos US$50.000 (y 20% de este), no pasa. Usa los tokens que se siguen y una búsqueda en DexScreener para los que están por pasar.
- Control de compras coordinadas: redes de billeteras conectadas de RugCheck (menos de 10% del total), creador con menos de 5 tokens lanzados antes y sin impuesto a la transferencia.
- Estrategias en paralelo: carteras fantasma (`demo/comparar.json`) con otras reglas sobre los mismos avisos. /comparar.
- Aprendizaje: rasgos de cada aviso (compradores, liquidez, capitalización, edad, suba previa, concentración, tenedores, redes) contra el resultado a las 6 horas; avisa cuando encuentra una diferencia clara. /aprendizaje.
- Gráfico de precio por token (velas de GeckoTerminal, `/api/token?mint=…&chart=6h`) con el aviso, las compras y ventas de Claude y las señales de salida.
- Cartera de prueba de Claude (`api/_demo.js`): compra directa del token, 1% de comisión por lado y deslizamiento según la liquidez del pool. La mueven la estrategia automática (`demo/estrategia.json`), las órdenes de Claude (`demo/orders.json`) y Agus desde el bot. Reglas en `demo/INSTRUCCIONES.md`.

- Tus tokens (`api/_mine.js`, solo por el bot): /compre <dirección> <US$> [precio] los sigue y avisa en x2, x3, x5 y x10, en el stop (−50%) y con las señales de salida mientras los tengas; /mis, /vendi <sigla> [%].
- Avisos de precio en cualquier token: /alerta <dirección> x2 | -30% | precio; /alertas (y /alertas borrar N). Duran 14 días.
- Resumen del día por Telegram a las 22 (avisos, tus tokens, cartera de Claude y estrategias); /resumen lo manda en el momento, /resumen no lo apaga.
- Precio real contra simulado (`api/_real.js`): en cada operación de prueba le pide a Jupiter (sin clave) cuánto daría en el momento y 20 segundos después. Solo mide; `/api/token?real=1` y el cuadro de la pestaña Cartera.
- Confirmación de objetivos (`confirm` en `api/_real.js`, desde el 27/12/2026): cuando una posición llega a un objetivo de venta, se cobra solo si Jupiter paga en ese momento al menos lo que daría vender justo en el objetivo; si paga menos que lo simulado, se anota lo de Jupiter. Si no, o si no responde, espera a la revisión siguiente. Stop, tiempo, protección y señal de salida no esperan.
- Página: botón «Comprar en Jupiter» y «Copiar para Fomo» en cada token, y el gráfico de a qué hora llegan los mejores avisos.

## Claves (`/etc/radar/tokens.env`)

Van en el servidor, nunca en el repositorio. Las principales las pide `servidor/instalar.sh`; las que se agregan a mano se conservan al volver a correrlo. Un cambio a mano se toma al reiniciar (`sudo systemctl restart radar@tokens`).

- `TELEGRAM_TOKEN`: el token del bot de tokens (BotFather).
- `TELEGRAM_CHAT_ID`: el chat de Agus (el mismo número que en el Radar bursátil).
- `SCAN_KEY`: la clave de `/api/scan`. La inventa el instalador y solo la usa el servidor.
- `SOLANATRACKER_KEY` (opcional) y `SOLANATRACKER_DAILY`: ver el control de francotiradores.
- `FOMO_API_KEY` (opcional): clave gratis de fomoapi.io. En cada aviso anota qué traders de Fomo ya tenían el token (`api/_fomo.js`); se lee en `/api/token?fomo=1`. Solo mide.
- `KV_REST_API_URL` y `KV_REST_API_TOKEN`: la memoria (ver abajo).

Al instalar el servidor o cambiar de dirección, abrir una vez `https://tokens.157-151-157-152.sslip.io/api/telegram?setup=1` para conectar el bot.

## Memoria

Redis: la base Upstash o, después de correr `servidor/memoria.sh`, un Redis en la propia máquina. Es la misma que usa el Radar bursátil; todo lo de tokens va con el prefijo `tok:`.

`tok:mine` (tus tokens), `tok:levels` (avisos de precio), `tok:resumen:<fecha>` (resumen enviado), `tok:ghosts` (estrategias en paralelo), `tok:learn` (aprendizaje), `tok:ch:<dirección>:<período>` (gráfico, 1 minuto), `tok:feed` (tokens seguidos), `tok:alerts` (avisos y su resultado, 45 días), `tok:settings` (avisos, silencio, controles), `tok:scan` (última revisión), `tok:outbox` (avisos por reenviar), `tok:demo`, `tok:demo:inbox`, `tok:an:<dirección>` (análisis, 1 minuto).
