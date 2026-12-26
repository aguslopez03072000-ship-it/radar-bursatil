// Datos para la ficha de una acción (se abre al tocarla en la página).
// GET /api/ticker?s=TSLA&range=1d     (range: 1d, 5d o 1mo)
// Devuelve el precio y el gráfico (Yahoo), el perpetuo de BingX si lo tiene, y el historial de la ruptura del rango
// de apertura en largo y en corto (últimos 60 días, solo acciones de Wall Street).

const signals = require("./_signals");
const futures = require("./_futures");
const store = require("./_store");

const RANGES = { "1d": "5m", "5d": "30m", "1mo": "1d", "3mo": "1d", "6mo": "1d", "1y": "1d", "5y": "1wk" };
let botName = null;

async function botUser() {
  if (botName !== null) return botName;
  const token = process.env.TELEGRAM_TOKEN;
  if (!token) return (botName = "");
  try {
    const r = await fetch("https://api.telegram.org/bot" + token + "/getMe", { signal: AbortSignal.timeout(4000) });
    const j = await r.json();
    botName = (j && j.ok && j.result && j.result.username) || "";
  } catch (e) { botName = ""; }
  return botName;
}

// ¿La clave de dueño es la que creó el bot con /enlace? Solo así se devuelve el nombre del bot (para el botón
// "Crear aviso en Telegram"): a cualquier otro visitante de la página no se le muestra.
let ownerCache = { at: 0, token: null };
async function ownerOk(given) {
  if (!given || !store.enabled()) return false;
  if (Date.now() - ownerCache.at > 60000) {
    let o = null;
    try { o = await store.getJSON("radar:owner"); } catch (e) { o = null; }
    ownerCache = { at: Date.now(), token: o && o.token || null };
  }
  return !!ownerCache.token && String(given) === ownerCache.token;
}

// Lista pública de contratos de BingX (una vez por hora). Devuelve los campos del contrato pedido.
let contractsCache = { at: 0, map: null };
async function bingxContract(symbol) {
  if (!contractsCache.map || Date.now() - contractsCache.at > 3600000) {
    const r = await fetch("https://open-api.bingx.com/openApi/swap/v2/quote/contracts", { signal: AbortSignal.timeout(8000) });
    const j = await r.json();
    const map = {}; (j && j.data || []).forEach(function (c) { if (c && c.symbol) map[c.symbol] = c; });
    contractsCache = { at: Date.now(), map: map };
  }
  return contractsCache.map[symbol] || null;
}

