// Cartera de prueba de Claude (dinero ficticio). Claude decide las operaciones en sus revisiones programadas y las
// escribe en demo/orders.json (en el repositorio). /api/rapid, cada minuto, las ejecuta al precio del momento,
// valúa la cartera, liquida las posiciones apalancadas que llegan a su precio de liquidación, cierra las que tocan
// su stop o su objetivo, anota cuánto vale la cartera cada día y avisa todo por Telegram.
// Solo Agus pone plata (/demo depositar, /demo reset desde el bot): llega por una cola en la memoria fija.
//
// Reglas del juego:
//   - Spot: compra de cualquier acción, fondo o cripto con precio en dólares de Yahoo, sin apalancamiento.
//     Las acciones se compran y venden solo con el mercado abierto; las cripto (BTC-USD...) siempre.
//   - Futuros: perpetuos de BingX (acciones NCSK... o cripto), largo o corto, apalancamiento de 1 a 5,
//     margen aislado (se pierde como máximo el margen de esa posición). Liquidación como en BingX (0,4% de
//     mantenimiento). Se revisa con el último precio cada minuto (no con las mechas).
//   - Comisión: 0,05% por lado en futuros y 0,1% por lado en spot. El financiamiento de los perpetuos no se cuenta.
// El archivo empieza con "_" para que Vercel no lo publique como ruta.

const store = require("./_store");
const calc = require("./_calc");

const KEY = "radar:demo", INBOX = "radar:demo:inbox", CLOSED = "radar:demo:closed";
const START_USD = 1000;
const MAX_LEV = 5;
const FEE = { futuros: 0.0005, spot: 0.001 };
const MIN_USD = 10;
const ORDER_MAX_AGE = 4 * 86400000;       // una orden que no se pudo ejecutar en 4 días se rechaza
const SPOT_REFRESH = 5 * 60000;           // precios de spot cada 5 minutos
const SAVE_EVERY = 5 * 60000;
const KEEP_CLOSED = 50;          // las últimas en el estado; el registro completo va aparte, en radar:demo:closed

