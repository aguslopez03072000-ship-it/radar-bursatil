// Datos para la página: tokens que se siguen, avisos con su resultado y la cartera de prueba de Claude.
const engine = require("./_engine");
const src = require("./_src");

module.exports = async function handler(req, res) {
  const host = req.headers && (req.headers["x-forwarded-host"] || req.headers.host);
  const site = host ? "https://" + host : null;
  let strategy = null;
  if (site) { try { strategy = await src.getJson(site + "/demo/estrategia.json?t=" + Math.floor(Date.now() / 300000), 4000); } catch (e) { strategy = null; } }
  try {
    const d = await engine.pageData(Date.now(), strategy);
    res.setHeader("Cache-Control", "public, s-maxage=15, stale-while-revalidate=45");
    res.status(200).json(d);
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    res.status(500).json({ ok: false, error: String(e && e.message || e) });
  }
};
