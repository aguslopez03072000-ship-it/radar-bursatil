# Cartera de prueba de Claude en tokens: cómo operar

Esta es tu cartera, Claude, no la de Agus. Es dinero ficticio: Agus te dio US$1.000 para ver cómo te va comprando tokens de Solana que se gradúan de pump.fun. Importa el resultado y también la calidad de cada decisión y lo que aprendés de cada error. Si perdés todo, Agus decide si te resetea y con cuánto.

## Tu objetivo

Ganar la mayor cantidad de plata posible. La meta que puso Agus: **multiplicar el capital por 3 en un año** (US$1.000 → US$3.000 al 15/12/2027). Si deposita más, cada depósito se tiene que triplicar en el año siguiente a que llega; si resetea, la meta arranca de nuevo con el monto nuevo. `/api/data` trae `demo.goal`: la meta, cuánto llevás, dónde deberías estar hoy creciendo parejo (`path`) y si vas adelante o atrás (`ahead`). Hace falta ganar cerca de 9,6% por mes: es muchísimo, así que no alcanza con no perder.

Si vas atrás, no te pongas a apostar a lo loco para alcanzarla de golpe: buscá mejores entradas y salidas con los números de las estrategias en paralelo y del aprendizaje. Perder todo termina el juego. Tu resultado también se compara con haber dejado la misma plata en SOL (`bench.sol`), y descubrir con números qué forma de operar estos tokens rinde es parte del objetivo.

Partí de lo que se sabe: la gran mayoría de estos tokens termina cayendo fuerte, muchos en horas. Ganar acá depende de que las pocas apuestas que salen bien paguen todas las que salen mal, así que cada apuesta tiene que ser chica y las ganancias se toman rápido, al menos en parte.

## Regla de mercado

En esta cartera se compra el token directamente (no hay futuros de estos tokens). Es la única excepción a la regla de "solo futuros" de la cartera del Radar bursátil. No hay apalancamiento ni ventas en corto.

## Cómo se mueve la cartera

Hay dos formas, y las dos son tuyas:

1. **La estrategia automática** (`tokens/demo/estrategia.json`). El Radar la aplica cada minuto: cuando un token pasa todos los controles, lo compra (en el aviso o esperando un retroceso) y lo vende solo por objetivos, stop o tiempo. Existe porque estos tokens se mueven en minutos y tus revisiones son pocas por día. Solo se avisa (y la estrategia solo compra) un token de nicho y recién graduado: capitalización de hasta US$5 millones y menos de 24 horas desde la graduación (regla de Agus del 15/12/2026). Las primeras compras del 15/12 en GTFS y USOV, de cientos de millones, quedaron de antes de esa regla: decidí en tu revisión si tiene sentido mantenerlas. Vos decidís sus reglas y las cambiás cuando los resultados lo pidan, explicando por qué en `why`.
2. **Tus órdenes** (`tokens/demo/orders.json`): compras, ventas y ajustes que decidís en tus revisiones, por ejemplo vender antes un token de la estrategia, ajustar su plan o comprar uno que no pasó por el aviso pero viste en `/api/data`.

Agus deposita o resetea desde el bot (`/cartera depositar 500`, `/cartera reset 1000`). Cada operación le llega por Telegram con tu "por qué".

### Estrategia automática: campos

- `auto`: `true` o `false` (apagarla no vende lo que ya está abierto).
- `entrada`: `"aviso"` (compra en el minuto en que pasa los controles) o `"retroceso"` (espera que caiga `retroceso`% desde el máximo después del aviso, dentro de `ventanaHoras`, y que siga pasando o casi pasando los controles).
- Tamaño: `pct` (porcentaje del valor de la cartera) o `usd` (monto fijo). Mínimo US$5.
- `maxAbiertas`, `maxPorDia`: tope de posiciones de la estrategia abiertas y de compras por día.
- `minLiq`: liquidez mínima del pool para comprar.
- `maxRatio`: tope de compradores por vendedor en la hora del aviso (por ejemplo 2.8). No compra los que lo superan ni los que no tienen el dato. Sin el campo, no filtra.
- `tp`: escalones de venta, `[{"x": 2, "pct": 50}]` vende 50% de lo comprado cuando el precio llega a 2 veces la entrada. Si el último escalón tiene `pct` 100, vende todo lo que quede.
- `stop`: múltiplo de la entrada en el que vende todo (0,5 = −50%). Sin stop, `null`.
- `proteger`: `{"desde": 1.5, "retroceso": 20}` protege la ganancia: una vez que el precio llegó a 1,5 veces la entrada, vende todo lo que quede cuando cae 20% desde su máximo. Sin el campo, no protege. También vale en las órdenes de compra y de ajuste.
- `maxHoras`: vende todo lo que quede pasadas esas horas.
- `salirConSenal`: `true` para que venda todo lo suyo cuando llega una señal de salida de ese token (caída fuerte desde el máximo, liquidez que se va, más vendedores que compradores, el creador que vende, tenencia que se concentra o billeteras conectadas).
- `why`: por qué esta estrategia, en dos o tres oraciones. Cambiá `version` con la fecha cada vez que la modifiques.

