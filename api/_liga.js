// Competencia de estrategias de fondeo (dinero ficticio, pedido de Agus del 29/12/2026): cuatro formas de operar rinden, cada
// una, el examen de Propr y el de FTMO. Cuando una aprueba o queda eliminada, se anota y empieza otro examen, pagando otra
// entrada (ficticia). Así se ve cuál aprueba más veces y cuánto gasta. Empieza con "_": no es ruta.
//
// Usa el motor de _fondeo.js (límites, etapas, freno, cuentas) y sus mismas reglas de aislamiento: no toca la Cartera de Claude
// (solo la cuenta "claude" mira lo que abre, para copiarlo), BingX demo ni real, ni los dos exámenes de la pestaña; no manda nada a Telegram. Memoria propia: radar:fondeo:liga:*.
//
// Para no sumar pedidos a BingX (lo usa la cuenta real desde el mismo servidor) valúa con el listado de precios que ya se baja
// cada minuto. Por eso el stop se mira contra ese precio y no contra la mecha, y el financiamiento es el estimado del estudio.
//
// Por qué estas: salieron adelante en el estudio del 29/12/2026 (10 estrategias y 2 controles, 1993-2022). "azar" es el control:
// si una no le gana, no sirve. Las reglas no se retocan a mitad de camino: si se cambia una, hay que arrancar la competencia de nuevo.
const store = require("./_store");
const demo = require("./_demo");
const S = require("./_signals");
const calc = require("./_calc");
const balances = require("./_balances");
const B = require("./_fondeo").base;
const C = demo.core;

const STRATS = {
  tendencia: { name: "Tendencia", stop: 4, trail: true, hold: 0 },
  fuertes: { name: "Las 5 más fuertes", stop: 4, trail: false, hold: 0 },
  ruptura: { name: "Ruptura de 20 ruedas", stop: 2.5, trail: true, hold: 0 },
  azar: { name: "Compra al azar", stop: 2.5, trail: false, hold: 10 },
  // Pedido de Agus del 30/12/2026: copia lo que abre la Cartera de Claude con el tamaño completo de esta cuenta y los límites
  // de FTMO, y además hace las operaciones propias que Claude deja en demo/ftmo.json en sus revisiones (reglas en demo/FTMO.md).
  // rapid.js le pasa las dos cosas (o.claude y o.orders). No toca la Cartera.
  claude: { name: "Cartera de Claude", only: "ftmo", follow: true }
};
const IDS = Object.keys(STRATS), EXAMS = Object.keys(B.EXAMS);
const ACCOUNTS = []; EXAMS.forEach(function (e) { IDS.forEach(function (s) { if (!STRATS[s].only || STRATS[s].only === e) ACCOUNTS.push([s, e]); }); });
const SHARE = 0.35, NO_STOP = 0.10, NOTES = 20;
const KEY = "radar:fondeo:liga", FUND_DAY = 0.0002, BUY_ODDS = 0.07, SELL_ODDS = 0.25;
const SAVE_EVERY = 5 * 60000, HIST_EVERY = 2 * 3600000, HIST_MAX = 1500, SHOW = 25;

function r2(x) { return Math.round(x * 100) / 100; }
function n1(x) { return Math.abs(x).toFixed(1).replace(".", ","); }
function avg(a) { return a.reduce(function (s, x) { return s + x; }, 0) / a.length; }
// Sorteo repetible: el mismo día y el mismo activo dan siempre el mismo número, para poder revisarlo después.
function dice(text) { return require("crypto").createHash("sha256").update(text).digest().readUInt32BE(0) / 4294967296; }

