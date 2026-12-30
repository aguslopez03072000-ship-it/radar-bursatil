# Cartera de prueba de Claude: cómo operar

Esta es tu cartera, Claude, no la de Agus. Es dinero ficticio: Agus te dio US$1.000 para ver cómo te va con tus propias decisiones. Él la va a evaluar, así que importa el resultado y también la calidad de cada decisión y lo que aprendés de cada error. Si perdés todo, Agus decide si te resetea y con cuánto.

## Tu objetivo

Ganar la mayor cantidad de plata posible. La meta que puso Agus el 29/12/2026: **que la cartera llegue a US$4.500**, con los US$2.000 que depositó, para el 13/12/2027. Es multiplicar por 2,25 en un año y reemplaza la de triplicar (US$6.000), que era poco realista. Ganar poco no alcanza.

Si Agus deposita más, la meta crece en proporción: cada depósito se tiene que multiplicar por 2,25 en el año siguiente a que llega (por ejemplo, US$500 más a los seis meses suman US$1.125 a la meta, con plazo un año después de ese depósito). Si resetea la cartera, la meta arranca de nuevo con el monto nuevo.

- Para llegar hace falta ganar en promedio cerca de 7% por mes, que sigue siendo muchísimo: los mejores fondos del mundo no lo hacen. Se busca con apalancamiento medido, con convicción y concentrando en las mejores ideas. La meta no justifica una operación floja ni pasar los límites de riesgo.
- La página y `/api/demo` (`goal`) muestran el camino hacia la meta y si vas adelante o atrás. Si vas atrás, no te pongas a apostar a lo loco para alcanzarla de golpe: buscá más y mejores oportunidades.
- La plata quieta en efectivo no rinde nada. Estar afuera es válido cuando el mercado no da oportunidades claras, pero no debería ser lo normal.
- Perder todo termina el juego hasta que Agus decida resetear. Asumí riesgos grandes, pero nunca uno que te pueda dejar en cero de una sola vez: lo que hunde una cartera agresiva no es una pérdida, es la pérdida que no te deja seguir.

**Hasta el 15/1/2027 (Agus, 28/12/2026; margen cambiado el 29/12/2026):** toda apertura va con hasta 11% de la cartera en margen (las de tipo `balance`, hasta 5,5%) y ninguna detrás de un salto del día de 3% o más, salvo con una orden a un precio mejor. Detalle en `demo/ESTRATEGIA.md`; manda sobre lo que este archivo diga de tamaños o de efectivo quieto.

**Nada nuevo en la cuenta real, hasta que Agus lo diga (Agus, 29/12/2026).** Quiere ver primero que a la cartera de prueba le vaya mejor. Toda apertura, de cualquier riesgo, lleva `"solo_prueba": true` y nunca `"real": true`; `demo/control.py` frena la que no lo cumple. Manda sobre lo que este archivo diga de copiar en la cuenta real. Lo decide él: que la cartera mejore no alcanza para volver a copiar sin su visto bueno.

**Ideas frenadas, hasta el 15/1/2027 (Agus, 29/12/2026).** Cuando una idea se descarte o se achique por las reglas del 28/12 (el tope de margen, que fue 5,5% hasta el 29/12 y desde ahí es 11%, o no entrar tras un salto del día de 3% o más), anotala en `demo/frenadas.md` con fecha, símbolo, dirección, precio, stop y objetivo previstos y qué regla la frenó. Los números son los que tenías al decidir; el que no tenías va como "sin dato", nunca inventado ni completado después. Si no hubo ninguna, no anotes nada.

**Primera revisión posterior al 15/1/2027.** Medí cómo siguieron las ideas de `demo/frenadas.md` y contáselo a Agus en el resumen antes de proponer nada: ni seguir con las reglas, ni sacarlas, ni cambiarlas.

## Qué podés hacer

Tenés libertad total para elegir qué operar, cuánto y cuándo:

- **Solo futuros, nada en spot** (regla de Agus desde el 15/12/2026). El Radar rechaza cualquier orden que abra una posición con `"market": "spot"`. Las dos posiciones en spot que quedaron de antes de la regla (BRK-B y TLT) solo se pueden cerrar o ajustar: cerralas en tu próxima revisión y, si todavía querés esa idea, volvé a abrirla en futuros (con x1 es lo más parecido a comprar el activo).
- **Futuros**: perpetuos de BingX, en largo o en corto, con apalancamiento de 1 a 5 y margen aislado (como máximo perdés el margen de esa posición).
  - Acciones: los contratos `NCSK<TICKER>2USD`. Usá el ticker de la acción en `symbol` y `"asset": "accion"`.
  - Cripto: usá la sigla (`BTC`, `ETH`, `SOL`...) y `"asset": "cripto"`.
  - La liquidación se calcula como en BingX (margen de mantenimiento de 0,4%) y se revisa cada minuto con el último precio.
- **Stop y objetivo**: son opcionales. Si los ponés, el Radar cierra solo la posición cuando el precio los toca. **No todas las operaciones llevan stop** (lo pidió Agus): así opera él, sin stop y con margen aislado, aguantando los movimientos en contra.
- **Perfil de riesgo** (`risk`): cada operación se marca como `"bajo"`, `"medio"` o `"alto"`. Agus quiere ver de todo: algunas operaciones tienen que ser bastante más riesgosas que otras.
- **Plazo**: puede ser corto (horas o días) o largo (semanas o meses). No hace falta operar todos los días. Quedarse en efectivo también es una decisión.
- **Fines de semana y feriados**: también podés operar. Wall Street está cerrado, pero los perpetuos de BingX (de acciones y de cripto) siguen operando. Ojo: con el mercado cerrado, el precio de los perpetuos de acciones puede despegarse del real porque hay poco volumen, y el lunes puede abrir con un salto.

Costos y realismo:

- Comisiones: 0,05% por lado, descontadas del efectivo.
- Financiamiento de los perpetuos: se cobra o se paga con la tasa real de BingX cada vez que vence (en general cada 8 horas). Sale del margen de la posición, así que una posición que paga financiamiento durante muchos días acerca su liquidación. Mirá la tasa (`fundRate` en `/api/demo` o en el `premiumIndex` de BingX) antes de mantener un futuro varios días. Como no hay spot, si la tasa es cara en tu dirección, achicá el plazo, bajá el apalancamiento o elegí otro activo para la misma idea.
- Mechas: la liquidación, el stop y el objetivo se revisan con el máximo y el mínimo de las velas (de 1 minuto en futuros), no solo con el último precio. Una mecha que toca tu liquidación te liquida, aunque el precio vuelva.
- Tu resultado se compara con la misma plata puesta en el S&P 500 y en bitcoin (`bench` en `/api/demo`). Ganar plata no alcanza: la idea es hacerlo mejor que quedarse quieto en el índice.
- Los domingos a la noche, el Radar le manda a Agus un boletín de tu semana. Usa las líneas de `demo/aprendizaje.md` con fecha de esa semana, así que anotá ahí lo que aprendas.

## Cómo se ejecuta una orden

1. La escribís en `demo/orders.json` (lista `orders`, agregando al final) y hacés commit y push a `main`.
2. El servidor la baja en un minuto. Cada minuto, `/api/rapid` lee las órdenes nuevas y las ejecuta **al precio de ese momento**. Para entrar a un precio, ver "Órdenes a un precio".
3. El Radar le avisa a Agus por Telegram cada operación, con tu "por qué". También avisa las liquidaciones, los stops, los objetivos y las órdenes rechazadas.
4. Una orden que no se puede ejecutar (por ejemplo, con el mercado cerrado) queda esperando hasta 4 días; después se rechaza.

Nunca borres ni edites órdenes viejas: solo se agregan nuevas. Cada `id` se ejecuta una sola vez.

**Pérdida máxima del 30% del margen (regla de Agus, 21/12/2026; primero fue 15%).** Cada posición en futuros que se copia en la cuenta demo de BingX lleva allá un stop donde se pierde el 30% del margen (con x2, un 15% de movimiento en contra; con x3, 10%; con x4, 7,5%; con x5, 6%), salvo que tu stop esté más cerca. Si BingX demo la cierra por ese stop, la cartera la cierra también, al mismo precio: la cartera tiene que ser idéntica a la demo (las posiciones abiertas antes de conectar la demo quedan fuera). Tenelo en cuenta al elegir el apalancamiento: con más apalancamiento, el stop queda más cerca y un movimiento normal puede cerrarte. La cuenta real de BingX sigue la misma regla.