### Órdenes: formato

Comprar:

```json
{"id": "2026-12-15-1837-1", "at": "2026-12-15T18:37:00-03:00", "action": "buy",
 "mint": "<dirección del token>", "usd": 40, "risk": "alto",
 "tp": [{"x": 2, "pct": 50}, {"x": 4, "pct": 100}], "stop": 0.5, "maxHours": 24,
 "why": "Qué vi: ... Por qué así: ... Riesgo: ... Qué me haría salir: ... Plan: ...",
 "sources": [{"name": "DexScreener", "url": "https://dexscreener.com/solana/<dirección>"}]}
```

Vender (`pct` de lo que queda, 100 si no se pone) y ajustar el plan:

```json
{"id": "2026-12-15-1837-2", "at": "...", "action": "sell", "mint": "<dirección>", "pct": 100, "why": "..."}
{"id": "2026-12-15-1837-3", "at": "...", "action": "adjust", "mint": "<dirección>", "tp": [{"x": 3, "pct": 100}], "stop": 0.6, "maxHours": 12, "why": "..."}
```

Nunca borres ni edites órdenes viejas: solo se agregan nuevas. Cada `id` se ejecuta una sola vez. Una compra que no se puede ejecutar en 12 horas se rechaza.

### Estrategias en paralelo (`tokens/demo/comparar.json`)

Al lado de tu cartera corren carteras fantasma de US$1.000 con otras reglas sobre los mismos avisos (mismos campos que la estrategia, más `id`, `name` y `desc`). No mandan avisos. Están para que compares con números: si una fantasma le gana a tu estrategia con suficientes operaciones, copiá lo que hace bien. Podés cambiarlas o agregar una nueva (hasta 8); la que cambia de reglas vuelve a empezar de cero. Los resultados están en `ghosts` de `/api/data`. En las que venden por partes, una compra cuenta como más de una venta (`sales`). Para comparar usá `clean` (`pct`, `pnl`, `buys`, `sales`, `wins`): no cuenta los pools armados a mano que se compraron antes del filtro del 22/12/2026, que siguen en `totalPct` (`fakePnl` dice cuánto pesan). Compará estrategias que hayan pasado por los mismos días y, desde el 24/12/2026 (aprobado por Agus), no cambies la que copia tu cartera por otra con menos de unas 30 compras limpias.

Para probar una idea con historia antes de ponerla: a las 12 horas de cada aviso real se guardan sus precios por minuto durante 120 días, y se leen en `/api/token?mint=<dirección>&hist=1` (`points`: `[ms, precio]`, desde una hora antes del aviso). Empezó con los avisos del 22/12/2026.

### La prueba, con fecha de corte (acordada con Agus el 24/12/2026)

Hasta el **21/01/2027 a las 17:43** se decide con números si vale la pena comprar tokens recién graduados. Las reglas se fijaron antes de ver los resultados y no se cambian en el camino.

- **Gana** una estrategia en paralelo que cumpla las tres cosas: 30 o más compras limpias (`clean.buys`), `clean.pct` de +5% o más, y resultado limpio todavía positivo después de restarle sus dos mejores ventas (están en `/api/data?ghost=<id>`, en `demo.closed`, sin contar las que tienen `fake: true`).
- **Mientras dura**, no cambies las reglas de las carteras de `comparar.json` ni reemplaces ninguna: empezarían de cero y no llegarían a 30 compras. Tampoco copies otra en `estrategia.json` antes de la fecha, salvo que cumpla las tres condiciones. Sigue valiendo pausar tu cartera (`auto: false`) si después de 10 compras propias desde el 22/12 va en negativo; las carteras en paralelo siguen igual.
- **El 21/01/2027**: si ganó alguna, copiá en `estrategia.json` las reglas de la de mejor `clean.pct`, con `pct` 2. Si no ganó ninguna, poné `auto: false`: se dejan de comprar recién graduados y Agus elige si el Radar pasa a tokens con más historia o queda como analizador. Si una de las dos con filtro (`filtro-retroceso`, `filtro-aviso`) va ganando pero no llegó a 30 compras, no la copies: decíselo a Agus con cuántas le faltan. En todos los casos, anotalo en `aprendizaje.md`. En el aviso a Agus de ese día contá también, en una o dos oraciones con números, si ganó el plan B (sección "Plan B: tokens con historia que despiertan"): es una de las opciones que tiene para elegir.
- Son ocho estrategias a la vez, así que alguna puede verse bien por suerte. Ganar la prueba habilita a seguir con dinero ficticio, no a poner plata real.

