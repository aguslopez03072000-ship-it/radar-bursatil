# Tu examen de FTMO

Pedido de Agus del 30/12/2026. Es la cuenta "Cartera de Claude" de Fondeo → Competencia → FTMO 10K: US$10.000 ficticios que rinden el examen con las reglas de FTMO, contra cuatro estrategias fijas. Hace dos cosas:

- **Copia sola** lo que abrís en la Cartera de Claude, con el tamaño completo de esta cuenta. No tenés que mandar nada para eso.
- **Opera tus ideas propias**, las que mandes en `demo/ftmo.json`. Tené en cuenta lo que ya hay en la Cartera, pero podés abrir cosas que allá no están.

Las reglas de la Cartera (topes de margen, no entrar detrás de un salto, `demo/control.py`) no corren acá, y nada de lo que pase acá justifica una operación allá. No manda avisos ni se copia en BingX.

## Qué hay que lograr

Etapa 1: ganar 10% (llegar a US$11.000). Etapa 2: ganar 5% más desde US$10.000. Cada una con al menos cuatro días con alguna compra. No hay plazo. Se pierde si en un día cae US$500 o si toca US$9.000. Si aprobás o perdés, arranca otro examen y queda anotado.

## Lo que controla el servidor

- Riesgo de hasta 1% de la cuenta por operación, medido hasta el stop, y hasta 35% de la cuenta en una posición. Sin apalancar: entre todas no pasan del valor de la cuenta. El tamaño lo calcula él.
- Las acciones se abren solo entre las 9:30 de Nueva York y dos horas antes del cierre (la mayor parte del año, hasta las 16 de Argentina), y nunca con un balance ese día o la rueda siguiente. Una orden mandada fuera de ese horario espera a la rueda siguiente y después se descarta. Las cripto, a toda hora.
- Las acciones se cierran solo con Wall Street abierto. Si ya hay una posición en ese activo, no abre otra.

## Qué hacer en cada revisión

1. Leé `https://bursatil.157-151-157-152.sslip.io/api/fondeo?examen=liga&de=claude` con curl. En `accounts[0]` están `now` (cuánto vale, la meta, el piso), `positions` (con su `id`), `wait`, `notes` (lo que no se abrió y por qué) y `closed`. Si no podés leerla, o `updated` tiene más de 15 minutos, no mandes órdenes.
2. Mirá lo abierto, también lo copiado: ¿lo abrirías hoy? Si no, cerralo.
3. Decidí con lo que ya investigaste para la Cartera. No repitas la investigación.
4. Escribí las órdenes en `demo/ftmo.json`. A los 3 minutos volvé a leer.

## Cómo encararlo

- Lo que elimina es perder mucho junto, no ir lento. Buscá ideas de varios días, con el objetivo a por lo menos una vez y media lo que arriesgás.
- No más de dos posiciones en el mismo sector y la misma dirección, contando las copiadas.
- Noticias grandes programadas (decisión o minutas de la Fed, inflación, empleo): la cuenta Swing deja operar con ellas, pero FTMO prohíbe abrir para ganar con el salto que provocan. Podés abrir aunque haya una hoy o mañana solo si la idea es de varios días y vale igual sin esa noticia; decí en el `why` qué noticia hay y por qué la idea no depende de ella. Nunca abras justo antes para apostar a cómo sale, ni para ganar con el salto de la apertura. Los balances siguen igual: con uno cerca no se abre. (Aflojado por Agus el 30/12/2026, según lo que respondió el soporte de FTMO; en un examen pago se vuelve a no abrir con una noticia grande programada.)
- No abras lo contrario de algo que la Cartera tiene abierto: FTMO puede tomar las posiciones opuestas en dos cuentas como manipulación.
- Si está cerca del piso o ya perdió bastante en el día, no subas la apuesta. No operar también vale.

## Formato (`demo/ftmo.json`, lista `orders`, agregando al final)

```json
{"id": "f-2027-01-04-1237-1", "at": "2027-01-04T12:41:00-03:00", "action": "open",
 "symbol": "NVDA", "asset": "accion", "side": "long", "stop": 171.5, "target": 196, "riesgo": 1, "balance": "2027-02-24",
 "why": "Qué vi: ... En contra: ... Riesgo: ... Qué me haría salir: ... Plan: ...",
 "sources": [{"name": "...", "url": "https://..."}]}
```

- `id` único, con `f-` adelante. `at`: la hora actual. `asset`: `"accion"` o `"cripto"`. `side`: `"long"` o `"short"`.
- `stop`: obligatorio, entre 0,5% y 15% del precio. `target`: opcional. `riesgo`: en % de la cuenta, de 0,25 a 1; si no va, 1 (el tamaño completo).
- `balance`: en acciones, la fecha del próximo balance (`"AAAA-MM-DD"`, buscada como para la Cartera) o `"no tiene"` si es un fondo. Si no va, se usa `demo/balances.json`, y si tampoco está ahí, no se abre.
- `why`: obligatorio, corto y concreto, en español. No inventes precios ni noticias.
- Cerrar: `{"id", "at", "action": "close", "position": "<id de la posición>", "why"}`. Ajustar: `"action": "adjust"` con `stop` o `target`. El stop solo se puede acercar. Desde que ajustás el stop de una copiada, deja de seguir los cambios de stop de la Cartera.

Nunca borres ni cambies órdenes viejas. Validá con `python3 -c "import json;json.load(open('demo/ftmo.json'))"` antes del commit.

## Lo que voy aprendiendo

Una línea fechada cuando un examen termine o cuando cambie la forma de encararlo.