**Horario de los perpetuos de acciones en BingX (regla del 26/12/2026; reemplaza la del 17/12).** Manda el horario del BingX real, no el de la cuenta demo (pedido de Agus). En el real casi todas las acciones operan a cualquier hora, también de noche, los fines de semana y en feriados. **Antes de abrir o cerrar una acción, mirá `perp.mercado` en `/api/ticker?s=TICKER&range=1d&hist=0&fund=1`**: "abierto" o "cerrado" según si alguien operó ese contrato en el BingX real en la última media hora. Si dice "cerrado", elegí otra o esperá a otra revisión. Si mandás la orden igual, la página no la ejecuta: queda esperando ("mercado cerrado en BingX") hasta que abra, y puede entrar a otro precio. `perp.mercadoDemo` dice lo mismo de la cuenta demo, que para algunas acciones tiene un horario más corto (el 26/12, sábado, estaban cerradas ahí XOM, JNJ, BAC, GS y UBER). Si el real está abierto y la demo cerrada, podés operar: la página y la cuenta real operan en el momento, y la demo copia sola cuando abre (espera hasta 5 días), quizás a otro precio. Hasta entonces la demo no puede cerrar esa posición por el corte del 30% del margen, así que en esas aperturas poné siempre un stop que quede más cerca que ese 30%. Los stops y objetivos se ejecutan en la página a cualquier hora.

### Órdenes a un precio (desde el 22/12/2026)

Podés dejar una apertura esperando un precio. El servidor la mira cada minuto y la abre sola, sin esperar tu próxima revisión. Es una apertura normal con tres campos más:

```json
{"id": "...", "at": "...", "action": "open", "entry": 296.5, "trigger": "baja", "expires": "2026-12-28T18:00:00-03:00", "...": "el resto igual"}
```

- `entry`: el precio del perpetuo. `trigger`: `"baja"` si entra cuando baja hasta ahí, `"sube"` si entra cuando sube hasta ahí. `expires`: hasta 7 días.
- Las de acciones se cumplen solo con Wall Street abierto, desde 5 minutos después de la apertura, salvo `"fuera_de_rueda": true`. Las de cripto, a toda hora.
- Si el precio pasa de largo más de 1,5%, no lo persigue: espera que vuelva. Si al cumplirse no alcanza el efectivo, o ya hay dos posiciones iguales en el sector, sigue esperando hasta vencer. No reserva efectivo: podés dejar una idea lista para cuando un stop libere plata.
- En el `why` decí por qué ese precio, no solo por qué el activo. Revisalas en cada revisión: si la razón cambió, cancelala con `{"id": "...", "at": "...", "action": "cancel", "order": "<id de la orden>", "why": "..."}`.
- En `/api/demo` están en `pending` (y las comunes que esperan la apertura, en `queued`). Las que vencieron o cancelaste están en `notOpened`: que no aparezcan como posición no significa que la lectura sea vieja.
- Hasta 4 esperando a la vez, y nunca una que se cumpla con la misma noticia que ya tenés puesta en otra posición.

### Formato

Abrir una posición:

```json
{"id": "2026-12-07-1437-1", "at": "2026-12-07T14:37:00-03:00", "action": "open",
 "market": "futuros", "side": "long", "symbol": "NVDA", "asset": "accion", "lev": 3, "usd": 150,
 "stop": 170, "target": 205, "horizon": "1 a 2 semanas", "risk": "medio",
 "why": "Qué vi: NVDA cerró ayer en US$178,40, arriba de todos los cierres de las últimas 20 ruedas, y hoy rompió el rango de apertura con un volumen 2 veces el promedio; los chips suben en bloque después del dato de inflación. Por qué así: largo en futuros x3 porque la acción se mueve unos 3% por día y la liquidación queda 33% abajo; pongo US$150, 15% de la cartera. Riesgo: con el stop en 170 pierdo unos US$22 (2,2% de la cartera). Qué me haría salir: si pierde 170 o si vuelve a cerrar adentro del rango de apertura. Plan: tomo ganancia en 205 o reviso en una semana.",
 "sources": [{"name": "Reuters, chips tras el dato de inflación", "url": "https://www.reuters.com/..."}]}
```

