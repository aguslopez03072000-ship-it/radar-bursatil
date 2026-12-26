// Mesa de trabajo de la Cartera de Claude: en una sola lectura, todo lo que hace falta para decidir.
// GET /api/mesa        solo lee; no opera ni guarda nada.
//   cartera: efectivo, y cada posición con su sector, su financiamiento y a cuántos días típicos está la salida
//   sectores: cómo viene cada uno (la acción del medio, para que una sola no lo mueva)
//   acciones: todas las que se vigilan, con su sector, cuánto corrieron, cuánto se mueven en un día típico, la tasa de
//             financiamiento y el apalancamiento máximo que deja pasar demo/control.py

const signals = require("./_signals");
const futures = require("./_futures");
const demo = require("./_demo");
const sectores = require("./_sectores");
const rapid = require("./rapid");

const EXTRA = ["SPY", "QQQ", "TLT"];               // además de las acciones, si tienen perpetuo
const CRYPTO = ["BTC", "ETH", "SOL"];
const MAX_LOSS = 30, MIN_DAYS = 1.5;               // regla del 30% del margen y mínimo de demo/control.py

// Tipo de idea de las operaciones de antes del 23/12/2026, que no lo llevaban anotado.
const OLD = { "2026-12-06-1959-1": "rebote", "2026-12-07-1440-2": "noticia", "2026-12-10-1440-2": "tendencia", "2026-12-10-1440-3": "tendencia", "2026-12-11-1440-2": "noticia", "2026-12-14-1440-1": "cobertura", "2026-12-14-1440-2": "cobertura", "2026-12-14-1440-3": "balance", "2026-12-14-1440-4": "rebote", "2026-12-14-1445-2": "cobertura", "2026-12-15-1440-3": "cobertura", "2026-12-15-1440-4": "balance", "2026-12-16-1445-5": "balance", "2026-12-17-1441-4": "noticia", "2026-12-17-1441-5": "noticia", "2026-12-17-1740-4": "cobertura", "2026-12-18-1441-3": "tendencia", "2026-12-18-1441-4": "tendencia", "2026-12-21-1441-1": "tendencia", "2026-12-22-1443-1": "noticia" };
// Resultado por tipo de idea: cada posición cuenta una vez, con sus cierres parciales y lo que quede abierto.
function byType(v) {
  const P = {};
  (v.closed || []).filter(function (c) { return c.reason !== "reseteo"; }).concat(v.positions || []).forEach(function (x) {
    const id = x.posId || x.id, p = P[id] = P[id] || { tipo: x.tipo || OLD[id] || "sin anotar", pnl: 0 };
    p.pnl += x.pnl || 0;
  });
  const T = {};
  Object.keys(P).forEach(function (id) { const p = P[id], t = T[p.tipo] = T[p.tipo] || { tipo: p.tipo, operaciones: 0, ganan: 0, resultado: 0 }; t.operaciones++; if (p.pnl > 0) t.ganan++; t.resultado += p.pnl; });
  return Object.keys(T).map(function (k) { T[k].resultado = r(T[k].resultado, 2); return T[k]; }).sort(function (a, b) { return b.resultado - a.resultado; });
}

// Cierres completos anteriores a hoy, por fecha. Las cripto cierran a las 0 h UTC: su día se cuenta en UTC (como en
// demo/control.py); con la fecha de Nueva York la vela de hoy pasaba por la de ayer y "hoy" daba siempre cerca de 0.
function utcDate(ms) { return new Date(ms).toISOString().slice(0, 10); }
function closesBefore(series, crypto, nowMs) {
  const today = crypto ? utcDate(nowMs) : signals.ny(nowMs).date, m = {};
  for (let i = 0; i < series.t.length; i++) {
    const c = series.c[i], ms = series.t[i] * 1000, d = crypto ? utcDate(ms) : signals.ny(ms).date;
    if (typeof c === "number" && c > 0 && d < today) m[d] = c;
  }
  return m;
}
// Fecha que tiene que tener el último cierre: la rueda anterior a hoy (en cripto, ayer).
function lastSession(crypto, nowMs) {
  let t = Date.parse((crypto ? utcDate(nowMs) : signals.ny(nowMs).date) + "T12:00:00Z");
  do { t -= 86400000; } while (!crypto && !signals.isTradingDay(utcDate(t)));
  return utcDate(t);
}