module.exports = async function handler(req, res) {
  const q = req.query || {};
  const s = String(q.s || "").toUpperCase().trim();
  const range = RANGES[q.range] ? q.range : "1d";
  if (!/^[A-Z0-9.\-^=]{1,15}$/.test(s)) { res.status(400).json({ error: "Ticker inválido" }); return; }
  const nowMs = Date.now();

  // Las cripto operan las 24 horas y para Yahoo su "día" empieza a la medianoche de Londres (21 de Argentina): a las
  // 21:30 el gráfico de "Hoy" tendría media hora. Para ellas, "Hoy" son las últimas 24 horas.
  const cryptoSym = /-USD$/.test(s);
  const rolling = cryptoSym && range === "1d";
  let chart;
  try { chart = await signals.yahooChart(s, rolling ? "2d" : range, RANGES[range]); }
  catch (e) { res.status(200).json({ symbol: s, error: "Yahoo no tiene datos de " + s + " ahora" }); return; }
  const m = chart.meta || {};
  let points = [];
  for (let i = 0; i < chart.t.length; i++) if (typeof chart.c[i] === "number") points.push([chart.t[i] * 1000, Math.round(chart.c[i] * 10000) / 10000]);
  if (rolling && points.length) {
    const lastT = points[points.length - 1][0];
    points = points.filter(function (p) { return p[0] >= lastT - 24 * 3600000; });
  }
  const price = m.regularMarketPrice || (points.length ? points[points.length - 1][1] : null);
  const prev = rolling ? (points.length ? points[0][1] : null) : range === "1d" ? (m.chartPreviousClose || m.previousClose) : (points.length ? points[0][1] : null);
  const us = (m.exchangeTimezoneName || "") === "America/New_York" && (m.currency || "USD") === "USD";

  const owner = await ownerOk(q.owner);
  const [maps, bot] = await Promise.all([futures.futuresMaps().catch(function () { return {}; }), owner ? botUser() : Promise.resolve("")]);
  let perp = null;
  // Cripto (BTC-USD, ETH-USD...): el perpetuo de BingX es <SIGLA>-USDT, si su precio se parece al de Yahoo.
  const crypto = /-USD$/.test(s) || m.instrumentType === "CRYPTOCURRENCY";
  let bx = null;
  if (maps.bingx && crypto) {
    const c = maps.bingx[s.replace(/-USD$/, "")];
    if (c && price && Math.abs(c.price / price - 1) < 0.05) bx = c;
  } else if (maps.bingx) bx = futures.match(maps.bingx, s, price) || signals.directPerp(maps.bingx, s, price);
  if (bx) perp = { symbol: bx.symbol, price: bx.price, pct: m.regularMarketPrice ? (bx.price / m.regularMarketPrice - 1) * 100 : null, change24h: isFinite(bx.change24h) ? bx.change24h : null };
  // Con &fund=1 (lo usa Claude para responder preguntas): tasa de financiamiento vigente del perpetuo, en % cada 8 horas.
  if (perp && q.fund === "1") {
    try {
      const r = await fetch("https://open-api.bingx.com/openApi/swap/v2/quote/premiumIndex?symbol=" + encodeURIComponent(perp.symbol), { signal: AbortSignal.timeout(5000) });
      const j = await r.json(); const d = Array.isArray(j && j.data) ? j.data[0] : j && j.data;
      const rate = parseFloat(d && d.lastFundingRate), next = +(d && d.nextFundingTime);
      if (isFinite(rate)) { perp.fundRatePct = Math.round(rate * 1e6) / 1e4; perp.fundNext = next > 0 ? next : null; }
    } catch (e) { /* sin dato de financiamiento */ }
    // Datos públicos del contrato en BingX (estado y horario), para saber si se puede operar fuera de la rueda.
    try { perp.contract = await bingxContract(perp.symbol); } catch (e) { /* sin dato del contrato */ }
    // ¿Se puede operar ahora? BingX no publica el horario de cada contrato, así que se mira la última operación del
    // perpetuo (si nadie operó en media hora, casi seguro está cerrado) y si la copia en la demo vio "mercado cerrado".
    const lastTrade = async function (host) {
      const r = await fetch(host + "/openApi/swap/v2/quote/trades?symbol=" + encodeURIComponent(perp.symbol) + "&limit=1", { signal: AbortSignal.timeout(5000) });
      const j = await r.json(); const t = Array.isArray(j && j.data) ? j.data[0] : null;
      return t && +t.time > 0 ? +t.time : null;
    };
    const lt = await Promise.allSettled([lastTrade("https://open-api.bingx.com"), lastTrade("https://open-api-vst.bingx.com")]);
    if (lt[0].status === "fulfilled" && lt[0].value) { perp.lastTradeAt = lt[0].value; perp.lastTradeMin = Math.round((Date.now() - lt[0].value) / 60000); }
    // La cuenta demo tiene su propio horario (más corto) para algunas acciones.
    if (lt[1].status === "fulfilled" && lt[1].value) { perp.demoLastTradeAt = lt[1].value; perp.demoLastTradeMin = Math.round((Date.now() - lt[1].value) / 60000); }

    try { const c = await store.getJSON("radar:espejo:cerrado:" + perp.symbol); if (c) perp.closedSeen = c; } catch (e) { /* sin dato */ }
    // "mercado": si ahora se puede operar en el BingX real, que es el horario que manda (pedido de Agus del 26/12/2026).
    // Cerrado = nadie operó ese contrato en la última media hora. "mercadoDemo": lo mismo en la cuenta demo (o la copia
    // vio "mercado cerrado" hace menos de 10 minutos); si está cerrada, la demo copia más tarde.
    if (lt[0].status === "fulfilled") perp.mercado = perp.lastTradeMin == null || perp.lastTradeMin >= 30 ? "cerrado" : "abierto";
    else perp.mercado = "sin dato";
    const demoClosedRecent = perp.closedSeen && Date.now() - perp.closedSeen.at < 10 * 60000;
    if (lt[1].status === "fulfilled") perp.mercadoDemo = demoClosedRecent || perp.demoLastTradeMin == null || perp.demoLastTradeMin >= 30 ? "cerrado" : "abierto";
    else perp.mercadoDemo = "sin dato";
  }

  // Historial de la ruptura del rango de apertura (pesado: solo en la primera carga de la ficha).
  let history = null;
  if (q.hist !== "0" && us) {
    const pick = function (h) { return h && !h.error ? { sessions: h.sessions, triggered: h.triggered, favor: h.favor, avgClose: h.avgClose, avgAdverse: h.avgAdverse, worstAdverse: h.worstAdverse, verdict: signals.historyVerdict(h) } : null; };
    const [lg, sh] = await Promise.all([
      signals.orbHistory(s, "largo", nowMs).catch(function () { return null; }),
      signals.orbHistory(s, "corto", nowMs).catch(function () { return null; })
    ]);
    history = { largo: pick(lg), corto: pick(sh) };
  }

  res.setHeader("Cache-Control", q.owner ? "private, no-store" : "public, s-maxage=60, stale-while-revalidate=300");
  res.status(200).json({
    symbol: s, name: m.longName || m.shortName || s, currency: m.currency || "USD", exchange: m.fullExchangeName || m.exchangeName || null,
    price: price, prevClose: prev, changePct: price && prev ? (price / prev - 1) * 100 : null,
    dayHigh: rolling && points.length ? Math.max.apply(null, points.map(function (p) { return p[1]; })) : (m.regularMarketDayHigh || null),
    dayLow: rolling && points.length ? Math.min.apply(null, points.map(function (p) { return p[1]; })) : (m.regularMarketDayLow || null),
    high52: m.fiftyTwoWeekHigh || null, low52: m.fiftyTwoWeekLow || null,
    marketTime: m.regularMarketTime ? new Date(m.regularMarketTime * 1000).toISOString() : null,
    range: range, rolling: rolling, points: points, perp: perp, history: history, bot: bot || null, us: us
  });
};
