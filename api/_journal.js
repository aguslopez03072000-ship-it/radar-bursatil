// Diario de señales del Radar bursátil: anota cada ruptura del rango de apertura y la evalúa al cierre de la rueda:
// cómo terminó (a favor o en contra, en %) y cuánto llegó a ir en contra y a favor en el camino. Agus opera sin stop
// loss ni take profit, con margen aislado: lo que importa es el resultado al cierre y que no lo liquide en el camino.
// Arma el resumen diario y el semanal. Necesita la memoria fija (Upstash). Sin ella no anota nada.
// El archivo empieza con "_" para que Vercel no lo publique como ruta.

const store = require("./_store");
const S = require("./_signals");
const learn = require("./_learn");

const KEY = "radar:journal";
const KEEP_DAYS = 120;

function fmtPx(x) { return "US$" + (x >= 1 ? x.toFixed(2) : x.toPrecision(3)).replace(".", ","); }
function fp(x) { return (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x).toFixed(1).replace(".", ",") + "%"; }
function ap(x) { return Math.abs(x).toFixed(1).replace(".", ",") + "%"; }
function daysAgo(dateIso, n) { const d = new Date(dateIso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); }

async function all() {
  if (!store.enabled()) return [];
  const h = await store.hgetall(KEY);
  return Object.keys(h).map(function (k) { return store.parse(h[k]); }).filter(Boolean)
    .sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : (a.endMs || 0) - (b.endMs || 0); });
}

async function record(recs, nowMs) {
  if (!store.enabled() || !recs || !recs.length) return 0;
  const args = ["HSET", KEY];
  recs.forEach(function (r) { args.push(r.id, JSON.stringify(r)); });
  const ops = [args];
  // Limpieza de vez en cuando: lo de más de 120 días se borra.
  if (Math.random() < 0.2) {
    const cut = daysAgo(S.ny(nowMs).date, KEEP_DAYS);
    const old = (await all()).filter(function (r) { return r.date < cut; }).map(function (r) { return r.id; });
    if (old.length) ops.push(["HDEL", KEY].concat(old));
  }
  await store.pipeline(ops);
  return recs.length;
}

// Resultado de una señal con las velas del día: desde la vela siguiente a la de entrada hasta el cierre.
function evaluate(rec, bars) {
  const long = rec.dir === "largo";
  const idx = bars.findIndex(function (b) { return Math.abs(b.endMs - rec.endMs) < 1000; });
  if (idx < 0 || idx >= bars.length - 1) return null;
  let lo = Infinity, hi = -Infinity;
  for (let k = idx + 1; k < bars.length; k++) {
    const b = bars[k];
    lo = Math.min(lo, b.l == null ? b.c : b.l); hi = Math.max(hi, b.h == null ? b.c : b.h);
  }
  const e = rec.entry, cl = bars[bars.length - 1].c;
  const closePct = Math.round((long ? cl / e - 1 : 1 - cl / e) * 10000) / 100;
  return {
    outcome: closePct > 0 ? "favor" : closePct < 0 ? "contra" : "plano", closePct: closePct, exit: cl,
    adversePct: Math.round(Math.max(0, (long ? 1 - lo / e : hi / e - 1) * 100) * 100) / 100,
    favorablePct: Math.round(Math.max(0, (long ? hi / e - 1 : 1 - lo / e) * 100) * 100) / 100
  };
}

// Evalúa las señales de un día que todavía no tienen resultado. perps: { TICKER: símbolo de BingX } para el respaldo.
async function evaluateDay(dateIso, nowMs, perps) {
  const pend = (await all()).filter(function (r) { return r.date === dateIso && !r.outcome; });
  if (!pend.length) return { evaluated: [], pending: 0 };
  const tickers = Array.from(new Set(pend.map(function (r) { return r.ticker; })));
  const bars = {};
  await Promise.all(tickers.map(async function (t) {
    let s = null;
    try { s = await S.yahooChart(t, "1d", "5m"); } catch (e) { if (perps && perps[t]) { try { s = await S.bingx5m(perps[t], 90); } catch (e2) { s = null; } } }
    if (s) bars[t] = S.sessionBars(s, dateIso, nowMs);
  }));
  const done = [], args = ["HSET", KEY];
  pend.forEach(function (r) {
    const b = bars[r.ticker];
    const ev = b && b.length ? evaluate(r, b) : null;
    if (!ev) return;
    Object.assign(r, ev);
    args.push(r.id, JSON.stringify(r));
    done.push(r);
  });
  if (done.length) await store.cmd(args);
  return { evaluated: done, pending: pend.length - done.length };
}

