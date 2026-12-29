// Prueba de fondeo (dinero ficticio, pedido de Agus del 29/12/2026): simula rendir el examen de una empresa de fondeo con
// una cuenta de US$5.000 y las reglas del examen Classic de una etapa de Propr (leídas en propr.xyz/rules el 28/12/2026).
//
// PRUEBA AISLADA, a propósito:
//   - No lee ni escribe nada de la Cartera de Claude, de BingX demo ni de BingX real. Usa solo precios públicos y las cuentas de
//     una posición (demo.core). Su memoria son dos claves propias: radar:fondeo y radar:fondeo:closed.
//   - No manda NADA a Telegram: step() no devuelve mensajes y sus errores quedan como "Diario" (se ven en /estado, no avisan).
//   - Cuando se rompe un límite, la cuenta queda eliminada y congelada. No se borra nada: la pestaña muestra todo el recorrido.
//
// Etapas: examen → fondeada (cuenta nueva con los mismos límites) → cobros simulados. En cualquiera se puede terminar en "eliminada".
// Forma de operar (reglas fijas, sin gastar plan): compra bajadas cortas dentro de una suba. Ver RULES.
// /api/rapid llama a step() cada minuto, después de las carteras de comparación.
// Las reglas no se retocan a mitad de camino: si se cambia una, hay que arrancar una prueba nueva.

const store = require("./_store");
const demo = require("./_demo");
const S = require("./_signals");
const calc = require("./_calc");
const C = demo.core;

const KEY = "radar:fondeo", CLOSED = "radar:fondeo:closed";
const EXAM = { size: 5000, fee: 60, target: 0.10, daily: 0.03, total: 0.06, split: 0.80 };
const FLOOR = EXAM.size * (1 - EXAM.total), GOAL = EXAM.size * (1 + EXAM.target);
const RULES = {
  risk: 0.005,      // de la cuenta en cada operación, si toca el stop
  roomShare: 0.10,  // y nunca más del 10% de lo que falta para el límite total: cerca del límite arriesga menos
  lev: 2, maxPos: 5, maxGroup: 2,
  dip: 5, ma: 50, exitMa: 5, hold: 10, stopAtr: 2.5, minStop: 0.03, maxStop: 0.15,
  brake: 0.02,      // freno propio: si en el día pierde 2%, cierra todo antes de llegar al 3% que elimina
  payout: 0.04      // ya fondeada: con 4% de ganancia cierra todo y cobra
};
const GROUPS = {
  "cripto": ["BTC", "ETH", "SOL", "COIN"], "índices": ["SPY", "QQQ"], "chips": ["NVDA", "AMD", "AVGO", "MU"],
  "tecnología": ["AAPL", "MSFT", "GOOGL", "AMZN", "META", "PLTR"], "autos": ["TSLA"], "bancos": ["JPM"], "salud": ["LLY"],
  "consumo": ["WMT"], "energía": ["XOM"], "industria": ["CAT"], "metales": ["GLD", "SLV"]
};
const CRYPTO = { BTC: 1, ETH: 1, SOL: 1 };
const LIST = [], GROUP = {};
Object.keys(GROUPS).forEach(function (g) { GROUPS[g].forEach(function (t) { LIST.push(t); GROUP[t] = g; }); });
const WINDOW = 30, LAST = 2, HIST_EVERY = 30 * 60000, HIST_MAX = 3000;

function r2(x) { return Math.round(x * 100) / 100; }
function n1(x) { return Math.abs(x).toFixed(1).replace(".", ","); }
function avg(a) { return a.reduce(function (s, x) { return s + x; }, 0) / a.length; }
function dayOf(ms) { return new Date(ms).toISOString().slice(0, 10); } // el día de la empresa cambia a las 00:00 UTC (21 de Argentina)
// Saldo: lo realizado, sin la ganancia o pérdida de lo abierto (el margen puesto sigue siendo tuyo).
function balance(st) { return st.cash + st.positions.reduce(function (a, p) { return a + p.margin; }, 0); }
// Lo que quedaría si se cerrara todo ahora, con la comisión de salida.
function netEquity(st) { return C.equity(st) - st.positions.reduce(function (a, p) { return a + p.qty * (p.last || p.entry) * C.FEE.futuros; }, 0); }
function event(st, nowMs, type, title, text) { st.events.push({ at: nowMs, type: type, title: title, text: text || "", equity: r2(C.equity(st)) }); }

