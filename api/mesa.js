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
const MAX_CASH = 40;                               // % de efectivo (regla de Agus)

function r(x, d) { if (x == null || !isFinite(x)) return null; const f = Math.pow(10, d == null ? 1 : d); return Math.round(x * f) / f; }
function median(a) { const s = a.filter(function (x) { return x != null; }).sort(function (x, y) { return x - y; }), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; }

// Cuentas con los cierres completos anteriores a hoy (las mismas que hace demo/control.py) y el precio de ahora.
function facts(series, price, nowMs) {
  const d = signals.dailyCloses(series, nowMs), today = signals.ny(nowMs).date;
  const c = d.closes.filter(function (_, i) { return d.dates[i] < today; }), n = c.length;
  if (n < 21) return null;
  let sum = 0;
  for (let i = n - 20; i < n; i++) sum += Math.abs(c[i] / c[i - 1] - 1) * 100;
  const typ = sum / 20, last20 = c.slice(-20), all = c.concat([price]), rsi = signals.rsiSeries(all);
  return {
    hoy: r((price / c[n - 1] - 1) * 100), d5: r((price / c[n - 5] - 1) * 100), d20: r((price / c[n - 20] - 1) * 100),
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

module.exports = async function handler(req, res) {
  const nowMs = Date.now(), errors = [];
  const maps = await futures.futuresMaps().catch(function () { return {}; });
  const fixed = rapid.TICKERS;
  const auto = await signals.autoUniverse(maps.bingx, fixed, 150, nowMs);
  const cartera = await demo.getView(nowMs).catch(function (e) { errors.push("cartera: " + e.message); return null; });
  const held = ((cartera && cartera.positions) || []).filter(function (p) { return p.asset !== "cripto"; }).map(function (p) { return p.symbol; });
  const tickers = Array.from(new Set(fixed.concat(auto, EXTRA, held)));
  const syms = tickers.map(function (t) { return t.replace(".", "-"); }).concat(CRYPTO.map(function (t) { return t + "-USD"; }));
  const [sp, fund] = await Promise.all([
    signals.yahooSpark(syms, "3mo", "1d").catch(function (e) { errors.push("Yahoo: " + e.message); return {}; }),
    funding().catch(function (e) { errors.push("financiamiento: " + e.message); return {}; })
  ]);

  const rows = [], byTicker = {}, sinDatos = [];
  tickers.concat(CRYPTO).forEach(function (t) {
    const crypto = CRYPTO.indexOf(t) >= 0, s = sp[(crypto ? t + "-USD" : t.replace(".", "-")).toUpperCase()];
    const ref = s && s.meta.regularMarketPrice;
    const bx = !maps.bingx || !ref ? null : crypto ? maps.bingx[t] : futures.match(maps.bingx, t, ref) || signals.directPerp(maps.bingx, t, ref);
    const f = bx ? facts(s, bx.price, nowMs) : null;
    if (!f) { sinDatos.push(t); return; }
    const row = Object.assign({ t: t, sector: sectores.of(t), precio: bx.price }, f, { fund: fund[bx.symbol] != null ? fund[bx.symbol] : null, volBingx: r((bx.vol || 0) / 1e6, 1) });
    if (crypto) row.asset = "cripto";
    rows.push(row); byTicker[t] = row;
  });

  const groups = {};
  rows.forEach(function (x) { (groups[x.sector] = groups[x.sector] || []).push(x); });
  const secs = Object.keys(groups).map(function (k) {
    const g = groups[k], pick = function (f) { return r(median(g.map(function (x) { return x[f]; }))); };
    return { sector: k, acciones: g.length, hoy: pick("hoy"), d5: pick("d5"), d20: pick("d20") };
  }).sort(function (a, b) { return b.d5 - a.d5; });

  let mine = null;
  if (cartera) {
    const cashPct = cartera.equity > 0 ? cartera.cash / cartera.equity * 100 : null;
    mine = {
      valor: cartera.equity, efectivo: cartera.cash, efectivoPct: r(cashPct),
      faltaInvertir: cashPct > MAX_CASH ? r(cartera.cash - cartera.equity * MAX_CASH / 100, 0) : 0,
      posiciones: (cartera.positions || []).map(function (p) {
        const d = p.side === "short" ? -1 : 1, b = byTicker[p.symbol] || {};
        const cap = p.entry * (1 - d * MAX_LOSS / 100 / p.lev), salida = p.stop && (p.stop - cap) * d > 0 ? p.stop : cap;
        const dist = (p.price - salida) / p.price * 100 * d;
        return { id: p.id, t: p.symbol, lado: p.side, lev: p.lev, sector: sectores.of(p.symbol), margen: p.invested, resultado: p.pnl, resultadoPct: p.pnlPct, precio: p.price, stop: p.stop, objetivo: p.target,
          salida: r(salida, 2), salidaPct: r(dist), salidaDias: b.tipico ? r(dist / b.tipico) : null, fund: p.fundRate != null ? r(p.fundRate * 100, 4) : b.fund != null ? b.fund : null, dias: r((nowMs - p.openedAt) / 86400000) };
      })
    };
  }
  res.setHeader("Cache-Control", errors.length ? "no-store" : "public, s-maxage=60");
  res.status(200).json({
    updated: new Date(nowMs).toISOString(), errors: errors,
    unidades: "hoy, d5, d20, tipico, vsMax20 y vsMin20 en %; fund en % cada 8 horas (positivo: pagan los largos); levMax: x máximo que pasa el control, 0 = se mueve demasiado; volBingx en millones de US$ en 24 h",
    cartera: mine, sectores: secs, acciones: rows, sinDatos: sinDatos
  });
};