// ---------- Señales ----------
function facts(b, today) {
  const n = b.length;
  if (n < 201 || b[n - 1].d !== today) return null;
  const c = b.map(function (x) { return x.c; }), tr = [];
  for (let i = n - 14; i < n; i++) tr.push((Math.max(b[i].h, c[i - 1]) - Math.min(b[i].l, c[i - 1])) / c[i]);
  const mom = function (k) { return c[n - 1] / c[n - 1 - k] - 1; };
  return { price: c[n - 1], ma50: avg(c.slice(-50)), ma200: avg(c.slice(-200)), hi20: Math.max.apply(null, c.slice(-21, -1)), mom20: mom(20), mom50: mom(50), mom63: mom(63), atr: Math.max(0.004, avg(tr)) };
}
// Qué compraría hoy (de más a menos fuerte) y si hay que vender lo que se tiene. F: datos de los activos de ese examen.
function signals(id, F, today, rebalance) {
  const T = Object.keys(F), out = { buy: [], sell: {} }, by = function (k) { return function (a, b) { return F[b][k] - F[a][k]; }; };
  const stopOf = function (t) { return Math.min(B.RULES.maxStop, Math.max(B.RULES.minStop, F[t].atr * STRATS[id].stop)); };
  const add = function (t, why) { out.buy.push({ t: t, stop: stopOf(t), why: why }); };
  if (id === "tendencia") {
    T.forEach(function (t) { if (F[t].ma50 < F[t].ma200) out.sell[t] = "Su promedio de 50 ruedas quedó abajo del de 200: se terminó la suba."; });
    T.filter(function (t) { return F[t].ma50 > F[t].ma200 && F[t].price > F[t].ma50; }).sort(by("mom50")).forEach(function (t) {
      add(t, "Qué vi: su promedio de 50 ruedas está arriba del de 200 y el precio está " + n1((F[t].price / F[t].ma50 - 1) * 100) + "% arriba del de 50. Me subo a la tendencia.\nQué me haría salir: que el promedio de 50 caiga debajo del de 200, o que baje " + n1(stopOf(t) * 100) + "% desde su mejor cierre."); });
  } else if (id === "fuertes") {
    if (!rebalance) return out;
    const top = T.slice().sort(by("mom63")).slice(0, 5).filter(function (t) { return F[t].mom63 > 0; });
    T.forEach(function (t) { if (top.indexOf(t) < 0) out.sell[t] = "Empezó un mes nuevo y ya no está entre las cinco más fuertes."; });
    top.forEach(function (t) { add(t, "Qué vi: es una de las cinco que más subieron en tres meses (" + n1(F[t].mom63 * 100) + "%).\nQué me haría salir: que al empezar otro mes ya no esté entre las cinco, o que baje " + n1(stopOf(t) * 100) + "% desde la entrada."); });
  } else if (id === "ruptura") {
    T.filter(function (t) { return F[t].price > F[t].hi20; }).sort(by("mom20")).forEach(function (t) {
      add(t, "Qué vi: superó su cierre más alto de las últimas 20 ruedas.\nQué me haría salir: que baje " + n1(stopOf(t) * 100) + "% desde su mejor cierre."); });
  } else {
    T.forEach(function (t) { if (dice("venta|" + today + "|" + t) < SELL_ODDS) out.sell[t] = "Salió en el sorteo de ventas del día."; });
    T.map(function (t) { return { t: t, x: dice("compra|" + today + "|" + t) }; }).filter(function (x) { return x.x < BUY_ODDS; }).sort(function (a, b) { return b.x - a.x; }).forEach(function (x) {
      add(x.t, "Qué vi: nada, salió en el sorteo del día. Es el control: muestra cuánto se consigue sin saber elegir.\nQué me haría salir: otro sorteo, que pasen 10 ruedas o que baje " + n1(stopOf(x.t) * 100) + "% desde la entrada."); });
  }
  out.buy = out.buy.filter(function (x) { return !out.sell[x.t]; });
  return out;
}
let last = null;
async function gather(today, nowMs) {
  if (last && last.date === today && nowMs - last.at < 5 * 60000) return last.F;
  const F = {}; let k = 0;
  await Promise.all(Array.from({ length: 6 }, async function () {
    while (k < B.LIST.length) {
      const t = B.LIST[k++], cr = !!B.CRYPTO[t];
      try { const f = facts(B.bars(await S.yahooChart(cr ? t + "-USD" : t, "2y", "1d"), cr), today); if (f) F[t] = f; } catch (e) { /* sin ese activo por hoy */ }
    }
  }));
  if (Object.keys(F).length < B.LIST.length / 2) return null;
  last = { date: today, at: nowMs, F: F };
  return F;
}

