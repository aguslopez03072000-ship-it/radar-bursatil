# Radar de oportunidades bursátiles

Revisión diaria del mercado argentino y de los CEDEARs, con cotizaciones en vivo.

- `index.html`: la página, armada como una app con cinco pestañas (abajo en el celular, arriba en la computadora): Hoy (resumen del día, lo importante ahora, termómetro, agenda e historial plegados), Movimientos, Señales, Ideas (oportunidades y reportes) y Calcular. Los links viejos (#movimientos, #senales, #calculadora...) abren la pestaña que corresponde.
- `data.json`: la revisión del día. La actualiza Claude cada día hábil a las 8:40 (hora de Argentina) con un commit a `main`; Vercel vuelve a publicar solo.
- `api/quotes.js`: función de Vercel que trae cotizaciones en vivo de Yahoo Finance, DolarApi y ArgentinaDatos.
- `manifest.webmanifest` e íconos: permiten instalar la página como app desde Chrome.

No es asesoramiento financiero.
- `api/rapid.js`: avisos de movimientos rápidos (8% o más en 4 minutos) y de movimientos fuertes (15% en la rueda, 10% fuera de horario contra el último cierre, bitcoin 10% en 24 horas) en los futuros perpetuos de acciones de BingX. Fuera de la rueda revisa, además de una lista fija, todas las acciones con perpetuo en BingX que se movieron 6% o más en 24 horas, y avisa las que están 10% o más arriba o abajo de su último cierre. La llama cron-job.org cada minuto y manda la notificación al celular por ntfy y/o Telegram. Necesita en Vercel `NTFY_TOPIC` o `TELEGRAM_TOKEN` y `TELEGRAM_CHAT_ID` (y opcionalmente `RAPID_KEY`). `/api/rapid?dry=1` muestra el resultado sin avisar y `/api/rapid?test=1` manda un aviso de prueba.
- `api/_signals.js`: señales técnicas adaptadas de la skill [day-trader-skill](https://github.com/Jakeschincariol/day-trader-skill) (licencia MIT), solo para acciones con perpetuo en BingX. Las manda por Telegram `/api/rapid`, en el mismo cron de cada minuto:
  - 🔎 Setups del día, a las 9:00 de Nueva York, con los cierres diarios: ruptura del máximo de 20 ruedas, bandera alcista, recupera la media de 20, sobreventa y rebote, y sus espejos bajistas (pierde el mínimo de 20, pierde la media de 20, sobrecompra).
  - 🎯 Ruptura del rango de apertura (primeros 15 minutos): la primera vela de 5 minutos que CIERRA arriba del máximo (largo) o debajo del mínimo (corto), de 9:50 a 15:30 de Nueva York, con stop de referencia en la mitad del rango y objetivo 2R. Cada aviso trae el historial de esa misma regla en la acción durante las últimas ~60 ruedas completas (cuántas veces llegó primero al objetivo, al stop o al cierre, y el promedio en R), como la parte "history" del Time Machine de la skill.
  - 🔔 Niveles de precio de `levels.json`: avisa cuando el precio cruza el nivel (perpetuo de BingX las 24 horas; si la acción no tiene perpetuo, Yahoo Finance). Para no repetir, el mismo nivel no vuelve a avisar en 6 horas.
  - 🏛️ Presentaciones 8-K ante la SEC de tus acciones con un punto importante (resultados, cambio de ejecutivos, quiebra, deslistado, balances que dejan de ser confiables...). Conviene poner en Vercel `SEC_USER_AGENT` con "Nombre Apellido tu@email.com", como pide la SEC. `SEC_OFF=1` lo apaga.
- `api/signals.js`: lo mismo para la sección "Señales técnicas" de la página, sin mandar avisos.
- Calculadora de posición en la página (adaptada de trader-budget y trader-risk): con el capital, el % a arriesgar, la entrada, el stop, el apalancamiento y la comisión, dice cuántas acciones abrir en el perpetuo, la pérdida si salta el stop, la ganancia al objetivo y si la liquidación queda antes del stop. Guarda capital, riesgo, apalancamiento y comisión en el navegador. Cada ruptura tiene un botón para cargarla.
- `levels.json`: los niveles a vigilar. Ejemplo: `{"ticker": "TSLA", "above": 400, "below": 350, "note": "máximo y soporte", "until": "2026-12-31"}`.

Las señales dicen que un gráfico cumplió una regla; no son recomendaciones de compra o venta.

## Memoria fija y control de fallas
- `api/_store.js`: memoria fija en una base Upstash Redis (Vercel → Storage / Marketplace → Upstash for Redis, plan gratis, conectada al proyecto). Vercel agrega solas `KV_REST_API_URL` y `KV_REST_API_TOKEN`. Guarda qué avisos ya se mandaron, para no repetirlos cuando Vercel reinicia la función, y el resultado de cada revisión. Sin la base, todo funciona como antes.
- `api/health.js`: control de fallas. Lo corre el propio servidor cada 5 minutos (`servidor/servidor.js`); la acción `.github/workflows/health.yml` también lo llama, pero GitHub la corre solo una o dos veces por día. Avisa por Telegram si el Radar no revisa el mercado hace más de 8 minutos, si las últimas 10 revisiones tuvieron errores, si el Radar de tokens no revisa hace más de 10 minutos o si falló una tarea programada de Claude. Repite cada 2 horas mientras siga (las tareas de Claude, cada 6 horas) y avisa cuando vuelve a funcionar. `/api/health?dry=1` muestra el estado sin avisar.
- `api/_tareas.js` + `api/latido.js`: cada tarea de Claude llama a `/api/latido?t=<id>` al terminar. Si a los 45 minutos de su horario no llamó, se avisa. **Si se cambia el horario de una tarea en Claude, o se pausa o borra, hay que cambiarlo también en `api/_tareas.js`.**
- El proceso del Radar de tokens vigila además que el bursátil responda, y avisa con su propio bot si no. Si se apaga la máquina entera no puede avisar ninguno: para eso hace falta un control externo (por ejemplo, una tarea de cron-job.org que llame a `/api/health` cada 5 minutos con el mail de fallas activado).
- Lista automática: además de la lista fija de `api/rapid.js`, el Radar vigila todas las acciones que tienen perpetuo en BingX ese día (contratos `NCSK<TICKER>2USD`), hasta 150.
- Menos dependencia de Yahoo: los setups diarios y la primera etapa de las rupturas piden los precios en lote (20 acciones por consulta, como la skill) y solo se piden los gráficos completos de las candidatas. Si Yahoo no responde, los movimientos rápidos, las rupturas y los niveles siguen con las velas del perpetuo de BingX.

## Diario de señales
- `api/_journal.js` (necesita la memoria fija): anota cada ruptura del rango de apertura que se manda (y las filtradas), la evalúa al cierre con la misma regla del historial (primero el stop, después el objetivo; si no toca ninguno, el cierre en R) y manda por Telegram el resumen del día (📒) y, el último día hábil de la semana, el resumen semanal por tipo de señal.
- Cada ruptura lleva ⭐ si en esa acción la regla viene dando positivo en los últimos 60 días (con al menos 8 casos) y ⚠️ si viene dando negativo. Con el filtro activado (`radar:settings` → `{"filter": true}`, que se va a poder cambiar desde Telegram con /filtro), las ⚠️ no se mandan pero se anotan igual.
- En la página, la sección "Diario de señales" muestra el resultado de la semana, del mes y total, y las últimas 20 señales.

## Aprendizaje (api/_learn.js)

- El Radar aprende de su propio diario. Cada ruptura del rango de apertura se agrupa por dirección (largo o corto) y, dentro de cada dirección, por si venía con setup diario a favor, por hora (hasta 10:30, 10:30 a 12, después de las 12 de Nueva York), por volumen de la vela y por acción. Los setups de las 9 de Nueva York se anotan todos (`radar:setupjournal`) y se evalúan al cierre: de los primeros 5 minutos de la rueda al cierre, en la dirección del setup.
- Con las señales de los últimos 45 días (también las que no se mandaron), un grupo "pierde" o "gana" si tiene al menos 8 casos, el promedio es de 0,15% o más y está a más de 1,5 veces su error de cero. Para salir de esa marca tiene que volver a menos de la mitad (así no va y viene). Hace falta un mínimo de 20 rupturas o 30 setups evaluados para empezar.
- Con el aprendizaje activado (de fábrica), las rupturas de un tipo que pierde no se mandan si ningún grupo de la señal gana y no tenés posición en esa acción; se anotan igual en el diario y pueden volver. Los setups cuyos setups vienen perdiendo quedan afuera de la lista. Lo que gana se marca con 🔥. Apagado, llega todo y lo que pierde va con 📉.
- Se recalcula después del cierre, con el resumen diario (`radar:learn`), y si cambió algo llega un aviso "El Radar aprendió algo". En Telegram: /aprendizaje (ver), /aprendizaje no, /aprendizaje si. En la página: Señales → Lo que aprendió el Radar.

## Bot de Telegram en las dos direcciones
- `api/telegram.js`: recibe los comandos y los botones del bot (solo del chat de `TELEGRAM_CHAT_ID`, con una clave secreta derivada del token). Después de publicar, abrir una vez `https://radar-bursatil.vercel.app/api/telegram?setup=1` para conectar el webhook y cargar la lista de comandos.
- Comandos: /nivel TSLA 400 (o >400, <350, con nota), /niveles, /borrar, /calc TSLA entrada stop objetivo, /capital, /riesgo, /apalancamiento, /comision, /filtro, /silencio 2h, /diario, /aprendizaje, /demo, /pregunta, /preguntas, /bingxdemo, /enlace, /estado, /ayuda. Los niveles y ajustes se guardan en la memoria fija.
- Las rupturas traen botones: 🧮 Calcular (tamaño de posición con tu capital y riesgo guardados) y 🔔 Avisar en el objetivo.
- `api/_calc.js`: la cuenta del tamaño de posición, la misma que la calculadora de la página.

## Tus posiciones en BingX (solo lectura)
- `api/_positions.js`: con `BINGX_API_KEY` y `BINGX_API_SECRET` en Vercel (una clave de API de BingX con permiso de SOLO LECTURA), revisa cada minuto tus posiciones abiertas en los perpetuos y avisa (📌): liquidación a menos de 5%, 3% o 1,5%; posición sin stop después de 5 minutos; financiamiento de 0,1% o más por período que pagás vos; y si la empresa reporta hoy. Las rupturas y las presentaciones ante la SEC de acciones donde tenés posición se marcan con 📌.
- Bot: /posiciones (resumen de cada posición) y /comision auto (trae tu comisión real de BingX para la calculadora).
- Firma de las consultas según la documentación oficial de BingX (HMAC SHA256 sobre los parámetros ordenados). La clave no puede operar ni retirar: usá solo el permiso de lectura.

## Sin stop loss ni take profit
Agus opera los perpetuos sin stop loss ni take profit y con margen aislado, así que el Radar no propone stops ni objetivos:
- Las rupturas traen el historial de la misma señal en 60 días: cuántas terminaron la rueda a favor, el promedio al cierre y cuánto llegaron a ir en contra (promedio y peor caso), comparado con la liquidación de tu apalancamiento.
- El diario mide cada señal al cierre de la rueda (en %) y cuánto fue en contra y a favor en el camino.
- La calculadora (página, /calc y el botón 🧮) va por margen: % del capital como margen y apalancamiento → posición, liquidación aproximada, pérdida si va 5% o 10% en contra y cuánto se mueve la acción en un día normal. En el bot: /capital, /margen, /apalancamiento, /comision.
- Avisos de posiciones: liquidación a menos de 10%, 5%, 3% y 1,5%; ya no avisa por posiciones sin stop.

## Noticias del día con foto (computadora)
- `api/news.js`: arma hasta 3 noticias para el costado del titular, solo en pantallas anchas. Toma los links de `data.json` (primero un campo `news` si la tarea diaria lo agrega: `[{"title", "url", "source"}]`; si no, las fuentes del termómetro, empezando por la del Merval) y de cada nota lee la vista previa que publica el diario (og:title, og:image, og:site_name). La foto se muestra desde el sitio del diario y la tarjeta lleva a la nota.

## Ficha de cada acción y setups ordenados
- Tocar una acción en cualquier pestaña abre su ficha (`api/ticker.js`): precio y gráfico de Yahoo (hoy, 5 días o 1 mes), perpetuo de BingX, máximos y mínimos, lo que marcó el Radar hoy, el historial de la ruptura del rango de apertura en largo y en corto, y botones para calcular la posición, crear un aviso en el bot (copia `/nivel TICKER`) y ver el gráfico en TradingView. En el celular sube desde abajo y se cierra también con "atrás".
- Setups del día con puntaje (fuerza de la regla más volumen en dólares): la página muestra las 10 más claras, primero las de tu lista, y el resto detrás de un botón; el mensaje de las 9:00 trae las 10 más claras en una sola lista ordenada.
- Chance de cada setup (solo en la página, `/api/signals`): con 2 años de cierres diarios, cuántas veces la acción terminó más arriba o más abajo 5 ruedas después de mostrar la misma combinación de setups, sin ventanas superpuestas. El porcentaje de largo y de corto junta el historial de la acción con el de todas las acciones del Radar (la acción pesa como 20 casos frente al promedio general). Si Yahoo no da los 2 años, los setups siguen con 3 meses y sin porcentaje. La pestaña Señales muestra solo los setups (sin rupturas ni su diario, desde el 14/12/2026).

## Cartera de prueba de Claude (pestaña "Claude")

- Dinero ficticio: arranca con US$1.000. Claude decide en sus revisiones programadas (todos los días, también fines de semana, a las 14:37 y 17:37 de Argentina) y escribe las órdenes en `demo/orders.json` siguiendo `demo/INSTRUCCIONES.md`; lo que aprende lo anota en `demo/aprendizaje.md`.
- `/api/rapid` (cada minuto, `api/_demo.js`) ejecuta las órdenes nuevas al precio del momento (solo futuros desde el 15/12/2026: perpetuo de BingX, hasta x5, margen aislado; las órdenes en spot se rechazan y las posiciones en spot de antes solo se cierran), valúa la cartera, liquida, cierra por stop u objetivo, guarda el valor de cada día (`radar:demo`) y avisa todo por Telegram ("CARTERA DE CLAUDE").
- Realismo: financiamiento de los perpetuos con la tasa de BingX (sale del margen y mueve la liquidación); liquidación, stop y objetivo con el máximo y el mínimo de las velas (1 minuto en futuros, 5 en spot).
- Meta: x3 en un año desde que arrancó (`goal` en `/api/demo`): barra de avance, camino esperado en el gráfico y en el boletín semanal.
- Preguntas a Claude: desde la pestaña Claude (solo en los dispositivos marcados con /enlace) o con `/pregunta` en el bot, Agus pregunta por una operación ("¿cómo ves un largo x3 en NVDA?"). Se guardan en `radar:preguntas` (`api/_preguntas.js`; `GET /api/demo?preguntas=1` muestra las pendientes, y todo con la clave de dueño; `POST /api/demo` las anota). La tarea programada "Preguntas a Claude" corre una vez por día, a las 10:27, responde en `demo/respuestas.json` siguiendo `demo/PREGUNTAS.md`, y `/api/rapid` manda cada respuesta nueva por Telegram ("CLAUDE TE RESPONDE"), aunque los avisos estén en silencio. `/preguntas` muestra las últimas. En un navegador no marcado, la pestaña Claude ofrece entrar con un código de 6 números que el bot le manda a Agus (vence en 10 minutos, 5 intentos, hasta 6 códigos por hora); con el código correcto la página recibe la misma clave que da /enlace. `/api/ticker?s=X&fund=1` suma el financiamiento del perpetuo.
- Copia en la cuenta demo de BingX de Agus (`api/_espejo.js`): con la clave cargada desde la pestaña Claude (recuadro "Copia en tu BingX demo", solo en sus dispositivos; se prueba contra la cuenta demo y se guarda cifrada con AES-GCM en `radar:espejo:clave`, con una llave derivada de las variables del servidor) o en `BINGX_DEMO_KEY` y `BINGX_DEMO_SECRET` del servidor, `/api/rapid` abre en BingX demo (USDT virtual, `open-api-vst.bingx.com`) cada posición en futuros que la cartera abre desde que se activó, con el mismo margen, apalancamiento y lado, y cierra lo mismo que se cierra en la página (también parciales, stops, objetivos y liquidaciones). La página se queda con el precio de entrada y de salida que ejecutó la demo (si la copia salió en menos de 3 minutos y a menos de 3% del precio de mercado); la cartera opera y se valúa con el precio de BingX del momento, nunca con uno de más de 90 segundos. Avisa cada copia por Telegram ("BINGX DEMO"); `/bingxdemo` muestra saldo y posiciones. El código solo conoce las direcciones de la demo: no puede operar con plata real. La clave tiene que estar limitada a la IP del servidor y sin permiso de retiro ni de transferencias.
- Contra el mercado: cada depósito también se "invierte" en SPY y en bitcoin al precio del momento, para comparar.
- Boletín semanal por Telegram los domingos desde las 20 (resultado, contra el mercado, ganadas y perdidas, mejor y peor, por riesgo, caída máxima, aprendizajes de la semana).
- Solo Agus pone plata, desde el bot: /demo, /demo depositar 500, /demo reset 1000 (cola `radar:demo:inbox`).
- La página lee `/api/demo`: valor, resultado de hoy, 7 y 30 días, gráficos, calendario, posiciones con cada detalle, operaciones cerradas y movimientos de capital.
- Con `api/demo.js` el proyecto llega a las 12 funciones del plan gratuito de Vercel: una función nueva necesita juntar dos existentes.

## Botón de Telegram solo en tus dispositivos

- La página es pública, pero el nombre del bot (y el botón "Crear aviso en Telegram" de la ficha) solo se devuelve si el pedido trae la clave de dueño (`radar:owner`). La crea el bot con /enlace, que manda una dirección `…/#yo=<clave>`: abierta una vez en cada navegador, queda guardada ahí (`radar-owner` en el navegador). /enlace nuevo la cambia. De todos modos, el bot solo le contesta a tu chat.

## Clave para la revisión de cada minuto
- `/api/rapid` puede exigir una clave para que solo cron-job.org la llame. Se crea desde el bot con /clave (o con la variable `RAPID_KEY` en Vercel). La clave queda en espera hasta que llega la primera llamada con `?key=`, y recién ahí se activa: el Radar no se corta mientras se cambia la dirección en cron-job.org. /clave nueva la cambia (la anterior vale hasta que se use la nueva). /estado dice si está protegida.
