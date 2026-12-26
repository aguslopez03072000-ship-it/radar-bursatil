// Análisis a pedido de un token: GET /api/token?mint=<dirección de Solana>
// Lo usan el buscador de la página y el bot. Guarda el resultado un minuto para no castigar a las fuentes.
const engine = require("./_engine");
const store = require("./_store");
const src = require("./_src");
const viejos = require("./_viejos");
const fomo = require("./_fomo");
const real = require("./_real");

// GeckoTerminal permite pocos pedidos por minuto y la revisión también los usa. Si dice que son demasiados (429), espera
// y reintenta: poco si hay alguien esperando la respuesta, más si el pedido va por detrás.
async function ohlcv(pool, tf, waits) {
  for (let i = 0; ; i++) {
    try { return await src.gtOhlcv(pool, tf); }
    catch (e) {
      if (i >= waits.length || !/HTTP 429/.test(String(e && e.message))) throw e;
      await new Promise(function (r) { setTimeout(r, waits[i]); });
    }
  }
}
// Un token con 47 minutos de vida no necesita velas de 15 minutos: se piden las del período más corto que lo cubre entero.
const SPANS = [["1h", 3600000], ["6h", 6 * 3600000], ["24h", 24 * 3600000], ["7d", 7 * 86400000]];
function tfFor(tf, age) {
  if (age == null) return tf;
  const want = SPANS.findIndex(function (s) { return s[0] === tf; }), fit = SPANS.findIndex(function (s) { return age <= s[1]; });
  return fit >= 0 && fit < want ? SPANS[fit][0] : tf;
}

module.exports = async function handler(req, res) {
  // Tokens con historia que despiertan: todas las señales (?viejos=1) o el recorrido de una (?viejos=<id>)
  const vj = String((req.query || {}).viejos || "");
  if (vj) {
    res.setHeader("Cache-Control", "no-store");
    try { res.status(200).json(vj === "1" ? await viejos.view(true) : { id: vj, points: /^[1-9A-HJ-NP-Za-km-z]{32,44}:\d{13}$/.test(vj) ? await viejos.path(vj) : [] }); }
    catch (e) { res.status(200).json({ error: String(e && e.message || e) }); }
    return;
  }
  // Precio simulado contra el que daba Jupiter en cada operación: ?real=1
  if ((req.query || {}).real) {
    res.setHeader("Cache-Control", "no-store");
    try { res.status(200).json(await real.view()); } catch (e) { res.status(200).json({ error: String(e && e.message || e) }); }
    return;
  }
  // Traders de Fomo que ya tenían cada token al avisar, con su resultado: ?fomo=1
  if ((req.query || {}).fomo) {
    res.setHeader("Cache-Control", "no-store");
    try { res.status(200).json(await fomo.view("tok:alerts")); } catch (e) { res.status(200).json({ error: String(e && e.message || e) }); }
    return;
  }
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
    const tf = ["1h", "6h", "24h", "7d", "30d"].indexOf(q.chart) >= 0 ? q.chart : "6h";
    let pool = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q.pool || "") ? q.pool : null;
    const kc = "tok:ch:" + mint + ":" + tf;
    // Las velas de 24 horas y 7 días cambian poco: se piden menos seguido.
    const fresh = tf === "30d" ? 6 * 3600000 : tf === "24h" || tf === "7d" ? 5 * 60000 : 60000;
    let last = null;
    try {
      if (store.enabled()) last = await store.getJSON(kc).catch(function () { return null; });
      const own = await engine.pxCandles(mint, tf, Date.now()).catch(function () { return null; }) || [];
      const lastN = last && last.points ? last.points.length : 0;
      if (lastN > 1 && lastN * 2 >= own.length && Date.now() - last.at < fresh) { res.setHeader("Cache-Control", "public, s-maxage=30"); res.status(200).json(last); return; }
      const age = await engine.gradAge(mint, Date.now()).catch(function () { return null; });
      const get = async function (waits) {
        const pts = await ohlcv(pool, tfFor(tf, age), waits);
        const out = { mint: mint, pool: pool, tf: tf, at: Date.now(), points: pts };
        // Queda guardado un día: si después GeckoTerminal no responde, se muestra el último.
        if (store.enabled() && pts.length > 1) await store.setJSON(kc, out, 86400000).catch(function () {});
        return out;
      };
      // Al instante, con los precios de cada minuto que guarda el escaneo (alcanzan dos) o, si no hay, con el último gráfico
      // guardado. Las velas de GeckoTerminal, con volumen, se piden aparte sin hacer esperar a nadie y reemplazan a estas
      // en el próximo pedido.
      if (own.length > 1 || lastN > 1) {
        pool = pool || (last && last.pool) || null;
        if (pool && (await store.once("tok:chq:" + mint + ":" + tf, 60000).catch(function () { return false; }))) get([4000, 7000]).catch(function () {});
        res.setHeader("Cache-Control", "no-store");
        res.status(200).json(own.length > 1 ? { mint: mint, pool: pool, tf: tf, at: Date.now(), points: own, source: "radar" } : Object.assign({}, last, { stale: true }));
        return;
      }
      if (!pool) {
        const ds = await src.dsTokens([mint]);
        const main = (ds[mint] || []).filter(function (p) { return p.dex !== "pumpfun"; }).sort(function (a, b) { return (b.liq || 0) - (a.liq || 0); })[0];
        pool = main && main.pool;
      }
      if (!pool) { res.status(200).json({ mint: mint, tf: tf, points: [], error: "Sin pool" }); return; }
      const out = await get([3000]);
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
