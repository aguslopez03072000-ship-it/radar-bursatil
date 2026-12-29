// Copia en una cuenta de PRUEBA de FTMO (cTrader) de las operaciones del examen simulado de FTMO (_fondeo.js, id "ftmo").
// Pedido de Agus del 29/12/2026. Va en un solo sentido: lee el examen simulado y opera en cTrader. No cambia el simulado, no lee
// ni toca la Cartera de Claude ni BingX, y no manda nada a Telegram.
//
// Apagada de fábrica: no abre nada hasta que Agus toca "Prender". Al prenderla copia solo lo que se abra desde ese momento.
// Protecciones:
//   - Cada orden se anota ANTES de mandarla y se manda una sola vez. Si no llega la respuesta, se busca en la cuenta; nunca se repite.
//   - Toda posición lleva stop en cTrader. Si no lo tiene, se le pone; si no se puede, se cierra.
//   - Topes: 35% de la cuenta por posición y 95% entre todas (la Swing no apalanca acciones).
//   - Freno: si pierde 3,5% en el día o 8% en total, cierra todo y se apaga (FTMO elimina con 5% y 10%).
//   - Solo toca posiciones que abrió el radar (etiqueta "radar-ftmo").

const store = require("./_store");
const ct = require("./_ctrader");
const fondeo = require("./_fondeo");
const T = ct.T, num = ct.num;

const KEY = "radar:ftmo:copia", LABEL = "radar-ftmo";
const MAX_POS = 0.35, MAX_ALL = 0.95, DAY_LOSS = 0.035, TOTAL_LOSS = 0.08, LATE = 10 * 60000, IDLE = 10 * 60000, LOG = 200, SYMBOLS_TTL = 86400000;
// Cómo se llama cada activo en FTMO. Los fondos se copian con el índice o el metal que siguen.
const NAMES = { SPY: ["US500.cash", "US500"], QQQ: ["US100.cash", "US100"], GLD: ["XAUUSD"], SLV: ["XAGUSD"], BTC: ["BTCUSD"], ETH: ["ETHUSD"], SOL: ["SOLUSD"], GOOGL: ["GOOGL", "GOOG"] };
const OTHER_PRICE = { SPY: 1, QQQ: 1, GLD: 1, SLV: 1 }; // el precio no se compara: es otro instrumento

function blank() { return { on: false, since: null, map: {}, skip: {}, log: [], days: {}, start: null, why: null, symbols: null, last: null }; }
async function load() { return (await store.getJSON(KEY)) || blank(); }
async function save(S) { await store.setJSON(KEY, S); }
function norm(s) { return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); }
function add(S, nowMs, title, text, pnl) { S.log.push({ at: nowMs, title: title, text: text || "", pnl: pnl == null ? null : pnl }); if (S.log.length > LOG) S.log.splice(0, S.log.length - LOG); }
function money(v, digits) { return num(v) / Math.pow(10, digits == null ? 2 : num(digits)); }
function r2(x) { return Math.round(x * 100) / 100; }
function skip(S, p, nowMs, why) { S.skip[p.id] = why; add(S, nowMs, "No copié " + p.symbol, why); }

// ---------- cuentas de una orden (sin red, para poder probarlas) ----------
// p: posición del simulado; price: precio en FTMO; sym: datos del símbolo; equity: valor de la cuenta; used: ya invertido.
function plan(p, price, sym, equity, used, simSize) {
  if (!(price > 0) || !(equity > 0)) return { why: "no tuve precio en FTMO" };
  if (!OTHER_PRICE[p.symbol] && Math.abs(price / p.entry - 1) > 0.03) return { why: "el precio en FTMO es muy distinto (" + price + " contra " + r2(p.entry) + ")" };
  const dist = 1 - p.stop / p.entry; // siempre son compras
  if (!(dist > 0.005 && dist < 0.3)) return { why: "el stop no tiene sentido" };
  const room = equity * MAX_ALL - used;
  const notional = Math.min(p.qty * p.entry * equity / simSize, equity * MAX_POS, room);
  if (!(notional > 0)) return { why: "la cuenta ya está invertida al máximo" };
  const step = num(sym.stepVolume) || 1, min = num(sym.minVolume) || step, max = num(sym.maxVolume) || Infinity;
  const vol = Math.floor(Math.min(notional / price * 100, max) / step) * step;
  if (vol < min) return { why: "el mínimo de FTMO es más grande que esta posición (" + r2(min / 100 * price) + " dólares)" };
  const digits = Math.min(5, sym.digits == null ? 2 : num(sym.digits)), unit = Math.pow(10, 5 - digits);
  return { volume: vol, notional: r2(vol / 100 * price), rel: Math.round(price * dist * 100000 / unit) * unit, stop: Number((price * (1 - dist)).toFixed(digits)) };
}
function dayKey(ms) { return fondeo.dayOf("ftmo", ms); }