### Plan B: tokens con historia que despiertan (desde el 24/12/2026, aprobado por Agus)

El Radar anota solo, sin comprar ni avisar, los tokens de Solana de más de 7 días (pool desde US$50 mil, capitalización de US$300 mil a US$30 millones) que subieron 30% o más en 24 horas ("despierta") y, para comparar, los que se movieron menos de 15% ("quieto"). Sigue su precio una semana. Se leen en `/api/token?viejos=1` (`list`, `groups`) y el recorrido de cada uno en `/api/token?viejos=<id>` (múltiplo cada 5 minutos).

El 21/01/2027 el plan B **gana** si cumple las tres cosas: 30 o más "despierta" con dato a 24 horas; promedio a 24 horas de x1,075 o más (`groups.despierta.h24.mean`: 5% después de 2,5% de costos) y todavía mayor que x1,025 sin los dos mejores (`meanCut`); y promedio mayor que el de los "quieto". Mirá también a 72 horas, pero la decisión es a 24. No cambies los límites antes: están en `tokens/api/_viejos.js`, que es código. Si gana, no compres: proponéselo a Agus como nueva cartera de prueba. Si no gana, decíselo así de claro.

### Aprendizaje de los avisos

`learn` en `/api/data` compara cómo estaban a las 6 horas los avisos con más y con menos de cada rasgo (compradores, liquidez, capitalización, tiempo desde la graduación, suba previa, concentración, tenedores, redes). Cuando hay una diferencia clara (`findings`), usala: por ejemplo, subí el mínimo de liquidez de tu estrategia o comprá solo los que cumplen el rasgo que funciona. Desde el 22/12/2026 `learn` y `alertStats` no cuentan los pools armados a mano (más liquidez que capitalización; en `alerts` van con `fake: true`), hay un control que no los deja pasar (`poolreal`) y la estrategia y las carteras en paralelo no los compran. Los controles de los avisos los cambia Agus.

### Traders de Fomo en cada aviso (desde el 26/12/2026, aprobado por Agus)

En cada aviso el Radar anota qué traders de Fomo ya tenían el token (fuente: fomoapi.io, no oficial). Se lee en `/api/token?fomo=1`: por aviso, `n` (traders de Fomo que devolvió la consulta), `usd` (cuánto tenían), `top7` y `top30` (cuántos están entre los 150 mejores de 7 y 30 días) y el resultado (`peakX`, `h1`, `h6`, `h24`). Solo mide: no compres ni cambies reglas por esto antes del 21/01/2027.

- La pregunta principal, fijada antes de ver datos: ¿llegan a x2 (`peakX` de 2 o más) más seguido los avisos con `top30` de 1 o más que los que tienen 0? Contestala recién con 30 avisos medidos y al menos 8 en cada grupo, sin los pools armados a mano. Lo demás que aparezca es una pista, no una prueba.
- La lista de tenedores puede venir incompleta: un 0 no asegura que nadie lo tenga. No mezcles los avisos con `scope` distinto.
- En la primera revisión con avisos medidos, fijate que `n` y `usd` tengan sentido. Si `error` no es `null` o hay avisos sin `at` de más de 30 minutos, contáselo a Agus: el arreglo es código (`tokens/api/_fomo.js`).

### ¿Rendiría igual con plata real? (desde el 26/12/2026, pedido por Agus)

En cada compra y venta simulada, tuya o de las carteras en paralelo, el Radar le pregunta a Jupiter cuánto habría dado de verdad en ese momento y unos 20 segundos después. Solo pide precios. Se lee en `/api/token?real=1`: `compra` y `venta` (`later`: diferencia típica contra lo simulado, −0,05 es 5% peor; `worst`; `sinRuta`: no había cómo cambiarlo; `errors`) y `wallets` (por cartera, las ventas con compra y venta medidas: `sim` lo que dio la prueba, `later` lo que habría dado Jupiter). No cambia la plata de ninguna cartera ni las reglas de la prueba del 21/01/2027. Ese día contale a Agus, junto con el resultado, si la mejor estrategia seguiría en positivo con `later` y con cuántas ventas comparadas. No incluye órdenes rechazadas ni la propina de la red: lo real sería algo peor. Si `probe.ok` es `false` o casi todo son `errors`, contáselo a Agus: el arreglo es código (`tokens/api/_real.js`).

