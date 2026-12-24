// Carteras de comparación (dinero ficticio, pedido de Agus del 23/12/2026). Corren al lado de la Cartera de Claude para
// ver si sus decisiones le ganan a una regla simple. Cada una arranca con US$1.000 y se maneja sola con reglas fijas: no
// usan revisiones de Claude ni mandan un aviso por operación (solo un resumen los domingos).
//   - tendencia: largos en acciones fuertes que cierran arriba del máximo de 50 ruedas con volumen. Salida que sube con el precio.
//   - reportes: sigue la dirección de una acción que se movió 6% o más con su balance. Sale a las 15 ruedas o si borra el salto.
//   - control: compra QQQ (Nasdaq 100) una vez y no toca nada.
// NUNCA se copian en BingX: ni _espejo.js ni _real.js leen estas claves; siguen solo a la principal (_demo.js).
// /api/rapid llama a step() cada minuto, al final de todo, para no demorar a la principal ni a sus copias. Las reglas se
// miran una vez por rueda, en la última media hora de Wall Street, con la vela del día casi completa.
// Volumen: se decide con la rueda sin terminar, así que lo operado hasta ahí no se puede comparar con un día completo
// (y en las ruedas cortas menos). Por eso el volumen de cada acción se divide por el de la acción del medio a esa misma
// hora: 1,2 quiere decir 20% más que lo que está haciendo el resto. Cambiado el 24/12/2026, con las dos carteras
// todavía en US$1.000 y sin ninguna operación.
// Las reglas no se retocan a mitad de camino: si se cambia una, hay que arrancar esa cartera de nuevo.
// El archivo empieza con "_" para que no se publique como ruta.

const store = require("./_store");
const demo = require("./_demo");
const S = require("./_signals");
const sectores = require("./_sectores");
const calc = require("./_calc");
const C = demo.core;

const PRE = "radar:cartera:", BASE = "radar:carteras:base";
const START = 1000;
const LIST = [
  { id: "principal", name: "Principal", desc: "La que manejo yo, operación por operación. Es la única que se copia en BingX." },
  { id: "tendencia", name: "Tendencia", desc: "Compra acciones fuertes cuando pasan su máximo de 50 ruedas con volumen, x2, hasta 5 a la vez. La salida va subiendo con el precio." },
  { id: "reportes", name: "Reportes", desc: "Después de un balance que movió la acción 6% o más, sigue esa dirección (largo o corto), x2, hasta 5 a la vez. Sale a las 15 ruedas o si borra el salto." },
  { id: "control", name: "Nasdaq quieto", desc: "Compró el fondo QQQ (las 100 grandes del Nasdaq) el primer día, sin apalancar, y no toca nada. Si las demás no le ganan, operar no está sumando." }
];
const OWN = LIST.slice(1).map(function (x) { return x.id; });
const LEV = 2, SHARE = 0.15, MAX_POS = 5, MAX_SECTOR = 2;
const TREND = { look: 50, vol: 1.2, trail: 3, maxStop: 0.15, perDay: 2, maxDay: 15, cooldown: 10 * 86400000 };
const EARN = { move: 6, vol: 1.5, hold: 15, minStop: 0.05, maxStop: 0.12, perDay: 3, checks: 15 };
const UNIVERSE_MAX = 180, CHUNK = 45, WINDOW = 30, LAST = 2; // minutos antes del cierre: desde y hasta cuándo se decide
const NEED_OPS = 30, NEED_DAYS = 60;                          // antes de esto la comparación no dice nada

function n1(x) { return Math.abs(x).toFixed(1).replace(".", ","); }
function sg(x) { return (x > 0 ? "+" : x < 0 ? "−" : "") + n1(x) + "%"; }
function avg(a) { return a.reduce(function (s, x) { return s + x; }, 0) / a.length; }
function r2(x) { return Math.round(x * 100) / 100; }