// ---------- Una cuenta ----------
function fresh(nowMs, strat, exam) { return { v: 1, strat: strat, exam: exam, created: nowMs, fees: 1, base: 0, tries: [], hist: [], month: null, decided: null, savedAt: 0, st: B.fresh(nowMs, exam, true) }; }
function keyOf(strat, exam) { return KEY + ":" + strat + ":" + exam; }
// Ganancia sumada de todos los exámenes, en % de la cuenta: cada etapa arranca de nuevo, y acá se encadenan.
function phasesPct(st, size) { return st.phases.reduce(function (a, p) { return a + (p.end != null ? (p.end - size) / size * 100 : 0); }, 0); }
function total(A) { const size = B.EXAMS[A.exam].size; return A.base + phasesPct(A.st, size) + (A.st.finished ? 0 : (C.equity(A.st) - size) / size * 100); }
function mark(A, nowMs, force) {
  const h = A.hist, l = h[h.length - 1];
  if (!force && l && nowMs - l.t < HIST_EVERY) return;
  h.push({ t: nowMs, v: r2(total(A)) });
  if (h.length > HIST_MAX) A.hist = h.filter(function (x, i) { return i > h.length / 2 || i % 2 === 0; });
}
function value(st, nowMs, maps) {
  const at = maps.bingxAt || nowMs, old = nowMs - at > 5 * 60000;
  st.positions.slice().forEach(function (p) {
    const m = maps.bingx[p.perpKey];
    const pay = p.qty * (p.last || p.entry) * FUND_DAY * Math.max(0, nowMs - (p.fundT || p.openedAt)) / 86400000;
    p.margin -= pay; p.funding = (p.funding || 0) + pay; p.fundT = nowMs;
    if (!m || !(m.price > 0) || old) return;
    p.last = m.price; p.lastAt = at;
    const d = p.side === "short" ? -1 : 1;
    if (p.margin <= 0 || (p.liq > 0 && (p.last - p.liq) * d <= 0)) C.closePos(st, p, 1, p.liq, nowMs, "liquidación", "");
    else if ((p.last - p.stop) * d <= 0) C.closePos(st, p, 1, p.last, nowMs, "stop", "");
    else if (p.target > 0 && (p.last - p.target) * d >= 0) C.closePos(st, p, 1, p.last, nowMs, "objetivo", "Llegó al objetivo.");
  });
}
function open(st, x, pf, nowMs, cfg) {
  const E = B.EXAMS[st.exam || "propr"], eq = C.equity(st), gross = st.positions.reduce(function (a, p) { return a + p.qty * (p.last || p.entry); }, 0);
  const risk = B.riskUsd(st) * (x.part || 1), notional = Math.min(risk / x.stop, eq * E.lev * 0.98 - gross, x.max || Infinity), short = x.side === "short", margin = notional / E.lev, fee = notional * C.FEE.futuros;
  if (!(notional > eq * 0.005) || margin + fee > st.cash) return false;
  st.cash -= margin + fee;
  st.positions.push({
    id: "f" + (++st.seq) + "-" + x.t, market: "futuros", side: short ? "short" : "long", symbol: x.t, name: pf.name, asset: x.asset || (B.CRYPTO[x.t] ? "cripto" : "accion"), perp: pf.symbol, perpKey: pf.key, lev: E.lev,
    qty: notional / pf.price, entry: pf.price, entryFee: fee, openedAt: nowMs, last: pf.price, lastAt: nowMs, stop: pf.price * (1 - (short ? -1 : 1) * x.stop), target: null, why: x.why, sources: [], dist: x.stop, best: pf.price,
    risk: null, tipo: cfg.name, sector: B.GROUP[x.t] || null, margin: margin, margin0: margin, funding: 0, fundT: nowMs, liq: calc.liqPrice(pf.price, E.lev, !short), riskUsd: r2(notional * x.stop)
  });
  const ph = st.phases[st.phases.length - 1], d = B.dayOf(E, nowMs);
  if (E.minDays) { ph.openDays = ph.openDays || []; if (ph.openDays.indexOf(d) < 0) ph.openDays.push(d); }
  return true;
}
async function decide(A, all, today, nowMs, perp) {
  const st = A.st, cfg = STRATS[A.strat], E = B.EXAMS[A.exam], F = {}, month = today.slice(0, 7);
  Object.keys(all).forEach(function (t) { if (E.without.indexOf(t) < 0) F[t] = all[t]; });
  const sg = signals(A.strat, F, today, A.month != null && A.month !== month);
  A.month = month;
  st.positions.slice().forEach(function (p) {
    const why = sg.sell[p.symbol] || (cfg.hold && B.sessionsSince(S.ny(p.openedAt).date, today) >= cfg.hold ? "Pasaron " + cfg.hold + " ruedas." : null);
    if (why) { B.closeOne(st, p, nowMs, why); return; }
    if (cfg.trail && F[p.symbol]) { p.best = Math.max(p.best, p.last || p.entry); p.stop = Math.max(p.stop, p.best * (1 - p.dist)); }
  });
  if (B.touchDay(st, nowMs).braked) return;
  const out = {}; st.closed.forEach(function (c) { if (S.ny(c.closedAt).date === today) out[c.symbol] = 1; });
  const buy = sg.buy.filter(function (x) { return !out[x.t]; });
  if (E.nextDay) { A.queue = buy.length ? { date: today, items: buy } : null; return; } // FTMO: ver _fondeo.js
  await purchase(A, buy, nowMs, perp);
}
async function purchase(A, buy, nowMs, perp) {
  const st = A.st, cfg = STRATS[A.strat];
  for (const x of buy) {
    if (st.positions.length >= B.RULES.maxPos) break;
    if (st.positions.some(function (p) { return p.symbol === x.t; }) || st.positions.filter(function (p) { return p.sector === B.GROUP[x.t]; }).length >= B.RULES.maxGroup) continue;
    let pf; try { pf = await perp(x.t); } catch (e) { continue; }
    open(st, x, pf, nowMs, cfg);
  }
}
// ---------- La cuenta de Claude: copia de la Cartera y operaciones propias ----------
// cart: { equity, positions } de la Cartera, o null si no se pudo leer (ahí no se hace nada: no es lo mismo que "sin posiciones").
//   - Copia solo lo abierto desde que arrancó la cuenta, con el tamaño completo: 1% de riesgo hasta el stop y hasta 35% por posición.
//   - Las acciones las abre cuando FTMO lo permite: si Claude compró cerca del cierre, espera a la rueda siguiente.
//   - Siempre lleva stop. Después sigue sus cambios de stop, sus ventas parciales y sus cierres.
function note(A, nowMs, sym, text) { A.notes = A.notes || []; A.notes.unshift({ at: nowMs, symbol: sym, text: text }); A.notes.length = Math.min(A.notes.length, NOTES); }
async function follow(A, cart, nowMs, o) {
  if (!cart || !(cart.equity > 0) || !Array.isArray(cart.positions)) return;
  const st = A.st, by = {}, E = B.EXAMS[A.exam], seen = A.seen = A.seen || {}, wait = A.wait = A.wait || {};
  cart.positions.forEach(function (P) { if (P.market === "futuros") by[P.id] = P; });
  st.positions.slice().forEach(function (p) {
    const P = by[p.cid];
    if (!p.cid) return;
    if (!P) { exit(A, p, nowMs, "La Cartera de Claude la cerró."); return; }
    if (P.stop !== p.cstop && !p.mine) { p.cstop = P.stop; if (P.stop > 0) p.stop = p.side === "short" ? Math.min(P.stop, p.stop0) : Math.max(P.stop, p.stop0); }
    if (P.qty < p.cqty * 0.999 && !inHours(p, nowMs)) return; // la vende cuando abra
    if (P.qty < p.cqty * 0.999) C.closePos(st, p, 1 - P.qty / p.cqty, p.last || p.entry, nowMs, "orden", "La Cartera de Claude vendió una parte.");
    p.cqty = P.qty;
  });
  Object.keys(by).forEach(function (id) { if (!seen[id] && !wait[id] && by[id].openedAt >= A.created) wait[id] = { at: nowMs, symbol: by[id].symbol, side: by[id].side }; });
  Object.keys(seen).forEach(function (id) { if (!by[id]) delete seen[id]; });
  const today = S.ny(nowMs).date, drop = function (id, text) { note(A, nowMs, wait[id].symbol, text); delete wait[id]; seen[id] = 1; };
  for (const id of Object.keys(wait)) {
    const P = by[id], short = P && P.side === "short", d = short ? -1 : 1;
    if (!P) { note(A, nowMs, wait[id].symbol, "La Cartera de Claude la cerró antes de que FTMO dejara abrirla."); delete wait[id]; continue; }
    if (P.asset !== "cripto" && !B.allowed(nowMs)) continue;
    if (B.touchDay(st, nowMs).braked) { drop(id, "El freno del día estaba puesto."); continue; }
    if (P.asset !== "cripto" && (await (o.near || balances.near)(today)).near[String(P.symbol).toUpperCase()]) { drop(id, "Tiene balance hoy o en la próxima rueda, y FTMO no deja abrir así."); continue; }
    if (st.positions.some(function (p) { return p.symbol === P.symbol; })) { drop(id, "Ya había una posición abierta en ese activo."); continue; }
    const m = o.maps.bingx[P.perpKey]; if (!m || !(m.price > 0)) { if (nowMs - wait[id].at > 5 * 86400000) drop(id, "No tuve precio."); continue; }
    if ((P.stop > 0 && (m.price - P.stop) * d <= 0) || (P.target > 0 && (P.target - m.price) * d <= 0)) { drop(id, "El precio ya había pasado el stop o el objetivo."); continue; }
    const dist = Math.max(0.005, P.stop > 0 ? Math.abs(m.price - P.stop) / m.price : NO_STOP), eq = C.equity(st);
    const known = B.LIST.indexOf(P.symbol) >= 0 && E.without.indexOf(P.symbol) < 0;
    const ok = open(st, { t: P.symbol, side: P.side, asset: P.asset, stop: dist, max: eq * SHARE, why: P.why + (known ? "" : "\nOjo: no confirmé que FTMO tenga este activo.") }, { key: P.perpKey, symbol: P.perp, name: P.name, price: m.price }, nowMs, STRATS.claude);
    if (!ok) { drop(id, "No quedaba lugar en la cuenta: no se apalanca."); continue; }
    const p = st.positions[st.positions.length - 1]; p.cid = id; p.cqty = P.qty; p.cstop = P.stop; p.stop0 = p.stop;
    seen[id] = 1; delete wait[id];
  }
}
// Cierres: las acciones, solo con Wall Street abierto. Si no, queda anotado y se cierra al abrir.
function inHours(p, nowMs) { if (p.asset === "cripto") return true; const n = S.ny(nowMs); return S.isTradingDay(n.date) && n.mins >= 570 && n.mins < S.closeMin(n.date); }
function exit(A, p, nowMs, why) { if (inHours(p, nowMs)) B.closeOne(A.st, p, nowMs, why); else p.exit = p.exit || why; }
// Órdenes propias. Cada id se usa una sola vez; una apertura espera hasta la rueda siguiente y después se descarta.
function orderError(q) {
  if (q.action === "open") {
    if (!/^[A-Za-z0-9.\-]{1,12}$/.test(String(q.symbol || ""))) return "Falta el activo.";
    if (q.asset !== "accion" && q.asset !== "cripto") return "El tipo de activo no es válido.";
    if (q.side !== "long" && q.side !== "short") return "Falta la dirección.";
    if (!(q.stop > 0)) return "Falta el stop.";
    if (q.riesgo != null && !(q.riesgo >= 0.25 && q.riesgo <= 1)) return "El riesgo tiene que ir de 0,25 a 1.";
  } else if (q.action !== "close" && q.action !== "adjust") return "No entiendo la orden.";
  return String(q.why || "").length < 20 ? "Falta el fundamento." : null;
}
async function own(A, orders, nowMs, o) {
  const st = A.st, done = A.done = A.done || [], today = S.ny(nowMs).date, E = B.EXAMS[A.exam];
  st.positions.slice().forEach(function (p) { if (p.exit && inHours(p, nowMs)) B.closeOne(st, p, nowMs, p.exit); });
  A.hold = [];
  for (const q of Array.isArray(orders) ? orders : []) {
    if (!q || !q.id || done.indexOf(q.id) >= 0) continue;
    const at = Date.parse(q.at), end = function (text) { done.push(q.id); if (text) note(A, nowMs, q.symbol || q.position || "Orden", text); };
    if (!(at >= A.created) || at > nowMs + 10 * 60000) { if (!(at > nowMs)) done.push(q.id); continue; }
    const bad = orderError(q); if (bad) { end("Orden rechazada: " + bad); continue; }
    if (q.action !== "open") {
      const p = st.positions.find(function (x) { return x.id === q.position || x.cid === q.position || x.oid === q.position; }) || st.positions.find(function (x) { return x.symbol === q.position; });
      if (!p) { end("Orden rechazada: esa posición no está abierta."); continue; }
      if (q.action === "close") { exit(A, p, nowMs, q.why); end(); continue; }
      const d = p.side === "short" ? -1 : 1, px = p.last || p.entry; let e = null;
      if (q.stop != null) { if (!(q.stop > 0) || (q.stop - p.stop) * d < 0 || (px - q.stop) * d <= 0) e = "Orden rechazada: el stop solo se puede acercar, sin pasar el precio."; else { p.stop = q.stop; p.mine = true; } }
      if (!e && q.target != null) p.target = q.target > 0 ? q.target : null;
      end(e); continue;
    }
    if (B.sessionsSince(S.ny(at).date, today) > 1) { end("La orden venció sin poder abrirse."); continue; }
    if (q.asset !== "cripto" && !B.allowed(nowMs)) { A.hold.push(q.symbol); continue; }
    if (B.touchDay(st, nowMs).braked) { end("El freno del día estaba puesto."); continue; }
    if (st.positions.some(function (p) { return p.symbol === q.symbol; })) { end("Ya había una posición abierta en ese activo."); continue; }
    if (q.asset !== "cripto" && (await (o.near || balances.near)(today)).near[String(q.symbol).toUpperCase()]) { end("Tiene balance hoy o en la próxima rueda, y FTMO no deja abrir así."); continue; }
    let pf; try { pf = await o.perpAny(q.symbol, q.asset); } catch (e) { pf = null; }
    if (!pf || !(pf.price > 0)) { if (nowMs - at > 60 * 60000) end("No tuve precio."); else A.hold.push(q.symbol); continue; }
    const d = q.side === "short" ? -1 : 1, dist = (pf.price - q.stop) * d / pf.price;
    if (!(dist >= 0.005 && dist <= 0.15)) { end("Orden rechazada: el stop queda a " + n1(dist * 100) + "% del precio, del lado equivocado o fuera de 0,5% a 15%."); continue; }
    if (q.target > 0 && (q.target - pf.price) * d <= 0) { end("El precio ya había pasado el objetivo."); continue; }
    const known = B.LIST.indexOf(q.symbol) >= 0 && E.without.indexOf(q.symbol) < 0;
    const ok = open(st, { t: q.symbol, side: q.side, asset: q.asset, stop: dist, part: q.riesgo || 1, max: C.equity(st) * SHARE, why: q.why + (known ? "" : "\nOjo: no confirmé que FTMO tenga este activo.") }, pf, nowMs, STRATS.claude);
    if (!ok) { end("No quedaba lugar en la cuenta: no se apalanca."); continue; }
    const p = st.positions[st.positions.length - 1]; p.oid = q.id; p.target = q.target > 0 ? q.target : null; end();
  }
  if (done.length > 600) done.splice(0, done.length - 600);
}
// Si el examen terminó (aprobado o eliminado), se archiva y arranca otro con una entrada nueva.
function roll(A, nowMs, bag) {
  const st = A.st, won = st.stage === "fondeada";
  if (!won && !st.finished) return false;
  const ph = st.phases.filter(function (p) { return p.kind !== "fondeada"; }), cl = bag;
  A.base += phasesPct(st, B.EXAMS[A.exam].size);
  A.tries.push({ n: A.tries.length + 1, from: st.created, to: nowMs, result: won ? "aprobado" : "eliminada", stages: ph.filter(function (p) { return p.result === "aprobado"; }).length, end: ph[ph.length - 1].end, trades: st.count || 0, wins: st.wins || 0, why: st.breach ? st.breach.text : null });
  A.old = cl.concat(A.old || []).slice(0, SHOW);
  A.fees++; A.st = B.fresh(nowMs, A.exam, true);
  mark(A, nowMs, true);
  return true;
}
// Cambio de reglas de FTMO: la que todavía no operó arranca de nuevo; la que ya operó sigue con la regla nueva.
function renew(A, nowMs) {
  const E = B.EXAMS[A.exam]; if ((A.st.rev || 1) === (E.rev || 1)) return A;
  if (!A.tries.length && !A.st.seq) return fresh(nowMs, A.strat, A.exam);
  A.st = B.renew(A.st, E, nowMs); return A;
}
function sign(A) { const s = A.st, d = Object.keys(s.days); return [A.tries.length, s.events.length, s.positions.length, s.count || 0, s.phases.length, A.decided, d.length, A.queue ? A.queue.date : "", Object.keys(A.wait || {}).join(), (A.notes || []).length ? A.notes[0].at : "", (A.done || []).length, (A.hold || []).join(), A.st.positions.map(function (p) { return p.stop + "/" + p.target + "/" + (p.exit ? 1 : 0); }).join(), A.st.rev].join("|"); }
// closed: lo que se cerró en este paso, para el registro completo. El estado guarda solo las últimas.
function collect(A) {
  const st = A.st, nc = st.newClosed || []; delete st.newClosed;
  const n = A.tries.length + 1;
  nc.forEach(function (c) { c.id = "e" + n + "-" + c.id; c.exam = n; st.count = (st.count || 0) + 1; if (c.pnl > 0) st.wins = (st.wins || 0) + 1; });
  return nc;
}
async function tick(A, o, get) {
  const nowMs = o.nowMs, before = sign(A), errors = [];
  let log = [];
  const settle = function () { const nc = collect(A); log = log.concat(nc); const had = A.st.closed.slice(0, SHOW); return roll(A, nowMs, had); };
  B.touchDay(A.st, nowMs); value(A.st, nowMs, o.maps); B.check(A.st, nowMs);
  if (STRATS[A.strat].follow) { if (!A.st.finished && A.st.stage !== "fondeada") { await follow(A, o.claude, nowMs, o); await own(A, o.orders, nowMs, o); B.check(A.st, nowMs); } settle(); }
  else if (A.queue) {
    const d = await B.due(A.queue, nowMs, o.near);
    if (d) { A.queue = null; if (!B.touchDay(A.st, nowMs).braked) await purchase(A, d.items, nowMs, o.perp); }
  }
  if (!STRATS[A.strat].follow && !settle()) {
    const now = S.ny(nowMs), left = S.isTradingDay(now.date) ? S.closeMin(now.date) - now.mins : -1;
    if (A.decided !== now.date && left <= B.WINDOW && left >= B.LAST) {
      const F = await get(now.date);
      if (F) { A.decided = now.date; await decide(A, F, now.date, nowMs, o.perp); B.check(A.st, nowMs); settle(); }
      else if (left <= B.LAST + 1) { A.decided = now.date; errors.push("sin datos para decidir hoy"); }
    }
  }
  B.noteIdle(A.st, nowMs);
  const day = B.touchDay(A.st, nowMs); day.end = C.equity(A.st); day.pnl = day.end - day.start - day.reset;
  const changed = sign(A) !== before || log.length > 0;
  mark(A, nowMs, !A.hist.length || log.length > 0);
  return { changed: changed, log: log, errors: errors };
}

