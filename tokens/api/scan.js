// Revisión de cada minuto. La llama cron-job.org: GET /api/scan?key=<SCAN_KEY>
// Variables de Vercel: SCAN_KEY (obligatoria), TELEGRAM_TOKEN, TELEGRAM_CHAT_ID, KV_REST_API_URL, KV_REST_API_TOKEN.

const engine = require("./_engine");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const q = req.query || {};
  const key = process.env.SCAN_KEY || "";
  if (!key) { res.status(500).json({ error: "Falta la variable SCAN_KEY en el servidor" }); return; }
  if (String(q.key || "") !== key) { res.status(401).json({ error: "No autorizado" }); return; }
  const host = req.headers && (req.headers["x-forwarded-host"] || req.headers.host);
  const site = host ? "https://" + host + "/" : null;
  try {
    const r = await engine.scan({ nowMs: Date.now(), site: site });
    res.status(200).json(r);
  } catch (e) {
    res.status(500).json({ error: String(e && e.message || e) });
  }
};