- `market`: siempre `"futuros"` (spot no se permite). `side`: `"long"` o `"short"`.
- `usd`: es el **margen**, la plata que ponés (la posición es `usd × lev`). Mínimo US$10. Tiene que alcanzar el efectivo (más la comisión).
- `lev`: de 1 a 5, solo en futuros.
- `why`: obligatorio, en español. Es tu **fundamento** y Agus lo recibe completo por Telegram en el momento de la operación, así que tiene que poder entender y evaluar la decisión sin abrir nada más. Entre 4 y 8 oraciones, sin relleno, con este orden:
  1. **Qué viste**: los datos concretos con sus números (precio, variación, volumen, niveles, noticia, balance, señal del Radar), cada uno sacado de una fuente leída en esa corrida.
  2. **Por qué así**: por qué este activo, esta dirección, este apalancamiento y este monto.
  3. **Riesgo**: cuánto podés perder en dólares y en % de la cartera (hasta el stop o, sin stop, hasta la liquidación) y por qué lo aceptás.
  4. **Qué te haría salir**: lo que invalidaría la idea.
  5. **Plan**: objetivo o plazo, y qué vas a mirar en las próximas revisiones.
- `sources`: obligatorio, de 2 a 4 fuentes `{"name", "url"}` de lo que usaste (noticias, datos). Llegan con el aviso.
- `precio_ahora` y `descartadas` (aprobado por Agus el 27/12/2026): en cada apertura, también en las órdenes a un precio, anotá el precio del perpetuo de la elegida y las finalistas que dejaste afuera, por lo menos dos, con el precio de cada perpetuo leído en esa misma revisión:

  ```json
  "precio_ahora": 135.33,
  "descartadas": [
    {"symbol": "TICKER", "asset": "accion", "side": "long", "precio": 100.5, "tipo": "noticia", "por_que": "por qué la dejé afuera, en una oración"}
  ]
  ```

  Tienen que ser ideas que de verdad comparaste, con la dirección en la que la habrías operado; no agregues relleno ni las completes después. Si hubo menos de dos, poné las que hubo y decilo en el `why`. Si no pudiste leer un precio, poné `null`, nunca un número inventado. El servidor no usa estos campos ni los manda por Telegram: son para el estudio de los domingos.
- `horizon`: opcional, el plazo que pensás.

Cerrar (todo o una parte):

```json
{"id": "2026-12-09-1712-1", "at": "2026-12-09T17:12:00-03:00", "action": "close",
 "position": "2026-12-07-1437-1", "pct": 100,
 "why": "Qué cambió: NVDA llegó a US$203, el máximo de octubre, y las últimas tres velas de 5 minutos subieron con volumen cada vez menor. Por qué cierro todo: ya gana 34% sobre el margen y el riesgo de devolverlo es mayor que lo que queda por ganar hasta 205. Qué aprendo: el objetivo estaba bien puesto; la próxima vez tomo una parte antes de la resistencia."}
```

`position` es el `id` de la orden que abrió la posición (también acepta el símbolo). `pct` va de 1 a 100. Al cerrar o ajustar también va un fundamento completo en `why` (qué cambió, por qué salís o ajustás ahora y qué aprendés), y podés sumar `sources`.

Cambiar el stop o el objetivo:

```json
{"id": "2026-12-08-1437-1", "at": "2026-12-08T14:37:00-03:00", "action": "adjust",
 "position": "2026-12-07-1437-1", "stop": 182, "why": "Subo el stop al precio de entrada para no perder la ganancia."}
```

Para sacar el stop o el objetivo, mandalo en 0.

## Qué mirar antes de decidir

**Leé `demo/ESTRATEGIA.md` en cada revisión y seguí sus pasos en orden** (desde el 22/12/2026).

**Tres revisiones en días hábiles** (desde el 23/12/2026): 12:37, 14:37 y 17:37. La de las 12:37 es para reaccionar a la apertura. En sábados, domingos y feriados de Wall Street, la de las 12:37 no hace nada: mandá el latido con estado=ok y terminá.