// ---------- Cada minuto ----------
async function step(o) {
  const errors = [];
  if (!store.enabled() || !o.maps || !o.maps.bingx) return { errors: errors };
  const list = ACCOUNTS;
  const docs = await store.pipeline(list.map(function (x) { return ["GET", keyOf(x[0], x[1])]; }));
  const perps = {}, ops = [];
  const perp = function (t) { return perps[t] = perps[t] || C.perpFor(t, B.CRYPTO[t] ? "cripto" : "accion", o.maps); };
  let data; const get = function (d) { return data = data || gather(d, o.nowMs).catch(function () { return null; }); };
  for (let i = 0; i < list.length; i++) {
    const s = list[i][0], e = list[i][1];
    try {
      const A = renew(store.parse(docs[i]) || fresh(o.nowMs, s, e), o.nowMs), r = await tick(A, { nowMs: o.nowMs, maps: o.maps, perp: perp, claude: o.claude, orders: o.orders, perpAny: function (t, asset) { return C.perpFor(t, asset, o.maps); } }, get);
      r.errors.forEach(function (x) { errors.push(STRATS[s].name + " en " + B.EXAMS[e].name + ": " + x); });
      if (r.log.length) { const h = ["HSET", keyOf(s, e) + ":closed"]; r.log.forEach(function (c) { h.push(c.id, JSON.stringify(c)); }); ops.push(h); }
      if (r.changed || o.nowMs - A.savedAt >= SAVE_EVERY) { A.savedAt = o.nowMs; ops.push(["SET", keyOf(s, e), JSON.stringify(A)]); }
    } catch (x) { errors.push(STRATS[s].name + " en " + B.EXAMS[e].name + ": " + String(x && x.message || x)); }
  }
  if (ops.length) await store.pipeline(ops);
  return { errors: errors };
}

