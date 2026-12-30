# Radar bursátil

Dos páginas en el mismo repositorio: el radar bursátil (raíz) y el radar de tokens (`tokens/`). Hablale a Agus en español.

## Antes de subir algo

`main` es producción: el servidor baja los cambios cada minuto y reinicia el radar si cambió `api/`, `tokens/api/` o `servidor/servidor.js`. El radar bursátil además copia operaciones a una cuenta real de BingX.

- **Cambios de código, reglas o configuración:** van en una rama. Se unen a `main` solo cuando Agus lo aprueba.
- **Tareas programadas (datos, órdenes, respuestas y anotaciones de cada revisión):** suben directo a `main`, como dicen sus instrucciones. No tienen que esperar aprobación.
- Con especial cuidado: `api/_real.js` (cuenta real), `api/_espejo.js` (copia en la demo), `api/_demo.js` (ejecuta las órdenes) y `api/_candado.js` (contraseña).
- Si tocás un archivo `.js`, revisalo al menos con `node --check <archivo>`.
- Si tocás `api/_real.js`, corré `node --test pruebas/*.test.js`.

## El repositorio es público

Nunca subas claves, tokens, contraseñas ni datos personales. Las claves viven solo en el servidor (`/etc/radar/`).

## Servidor

Una máquina de Oracle Cloud reemplaza a Vercel. Detalle en `servidor/README.md`.

- Bursátil: https://bursatil.157-151-157-152.sslip.io
- Tokens: https://tokens.157-151-157-152.sslip.io

No prendas Vercel ni las tareas de revisión de cron-job.org mientras el servidor esté andando: comparten datos y se repetirían compras y avisos. La tarea de cron-job.org que llama a `/api/health` y avisa por mail es el control externo y sí queda activada.

Para ver la cartera en vivo: `GET /api/demo` en la dirección del bursátil. En una sesión en la nube, el dominio tiene que estar permitido en la red del entorno.

## Dónde está cada cosa

| Tema | Archivo |
|---|---|
| Qué hace cada parte | `README.md`, `tokens/README.md` |
| Cómo operar la Cartera de Claude | `demo/INSTRUCCIONES.md` y `demo/ESTRATEGIA.md` |
| Lo aprendido (memoria) | `demo/aprendizaje.md`, `demo/estudios.md` |
| Órdenes | `demo/orders.json` (solo se agregan; las viejas no se tocan) |
| Pruebas de 1% diario y 10% mensual | `demo/RETOS.md`, `demo/retos.json`, `api/_retos.js` |
| Examen de FTMO que maneja Claude | `demo/FTMO.md`, `demo/ftmo.json`, `api/_liga.js` |
| Preguntas de Agus | `demo/PREGUNTAS.md`, `demo/respuestas.json` |
| Cartera de tokens | `tokens/demo/` |
| Horarios de las tareas programadas | `api/_tareas.js` (actualizar si cambia una tarea) |

## Cartera de Claude

Antes de cada revisión leé `demo/INSTRUCCIONES.md`, `demo/ESTRATEGIA.md` y `demo/aprendizaje.md`. Las reglas están ahí y no se repiten acá para que no se contradigan. Antes de subir órdenes nuevas corré `python3 demo/control.py`; no lo cambies para que una orden pase.