function fresh(nowMs) {
  const st = {
    v: 1, created: nowMs, stage: "examen", finished: false, cash: EXAM.size, positions: [], closed: [], seq: 0, days: {}, hist: [], events: [], reviews: [],
    phases: [{ kind: "examen", from: nowMs, to: null, start: EXAM.size, end: null, result: null }], payouts: [], decided: null, savedAt: 0
  };
  event(st, nowMs, "inicio", "Arrancó el examen", "Cuenta ficticia de US$5.000. Para aprobar hay que llegar a US$5.500 sin perder 3% en un día ni bajar de US$4.700.");
  return st;
}
async function save(st, nowMs) {
  st.savedAt = nowMs;
  const nc = st.newClosed || []; delete st.newClosed;
  const ops = [];
  if (nc.length) { const h = ["HSET", CLOSED]; nc.forEach(function (c) { h.push(c.id, JSON.stringify(c)); }); ops.push(h); }
  ops.push(["SET", KEY, JSON.stringify(st)]);
  await store.pipeline(ops);
}

// ---------- Días, recorrido y cierres ----------
function touchDay(st, nowMs) {
  const d = dayOf(nowMs);
  if (!st.days[d]) {
    const eq = C.equity(st);
    st.days[d] = { start: eq, bal: balance(st), end: eq, min: eq, pnl: 0, reset: 0 };
  }
  return st.days[d];
}
function mark(st, nowMs, force) {
  const h = st.hist, last = h[h.length - 1], eq = r2(C.equity(st));
  if (!force && last && nowMs - last.t < HIST_EVERY) return;
  h.push({ t: nowMs, eq: eq, ph: st.phases.length - 1 });
  // Se afina lo más viejo para que la memoria no crezca: nunca se borra el principio ni el final de una etapa.
  if (h.length > HIST_MAX) st.hist = h.filter(function (x, i) { return i > h.length / 2 || i % 2 === 0 || !h[i - 1] || !h[i + 1] || h[i - 1].ph !== x.ph || h[i + 1].ph !== x.ph; });
}
function closeOne(st, p, nowMs, why) { return C.closePos(st, p, 1, p.last || p.entry, nowMs, "orden", why); }
function closeAll(st, nowMs, why) { st.positions.slice().forEach(function (p) { closeOne(st, p, nowMs, why); }); }
function endPhase(st, nowMs, result) { const ph = st.phases[st.phases.length - 1]; ph.to = nowMs; ph.end = r2(C.equity(st)); ph.result = result; }
// Cuenta nueva o saldo que vuelve al inicial: el resultado del día no cuenta ese salto.
function resetBalance(st, nowMs) {
  const day = touchDay(st, nowMs), eq = C.equity(st);
  day.reset += EXAM.size - eq; st.cash = EXAM.size; day.bal = EXAM.size; day.braked = false;
}