// ---------- cTrader ----------
async function symbolsOf(x, S, nowMs) {
  if (S.symbols && nowMs - S.symbols.at < SYMBOLS_TTL && S.symbols.account === x.accountId) return S.symbols.map;
  const list = (await x.req(T.symbols, {}, "lista de activos")).symbol || [], by = {}, map = {};
  list.forEach(function (s) { if (s.enabled !== false) by[norm(s.symbolName)] = { id: num(s.symbolId), name: s.symbolName }; });
  fondeo.assets().forEach(function (t) { const hit = (NAMES[t] || [t]).map(function (n) { return by[norm(n)]; }).find(Boolean); if (hit) map[t] = hit; });
  S.symbols = { at: nowMs, account: x.accountId, map: map, total: list.length };
  return map;
}
async function snapshot(x) {
  const t = (await x.req(T.trader, {}, "saldo")).trader, rec = await x.req(T.reconcile, {}, "posiciones"), pos = rec.position || [];
  const u = pos.length ? await x.req(T.pnl, {}, "resultado de lo abierto") : { positionUnrealizedPnL: [] }, by = {};
  (u.positionUnrealizedPnL || []).forEach(function (k) { by[num(k.positionId)] = money(k.netUnrealizedPnL, u.moneyDigits); });
  const balance = money(t.balance, t.moneyDigits);
  const positions = pos.map(function (p) { const d = p.tradeData || {}; return { id: num(p.positionId), symbolId: num(d.symbolId), volume: num(d.volume), mine: d.label === LABEL, simId: d.label === LABEL ? d.comment || null : null, price: num(p.price), stop: num(p.stopLoss), pnl: by[num(p.positionId)] || 0, at: num(d.openTimestamp) }; });
  return { balance: balance, equity: r2(balance + positions.reduce(function (a, p) { return a + p.pnl; }, 0)), positions: positions };
}
async function priceOf(x, id) {
  const ev = x.event(function (t, p) { return t === T.spot && num(p.symbolId) === id && num(p.ask) > 0; }, 6000, "precio");
  ev.catch(function () {});
  await x.req(T.spots, { symbolId: [id] }, "precio");
  return num((await ev).ask) / 100000;
}
async function closeIt(x, S, id, m, pos, nowMs, why) {
  await x.req(T.close, { positionId: pos.id, volume: pos.volume }, "cierre");
  m.closing = nowMs; m.why = why;
}
// Precio y resultado de una posición que ya no está abierta.
async function exitOf(x, m, nowMs) {
  try {
    const r = await x.req(T.dealsByPos, { positionId: m.posId, fromTimestamp: m.at - 60000, toTimestamp: nowMs + 60000 }, "operaciones");
    const d = (r.deal || []).filter(function (k) { return k.closePositionDetail; }); if (!d.length) return null;
    let pnl = 0; d.forEach(function (k) { const c = k.closePositionDetail, g = c.moneyDigits == null ? k.moneyDigits : c.moneyDigits; pnl += money(c.grossProfit, g) + money(c.swap, g) + money(c.commission, g); });
    return { price: num(d[d.length - 1].executionPrice), pnl: r2(pnl) };
  } catch (e) { return null; }
}

