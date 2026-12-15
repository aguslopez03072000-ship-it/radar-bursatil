// Análisis a pedido de un token: GET /api/token?mint=<dirección de Solana>
// Lo usan el buscador de la página y el bot. Guarda el resultado un minuto para no castigar a las fuentes.
const engine = require("./_engine");
const store = require("./_store");
const src = require("./_src");

module.exports = async function handler(req, res) {
  const mint = String((req.query || {}).mint || "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) { res.status(400).json({ error: "Esa no parece una dirección de Solana" }); return; }
  // Gráfico: /api/token?mint=...&chart=1h|6h|24h|7d&pool=<pool> (velas de GeckoTerminal)
  const q = req.query || {};
  if (q.chart) {
    const tf = ["1h", "6h", "24h", "7d"].indexOf(q.chart) >= 0 ? q.chart : "6h";
    let pool = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q.pool || "") ? q.pool : null;
    const kc = "tok:ch:" + mint + ":" + tf;
    try {
      if (store.enabled()) { const c = await store.getJSON(kc).catch(function () { return null; }); if (c) { res.setHeader("Cache-Control", "public, s-maxage=60"); res.status(200).json(c); return; } }
      if (!pool) {
        const ds = await src.dsTokens([mint]);
        const main = (ds[mint] || []).filter(function (p) { return p.dex !== "pumpfun"; }).sort(function (a, b) { return (b.liq || 0) - (a.liq || 0); })[0];
        pool = main && main.pool;
      }
      if (!pool) { res.status(200).json({ mint: mint, tf: tf, points: [], error: "Sin pool" }); return; }
      const pts = await src.gtOhlcv(pool, tf);
      const out = { mint: mint, pool: pool, tf: tf, points: pts };
      if (store.enabled() && pts.length) await store.setJSON(kc, out, 60000).catch(function () {});
      res.setHeader("Cache-Control", "public, s-maxage=60");
      res.status(200).json(out);
    } catch (e) { res.setHeader("Cache-Control", "no-store"); res.status(200).json({ mint: mint, tf: tf, points: [], error: String(e && e.message || e) }); }
    return;
  }
  const ck = "tok:an:" + mint;
  try {
    if (store.enabled()) { const c = await store.getJSON(ck).catch(function () { return null; }); if (c) { res.setHeader("Cache-Control", "public, s-maxage=30"); res.status(200).json(c); return; } }
    const a = await engine.analyze(mint, Date.now());
    if (store.enabled() && a.found) await store.setJSON(ck, a, 60000).catch(function () {});
    res.setHeader("Cache-Control", "public, s-maxage=30");
    res.status(200).json(a);
  } catch (e) {
    res.setHeader("Cache-Control", "no-store");
    res.status(500).json({ error: String(e && e.message || e) });
  }
};
