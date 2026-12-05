// Tamaño de posición en el perpetuo (la misma cuenta que la calculadora de la página, adaptada de trader-budget y trader-risk).
// El archivo empieza con "_" para que Vercel no lo publique como ruta.

function n2(x, d) { return x.toLocaleString("es-AR", { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d }); }
function usd(x) { return "US$" + n2(x); }

// p: { entry, stop, target?, capital, risk (%), lev, fee (% por lado) } -> { ok, text, ... }
function size(p) {
  const e = +p.entry, s = +p.stop, t = p.target ? +p.target : null;
  const cap = +p.capital, risk = +(p.risk || 1), lev = +(p.lev || 1), fee = +(p.fee == null ? 0.05 : p.fee) / 100;
  if (!(e > 0 && s > 0) || e === s) return { ok: false, text: "Necesito una entrada y un stop distintos." };
  if (!(cap > 0)) return { ok: false, text: "Primero decime tu capital en BingX, por ejemplo: /capital 1000" };
  const long = s < e;
  if (t && (long ? t <= e : t >= e)) return { ok: false, text: long ? "En un largo el objetivo va arriba de la entrada." : "En un corto el objetivo va debajo de la entrada." };
  const maxLoss = cap * risk / 100;
  const dist = Math.abs(e - s), distPct = dist / e;
  const perUnit = dist + fee * (e + s);
  let units = Math.floor(maxLoss / perUnit * 1000) / 1000;
  const capUnits = Math.floor(cap * lev / e * 1000) / 1000;
  const limited = capUnits < units;
  if (limited) units = capUnits;
  const notional = units * e, loss = units * perUnit;
  const lines = [
    (long ? "Largo" : "Corto") + " con entrada " + usd(e) + " y stop " + usd(s) + " (" + n2(distPct * 100) + "% de distancia).",
    "Tamaño: " + n2(units, 3) + " acciones, unos " + usd(notional) + " de posición (" + n2(notional / cap) + " veces tu capital).",
    "Margen con x" + n2(lev, 0) + ": " + usd(notional / lev) + ".",
    "Si salta el stop perdés unos " + usd(loss) + " (" + n2(loss / cap * 100) + "% de " + usd(cap) + "), con comisiones."
  ];
  if (t) { const gain = units * (Math.abs(t - e) - fee * (e + t)); lines.push("Si llega al objetivo " + usd(t) + " ganás unos " + usd(gain) + " (" + n2(loss > 0 ? gain / loss : 0, 1) + "R)."); }
  const safe = Math.max(1, Math.floor(1 / (2 * distPct)));
  if (limited) lines.push("⚠️ Con x" + n2(lev, 0) + " tu capital no alcanza para arriesgar el " + n2(risk) + "%: la posición queda limitada por el margen.");
  if (lev > 1 && 1 / lev <= distPct) lines.push("🚨 Con x" + n2(lev, 0) + " te liquidan antes de que salte el stop. No pases de x" + safe + ".");
  else if (lev > 1 && 1 / lev < 2 * distPct) lines.push("⚠️ La liquidación queda cerca del stop. Más seguro: x" + safe + " o menos.");
  lines.push("Riesgo " + n2(risk) + "%, comisión " + n2(fee * 100) + "% por lado. Liquidación aproximada (margen aislado).");
  return { ok: true, long: long, units: units, notional: notional, loss: loss, text: lines.join("\n") };
}

module.exports = { size: size };
