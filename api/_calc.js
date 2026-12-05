// Cuenta de una posición en el perpetuo con margen aislado y sin stop loss ni take profit (como opera Agus):
// cuánto margen poner, cuánto queda la posición, dónde está la liquidación y cuánto se pierde o gana si la acción
// se mueve. La misma cuenta que la calculadora de la página.
// El archivo empieza con "_" para que Vercel no lo publique como ruta.

// Margen de mantenimiento: con 0,4% la cuenta coincide con la calculadora de BingX
// (NVDA largo x4 a 133,61 con margen aislado: liquidación 100,60).
const MMR = 0.004;
function liqPrice(e, lev, long) { return long ? e * (1 - 1 / lev) / (1 - MMR) : e * (1 + 1 / lev) / (1 + MMR); }

function n2(x, d) { return Number(x).toLocaleString("es-AR", { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d }); }
function usd(x) { return (x < 0 ? "-" : "") + "US$" + n2(Math.abs(x)); }

// p: { ticker?, entry, long (true/false), capital, marginPct (% del capital como margen), lev, fee (% por lado),
//      dailyMovePct? (cuánto se mueve la acción en un día normal) }
function size(p) {
  const e = +p.entry, cap = +p.capital, mPct = +(p.marginPct || 10), lev = Math.max(1, +(p.lev || 1)), fee = +(p.fee == null ? 0.05 : p.fee) / 100;
  if (!(e > 0)) return { ok: false, text: "Necesito el precio de entrada." };
  if (!(cap > 0)) return { ok: false, text: "Primero decime tu capital en BingX, por ejemplo: /capital 1000" };
  const long = p.long !== false;
  const margin = cap * mPct / 100;
  const notional = margin * lev;
  const units = Math.floor(notional / e * 1000) / 1000;
  const liq = liqPrice(e, lev, long);
  const liqPct = Math.abs(liq / e - 1) * 100; // cuánto tiene que ir en contra para liquidar
  const fees = notional * fee * 2;
  const move = function (pct) { return notional * pct / 100; };
  const lines = [
    (long ? "Largo" : "Corto") + (p.ticker ? " en " + p.ticker : "") + " a " + usd(e) + ", margen aislado.",
    "Margen: " + usd(margin) + " (" + n2(mPct, mPct % 1 ? 1 : 0) + "% de tu capital) con x" + n2(lev, 0) + " → posición de " + usd(notional) + " (" + n2(units, 3) + " acciones).",
    lev > 1 ? "Liquidación: " + usd(liq) + ", a " + n2(liqPct, 1) + "% en contra. Con eso perdés el margen entero (" + usd(margin) + ")" + (mPct < 100 ? ", no el resto de tu capital." : ".") : "Con x1 no hay liquidación.",
    "Si la acción se mueve 5% en contra " + (5 >= liqPct ? "te liquida y perdés el margen (" + usd(margin) + ")" : "perdés " + usd(move(5)) + " (" + n2(5 / liqPct * 100, 0) + "% del margen)") + "; 10% en contra, " + (10 >= liqPct ? (5 >= liqPct ? "lo mismo" : "te liquida (" + usd(margin) + ")") : usd(move(10))) + ".",
    "Si se mueve 5% a favor ganás " + usd(move(5)) + " (" + n2(5 * lev, 0) + "% sobre el margen).",
    "Comisiones de entrada y salida: unos " + usd(fees) + "."
  ];
  if (p.dailyMovePct > 0) {
    const d = p.dailyMovePct;
    lines.push((p.ticker || "La acción") + " se mueve en promedio " + n2(d, 1) + "% por día (de máximo a mínimo, últimas 14 ruedas).");
    if (lev > 1 && liqPct < 2 * d) lines.push("⚠️ La liquidación queda a menos de dos días de movimiento normal. Más seguro: x" + Math.max(1, Math.floor(100 / (3 * d))) + " o menos.");
  }
  if (mPct >= 50) lines.push("⚠️ Estás poniendo el " + n2(mPct, 0) + "% de tu capital como margen: el margen aislado no te protege mucho, porque si te liquida perdés casi todo lo que tenés en BingX.");
  if (lev >= 20) lines.push("⚠️ Con x" + n2(lev, 0) + " un movimiento de " + n2(liqPct, 1) + "% te liquida; en acciones eso pasa seguido, sobre todo con noticias o reportes.");
  lines.push("Liquidación calculada como BingX, con margen de mantenimiento de 0,4%; el financiamiento la puede mover un poco. Comisión " + n2(fee * 100) + "% por lado.");
  return { ok: true, long: long, margin: margin, notional: notional, units: units, liq: liq, liqPct: liqPct, text: lines.join("\n") };
}

module.exports = { size: size, liqPrice: liqPrice, MMR: MMR };