function sg() { return require("./_signals"); }
function fut() { return require("./_futures"); }
function arDate(ms) { return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms)); }
function r2(x) { return Math.round(x * 100) / 100; }
function r6(x) { return Math.round(x * 1e6) / 1e6; }
function n2(x, d) { return Number(x).toLocaleString("es-AR", { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d }); }
function usd(x) { return (x < 0 ? "−" : "") + "US$" + n2(Math.abs(x)); }
function px(x) { return "US$" + (x >= 1 ? n2(x) : Number(x).toPrecision(4).replace(".", ",")); }
function sgnUsd(x) { return (x > 0 ? "+" : "") + usd(x); }
function pct(x) { return (x > 0 ? "+" : x < 0 ? "−" : "") + n2(Math.abs(x), 1) + "%"; }
function clean(s, max) { return String(s == null ? "" : s).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max || 2000); }
// Fuentes que respaldan la decisión: hasta 4, con nombre y dirección.
function cleanSources(list) {
  return (Array.isArray(list) ? list : []).map(function (x) { return x && /^https?:\/\//.test(String(x.url || "")) ? { name: clean(x.name || x.url, 80), url: String(x.url).slice(0, 300) } : null; }).filter(Boolean).slice(0, 4);
}
function sourcesText(src) { return src && src.length ? "Fuentes: " + src.map(function (x) { return x.name + " (" + x.url + ")"; }).join("; ") : ""; }

function fresh(nowMs) {
  const d = arDate(nowMs);
  return {
    v: 1, created: nowMs, cash: START_USD, positions: [], closed: [], done: {}, rejected: [],
    deposits: [{ at: nowMs, date: d, usd: START_USD, note: "capital inicial" }],
    days: { [d]: { start: 0, end: START_USD, dep: START_USD } }, seq: 0, savedAt: 0, broke: false
  };
}
async function load(nowMs) {
  let st = null;
  try { st = await store.getJSON(KEY); } catch (e) { throw new Error("no pude leer la cartera: " + (e && e.message || e)); }
  return st || fresh(nowMs);
}
// El registro completo de operaciones cerradas se guarda aparte (una entrada por operación) para que el estado
// de la cartera no crezca: así no se pierde ninguna.
async function save(st, nowMs) {
  st.savedAt = nowMs;
  const fresh = st.newClosed || [];
  delete st.newClosed;
  const ops = [["SET", KEY, JSON.stringify(st)]];
  if (fresh.length) { const h = ["HSET", CLOSED]; fresh.forEach(function (c) { h.push(c.id, JSON.stringify(c)); }); ops.push(h); }
  await store.pipeline(ops);
}

// ---------- Precios ----------
// Spot: Yahoo. "live" si el último precio es de hace 20 minutos o menos (mercado abierto); las cripto siempre.
async function spotQuote(sym) {
  const c = await sg().yahooChart(sym, "1d", "5m");
  const m = c.meta || {};
  let price = m.regularMarketPrice;
  if (!(price > 0)) for (let i = c.c.length - 1; i >= 0; i--) if (c.c[i] > 0) { price = c.c[i]; break; }
  if (!(price > 0)) throw new Error("Yahoo no tiene precio de " + sym);
  const t = (m.regularMarketTime || 0) * 1000;
  const crypto = /-USD$/i.test(sym) || m.instrumentType === "CRYPTOCURRENCY";
  return { price: price, at: t || Date.now(), live: crypto || (t && Date.now() - t < 20 * 60000), currency: (m.currency || "USD").toUpperCase(), name: m.shortName || m.longName || sym };
}
// Futuros: el perpetuo de BingX. Acción: contrato NCSK<TICKER>2USD (o el que coincida con el precio de Yahoo).
// Cripto: el contrato <SIGLA>-USDT.
async function perpFor(sym, asset, maps) {
  const map = maps && maps.bingx;
  if (!map) throw new Error("BingX no respondió");
  const S = String(sym).toUpperCase().replace(/-USDT?$/, "");
  if (asset === "cripto") {
    const hit = map[S];
    if (!hit) throw new Error("BingX no tiene perpetuo de " + S);
    return { key: S, symbol: hit.symbol, price: hit.price, name: S };
  }
  let hit = sg().directPerp(map, S), name = S;
  if (!hit) {
    const q = await spotQuote(S.replace(".", "-")).catch(function () { return null; });
    if (q) { name = q.name; hit = fut().match(map, S, q.price); }
  }
  if (!hit) throw new Error("BingX no tiene perpetuo de " + S);
  const key = Object.keys(map).find(function (k) { return map[k] === hit; });
  return { key: key, symbol: hit.symbol, price: hit.price, name: name };
}

// ---------- Cuentas de una posición ----------
function dirOf(p) { return p.side === "short" ? -1 : 1; }
function upnl(p, price) {
  if (p.market === "spot") return p.qty * price - p.cost;
  return p.qty * (price - p.entry) * dirOf(p);
}
function posValue(p, price) {
  if (p.market === "spot") return p.qty * price;
  return Math.max(0, p.margin + upnl(p, price));
}
function invested(p) { return p.market === "spot" ? p.cost : p.margin; }
function equity(st) {
  return st.cash + st.positions.reduce(function (a, p) { return a + posValue(p, p.last || p.entry); }, 0);
}
function label(p) {
  if (p.market === "spot") return p.symbol + " (spot)";
  return (p.side === "short" ? "corto" : "largo") + " x" + p.lev + " en " + p.symbol + " (futuros)";
}

// ---------- Días ----------
function touchDay(st, nowMs) {
  const d = arDate(nowMs);
  if (!st.days[d]) {
    const prev = Object.keys(st.days).sort().filter(function (k) { return k < d; }).pop();
    st.days[d] = { start: prev ? st.days[prev].end : equity(st), end: equity(st), dep: 0 };
    // Se guardan 400 días como mucho.
    const keys = Object.keys(st.days).sort();
    while (keys.length > 400) delete st.days[keys.shift()];
  }
  return st.days[d];
}

// ---------- Cerrar ----------
function closePos(st, p, frac, price, nowMs, reason, why) {
  frac = Math.max(0, Math.min(1, frac));
  const qty = p.qty * frac;
  let back, fee, gross;
  if (p.market === "spot") {
    const proceeds = qty * price;
    fee = proceeds * FEE.spot;
    gross = proceeds - p.cost * frac;
    back = proceeds - fee;
  } else if (reason === "liquidación") {
    fee = 0; gross = -p.margin * frac; back = 0;
  } else {
    gross = qty * (price - p.entry) * dirOf(p);
    fee = qty * price * FEE.futuros;
    back = Math.max(0, p.margin * frac + gross) - fee;
  }
  const entryFee = p.entryFee * frac;
  const inv = invested(p) * frac;
  const pnl = gross - fee - entryFee;
  st.cash += back;
  const rec = {
    id: p.id + (frac < 1 ? "#" + (st.seq = (st.seq || 0) + 1) : ""), posId: p.id, market: p.market, side: p.side, symbol: p.symbol, name: p.name, asset: p.asset, perp: p.perp || null,
    lev: p.lev, qty: r6(qty), entry: p.entry, exit: price, invested: r2(inv), fees: r2(fee + entryFee), pnl: r2(pnl), pnlPct: inv ? r2(pnl / inv * 100) : 0,
    openedAt: p.openedAt, closedAt: nowMs, risk: p.risk || null, reason: reason, why: p.why, whyClose: why || "", partial: frac < 1, sources: p.sources || []
  };
  st.closed.unshift(rec);
  (st.newClosed = st.newClosed || []).push(rec);
  if (st.closed.length > KEEP_CLOSED) st.closed.length = KEEP_CLOSED;
  if (frac >= 0.999) st.positions = st.positions.filter(function (x) { return x !== p; });
  else {
    p.qty *= 1 - frac; p.entryFee *= 1 - frac;
    if (p.market === "spot") p.cost *= 1 - frac; else p.margin *= 1 - frac;
  }
  return rec;
}

function closeText(rec, st) {
  const what = rec.market === "spot" ? "Vendí " + (rec.partial ? "parte de " : "") + rec.symbol + " (spot)" : "Cerré " + (rec.partial ? "parte del " : "el ") + (rec.side === "short" ? "corto" : "largo") + " x" + rec.lev + " en " + rec.symbol;
  const title = (rec.reason === "liquidación" ? "💥 Me liquidaron: " : rec.reason === "stop" ? "🛑 Stop: " : rec.reason === "objetivo" ? "🎯 Objetivo: " : "") + what + " " + sgnUsd(rec.pnl);
  const lines = [];
  if (rec.reason === "liquidación") lines.push("El precio llegó a " + px(rec.exit) + ", mi precio de liquidación. Perdí el margen de esa posición: " + usd(rec.invested) + ".");
  else lines.push("Entré a " + px(rec.entry) + " y salí a " + px(rec.exit) + ". Resultado: " + sgnUsd(rec.pnl) + " (" + pct(rec.pnlPct) + " sobre " + usd(rec.invested) + (rec.market === "spot" ? " invertidos" : " de margen") + "), comisiones incluidas.");
  if (rec.reason === "stop") lines.push("Tocó el stop que había puesto.");
  if (rec.reason === "objetivo") lines.push("Llegó al objetivo que había puesto.");
  if (rec.whyClose) lines.push("Por qué lo hice: " + rec.whyClose);
  if (rec.sourcesClose && rec.sourcesClose.length) lines.push(sourcesText(rec.sourcesClose));
  if (rec.reason !== "orden" && rec.why) lines.push("Por qué había entrado: " + rec.why);
  lines.push("Efectivo: " + usd(st.cash) + ". La cartera vale " + usd(equity(st)) + ".");
  return { kind: "demo", title: title, text: lines.join("\n\n") };
}

// ---------- Órdenes ----------
function validOpen(o) {
  const market = o.market === "spot" ? "spot" : o.market === "futuros" ? "futuros" : null;
  if (!market) return "market tiene que ser \"spot\" o \"futuros\"";
  const side = o.side === "short" ? "short" : "long";
  if (market === "spot" && side === "short") return "en spot solo se puede comprar (largo)";
  const lev = market === "spot" ? 1 : Math.round(+o.lev || 1);
  if (lev < 1 || lev > MAX_LEV) return "el apalancamiento tiene que ir de 1 a " + MAX_LEV;
  if (!(+o.usd >= MIN_USD)) return "el monto mínimo es US$" + MIN_USD;
  if (!/^[A-Za-z0-9.\-^=]{1,15}$/.test(String(o.symbol || ""))) return "falta el símbolo";
  return null;
}

async function execOpen(st, o, nowMs, maps) {
  const err = validOpen(o);
  if (err) return { reject: err };
  const market = o.market, side = market === "spot" ? "long" : (o.side === "short" ? "short" : "long");
  const lev = market === "spot" ? 1 : Math.round(+o.lev || 1);
  const asset = o.asset === "cripto" ? "cripto" : "accion";
  const sym = String(o.symbol).toUpperCase();
  let price, name, perp = null, perpKey = null;
  if (market === "spot") {
    let q;
    try { q = await spotQuote(sym); } catch (e) { return { wait: "sin precio de " + sym }; }
    if (q.currency !== "USD") return { reject: sym + " cotiza en " + q.currency + "; solo opero activos en dólares" };
    if (!q.live) return { wait: "mercado cerrado" };
    price = q.price; name = q.name;
  } else {
    let pf;
    try { pf = await perpFor(sym, asset, maps); } catch (e) { return /no tiene perpetuo/.test(e.message) ? { reject: e.message } : { wait: e.message }; }
    price = pf.price; name = pf.name; perp = pf.symbol; perpKey = pf.key;
  }
  const amount = +o.usd;
  const notional = amount * lev;
  const fee = notional * FEE[market];
  if (amount + fee > st.cash + 1e-6) return { reject: "no me alcanza el efectivo: quería usar " + usd(amount + fee) + " y tengo " + usd(st.cash) };
  st.cash -= amount + fee;
  const p = {
    id: String(o.id), market: market, side: side, symbol: sym, name: name, asset: asset, perp: perp, perpKey: perpKey, lev: lev,
    qty: notional / price, entry: price, entryFee: fee, openedAt: nowMs, last: price, lastAt: nowMs,
    stop: +o.stop > 0 ? +o.stop : null, target: +o.target > 0 ? +o.target : null, why: clean(o.why), horizon: clean(o.horizon, 60), sources: cleanSources(o.sources), risk: /^(bajo|medio|alto)$/.test(o.risk) ? o.risk : null
  };
  if (market === "spot") p.cost = amount; else { p.margin = amount; p.liq = calc.liqPrice(price, lev, side === "long"); }
  st.positions.push(p);
  const lines = [];
  if (market === "spot") lines.push("Compré " + n2(p.qty, p.qty < 10 ? 4 : 2) + " de " + sym + (name && name !== sym ? " (" + name + ")" : "") + " a " + px(price) + ": invertí " + usd(amount) + ".");
  else lines.push("Abrí un " + (side === "short" ? "corto" : "largo") + " x" + lev + " en el perpetuo " + perp + " de BingX a " + px(price) + ". Margen " + usd(amount) + " → posición de " + usd(notional) + ". Margen aislado; liquidación en " + px(p.liq) + " (" + n2(Math.abs(p.liq / price - 1) * 100, 1) + "% en contra).");
  if (p.stop || p.target) lines.push((p.stop ? "Stop: " + px(p.stop) + ". " : "Sin stop. ") + (p.target ? "Objetivo: " + px(p.target) + "." : "Sin objetivo."));
  if (p.risk) lines.push("Riesgo: " + p.risk + (p.risk === "alto" && p.market === "futuros" && !p.stop ? " (sin stop: si va mal, se puede perder el margen entero, " + usd(amount) + ")" : "") + ".");
  if (p.horizon) lines.push("Plazo pensado: " + p.horizon + ".");
  if (p.why) lines.push("Por qué lo hice: " + p.why);
  if (p.sources.length) lines.push(sourcesText(p.sources));
  lines.push("Efectivo que me queda: " + usd(st.cash) + ". La cartera vale " + usd(equity(st)) + ".");
  const title = market === "spot" ? "Compré " + sym + " (spot)" : "Abrí un " + (side === "short" ? "corto" : "largo") + " x" + lev + " en " + sym;
  return { message: { kind: "demo", title: title, text: lines.join("\n\n") } };
}

function findPos(st, o) {
  const ref = String(o.position || o.symbol || "").toUpperCase();
  return st.positions.find(function (p) { return p.id.toUpperCase() === ref; }) ||
    st.positions.find(function (p) { return p.symbol === ref && (!o.market || p.market === o.market) && (!o.side || p.side === o.side); });
}

async function execClose(st, o, nowMs, maps) {
  const p = findPos(st, o);
  if (!p) return { reject: "no tengo esa posición abierta (" + (o.position || o.symbol || "?") + ")" };
  const frac = Math.max(1, Math.min(100, +o.pct || 100)) / 100;
  let price;
  if (p.market === "spot") {
    let q;
    try { q = await spotQuote(p.symbol); } catch (e) { return { wait: "sin precio de " + p.symbol }; }
    if (!q.live) return { wait: "mercado cerrado" };
    price = q.price;
  } else {
    const m = maps && maps.bingx && maps.bingx[p.perpKey];
    if (!m) return { wait: "BingX no respondió" };
    price = m.price;
  }
  p.last = price; p.lastAt = nowMs;
  const rec = closePos(st, p, frac, price, nowMs, "orden", clean(o.why));
  rec.sourcesClose = cleanSources(o.sources);
  return { message: closeText(rec, st) };
}

function execAdjust(st, o) {
  const p = findPos(st, o);
  if (!p) return { reject: "no tengo esa posición abierta (" + (o.position || o.symbol || "?") + ")" };
  if ("stop" in o) p.stop = +o.stop > 0 ? +o.stop : null;
  if ("target" in o) p.target = +o.target > 0 ? +o.target : null;
  return { message: { kind: "demo", title: "Ajusté " + label(p), text: (p.stop ? "Stop: " + px(p.stop) + ". " : "Sin stop. ") + (p.target ? "Objetivo: " + px(p.target) + "." : "Sin objetivo.") + (o.why ? "\n\nPor qué lo hice: " + clean(o.why) : "") + (cleanSources(o.sources).length ? "\n\n" + sourcesText(cleanSources(o.sources)) : "") } };
}

async function processOrders(st, doc, nowMs, maps, out) {
  const list = (doc && Array.isArray(doc.orders)) ? doc.orders : [];
  for (const o of list) {
    if (!o || !o.id || st.done[o.id]) continue;
    const at = Date.parse(o.at || "") || nowMs;
    // Órdenes escritas antes de que exista esta cartera (por ejemplo, de una cartera reseteada) no se ejecutan.
    if (at < (st.created || 0) - 10 * 60000) { st.done[o.id] = { at: nowMs, status: "vieja" }; out.changed = true; continue; }
    const action = o.action || "open";
    let r;
    try {
      r = action === "open" ? await execOpen(st, o, nowMs, maps) : action === "close" ? await execClose(st, o, nowMs, maps) : action === "adjust" ? execAdjust(st, o) : { reject: "acción desconocida: " + action };
    } catch (e) { r = { wait: String(e && e.message || e) }; }
    if (r.wait) {
      if (nowMs - at > ORDER_MAX_AGE) r = { reject: "no se pudo ejecutar en 4 días (" + r.wait + ")" };
      else { out.pending.push({ id: o.id, why: r.wait }); continue; }
    }
    out.changed = true;
    if (r.reject) {
      st.done[o.id] = { at: nowMs, status: "rechazada", error: r.reject };
      st.rejected.unshift({ id: o.id, at: nowMs, error: r.reject, order: { action: action, symbol: o.symbol || o.position, market: o.market, side: o.side, lev: o.lev, usd: o.usd } });
      st.rejected.length = Math.min(st.rejected.length, 20);
      out.messages.push({ kind: "demo", title: "Orden rechazada (" + (o.symbol || o.position || o.id) + ")", text: "No la pude ejecutar: " + r.reject + "." });
      continue;
    }
    st.done[o.id] = { at: nowMs, status: "ok" };
    if (r.message) out.messages.push(r.message);
  }
  // done no crece para siempre: se olvidan las de más de 60 días (las órdenes viejas tampoco se ejecutan).
  Object.keys(st.done).forEach(function (k) { if (nowMs - st.done[k].at > 60 * 86400000 && !list.some(function (o) { return o && o.id === k; })) delete st.done[k]; });
}

// ---------- Plata que pone Agus (desde el bot) ----------
async function drainInbox(st, nowMs, out) {
  let items = [];
  try {
    const r = await store.pipeline([["LRANGE", INBOX, "0", "-1"], ["DEL", INBOX]]);
    items = ((r && r[0]) || []).map(store.parse).filter(Boolean).reverse();
  } catch (e) { return; }
  for (const it of items) {
    const before = equity(st);
    const day = touchDay(st, nowMs);
    if (it.type === "dep" && it.usd > 0) {
      st.cash += it.usd; day.dep += it.usd;
      st.deposits.push({ at: it.at || nowMs, date: arDate(nowMs), usd: it.usd, note: "depósito de Agus" });
      st.broke = false;
      out.messages.push({ kind: "demo", title: "Agus me depositó " + usd(it.usd), text: "Efectivo: " + usd(st.cash) + ". La cartera vale " + usd(equity(st)) + "." });
    } else if (it.type === "reset" && it.usd > 0) {
      // Se cierra todo al último precio conocido y la cartera queda con el monto que decidió Agus.
      st.positions.slice().forEach(function (p) { closePos(st, p, 1, p.last || p.entry, nowMs, "reseteo", "Agus reseteó la cartera"); });
      const diff = it.usd - st.cash;
      st.cash = it.usd; day.dep += diff;
      st.deposits.push({ at: it.at || nowMs, date: arDate(nowMs), usd: r2(diff), note: "reseteo a " + usd(it.usd) + " (antes valía " + usd(before) + ")" });
      st.resets = (st.resets || []).concat([{ at: nowMs, usd: it.usd, before: r2(before) }]);
      st.broke = false;
      out.messages.push({ kind: "demo", title: "Agus reseteó mi cartera a " + usd(it.usd), text: "Antes valía " + usd(before) + ". Cerré todo lo que tenía abierto y arranco de nuevo con " + usd(it.usd) + ". Voy a tener en cuenta lo que salió mal." });
    }
    out.changed = true;
  }
}

// ---------- Valuación, liquidación, stop y objetivo ----------
async function markToMarket(st, nowMs, maps, out) {
  const spotSyms = {};
  for (const p of st.positions) {
    if (p.market === "futuros") {
      const m = maps && maps.bingx && maps.bingx[p.perpKey];
      if (m) { p.last = m.price; p.lastAt = nowMs; }
    } else if (!p.lastAt || nowMs - p.lastAt >= SPOT_REFRESH - 20000) spotSyms[p.symbol] = true;
  }
  const quotes = {};
  await Promise.all(Object.keys(spotSyms).map(async function (s) { try { quotes[s] = await spotQuote(s); } catch (e) { /* queda el último precio */ } }));
  for (const p of st.positions.slice()) {
    if (p.market === "spot" && quotes[p.symbol]) { p.last = quotes[p.symbol].price; p.lastAt = nowMs; p.live = quotes[p.symbol].live; }
    const price = p.last;
    if (!(price > 0)) continue;
    const long = p.side !== "short";
    let reason = null;
    if (p.market === "futuros" && (long ? price <= p.liq : price >= p.liq)) reason = "liquidación";
    else if (p.market === "spot" && !p.live) continue; // con el mercado cerrado, el stop y el objetivo esperan
    else if (p.stop && (long ? price <= p.stop : price >= p.stop)) reason = "stop";
    else if (p.target && (long ? price >= p.target : price <= p.target)) reason = "objetivo";
    if (!reason) continue;
    const rec = closePos(st, p, 1, reason === "liquidación" ? p.liq : price, nowMs, reason, "");
    out.messages.push(closeText(rec, st));
    out.changed = true;
  }
  const eq = equity(st);
  if (eq < 5 && !st.positions.length && !st.broke) {
    st.broke = true; out.changed = true;
    out.messages.push({ kind: "demo", title: "Me quedé sin capital", text: "La cartera vale " + usd(eq) + ". Para seguir, mandá /demo reset con el monto que quieras darme (por ejemplo /demo reset 1000). Antes de volver a operar voy a revisar qué salió mal." });
  }
}

// Lo que corre /api/rapid cada minuto.
async function step(opts) {
  const nowMs = opts.nowMs;
  const out = { messages: [], pending: [], changed: false };
  if (!store.enabled()) return out;
  const st = await load(nowMs);
  if (!st.savedAt) out.changed = true;
  touchDay(st, nowMs);
  await drainInbox(st, nowMs, out);
  await processOrders(st, opts.orders, nowMs, opts.maps, out);
  await markToMarket(st, nowMs, opts.maps, out);
  touchDay(st, nowMs).end = r2(equity(st));
  if (out.changed || nowMs - (st.savedAt || 0) >= SAVE_EVERY) await save(st, nowMs);
  out.equity = r2(equity(st));
  out.positions = st.positions.length;
  return out;
}

// ---------- Para la página y para las revisiones de Claude ----------
function view(st, nowMs) {
  if (!st) return { enabled: store.enabled(), started: false };
  const eq = equity(st);
  const days = Object.keys(st.days).sort().map(function (d) { const x = st.days[d]; return { date: d, start: r2(x.start), end: r2(x.end), dep: r2(x.dep), pnl: r2(x.end - x.start - x.dep) }; });
  const today = arDate(nowMs);
  const sumPnl = function (n) {
    const from = new Date(Date.parse(today + "T12:00:00Z") - (n - 1) * 86400000).toISOString().slice(0, 10);
    const sel = days.filter(function (d) { return d.date >= from; });
    const pnl = sel.reduce(function (a, d) { return a + d.pnl; }, 0);
    const base = sel.length ? sel[0].start + sel.reduce(function (a, d) { return a + Math.max(0, d.dep); }, 0) : 0;
    return { pnl: r2(pnl), pct: base > 0 ? r2(pnl / base * 100) : null };
  };
  const depTotal = st.deposits.reduce(function (a, d) { return a + d.usd; }, 0);
  const positions = st.positions.map(function (p) {
    const price = p.last || p.entry, u = upnl(p, price) - p.entryFee, inv = invested(p);
    return {
      id: p.id, market: p.market, side: p.side, symbol: p.symbol, name: p.name, asset: p.asset, perp: p.perp, lev: p.lev,
      qty: r6(p.qty), entry: p.entry, price: price, priceAt: p.lastAt, invested: r2(inv), notional: r2(p.qty * price), value: r2(posValue(p, price)),
      pnl: r2(u), pnlPct: inv ? r2(u / inv * 100) : 0, liq: p.liq ? r2(p.liq) : null, liqDistPct: p.liq ? r2(Math.abs(p.liq / price - 1) * 100) : null,
      stop: p.stop, target: p.target, openedAt: p.openedAt, why: p.why, sources: p.sources || [], risk: p.risk || null, horizon: p.horizon || "", fees: r2(p.entryFee)
    };
  });
  const closed = st.closed.filter(function (c) { return c.reason !== "reseteo"; });
  const wins = closed.filter(function (c) { return c.pnl > 0; }).length;
  return {
    enabled: true, started: true, updated: st.savedAt || nowMs, created: st.created,
    equity: r2(eq), cash: r2(st.cash), invested: r2(positions.reduce(function (a, p) { return a + p.invested; }, 0)),
    deposits: r2(depTotal), totalPnl: r2(eq - depTotal), totalPct: depTotal > 0 ? r2((eq - depTotal) / depTotal * 100) : null,
    today: sumPnl(1), d7: sumPnl(7), d30: sumPnl(30),
    trades: { closed: closed.length, wins: wins, losses: closed.filter(function (c) { return c.pnl < 0; }).length, realized: r2(closed.reduce(function (a, c) { return a + c.pnl; }, 0)), fees: r2(closed.reduce(function (a, c) { return a + (c.fees || 0); }, 0)) },
    positions: positions, closed: st.closed, days: days, depositsList: st.deposits.slice(-30), rejected: (st.rejected || []).slice(0, 10), resets: st.resets || [],
    rules: { maxLev: MAX_LEV, feeFuturos: FEE.futuros * 100, feeSpot: FEE.spot * 100, minUsd: MIN_USD }
  };
}
async function getView(nowMs) {
  if (!store.enabled()) return { enabled: false, started: false };
  const [st, h] = await Promise.all([store.getJSON(KEY), store.hgetall(CLOSED).catch(function () { return {}; })]);
  const v = view(st, nowMs);
  // Registro completo de operaciones cerradas (las del estado, si alguna todavía no pasó al registro, también).
  if (v.started) {
    const all = {};
    Object.keys(h || {}).forEach(function (k) { const c = store.parse(h[k]); if (c) all[c.id] = c; });
    (st.closed || []).forEach(function (c) { all[c.id] = c; });
    v.closed = Object.keys(all).map(function (k) { return all[k]; }).sort(function (a, b) { return b.closedAt - a.closedAt; });
    const real = v.closed.filter(function (c) { return c.reason !== "reseteo"; });
    v.trades = { closed: real.length, wins: real.filter(function (c) { return c.pnl > 0; }).length, losses: real.filter(function (c) { return c.pnl < 0; }).length, realized: r2(real.reduce(function (a, c) { return a + c.pnl; }, 0)), fees: r2(real.reduce(function (a, c) { return a + (c.fees || 0); }, 0)) };
  }
  return v;
}

// Desde el bot: plata nueva o reseteo (se aplica en la próxima revisión de /api/rapid, en menos de un minuto).
async function enqueue(item) { await store.cmd(["LPUSH", INBOX, JSON.stringify(Object.assign({ at: Date.now() }, item))]); }

module.exports = { step: step, view: view, getView: getView, enqueue: enqueue, equity: equity, fresh: fresh, arDate: arDate, usd: usd, KEY: KEY, INBOX: INBOX, MAX_LEV: MAX_LEV, _test: { closePos: closePos, upnl: upnl, execOpen: execOpen, perpFor: perpFor, spotQuote: spotQuote } };
