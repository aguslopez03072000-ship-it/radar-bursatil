// Dos pruebas con dinero ficticio (US$2.000 cada una) dentro de la pestaña Claude (pedido de Agus del 29/12/2026):
//   - diario: ganar cada día hábil de Wall Street el 1% del valor inicial (US$20). Si un día pierde, al siguiente la meta
//     es ese 1% más lo que falta recuperar. Al llegar, cierra todo y no opera más ese día. Todo se cierra a las 23:50.
//   - mensual: ganar cada mes el 10% del valor inicial (US$200), sin límites de riesgo. Al llegar, cierra todo hasta el mes
//     siguiente. Cada mes arranca de cero: lo que faltó en uno no se suma al otro.
// Claude decide las operaciones en sus revisiones y las deja en demo/retos.json (reglas y formato en demo/RETOS.md). Este
// archivo las ejecuta, corta apenas se llega a la meta y lleva la cuenta de los días y meses cumplidos.
// NO avisa por ningún lado y NO se copia en BingX: nadie más lee estas claves de la memoria.
// /api/rapid llama a step() cada minuto. El archivo empieza con "_" para que no se publique como ruta.

const store = require("./_store");
const demo = require("./_demo");
const S = require("./_signals");
const sectores = require("./_sectores");
const calc = require("./_calc");
const C = demo.core;

const PRE = "radar:reto:", START = 2000, MIN_USD = 10;
const CUT = 23 * 60 + 50;      // hora de Argentina en que se cierra todo (en el diario, cada día; en el mensual, el último)
const FIRST_BEFORE = 12 * 60;  // el diario arranca hoy solo si se creó antes de las 12; si no, el día hábil siguiente
const MAX_WAIT = 4;            // órdenes a un precio esperando a la vez
const SLIP = 0.015;            // si el precio pasó de largo más de 1,5%, la orden a un precio espera que vuelva
const TIPOS = ["balance", "noticia", "tendencia", "rebote", "cobertura"];
const RETOS = {
  diario: { id: "diario", name: "1% diario", goal: START * 0.01, recover: true, maxLev: 50, unit: "día",
    desc: "Tiene que ganar US$20 (el 1% del valor inicial) cada día hábil de Wall Street. Si pierde, al día siguiente tiene que recuperarlo y además hacer lo de ese día. Cuando llega, cierra todo y descansa hasta el día siguiente." },
  mensual: { id: "mensual", name: "10% mensual", goal: START * 0.1, recover: false, maxLev: 50, unit: "mes", from: "2027-01",
    desc: "Tiene que ganar US$200 (el 10% del valor inicial) cada mes, sin límites de riesgo: puede perderlo todo. Cuando llega, cierra todo y descansa hasta el mes siguiente." }
};

