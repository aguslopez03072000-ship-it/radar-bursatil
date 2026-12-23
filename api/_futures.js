// Futuros perpetuos de acciones en Bitget y BingX, para el Radar bursátil.
// Agus solo quiere avisos de acciones que tengan un perpetuo en alguno de los dos exchanges.
// Los listados completos se piden una vez y se guardan 10 minutos en memoria de la función. La cartera de Claude pide el
// de BingX con una antigüedad máxima de segundos (maxAgeMs), porque opera y se valúa con esos precios.
// El archivo empieza con "_" para que Vercel no lo publique como ruta.

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const TTL = 10 * 60 * 1000;
const cache = { bingx: null, bitget: null };

async function getJson(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

async function cached(key, loader, maxAgeMs) {
  const c = cache[key];
  if (c && Date.now() - c.at < (maxAgeMs == null ? TTL : maxAgeMs)) return c.map;
  try {
    const map = await loader();
    cache[key] = { at: Date.now(), map: map };
    return map;
  } catch (e) {
    if (c) return c.map; // mejor un listado de hace un rato que ninguno
    throw e;
  }
}

async function loadBingx() {
  const j = await getJson("https://open-api.bingx.com/openApi/swap/v2/quote/ticker?timestamp=" + Date.now());
  if (!j || !Array.isArray(j.data)) throw new Error((j && j.msg) || "Respuesta sin datos");
  const map = {};
  j.data.forEach(function (t) {
    if (!t || !t.symbol) return;
    const base = String(t.symbol).toUpperCase().replace(/-USDT$|-USDC$|-USD$/, "");
    const px = parseFloat(t.lastPrice);
    const open = parseFloat(t.openPrice);
    // Si hay contrato en USDT y en USDC (BTC-USDT y BTC-USDC), queda el de USDT, que es el principal.
    if (map[base] && /-USDT$/i.test(map[base].symbol) && !/-USDT$/i.test(t.symbol)) return;
    if (isFinite(px) && px > 0) map[base] = { symbol: t.symbol, price: px, open: isFinite(open) && open > 0 ? open : null, change24h: parseFloat(t.priceChangePercent), vol: parseFloat(t.quoteVolume) || (parseFloat(t.volume) || 0) * px, time: t.closeTime ? new Date(Number(t.closeTime)).toISOString() : null };
  });
  return map;
}

async function loadBitget() {
  const j = await getJson("https://api.bitget.com/api/v2/mix/market/tickers?productType=USDT-FUTURES");
  if (!j || !Array.isArray(j.data)) throw new Error((j && j.msg) || "Respuesta sin datos");
  const map = {};
  j.data.forEach(function (t) {
    if (!t || !t.symbol) return;
    const base = String(t.symbol).toUpperCase().replace(/USDT$/, "");
    const px = parseFloat(t.lastPr != null ? t.lastPr : t.last);
    if (isFinite(px) && px > 0) map[base] = { symbol: t.symbol, price: px };
  });
  return map;
}

// Devuelve los dos listados; si un exchange no responde, su mapa queda en null (o en el último que se pudo leer).
// maxAgeMs: antigüedad máxima aceptada para el de BingX. bingxAt dice de cuándo son esos precios.
async function futuresMaps(maxAgeMs) {
  const [bx, bg] = await Promise.all([
    cached("bingx", loadBingx, maxAgeMs).then(function (m) { return { map: m }; }, function (e) { return { error: String(e && e.message || e) }; }),
    cached("bitget", loadBitget).then(function (m) { return { map: m }; }, function (e) { return { error: String(e && e.message || e) }; })
  ]);
  return { bingxAt: bx.map && cache.bingx ? cache.bingx.at : null, bingx: bx.map || null, bitget: bg.map || null, bingxError: bx.error || null, bitgetError: bg.error || null };
}

// Los nombres de los contratos varían (NVDA, NVDAX, NVDAUS, NVDAON...), así que se acepta
// un contrato solo si su precio es coherente con el de la acción, para no confundirlo con una cripto de igual sigla.
// BingX nombra sus contratos de acciones de varias formas (NVDA, NVDAX, NVDAUS, NCSKNVDA2USD...).
function candidateRe(t) {
  return new RegExp("^(NC[A-Z]{2})?" + t + "(X|US|ON)?(\\d)?(USD)?$");
}
// Segundo intento, más flexible: el exchange a veces usa el nombre corto de la empresa en lugar del ticker
// (BingX llama "TSMC" al contrato de TSM). Admite hasta dos letras más después del ticker.
function looseRe(t) {
  return new RegExp("^(NC[A-Z]{2})?" + t + "[A-Z]{1,2}(X|US|ON)?(\\d)?(USD)?$");
}

// Contratos que el exchange nombra con el nombre de la empresa en lugar del ticker.
const ALIASES = { TSM: ["TSMC"], ANT: ["ANTHROPIC", "ANTH"], BRKB: ["BRK"], GOOGL: ["GOOG", "GOOGLE"] };

function match(map, symbol, refPrice) {
  if (!map || !refPrice) return null;
  const t = String(symbol).toUpperCase().replace(/[.\-]/g, "");
  if (!/^[A-Z0-9]{1,8}$/.test(t)) return null;
  const re = candidateRe(t);
  const all = Object.keys(map);
  // Primero el contrato de acciones (NCSK<TICKER>2USD): si no, QNT (Quantinuum) tomaba el de una cripto con la misma sigla.
  const own = new RegExp("^NCSK" + t + "\\d?USD$");
  const strict = all.filter(function (k) { return own.test(k); }).concat([t, t + "X", t + "US", t + "ON"].filter(function (k) { return map[k]; }))
    .concat(all.filter(function (k) { return k.length > t.length + 2 && re.test(k); }));
  (ALIASES[t] || []).forEach(function (n) {
    const ar = candidateRe(n);
    all.forEach(function (k) { if (k === n || ar.test(k)) strict.push(k); });
  });
  const hit = pick(map, strict, refPrice, 0.5, 2);
  if (hit || t.length < 3) return hit;
  // Con el criterio flexible se exige un precio mucho más parecido, para no confundirlo con otra acción.
  const lre = looseRe(t);
  return pick(map, all.filter(function (k) { return lre.test(k); }), refPrice, 0.85, 1.15);
}

function pick(map, keys, refPrice, lo, hi) {
  for (const c of keys) {
    const hit = map[c];
    const ratio = hit.price / refPrice;
    if (ratio > lo && ratio < hi) return hit;
  }
  return null;
}

// Para revisar desde el navegador cómo se llaman los contratos: nombres que contienen ciertos tickers.
function sample(map, tickers) {
  if (!map) return null;
  const keys = Object.keys(map);
  const out = { total: keys.length };
  tickers.forEach(function (t) { out[t] = keys.filter(function (k) { return k.indexOf(t) !== -1; }).slice(0, 8); });
  return out;
}

// Acciones preferidas, warrants, units y derechos: no son la acción común y no tienen perpetuo.
function isCommonStock(symbol) {
  return !/-P[A-Z]?$|-P$|\.PR|-WT$|-WS$|-U$|-R$|\^/.test(String(symbol).toUpperCase());
}

// Texto para mostrar ("Bitget y BingX", "BingX"...) o null si no tiene perpetuo en ninguno.
function futuresFor(maps, symbol, refPrice) {
  if (!isCommonStock(symbol)) return null;
  const bg = match(maps.bitget, symbol, refPrice);
  const bx = match(maps.bingx, symbol, refPrice);
  const where = [];
  if (bg) where.push("Bitget");
  if (bx) where.push("BingX");
  return where.length ? where.join(" y ") : null;
}

module.exports = { futuresMaps: futuresMaps, match: match, sample: sample, futuresFor: futuresFor, isCommonStock: isCommonStock };