// ---------- Límites ----------
// Se miran con el valor de la cuenta, contando lo abierto, como hace la empresa. Devuelve el motivo si se rompió alguno.
function breach(st, day) {
  const eq = C.equity(st);
  if (eq <= FLOOR) return { rule: "total", text: "La cuenta bajó a " + demo.usd(eq) + " y tocó el límite total de " + demo.usd(FLOOR) + " (6% de pérdida)." };
  const lim = day.bal * (1 - EXAM.daily);
  if (eq <= lim) return { rule: "diario", text: "La cuenta bajó a " + demo.usd(eq) + " y tocó el límite del día, " + demo.usd(lim) + " (3% menos que el saldo con el que arrancó el día)." };
  return null;
}
function check(st, nowMs) {
  const day = touchDay(st, nowMs);
  day.min = Math.min(day.min, C.equity(st));
  const b = breach(st, day);
  if (b) {
    closeAll(st, nowMs, "Se rompió un límite: la empresa cierra todo.");
    endPhase(st, nowMs, "eliminada");
    st.lostIn = st.stage; st.stage = "eliminada"; st.finished = true; st.breach = { at: nowMs, rule: b.rule, text: b.text };
    event(st, nowMs, "eliminada", "Cuenta eliminada", b.text + " Se cerró todo y la prueba terminó. El recorrido queda guardado acá.");
    return;
  }
  const net = netEquity(st);
  if (st.stage === "examen" && net >= GOAL) {
    closeAll(st, nowMs, "Se llegó a la meta del examen.");
    const got = C.equity(st);
    mark(st, nowMs, true); endPhase(st, nowMs, "aprobado");
    st.stage = "fondeada"; st.passedAt = nowMs;
    event(st, nowMs, "aprobado", "Examen aprobado", "La cuenta llegó a " + demo.usd(got) + ". Empieza la etapa fondeada: vuelve a US$5.000, con los mismos límites y sin meta.");
    resetBalance(st, nowMs);
    st.phases.push({ kind: "fondeada", from: nowMs, to: null, start: EXAM.size, end: null, result: null });
    mark(st, nowMs, true);
    return;
  }
  if (st.stage === "fondeada" && net >= EXAM.size * (1 + RULES.payout)) {
    closeAll(st, nowMs, "Se cierra todo para poder cobrar.");
    const gain = C.equity(st) - EXAM.size, usd = r2(gain * EXAM.split);
    mark(st, nowMs, true);
    st.payouts.push({ at: nowMs, gain: r2(gain), usd: usd });
    event(st, nowMs, "cobro", "Cobro simulado de " + demo.usd(usd), "La ganancia era de " + demo.usd(gain) + " y te toca el 80%. La cuenta vuelve a US$5.000 y sigue.");
    resetBalance(st, nowMs); mark(st, nowMs, true);
    return;
  }
  if (!day.braked && st.positions.length && C.equity(st) <= day.bal * (1 - RULES.brake)) {
    day.braked = true;
    closeAll(st, nowMs, "Freno del día: la cuenta perdía 2% y se cerró todo antes de llegar al 3%.");
    event(st, nowMs, "freno", "Freno del día", "La cuenta perdía 2% en el día. Se cerró todo para no llegar al 3% que elimina, y no se abre nada hasta el día siguiente (a las 21 de Argentina).");
  }
}

