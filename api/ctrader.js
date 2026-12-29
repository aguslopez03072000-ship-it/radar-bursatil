// Conexión con la cuenta de prueba de FTMO en cTrader, para la pestaña "Fondeo" (ver _ctrader.js y _ftmo.js).
// GET  /api/ctrader?code=…&state=… → vuelta de cTrader después de dar el permiso. Solo vale con un "state" pedido por Agus.
// POST /api/ctrader { owner, action } → solo desde un dispositivo de Agus. Las claves entran pero nunca se devuelven.
const ct = require("./_ctrader");
const ftmo = require("./_ftmo");
const preguntas = require("./_preguntas");

function redirectUri(req) { return "https://" + (process.env.PUBLIC_HOST || req.headers.host) + "/api/ctrader"; }
function back(res, how) { res.setHeader("Location", "/?ctrader=" + how + "#fondeo"); res.setHeader("Referrer-Policy", "no-referrer"); return res.status(302).end(""); }

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method === "GET") {
    const q = req.query || {};
    try { await ct.callback(typeof q.code === "string" ? q.code : "", typeof q.state === "string" ? q.state : "", redirectUri(req)); return back(res, "ok"); }
    catch (e) { console.error("cTrader, permiso:", String(e && e.message || e)); return back(res, "no"); }
  }
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "No permitido." });
  let b = req.body; if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } } b = b || {};
  try {
    if (!(await preguntas.ownerOk(b.owner))) return res.status(403).json({ ok: false, error: "Solo desde un dispositivo tuyo." });
    const now = Date.now(), out = { ok: true };
    if (b.action === "app") { await ftmo.reset(); await ct.setApp(b.id, b.secret); }
    else if (b.action === "permiso") out.url = await ct.authUrl(redirectUri(req));
    else if (b.action === "cuentas") out.accounts = (await ct.accounts()).list;
    else if (b.action === "elegir") { await ftmo.reset(); await ct.choose(b.account); await ftmo.step({ nowMs: now }); }
    else if (b.action === "prender" || b.action === "apagar") await ftmo.turn(b.action === "prender", now);
    else if (b.action === "cerrar") { if (b.confirm !== "si") return res.status(400).json({ ok: false, error: "Falta confirmar." }); await ftmo.flatten(now); }
    else if (b.action === "borrar") { await ftmo.reset(); await ct.clear(); }
    else if (b.action !== "estado") return res.status(400).json({ ok: false, error: "Acción desconocida." });
    out.info = await ftmo.view(); out.redirect = redirectUri(req);
    return res.status(200).json(out);
  } catch (e) { return res.status(200).json({ ok: false, error: String(e && e.message || e) }); }
};