function r2(x) { return Math.round(x * 100) / 100; }
function clean(s, max) { return String(s == null ? "" : s).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max || 2000); }
function arMins(ms) { const p = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(ms)).split(":"); return +p[0] * 60 + +p[1]; }
function addDays(iso, n) { return new Date(Date.parse(iso + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10); }

// ---------- Períodos ----------
// El día (AAAA-MM-DD) o el mes (AAAA-MM) al que pertenece un momento; null si ese día se descansa.
function periodAt(R, ms) {
  const d = demo.arDate(ms);
  return R.unit === "mes" ? d.slice(0, 7) : S.isTradingDay(d) ? d : null;
}
// ¿Ya pasó la hora de cierre del período?
function isCut(R, ms) {
  if (arMins(ms) < CUT) return false;
  const d = demo.arDate(ms);
  return R.unit === "día" || addDays(d, 1).slice(0, 7) !== d.slice(0, 7);
}
function fresh(R, nowMs) {
  const st = demo.fresh(nowMs), d = demo.arDate(nowMs);
  if (R.unit === "mes") st.from = d.slice(0, 7) > R.from ? d.slice(0, 7) : R.from;
  else { let k = arMins(nowMs) < FIRST_BEFORE ? d : addDays(d, 1); while (!S.isTradingDay(k)) k = addDays(k, 1); st.from = k; }
  st.cash = START; st.deposits = [{ at: nowMs, date: d, usd: START, note: "capital inicial" }];
  st.days = {}; st.periods = []; st.peak = START; st.waiting = {}; st.queued = [];
  return st;
}
function current(st) { const p = st.periods[st.periods.length - 1]; return p && p.status === "curso" ? p : null; }
// Cuánto quedaría en efectivo si cerrara todo ahora, con las comisiones de salida.
function net(st) {
  return st.cash + st.positions.reduce(function (a, p) {
    const px = p.last || p.entry, long = p.side !== "short";
    return a + Math.max(0, p.margin + p.qty * (px - p.entry) * (long ? 1 : -1)) - p.qty * px * C.FEE.futuros;
  }, 0);
}
function closeAll(st, nowMs, reason, why) {
  st.positions.slice().forEach(function (p) { C.closePos(st, p, 1, p.last || p.entry, nowMs, reason, why); });
  Object.keys(st.waiting).forEach(function (k) { st.done[k] = { at: nowMs, status: "cancelada" }; });
  st.waiting = {}; st.queued = [];
}
function finish(st, P, nowMs, status) {
  P.end = r2(C.equity(st)); P.pnl = r2(P.end - P.start); P.status = status; P.endAt = nowMs;
  st.peak = Math.max(st.peak, P.end);
}
// Cierra el período que terminó y abre el que corresponde.
function roll(R, st, nowMs) {
  const id = periodAt(R, nowMs), P = current(st), cut = isCut(R, nowMs);
  if (P && (P.id !== id || cut)) {
    closeAll(st, nowMs, "orden", "Terminó el " + R.unit + " sin llegar a la meta.");
    finish(st, P, nowMs, r2(C.equity(st) - P.start) >= P.goal ? "cumplida" : "fallada");
    // Si el servidor estuvo caído a la hora de cierre, el resultado queda en el día que corresponde.
    const last = Object.keys(st.days).sort().pop();
    if (last) st.days[last].end = P.end;
  }
  const prev = st.periods[st.periods.length - 1];
  if (!id || cut || id < st.from || (prev && prev.id === id)) return;
  const start = r2(C.equity(st)), owed = R.recover ? r2(Math.max(0, st.peak - start)) : 0;
  st.periods.push({ id: id, start: start, goal: r2(R.goal + owed), owed: owed, status: "curso", at: nowMs });
  if (st.periods.length > 800) st.periods.shift();
}
// Con una sola posición, el objetivo se pone justo donde se llega a la meta con comisiones y financiamiento incluidos:
// así el resultado queda clavado y también vale una mecha. Si Claude puso uno más cerca, manda el suyo.
function aim(st, P) {
  st.positions.forEach(function (p) {
    p.target = p.own || null;
    if (!P || st.positions.length !== 1) return;
    const need = P.start + P.goal, base = st.cash + p.margin, long = p.side !== "short", f = C.FEE.futuros;
    const t = long ? (need - base + p.qty * p.entry) / (p.qty * (1 - f)) : (base + p.qty * p.entry - need) / (p.qty * (1 + f));
    if (!(t > 0)) return;
    if (!p.own || (long ? t < p.own : t > p.own)) p.target = t;
  });
}
function reached(R, st, P, nowMs) {
  if (!P || net(st) < P.start + P.goal - 0.005) return;
  closeAll(st, nowMs, "objetivo", "Llegué a la meta del " + R.unit + ".");
  finish(st, P, nowMs, "cumplida");
}

// ---------- Órdenes ----------
// "accion", "cripto" u "otro" (oro, petróleo, monedas, índices): los dos últimos se buscan por el nombre de su contrato en BingX.
function kind(o) { return o.asset === "cripto" || o.asset === "otro" ? o.asset : "accion"; }
function badOpen(R, o) {
  if (o.side !== "long" && o.side !== "short") return "\"side\" tiene que ser \"long\" o \"short\"";
  const lev = Math.round(+o.lev || 0);
  if (!(lev >= 1 && lev <= R.maxLev)) return "el apalancamiento tiene que ir de 1 a " + R.maxLev;
  if (o.usd !== "todo" && !(+o.usd >= MIN_USD)) return "\"usd\" tiene que ser US$" + MIN_USD + " o más, o \"todo\"";
  if (!/^[A-Za-z0-9.\-^=]{1,30}$/.test(String(o.symbol || ""))) return "falta el símbolo";
  if (!clean(o.why)) return "falta el \"why\"";
  if (o.entry != null && (!(+o.entry > 0) || (o.trigger !== "baja" && o.trigger !== "sube"))) return "una orden a un precio lleva \"entry\" y \"trigger\" (\"baja\" o \"sube\")";
  return null;
}
// Nombre del contrato en BingX para lo que no es una acción: exacto (BTC) o con el formato de los índices, metales y energía.
function contract(o, maps) {
  const s = String(o.symbol).toUpperCase(), all = Object.keys(maps && maps.bingx || {});
  if (kind(o) !== "otro" || !all.length || all.indexOf(s) >= 0) return s;
  const hits = all.filter(function (k) { return k.replace(/^NC[A-Z]{2}/, "").replace(/\d?USD$/, "") === s; });
  if (hits.length === 1) return hits[0];
  const near = all.filter(function (k) { return k.indexOf(s) >= 0; }).slice(0, 8);
  throw new Error("BingX no tiene perpetuo de " + s + (near.length ? " (parecidos: " + near.join(", ") + ")" : ""));
}
async function open(R, st, o, nowMs, maps) {
  let pf;
  try { pf = await C.perpFor(contract(o, maps), kind(o) === "accion" ? "accion" : "cripto", maps); }
  catch (e) { return /no tiene perpetuo/.test(e.message) ? { reject: e.message } : { wait: e.message }; }
  const price = pf.price, long = o.side === "long", d = long ? 1 : -1, lev = Math.round(+o.lev);
  if (o.entry != null) {
    const e = +o.entry, w = st.waiting[o.id];
    if (!w) {
      if (Object.keys(st.waiting).length >= MAX_WAIT) return { reject: "ya hay " + MAX_WAIT + " órdenes esperando un precio" };
      st.waiting[o.id] = { id: o.id, at: nowMs, key: pf.key, symbol: String(o.symbol).toUpperCase(), name: pf.name, asset: kind(o), side: o.side, lev: lev, usd: o.usd === "todo" ? r2(st.cash / (1 + lev * C.FEE.futuros)) : +o.usd, entry: e, trigger: o.trigger, expires: null, stop: +o.stop || null, target: +o.target || null, tipo: o.tipo || null, why: null, text: clean(o.why) };
    }
    st.waiting[o.id].price = price;
    if (o.trigger === "baja" ? price > e : price < e) return { wait: "todavía no llegó al precio" };
    if (Math.abs(price / e - 1) > SLIP) return { wait: "el precio pasó de largo; espero que vuelva cerca" };
  }
  if (+o.stop > 0 && (price - o.stop) * d <= 0) return { reject: "el precio ya está del otro lado del stop" };
  if (+o.target > 0 && (o.target - price) * d <= 0) return { reject: "el precio ya pasó el objetivo" };
  if (!(await C.realOpen(pf.symbol, nowMs))) return { wait: "mercado cerrado en BingX para " + pf.symbol };
  const usd = o.usd === "todo" ? Math.floor(st.cash / (1 + lev * C.FEE.futuros) * 100) / 100 : +o.usd, fee = usd * lev * C.FEE.futuros;
  if (usd < MIN_USD || usd + fee > st.cash + 1e-6) return { reject: "no alcanza el efectivo" };
  st.cash -= usd + fee;
  st.positions.push({
    id: String(o.id), market: "futuros", side: o.side, symbol: String(o.symbol).toUpperCase(), name: pf.name, asset: kind(o), perp: pf.symbol, perpKey: pf.key, lev: lev,
    qty: usd * lev / price, entry: price, entryFee: fee, openedAt: nowMs, last: price, lastAt: nowMs, checkAt: nowMs, stop: +o.stop > 0 ? +o.stop : null, own: +o.target > 0 ? +o.target : null, target: null,
    why: clean(o.why), horizon: "", sources: (Array.isArray(o.sources) ? o.sources : []).filter(function (x) { return x && /^https?:\/\//.test(String(x.url || "")); }).slice(0, 4).map(function (x) { return { name: clean(x.name || x.url, 80), url: String(x.url).slice(0, 300) }; }),
    risk: /^(bajo|medio|alto)$/.test(o.risk) ? o.risk : null, tipo: TIPOS.indexOf(o.tipo) >= 0 ? o.tipo : null, sector: kind(o) !== "accion" ? kind(o) : sectores.of(String(o.symbol).toUpperCase()),
    margin: usd, margin0: usd, funding: 0, liq: calc.liqPrice(price, lev, long)
  });
  return { ok: true };
}
function find(st, o) { const k = String(o.position || o.symbol || "").toUpperCase(); return st.positions.find(function (p) { return p.id.toUpperCase() === k; }) || st.positions.find(function (p) { return p.symbol === k; }); }
async function change(st, o, nowMs) {
  if (o.action === "cancel") {
    if (!st.waiting[o.order]) return { reject: "no hay ninguna orden esperando con ese id" };
    delete st.waiting[o.order]; st.done[o.order] = { at: nowMs, status: "cancelada" };
    return { ok: true };
  }
  const p = find(st, o);
  if (!p) return { reject: "no hay ninguna posición abierta con ese id" };
  if (o.action === "close") {
    if (!(await C.realOpen(p.perp, nowMs))) return { wait: "mercado cerrado en BingX para " + p.perp };
    C.closePos(st, p, Math.max(1, Math.min(100, +o.pct || 100)) / 100, p.last || p.entry, nowMs, "orden", clean(o.why));
    return { ok: true };
  }
  if ("stop" in o) p.stop = +o.stop > 0 ? +o.stop : null;
  if ("target" in o) p.own = +o.target > 0 ? +o.target : null;
  return { ok: true };
}
async function orders(R, st, doc, nowMs, maps) {
  const list = (doc && Array.isArray(doc.orders) ? doc.orders : []).filter(function (o) { return o && o.id && o.reto === R.id; });
  st.queued = [];
  for (const o of list) {
    if (st.done[o.id]) continue;
    const at = Date.parse(o.at || ""), P = current(st), action = o.action || "open";
    // Cada orden vale solo para el día o el mes en que se escribió, y mientras no se haya llegado a la meta.
    if (!P || !(at > 0) || periodAt(R, at) !== P.id) {
      if (!(at > nowMs + 5 * 60000)) { delete st.waiting[o.id]; st.done[o.id] = { at: nowMs, status: "vencida" }; }
      continue;
    }
    let r;
    try {
      const bad = action === "open" ? badOpen(R, o) : ["close", "adjust", "cancel"].indexOf(action) < 0 ? "acción desconocida: " + action : null;
      r = bad ? { reject: bad } : action === "open" ? await open(R, st, o, nowMs, maps) : await change(st, o, nowMs);
    } catch (e) { r = { wait: String(e && e.message || e) }; }
    if (r.wait) { if (st.waiting[o.id]) st.waiting[o.id].why = r.wait; else st.queued.push({ id: o.id, why: r.wait }); continue; }
    delete st.waiting[o.id];
    st.done[o.id] = { at: nowMs, status: r.reject ? "rechazada" : "ok" };
    if (r.reject) { st.rejected.unshift({ id: o.id, at: nowMs, error: r.reject, order: { action: action, symbol: o.symbol || o.position, side: o.side, lev: o.lev, usd: o.usd } }); st.rejected.length = Math.min(st.rejected.length, 20); }
  }
  // Una orden que ya no está en el archivo no puede quedar esperando.
  if (doc && Array.isArray(doc.orders)) Object.keys(st.waiting).forEach(function (k) { if (!list.some(function (o) { return o.id === k; })) delete st.waiting[k]; });
}

// ---------- Cada minuto ----------
async function tick(R, st, nowMs, maps, doc) {
  // Primero los precios: lo que tocó la liquidación, el stop o la meta se cierra antes de mirar la hora.
  aim(st, current(st));
  if (st.positions.length) await C.markToMarket(st, nowMs, maps, { messages: [], changed: false });
  reached(R, st, current(st), nowMs);
  roll(R, st, nowMs);
  const on = periodAt(R, nowMs) && periodAt(R, nowMs) >= st.from;
  if (on) C.touchDay(st, nowMs);
  await orders(R, st, doc, nowMs, maps);
  aim(st, current(st));
  if (on) { const day = C.touchDay(st, nowMs); day.end = r2(C.equity(st)); }
  return st;
}
async function save(R, st, nowMs) {
  st.savedAt = nowMs;
  const nc = st.newClosed || []; delete st.newClosed;
  const ops = [["SET", PRE + R.id, JSON.stringify(st)]];
  if (nc.length) { const h = ["HSET", PRE + R.id + ":closed"]; nc.forEach(function (c) { h.push(c.id, JSON.stringify(c)); }); ops.push(h); }
  await store.pipeline(ops);
}
async function step(opts) {
  const errors = [];
  if (!store.enabled() || !opts.maps || !opts.maps.bingx) return { errors: errors };
  for (const id of Object.keys(RETOS)) {
    const R = RETOS[id];
    try {
      const st = (await store.getJSON(PRE + id)) || fresh(R, opts.nowMs);
      await tick(R, st, opts.nowMs, opts.maps, opts.doc);
      await save(R, st, opts.nowMs);
    } catch (e) { errors.push(R.name + ": " + String(e && e.message || e)); }
  }
  return { errors: errors };
}

// ---------- Para la página y para las revisiones ----------
function summary(R, st, nowMs) {
  const over = st.periods.filter(function (p) { return p.status !== "curso"; }), ok = over.filter(function (p) { return p.status === "cumplida"; }).length;
  let streak = 0;
  for (let i = over.length - 1; i >= 0 && over[i].status === "cumplida"; i--) streak++;
  const P = current(st), id = periodAt(R, nowMs), last = st.periods[st.periods.length - 1], now = P ? P : last && last.id === id ? last : null;
  const state = !st.positions.length && C.equity(st) < MIN_USD ? "sin plata" : P ? "en curso" : now ? now.status : !id || id >= st.from ? "descansa" : "por arrancar";
  return {
    id: R.id, name: R.name, desc: R.desc, unit: R.unit, goal: R.goal, from: st.from, state: state,
    now: now ? Object.assign({}, now, { made: r2(P ? net(st) - P.start : now.pnl) }) : null,
    ok: ok, failed: over.length - ok, streak: streak, owed: R.recover ? r2(Math.max(0, st.peak - C.equity(st))) : 0,
    periods: st.periods.map(function (p) { return { id: p.id, goal: p.goal, owed: p.owed, status: p.status, pnl: p.status === "curso" ? r2(net(st) - p.start) : p.pnl, start: p.start, endAt: p.endAt || null }; })
  };
}
async function getView(id, nowMs) {
  const R = RETOS[id];
  if (!store.enabled()) return { enabled: false, started: false };
  const st = await store.getJSON(PRE + id);
  if (!st) return { enabled: true, started: false };
  const v = demo.view(st, nowMs), all = {}, h = await store.hgetall(PRE + id + ":closed").catch(function () { return {}; });
  Object.keys(h || {}).forEach(function (k) { const c = store.parse(h[k]); if (c) all[c.id] = c; });
  st.closed.forEach(function (c) { all[c.id] = c; });
  v.closed = Object.keys(all).map(function (k) { return all[k]; }).sort(function (a, b) { return b.closedAt - a.closedAt; });
  const sum = function (k) { return r2(v.closed.reduce(function (a, c) { return a + (c[k] || 0); }, 0)); };
  v.trades = { closed: v.closed.length, wins: v.closed.filter(function (c) { return c.pnl > 0; }).length, losses: v.closed.filter(function (c) { return c.pnl < 0; }).length, realized: sum("pnl"), fees: sum("fees") };
  v.goal = null; v.days.forEach(function (d) { d.goal = null; }); // la meta de la principal no corre acá
  v.rules = { maxLev: R.maxLev, feeFuturos: C.FEE.futuros * 100, minUsd: MIN_USD };
  v.reto = summary(R, st, nowMs);
  return v;
}

module.exports = { step: step, getView: getView, RETOS: RETOS, _test: { fresh: fresh, tick: tick, net: net, summary: summary, periodAt: periodAt, isCut: isCut } };