// ---------- Datos y señales ----------
// Cierres diarios hasta hoy. Las cripto se miran solo en días de Wall Street, para comparar parejo con las acciones.
function facts(ch, today, crypto) {
  const b = [];
  for (let i = 0; i < ch.t.length; i++) {
    const d = crypto ? dayOf(ch.t[i] * 1000) : S.ny(ch.t[i] * 1000).date;
    if (!(ch.c[i] > 0) || !(ch.h[i] > 0) || !(ch.l[i] > 0) || !S.isTradingDay(d)) continue;
    const x = { d: d, c: ch.c[i], h: ch.h[i], l: ch.l[i] };
    if (b.length && b[b.length - 1].d === d) b[b.length - 1] = x; else b.push(x);
  }
  if (b.length < RULES.ma + 5 || b[b.length - 1].d !== today) return null;
  const c = b.map(function (x) { return x.c; }), n = c.length, tr = [];
  for (let i = n - 14; i < n; i++) tr.push(Math.max(b[i].h, c[i - 1]) - Math.min(b[i].l, c[i - 1]));
  return { price: c[n - 1], ma: avg(c.slice(-RULES.ma)), exitMa: avg(c.slice(-RULES.exitMa)), min: Math.min.apply(null, c.slice(-RULES.dip - 1, -1)), atr: avg(tr) / c[n - 1], mom: (c[n - 1] / c[n - 1 - RULES.ma] - 1) * 100 };
}
async function gather(today) {
  const F = {}; let k = 0, ok = 0;
  await Promise.all(Array.from({ length: 6 }, async function () {
    while (k < LIST.length) {
      const t = LIST[k++];
      try { const f = facts(await S.yahooChart(CRYPTO[t] ? t + "-USD" : t, "6mo", "1d"), today, !!CRYPTO[t]); if (f) { F[t] = f; ok++; } } catch (e) { /* sin ese activo por hoy */ }
    }
  }));
  return ok >= LIST.length / 2 ? F : null;
}
function picks(F) {
  return Object.keys(F).filter(function (t) { return F[t].price > F[t].ma && F[t].price < F[t].min; })
    .sort(function (a, b) { return F[b].mom - F[a].mom; })
    .map(function (t) {
      const f = F[t], d = Math.min(RULES.maxStop, Math.max(RULES.minStop, f.atr * RULES.stopAtr));
      return { t: t, stop: d, why: "Qué vi: viene en suba (está " + n1((f.price / f.ma - 1) * 100) + "% arriba de su promedio de 50 ruedas) y hoy tiene el precio más bajo de los últimos cinco cierres. Compro la baja corta dentro de la suba.\nQué me haría salir: que recupere su promedio de cinco ruedas, que pasen " + RULES.hold + " ruedas o que baje " + n1(d * 100) + "% desde la entrada." };
    });
}
function riskUsd(st) { const eq = C.equity(st); return Math.max(0, Math.min(eq * RULES.risk, (eq - FLOOR) * RULES.roomShare)); }
function open(st, x, pf, nowMs) {
  const risk = riskUsd(st), notional = risk / x.stop, margin = notional / RULES.lev, fee = notional * C.FEE.futuros;
  if (margin < 5 || margin + fee > st.cash) return false;
  st.cash -= margin + fee;
  const price = pf.price;
  st.positions.push({
    id: "f" + (++st.seq) + "-" + x.t, market: "futuros", side: "long", symbol: x.t, name: pf.name, asset: CRYPTO[x.t] ? "cripto" : "accion", perp: pf.symbol, perpKey: pf.key, lev: RULES.lev,
    qty: notional / price, entry: price, entryFee: fee, openedAt: nowMs, last: price, lastAt: nowMs, checkAt: nowMs, stop: price * (1 - x.stop), target: null, why: x.why, sources: [],
    risk: null, tipo: "retroceso", sector: GROUP[x.t], margin: margin, margin0: margin, funding: 0, liq: calc.liqPrice(price, RULES.lev, true), riskUsd: r2(risk), phase: st.phases.length - 1
  });
  return true;
}
function sessionsSince(from, to) {
  let n = 0;
  for (let t = Date.parse(from + "T12:00:00Z") + 86400000; t <= Date.parse(to + "T12:00:00Z"); t += 86400000) if (S.isTradingDay(new Date(t).toISOString().slice(0, 10))) n++;
  return n;
}
// Una vez por rueda, en la última media hora de Wall Street. perp(t) da el contrato y su precio.
async function decide(st, F, today, nowMs, perp) {
  const rev = { at: nowMs, date: today, seen: Object.keys(F).length, up: 0, hits: 0, opened: [], closed: [], left: [], braked: false };
  st.positions.slice().forEach(function (p) {
    const f = F[p.symbol], n = sessionsSince(S.ny(p.openedAt).date, today);
    const why = f && f.price > f.exitMa ? "Recuperó su promedio de cinco ruedas: el rebote que buscaba ya pasó." : n >= RULES.hold ? "Pasaron " + RULES.hold + " ruedas sin que rebotara lo suficiente." : null;
    if (why) { closeOne(st, p, nowMs, why); rev.closed.push(p.symbol); }
  });
  rev.up = Object.keys(F).filter(function (t) { return F[t].price > F[t].ma; }).length;
  const list = picks(F); rev.hits = list.length;
  rev.braked = !!touchDay(st, nowMs).braked;
  for (const x of rev.braked ? [] : list) {
    if (st.positions.some(function (p) { return p.symbol === x.t; }) || rev.closed.indexOf(x.t) >= 0) continue;
    if (st.positions.length >= RULES.maxPos || st.positions.filter(function (p) { return p.sector === GROUP[x.t]; }).length >= RULES.maxGroup) { rev.left.push(x.t); continue; }
    let pf; try { pf = await perp(x.t); } catch (e) { rev.left.push(x.t); continue; }
    if (open(st, x, pf, nowMs)) rev.opened.push(x.t); else rev.left.push(x.t);
  }
  st.reviews.push(rev); if (st.reviews.length > 250) st.reviews.shift();
}