function stats(list) {
  const n = list.length;
  const sum = function (k) { return list.reduce(function (a, r) { return a + (r[k] || 0); }, 0); };
  return {
    n: n, favor: list.filter(function (r) { return r.closePct > 0; }).length, contra: list.filter(function (r) { return r.closePct < 0; }).length,
    sumPct: sum("closePct"), avgPct: n ? sum("closePct") / n : null, avgAdverse: n ? sum("adversePct") / n : null,
    worstAdverse: n ? Math.max.apply(null, list.map(function (r) { return r.adversePct || 0; })) : null
  };
}
function statLine(st) {
  if (!st.n) return "sin señales";
  return st.n + (st.n === 1 ? " señal" : " señales") + ": " + st.favor + " a favor y " + st.contra + " en contra al cierre; promedio " + fp(st.avgPct) + " por señal (en contra llegaron a ir " + ap(st.avgAdverse) + " en promedio, " + ap(st.worstAdverse) + " en el peor caso)";
}

function outcomeText(r, lev) {
  let t = "cerró la rueda " + fp(r.closePct) + (r.closePct >= 0 ? " a favor" : " en contra") + " (llegó a ir " + ap(r.adversePct) + " en contra y " + ap(r.favorablePct) + " a favor)";
  if (lev > 1) {
    t += "; con x" + lev + " serían " + fp(r.closePct * lev) + " sobre el margen";
    if (r.adversePct >= 100 / lev * 0.8) t += " ⚠️ y en el camino habría quedado muy cerca de la liquidación, o liquidado";
  }
  return t;
}

function dailyMessage(dateIso, done, everything, lev) {
  const lines = done.map(function (r) {
    return (r.mark === "buena" ? "⭐ " : r.mark === "mala" ? "⚠️ " : "") + (r.dir === "largo" ? "▲ " : "▼ ") + r.ticker + " " + r.dir + " " + r.at + " a " + fmtPx(r.entry) + ": " + outcomeText(r, lev) + "." + (r.sent || r.filteredBy === "apagadas" ? "" : r.filteredBy === "aprendizaje" ? " (No te la mandé: es de un tipo que viene perdiendo.)" : " (Filtrada por historial: no te la mandé.)");
  });
  const sentOnes = done.filter(function (r) { return r.sent; });
  // Con los avisos de rupturas apagados (/rupturas no) no se manda ninguna: el resumen cuenta todas.
  const allMode = !sentOnes.length;
  const last30 = everything.filter(function (r) { return r.outcome && (allMode || r.sent) && r.date >= daysAgo(dateIso, 30); });
  let body = lines.join("\n");
  body += allMode ? "\n\nHoy, todas: " + statLine(stats(done)) + "." : "\n\nHoy, las que te mandé: " + statLine(stats(sentOnes)) + ".";
  const mutedOnes = done.filter(function (r) { return !r.sent && r.filteredBy === "aprendizaje"; });
  if (mutedOnes.length) body += "\nLas que no te mandé porque su tipo viene perdiendo: " + statLine(stats(mutedOnes)) + ".";
  if (last30.length > (allMode ? done.length : sentOnes.length)) body += "\nÚltimos 30 días: " + statLine(stats(last30)) + ".";
  body += "\n\nMedido entrando al cierre de la vela de la señal y saliendo al cierre de la rueda, sin comisiones ni financiamiento.";
  return { kind: "diario", title: "Cómo terminaron las señales de hoy", text: body };
}

function weeklyMessage(dateIso, everything) {
  const from = daysAgo(dateIso, 6);
  const week = everything.filter(function (r) { return r.outcome && r.date >= from && r.date <= dateIso; });
  const month = everything.filter(function (r) { return r.outcome && r.date >= daysAgo(dateIso, 30); });
  if (!week.length) return null;
  const sent = week.filter(function (r) { return r.sent; });
  const parts = [];
  parts.push("Esta semana (las que te mandé): " + statLine(stats(sent)) + ".");
  const g = function (label, f) { const st = stats(month.filter(f)); return st.n ? "• " + label + ": " + statLine(st) + "." : null; };
  const groups = [
    g("Largos", function (r) { return r.dir === "largo"; }),
    g("Cortos", function (r) { return r.dir === "corto"; }),
    g("Con historial a favor (⭐)", function (r) { return r.mark === "buena"; }),
    g("Con historial en contra (⚠️)", function (r) { return r.mark === "mala"; }),
    g("Con setup diario a favor", function (r) { return (r.tags || []).length > 0; })
  ].filter(Boolean);
  if (groups.length) parts.push("Últimos 30 días, por tipo (incluye las filtradas):\n" + groups.join("\n"));
  const byT = {};
  month.forEach(function (r) { (byT[r.ticker] = byT[r.ticker] || []).push(r); });
  const ranked = Object.keys(byT).filter(function (t) { return byT[t].length >= 3; }).map(function (t) { return { t: t, st: stats(byT[t]) }; }).sort(function (a, b) { return b.st.sumPct - a.st.sumPct; });
  if (ranked.length >= 2) parts.push("Mejor acción del mes: " + ranked[0].t + " (" + fp(ranked[0].st.sumPct) + " sumando " + ranked[0].st.n + " señales). Peor: " + ranked[ranked.length - 1].t + " (" + fp(ranked[ranked.length - 1].st.sumPct) + " en " + ranked[ranked.length - 1].st.n + ").");
  const good = stats(month.filter(function (r) { return r.mark === "buena"; })), bad = stats(month.filter(function (r) { return r.mark === "mala"; }));
  if (good.n >= 5 && bad.n >= 5 && Math.abs(good.avgPct - bad.avgPct) >= 0.2) parts.push(good.avgPct > bad.avgPct ? "Las ⭐ vienen rindiendo mejor que las ⚠️: si querés recibir solo las que tienen historial a favor, mandale /filtro al bot." : "Por ahora las ⚠️ rinden mejor que las ⭐: el filtro por historial no está ayudando.");
  parts.push("Resultados al cierre de la rueda, sin apalancamiento, comisiones ni financiamiento. Es lo que pasó, no una predicción.");
  return { kind: "diario", title: "Resumen de la semana", text: parts.join("\n\n") };
}

