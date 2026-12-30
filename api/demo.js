// Cartera de prueba de Claude, para la página (pestaña "Claude") y para las revisiones programadas de Claude.
// GET /api/demo   → efectivo, valor, posiciones abiertas con su resultado, operaciones cerradas, días (gráfico y calendario).
// GET /api/demo?cartera=tendencia|reportes|control → lo mismo, de una cartera de comparación; cartera=comparar → todas juntas (ver _carteras.js).
// GET /api/demo?cartera=diario|mensual → las pruebas de 1% por día y 10% por mes, con la cuenta de cumplidos en "reto" (ver _retos.js).
// Es dinero ficticio: las órdenes salen de demo/orders.json y las ejecuta /api/rapid (ver _demo.js).
//
// Preguntas a Claude (ver _preguntas.js):
// GET  /api/demo?preguntas=1[&owner=<clave>] → con la clave de dueño, preguntas y respuestas; sin ella, solo las pendientes.
// POST /api/demo  { "owner": "<clave>", "q": "¿Cómo ves un largo x3 en NVDA?" } → la anota (solo desde un dispositivo de Agus).
// POST /api/demo  { "action": "codigo" } → el bot le manda a Agus un código de 6 números (vence en 10 minutos).
// POST /api/demo  { "action": "entrar", "code": "123456" } → con el código correcto devuelve la clave de dueño.

const demo = require("./_demo");
const preguntas = require("./_preguntas");
const tg = require("./_telegram");
const espejo = require("./_espejo");
const real = require("./_real");
const candado = require("./_candado");
const carteras = require("./_carteras");
const retos = require("./_retos");

module.exports = async function handler(req, res) {
  const q = req.query || {};
  if (req.method === "POST" || q.preguntas != null) {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      if (req.method === "POST") {
        let body = req.body;
        if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = {}; } }
        body = body || {};
        if (body.action === "codigo") {
          const cfg = tg.config();
          if (!cfg.token || !cfg.chat) throw new Error("El bot de Telegram no está configurado.");
          await preguntas.requestCode(Date.now(), function (text) { return tg.send(cfg.token, cfg.chat, "codigo", null, text); });
          return res.status(200).json({ ok: true });
        }
        if (/^bingxreal(-|$)/.test(String(body.action))) {
          if (!(await preguntas.ownerOk(body.owner))) return res.status(403).json({ ok: false, error: "Solo desde un dispositivo tuyo." });
          if (body.action === "bingxreal-candado") { await candado.set(body.nueva, body.pass); return res.status(200).json({ ok: true, info: await real.info() }); }
          if (body.action === "bingxreal-abrir") { await candado.check(body.pass); return res.status(200).json({ ok: true, info: await real.info() }); }
          // Todo lo que no sea mirar pide la contraseña de los controles (si Agus ya la creó).
          if (body.action !== "bingxreal-cartera" && body.action !== "bingxreal-estado") await candado.check(body.pass);
          if (body.action === "bingxreal-freno") {
            const v = parseFloat(String(body.floor == null ? "" : body.floor).replace(",", "."));
            if (!(v >= 0 && v < 1e7)) throw new Error("Poné el freno en USDT, por ejemplo 100.");
            await real.setSettings({ floor: v }); return res.status(200).json({ ok: true, info: await real.info() });
          }
          if (body.action === "bingxreal-cartera") return res.status(200).json(Object.assign({ ok: true }, await real.cartera()));
          if (body.action === "bingxreal-cerrar") { if (body.confirm !== "si") return res.status(400).json({ ok: false, error: "Falta confirmar." }); const r = await real.closeAll(); return res.status(200).json({ ok: true, closed: r.closed, names: r.names, errors: r.errors, warnings: r.warnings, paused: r.paused, info: await real.info() }); }
          if (body.action === "bingxreal-estado") return res.status(200).json({ ok: true, info: await real.info() });
          if (body.action === "bingxreal-borrar") { await real.disconnect(); return res.status(200).json({ ok: true, info: await real.info() }); }
          if (body.action === "bingxreal-frenar") { await real.setSettings({ paused: true, pausedWhy: "lo frenaste desde la página" }); return res.status(200).json({ ok: true, info: await real.info() }); }
          if (body.action === "bingxreal-reanudar") { await real.setSettings({ paused: false, pausedWhy: null }); return res.status(200).json({ ok: true, info: await real.info() }); }
          if (body.action === "bingxreal") { const r = await real.connect(body.key, body.secret); return res.status(200).json({ ok: true, balance: r.balance, asset: r.asset, info: await real.info() }); }
          return res.status(400).json({ ok: false, error: "Acción desconocida." });
        }
        if (body.action === "bingx" || body.action === "bingx-borrar" || body.action === "bingx-estado") {
          if (!(await preguntas.ownerOk(body.owner))) return res.status(403).json({ ok: false, error: "Solo desde un dispositivo tuyo." });
          if (body.action === "bingx-borrar") { await espejo.disconnect(); return res.status(200).json({ ok: true, info: await espejo.info() }); }
          if (body.action === "bingx-estado") return res.status(200).json({ ok: true, info: await espejo.info() });
          const r = await espejo.connect(body.key, body.secret);
          return res.status(200).json({ ok: true, balance: r.balance, asset: r.asset, info: await espejo.info() });
        }
        if (body.action === "entrar") return res.status(200).json({ ok: true, owner: await preguntas.checkCode(body.code, Date.now()) });
        // Órdenes de la cartera, para explicar en la página por qué el stop estaba donde estaba. El archivo no se publica.
        if (body.action === "ordenes") {
          if (!(await preguntas.ownerOk(body.owner))) return res.status(403).json({ ok: false, error: "Solo desde un dispositivo tuyo." });
          return res.status(200).json({ ok: true, orders: JSON.parse(await require("fs").promises.readFile(require("path").join(__dirname, "..", "demo", "orders.json"), "utf8")).orders || [] });
        }
        if (!(await preguntas.ownerOk(body.owner))) return res.status(403).json({ ok: false, error: "Solo se puede preguntar desde un dispositivo tuyo (marcalo con /enlace en el bot)." });
        const item = await preguntas.add(body.q, "pagina", Date.now());
        return res.status(200).json({ ok: true, item: item });
      }
      const owner = await preguntas.ownerOk(q.owner);
      return res.status(200).json({ ok: true, owner: owner, items: preguntas.view(await preguntas.all(), owner) });
    } catch (e) {
      return res.status(200).json({ ok: false, error: String(e && e.message || e) });
    }
  }
  res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=60");
  try {
    const otra = q.cartera && q.cartera !== "principal" ? String(q.cartera) : null;
    res.status(200).json(otra && Object.prototype.hasOwnProperty.call(retos.RETOS, otra) ? await retos.getView(otra, Date.now()) : otra ? await carteras.getView(otra, Date.now()) : await demo.getView(Date.now()));
  } catch (e) {
    res.status(200).json({ enabled: true, started: false, error: String(e && e.message || e) });
  }
};
