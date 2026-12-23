// Datos para la página: tokens que se siguen, avisos con su resultado y la cartera de prueba de Claude.
const engine = require("./_engine");
const src = require("./_src");

module.exports = async function handler(req, res) {
  const host = req.headers && (req.headers["x-forwarded-host"] || req.headers.host);
  const site = host ? "https://" + host : null;
  let strategy = null, ghostRaw = null;
  if (site) {
    const t = Math.floor(Date.now() / 300000);
    const r = await Promise.allSettled([src.getJson(site + "/demo/estrategia.json?t=" + t, 4000), src.getJson(site + "/demo/comparar.json?t=" + t, 4000)]);
    strategy = r[0].status === "fulfilled" ? r[0].value : null;
    ghostRaw = r[1].status === "fulfilled" ? r[1].value : null;
  }
  try {
    const gid = String((req.query || {}).ghost || "");
    const d = gid ? await engine.ghostData(gid, Date.now(), ghostRaw) : await engine.pageData(Date.now(), strategy, ghostRaw);
    res.setHeader("Cache-Control", "public, s-maxage=15, stale-while-revalidate=45");
    res.status(200).json(d);
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    res.status(500).json({ ok: false, error: String(e && e.message || e) });
  }
};
