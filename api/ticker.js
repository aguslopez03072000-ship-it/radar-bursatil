// Datos para la ficha de una acción (se abre al tocarla en la página).
// GET /api/ticker?s=TSLA&range=1d     (range: 1d, 5d o 1mo)
// Devuelve el precio y el gráfico (Yahoo), el perpetuo de BingX si lo tiene, y el historial de la ruptura del rango
// de apertura en largo y en corto (últimos 60 días, solo acciones de Wall Street).

const signals = require("./_signals");
const futures = require("./_futures");

const RANGES = { "1d": "5m", "5d": "30m", "1mo": "1d" };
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

module.exports = async function handler(req, res) {
  const q = req.query || {};
  const s = String(q.s || "").toUpperCase().trim();
  const range = RANGES[q.range] ? q.range : "1d";
  if (!/^[A-Z0-9.\-^=]{1,15}$/.test(s)) { res.status(400).json({ error: "Ticker inválido" }); return; }
  const nowMs = Date.now();

  let chart;
  try { chart = await signals.yahooChart(s, range, RANGES[range]); }
  catch (e) { res.status(200).json({ symbol: s, error: "Yahoo no tiene datos de " + s + " ahora" }); return; }
  const m = chart.meta || {};
  const points = [];
  for (let i = 0; i < chart.t.length; i++) if (typeof chart.c[i] === "number") points.push([chart.t[i] * 1000, Math.round(chart.c[i] * 10000) / 10000]);
  const price = m.regularMarketPrice || (points.length ? points[points.length - 1][1] : null);
  const prev = range === "1d" ? (m.chartPreviousClose || m.previousClose) : (points.length ? points[0][1] : null);
  const us = (m.exchangeTimezoneName || "") === "America/New_York" && (m.currency || "USD") === "USD";

  const [maps, bot] = await Promise.all([futures.futuresMaps().catch(function () { return {}; }), botUser()]);
  let perp = null;
  const bx = maps.bingx ? (futures.match(maps.bingx, s, price) || signals.directPerp(maps.bingx, s)) : null;
  if (bx) perp = { symbol: bx.symbol, price: bx.price, pct: m.regularMarketPrice ? (bx.price / m.regularMarketPrice - 1) * 100 : null, change24h: isFinite(bx.change24h) ? bx.change24h : null };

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

  res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
  res.status(200).json({
    symbol: s, name: m.longName || m.shortName || s, currency: m.currency || "USD", exchange: m.fullExchangeName || m.exchangeName || null,
    price: price, prevClose: prev, changePct: price && prev ? (price / prev - 1) * 100 : null,
    dayHigh: m.regularMarketDayHigh || null, dayLow: m.regularMarketDayLow || null,
    high52: m.fiftyTwoWeekHigh || null, low52: m.fiftyTwoWeekLow || null,
    marketTime: m.regularMarketTime ? new Date(m.regularMarketTime * 1000).toISOString() : null,
    range: range, points: points, perp: perp, history: history, bot: bot || null, us: us
  });
};
