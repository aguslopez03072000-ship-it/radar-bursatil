// Balances cerca, para los exámenes de FTMO: sus reglas prohíben abrir una acción con un balance programado. Las fechas salen de
// demo/balances.json, que mantienen las tareas programadas (Nasdaq no permite que un programa consulte su calendario).
// Una acción sin fecha futura en la lista no se compra: es mejor perder una entrada que romper la regla. Empieza con "_": no es ruta.
const fs = require("fs"), path = require("path");
const S = require("./_signals");
const FUNDS = { SPY: 1, QQQ: 1, GLD: 1, SLV: 1 }; // no presentan balance

function nextSession(date) { for (let t = Date.parse(date + "T12:00:00Z") + 86400000, i = 0; i < 12; t += 86400000, i++) { const d = new Date(t).toISOString().slice(0, 10); if (S.isTradingDay(d)) return d; } return date; }
function read() { try { return JSON.parse(fs.readFileSync(path.join(__dirname, "..", "demo", "balances.json"), "utf8")).items || {}; } catch (e) { return {}; } }
// "cerca": hoy o hasta la próxima rueda. "falta": no hay fecha futura. null: se puede.
function status(x, today) {
  if (!x || !/^\d{4}-\d{2}-\d{2}$/.test(x.desde || "") || !/^\d{4}-\d{2}-\d{2}$/.test(x.hasta || "")) return "falta";
  if (x.confirmado && x.antes_de_abrir && x.desde === today) return null; // salió esta mañana, antes de que se pudiera comprar
  if (x.hasta < today) return "falta";
  return x.desde <= nextSession(today) ? "cerca" : null;
}
async function near(today, items) {
  const L = items || read();
  return { get: function (symbol) { const t = String(symbol).toUpperCase(); return FUNDS[t] ? null : status(L[t], today); } };
}
// Para lo que decide Claude: vale la fecha que puso en la orden ("AAAA-MM-DD" o "no tiene"). Si no la puso, la lista.
function check(b, symbol, dato, today) {
  if (/^no tiene/i.test(String(dato || ""))) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(dato || "")) && dato > today) return dato <= nextSession(today) ? "cerca" : null;
  return b.get(symbol);
}
const TEXT = { cerca: "Tiene balance hoy o en la próxima rueda, y FTMO no deja abrir así.", falta: "No tengo la fecha de su próximo balance, así que no la abrí." };
module.exports = { near: near, check: check, status: status, TEXT: TEXT };
