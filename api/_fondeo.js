// Prueba de fondeo (dinero ficticio, pedido de Agus del 29/12/2026): simula rendir el examen de una empresa de fondeo con
// una cuenta de US$5.000 y las reglas del examen Classic de una etapa de Propr (leídas en propr.xyz/rules el 28/12/2026).
// Desde el 29/12/2026 hay un segundo examen, con las reglas de FTMO (dos etapas, cuenta Swing de 10K). Es otra cuenta, con su
// propia memoria: usa las mismas señales, pero ninguno de los dos lee ni cambia nada del otro. Ver EXAMS.
//
// PRUEBA AISLADA, a propósito:
//   - No lee ni escribe nada de la Cartera de Claude, de BingX demo ni de BingX real. Usa solo precios públicos y las cuentas de
//     una posición (demo.core). Su memoria son claves propias: radar:fondeo, radar:fondeo:ftmo y sus :closed.
//   - No manda NADA a Telegram: step() no devuelve mensajes y sus errores quedan como "Diario" (se ven en /estado, no avisan).
//   - Cuando se rompe un límite, la cuenta queda eliminada y congelada. No se borra nada: la pestaña muestra todo el recorrido.
//
// Etapas: examen (→ verificacion, en FTMO) → fondeada (cuenta nueva con los mismos límites) → cobros simulados. En cualquiera se puede terminar en "eliminada".
// Forma de operar (reglas fijas, sin gastar plan): compra bajadas cortas dentro de una suba. Ver RULES.
// /api/rapid llama a step() cada minuto, después de las carteras de comparación.
// Las reglas no se retocan a mitad de camino: si se cambia una, hay que arrancar una prueba nueva.

const store = require("./_store");
const demo = require("./_demo");
const S = require("./_signals");
const calc = require("./_calc");
const balances = require("./_balances");
const C = demo.core;