async function save(id, st, nowMs) {
  st.savedAt = nowMs;
  const nc = st.newClosed || []; delete st.newClosed;
  const ops = [["SET", PRE + id, JSON.stringify(st)]];
  if (nc.length) { const h = ["HSET", PRE + id + ":closed"]; nc.forEach(function (c) { h.push(c.id, JSON.stringify(c)); }); ops.push(h); }
  await store.pipeline(ops);
}

// ---------- Datos del día de cada acción ----------
// Con la rueda abierta la última vela es la de hoy. Devuelve null si falta historia o la vela de hoy.
function facts(ch, today) {
  const b = [];
  for (let i = 0; i < ch.t.length; i++) if (ch.c[i] > 0 && ch.h[i] > 0 && ch.l[i] > 0) b.push({ d: S.ny(ch.t[i] * 1000).date, c: ch.c[i], h: ch.h[i], l: ch.l[i], v: ch.v[i] || 0 });
  if (b.length < 65 || b[b.length - 1].d !== today) return null;
  const x = b[b.length - 1], p = b.slice(0, -1), y = p[p.length - 1], c = p.map(function (k) { return k.c; });
  const tr = [];
  for (let i = p.length - 14; i < p.length; i++) tr.push(Math.max(p[i].h, p[i - 1].c) - Math.min(p[i].l, p[i - 1].c));
  const vol = avg(p.slice(-20).map(function (k) { return k.v; }));
  return {
    price: x.c, high: x.h, low: x.l, prev: y.c, prevDate: y.d, chg: (x.c / y.c - 1) * 100,
    vol: vol > 0 ? x.v / vol : 0, atr: avg(tr) / x.c, max: Math.max.apply(null, c.slice(-TREND.look)),
    ma50: avg(c.slice(-50)), mom: (x.c / c[c.length - 60] - 1) * 100
  };
}

let scan = null;
// Baja los datos de a tandas, una por minuto. Devuelve true cuando está listo para decidir.
async function gather(maps, now, minsLeft) {
  if (!scan || scan.date !== now.date) {
    const ranked = S.rankUniverse(maps.bingx) || S.stockUniverse(maps.bingx);
    const skip = { "índices": 1, "bonos": 1 };
    const list = ranked.filter(function (t) { return !sectores.isLevered(t) && !skip[sectores.of(t)]; }).slice(0, UNIVERSE_MAX);
    if (list.indexOf("TSM") < 0) list.push("TSM"); // en BingX figura con otro nombre
    scan = { date: now.date, list: ["SPY"].concat(list), i: 0, f: {}, ok: 0 };
  }
  const part = scan.list.slice(scan.i, scan.i + CHUNK);
  let k = 0;
  await Promise.all(Array.from({ length: Math.min(8, part.length) }, async function () {
    while (k < part.length) {
      const t = part[k++];
      try { const f = facts(await S.yahooChart(t === "BRKB" ? "BRK-B" : t, "6mo", "1d"), now.date); scan.ok++; if (f) scan.f[t] = f; } catch (e) { /* sin esa acción por hoy */ }
    }
  }));
  scan.i += part.length;
  return scan.i >= scan.list.length || minsLeft <= LAST + 1;
}
// Pasa el volumen de cada acción a "veces lo que hace la acción del medio a esta hora" (volRaw guarda la cuenta de antes).
function relVolume(F) {
  const v = Object.keys(F).filter(function (t) { return t !== "SPY"; }).map(function (t) { return F[t].vol; }).filter(function (x) { return x > 0; }).sort(function (a, b) { return a - b; });
  const n = v.length, mid = n ? (n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2) : 0, out = {};
  Object.keys(F).forEach(function (t) { out[t] = Object.assign({}, F[t], { volRaw: F[t].vol, vol: mid > 0 ? F[t].vol / mid : 0 }); });
  return { F: out, mid: mid };
}
// Sin SPY o con menos de la mitad de las acciones no se decide nada ese día.
function good() { return !!(scan && scan.f.SPY && scan.ok >= scan.list.length / 2); }