// ---------- Para la página ----------
function view(A, nowMs) {
  const st = A.st, E = B.EXAMS[A.exam], eq = C.equity(st), kind = st.stage, day = st.days[B.dayOf(E, nowMs)];
  const op = function (c) { return { exam: c.exam, symbol: c.symbol, side: c.side, entry: c.entry, exit: c.exit, pnl: c.pnl, openedAt: c.openedAt, closedAt: c.closedAt, reason: c.reason, why: c.whyClose }; };
  return {
    strat: A.strat, name: STRATS[A.strat].name, exam: A.exam, created: A.created, updated: A.savedAt, fees: A.fees, total: r2(total(A)),
    passed: A.tries.filter(function (t) { return t.result === "aprobado"; }).length, lost: A.tries.filter(function (t) { return t.result === "eliminada"; }).length, tries: A.tries.slice(-40),
    trades: A.tries.reduce(function (a, t) { return a + t.trades; }, 0) + (st.count || 0), wins: A.tries.reduce(function (a, t) { return a + t.wins; }, 0) + (st.wins || 0),
    now: { from: st.created, stage: kind, equity: r2(eq), goal: B.goalOf(E, kind), floor: B.floorOf(E), size: E.size, dayPnl: day ? r2(eq - day.start - day.reset) : 0, idle: B.idle(st, nowMs) },
    positions: st.positions.map(function (p) { const px = p.last || p.entry; return { id: p.id, from: p.cid ? "cartera" : p.oid ? "propia" : undefined, target: p.target || undefined, exit: p.exit || undefined, symbol: p.symbol, side: p.side, name: p.name, entry: p.entry, price: px, stop: p.stop, notional: r2(p.qty * px), pnl: r2(p.qty * (px - p.entry) * (p.side === "short" ? -1 : 1) - p.entryFee - (p.funding || 0)), openedAt: p.openedAt, why: p.why }; }),
    wait: Object.keys(A.wait || {}).map(function (k) { return A.wait[k].symbol; }).concat(A.hold || []), notes: A.notes || [],
    queue: A.queue ? A.queue.items.map(function (x) { return x.t; }) : [],
    closed: st.closed.concat(A.old || []).slice(0, SHOW).map(op), hist: A.hist.concat([{ t: A.savedAt || nowMs, v: r2(total(A)) }])
  };
}
async function getView(nowMs, only) {
  if (!store.enabled()) return { ok: false, started: false };
  const list = ACCOUNTS.filter(function (x) { return !only || x[0] === only; }).map(function (x) { return keyOf(x[0], x[1]); });
  const docs = (await store.pipeline(list.map(function (k) { return ["GET", k]; }))).map(store.parse).filter(Boolean);
  return { ok: true, started: docs.length === list.length, risk: { propr: B.EXAMS.propr.risk, ftmo: B.EXAMS.ftmo.risk }, accounts: docs.map(function (A) { return view(A, nowMs); }) };
}

module.exports = { step: step, getView: getView, _test: { STRATS: STRATS, facts: facts, signals: signals, fresh: fresh, tick: tick, decide: decide, value: value, total: total, view: view, roll: roll, renew: renew, follow: follow, own: own, ACCOUNTS: ACCOUNTS } };
