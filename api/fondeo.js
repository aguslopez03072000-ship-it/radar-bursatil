// Prueba de fondeo (dinero ficticio), para la pestaña "Fondeo". Solo lectura: GET /api/fondeo (Propr) y
// GET /api/fondeo?examen=ftmo. Ver _fondeo.js.
const fondeo = require("./_fondeo");

module.exports = async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") return res.status(405).json({ ok: false, error: "Solo lectura." });
  res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=60");
  try { res.status(200).json(await fondeo.getView(Date.now(), String((req.query || {}).examen || "propr"))); }
  catch (e) { res.setHeader("Cache-Control", "no-store"); res.status(200).json({ ok: false, error: String(e && e.message || e) }); }
};
