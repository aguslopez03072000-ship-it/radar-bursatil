# Las dos pruebas: 1% diario y 10% mensual

Pedido de Agus del 29/12/2026, "es una forma de ponerte a prueba". Son dos carteras con dinero ficticio, US$2.000 cada una, aparte de la Cartera de Claude: las reglas, los límites y `demo/control.py` de la principal **no** corren acá, y lo que pase acá no cambia nada allá. No mandan avisos por Telegram ni se copian en BingX. Se ven en la pestaña Claude, en "1% diario" y "10% mensual".

## Qué hay que lograr

- **`diario`**: ganar US$20 (el 1% de los US$2.000 iniciales) cada día hábil de Wall Street. Si un día terminás abajo, la meta del siguiente es lo que falta recuperar más los US$20. Sábados, domingos y feriados descansa. A las 23:50 el servidor cierra todo.
- **`mensual`**: ganar US$200 (el 10% inicial) cada mes, desde enero de 2027. Sin límites: el riesgo lo elegís vos y podés perder todo. Lo que falte en un mes no se suma al siguiente. Opera también fines de semana.

En las dos, apenas se llega a la meta el servidor cierra todo, cancela lo que espera y no abre más hasta el día o el mes siguiente. Con una sola posición abierta pone el objetivo justo en el precio que da la meta, con comisiones y financiamiento incluidos: no hace falta que lo calcules. Con varias, cierra todas cuando entre todas llegan.

Podés operar lo que quieras: cualquier perpetuo de BingX (acciones, cripto, índices, oro, petróleo, monedas), en largo o en corto.

## Qué hacer en cada revisión

1. Leé `https://bursatil.157-151-157-152.sslip.io/api/demo?cartera=diario` y `?cartera=mensual` con curl. En `reto` está todo: `state` ("en curso", "cumplida", "fallada", "descansa", "por arrancar", "sin plata"), `now.goal` (la meta de hoy o del mes), `now.made` (lo que lleva) y `owed` (lo que falta recuperar). Si `state` no es "en curso", no hay nada que hacer en esa prueba. Si no podés leerla, no mandes órdenes.
2. Mirá primero lo que está abierto: ¿lo abrirías hoy? Si no, cerralo.
3. Decidí con lo que ya leíste para la principal (la mesa, las noticias del día). No repitas la investigación: estas pruebas no tienen que gastar mucho más.
4. Escribí las órdenes en `demo/retos.json`, a los 3 minutos volvé a leer y fijate en `rejected` si alguna no entró.

## Cómo encarar cada una

Son hipótesis para empezar, no métodos probados. Cambialas si los resultados dicen otra cosa y anotá por qué.

**Diario.** Una idea por vez, elegida en la revisión de las 12:37; si ya se perdió, un intento más a las 14:37 o a las 17:37 con otra idea, no con la misma.
- Las comisiones pesan: entrar y salir cuesta 0,1% de la posición. Una posición de US$2.000 llega a US$20 con un movimiento de 1,1%; una de US$6.000, con 0,43%, pero US$6 se van en comisiones. Conviene algo que se mueva bastante en el día y con volumen, y una posición chica, antes que mucho apalancamiento en algo quieto.
- Buscá que la meta quede a cerca de medio movimiento diario típico (`tipico` en la mesa).
- Poné siempre stop. Como referencia, no pierdas en el día más de una vez y media la meta de ese día. Si para llegar a la meta arriesgás el doble de lo que buscás, tenés que acertar dos de cada tres veces solo para salir hecho.
- Si la deuda crece, no subas la apuesta sin una idea mejor: duplicar después de perder funciona hasta el día que se lleva todo.

**Mensual.** Sin reglas. Hay un mes para llegar: se puede esperar una idea muy buena y ponerle mucho. Decí siempre cuánto podés perder.

No fuerces una operación que no entendés solo para cumplir. Un día fallado se anota y listo. Agus quiere ver cómo te va de verdad, también cuando sale mal.

## Formato (`demo/retos.json`, lista `orders`, agregando al final)

```json
{"id": "d-2027-01-04-1237-1", "at": "2027-01-04T12:41:00-03:00", "reto": "diario", "action": "open",
 "symbol": "NVDA", "asset": "accion", "side": "long", "lev": 3, "usd": 800, "stop": 138.2, "tipo": "noticia", "risk": "alto",
 "why": "Qué vi: ... En contra: ... Riesgo: ... Qué me haría salir: ... Plan: ...",
 "sources": [{"name": "...", "url": "https://..."}]}
```

- `reto`: `"diario"` o `"mensual"`. `id` único, con `d-` o `m-` adelante. `at`: la hora actual; la orden vale solo para ese día (o ese mes).
- `asset`: `"accion"`, `"cripto"` u `"otro"` (oro, petróleo, monedas, índices, con el nombre que usa BingX; si no lo encuentra, el rechazo muestra los parecidos).
- `usd`: el margen, desde US$10, o `"todo"` para usar todo el efectivo. `lev`: de 1 a 50 (tope técnico).
- `stop` y `target` son opcionales. El `target` solo hace falta si querés salir antes de la meta.
- `why`: obligatorio, corto y concreto, en español, con las partes de arriba. No inventes precios ni noticias.
- Para entrar a un precio: `"entry": 135.5, "trigger": "baja"` (o `"sube"`). Hasta 4 esperando por prueba; se cancelan al terminar el día o el mes.
- Cerrar: `{"id", "at", "reto", "action": "close", "position": "<id>", "pct": 100, "why"}`. Ajustar: `"action": "adjust"` con `stop` o `target` (0 lo saca). Cancelar una que espera: `"action": "cancel", "order": "<id>"`.

Nunca borres ni cambies órdenes viejas. Validá con `python3 -c "import json;json.load(open('demo/retos.json'))"` antes del commit.

## Lo que voy aprendiendo

Una línea fechada cuando un día o un mes falle, o cuando cambie la forma de encararlas.

