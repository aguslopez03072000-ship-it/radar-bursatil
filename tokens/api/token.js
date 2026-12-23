// Análisis a pedido de un token: GET /api/token?mint=<dirección de Solana>
// Lo usan el buscador de la página y el bot. Guarda el resultado un minuto para no castigar a las fuentes.
const engine = require("./_engine");
const store = require("./_store");
const src = require("./_src");

// GeckoTerminal permite pocos pedidos por minuto y la revisión también los usa. Si dice que son demasiados (429), espera
// y reintenta, salvo que ya haya un gráfico guardado para mostrar.
async function ohlcv(pool, tf, haveCopy) {
  const waits = haveCopy ? [] : [4000, 8000];
  for (let i = 0; ; i++) {
    try { return await src.gtOhlcv(pool, tf); }
    catch (e) {
      if (i >= waits.length || !/HTTP 429/.test(String(e && e.message))) throw e;
      await new Promise(function (r) { setTimeout(r, waits[i]); });
    }
  }
}

module.exports = async function handler(req, res) {
  const mint = String((req.query || {}).mint || "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) { res.status(400).json({ error: "Esa no parece una dirección de Solana" }); return; }
  // Gráfico: /api/token?mint=...&chart=1h|6h|24h|7d&pool=<pool> (velas de GeckoTerminal)
  const q = req.query || {};
  // Precios por minuto de un aviso viejo, para probar estrategias: /api/token?mint=...&hist=1
  if (q.hist) {
    const h = await engine.hist(mint).catch(function () { return null; });
    res.setHeader("Cache-Control", "no-store");
    res.status(200).json(h || { mint: mint, points: [], error: "Sin historia guardada" });
    return;
  }
  if (q.chart) {
    const tf = ["1h", "6h", "24h", "7d"].indexOf(q.chart) >= 0 ? q.chart : "6h";
    let pool = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q.pool || "") ? q.pool : null;
    const kc = "tok:ch:" + mint + ":" + tf;
    // Las velas de 24 horas y 7 días cambian poco: se piden menos seguido.
    const fresh = tf === "24h" || tf === "7d" ? 5 * 60000 : 60000;
    let last = null;
    try {
      if (store.enabled()) last = await store.getJSON(kc).catch(function () { return null; });
      if (last && last.at && Date.now() - last.at < fresh) { res.setHeader("Cache-Control", "public, s-maxage=30"); res.status(200).json(last); return; }
      // Al instante, con los precios de cada minuto que guarda el escaneo (si este token se viene siguiendo). Las velas
      // de GeckoTerminal, con volumen, se piden aparte sin hacer esperar a nadie y reemplazan a estas en el próximo pedido.
      const own = await engine.pxCandles(mint, tf, Date.now()).catch(function () { return null; });
      const need = { "1h": 20, "6h": 12, "24h": 12 }[tf];
      if (own && need && own.length >= need) {
        if (pool && (await store.once("tok:chq:" + mint + ":" + tf, 60000).catch(function () { return false; }))) {
          ohlcv(pool, tf, true).then(function (pts) { if (pts.length) return store.setJSON(kc, { mint: mint, pool: pool, tf: tf, at: Date.now(), points: pts }, 86400000); }).catch(function () {});
        }
        res.setHeader("Cache-Control", "no-store");
        res.status(200).json({ mint: mint, pool: pool, tf: tf, at: Date.now(), points: own, source: "radar" });
        return;
      }
      if (!pool) {
        const ds = await src.dsTokens([mint]);
        const main = (ds[mint] || []).filter(function (p) { return p.dex !== "pumpfun"; }).sort(function (a, b) { return (b.liq || 0) - (a.liq || 0); })[0];
        pool = main && main.pool;
      }
      if (!pool) { res.status(200).json({ mint: mint, tf: tf, points: [], error: "Sin pool" }); return; }
      const pts = await ohlcv(pool, tf, !!last);
      const out = { mint: mint, pool: pool, tf: tf, at: Date.now(), points: pts };
      // Queda guardado un día: si después GeckoTerminal no responde, se muestra el último.
      if (store.enabled() && pts.length) await store.setJSON(kc, out, 86400000).catch(function () {});
      res.setHeader("Cache-Control", "public, s-maxage=30");
      res.status(200).json(out);
    } catch (e) {
      res.setHeader("Cache-Control", "no-store");
      if (last && last.points && last.points.length) { res.status(200).json(Object.assign({}, last, { stale: true })); return; }
      res.status(200).json({ mint: mint, tf: tf, points: [], error: String(e && e.message || e) });
    }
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
