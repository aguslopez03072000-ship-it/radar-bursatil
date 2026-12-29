// Qué empresas presentan balance hoy (después de abrir) o en la próxima rueda. Lo usan los exámenes simulados de FTMO: sus reglas
// prohíben abrir una operación con un balance programado. Calendario público de Nasdaq; si no responde, las fechas confirmadas de
// watchlist.json, y se avisa en la bitácora que se miró solo eso. Empieza con "_": no es ruta.
const fs = require("fs"), path = require("path");
const S = require("./_signals");
const cache = {};

function nextSession(date) { for (let t = Date.parse(date + "T12:00:00Z") + 86400000, i = 0; i < 12; t += 86400000, i++) { const d = new Date(t).toISOString().slice(0, 10); if (S.isTradingDay(d)) return d; } return null; }
async function nasdaq(date) {
  const r = await fetch("https://api.nasdaq.com/api/calendar/earnings?date=" + date, { headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", Accept: "application/json, text/plain, */*" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = await r.json(); if (!j || !j.data) throw new Error("sin calendario");
  return (j.data.rows || []).map(function (x) { return { t: String(x.symbol || "").toUpperCase(), pre: x.time === "time-pre-market" }; });
}
function local(date) {
  try { return (JSON.parse(fs.readFileSync(path.join(__dirname, "..", "watchlist.json"), "utf8")).items || []).filter(function (w) { return w.next && w.next.date === date; }).map(function (w) { return { t: String(w.ticker).toUpperCase(), pre: w.next.time === "antes de la apertura" }; }); }
  catch (e) { return []; }
}
// { full: si respondió el calendario, near: { TICKER: true } }
async function near(today) {
  if (cache.date === today && cache.v) return cache.v;
  const next = nextSession(today), near = {}, put = function (l, skipPre) { l.forEach(function (x) { if (!(skipPre && x.pre)) near[x.t] = true; }); };
  put(local(today), true); put(local(next), false);
  let full = true;
  try { const r = await Promise.all([nasdaq(today), nasdaq(next)]); put(r[0], true); put(r[1], false); } catch (e) { full = false; }
  const v = { full: full, near: near };
  if (full) { cache.date = today; cache.v = v; }
  return v;
}
module.exports = { near: near };
