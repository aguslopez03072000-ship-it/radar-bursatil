// Cartera de prueba de Claude, para la página (pestaña "Claude") y para las revisiones programadas de Claude.
// GET /api/demo   → efectivo, valor, posiciones abiertas con su resultado, operaciones cerradas, días (gráfico y calendario).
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
        if (body.action === "entrar") return res.status(200).json({ ok: true, owner: await preguntas.checkCode(body.code, Date.now()) });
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
    res.status(200).json(await demo.getView(Date.now()));
  } catch (e) {
    res.status(200).json({ enabled: true, started: false, error: String(e && e.message || e) });
  }
};