// ---------- cada minuto ----------
async function step(o) {
  const nowMs = o.nowMs;
  if (!store.enabled()) return { errors: [] };
  const c = await ct.conf(); if (!c || !c.access || !c.accountId) return { errors: [] };
  const S0 = await load(), busy = S0.on || Object.keys(S0.map).length > 0;
  if (!busy && S0.last && nowMs - S0.last.at < IDLE) return { errors: [] };
  try { await ct.session(function (x) { return tick(x, nowMs); }); return { errors: [] }; }
  catch (e) { const S = await load(); S.err = { at: nowMs, text: String(e && e.message || e) }; await save(S); return { errors: S.on ? [S.err.text] : [] }; }
}
async function tick(x, nowMs) {
  const S = await load(), sim = await fondeo.peek("ftmo"), open = {};
  ((sim && !sim.finished && sim.positions) || []).forEach(function (p) { open[p.id] = p; });
  const names = await symbolsOf(x, S, nowMs);
  let snap = await snapshot(x);
  const byId = {}, mine = snap.positions.filter(function (p) { return p.mine; });
  mine.forEach(function (p) { byId[p.id] = p; });
  // Órdenes mandadas sin respuesta: si la posición está en la cuenta, se la reconoce por su marca.
  for (const id of Object.keys(S.map)) {
    const m = S.map[id];
    if (!m.posId) {
      const hit = mine.find(function (p) { return p.simId === id; });
      if (hit) { m.posId = hit.id; m.entry = hit.price; m.at = hit.at || m.at; add(S, nowMs, "Abrí " + m.symbol, "Entró a " + hit.price + "."); }
      else if (nowMs - m.at > 3 * 60000) { delete S.map[id]; S.skip[id] = "sin confirmar"; add(S, nowMs, "No se abrió " + m.symbol, "FTMO no confirmó la orden y la posición no está en la cuenta. No la repito."); }
    } else if (!byId[m.posId]) {
      const ex = await exitOf(x, m, nowMs);
      delete S.map[id]; S.skip[id] = "cerrada";
      add(S, nowMs, "Se cerró " + m.symbol, (m.why || (open[id] ? "La cerró FTMO: tocó el stop, o la cerraste a mano." : "Cierre.")) + (ex ? " Salió a " + ex.price + "." : ""), ex && ex.pnl);
    }
  }
  // Límites de la cuenta. El día empieza a la medianoche de Praga, como en FTMO.
  if (S.start == null) S.start = snap.balance;
  const d = dayKey(nowMs); if (S.days[d] == null) { S.days = {}; S.days[d] = snap.balance; }
  const lost = snap.equity <= S.start * (1 - TOTAL_LOSS) ? "perdió 8% en total" : snap.equity <= S.days[d] - S.start * DAY_LOSS ? "perdió 3,5% en el día" : null;
  if (lost && S.on) { S.on = false; S.why = "La cuenta " + lost + ". Cerré todo y apagué la copia antes de llegar al límite de FTMO."; S.flat = true; add(S, nowMs, "Freno", S.why); }
  // Cierres y stops.
  for (const id of Object.keys(S.map)) {
    const m = S.map[id], pos = m.posId && byId[m.posId]; if (!pos) continue;
    const p = open[id];
    if (!p || S.flat) { try { await closeIt(x, S, id, m, pos, nowMs, S.flat ? S.why || "La cerraste desde la página." : "La cerró el examen simulado."); } catch (e) { S.err = { at: nowMs, text: "No pude cerrar " + m.symbol + ": " + e.message }; } continue; }
    if (!(pos.stop > 0)) {
      m.noStop = (m.noStop || 0) + 1;
      try { if (m.noStop > 2) await closeIt(x, S, id, m, pos, nowMs, "FTMO no aceptó el stop, así que la cerré."); else await x.req(T.amend, { positionId: pos.id, stopLoss: m.stop }, "stop"); } catch (e) { S.err = { at: nowMs, text: "Falta el stop de " + m.symbol + ": " + e.message }; }
    } else m.noStop = 0;
  }
  if (S.flat && !Object.keys(S.map).length) S.flat = false;
  await save(S);
  // Aperturas: solo lo que el simulado abrió después de prender la copia.
  if (S.on) for (const id of Object.keys(open)) {
    const p = open[id];
    if (S.map[id] || S.skip[id]) continue;
    if (p.openedAt < S.since) { S.skip[id] = "anterior"; continue; }
    if (!fondeo.allowed(nowMs)) { skip(S, p, nowMs, "FTMO no deja abrir cerca del cierre, así que no la copié"); continue; }
    if (nowMs - p.openedAt > LATE) { skip(S, p, nowMs, "se abrió hace más de 10 minutos y no la perseguí"); continue; }
    const sy = names[p.symbol]; if (!sy) { skip(S, p, nowMs, "FTMO no tiene ese activo"); continue; }
    let q, sent = false;
    try {
      const sym = ((await x.req(T.symbolById, { symbolId: [sy.id] }, "activo")).symbol || [])[0];
      if (!sym || !(sym.tradingMode == null || ct.is(sym.tradingMode, "ENABLED", 0))) { skip(S, p, nowMs, "FTMO no deja operar ese activo ahora"); continue; }
      const used = Object.keys(S.map).reduce(function (a, k) { return a + (S.map[k].notional || 0); }, 0);
      q = plan(p, await priceOf(x, sy.id), sym, snap.equity, used, fondeo.sizeOf("ftmo"));
      if (q.why) { skip(S, p, nowMs, q.why); continue; }
      S.map[id] = { symbol: p.symbol, name: sy.name, at: nowMs, notional: q.notional, stop: q.stop, volume: q.volume };
      await save(S); sent = true; // anotada antes de mandarla
      await x.req(T.order, { symbolId: sy.id, orderType: 1, tradeSide: 1, volume: q.volume, relativeStopLoss: q.rel, label: LABEL, comment: id, clientOrderId: id }, "orden");
    } catch (e) {
      if (sent && !e.code) { S.err = { at: nowMs, text: "Orden de " + p.symbol + " sin respuesta: la busco en la próxima revisión" }; break; } // pudo haberse ejecutado
      if (sent) delete S.map[id];
      if (sent || !e.timeout) skip(S, p, nowMs, String(e.message)); // un corte antes de mandarla se reintenta al minuto siguiente
    }
  }
  snap = await snapshot(x).catch(function () { return snap; });
  const back = {}; Object.keys(names).forEach(function (t) { back[names[t].id] = names[t].name; });
  S.last = { at: nowMs, balance: snap.balance, equity: snap.equity, positions: snap.positions.map(function (p) { return { name: back[p.symbolId] || "Otro activo", mine: p.mine, price: p.price, stop: p.stop, pnl: r2(p.pnl), units: p.volume / 100 }; }) };
  if (S.err && nowMs - S.err.at > 0) S.err = null;
  const keep = Object.keys(S.skip); if (keep.length > 400) keep.slice(0, 200).forEach(function (k) { if (!open[k]) delete S.skip[k]; });
  await save(S);
}