// ---------- Cada minuto ----------
async function step(o) {
  const nowMs = o.nowMs, maps = o.maps, errors = [];
  if (!store.enabled() || !maps || !maps.bingx) return { errors: errors };
  const st = (await store.getJSON(KEY)) || fresh(nowMs);
  if (st.finished) return { errors: errors }; // congelada: el recorrido no se toca más
  touchDay(st, nowMs);
  // Los avisos que arma markToMarket (stop, liquidación) se descartan: esta prueba no avisa nada.
  await C.markToMarket(st, nowMs, maps, { messages: [], changed: false });
  check(st, nowMs);
  if (!st.finished) {
    const now = S.ny(nowMs), left = S.isTradingDay(now.date) ? S.closeMin(now.date) - now.mins : -1;
    if (st.decided !== now.date && left <= WINDOW && left >= LAST) {
      const F = await gather(now.date).catch(function () { return null; });
      if (F) {
        st.decided = now.date;
        await decide(st, F, now.date, nowMs, function (t) { return C.perpFor(t, CRYPTO[t] ? "cripto" : "accion", maps); });
        check(st, nowMs);
      } else if (left <= LAST + 1) {
        st.decided = now.date; errors.push("sin datos suficientes para decidir hoy");
        st.reviews.push({ at: nowMs, date: now.date, seen: 0, up: 0, hits: 0, opened: [], closed: [], left: [], noData: true });
      }
    }
  }
  finishTick(st, nowMs);
  await save(st, nowMs);
  return { errors: errors };
}
function finishTick(st, nowMs) {
  const day = touchDay(st, nowMs);
  day.end = C.equity(st); day.pnl = day.end - day.start - day.reset;
  const nc = st.newClosed || [];
  nc.forEach(function (c) { if (c.phase == null) c.phase = phaseAt(st, c.openedAt); });
  mark(st, nowMs, st.finished || !st.hist.length || nc.length > 0);
}
function phaseAt(st, ms) { let k = 0; st.phases.forEach(function (p, i) { if (ms >= p.from) k = i; }); return k; }

// ---------- Para la página ----------
function view(st, closed, nowMs) {
  const base = { ok: true, exam: Object.assign({ floor: FLOOR, goal: GOAL }, EXAM), rules: RULES, list: GROUPS };
  if (!st) return Object.assign(base, { started: false });
  const eq = C.equity(st), keys = Object.keys(st.days).sort(), key = dayOf(nowMs);
  const day = st.days[key] || { bal: balance(st), start: eq, reset: 0 };
  return Object.assign(base, {
    started: true, created: st.created, updated: st.savedAt, stage: st.stage, lostIn: st.lostIn || null, finished: st.finished, breach: st.breach || null, passedAt: st.passedAt || null,
    equity: r2(eq), balance: r2(balance(st)), dayFloor: r2(day.bal * (1 - EXAM.daily)), dayBal: r2(day.bal), dayPnl: r2(eq - day.start - day.reset), braked: !!day.braked, nextRisk: r2(riskUsd(st)),
    phases: st.phases, payouts: st.payouts, events: st.events, reviews: st.reviews, hist: st.hist,
    days: keys.map(function (d) { const x = st.days[d]; return { date: d, end: r2(x.end), min: r2(x.min), pnl: r2(x.pnl) }; }),
    positions: st.positions.map(function (p) {
      const price = p.last || p.entry, u = p.qty * (price - p.entry) - p.entryFee - (p.funding || 0);
      return { id: p.id, symbol: p.symbol, name: p.name, lev: p.lev, perp: p.perp, group: p.sector, margin: r2(p.margin0), notional: r2(p.qty * price), entry: p.entry, price: price, priceAt: p.lastAt, stop: p.stop, risk: p.riskUsd, pnl: r2(u), pnlR: p.riskUsd ? r2(u / p.riskUsd) : null, funding: r2(p.funding || 0), openedAt: p.openedAt, why: p.why };
    }),
    closed: closed
  });
}
async function getView(nowMs) {
  if (!store.enabled()) return { ok: false, started: false };
  const [st, h] = await Promise.all([store.getJSON(KEY), store.hgetall(CLOSED)]);
  const all = {};
  Object.keys(h || {}).forEach(function (k) { const c = store.parse(h[k]); if (c) all[c.id] = c; });
  ((st && st.closed) || []).forEach(function (c) { all[c.id] = c; });
  return view(st, Object.keys(all).map(function (k) { return all[k]; }).sort(function (a, b) { return b.closedAt - a.closedAt; }), nowMs);
}

module.exports = { step: step, getView: getView, _test: { fresh: fresh, check: check, decide: decide, facts: facts, picks: picks, open: open, finishTick: finishTick, view: view, riskUsd: riskUsd, balance: balance, RULES: RULES, LIST: LIST, FLOOR: FLOOR, GOAL: GOAL } };