// ---------- Reglas ----------
function trendPicks(F, anyVol) {
  const spy = F.SPY;
  if (!spy || spy.price <= spy.ma50) return [];
  return Object.keys(F).filter(function (t) {
    const f = F[t];
    return t !== "SPY" && f.price >= 5 && f.price > f.max && (anyVol || f.vol >= TREND.vol) && f.mom > spy.mom && f.chg > 0 && f.chg < TREND.maxDay && f.atr * TREND.trail <= TREND.maxStop;
  }).sort(function (a, b) { return F[b].mom - F[a].mom; }).map(function (t) {
    const f = F[t], d = f.atr * TREND.trail;
    return { t: t, side: "long", stop: d, trail: d, tipo: "tendencia",
      why: "Qué vi: pasó su máximo de cierre de 50 ruedas con " + n1(f.vol) + " veces su volumen habitual, descontando cómo viene el resto del mercado a esa hora. En tres meses hizo " + sg(f.mom) + " contra " + sg(spy.mom) + " del S&P 500. Qué me haría salir: que baje " + n1(d * 100) + "% desde su mejor precio (tres días de movimiento normal). Ese nivel sube con el precio y nunca baja." };
  });
}
function earnMoves(F) {
  return Object.keys(F).filter(function (t) {
    const f = F[t], up = f.chg > 0;
    return t !== "SPY" && f.price >= 5 && Math.abs(f.chg) >= EARN.move && f.vol >= EARN.vol && (up ? f.price >= (f.high + f.prev) / 2 : f.price <= (f.low + f.prev) / 2);
  }).sort(function (a, b) { return Math.abs(F[b].chg) - Math.abs(F[a].chg); }).slice(0, EARN.checks).map(function (t) {
    const f = F[t], up = f.chg > 0, d = Math.min(EARN.maxStop, Math.max(EARN.minStop, Math.abs(f.prev / f.price - 1)));
    return { t: t, side: up ? "long" : "short", stop: d, tipo: "balance", prevDate: f.prevDate,
      why: "Qué vi: presentó su balance y la acción hace " + sg(f.chg) + " con " + n1(f.vol) + " veces su volumen habitual (descontando cómo viene el resto del mercado a esa hora), sin devolver más de la mitad del movimiento. Qué me haría salir: que se mueva " + n1(d * 100) + "% en contra, o que pasen " + EARN.hold + " ruedas." };
  });
}
// ¿Presentó resultados (8-K con el punto 2.02) desde el cierre anterior? La hora de la SEC se compara como texto: sea de
// Nueva York o UTC, un balance del cierre anterior o de esta mañana entra igual. Las extranjeras (6-K) quedan afuera.
function has202(j, prevDate) {
  const r = j && j.filings && j.filings.recent;
  return !!r && (r.form || []).some(function (f, i) { return /^8-K/.test(f) && /2\.02/.test(r.items[i] || "") && String(r.acceptanceDateTime[i] || "") >= prevDate + "T15:55"; });
}
async function reported(t, prevDate) {
  const m = (await S.cikMap())[t];
  if (!m) return false;
  const r = await fetch("https://data.sec.gov/submissions/CIK" + m.cik + ".json", { headers: { "User-Agent": S.secUA(), Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("SEC HTTP " + r.status);
  return has202(await r.json(), prevDate);
}

// ---------- Operar ----------
function sectorFull(st, t, side) {
  const s = sectores.of(t);
  return s !== "otros" && st.positions.filter(function (p) { return p.side === side && sectores.of(p.symbol) === s; }).length >= MAX_SECTOR;
}
function openPerp(st, x, pf, nowMs) {
  const usd = Math.min(START * 100, C.equity(st) * SHARE), fee = usd * LEV * C.FEE.futuros;
  if (usd < 10 || usd + fee > st.cash) return false;
  st.cash -= usd + fee;
  const long = x.side === "long", price = pf.price;
  st.positions.push({
    id: S.ny(nowMs).date + "-" + x.t, market: "futuros", side: x.side, symbol: x.t, name: pf.name, asset: "accion", perp: pf.symbol, perpKey: pf.key, lev: LEV,
    qty: usd * LEV / price, entry: price, entryFee: fee, openedAt: nowMs, last: price, lastAt: nowMs, checkAt: nowMs, stop: r2(price * (long ? 1 - x.stop : 1 + x.stop)), target: null,
    why: x.why, horizon: "", sources: [], risk: null, tipo: x.tipo, sector: sectores.of(x.t), margin: usd, margin0: usd, funding: 0, liq: calc.liqPrice(price, LEV, long), trail: x.trail || null, best: price
  });
  return true;
}
async function openPicks(st, picks, max, maps, nowMs, check) {
  let n = 0;
  for (const x of picks) {
    if (n >= max || st.positions.length >= MAX_POS) break;
    if (st.positions.some(function (p) { return p.symbol === x.t; }) || sectorFull(st, x.t, x.side)) continue;
    if (st.closed.some(function (c) { return c.symbol === x.t && nowMs - c.closedAt < TREND.cooldown; })) continue;
    if (check && !(await check(x))) continue;
    let pf;
    try { pf = await C.perpFor(x.t === "BRKB" ? "BRK.B" : x.t, "accion", maps); } catch (e) { continue; }
    if (openPerp(st, x, pf, nowMs)) n++;
  }
  return n;
}
function trailStops(st) {
  st.positions.forEach(function (p) { if (!p.trail) return; p.best = Math.max(p.best || p.entry, p.last); p.stop = Math.max(p.stop || 0, r2(p.best * (1 - p.trail))); });
}
function sessionsSince(fromIso, toIso) {
  let n = 0;
  for (let t = Date.parse(fromIso + "T12:00:00Z") + 86400000; t <= Date.parse(toIso + "T12:00:00Z"); t += 86400000) if (S.isTradingDay(new Date(t).toISOString().slice(0, 10))) n++;
  return n;
}
async function decide(id, st, maps, now, nowMs, errors) {
  // Constancia de cada revisión, para distinguir "no hubo ninguna" de "no pudo revisar".
  const rv = relVolume(scan.f), F = rv.F;
  const rev = st.review = { at: nowMs, stocks: Object.keys(F).length - 1, hits: 0, opened: 0, secErrors: 0, midVol: r2(rv.mid) };
  if (id === "tendencia") {
    trailStops(st);
    const t = trendPicks(F);
    rev.hits = t.length; rev.above = Object.keys(F).filter(function (k) { return k !== "SPY" && F[k].price > F[k].max; }).length;
    rev.noVol = trendPicks(F, true).length - t.length; // cumplían todo lo demás y quedaron afuera solo por el volumen
    rev.market = scan.f.SPY.price > scan.f.SPY.ma50;
    rev.opened = await openPicks(st, t, TREND.perDay, maps, nowMs);
    return;
  }
  st.positions.slice().forEach(function (p) {
    if (sessionsSince(S.ny(p.openedAt).date, now.date) >= EARN.hold) C.closePos(st, p, 1, p.last, nowMs, "orden", "Se cumplieron las " + EARN.hold + " ruedas de plazo.");
  });
  const e = earnMoves(F);
  rev.hits = e.length;
  rev.opened = await openPicks(st, e, EARN.perDay, maps, nowMs, async function (x) {
    try { return await reported(x.t, x.prevDate); } catch (e) { rev.secErrors++; errors.push("reportes, " + x.t + ": " + String(e && e.message || e)); return false; }
  });
}
async function buyControl(st, nowMs) {
  if (st.positions.length || st.closed.length) return;
  const q = await C.spotQuote("QQQ");
  if (!q.live) return;
  const cost = st.cash / (1 + C.FEE.spot), fee = st.cash - cost;
  st.cash = 0;
  st.positions.push({ id: "control-QQQ", market: "spot", side: "long", symbol: "QQQ", name: q.name, asset: "accion", lev: 1, qty: cost / q.price, cost: cost, entry: q.price, entryFee: fee, openedAt: nowMs, last: q.price, lastAt: nowMs, checkAt: nowMs,
    stop: null, target: null, why: "Es la vara para medir a las otras carteras: la misma plata en las 100 empresas grandes del Nasdaq, sin tocarla.", horizon: "Queda quieta", sources: [], tipo: null, sector: "índices" });
}

// ---------- Cada minuto ----------
async function step(opts) {
  const nowMs = opts.nowMs, maps = opts.maps, errors = [], messages = [];
  if (!store.enabled() || !maps || !maps.bingx) return { errors: errors, messages: messages };
  let base = await store.getJSON(BASE);
  if (!base) {
    // Punto de partida común: cuánto valía la principal cuando arrancaron las otras.
    const m = await store.getJSON(demo.KEY), d = demo.arDate(nowMs);
    if (!m) return { errors: errors, messages: messages };
    base = { at: nowMs, date: d, equity: r2(C.equity(m)), dep: (m.days[d] || {}).dep || 0 };
    await store.setJSON(BASE, base);
  }
  const now = S.ny(nowMs), left = S.isTradingDay(now.date) ? S.closeMin(now.date) - now.mins : -1;
  const sts = {};
  for (const id of OWN) sts[id] = (await store.getJSON(PRE + id)) || demo.fresh(nowMs);
  let ready = false;
  if (left <= WINDOW && left >= LAST && ["tendencia", "reportes"].some(function (id) { return sts[id].decided !== now.date; })) {
    try { ready = await gather(maps, now, left); } catch (e) { errors.push(String(e && e.message || e)); }
    if (ready && !good()) { ready = false; if (left <= LAST + 1) errors.push("sin datos suficientes de Yahoo para decidir hoy"); }
  }
  for (const id of OWN) {
    const st = sts[id];
    try {
      C.touchDay(st, nowMs);
      await C.benchPrices(st, nowMs, maps);
      await C.markToMarket(st, nowMs, maps, { messages: [], changed: false });
      if (id === "control") await buyControl(st, nowMs);
      else if (ready && st.decided !== now.date) { st.decided = now.date; await decide(id, st, maps, now, nowMs, errors); }
      const day = C.touchDay(st, nowMs), b = C.benchValues(st);
      day.end = r2(C.equity(st));
      if (b) { day.spy = b.spy; day.btc = b.btc; }
      await save(id, st, nowMs);
    } catch (e) { errors.push(id + ": " + String(e && e.message || e)); }
  }
  // Resumen de los domingos, desde las 20 de Argentina.
  const ap = C.arParts(nowMs);
  if (ap.wd === "Sun" && ap.hour >= 20 && await store.once("radar:carteras:semana:" + demo.arDate(nowMs), 3 * 86400000)) messages.push(weekly(await compare(nowMs)));
  return { errors: errors, messages: messages };
}

// ---------- Comparación ----------
// Rendimiento día por día desde el arranque común, sin contar la plata que entra o sale.
function perf(days, base) {
  let idx = 1, peak = 1, dd = 0;
  const out = [];
  Object.keys(days).sort().forEach(function (d) {
    if (d < base.date) return;
    const x = days[d], first = d === base.date, start = first ? base.equity : x.start, dep = first ? x.dep - base.dep : x.dep, from = start + Math.max(0, dep);
    if (from > 0) idx *= 1 + (x.end - start - dep) / from;
    peak = Math.max(peak, idx); dd = Math.max(dd, 1 - idx / peak);
    out.push({ date: d, pct: r2((idx - 1) * 100) });
  });
  return { days: out, pct: r2((idx - 1) * 100), drawdown: r2(dd * 100) };
}
async function closedOf(key, st) {
  const all = {}, h = await store.hgetall(key).catch(function () { return {}; });
  Object.keys(h || {}).forEach(function (k) { const c = store.parse(h[k]); if (c) all[c.id] = c; });
  (st.closed || []).forEach(function (c) { all[c.id] = c; });
  return Object.keys(all).map(function (k) { return all[k]; }).sort(function (a, b) { return b.closedAt - a.closedAt; });
}
async function compare(nowMs) {
  const base = store.enabled() ? await store.getJSON(BASE) : null;
  if (!base) return { enabled: store.enabled(), started: false };
  const items = [], byDate = {};
  for (const x of LIST) {
    const main = x.id === "principal", st = await store.getJSON(main ? demo.KEY : PRE + x.id);
    if (!st) continue;
    const p = perf(st.days, main ? base : { date: demo.arDate(st.created), equity: START, dep: START });
    const cl = (await closedOf(main ? "radar:demo:closed" : PRE + x.id + ":closed", st)).filter(function (c) { return c.reason !== "reseteo" && c.closedAt >= base.at; });
    p.days.forEach(function (d) { (byDate[d.date] = byDate[d.date] || { date: d.date })[x.id] = d.pct; });
    items.push({ id: x.id, name: x.name, desc: x.desc, equity: r2(C.equity(st)), pct: p.pct, drawdown: p.drawdown, closed: cl.length, wins: cl.filter(function (c) { return c.pnl > 0; }).length, open: st.positions.length });
  }
  return { enabled: true, started: true, since: base.at, daysRun: Math.floor((nowMs - base.at) / 86400000), needOps: NEED_OPS, needDays: NEED_DAYS, items: items, days: Object.keys(byDate).sort().map(function (d) { return byDate[d]; }) };
}
function weekly(v) {
  const L = (v.items || []).slice().sort(function (a, b) { return b.pct - a.pct; }).map(function (x) { return x.name + ": " + sg(x.pct) + " (peor caída " + n1(x.drawdown) + "%" + (x.id === "control" ? "" : ", " + x.closed + " cerradas, " + x.wins + " ganadas") + ")"; });
  return { kind: "carteras", title: "Cómo van desde el " + new Date(v.since).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "numeric", month: "numeric" }), text: L.join("\n") + (v.daysRun < NEED_DAYS ? "\n\nTodavía es pronto para sacar conclusiones: van " + v.daysRun + " de " + NEED_DAYS + " días como mínimo, y hacen falta unas " + NEED_OPS + " operaciones cerradas en cada una." : "") };
}
async function getView(id, nowMs) {
  if (id === "comparar") return compare(nowMs);
  const x = LIST.find(function (k) { return k.id === id; });
  if (!x || OWN.indexOf(id) < 0) return { enabled: true, started: false, error: "no existe esa cartera" };
  if (!store.enabled()) return { enabled: false, started: false };
  const st = await store.getJSON(PRE + id);
  if (!st) return { enabled: true, started: false };
  const v = demo.view(st, nowMs);
  v.closed = await closedOf(PRE + id + ":closed", st);
  const sum = function (k) { return r2(v.closed.reduce(function (a, c) { return a + (c[k] || 0); }, 0)); };
  v.trades = { closed: v.closed.length, wins: v.closed.filter(function (c) { return c.pnl > 0; }).length, losses: v.closed.filter(function (c) { return c.pnl < 0; }).length, realized: sum("pnl"), fees: sum("fees") };
  v.goal = null; v.days.forEach(function (d) { d.goal = null; }); // la meta x3 es solo de la principal
  v.cartera = { id: x.id, name: x.name, desc: x.desc, decided: st.decided || null, review: st.review || null };
  return v;
}

module.exports = { step: step, getView: getView, LIST: LIST, _test: { facts: facts, relVolume: relVolume, decide: decide, setScan: function (x) { scan = x; }, trendPicks: trendPicks, earnMoves: earnMoves, has202: has202, perf: perf, sessionsSince: sessionsSince, trailStops: trailStops, weekly: weekly } };