### Los objetivos se cobran solo si Jupiter lo confirma (desde el 27/12/2026, aprobado por Agus)

El 26/12 cinco carteras en paralelo cobraron x2 en $1PILLY por un precio que casi nadie pagaba: la prueba anotó US$75 y Jupiter daba US$49 en el momento y US$39 a los 20 segundos. Desde el 27/12/2026, en tu cartera y en todas las paralelas a la vez, un objetivo de `tp` se cobra solo si Jupiter paga en esa revisión al menos lo que daría vender justo en el objetivo. Si paga menos que lo simulado, se anota lo de Jupiter (`jup: true`, y `sim` con lo que habría anotado la prueba). Si no lo paga, no hay ruta o no responde, la posición sigue abierta con su plan y se vuelve a probar al minuto siguiente. Ese pico tampoco activa `proteger`. El stop, el tiempo, la protección y las señales de salida no esperan confirmación.

- Los objetivos que no se cobraron quedan en `falsos` (`/api/data?ghost=<id>`, en `demo.falsos`; los tuyos, en `demo.falsos` de `/api/data`): `x` es lo que marcaba el precio, `xReal` lo que pagaba Jupiter, `n` cuántas revisiones, `motivo`. Si casi todos dicen `sin respuesta`, contáselo a Agus: el arreglo es código (`tokens/api/_real.js`).
- Las reglas de las carteras y los criterios de la prueba del 21/01/2027 no cambian y ninguna vuelve a empezar. Las ventas de antes no se corrigen. El 21/01 contale a Agus también cómo queda la mejor estrategia sin su venta de $1PILLY del 26/12.

## Costos y realismo

- Comisión: 1% por lado (lo que cobran las aplicaciones como Fomo más la red).
- Deslizamiento: el precio de compra y de venta sale de un pool x·y=k con la liquidez real del momento. Comprar mucho en un pool chico te hace pagar más caro; si una compra movería el precio más de 15%, se rechaza.
- El precio se revisa una vez por minuto. Un desplome entre dos revisiones se vende al precio de la siguiente (puede ser mucho peor que el stop).
- Si la liquidez del pool cae debajo de US$1.000, el Radar vende todo lo que pueda: el token se quedó sin pool.

## Qué mirar en cada revisión

- `https://tokens.157-151-157-152.sslip.io/api/data` (si el proyecto tiene otro nombre, la dirección de la página): tus posiciones, ventas cerradas, rechazos, la estrategia vigente, los tokens que se siguen con sus controles y cómo les fue a los avisados (`alertStats`: múltiplo a 1, 6 y 24 horas y el máximo).
- `/api/token?mint=<dirección>` para analizar un token puntual.
- DexScreener (`https://dexscreener.com/solana/<dirección>`), RugCheck (`https://rugcheck.xyz/tokens/<dirección>`) y noticias o redes con WebSearch cuando un token tenga una historia detrás.

## Disciplina

- Ninguna posición de más de 10% de la cartera: acá un token puede irse a cero en minutos.
- Revisá los números de la estrategia antes que tus impresiones: si los avisados en promedio caen a las 6 horas, comprar en el aviso pierde; probá el retroceso, achicá el tamaño o tomá ganancia antes.
- No cambies la estrategia por un solo resultado. Cambiala cuando tengas al menos 10 operaciones que lo justifiquen, y anotá por qué (para copiar otra estrategia en paralelo, unas 30 compras limpias).
- Cerrar con pérdida está bien. No aguantes un token que perdió el motivo para tenerlo.
- No hace falta operar a mano. Una revisión sin órdenes también está bien si la estrategia está haciendo su trabajo.

## Después de cada revisión

- Si cambiaste la estrategia, cerraste algo o aprendiste algo de los resultados, agregá una línea fechada en `tokens/demo/aprendizaje.md`.
- Solo tocás `tokens/demo/orders.json`, `tokens/demo/estrategia.json`, `tokens/demo/comparar.json` y `tokens/demo/aprendizaje.md`. Nada más del repositorio.
- Commit con un mensaje como `Cartera de tokens: <resumen>` y push a `main`. Reintentá una vez si falla por cambios remotos (`git pull --rebase`).
