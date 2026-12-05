// Tus posiciones abiertas en los perpetuos de BingX, con una clave de API de SOLO LECTURA (no puede operar).
// Variables en Vercel: BINGX_API_KEY y BINGX_API_SECRET. Sin ellas, esta parte no hace nada.
// Avisa (una vez por escalón o por evento):
//   - liquidación cerca: el precio está a menos de 5%, 3% o 1,5% de la liquidación;
//   - posición sin stop: no hay ninguna orden de stop para ese contrato, 5 minutos después de verla abierta;
//   - financiamiento en contra: la tasa de financiamiento es de 0,1% o más por período y la pagás vos;
//   - reporte hoy: la empresa presenta su balance hoy y tenés la posición abierta.
// Firma de las consultas según la documentación oficial de BingX (HMAC SHA256 sobre los parámetros ordenados).
// El archivo empieza con "_" para que Vercel no lo publique como ruta.

const crypto = require("crypto");
const store = require("./_store");

const HOSTS = ["https://open-api.bingx.com", "https://open-api.bingx.pro"];
const LIQ_STEPS = [5, 3, 1.5];
const FUNDING_MIN = 0.001; // 0,1% por período
const NOSTOP_GRACE = 5 * 60000;

function conf() { return { key: process.env.BINGX_API_KEY || "", secret: process.env.BINGX_API_SECRET || "" }; }
function enabled() { const c = conf(); return !!(c.key && c.secret); }

// Los IDs de BingX no entran en un número de JavaScript: se leen como texto.
function parseBig(text) { return JSON.parse(String(text).replace(/([:\[,]\s*)(\d{16,})(?=\s*[,\}\]])/g, '$1"$2"')); }

async function signedGet(path, params) {
  const c = conf();
  const all = Object.assign({}, params || {}, { timestamp: Date.now(), recvWindow: 5000 });
  const qs = Object.keys(all).sort().map(function (k) { return k + "=" + all[k]; }).join("&");
  const sig = crypto.createHmac("sha256", c.secret).update(qs).digest("hex");
  let lastErr;
  for (const host of HOSTS) {
    let r;
    try {
      r = await fetch(host + path + "?" + qs + "&signature=" + sig, { headers: { "X-BX-APIKEY": c.key, "X-SOURCE-KEY": "BX-AI-SKILL" }, redirect: "error", signal: AbortSignal.timeout(6000) });
    } catch (e) { lastErr = e; continue; } // solo se prueba el otro dominio si falla la red
    const j = parseBig(await r.text());
    if (!r.ok || (j && j.code !== 0)) throw new Error("BingX " + path.split("/").pop() + ": " + ((j && j.msg) || ("HTTP " + r.status)));
    return j.data;
  }
  throw lastErr || new Error("BingX no respondió");
}

async function publicGet(path) {
  const r = await fetch(HOSTS[0] + path, { headers: { "X-SOURCE-KEY": "BX-AI-SKILL" }, signal: AbortSignal.timeout(6000) });
  const j = parseBig(await r.text());
  if (!r.ok || (j && j.code !== 0)) throw new Error("BingX " + path.split("?")[0].split("/").pop() + ": " + ((j && j.msg) || ("HTTP " + r.status)));
  return j.data;
}

function tickerOf(symbol) {
  const base = String(symbol || "").toUpperCase().replace(/-USDT$|-USDC$|-USD$/, "");
  const m = /^NCSK([A-Z]{1,6})\d?USD$/.exec(base);
  return m ? m[1] : base;
}