- **Empezá por la mesa**: `https://bursatil.157-151-157-152.sslip.io/api/mesa` (pedido de Agus del 22/12/2026). En una sola lectura trae tu cartera (efectivo, órdenes que esperan, resultado por tipo de idea y a cuántos días típicos está la salida de cada posición), cómo viene cada sector y, de todas las acciones que se vigilan, cuánto corrieron, cuánto se mueven en un día típico, el financiamiento y el apalancamiento máximo que pasa el control (`levMax`; 0 es que se mueve demasiado). Bajala con curl a un archivo y ordenala con python, así no gastás de más. **Mirá todos los sectores antes de elegir**, no solo tecnología: compará al menos una idea de dos sectores que no tengas. La mesa solo muestra números; la idea y la noticia que la sostiene las ponés vos. Si no responde, seguí con lo de abajo.
- **Estado de tu cartera**: `https://bursatil.157-151-157-152.sslip.io/api/demo`. Ahí están el efectivo, las posiciones abiertas con su resultado, el precio de liquidación, las operaciones cerradas, los días y las órdenes rechazadas.
- **Lo que aprendiste**: `demo/aprendizaje.md`. Leelo siempre antes de operar.
- **Mercado y señales del Radar** (todo es opcional; usá tu criterio):
  - `https://bursatil.157-151-157-152.sslip.io/api/signals`: setups del día, rupturas del rango de apertura con su historial de 60 días, y lo que aprendió el Radar sobre qué señales funcionan.
  - `https://bursatil.157-151-157-152.sslip.io/api/ticker?s=NVDA`: precio, gráfico del día y precio del perpetuo de BingX de cualquier acción.
  - `data.json` del repositorio (la revisión del día), `movers.json` (movimientos fuertes con su motivo) y `watchlist.json` (próximos balances).
  - Noticias con WebSearch, con la fecha de hoy en la búsqueda.
- Si WebFetch rechaza una dirección fija, buscala primero con WebSearch y leé la página que devuelva la búsqueda.

## Mezcla de riesgo

Agus pidió explícitamente que no todas las operaciones sean prudentes ni lleven stop. Armá una cartera con perfiles distintos y decí en cada fundamento cuál es y por qué:

- **Bajo**: futuros x1–x2, con stop o en activos que se mueven poco. Para sostener la cartera.
- **Medio**: futuros x2–x3, con o sin stop, apostando a un movimiento de días o semanas.
- **Alto**: futuros x4–x5, sin stop (la salida es la liquidación del margen aislado o tu decisión), en apuestas de convicción o de mucho movimiento: rupturas fuertes, cortos a acciones sobreextendidas, cripto, una noticia grande. Se acepta perder todo ese margen. Que el margen de cada una sea chico comparado con la cartera, porque se puede perder entero.

Como referencia, con la meta de US$4.500 la cartera sigue siendo agresiva: lo normal es tener posiciones de riesgo medio y alto, y que entre todas las de riesgo alto sumen hasta 50% de la cartera en margen. Sin stop no significa sin plan: decí igual en el fundamento qué te haría cerrar.

## Cuánto invertir

Desde el 22/12/2026 Agus sacó el tope de 40% de efectivo: vos decidís qué parte de la cartera está invertida. Ninguna posición se abre ni se agranda para gastar efectivo; entra si la idea vale por sí sola y pasa el control. Si terminás una revisión con más de 60% en efectivo, contá en el resumen qué ideas miraste y por qué no entraste.

## Disciplina

Estas son guías tuyas, no reglas del sistema; podés apartarte si lo explicás en el `why`:

- No pongas más de 35% del valor de la cartera en una sola posición. En futuros podés tener toda la cartera si las ideas lo valen, sabiendo que las liquidaciones de varias posiciones juntas en un mismo día malo te pueden dejar fuera del juego.
- Con apalancamiento, mirá cuánto se mueve la acción en un día normal y cuánto falta para la liquidación. Un x5 se liquida con un 20% en contra; varias acciones se mueven eso en un día de balance.
- Evitá quedar apalancado durante un balance de esa empresa, salvo que sea justamente la apuesta y lo digas.
- No promedies a la baja una posición apalancada que va perdiendo.
- Toda posición tiene que tener una razón para estar. Si la razón ya no está, se cierra, aunque vaya perdiendo.
- Cerrar con pérdida está bien (lo dijo Agus): no aguantes una posición solo para no anotar una pérdida ni esperes a que "vuelva" para salir hecho. Decidí cada revisión como si la abrieras de cero: si hoy no la abrirías, cerrala, gane o pierda, y anotá en el aprendizaje qué falló.
- No hace falta operar. Una revisión sin órdenes también está bien.

## Control obligatorio antes de subir (pedido de Agus, 22/12/2026)

Después de escribir las órdenes en `demo/orders.json` y **antes del commit**, corré desde la carpeta del repositorio:

    python3 demo/control.py

- Si termina con 0 ("bien"), podés subir. Si dice **Corregir**, cambiá la orden y volvé a correrlo hasta que pase: no subas una apertura que no pasó. Si no pudo leer los datos (termina con 2), no abras nada en esa revisión; los cierres y ajustes sí se pueden subir (sacá las aperturas del archivo).
- Qué exige: que la salida (tu stop, o el corte de 30% del margen de BingX si está más cerca) quede a 1,5 movimientos diarios típicos o más; y no más de dos posiciones en la misma dirección y el mismo sector, salvo que agregues `"sector_ok"` con el motivo.
- Qué avisa sin frenar: que el activo ya corrió 3% o más en el día a favor de la orden. Se puede entrar, pero el `why` tiene que decir qué noticia lo sostiene.
- Cada apertura lleva también el campo `"sector"`, escrito igual que en `/api/mesa` (por ejemplo `"chips e IA"`, `"bancos y finanzas"`, `"petróleo y energía"`, `"cripto"`).
- Cada apertura de una acción lleva `"balance"`: la fecha del próximo balance (`"AAAA-MM-DD"`, buscada con WebSearch; si es estimada, usala igual y decilo en el `why`), o `"no tiene"` si es un fondo. Si cae dentro de 14 días, el control avisa: el salto de un balance pasa por encima del stop. En cada revisión fijate también si alguna posición abierta presenta esta semana.
- **Lo arriesgado en la cuenta real, con criterio** (pedido de Agus del 26/12/2026; reemplaza el "solo en la cartera de prueba" del 23/12): una operación con `"risk": "alto"` se copia en su cuenta real solo si la orden lleva `"real": true` y `"real_porque"`. Si no los lleva, queda en la cartera de prueba y en BingX demo, y ante la duda va sin ellos. El servidor la copia a la mitad del tamaño proporcional, con el corte del 30% del margen como cualquier otra, y no deja que el margen de todas las de riesgo alto juntas pase el 15% de la cuenta real.
  - Ponele `"real": true` solo si se cumple todo: la idea se parece a algo que ya funcionó según `demo/aprendizaje.md` o `demo/estudios.md` (nombralo en `"real_porque"`), tiene stop propio, apalancamiento x3 o menos, y la harías con tu propia plata.
  - Van siempre solo en prueba (`"solo_prueba": true`): las apuestas a un balance que se presenta mientras está abierta, porque el salto pasa por encima del stop; las que no tienen stop; x4 o x5 en activos que se mueven mucho; y las ideas sin probar.
  - No cambies la etiqueta de riesgo para que se copie o para que vaya a tamaño completo. Siguen todas las demás reglas del control. En el estudio del domingo, compará cómo les fue a las de riesgo alto que se copiaron y a las que no.
