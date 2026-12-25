// Fuentes públicas y gratis de datos de tokens de Solana. Ninguna necesita clave.
//   GeckoTerminal  pools de PumpSwap (adonde van los tokens que se gradúan de pump.fun) y pools en tendencia,
//                  con compradores y vendedores distintos por período.
//   DexScreener    precio, liquidez, volumen, operaciones, capitalización, redes y fecha de creación del pool.
//   RugCheck       quién puede crear o congelar tokens, mayores tenedores, creador, billeteras conectadas, alertas.
//   pump.fun       (no oficial, puede fallar) últimos tokens graduados.
// Todo con límite de tiempo: si una fuente no responde, la revisión sigue con las demás.

const UA = "Mozilla/5.0 (compatible; RadarTokens/1.0)";

async function getJson(url, ms, headers) {
  const r = await fetch(url, { headers: Object.assign({ accept: "application/json", "user-agent": UA }, headers || {}), signal: AbortSignal.timeout(ms || 8000) });
  if (!r.ok) throw new Error(new URL(url).host + " HTTP " + r.status);
  return r.json();
}

const num = function (x) { const v = typeof x === "string" ? parseFloat(x) : x; return typeof v === "number" && isFinite(v) ? v : null; };

// ---------- GeckoTerminal ----------
const GT = "https://api.geckoterminal.com/api/v2";
const GT_H = { accept: "application/json;version=20230302" };

function gtPool(d) {
  const a = (d && d.attributes) || {}, rel = (d && d.relationships) || {};
  const baseId = rel.base_token && rel.base_token.data && rel.base_token.data.id || "";
  const quoteId = rel.quote_token && rel.quote_token.data && rel.quote_token.data.id || "";
  const dex = rel.dex && rel.dex.data && rel.dex.data.id || "";
  const tx = a.transactions || {}, vol = a.volume_usd || {}, ch = a.price_change_percentage || {};
  const t = function (k) { const x = tx[k] || {}; return { buys: num(x.buys), sells: num(x.sells), buyers: num(x.buyers), sellers: num(x.sellers) }; };
  return {
    source: "gt", dex: dex, pool: a.address || null, name: a.name || "",
    mint: baseId.replace(/^solana_/, ""), quote: quoteId.replace(/^solana_/, ""),
    createdAt: a.pool_created_at ? Date.parse(a.pool_created_at) : null,
    price: num(a.base_token_price_usd), fdv: num(a.fdv_usd), mcap: num(a.market_cap_usd), liq: num(a.reserve_in_usd),
    change: { m5: num(ch.m5), h1: num(ch.h1), h6: num(ch.h6), h24: num(ch.h24) },
    tx: { m5: t("m5"), h1: t("h1"), h6: t("h6"), h24: t("h24") },
    vol: { m5: num(vol.m5), h1: num(vol.h1), h6: num(vol.h6), h24: num(vol.h24) }
  };
}