// Repite los últimos 60 días de mercado con la cartera entera, sin contar los stops (igual que riesgo_dia() en demo/control.py).
// diaMalo: el cuarto peor de los 60, en % del valor. Límite: 6% en la cartera de prueba y 3% en lo que se copia en la cuenta real.
function riskOf(list, value, seriesOf, nowMs, limit) {
  const H = [];
  for (const p of list) {
    const s = seriesOf(p); if (!s) return null;
    H.push({ q: p.notional * (p.side === "short" ? -1 : 1), m: closesBefore(s, p.asset === "cripto", nowMs) });
  }
  if (!H.length || !(value > 0)) return { diaMalo: 0, peorDia: 0, limite: limit };
  const days = Object.keys(H[0].m).filter(function (k) { return H.every(function (h) { return h.m[k] > 0; }); }).sort().slice(-61);
  if (days.length < 31) return null;
  const v = [];
  for (let i = 1; i < days.length; i++) v.push(H.reduce(function (a, h) { return a + h.q * (h.m[days[i]] / h.m[days[i - 1]] - 1); }, 0) / value * 100);
  v.sort(function (a, b) { return a - b; });
  return { diaMalo: r(Math.max(0, -v[3])), peorDia: r(Math.max(0, -v[0])), limite: limit };
}

function r(x, d) { if (x == null || !isFinite(x)) return null; const f = Math.pow(10, d == null ? 1 : d); return Math.round(x * f) / f; }
function median(a) { const s = a.filter(function (x) { return x != null; }).sort(function (x, y) { return x - y; }), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; }

// Cuentas con los cierres completos anteriores a hoy (las mismas que hace demo/control.py) y el precio de ahora.
// Si falta el cierre de la rueda anterior (Yahoo a veces tarda en publicarlo: pasó el 23/12/2026), usa "extra", el último
// precio de esa rueda en las velas de una hora. Si tampoco está, "hoy", "d5" y "d20" van en null: es mejor no tener el
// dato que comparar con un día equivocado.
function facts(series, price, nowMs, crypto, extra) {
  const m = closesBefore(series, crypto, nowMs), last = lastSession(crypto, nowMs);
  if (!m[last] && extra > 0) m[last] = extra;
  const ok = !!m[last], c = Object.keys(m).sort().map(function (k) { return m[k]; }), n = c.length;
  if (n < 21) return null;
  let sum = 0;
  for (let i = n - 20; i < n; i++) sum += Math.abs(c[i] / c[i - 1] - 1) * 100;
  const typ = sum / 20, last20 = c.slice(-20), all = c.concat([price]), rsi = signals.rsiSeries(all);
  return {
    hoy: ok ? r((price / c[n - 1] - 1) * 100) : null, d5: ok ? r((price / c[n - 5] - 1) * 100) : null, d20: ok ? r((price / c[n - 20] - 1) * 100) : null,
    tipico: r(typ, 2), rsi: r(rsi[rsi.length - 1], 0),
    vsMax20: r((price / Math.max.apply(null, last20) - 1) * 100), vsMin20: r((price / Math.min.apply(null, last20) - 1) * 100),
    levMax: Math.min(5, Math.floor(MAX_LOSS / (MIN_DAYS * typ)))
  };
}
async function funding() {
  const x = await fetch("https://open-api.bingx.com/openApi/swap/v2/quote/premiumIndex", { signal: AbortSignal.timeout(8000) });
  const j = await x.json(), out = {};
  (Array.isArray(j && j.data) ? j.data : []).forEach(function (f) { const v = parseFloat(f.lastFundingRate); if (f.symbol && isFinite(v)) out[f.symbol] = r(v * 100, 4); });
  return out;
}