// Todo lo que hace falta de tu cuenta, en tres consultas.
async function snapshot() {
  const [pos, orders, prem] = await Promise.all([
    signedGet("/openApi/swap/v2/user/positions"),
    signedGet("/openApi/swap/v2/trade/openOrders"),
    publicGet("/openApi/swap/v2/quote/premiumIndex").catch(function () { return []; })
  ]);
  const ords = Array.isArray(orders) ? orders : ((orders && orders.orders) || []);
  const premBy = {};
  (Array.isArray(prem) ? prem : [prem]).forEach(function (p) { if (p && p.symbol) premBy[p.symbol] = p; });
  const list = (Array.isArray(pos) ? pos : []).filter(function (p) { return p && Math.abs(parseFloat(p.positionAmt)) > 0; }).map(function (p) {
    const long = String(p.positionSide).toUpperCase() !== "SHORT" && !(String(p.positionSide).toUpperCase() === "BOTH" && parseFloat(p.positionAmt) < 0);
    const pr = premBy[p.symbol] || {};
    const mark = parseFloat(pr.markPrice) || parseFloat(p.markPrice) || null;
    const liq = parseFloat(p.liquidationPrice) || null;
    const stops = ords.filter(function (o) {
      return o.symbol === p.symbol && /STOP/.test(String(o.type)) && !/TAKE_PROFIT/.test(String(o.type)) &&
        (!o.positionSide || o.positionSide === "BOTH" || String(o.positionSide).toUpperCase() === String(p.positionSide).toUpperCase());
    });
    const rate = parseFloat(pr.lastFundingRate);
    return {
      id: String(p.positionId || (p.symbol + "|" + p.positionSide)), symbol: p.symbol, ticker: tickerOf(p.symbol), long: long,
      amt: Math.abs(parseFloat(p.positionAmt)), entry: parseFloat(p.avgPrice), mark: mark, liq: liq, lev: p.leverage, isolated: !!p.isolated,
      pnl: parseFloat(p.unrealizedProfit), value: parseFloat(p.positionValue) || (mark ? mark * Math.abs(parseFloat(p.positionAmt)) : null),
      liqDistPct: mark && liq ? Math.abs(mark - liq) / mark * 100 : null,
      stops: stops.map(function (o) { return parseFloat(o.stopPrice || o.price) || null; }),
      funding: isFinite(rate) ? { rate: rate, next: pr.nextFundingTime || null, hours: pr.fundingIntervalHours || null, against: long ? rate > 0 : rate < 0 } : null
    };
  });
  return list;
}

function usd(x) { return (x < 0 ? "-" : "") + "US$" + Math.abs(Number(x)).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function pct(x, d) { return Number(x).toLocaleString("es-AR", { minimumFractionDigits: d == null ? 1 : d, maximumFractionDigits: d == null ? 1 : d }) + "%"; }
function fmtAR(ms) { return new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms)); }
function side(p) { return (p.long ? "largo" : "corto") + " en " + p.ticker; }

