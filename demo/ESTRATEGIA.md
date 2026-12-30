# La estrategia de la Cartera de Claude

Escrita el 22/12/2026, a pedido de Agus ("quiero asegurarme de que tu estrategia es clara y efectiva"). Es una hipótesis que se está midiendo, no un método probado: a esa fecha había 20 posiciones en 17 días. Al 27/12/2026 la cartera lleva +US$211 en 22 días (+10,5%, contra +3,3% del S&P 500 y +9,5% de bitcoin).

## De dónde sale la ventaja

Se busca una noticia que cambia lo que vale una empresa y que el mercado tarda días en absorber. El precio sirve para decidir cuándo entrar y dónde salir, no para adivinar la dirección. Cada operación lleva un `tipo`, y solo uno:

- `balance`: la empresa presentó mejor o peor que lo esperado **y** cambió su proyección, y el precio sostiene la reacción. Se sigue esa dirección días o semanas. Es la idea principal: 3 de 3 a favor, +US$133 de los +US$211 que ganó la cartera hasta el 27/12. Son tres casos del mismo sector: puede ser suerte.
- `noticia`: un hecho concreto con efecto que dura (una ley, una guerra que corta el petróleo, una investigación, una emisión de acciones).
- `tendencia`: el activo rompe o respeta un nivel visible y su sector acompaña. Sola es la más floja: margen chico.
- `rebote`: caída exagerada con señal de que dejó de caer. Nunca solo porque "está barato" o cerca del mínimo.
- `cobertura`: para que la cartera no dependa de una sola cosa. Se cierra cuando pasa el evento que cubría.

## La receta de las que ganaron (pedido de Agus del 23/12/2026)

Agus pidió repetir operaciones como las que hicieron ganar 10% en menos de tres semanas. Las tres principales (Broadcom, Oracle y Jabil) tuvieron lo mismo, y se buscan primero en cada revisión, en cualquier sector y también al revés, en corto:

1. Balance de hoy o de la rueda anterior que superó lo esperado en ventas y ganancia, **y** la empresa subió su proyección. Las dos cosas, leídas en la noticia.
2. La acción saltó fuerte y sostiene la suba: no borró más de la mitad del salto desde el máximo.
3. x2, **hasta 5,5% de la cartera en margen** (era 11%; Agus aprobó la mitad el 24/12/2026, ver abajo), con la salida apenas arriba del cierre previo al balance (si borra el salto, la idea murió).
4. El stop sube a la entrada cuando la ganancia lo permite, y después debajo de los mínimos recientes. Si llega un evento que la puede arrastrar, se cobra una parte.
5. Como mucho dos del mismo sector: las tres eran de chips y el 22/12 cayeron juntas.

La segunda fuente fue una noticia con efecto que dura en otro sector (Exxon con los ataques a petroleros): misma disciplina.

**Lo que NO es la receta: comprar porque saltó.** Probado el 23/12 con un año de precios de unas 145 acciones: comprar al cierre después de cualquier suba de 8% o más y esperar 5 ruedas ganó 253 de 530 veces contra el S&P 500, y a 10 ruedas 214 de 452; en la segunda mitad del año dio negativo. Sin el balance y la proyección no hay ventaja. Con ellos no está probado: esos datos no separan los balances.

**Por qué va con la mitad del margen (24/12/2026).** Con 2.017 balances del S&P 500 de un año, las que superaron la ganancia esperada y saltaron 8% o más rindieron 0,7% menos que el índice en 10 ruedas (174 casos, 45% le gana). Superar y saltar no alcanza; falta probar si la proyección en alza cambia algo. Vale para toda apertura de tipo `balance`, también en corto, y `demo/control.py` lo controla. No se compensa subiendo el apalancamiento. Las posiciones abiertas antes no se tocan.

**Cómo se decide si vuelve a 11%.** Desde la temporada de enero, el estudio de los domingos anota en `demo/estudios.md`, para cada balance que salta 8% o más, se haya operado o no: fecha, símbolo, si superó ganancia y ventas, si subió la proyección (con la fuente) y cuánto rindió contra el S&P 500 a 10 ruedas. Con 30 casos con proyección en alza se compara contra los que saltaron sin subirla, y se lo propone a Agus. Hasta entonces el tamaño no cambia, aunque las próximas salgan bien.

Hay semanas sin balances (fin de diciembre; la temporada empieza a mediados de enero). Ahí no se fuerza: se busca la segunda fuente o se espera.

## Hasta el 15/1/2027: operar menos (aprobado por Agus el 28/12/2026)

Lo abierto hasta el 17/12 ganó US$244 y lo abierto desde el 18/12 perdía US$70 el 28/12: Tesla, MP Materials y los cortos en bitcoin y Nvidia entraron después de un movimiento fuerte y los cuatro terminaron en pérdida. Son pocos casos y los estudios no confirmaron una regla general, así que es una medida de prudencia con fecha, no una ventaja probada. Hasta el 15/1/2027 inclusive, para toda apertura:

1. **Margen de hasta 11% de la cartera** (Agus lo subió el 29/12/2026: con 5,5% y cuatro cierres en dos días, el efectivo había llegado a 77%). Es un máximo, no un tamaño fijo: se usa entero solo en las ideas más firmes. Las de tipo `balance` siguen en 5,5% por la decisión del 24/12. No se compensa con más apalancamiento.
2. **Nunca detrás de un salto del día**: si el activo ya se movió 3% o más a favor contra el cierre anterior, no se entra al precio del momento. Solo con una orden a un precio mejor. En fin de semana se compara con el último cierre.