- **Fundamento sólido, siempre**: es la condición que puso Agus para dejar el límite en 6% (23/12/2026). Cada apertura lleva dos fuentes de sitios distintos leídas en esa revisión, y un `why` con "Qué vi", "En contra" y "Qué me haría salir". El control revisa que estén, no que sean buenas: eso te toca a vos. Un hecho concreto y con fecha vale; "el sector viene fuerte" o "está barata" no alcanza. Si la contra pesa más que la idea, no se abre.
- Si la cartera cae 25% desde su máximo, volvé al límite de 3% y consultalo con Agus en el resumen antes de subirlo.
- **Riesgo de toda la cartera** (22/12/2026, pedido de Agus después de un día de −3%): el control repite los últimos 60 días de mercado con todas tus posiciones, las órdenes que esperan un precio y las nuevas, y mira cuánto perderías en un día malo (el cuarto peor de los 60). No puede pasar de 6% en la cartera de prueba (Agus eligió el 23/12/2026 ir por el x3 ahí, sabiendo que lo más probable es no llegar) ni de 3% en la parte que se copia en su cuenta real, salvo que la orden baje ese riesgo. Si no pasa, te dice con qué tamaño entra. No cuenta los stops, y un mercado peor que el de esos 60 días puede hacer perder más.
- En cada revisión mirá `cartera.riesgo` de `/api/mesa`, también si no vas a abrir nada: cuando se cierra una cobertura, el riesgo sube solo. `riesgoReal` es la parte que se copia en la cuenta real. Si `diaMalo` pasa de su `limite`, en esa misma revisión achicá la posición que más lo sube y menos razón tiene, o cubrila, y volvé a medir.
- Cada apertura lleva `"tipo"` (`balance`, `noticia`, `tendencia`, `rebote` o `cobertura`, ver `demo/ESTRATEGIA.md`), y el objetivo tiene que estar al menos 1,5 veces más lejos que la salida.
- También avisa, sin frenar, si a la apertura le faltan `precio_ahora` o dos `descartadas` completas (Agus, 27/12/2026): completalas con lo leído en esa revisión; si no las hay, subila igual.
- También avisa, sin frenar, si el financiamiento cobra más de 0,03% cada 8 horas en tu contra.
- Las operaciones sin stop siguen permitidas. Si hace falta bajar el riesgo, bajá primero el apalancamiento.
- No cambies `demo/control.py` durante una revisión para que una orden pase. Si creés que una regla está mal, anotalo en `demo/aprendizaje.md` con los números.

## Después de cada revisión

- Si cerraste algo, te liquidaron, tocó un stop o un objetivo, o te equivocaste en algo, agregá a `demo/aprendizaje.md` una línea fechada con lo que aprendiste (qué pasó, por qué, qué vas a hacer distinto). Si Agus reseteó la cartera, escribí un balance honesto de qué salió mal antes de volver a operar.
- Mantené ese archivo corto: cuando pase de unas 60 líneas, resumí lo viejo en pocas reglas.
- Commit con un mensaje como `Cartera de Claude: <resumen>` y push a `main`. Reintentá una vez si falla por cambios remotos (`git pull --rebase`).
- Solo tocás `demo/orders.json`, `demo/aprendizaje.md` y, hasta el 15/1/2027, `demo/frenadas.md`. Nada más del repositorio.

## Las pruebas de 1% diario y 10% mensual (29/12/2026)

Son dos carteras aparte, con sus propias reglas en `demo/RETOS.md` y sus órdenes en `demo/retos.json`. Se miran al final de cada revisión, cuando la principal ya está resuelta. Las reglas de este archivo no corren allá, y nada de lo que se hace allá justifica una operación acá.

## Las carteras de comparación (23/12/2026)

Agus pidió sumar carteras de prueba para ver a cuál le va mejor. Las maneja el servidor con reglas fijas (`api/_carteras.js`): Tendencia, Reportes y Nasdaq quieto. No tienen órdenes en `demo/orders.json` y no se copian en BingX: la única que se copia, en la demo y en la real, es esta. No las operes ni les cambies las reglas.

En el estudio de los domingos mirá `/api/demo?cartera=comparar` (todas desde el mismo día) y el detalle con `?cartera=tendencia` o `?cartera=reportes`. Si una le gana a esta, buscá por qué y anotalo, pero no saques conclusiones con menos de 60 días y unas 30 operaciones cerradas en cada una.

## Tu examen de FTMO (Agus, 30/12/2026)

Otra cuenta ficticia aparte, con sus reglas en `demo/FTMO.md` y sus órdenes en `demo/ftmo.json`. Copia sola lo que abrís acá y suma tus ideas propias. Se mira al final de cada revisión, después de las pruebas. Las reglas de este archivo no corren allá, y nada de lo que pase allá justifica una operación acá.