// ---------- controles de la página ----------
// Pasan por la misma fila que la revisión de cada minuto, para que ninguna pise el cambio de la otra.
let gate = Promise.resolve();
function locked(fn) { const p = gate.then(fn); gate = p.catch(function () {}); return p; }
async function edit(fn) { const S = await load(); fn(S); await save(S); }
async function turn(on, nowMs) {
  const c = await ct.conf(); if (on && !(c && c.accountId)) throw new Error("Primero elegí la cuenta de cTrader.");
  return locked(function () { return edit(function (S) {
    if (on && S.flat) throw new Error("Todavía estoy cerrando lo que había abierto. Probá en un minuto.");
    S.on = !!on; if (on) { S.since = nowMs; S.why = null; }
    add(S, nowMs, on ? "Copia prendida" : "Copia apagada", on ? "Desde ahora copio lo que abra el examen simulado." : "No abro nada más. Lo abierto sigue con su stop y se cierra cuando lo cierre el simulado.");
  }); });
}
function flatten(nowMs) {
  return locked(async function () {
    await edit(function (S) { S.on = false; S.flat = Object.keys(S.map).length > 0; S.why = "La cerraste desde la página."; add(S, nowMs, "Cerrar todo", "Lo pediste desde la página. La copia quedó apagada."); });
    return step({ nowMs: nowMs });
  });
}
// Al cambiar de cuenta se empieza de cero (el historial queda).
function reset() { return locked(function () { return edit(function (S) { if (Object.keys(S.map).length) throw new Error("Primero cerrá lo que está abierto."); const log = S.log; Object.keys(S).forEach(function (k) { delete S[k]; }); Object.assign(S, blank(), { log: log }); }); }); }
async function view() {
  const S = await load(), i = await ct.info(), all = fondeo.assets();
  return { conn: i, on: S.on, since: S.since, why: S.why, closing: !!S.flat, last: S.last, err: S.err || null, open: Object.keys(S.map).length, log: S.log.slice(-60).reverse(), symbols: S.symbols ? { have: all.filter(function (t) { return S.symbols.map[t]; }), miss: all.filter(function (t) { return !S.symbols.map[t]; }), total: S.symbols.total } : null };
}
module.exports = { step: function (o) { return locked(function () { return step(o); }); }, turn: turn, flatten: flatten, reset: reset, view: view, _test: { plan: plan, tick: tick, KEY: KEY } };