// ¿Es el último día hábil de la semana? (para el resumen semanal)
function lastTradingDayOfWeek(dateIso) {
  const d = new Date(dateIso + "T12:00:00Z");
  for (let i = 1; i <= 7; i++) {
    const n = new Date(d.getTime() + i * 86400000);
    if (n.getUTCDay() === 1 && i > 0) return true; // llegamos al lunes siguiente sin otro día hábil
    if (S.isTradingDay(n.toISOString().slice(0, 10))) return false;
  }
  return true;
}

// Lo que corre /api/rapid cada minuto: después del cierre evalúa el día, manda el resumen diario y, el último
// día hábil de la semana, el semanal. Devuelve los mensajes para mandar.
async function tick(nowMs, perps, lev, opts) {
  opts = opts || {};
  if (!store.enabled()) return { messages: [] };
  const now = S.ny(nowMs);
  if (!S.isTradingDay(now.date)) return { messages: [] };
  const close = S.closeMin(now.date);
  const out = { messages: [] };
  if (now.mins >= close + 5 && now.mins < close + 60) {
    const already = await store.getJSON("radar:journal:done:" + now.date);
    if (!already) {
      const r = await evaluateDay(now.date, nowMs, perps);
      out.evaluated = r.evaluated.length;
      // Setups del día (para el aprendizaje). Si falla, no frena el resumen.
      try { out.setupsEvaluated = await learn.evaluateSetupsDay(now.date, nowMs); } catch (e) { out.learnError = "setups: " + String(e && e.message || e); }
      if (!r.pending || now.mins >= close + 30) {
        await store.setJSON("radar:journal:done:" + now.date, { at: nowMs }, 3 * 86400000);
        const everything = await all();
        const today = everything.filter(function (x) { return x.date === now.date && x.outcome; });
        if (today.length) out.messages.push(Object.assign(dailyMessage(now.date, today, everything, lev), { onceKey: "radar:msg:daily:" + now.date }));
        if (lastTradingDayOfWeek(now.date)) {
          const w = weeklyMessage(now.date, everything);
          if (w) out.messages.push(Object.assign(w, { onceKey: "radar:msg:weekly:" + now.date }));
        }
        // Aprendizaje: se recalcula con lo de hoy y, si cambió qué tipos ganan o pierden, se avisa.
        try {
          const lr = await learn.refresh(nowMs, opts.learnOn !== false);
          if (lr.message) out.messages.push(Object.assign(lr.message, { onceKey: "radar:msg:learn:" + now.date }));
        } catch (e) { out.learnError = String(e && e.message || e); }
      }
    }
  }
  return out;
}

// Para la página: estadísticas y las últimas señales.
async function summary(nowMs) {
  if (!store.enabled()) return { enabled: false };
  const everything = await all();
  const today = S.ny(nowMs).date;
  const done = everything.filter(function (r) { return r.outcome && r.sent; });
  const pick = function (days) { return stats(done.filter(function (r) { return r.date >= daysAgo(today, days); })); };
  return {
    enabled: true,
    week: pick(6), month: pick(30), all: stats(done),
    recent: everything.slice(-20).reverse().map(function (r) { return { date: r.date, at: r.at, ticker: r.ticker, dir: r.dir, entry: r.entry, outcome: r.outcome, closePct: r.closePct, adversePct: r.adversePct, mark: r.mark, sent: r.sent, filteredBy: r.filteredBy || null }; })
  };
}

module.exports = { record: record, evaluate: evaluate, evaluateDay: evaluateDay, tick: tick, summary: summary, stats: stats, dailyMessage: dailyMessage, weeklyMessage: weeklyMessage, lastTradingDayOfWeek: lastTradingDayOfWeek, all: all };