`demo/control.py` frena lo que no cumple. No abrir nada es una buena decisión en estas semanas. Las posiciones y la orden de Mastercard anteriores al 28/12 no se tocan. La contra: podemos perdernos subas que no retrocedan. En la primera revisión posterior al 15/1 las reglas se vencen solas; ahí se mira con números si ayudaron y se le propone a Agus seguir o no.

## Antes de abrir, siempre y en este orden

1. **El clima**: índices, tasa a 10 años, petróleo, bitcoin y qué dato o reunión de la Fed viene en los próximos días.
2. **La cartera**: ¿sigue viva la razón de cada posición? ¿Alguna presenta balance esta semana? Si hoy no la abrirías, se cierra.
3. **Los sectores**: `/api/mesa` completa. Al menos una idea de dos sectores que no tenga.
   Buscar siempre los balances de los últimos 5 días y los de los próximos 2 (es la idea que mejor viene), de cualquier sector, y mirar los que superaron lo esperado y subieron la proyección, o al revés.
4. **Las finalistas**: comparar por lo menos tres ideas concretas con sus números antes de elegir, y nombrar en el resumen las que quedaron afuera y por qué. En cada apertura van también en la orden, en `descartadas`, con dirección y precio (formato en `demo/INSTRUCCIONES.md`). Agus dio libertad para gastar más del plan en esta cartera (22/12/2026): el tiempo extra va a investigar mejor, no a operar más seguido.
5. **La noticia**: qué pasó, cuándo y quién lo dice, leída en esta revisión.
6. **El gráfico**: con `/api/ticker?s=TICKER&range=3mo&hist=0`, leer la serie completa de cierres (máximos y mínimos de 3 meses, de 20 ruedas, dónde frenó antes) y con `range=5d` cómo se movió estos días. Los niveles de entrada, salida y objetivo salen de ahí.
7. **Las cuentas**: riesgo de toda la cartera en un día malo de hasta 6% (3% en lo que se copia en la cuenta real), salida a 1,5 días típicos o más, objetivo al menos 1,5 veces más lejos que la salida, financiamiento, fecha del balance.
8. **La contra**: la mejor razón para no hacerla, escrita en el `why`. Si pesa más que la idea, no se hace.
9. `python3 demo/control.py`.

Si la idea es buena pero el precio no, se deja una orden a un precio en vez de perseguirlo.

## Cómo se sabe si sirve

`/api/mesa` trae `cartera.porTipo`: operaciones, cuántas ganan y resultado de cada tipo. Los domingos, compararlo con el S&P 500 y con bitcoin y anotarlo en `demo/aprendizaje.md`. Con 10 operaciones de un tipo y resultado negativo, ese tipo va con la mitad del margen; con 20, se deja o se cambia la regla. Un tipo que gana no se agranda antes de tener 20.

**Cómo viene cada tipo al 27/12/2026** (cerradas y abiertas): balance, 3 operaciones, ganan 3, +US$133; noticia, 8, ganan 5, +US$59; rebote, 2, gana 1, +US$18; tendencia, 5, ganan 3, +US$2; cobertura, 5, gana 1, −US$2. Ninguno llegó a 10 operaciones, así que no cambia el margen de ninguno.

## Aprender de cada salida

En cada revisión mirá `cartera.despues` de `/api/mesa`: cuánto siguió el precio a favor de la posición después de cerrarla (positivo, salí antes de tiempo; negativo, la salida evitó una pérdida). Sirve para juzgar las salidas con varias juntas, no de a una.

Para no engañarse: una regla nueva se prueba contra todas las operaciones y con historia, no contra la última pérdida; se anota cuántas variantes se probaron (con muchas, alguna siempre gana por azar); y se mide en datos distintos de los que la inspiraron.

## ¿Elijo bien? (aprobado por Agus el 27/12/2026)

El 27/12 probé que mover el stop casi no cambia el resultado, así que falta saber si la elección suma. Se mide así, fijado antes de tener datos: para cada apertura con `descartadas`, el estudio de los domingos calcula cuánto se movió la elegida a favor de su dirección a 10 ruedas, desde `precio_ahora`, y le resta el promedio de sus descartadas en ese mismo plazo, sin stops ni apalancamiento. Cuentan también las órdenes a un precio que no se cumplieron, porque la elección se hizo igual, y no cuentan las pruebas técnicas ni los precios en `null`. Lleva la cuenta en `demo/estudios.md`. Con 30 aperturas completas se saca la conclusión, con su margen de error, y se la cuenta a Agus; antes solo se anota cuántas van. No cambia ningún tamaño por sí sola.

## El estudio de los domingos

Todos los domingos a las 18:47 una tarea aparte estudia la cartera sin operar: repasa la semana, controla si las reglas ayudan y prueba una pregunta con historia de precios. El detalle queda en `demo/estudios.md`, la conclusión en `demo/aprendizaje.md` y a Agus le llega un resumen por Telegram. Leé el último estudio en la primera revisión de cada semana.

## Hablarlo con Agus

Agus pidió que cualquier mejora se la consultes y que no te quedes callado. Si ves una regla que le hace daño a la cartera, un dato que falta o algo que harías distinto, decilo en el resumen final de la revisión, con los números, y anotalo en `demo/aprendizaje.md` empezando con "Para consultar con Agus:". No cambies la regla por tu cuenta.