// Imagen utilizable: pasa ipfs:// a una dirección web y descarta las imágenes de relleno.
function imgUrl(u) {
  if (!u || typeof u !== "string") return null;
  if (/missing|placeholder/i.test(u)) return null;
  if (/^ipfs:\/\//.test(u)) u = "https://ipfs.io/ipfs/" + u.replace(/^ipfs:\/\//, "");
  return /^https:\/\//.test(u) ? u : null;
}

async function gtList(path) {
  const j = await getJson(GT + path + (path.indexOf("?") >= 0 ? "&" : "?") + "include=base_token", 8000, GT_H);
  const imgs = {};
  ((j && j.included) || []).forEach(function (x) { if (x && x.type === "token" && x.attributes) imgs[x.id] = imgUrl(x.attributes.image_url); });
  return ((j && j.data) || []).map(function (d) {
    const p = gtPool(d);
    const bid = d && d.relationships && d.relationships.base_token && d.relationships.base_token.data && d.relationships.base_token.data.id;
    p.image = (bid && imgs[bid]) || null;
    return p;
  }).filter(function (p) { return p.mint && p.pool; });
}

// Pools de PumpSwap con más operaciones del día (los graduados que se están moviendo) y los pools en tendencia de Solana.
async function gtCandidates() {
  const jobs = [
    gtList("/networks/solana/dexes/pumpswap/pools?page=1&sort=h24_tx_count_desc"),
    gtList("/networks/solana/dexes/pumpswap/pools?page=2&sort=h24_tx_count_desc"),
    gtList("/networks/solana/trending_pools?page=1&duration=1h")
  ];
  const res = await Promise.allSettled(jobs);
  const out = [], errors = [];
  res.forEach(function (r) { if (r.status === "fulfilled") out.push.apply(out, r.value); else errors.push(String(r.reason && r.reason.message || r.reason)); });
  return { pools: out, errors: errors };
}

// Pool de PumpSwap de un token puntual (para el análisis a pedido).
async function gtTokenPools(mint) {
  try { return await gtList("/networks/solana/tokens/" + mint + "/pools?page=1"); } catch (e) { return []; }
}

// ---------- DexScreener ----------
const DS = "https://api.dexscreener.com";

function dsPair(p) {
  const tx = p.txns || {}, vol = p.volume || {}, ch = p.priceChange || {}, info = p.info || {};
  const t = function (k) { const x = tx[k] || {}; return { buys: num(x.buys), sells: num(x.sells) }; };
  return {
    source: "ds", dex: p.dexId || "", pool: p.pairAddress || null, url: p.url || null, labels: p.labels || [],
    mint: p.baseToken && p.baseToken.address, symbol: p.baseToken && p.baseToken.symbol, name: p.baseToken && p.baseToken.name,
    quoteSymbol: p.quoteToken && p.quoteToken.symbol,
    price: num(p.priceUsd), liq: num(p.liquidity && p.liquidity.usd), fdv: num(p.fdv), mcap: num(p.marketCap),
    createdAt: num(p.pairCreatedAt),
    change: { m5: num(ch.m5), h1: num(ch.h1), h6: num(ch.h6), h24: num(ch.h24) },
    tx: { m5: t("m5"), h1: t("h1"), h6: t("h6"), h24: t("h24") },
    vol: { m5: num(vol.m5), h1: num(vol.h1), h6: num(vol.h6), h24: num(vol.h24) },
    image: info.imageUrl || null,
    websites: (info.websites || []).map(function (w) { return w && w.url; }).filter(Boolean),
    socials: (info.socials || []).map(function (s) { return s && { type: s.type, url: s.url }; }).filter(function (s) { return s && s.url; })
  };
}

// Hasta 30 direcciones por consulta. Devuelve { mint: [pares...] } solo con los pares donde el token es el principal.
async function dsTokens(mints) {
  const out = {};
  const uniq = Array.from(new Set(mints.filter(Boolean)));
  const chunks = [];
  for (let i = 0; i < uniq.length; i += 30) chunks.push(uniq.slice(i, i + 30));
  const res = await Promise.allSettled(chunks.map(function (c) { return getJson(DS + "/tokens/v1/solana/" + c.join(","), 8000); }));
  res.forEach(function (r) {
    if (r.status !== "fulfilled" || !Array.isArray(r.value)) return;
    r.value.forEach(function (p) {
      const x = dsPair(p);
      if (!x.mint) return;
      (out[x.mint] = out[x.mint] || []).push(x);
    });
  });
  return out;
}

// Pools puntuales (hasta 30 por consulta): { pool: { price, liq } } con el precio en dólares del token pedido. want: { pool: mint }.
// Si DexScreener tiene el par al revés (el token como contraparte), su precio sale de dividir los dos que informa.
async function dsPools(want) {
  const out = {}, pools = Object.keys(want), chunks = [];
  for (let i = 0; i < pools.length; i += 30) chunks.push(pools.slice(i, i + 30));
  const res = await Promise.allSettled(chunks.map(function (c) { return getJson(DS + "/latest/dex/pairs/solana/" + c.join(","), 8000); }));
  res.forEach(function (r) {
    if (r.status !== "fulfilled") return;
    ((r.value && r.value.pairs) || []).forEach(function (p) {
      const mint = want[p.pairAddress], usd = num(p.priceUsd), nat = num(p.priceNative);
      if (!mint || !(usd > 0)) return;
      const price = p.baseToken && p.baseToken.address === mint ? usd : p.quoteToken && p.quoteToken.address === mint && nat > 0 ? usd / nat : null;
      if (price > 0) out[p.pairAddress] = { price: price, liq: num(p.liquidity && p.liquidity.usd) };
    });
  });
  return out;
}

// Tokens de Solana con la misma sigla (para detectar copias). Devuelve uno por dirección, con su capitalización
// y cuándo nació (el par más viejo: en pump.fun, el de la curva).
function symKey(s) { return String(s || "").toUpperCase().replace(/^\$/, "").replace(/[^A-Z0-9]/g, ""); }
async function dsSearchSymbol(sym) {
  const key = symKey(sym);
  if (!key) return [];
  const j = await getJson(DS + "/latest/dex/search?q=" + encodeURIComponent(key), 6000);
  const by = {};
  ((j && j.pairs) || []).forEach(function (p) {
    if (!p || p.chainId !== "solana" || !p.baseToken || symKey(p.baseToken.symbol) !== key) return;
    const x = dsPair(p), b = by[x.mint] || { mint: x.mint, symbol: x.symbol, name: x.name, mcap: null, createdAt: null, liq: -1 };
    // La capitalización sale del par con más liquidez (los pares chicos pueden tener precios absurdos).
    if ((x.liq || 0) > b.liq && (x.mcap != null || x.fdv != null)) { b.mcap = x.mcap || x.fdv; b.liq = x.liq || 0; }
    if (x.createdAt && (!b.createdAt || x.createdAt < b.createdAt)) b.createdAt = x.createdAt;
    by[x.mint] = b;
  });
  // Los de más capitalización primero: son los que importan para decidir si este es una copia.
  return Object.keys(by).map(function (k) { const b = by[k]; delete b.liq; return b; }).sort(function (a, b) { return (b.mcap || 0) - (a.mcap || 0); });
}

// Tokens de Solana que pagaron perfil o publicidad en DexScreener (suelen ser los que tienen comunidad detrás).
async function dsDiscovery() {
  const res = await Promise.allSettled([getJson(DS + "/token-profiles/latest/v1", 6000), getJson(DS + "/token-boosts/latest/v1", 6000)]);
  const mints = [];
  res.forEach(function (r) {
    if (r.status !== "fulfilled" || !Array.isArray(r.value)) return;
    r.value.forEach(function (x) { if (x && x.chainId === "solana" && x.tokenAddress) mints.push(x.tokenAddress); });
  });
  return Array.from(new Set(mints));
}

// ---------- RugCheck ----------
async function rugReport(mint) {
  const j = await getJson("https://api.rugcheck.xyz/v1/tokens/" + mint + "/report", 9000);
  return rugParse(j);
}

function rugParse(j) {
  if (!j || typeof j !== "object") return null;
  const token = j.token || {};
  const supplyRaw = num(token.supply);
  const decimals = num(token.decimals);
  // Cuentas del pool: no cuentan como "mayores tenedores" (son la liquidez, no una persona).
  const poolAccts = {};
  (j.markets || []).forEach(function (m) {
    if (!m) return;
    [m.pubkey, m.liquidityAAccount, m.liquidityBAccount, m.mintAAccount, m.mintBAccount].forEach(function (a) { if (a) poolAccts[a] = true; });
  });
  const holders = (j.topHolders || []).filter(function (h) { return h && !poolAccts[h.address] && !poolAccts[h.owner]; }).map(function (h) {
    return { address: h.address, owner: h.owner, pct: num(h.pct) || 0, insider: !!h.insider };
  }).sort(function (a, b) { return b.pct - a.pct; });
  const top10 = holders.slice(0, 10).reduce(function (s, h) { return s + h.pct; }, 0);
  const creatorRaw = num(j.creatorBalance);
  const creatorPct = creatorRaw != null && supplyRaw ? creatorRaw / supplyRaw * 100 : null;
  const risks = (j.risks || []).map(function (r) { return { name: r.name, level: r.level, value: r.value, description: r.description }; });
  // Redes de billeteras conectadas (compras coordinadas, repartos del creador) y antecedentes del creador.
  const supplyUi = supplyRaw != null && decimals != null ? supplyRaw / Math.pow(10, decimals) : null;
  const networks = (Array.isArray(j.insiderNetworks) ? j.insiderNetworks : []).map(function (n) {
    const size = num(n && (n.size != null ? n.size : n.activeAccounts)) || (n && Array.isArray(n.accounts) ? n.accounts.length : 0);
    let amt = num(n && (n.tokenAmount != null ? n.tokenAmount : n.amount));
    let pctN = num(n && n.pct);
    if (pctN == null && amt != null && supplyUi) { pctN = amt / supplyUi * 100; if (pctN > 100 && supplyRaw) pctN = amt / supplyRaw * 100; }
    return { size: size || 0, pct: pctN, type: n && n.type || null };
  });
  const netPct = networks.reduce(function (s, n) { return s + (n.pct || 0); }, 0);
  const netMax = networks.reduce(function (s, n) { return Math.max(s, n.size || 0); }, 0);
  const creatorLaunches = Array.isArray(j.creatorTokens) ? j.creatorTokens.length : null;
  const fee = j.transferFee && num(j.transferFee.pct);
  const mintAuth = j.mintAuthority !== undefined ? j.mintAuthority : token.mintAuthority;
  const freezeAuth = j.freezeAuthority !== undefined ? j.freezeAuthority : token.freezeAuthority;
  return {
    at: Date.now(),
    mintAuthority: mintAuth || null, freezeAuthority: freezeAuth || null,
    name: j.tokenMeta && j.tokenMeta.name || null, symbol: j.tokenMeta && j.tokenMeta.symbol || null,
    mutable: j.tokenMeta ? !!j.tokenMeta.mutable : null,
    supply: supplyRaw != null && decimals != null ? supplyRaw / Math.pow(10, decimals) : null,
    creator: j.creator || null, creatorPct: creatorPct,
    top1: holders.length ? holders[0].pct : 0, top10: top10, holdersKnown: (j.topHolders || []).length > 0,
    insiderHolders: holders.filter(function (h) { return h.insider; }).length,
    insidersDetected: num(j.graphInsidersDetected),
    totalHolders: num(j.totalHolders),
    score: num(j.score_normalised),
    rugged: !!j.rugged,
    networks: networks.length, networkPct: networks.length ? netPct : 0, networkMax: netMax,
    creatorLaunches: creatorLaunches, transferFeePct: fee || 0,
    launchpad: j.launchpad && (j.launchpad.name || j.launchpad.platform) || null,
    image: imgUrl(j.fileMeta && j.fileMeta.image),
    risks: risks
  };
}

// Velas de un pool (GeckoTerminal). tf: "1h" | "6h" | "24h" | "7d". Devuelve [[ms, apertura, máximo, mínimo, cierre]] de viejo a nuevo.
const TF = { "1h": ["minute", 1, 60], "6h": ["minute", 5, 72], "24h": ["minute", 15, 96], "7d": ["hour", 1, 168], "30d": ["hour", 1, 720] };
async function gtOhlcv(pool, tf) {
  const t = TF[tf] || TF["6h"];
  const j = await getJson(GT + "/networks/solana/pools/" + pool + "/ohlcv/" + t[0] + "?aggregate=" + t[1] + "&limit=" + t[2] + "&currency=usd", 8000, GT_H);
  const list = (j && j.data && j.data.attributes && j.data.attributes.ohlcv_list) || [];
  return list.map(function (r) { return [r[0] * 1000, num(r[1]), num(r[2]), num(r[3]), num(r[4]), num(r[5])]; }).filter(function (r) { return r[4] != null; }).sort(function (a, b) { return a[0] - b[0]; });
}

// ---------- Solana Tracker (francotiradores, compras en bloque y billeteras nuevas) ----------
// Plan gratis: 2.500 consultas por mes (clave en la variable SOLANATRACKER_KEY de Vercel). Se usa poco: solo cuando un
// token está por pasar todos los controles y en el análisis a pedido. Mide cuánto del token tienen todavía:
//   snipers   los que compraron en los primeros segundos
//   bundlers  varias billeteras que compraron en el mismo bloque al lanzarse
//   fresh     billeteras recién creadas para comprar este token
//   insiders  billeteras ligadas al creador
async function stRisk(mint, key) {
  const j = await getJson("https://data.solanatracker.io/tokens/" + mint, 8000, { "x-api-key": key });
  const r = j && j.risk;
  if (!r || typeof r !== "object") return null;
  const g = function (o) { return o && typeof o === "object" ? { n: num(o.count) || 0, pct: num(o.totalPercentage) || 0, initPct: num(o.totalInitialPercentage) } : null; };
  const out = { at: Date.now(), snipers: g(r.snipers), bundlers: g(r.bundlers), fresh: g(r.fresh), insiders: g(r.insiders),
    devPct: r.dev ? num(r.dev.percentage) : null, score: num(r.score), rugged: !!r.rugged };
  out.held = ["snipers", "bundlers", "fresh"].reduce(function (s, k) { return s + (out[k] ? out[k].pct : 0); }, 0);
  return out;
}

// ---------- pump.fun (no oficial) ----------
async function pumpGraduated() {
  const j = await getJson("https://frontend-api-v3.pump.fun/coins?offset=0&limit=50&sort=last_trade_timestamp&order=DESC&includeNsfw=false&complete=true", 6000);
  const list = Array.isArray(j) ? j : (j && (j.coins || j.data)) || [];
  return list.filter(function (c) { return c && c.mint && c.complete; }).map(function (c) {
    return { mint: c.mint, name: c.name, symbol: c.symbol, image: c.image_uri || null, twitter: c.twitter || null, telegram: c.telegram || null, website: c.website || null, creator: c.creator || null, createdAt: num(c.created_timestamp) };
  });
}

module.exports = { stRisk: stRisk, symKey: symKey, dsSearchSymbol: dsSearchSymbol, imgUrl: imgUrl, gtOhlcv: gtOhlcv, gtList: gtList, dsPools: dsPools, getJson: getJson, gtCandidates: gtCandidates, gtTokenPools: gtTokenPools, gtPool: gtPool, dsTokens: dsTokens, dsPair: dsPair, dsDiscovery: dsDiscovery, rugReport: rugReport, rugParse: rugParse, pumpGraduated: pumpGraduated };