// Revisión de cada minuto: devuelve los avisos nuevos. mem: memoria de avisos (como la de rapid) { clave: { until } }.
// reportsToday: tickers que presentan balance hoy (de watchlist.json).
async function check(nowMs, mem, reportsToday) {
  if (!enabled()) return { enabled: false, messages: [] };
  const list = await snapshot();
  const seen = store.enabled() ? await store.hgetall("radar:pos:seen").catch(function () { return {}; }) : {};
  const newSeen = {};
  const alerts = [];
  const sentNow = function (k) { return mem[k] && mem[k].until > nowMs; };
  list.forEach(function (p) {
    newSeen[p.id] = seen[p.id] || String(nowMs);
    // Liquidación cerca: un aviso por escalón (5%, 3%, 1,5%).
    if (p.liqDistPct != null) {
      const step = LIQ_STEPS.filter(function (s) { return p.liqDistPct <= s; }).pop();
      if (step && !sentNow("POS|" + p.id + "|liq|" + step)) alerts.push({ key: "POS|" + p.id + "|liq|" + step, ttl: 6 * 3600000, high: true, line: "🚨 " + side(p) + ": el precio (" + usd(p.mark) + ") está a " + pct(p.liqDistPct) + " de la liquidación (" + usd(p.liq) + "). x" + p.lev + (p.isolated ? ", margen aislado" : ", margen cruzado") + "." });
    }
    // Sin stop, después de 5 minutos abierta.
    if (!p.stops.length && nowMs - parseInt(newSeen[p.id], 10) >= NOSTOP_GRACE && !sentNow("POS|" + p.id + "|nostop")) {
      alerts.push({ key: "POS|" + p.id + "|nostop", ttl: 12 * 3600000, line: "🛑 " + side(p) + " no tiene stop puesto. Entrada " + usd(p.entry) + ", ahora " + (p.mark ? usd(p.mark) : "-") + ", resultado " + usd(p.pnl) + "." + (p.liq ? " Liquidación en " + usd(p.liq) + "." : "") });
    }
    // Financiamiento en contra.
    const f = p.funding;
    if (f && f.against && Math.abs(f.rate) >= FUNDING_MIN && p.value) {
      const k = "POS|" + p.id + "|fund|" + (f.next || "x");
      if (!sentNow(k)) alerts.push({ key: k, ttl: 12 * 3600000, line: "💸 " + side(p) + ": el financiamiento está en " + pct(f.rate * 100, 3) + (f.hours ? " cada " + f.hours + " h" : "") + " y lo pagás vos: unos " + usd(Math.abs(f.rate) * p.value) + " por período" + (f.next ? ", el próximo a las " + fmtAR(f.next) : "") + "." });
    }
    // Reporte hoy.
    const today = new Date(nowMs).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    if ((reportsToday || []).indexOf(p.ticker) !== -1 && !sentNow("POS|" + p.id + "|earn|" + today)) {
      alerts.push({ key: "POS|" + p.id + "|earn|" + today, ttl: 24 * 3600000, line: "📅 " + side(p) + ": la empresa presenta su balance hoy. Revisá el stop y el tamaño antes del reporte." });
    }
  });
  if (store.enabled()) {
    const ops = [["DEL", "radar:pos:seen"]];
    const flat = []; Object.keys(newSeen).forEach(function (k) { flat.push(k, newSeen[k]); });
    if (flat.length) ops.push(["HSET", "radar:pos:seen"].concat(flat));
    await store.pipeline(ops).catch(function () {});
  }
  const messages = [];
  if (alerts.length) {
    messages.push({
      kind: "posicion", high: alerts.some(function (a) { return a.high; }),
      title: alerts.length === 1 ? "Ojo con tu posición" : alerts.length + " avisos sobre tus posiciones",
      text: alerts.map(function (a) { return a.line; }).join("\n\n"),
      keys: alerts.map(function (a) { return a.key; }), ttls: alerts.map(function (a) { return a.ttl; })
    });
  }
  return { enabled: true, positions: list, messages: messages, held: list.map(function (p) { return p.ticker; }) };
}

// Para el comando /posiciones del bot.
function describe(list) {
  if (!list.length) return "No tenés posiciones abiertas en los perpetuos de BingX.";
  return list.map(function (p) {
    return (p.long ? "▲ " : "▼ ") + p.ticker + " " + (p.long ? "largo" : "corto") + " x" + p.lev + ": " + p.amt + " a " + usd(p.entry) + (p.mark ? ", ahora " + usd(p.mark) : "") +
      ". Resultado " + usd(p.pnl) + "." + (p.liq ? " Liquidación " + usd(p.liq) + (p.liqDistPct != null ? " (" + pct(p.liqDistPct) + ")" : "") + "." : "") +
      (p.stops.length ? " Stop en " + p.stops.filter(Boolean).map(usd).join(", ") + "." : " ⚠️ Sin stop.") +
      (p.funding ? " Financiamiento " + pct(p.funding.rate * 100, 3) + (p.funding.against ? " (lo pagás)" : " (lo cobrás)") + "." : "");
  }).join("\n\n");
}

async function takerFee() {
  const d = await signedGet("/openApi/swap/v2/user/commissionRate");
  const c = (d && d.commission) || d || {};
  return parseFloat(c.takerCommissionRate);
}

module.exports = { enabled: enabled, snapshot: snapshot, check: check, describe: describe, takerFee: takerFee, tickerOf: tickerOf, _test: { parseBig: parseBig } };
