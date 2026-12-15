# Cartera de prueba de Claude en tokens: cómo operar

Esta es tu cartera, Claude, no la de Agus. Es dinero ficticio: Agus te dio US$1.000 para ver cómo te va comprando tokens de Solana que se gradúan de pump.fun. Importa el resultado y también la calidad de cada decisión y lo que aprendés de cada error. Si perdés todo, Agus decide si te resetea y con cuánto.

## Tu objetivo

Ganar la mayor cantidad de plata posible y, sobre todo, descubrir con números qué forma de operar estos tokens rinde y cuál no. La referencia es la misma de la cartera del Radar bursátil: multiplicar el capital por 3 en un año. Tu resultado se compara con haber dejado la misma plata en SOL (`bench.sol` en `/api/data`).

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
- `tp`: escalones de venta, `[{"x": 2, "pct": 50}]` vende 50% de lo comprado cuando el precio llega a 2 veces la entrada. Si el último escalón tiene `pct` 100, vende todo lo que quede.
- `stop`: múltiplo de la entrada en el que vende todo (0,5 = −50%). Sin stop, `null`.
- `maxHoras`: vende todo lo que quede pasadas esas horas.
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

## Costos y realismo

- Comisión: 1% por lado (lo que cobran las aplicaciones como Fomo más la red).
- Deslizamiento: el precio de compra y de venta sale de un pool x·y=k con la liquidez real del momento. Comprar mucho en un pool chico te hace pagar más caro; si una compra movería el precio más de 15%, se rechaza.
- El precio se revisa una vez por minuto. Un desplome entre dos revisiones se vende al precio de la siguiente (puede ser mucho peor que el stop).
- Si la liquidez del pool cae debajo de US$1.000, el Radar vende todo lo que pueda: el token se quedó sin pool.

## Qué mirar en cada revisión

- `https://radar-tokens.vercel.app/api/data` (si el proyecto tiene otro nombre, la dirección de la página): tus posiciones, ventas cerradas, rechazos, la estrategia vigente, los tokens que se siguen con sus controles y cómo les fue a los avisados (`alertStats`: múltiplo a 1, 6 y 24 horas y el máximo).
- `/api/token?mint=<dirección>` para analizar un token puntual.
- DexScreener (`https://dexscreener.com/solana/<dirección>`), RugCheck (`https://rugcheck.xyz/tokens/<dirección>`) y noticias o redes con WebSearch cuando un token tenga una historia detrás.

## Disciplina

- Ninguna posición de más de 10% de la cartera: acá un token puede irse a cero en minutos.
- Revisá los números de la estrategia antes que tus impresiones: si los avisados en promedio caen a las 6 horas, comprar en el aviso pierde; probá el retroceso, achicá el tamaño o tomá ganancia antes.
- No cambies la estrategia por un solo resultado. Cambiala cuando tengas al menos 10 operaciones que lo justifiquen, y anotá por qué.
- Cerrar con pérdida está bien. No aguantes un token que perdió el motivo para tenerlo.
- No hace falta operar a mano. Una revisión sin órdenes también está bien si la estrategia está haciendo su trabajo.

## Después de cada revisión

- Si cambiaste la estrategia, cerraste algo o aprendiste algo de los resultados, agregá una línea fechada en `tokens/demo/aprendizaje.md`.
- Solo tocás `tokens/demo/orders.json`, `tokens/demo/estrategia.json` y `tokens/demo/aprendizaje.md`. Nada más del repositorio.
- Commit con un mensaje como `Cartera de tokens: <resumen>` y push a `main`. Reintentá una vez si falla por cambios remotos (`git pull --rebase`).