// goals: ganancia que pide cada etapa del examen. dayOn: el límite del día se calcula sobre el saldo del comienzo del día
// ("saldo", Propr) o sobre el capital inicial ("inicial", FTMO). zone: dónde es medianoche cuando empieza un día nuevo.
const EXAMS = {
  propr: {
    id: "propr", key: "radar:fondeo", name: "Propr", plan: "Classic, una etapa", size: 5000, fee: "US$60", refund: false,
    goals: [0.10], daily: 0.03, dayOn: "saldo", total: 0.06, split: 0.80, zone: "UTC", minDays: 0, payDays: 0, idleDays: 0,
    risk: 0.005, brake: 0.02, lev: 2, without: []
  },
  ftmo: {
    id: "ftmo", key: "radar:fondeo:ftmo", name: "FTMO", plan: "Swing, dos etapas", size: 10000, fee: "€99", refund: true,
    goals: [0.10, 0.05], daily: 0.05, dayOn: "inicial", total: 0.10, split: 0.80, zone: "Europe/Prague", minDays: 4, payDays: 14, idleDays: 30, // 30 días seguidos sin operar: puede cerrar el examen (ftmo.oanda.com, leído el 29/12/2026)
    // FTMO prohíbe abrir a dos horas o menos de un cierre de mercado de dos horas o más, o con un balance programado
    // (ftmo.com, "Forbidden Trading Practices", leído el 29/12/2026). Por eso decide al cierre y compra en la rueda siguiente.
    nextDay: true, rev: 2,
    risk: 0.008, brake: 0.035, lev: 1, without: ["COIN", "MU", "LLY", "CAT"] // no pude confirmar que FTMO los tenga
  }
};
// La competencia de estrategias (_liga.js) rinde los mismos exámenes con más riesgo que la actual: st.liga elige estas.
// Propr: 1,5 veces y hasta 2x. FTMO: 1% y sin apalancar, porque recomienda no pasar de 1% por operación y la Swing no apalanca
// acciones ni cripto (30/12/2026; antes 1,2% y 2x, cambiado antes de la primera compra).
const LIGA = {};
Object.keys(EXAMS).forEach(function (k) { const E = EXAMS[k]; LIGA[k] = Object.assign({}, E, k === "ftmo" ? { risk: 0.01, room: 0.125, lev: 1 } : { risk: E.risk * 1.5, room: 0.15, lev: 2 }); });
const KINDS = ["examen", "verificacion"];
function ex(st) { return (st.liga ? LIGA : EXAMS)[st.exam || "propr"]; }
function floorOf(E) { return Math.round(E.size * (1 - E.total)); }
function goalOf(E, kind) { return Math.round(E.size * (1 + (kind === "fondeada" ? RULES.payout : E.goals[KINDS.indexOf(kind)]))); }
function dayFloor(E, bal) { return E.dayOn === "inicial" ? bal - E.size * E.daily : bal * (1 - E.daily); }
const RULES = {
  // El riesgo por operación está en EXAMS: 0,5% en Propr y 0,8% en FTMO, que en los dos aguanta unas 12 pérdidas seguidas.
  roomShare: 0.10,  // nunca más del 10% de lo que falta para el límite total: cerca del límite arriesga menos
  maxPos: 5, maxGroup: 2,
  dip: 5, ma: 50, exitMa: 5, hold: 10, stopAtr: 2.5, minStop: 0.03, maxStop: 0.15,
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
const BUY_FROM = 600, BUY_GAP = 135; // compra en la rueda siguiente: desde las 10 de Nueva York y hasta 2 h 15 min antes del cierre
const WINDOW = 30, LAST = 2, HIST_EVERY = 30 * 60000, HIST_MAX = 3000;

function r2(x) { return Math.round(x * 100) / 100; }
function n1(x) { return Math.abs(x).toFixed(1).replace(".", ","); }
function avg(a) { return a.reduce(function (s, x) { return s + x; }, 0) / a.length; }
function utcDay(ms) { return new Date(ms).toISOString().slice(0, 10); }
const FMT = {};
// El día de la empresa: Propr cambia a las 00:00 UTC (21 de Argentina); FTMO, a la medianoche de Praga (20, o 19 en el verano europeo).
function dayOf(E, ms) { if (E.zone === "UTC") return utcDay(ms); const f = FMT[E.zone] = FMT[E.zone] || new Intl.DateTimeFormat("en-CA", { timeZone: E.zone, year: "numeric", month: "2-digit", day: "2-digit" }); return f.format(new Date(ms)); }
function resetHour(E, ms) { for (let k = 0; k < 24; k++) { const t = Date.parse(utcDay(ms) + "T00:00:00Z") + k * 3600000; if (dayOf(E, t) !== dayOf(E, t - 1)) return (k + 21) % 24; } return 21; }
function pc(x) { return String(Math.round(x * 1000) / 10).replace(".", ",") + "%"; }
// Saldo: lo realizado, sin la ganancia o pérdida de lo abierto (el margen puesto sigue siendo tuyo).
function balance(st) { return st.cash + st.positions.reduce(function (a, p) { return a + p.margin; }, 0); }
// Lo que quedaría si se cerrara todo ahora, con la comisión de salida.
function netEquity(st) { return C.equity(st) - st.positions.reduce(function (a, p) { return a + p.qty * (p.last || p.entry) * C.FEE.futuros; }, 0); }
function event(st, nowMs, type, title, text) { st.events.push({ at: nowMs, type: type, title: title, text: text || "", equity: r2(C.equity(st)) }); }

function fresh(nowMs, id, liga) {
  const E = EXAMS[id || "propr"];
  const st = {
    v: 1, created: nowMs, stage: "examen", finished: false, cash: E.size, positions: [], closed: [], seq: 0, days: {}, hist: [], events: [], reviews: [],
    phases: [{ kind: "examen", from: nowMs, to: null, start: E.size, end: null, result: null }], payouts: [], decided: null, savedAt: 0
  };
  if (E.id !== "propr") st.exam = E.id;
  if (liga) st.liga = true;
  if (E.rev) st.rev = E.rev;
  event(st, nowMs, "inicio", "Arrancó el examen", "Cuenta ficticia de " + demo.usd(E.size) + ". Para aprobar " + (E.goals.length > 1 ? "la primera etapa " : "") + "hay que llegar a " + demo.usd(goalOf(E, "examen")) + " sin perder " + pc(E.daily) + " en un día ni bajar de " + demo.usd(floorOf(E)) + ".");
  return st;
}
async function save(st, nowMs) {
  st.savedAt = nowMs;
  const nc = st.newClosed || []; delete st.newClosed;
  const ops = [];
  if (nc.length) { const h = ["HSET", ex(st).key + ":closed"]; nc.forEach(function (c) { h.push(c.id, JSON.stringify(c)); }); ops.push(h); }
  ops.push(["SET", ex(st).key, JSON.stringify(st)]);
  await store.pipeline(ops);
}

// ---------- Días, recorrido y cierres ----------
function touchDay(st, nowMs) {
  const d = dayOf(ex(st), nowMs);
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
  // Se afina lo más viejo para que la memoria no crezca: nunca se borra el principio ni el final de una etapa, ni los cobros.
  if (h.length > HIST_MAX) st.hist = h.filter(function (x, i) { return i > h.length / 2 || i % 2 === 0 || !h[i - 1] || !h[i + 1] || h[i - 1].ph !== x.ph || h[i + 1].ph !== x.ph || h[i - 1].t === x.t || h[i + 1].t === x.t; });
}
function closeOne(st, p, nowMs, why) { return C.closePos(st, p, 1, p.last || p.entry, nowMs, "orden", why); }
function closeAll(st, nowMs, why) { st.positions.slice().forEach(function (p) { closeOne(st, p, nowMs, why); }); }
function endPhase(st, nowMs, result) { const ph = st.phases[st.phases.length - 1]; ph.to = nowMs; ph.end = r2(C.equity(st)); ph.result = result; }
// Cuenta nueva o saldo que vuelve al inicial: el resultado del día no cuenta ese salto.
function resetBalance(st, nowMs) {
  const size = ex(st).size, day = touchDay(st, nowMs), eq = C.equity(st);
  day.reset += size - eq; st.cash = size; day.bal = size; day.braked = false;
}

// ---------- Límites ----------
// Se miran con el valor de la cuenta, contando lo abierto, como hace la empresa. Devuelve el motivo si se rompió alguno.
function breach(st, day) {
  const E = ex(st), eq = C.equity(st), floor = floorOf(E);
  if (eq <= floor) return { rule: "total", text: "La cuenta bajó a " + demo.usd(eq) + " y tocó el límite total de " + demo.usd(floor) + " (" + pc(E.total) + " de pérdida)." };
  const lim = dayFloor(E, day.bal);
  if (eq <= lim) return { rule: "diario", text: "La cuenta bajó a " + demo.usd(eq) + " y tocó el límite del día, " + demo.usd(lim) + " (" + (E.dayOn === "inicial" ? demo.usd(E.size * E.daily) + " menos" : pc(E.daily) + " menos") + " que el saldo con el que arrancó el día)." };
  return null;
}
function check(st, nowMs) {
  const E = ex(st), day = touchDay(st, nowMs), ph = st.phases[st.phases.length - 1];
  day.min = Math.min(day.min, C.equity(st));
  const b = breach(st, day);
  if (b) {
    closeAll(st, nowMs, "Se rompió un límite: la empresa cierra todo.");
    endPhase(st, nowMs, "eliminada");
    st.lostIn = st.stage; st.stage = "eliminada"; st.finished = true; st.breach = { at: nowMs, rule: b.rule, text: b.text };
    event(st, nowMs, "eliminada", "Cuenta eliminada", b.text + " Se cerró todo y la prueba terminó. El recorrido queda guardado acá.");
    return;
  }
  const net = netEquity(st), goal = goalOf(E, st.stage);
  if (st.stage !== "fondeada" && net >= goal && (ph.openDays || []).length >= E.minDays) {
    const next = KINDS[KINDS.indexOf(st.stage) + 1], more = KINDS.indexOf(st.stage) + 1 < E.goals.length, multi = E.goals.length > 1;
    closeAll(st, nowMs, multi ? "Se llegó a la meta de la etapa." : "Se llegó a la meta del examen.");
    const got = C.equity(st);
    mark(st, nowMs, true); endPhase(st, nowMs, "aprobado");
    st.stage = more ? next : "fondeada";
    if (more) event(st, nowMs, "aprobado", "Primera etapa aprobada", "La cuenta llegó a " + demo.usd(got) + ". Empieza la segunda: vuelve a " + demo.usd(E.size) + ", con los mismos límites, y ahora pide llegar a " + demo.usd(goalOf(E, next)) + ".");
    else { st.passedAt = nowMs; event(st, nowMs, "aprobado", "Examen aprobado", "La cuenta llegó a " + demo.usd(got) + ". Empieza la etapa fondeada: vuelve a " + demo.usd(E.size) + ", con los mismos límites y sin meta."); }
    resetBalance(st, nowMs);
    st.phases.push({ kind: st.stage, from: nowMs, to: null, start: E.size, end: null, result: null });
    mark(st, nowMs, true);
    return;
  }
  if (st.stage === "fondeada" && net >= goal && (!E.payDays || (ph.firstOpen && nowMs - ph.firstOpen >= E.payDays * 86400000))) {
    closeAll(st, nowMs, "Se cierra todo para poder cobrar.");
    const gain = C.equity(st) - E.size, usd = r2(gain * E.split);
    mark(st, nowMs, true);
    const first = !st.payouts.length;
    st.payouts.push({ at: nowMs, gain: r2(gain), usd: usd });
    event(st, nowMs, "cobro", "Cobro simulado de " + demo.usd(usd), "La ganancia era de " + demo.usd(gain) + " y te toca el " + pc(E.split) + "." + (first && E.refund ? " Con este primer cobro también devuelven la entrada de " + E.fee + "." : "") + " La cuenta vuelve a " + demo.usd(E.size) + " y sigue.");
    resetBalance(st, nowMs); ph.firstOpen = null; mark(st, nowMs, true);
    return;
  }
  if (!day.braked && st.positions.length && C.equity(st) <= day.bal - (E.dayOn === "inicial" ? E.size : day.bal) * E.brake) {
    day.braked = true;
    closeAll(st, nowMs, "Freno del día: la cuenta perdía " + pc(E.brake) + " y se cerró todo antes de llegar al " + pc(E.daily) + ".");
    event(st, nowMs, "freno", "Freno del día", "La cuenta perdía " + pc(E.brake) + " en el día. Se cerró todo para no llegar al " + pc(E.daily) + " que elimina, y no se abre nada hasta el día siguiente (a las " + resetHour(E, nowMs) + " de Argentina).");
  }
}

// ---------- Días sin operar ----------
// Cuenta desde la última compra o venta, o desde que empezó la etapa. Solo avisa en la pestaña: FTMO dice que "puede" cerrar
// el examen, no que lo cierra siempre, así que la prueba sigue. En la cuenta fondeada no se cuenta: no confirmé que rija ahí.
const IDLE_WARN = 20;
function idle(st, nowMs) {
  const E = ex(st), ph = st.phases[st.phases.length - 1];
  if (!E.idleDays || KINDS.indexOf(ph.kind) < 0) return null;
  let from = ph.from;
  st.positions.forEach(function (p) { from = Math.max(from, p.openedAt); });
  st.closed.forEach(function (c) { from = Math.max(from, c.openedAt, c.closedAt); });
  return { from: from, days: Math.max(0, Math.floor(((st.finished ? ph.to : nowMs) - from) / 86400000)), max: E.idleDays, warn: IDLE_WARN };
}
function noteIdle(st, nowMs) {
  const x = st.finished ? null : idle(st, nowMs);
  if (!x || x.days < x.warn) return;
  const ph = st.phases[st.phases.length - 1], lvl = x.days >= x.max ? 2 : 1;
  if (ph.idleNote && ph.idleNote.from === x.from && ph.idleNote.lvl >= lvl) return;
  ph.idleNote = { from: x.from, lvl: lvl };
  if (lvl === 2) event(st, nowMs, "quieta", x.max + " días sin operar", "En el examen de verdad, " + ex(st).name + " ya podría haberlo cerrado por falta de actividad. La prueba sigue, para ver cómo termina.");
  else event(st, nowMs, "quieta", x.days + " días sin operar", "A los " + x.max + " días seguidos sin compras ni ventas, " + ex(st).name + " puede cerrar el examen.");
}

// ---------- Datos y señales ----------
// Cierres diarios hasta hoy. Las cripto se miran solo en días de Wall Street, para comparar parejo con las acciones.
function bars(ch, crypto) {
  const b = [];
  for (let i = 0; i < ch.t.length; i++) {
    const d = crypto ? utcDay(ch.t[i] * 1000) : S.ny(ch.t[i] * 1000).date;
    if (!(ch.c[i] > 0) || !(ch.h[i] > 0) || !(ch.l[i] > 0) || !S.isTradingDay(d)) continue;
    const x = { d: d, c: ch.c[i], h: ch.h[i], l: ch.l[i] };
    if (b.length && b[b.length - 1].d === d) b[b.length - 1] = x; else b.push(x);
  }
  return b;
}
function facts(ch, today, crypto) {
  const b = bars(ch, crypto);
  if (b.length < RULES.ma + 5 || b[b.length - 1].d !== today) return null;
  const c = b.map(function (x) { return x.c; }), n = c.length, tr = [];
  for (let i = n - 14; i < n; i++) tr.push(Math.max(b[i].h, c[i - 1]) - Math.min(b[i].l, c[i - 1]));
  return { price: c[n - 1], ma: avg(c.slice(-RULES.ma)), exitMa: avg(c.slice(-RULES.exitMa)), min: Math.min.apply(null, c.slice(-RULES.dip - 1, -1)), atr: avg(tr) / c[n - 1], mom: (c[n - 1] / c[n - 1 - RULES.ma] - 1) * 100 };
}
// Los dos exámenes miran los mismos precios del mismo momento: se bajan una sola vez.
let last = null;
async function gather(today, nowMs) {
  if (last && last.date === today && nowMs - last.at < 5 * 60000) return last.F;
  const F = {}; let k = 0, ok = 0;
  await Promise.all(Array.from({ length: 6 }, async function () {
    while (k < LIST.length) {
      const t = LIST[k++];
      try { const f = facts(await S.yahooChart(CRYPTO[t] ? t + "-USD" : t, "6mo", "1d"), today, !!CRYPTO[t]); if (f) { F[t] = f; ok++; } } catch (e) { /* sin ese activo por hoy */ }
    }
  }));
  if (ok < LIST.length / 2) return null;
  last = { date: today, at: nowMs, F: F };
  return F;
}
function picks(F) {
  return Object.keys(F).filter(function (t) { return F[t].price > F[t].ma && F[t].price < F[t].min; })
    .sort(function (a, b) { return F[b].mom - F[a].mom; })
    .map(function (t) {
      const f = F[t], d = Math.min(RULES.maxStop, Math.max(RULES.minStop, f.atr * RULES.stopAtr));
      return { t: t, stop: d, why: "Qué vi: viene en suba (está " + n1((f.price / f.ma - 1) * 100) + "% arriba de su promedio de 50 ruedas) y hoy tiene el precio más bajo de los últimos cinco cierres. Compro la baja corta dentro de la suba.\nQué me haría salir: que recupere su promedio de cinco ruedas, que pasen " + RULES.hold + " ruedas o que baje " + n1(d * 100) + "% desde la entrada." };
    });
}
function riskUsd(st) { const E = ex(st), eq = C.equity(st); return Math.max(0, Math.min(eq * E.risk, (eq - floorOf(E)) * (E.room || RULES.roomShare))); }
function open(st, x, pf, nowMs) {
  const E = ex(st), risk = riskUsd(st), notional = risk / x.stop, margin = notional / E.lev, fee = notional * C.FEE.futuros;
  if (margin < 5 || margin + fee > st.cash) return false;
  st.cash -= margin + fee;
  const price = pf.price;
  st.positions.push({
    id: "f" + (++st.seq) + "-" + x.t, market: "futuros", side: "long", symbol: x.t, name: pf.name, asset: CRYPTO[x.t] ? "cripto" : "accion", perp: pf.symbol, perpKey: pf.key, lev: E.lev,
    qty: notional / price, entry: price, entryFee: fee, openedAt: nowMs, last: price, lastAt: nowMs, checkAt: nowMs, stop: price * (1 - x.stop), target: null, why: x.why, sources: [],
    risk: null, tipo: "retroceso", sector: GROUP[x.t], margin: margin, margin0: margin, funding: 0, liq: calc.liqPrice(price, E.lev, true), riskUsd: r2(risk), phase: st.phases.length - 1
  });
  const ph = st.phases[st.phases.length - 1], d = dayOf(E, nowMs);
  if (E.minDays) { ph.openDays = ph.openDays || []; if (ph.openDays.indexOf(d) < 0) ph.openDays.push(d); }
  if (E.payDays && !ph.firstOpen) ph.firstOpen = nowMs;
  return true;
}
function sessionsSince(from, to) {
  let n = 0;
  for (let t = Date.parse(from + "T12:00:00Z") + 86400000; t <= Date.parse(to + "T12:00:00Z"); t += 86400000) if (S.isTradingDay(new Date(t).toISOString().slice(0, 10))) n++;
  return n;
}
// Una vez por rueda, en la última media hora de Wall Street. perp(t) da el contrato y su precio.
async function decide(st, all, today, nowMs, perp) {
  const E = ex(st), F = {};
  Object.keys(all).forEach(function (t) { if (E.without.indexOf(t) < 0) F[t] = all[t]; });
  const rev = { at: nowMs, date: today, seen: Object.keys(F).length, up: 0, hits: 0, opened: [], closed: [], left: [], braked: false };
  st.positions.slice().forEach(function (p) {
    const f = F[p.symbol], n = sessionsSince(S.ny(p.openedAt).date, today);
    const why = f && f.price > f.exitMa ? "Recuperó su promedio de cinco ruedas: el rebote que buscaba ya pasó." : n >= RULES.hold ? "Pasaron " + RULES.hold + " ruedas sin que rebotara lo suficiente." : null;
    if (why) { closeOne(st, p, nowMs, why); rev.closed.push(p.symbol); }
  });
  rev.up = Object.keys(F).filter(function (t) { return F[t].price > F[t].ma; }).length;
  const list = picks(F); rev.hits = list.length;
  rev.braked = !!touchDay(st, nowMs).braked;
  if (E.nextDay) {
    const q = list.filter(function (x) { return rev.closed.indexOf(x.t) < 0 && !st.positions.some(function (p) { return p.symbol === x.t; }); });
    st.queue = q.length ? { date: today, items: q } : null; rev.queued = q.map(function (x) { return x.t; });
    st.reviews.push(rev); if (st.reviews.length > 250) st.reviews.shift();
    return;
  }
  for (const x of rev.braked ? [] : list) {
    if (st.positions.some(function (p) { return p.symbol === x.t; }) || rev.closed.indexOf(x.t) >= 0) continue;
    if (st.positions.length >= RULES.maxPos || st.positions.filter(function (p) { return p.sector === GROUP[x.t]; }).length >= RULES.maxGroup) { rev.left.push(x.t); continue; }
    let pf; try { pf = await perp(x.t); } catch (e) { rev.left.push(x.t); continue; }
    if (open(st, x, pf, nowMs)) rev.opened.push(x.t); else rev.left.push(x.t);
  }
  st.reviews.push(rev); if (st.reviews.length > 250) st.reviews.shift();
}

// ¿Se puede comprar ahora sin romper la regla de FTMO sobre los cierres?
function buyable(nowMs) { const n = S.ny(nowMs); return S.isTradingDay(n.date) && n.mins >= BUY_FROM && n.mins <= S.closeMin(n.date) - BUY_GAP; }
// Lo que FTMO permite, sin nuestro margen: rueda abierta y más de dos horas para el cierre. Lo usa la copia en cTrader.
function allowed(nowMs) { const n = S.ny(nowMs); return S.isTradingDay(n.date) && n.mins >= 570 && n.mins < S.closeMin(n.date) - 120; }
// Compras decididas en la rueda anterior: se hacen una sola vez, apenas abre la ventana. Si la ventana pasó, se descartan.
// queue: { date, items }. Devuelve lo que hay que comprar ahora (o null si no toca) y lo que quedó afuera por balance.
async function due(queue, nowMs, near) {
  const n = S.ny(nowMs);
  if (!queue || n.date <= queue.date || !S.isTradingDay(n.date)) return null;
  if (n.mins < BUY_FROM) return null;
  if (!buyable(nowMs)) return { late: true, items: [], out: [] };
  if (sessionsSince(queue.date, n.date) !== 1) return { late: true, items: [], out: [] };
  const b = await (near || balances.near)(n.date), out = [], missing = [];
  return { items: queue.items.filter(function (x) { const s = CRYPTO[x.t] ? null : b.get(x.t); if (s) (s === "falta" ? missing : out).push(x.t); return !s; }), out: out, missing: missing };
}
async function fill(st, nowMs, perp, near) {
  const d = await due(st.queue, nowMs, near); if (!d) return false;
  const rev = { at: nowMs, date: S.ny(nowMs).date, fill: true, late: !!d.late, planned: st.queue.items.map(function (x) { return x.t; }), opened: [], closed: [], left: [], earnings: d.out, missing: d.missing || [], braked: !!touchDay(st, nowMs).braked };
  st.queue = null;
  for (const x of rev.braked ? [] : d.items) {
    if (st.positions.some(function (p) { return p.symbol === x.t; })) continue;
    if (st.positions.length >= RULES.maxPos || st.positions.filter(function (p) { return p.sector === GROUP[x.t]; }).length >= RULES.maxGroup) { rev.left.push(x.t); continue; }
    let pf; try { pf = await perp(x.t); } catch (e) { rev.left.push(x.t); continue; }
    if (open(st, x, pf, nowMs)) rev.opened.push(x.t); else rev.left.push(x.t);
  }
  st.reviews.push(rev); if (st.reviews.length > 250) st.reviews.shift();
  return true;
}
// Cambio de reglas de un examen: si todavía no operó, arranca de nuevo con las reglas nuevas; si ya operó, sigue y queda anotado.
function renew(st, E, nowMs) {
  if ((st.rev || 1) === (E.rev || 1) || st.finished) return st;
  if (!st.seq) { const n = fresh(nowMs, E.id, st.liga); event(n, nowMs, "inicio", "Regla nueva: compra en la rueda siguiente", "FTMO no deja abrir operaciones cerca del cierre. El examen, que todavía no había operado, arrancó de nuevo con esa regla."); return n; }
  st.rev = E.rev; event(st, nowMs, "inicio", "Regla nueva: compra en la rueda siguiente", "FTMO no deja abrir operaciones cerca del cierre. Desde ahora decide al cierre y compra en la rueda siguiente.");
  return st;
}

// ---------- Cada minuto ----------
// Cada examen corre por separado: si uno falla, el otro sigue.
async function step(o) {
  const errors = [];
  if (!store.enabled() || !o.maps || !o.maps.bingx) return { errors: errors };
  for (const id of Object.keys(EXAMS)) {
    try { (await stepOne(EXAMS[id], o)).errors.forEach(function (e) { errors.push(EXAMS[id].name + ": " + e); }); }
    catch (e) { errors.push(EXAMS[id].name + ": " + String(e && e.message || e)); }
  }
  return { errors: errors };
}
async function stepOne(E, o) {
  const nowMs = o.nowMs, maps = o.maps, errors = [];
  const st = renew((await store.getJSON(E.key)) || fresh(nowMs, E.id), E, nowMs);
  if (st.finished) return { errors: errors }; // congelada: el recorrido no se toca más
  touchDay(st, nowMs);
  // Los avisos que arma markToMarket (stop, liquidación) se descartan: esta prueba no avisa nada.
  await C.markToMarket(st, nowMs, maps, { messages: [], changed: false });
  check(st, nowMs);
  const perp = function (t) { return C.perpFor(t, CRYPTO[t] ? "cripto" : "accion", maps); };
  if (!st.finished && st.queue && await fill(st, nowMs, perp)) check(st, nowMs);
  if (!st.finished) {
    const now = S.ny(nowMs), left = S.isTradingDay(now.date) ? S.closeMin(now.date) - now.mins : -1;
    if (st.decided !== now.date && left <= WINDOW && left >= LAST) {
      const F = await gather(now.date, nowMs).catch(function () { return null; });
      if (F) {
        st.decided = now.date;
        await decide(st, F, now.date, nowMs, perp);
        check(st, nowMs);
      } else if (left <= LAST + 1) {
        st.decided = now.date; errors.push("sin datos suficientes para decidir hoy");
        st.reviews.push({ at: nowMs, date: now.date, seen: 0, up: 0, hits: 0, opened: [], closed: [], left: [], noData: true });
      }
    }
  }
  noteIdle(st, nowMs);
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
function view(st, closed, nowMs, id) {
  const E = EXAMS[id || (st && st.exam) || "propr"], kind = st ? (st.lostIn || st.stage) : "examen";
  const base = { ok: true, exam: { id: E.id, name: E.name, plan: E.plan, size: E.size, fee: E.fee, refund: E.refund, goals: E.goals, goal: goalOf(E, kind), floor: floorOf(E), daily: E.daily, dayOn: E.dayOn, total: E.total, split: E.split, minDays: E.minDays, payDays: E.payDays, risk: E.risk, brake: E.brake, lev: E.lev, nextDay: !!E.nextDay, resetHour: resetHour(E, nowMs), assets: LIST.length - E.without.length, without: E.without }, rules: RULES };
  if (!st) return Object.assign(base, { started: false });
  const eq = C.equity(st), keys = Object.keys(st.days).sort(), key = dayOf(E, nowMs);
  const day = st.days[key] || { bal: balance(st), start: eq, reset: 0 };
  return Object.assign(base, {
    started: true, created: st.created, updated: st.savedAt, stage: st.stage, lostIn: st.lostIn || null, finished: st.finished, breach: st.breach || null, passedAt: st.passedAt || null,
    equity: r2(eq), balance: r2(balance(st)), dayFloor: r2(dayFloor(E, day.bal)), dayBal: r2(day.bal), dayPnl: r2(eq - day.start - day.reset), braked: !!day.braked, nextRisk: r2(riskUsd(st)), idle: idle(st, nowMs), queue: st.queue ? st.queue.items.map(function (x) { return x.t; }) : [],
    phases: st.phases.map(function (p) { return Object.assign({ goal: goalOf(E, p.kind) }, p); }), payouts: st.payouts, events: st.events, reviews: st.reviews, hist: st.hist,
    days: keys.map(function (d) { const x = st.days[d]; return { date: d, end: r2(x.end), min: r2(x.min), pnl: r2(x.pnl) }; }),
    positions: st.positions.map(function (p) {
      const price = p.last || p.entry, u = p.qty * (price - p.entry) - p.entryFee - (p.funding || 0);
      return { id: p.id, symbol: p.symbol, name: p.name, lev: p.lev, perp: p.perp, group: p.sector, margin: r2(p.margin0), notional: r2(p.qty * price), entry: p.entry, price: price, priceAt: p.lastAt, stop: p.stop, risk: p.riskUsd, pnl: r2(u), pnlR: p.riskUsd ? r2(u / p.riskUsd) : null, funding: r2(p.funding || 0), openedAt: p.openedAt, why: p.why };
    }),
    closed: closed
  });
}
async function getView(nowMs, id) {
  const E = EXAMS[id || "propr"];
  if (!E) return { ok: false, started: false, error: "no existe ese examen" };
  if (!store.enabled()) return { ok: false, started: false };
  const [st, h] = await Promise.all([store.getJSON(E.key), store.hgetall(E.key + ":closed")]);
  const all = {};
  Object.keys(h || {}).forEach(function (k) { const c = store.parse(h[k]); if (c) all[c.id] = c; });
  ((st && st.closed) || []).forEach(function (c) { all[c.id] = c; });
  return view(st, Object.keys(all).map(function (k) { return all[k]; }).sort(function (a, b) { return b.closedAt - a.closedAt; }), nowMs, E.id);
}

// Solo para leer (la copia en FTMO, _ftmo.js): el estado de un examen, los activos y su día.
function peek(id) { return store.getJSON(EXAMS[id].key); }
// Piezas para la competencia de estrategias (_liga.js): el mismo motor de límites, etapas y cuentas.
const base = { EXAMS: LIGA, RULES: RULES, LIST: LIST, GROUP: GROUP, CRYPTO: CRYPTO, WINDOW: WINDOW, LAST: LAST, fresh: fresh, bars: bars, check: check, touchDay: touchDay, closeOne: closeOne, riskUsd: riskUsd, noteIdle: noteIdle, idle: idle, due: due, allowed: allowed, renew: renew, floorOf: floorOf, goalOf: goalOf, dayOf: dayOf, dayFloor: dayFloor, sessionsSince: sessionsSince };
module.exports = { step: step, base: base, allowed: allowed, getView: getView, peek: peek, assets: function () { return LIST.slice(); }, sizeOf: function (id) { return EXAMS[id].size; }, dayOf: function (id, ms) { return dayOf(EXAMS[id], ms); }, _test: { due: due, fill: fill, renew: renew, buyable: buyable, allowed: allowed, fresh: fresh, check: check, decide: decide, facts: facts, picks: picks, open: open, finishTick: finishTick, idle: idle, noteIdle: noteIdle, view: view, riskUsd: riskUsd, balance: balance, dayOf: dayOf, resetHour: resetHour, EXAMS: EXAMS, RULES: RULES, LIST: LIST } };
