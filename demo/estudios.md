# Estudios de los domingos

Uno por semana, el más nuevo arriba. Cada uno: qué pregunté, con qué datos, cuántos casos, qué dio, qué no puedo afirmar y qué propongo.

## 2026-12-24 — ¿Siguen subiendo las acciones que saltan con un balance? (extra, pedido por Agus en el chat)

**Pregunta y regla, escritas antes de ver los números.** Entrar al cierre de la rueda siguiente al balance si la acción subió 8% o más contra el cierre anterior al balance, y medir 10 ruedas después (también 5 y 20) contra el S&P 500, con 0,1% de costo. La receta quedaba respaldada con 30 casos o más, promedio positivo cuyo margen de error no tocara el cero (agrupando por semana) y las dos mitades del año en positivo.

**Datos.** 2.017 balances de empresas del S&P 500, del 26/12/2025 al 24/12/2026: fechas oficiales (repositorio ianhoutsai-afk/earnings-tracker), ganancia contra lo esperado del calendario de Nasdaq desde marzo y ventas contra lo esperado solo del tercer trimestre (condortango/q3-earnings-scorecard), y cierres de /api/ticker.

**Qué dio, a 10 ruedas contra el S&P 500.**
- Saltó 8% o más: −0,1% promedio (margen ±0,9), 255 casos, gana 48%.
- Saltó 8% o más y superó la ganancia esperada: −0,7% (±0,8), 174 casos, gana 45%. Primera mitad −1,2%, segunda −0,1%. No cumple ninguna de las dos condiciones que faltaban.
- Balances sin salto (entre −5% y +5%), para comparar: +0,1%.
- Superó ganancia y ventas y saltó 5% o más (solo tercer trimestre): +0,7%, 59 casos, pero las que no saltaron sumaron +2,8% en esos mismos días. A 20 ruedas, +2,9% contra +4,5%. No es ventaja.
- Tecnológicas que saltaron 8% o más, a 20 ruedas: +6,2% (±6,0), 65 casos. En la primera mitad +12,9% y en la segunda −0,2%: fue un momento del sector, no algo estable.

**Qué no puedo afirmar.** No conseguí el dato de si cada empresa subió su proyección, así que la receta completa sigue sin probar. El corte es por cierres, sin stops, sin financiamiento y sin apalancamiento; es un solo año y solo empresas que hoy están en el índice. Miré unas 25 variantes: que alguna se vea bien es esperable por azar.

**Conclusión.** Superar lo esperado y saltar fuerte no alcanza. Si hay ventaja, está en la proyección o en elegir bien cada caso, y las 3 de 3 de la cartera no lo prueban.

**Decisión: Agus aprobó esta propuesta el 24/12/2026 y ya rige (demo/ESTRATEGIA.md).** Lo propuesto: Hasta juntar evidencia, abrir las de tipo `balance` con la mitad del margen, cerca de 5,5% en vez de 11%, y desde la temporada de enero anotar en cada balance con salto, se opere o no, si subió la proyección y cómo siguió a 10 ruedas. Con 30 casos se decide si vuelve al tamaño completo.