// Símbolos sin el cierre de la rueda anterior, y ese precio sacado de las velas de una hora (otra consulta a Yahoo).
function missingClose(sp, nowMs) {
  return Object.keys(sp).filter(function (k) { const cr = /-USD$/.test(k); return !closesBefore(sp[k], cr, nowMs)[lastSession(cr, nowMs)]; });
}
async function hourlyClose(syms, nowMs) {
  const out = {};
  if (!syms.length) return out;
  const h = await signals.yahooSpark(syms, "5d", "1h");
  Object.keys(h).forEach(function (k) { const cr = /-USD$/.test(k), v = closesBefore(h[k], cr, nowMs)[lastSession(cr, nowMs)]; if (v) out[k] = v; });
  return out;
}

module.exports = async function handler(req, res) {
  const nowMs = Date.now(), errors = [];
  const maps = await futures.futuresMaps().catch(function () { return {}; });
  const fixed = rapid.TICKERS;
  const auto = await signals.autoUniverse(maps.bingx, fixed, 150, nowMs);
  const cartera = await demo.getView(nowMs).catch(function (e) { errors.push("cartera: " + e.message); return null; });
  const held = ((cartera && cartera.positions) || []).filter(function (p) { return p.asset !== "cripto"; }).map(function (p) { return p.symbol; });
  const recent = ((cartera && cartera.closed) || []).filter(function (c) { return c.reason !== "reseteo" && nowMs - c.closedAt < 30 * 86400000; });
  const gone = recent.filter(function (c) { return c.asset !== "cripto"; }).map(function (c) { return c.symbol; });
  const tickers = Array.from(new Set(fixed.concat(auto, EXTRA, held, gone)));
  const syms = tickers.map(function (t) { return t.replace(".", "-"); }).concat(CRYPTO.map(function (t) { return t + "-USD"; }));
  const [sp, fund] = await Promise.all([
    signals.yahooSpark(syms, "3mo", "1d").catch(function (e) { errors.push("Yahoo: " + e.message); return {}; }),
    funding().catch(function (e) { errors.push("financiamiento: " + e.message); return {}; })
  ]);

  const faltan = missingClose(sp, nowMs);
  const hourly = await hourlyClose(faltan, nowMs).catch(function (e) { errors.push("cierre anterior: " + e.message); return {}; });

  const rows = [], byTicker = {}, sinDatos = [], sinCierre = [];
  tickers.concat(CRYPTO).forEach(function (t) {
    const crypto = CRYPTO.indexOf(t) >= 0, key = (crypto ? t + "-USD" : t.replace(".", "-")).toUpperCase(), s = sp[key];
    const ref = s && s.meta.regularMarketPrice;
    const bx = !maps.bingx || !ref ? null : crypto ? maps.bingx[t] : futures.match(maps.bingx, t, ref) || signals.directPerp(maps.bingx, t, ref);
    const f = bx ? facts(s, bx.price, nowMs, crypto, hourly[key]) : null;
    if (!f) { sinDatos.push(t); return; }
    const row = Object.assign({ t: t, sector: sectores.of(t), precio: bx.price }, f, { fund: fund[bx.symbol] != null ? fund[bx.symbol] : null, volBingx: r((bx.vol || 0) / 1e6, 1) });
    if (crypto) row.asset = "cripto";
    if (row.hoy == null) sinCierre.push(t);
    rows.push(row); byTicker[t] = row;
  });

  const groups = {};
  rows.forEach(function (x) { (groups[x.sector] = groups[x.sector] || []).push(x); });
  const secs = Object.keys(groups).map(function (k) {
    const g = groups[k], pick = function (f) { return r(median(g.map(function (x) { return x[f]; }))); };
    return { sector: k, acciones: g.length, hoy: pick("hoy"), d5: pick("d5"), d20: pick("d20") };
  }).sort(function (a, b) { return b.d5 - a.d5; });

  // Qué pasó después de cada salida: "siguio" es cuánto se movió el precio desde ahí a favor de la posición que cerré.
  // Positivo: salí antes de tiempo. Negativo: la salida evitó una pérdida.
  const despues = recent.map(function (c) {
    const b = byTicker[c.symbol];
    return b ? { id: c.posId, t: c.symbol, lado: c.side, tipo: c.tipo || OLD[c.posId] || null, motivo: c.reason, dias: r((nowMs - c.closedAt) / 86400000), salida: c.exit, ahora: b.precio, resultado: c.pnl, siguio: r((b.precio / c.exit - 1) * 100 * (c.side === "short" ? -1 : 1)) } : null;
  }).filter(Boolean);

  const seriesOf = function (p) { return sp[(p.asset === "cripto" ? p.symbol + "-USD" : p.symbol.replace(".", "-")).toUpperCase()]; };
  // Las de riesgo alto se copian en la cuenta real solo con "real": true, y a la mitad del tamaño (ver _real.js).
  const soloPrueba = function (p) { return !!p.soloPrueba || (p.risk === "alto" && !p.real); };
  let mine = null;
  if (cartera) {
    const cashPct = cartera.equity > 0 ? cartera.cash / cartera.equity * 100 : null;
    mine = {
      valor: cartera.equity, efectivo: cartera.cash, efectivoPct: r(cashPct),
      riesgo: riskOf(cartera.positions || [], cartera.equity, seriesOf, nowMs, 6),
      riesgoReal: riskOf((cartera.positions || []).filter(function (p) { return !soloPrueba(p); }).map(function (p) { return p.risk === "alto" ? Object.assign({}, p, { notional: p.notional / 2 }) : p; }), cartera.equity, seriesOf, nowMs, 3),
      porTipo: byType(cartera), esperando: cartera.pending || [], despues: despues,
      posiciones: (cartera.positions || []).map(function (p) {
        const d = p.side === "short" ? -1 : 1, b = byTicker[p.symbol] || {};
        const cap = p.entry * (1 - d * MAX_LOSS / 100 / p.lev), salida = p.stop && (p.stop - cap) * d > 0 ? p.stop : cap;
        const dist = (p.price - salida) / p.price * 100 * d;
        return { id: p.id, t: p.symbol, lado: p.side, lev: p.lev, tipo: p.tipo || OLD[p.id] || null, balance: p.balance || null, soloPrueba: soloPrueba(p), sector: p.sector || sectores.of(p.symbol), margen: p.invested, resultado: p.pnl, resultadoPct: p.pnlPct, precio: p.price, stop: p.stop, objetivo: p.target,
          salida: r(salida, 2), salidaPct: r(dist), salidaDias: b.tipico ? r(dist / b.tipico) : null, fund: p.fundRate != null ? r(p.fundRate * 100, 4) : b.fund != null ? b.fund : null, dias: r((nowMs - p.openedAt) / 86400000) };
      })
    };
  }
  res.setHeader("Cache-Control", errors.length ? "no-store" : "public, s-maxage=60");
  res.status(200).json({
    updated: new Date(nowMs).toISOString(), errors: errors,
    unidades: "hoy, d5, d20, tipico, vsMax20 y vsMin20 en %; fund en % cada 8 horas (positivo: pagan los largos); levMax: x máximo que pasa el control, 0 = se mueve demasiado; hoy, d5 y d20 en null: falta el cierre de la rueda anterior (lista en sinCierre), no lo tomes como 0; volBingx en millones de US$ en 24 h",
    cartera: mine, sectores: secs, acciones: rows, sinDatos: sinDatos, sinCierre: sinCierre
  });
};
module.exports._test = { facts: facts, closesBefore: closesBefore, lastSession: lastSession, missingClose: missingClose, hourlyClose: hourlyClose, riskOf: riskOf };
