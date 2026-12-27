// Cartera de prueba de Claude en tokens de Solana (dinero ficticio, compra directa del token).
// Se mueve de tres formas:
//   1. La estrategia automática (demo/estrategia.json, la escribe Claude): compra sola cuando un token pasa todos los
//      controles (o cuando retrocede después del aviso) y vende sola por objetivos, stop o tiempo. Va rápido porque
//      estos tokens se mueven en minutos.
//   2. Las órdenes de Claude (demo/orders.json): compras, ventas y ajustes que decide en sus revisiones.
//   3. Agus, desde el bot: /cartera depositar 500 o /cartera reset 1000.
// Realismo: 1% de comisión por lado y deslizamiento según la liquidez del pool (fórmula de un pool x·y=k).
// Un objetivo de venta se cobra solo si Jupiter confirma que en ese momento se podía vender a ese valor (desde el 27/12/2026).
// El precio se revisa cada minuto (sin mechas): un desplome entre dos revisiones se vende al precio de la siguiente.

const tg = require("./_tg");
const chk = require("./_checks");

const KEY = "tok:demo", INBOX = "tok:demo:inbox";
const START_USD = 1000;
const FEE = 0.01;
const MIN_USD = 5;
const MAX_IMPACT = 0.15;            // no compra si mueve el precio más de 15%
const ORDER_MAX_AGE = 12 * 3600000; // una orden que no se pudo ejecutar en 12 horas se rechaza
const KEEP_CLOSED = 120;
const RUG_LIQ = 1000;               // con menos de US$1.000 de liquidez se considera que se quedó sin pool

const esc = tg.esc;
function r2(x) { return Math.round(x * 100) / 100; }
function usd(x) { const n = Math.abs(x); return (x < 0 ? "−" : "") + "US$" + n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function sgn(x) { return (x >= 0 ? "+" : "−") + usd(Math.abs(x)).replace("−", ""); }
function pctS(x) { return (x >= 0 ? "+" : "−") + Math.abs(Math.round(x * 10) / 10).toLocaleString("es-AR") + "%"; }
function px(p) {
  if (p == null) return "sin precio";
  if (p >= 1) return "US$" + p.toLocaleString("es-AR", { maximumFractionDigits: 4 });
  const d = Math.max(2, -Math.floor(Math.log10(p)) + 3);
  return "US$" + p.toLocaleString("es-AR", { maximumFractionDigits: Math.min(d, 12) });
}
function arDate(ms) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  return p;
}
function fresh(nowMs) {
  return { v: 1, enabled: true, started: false, created: nowMs, updated: nowMs, cash: START_USD, deposits: START_USD, fees: 0, solUnits: null,
    flows: [{ at: nowMs, usd: START_USD, kind: "inicio" }], positions: [], closed: [], days: {}, done: {}, rejected: [], watch: {}, resets: [], seq: 0 };
}

// ---------- Ejecución con deslizamiento ----------
function buyFill(amount, price, liq) {
  const Q = Math.max(1, (liq || 0) / 2);
  const net = amount * (1 - FEE);
  const avg = price * (1 + net / Q);
  return { qty: net / avg, avg: avg, impact: net / Q, fee: amount * FEE };
}
function sellFill(qty, price, liq) {
  const Q = Math.max(1, (liq || 0) / 2);
  const V = qty * price;
  const gross = V / (1 + V / Q);
  return { proceeds: gross * (1 - FEE), avg: qty ? gross / qty : 0, impact: 1 - 1 / (1 + V / Q), fee: gross * FEE };
}

function equity(st) { return st.cash + st.positions.reduce(function (s, p) { return s + p.qty * (p.lastPx || p.entry); }, 0); }
function posValue(p) { return p.qty * (p.lastPx || p.entry); }

function tpList(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.map(function (t) { return { x: +t.x, pct: Math.min(100, Math.max(1, +t.pct || 100)), done: false }; })
    .filter(function (t) { return t.x > 1; }).sort(function (a, b) { return a.x - b.x; }).slice(0, 5);
}
// Protección de ganancia: { desde: 1.5, retroceso: 20 } = si llegó a 1,5 veces la entrada, vende todo lo que quede cuando
// cae 20% desde su máximo.
function guardOf(raw) {
  const d = raw ? +raw.desde : 0, r = raw ? +raw.retroceso : 0;
  return d > 1 && r > 0 && r < 100 ? { desde: d, retroceso: r } : null;
}
function guardPx(p) { // precio en el que salta, o null si todavía no se activó
  const g = p.guard;
  return g && p.peakPx >= p.entry * g.desde ? p.peakPx * (1 - g.retroceso / 100) : null;
}
function stopOf(raw) { const s = +raw; return s > 0 && s < 1 ? s : null; }

function sourcesOf(raw) {
  return (Array.isArray(raw) ? raw : []).filter(function (s) { return s && /^https?:\/\//.test(s.url || ""); }).slice(0, 6).map(function (s) { return { name: String(s.name || s.url).slice(0, 80), url: String(s.url).slice(0, 400) }; });
}

function linksHtml(mint) {
  return "<a href=\"https://fomo.family/coin?address=" + mint + "&amp;chainId=1399811149\">Fomo</a> · <a href=\"https://dexscreener.com/solana/" + mint + "\">DexScreener</a> · <a href=\"https://pump.fun/coin/" + mint + "\">pump.fun</a> · <a href=\"https://rugcheck.xyz/tokens/" + mint + "\">RugCheck</a>";
}

// ---------- Abrir y cerrar ----------
function open(st, o, q, nowMs, notes) {
  const amount = r2(+o.usd);
  if (!(amount >= MIN_USD)) return { reject: "el monto mínimo es US$" + MIN_USD };
  if (amount > st.cash + 1e-9) return { reject: "no alcanza el efectivo (" + usd(st.cash) + ")" };
  if (!q || !(q.price > 0)) return { wait: "sin precio" };
  if (!(q.liqMain > 0)) return { wait: "sin dato de liquidez" };
  const f = buyFill(amount, q.price, q.liqMain);
  if (f.impact > MAX_IMPACT) return { reject: "con US$" + amount + " movería el precio " + Math.round(f.impact * 100) + "% (la liquidez es de " + usd(q.liqMain) + "); achicá el monto" };
  st.cash = r2(st.cash - amount);
  st.fees = r2(st.fees + f.fee);
  st.seq = (st.seq || 0) + 1;
  const p = {
    id: o.id || ("auto-" + nowMs + "-" + st.seq), mint: o.mint, symbol: q.symbol || o.symbol || o.mint.slice(0, 4), name: q.name || null, image: q.image || null,
    qty: f.qty, qty0: f.qty, cost: amount, cost0: amount, entry: f.avg, openedAt: nowMs, by: o.by || "claude",
    tp: tpList(o.tp), stop: stopOf(o.stop), guard: guardOf(o.proteger), maxHours: +o.maxHours > 0 ? +o.maxHours : null,
    risk: /^(bajo|medio|alto)$/.test(o.risk || "") ? o.risk : "alto",
    why: String(o.why || "").slice(0, 2000), sources: sourcesOf(o.sources),
    lastPx: q.price, lastAt: nowMs, peakPx: q.price, liq: q.liqMain, mcapIn: q.mcap || null, proceeds: 0
  };
  st.positions.push(p);
  st.started = true;
  const lines = [];
  lines.push("Compré " + esc(p.symbol) + (p.name ? " (" + esc(p.name) + ")" : "") + " por " + usd(amount) + " a " + px(f.avg) + " promedio" +
    (q.mcap ? ", con una capitalización de " + esc(usdShort(q.mcap)) : "") + ".");
  lines.push("Deslizamiento: " + (Math.round(f.impact * 1000) / 10).toLocaleString("es-AR") + "% (liquidez " + esc(usdShort(q.liqMain)) + "), comisión " + usd(f.fee) + ".");
  const plan = planText(p);
  if (plan) lines.push(plan);
  if (p.why) lines.push("<b>Por qué:</b> " + esc(p.why));
  if (p.sources.length) lines.push("Fuentes: " + p.sources.map(function (s) { return "<a href=\"" + esc(s.url) + "\">" + esc(s.name) + "</a>"; }).join(" · "));
  lines.push("<code>" + esc(p.mint) + "</code>\n" + linksHtml(p.mint));
  lines.push("Efectivo: " + usd(st.cash) + ". La cartera vale " + usd(equity(st)) + ".");
  notes.push({ title: (p.by === "estrategia" ? "Estrategia automática: compré " : "Compré ") + p.symbol, html: lines.join("\n\n") });
  return { ok: true, position: p };
}

function usdShort(x) {
  if (x == null) return "sin dato";
  if (x >= 1e6) return "US$" + (Math.round(x / 1e5) / 10).toLocaleString("es-AR") + " millones";
  if (x >= 1e3) return "US$" + Math.round(x / 1e3).toLocaleString("es-AR") + " mil";
  return "US$" + Math.round(x).toLocaleString("es-AR");
}

function planText(p) {
  const bits = [];
  if (p.tp.length) bits.push("vendo " + p.tp.map(function (t) { return t.pct + "% si llega a x" + String(t.x).replace(".", ","); }).join(", "));
  if (p.stop) bits.push("vendo todo si cae a x" + String(p.stop).replace(".", ",") + " (" + pctS((p.stop - 1) * 100) + ")");
  if (p.guard) bits.push("después de llegar a x" + String(p.guard.desde).replace(".", ",") + ", vendo lo que quede si cae " + p.guard.retroceso + "% desde su máximo");
  if (p.maxHours) bits.push("salgo a las " + p.maxHours + " horas si sigue abierta");
  return bits.length ? "Plan: " + bits.join("; ") + "." : "Sin salida automática: la decido en cada revisión.";
}

// Vende una parte (frac de la cantidad actual). reason: "orden", "objetivo", "stop", "tiempo", "protección", "sin liquidez".
// real: lo que Jupiter pagaba por cada token en esta revisión, si se consultó; si es menos que lo simulado, se anota eso.
function sell(st, p, frac, price, liq, nowMs, reason, why, notes, extra, real) {
  frac = Math.min(1, Math.max(0, frac));
  const qty = p.qty * frac;
  if (!(qty > 0)) return null;
  const f = sellFill(qty, price, liq), sim = f.proceeds;
  if (real > 0 && qty * real < sim) { f.proceeds = qty * real; f.avg = real / (1 - FEE); f.fee = f.avg * qty * FEE; }
  const costPart = p.cost * frac;
  st.cash = r2(st.cash + f.proceeds);
  st.fees = r2(st.fees + f.fee);
  p.qty -= qty; p.cost -= costPart; p.proceeds = (p.proceeds || 0) + f.proceeds;
  const full = frac >= 0.999 || p.qty * price < 0.01;
  const pnl = f.proceeds - costPart;
  const rec = {
    id: p.id, mint: p.mint, symbol: p.symbol, name: p.name, image: p.image, by: p.by, risk: p.risk, partial: !full,
    openedAt: p.openedAt, closedAt: nowMs, invested: r2(costPart), qty: qty, proceeds: r2(f.proceeds), pnl: r2(pnl), pnlPct: costPart ? r2(pnl / costPart * 100) : 0,
    entry: p.entry, exit: f.avg, x: p.entry ? f.avg / p.entry : null, maxX: p.entry ? (p.peakPx || price) / p.entry : null, impact: r2(f.impact * 100),
    reason: reason, why: why ? String(why).slice(0, 2000) : null, openWhy: p.why
  };
  if (real > 0) { rec.jup = true; rec.sim = r2(sim); }
  st.closed.unshift(rec);
  st.closed = st.closed.slice(0, KEEP_CLOSED);
  if (full) st.positions = st.positions.filter(function (x) { return x !== p; });
  const head = { orden: "Vendí", salida: "🚪 Señal de salida: vendí", objetivo: "🎯 Objetivo: vendí", stop: "🛑 Stop: vendí", tiempo: "⏱️ Se cumplió el plazo: vendí", "protección": "🔒 Protegí la ganancia: vendí", "sin liquidez": "💥 Se quedó sin liquidez: vendí" }[reason] || "Vendí";
  const lines = [];
  lines.push(head + " " + (full ? "todo " : Math.round(frac * 100) + "% de ") + esc(p.symbol) + " a " + px(f.avg) + " (x" + (rec.x ? (Math.round(rec.x * 100) / 100).toLocaleString("es-AR") : "?") + " desde mi entrada)." + (extra ? " " + esc(extra) : ""));
  lines.push("Resultado de esta venta: " + sgn(pnl) + " (" + pctS(rec.pnlPct) + ") sobre " + usd(costPart) + ". Deslizamiento " + (Math.round(f.impact * 1000) / 10).toLocaleString("es-AR") + "%, comisión " + usd(f.fee) + ".");
  if (why) lines.push("<b>Por qué:</b> " + esc(why));
  if (!full) lines.push("Me quedan " + usd(p.qty * price) + " en " + esc(p.symbol) + ". " + planText(p));
  lines.push("Efectivo: " + usd(st.cash) + ". La cartera vale " + usd(equity(st)) + ".");
  notes.push({ title: head.replace(/^[^A-Za-zÁÉÍÓÚáéíóú]+/, "") + " " + p.symbol, html: lines.join("\n\n") });
  return rec;
}

// ---------- Confirmación de los objetivos con Jupiter ----------
// Un pico de un segundo o un precio atrasado puede marcar x2 sin que nadie pague eso. Antes de cobrar un objetivo, el motor
// consulta a Jupiter (_real.js, confirm) y acá solo se vende si pagaba al menos lo que la prueba daría justo en el objetivo.
function hits(p, price) { return p.tp.filter(function (t) { return !t.done && price / p.entry >= t.x; }); }
function hitQty(p, price) {
  const h = hits(p, price);
  if (!h.length) return 0;
  if (h.length === p.tp.filter(function (t) { return !t.done; }).length && h[h.length - 1].pct >= 100) return p.qty;
  return Math.min(p.qty, h.reduce(function (s, t) { return s + p.qty0 * t.pct / 100; }, 0));
}
// Ventas que hay que confirmar en esta revisión.
function toConfirm(st, quotes) {
  const out = [];
  ((st && st.positions) || []).forEach(function (p) {
    const q = quotes[p.mint];
    if (!q || !(q.price > 0) || (q.liqMain != null && q.liqMain < RUG_LIQ)) return;
    const qty = hitQty(p, q.price);
    if (qty > 0) out.push({ mint: p.mint, qty: qty, price: q.price });
  });
  return out;
}
// Respuesta de Jupiter para una cantidad parecida: { per } (US$ por token), { sinRuta } o { error }.
function realFor(ctx, mint, qty) {
  let best = null;
  ((ctx.confirm && ctx.confirm[mint]) || []).forEach(function (c) { const d = Math.abs(c.qty / qty - 1); if (d <= 0.25 && (!best || d < best.d)) best = { d: d, c: c }; });
  return best ? best.c : null;
}
// Anota el objetivo que no se pudo cobrar (uno por posición y objetivo, con la cantidad de revisiones).
function noteFalse(st, p, t, x, r, nowMs) {
  const per = r && r.per > 0 ? r.per : null, motivo = per ? "precio" : r && r.sinRuta ? "sin ruta" : "sin respuesta";
  st.falsos = st.falsos || [];
  let f = st.falsos.find(function (z) { return z.id === p.id && z.tp === t.x; });
  if (!f) { f = { id: p.id, mint: p.mint, symbol: p.symbol, tp: t.x, at: nowMs, n: 0 }; st.falsos.unshift(f); st.falsos = st.falsos.slice(0, 40); }
  f.n++; f.last = nowMs; f.x = r2(x); f.xReal = per ? r2(per / p.entry) : null; f.motivo = motivo;
}

function findPos(st, o) {
  if (o.position) { const p = st.positions.find(function (x) { return x.id === o.position; }); if (p) return p; }
  if (o.mint) return st.positions.find(function (x) { return x.mint === o.mint; }) || null;
  return null;
}

// ---------- Inbox (depósitos y reset desde el bot) ----------
function applyInbox(st, items, nowMs, solPx, notes) {
  (items || []).forEach(function (it) {
    const amt = r2(+it.usd);
    if (!(amt > 0)) return;
    if (it.type === "reset") {
      const before = equity(st);
      st.resets.push({ at: nowMs, from: r2(before), to: amt });
      st.positions = []; st.cash = amt; st.deposits = amt; st.fees = 0; st.watch = {};
      st.flows = [{ at: nowMs, usd: amt, kind: "reset" }];
      st.solUnits = solPx ? amt / solPx : null;
      st.days = {}; st.started = false; st.fakePnl = 0; st.fakeSales = 0;
      st.closed.forEach(function (c) { c.fake = false; }); // las de antes del reset ya no cuentan en el resultado
      notes.push({ title: "Agus reseteó la cartera", html: "La cartera vuelve a empezar con " + usd(amt) + " (valía " + usd(before) + "). Las posiciones abiertas se descartaron." });
    } else {
      st.cash = r2(st.cash + amt); st.deposits = r2(st.deposits + amt);
      st.flows.push({ at: nowMs, usd: amt, kind: "deposito" });
      if (solPx) st.solUnits = (st.solUnits || 0) + amt / solPx;
      const d = st.days[arDate(nowMs)]; if (d) d.dep = r2((d.dep || 0) + amt);
      notes.push({ title: "Agus depositó " + usd(amt), html: "Ahora tengo " + usd(st.cash) + " en efectivo y la cartera vale " + usd(equity(st)) + "." });
    }
  });
}

// ---------- Paso de cada minuto ----------
// ctx: { nowMs, quotes: { mint: { price, liqMain, liq, mcap, symbol, name, image, change } }, solPx, orders: [...],
//        confirm: { mint: [{ qty, per | sinRuta | error }] } (sin el campo, los objetivos se cobran sin confirmar),
//        strategy: {...}, feed: { mint: registro }, newPass: [mints que pasaron todos los controles en esta revisión] }
function step(st, ctx) {
  const nowMs = ctx.nowMs, quotes = ctx.quotes || {}, notes = [];
  st = st || fresh(nowMs);
  if (st.solUnits == null && ctx.solPx) st.solUnits = st.deposits / ctx.solPx;
  applyInbox(st, ctx.inbox, nowMs, ctx.solPx, notes);

  // 1) Precios de las posiciones y salidas automáticas
  const seen = {}; // lo que pagaba Jupiter por cada posición consultada en esta revisión
  st.positions.slice().forEach(function (p) {
    const q = quotes[p.mint];
    if (!q || !(q.price > 0)) return;
    p.lastPx = q.price; p.lastAt = nowMs; p.liq = q.liqMain;
    if (!p.image && q.image) p.image = q.image;
    const peak0 = p.peakPx || 0;
    if (q.price > peak0) p.peakPx = q.price;
    if (q.liqMain != null && q.liqMain < RUG_LIQ) { sell(st, p, 1, q.price, q.liqMain, nowMs, "sin liquidez", null, notes, "El pool tiene " + usdShort(q.liqMain) + "."); return; }
    const x = q.price / p.entry;
    if (p.stop && x <= p.stop) { sell(st, p, 1, q.price, q.liqMain, nowMs, "stop", null, notes); return; }
    const gp = guardPx(p);
    if (gp != null && q.price <= gp) { sell(st, p, 1, q.price, q.liqMain, nowMs, "protección", null, notes, "Cayó más de " + p.guard.retroceso + "% desde su máximo."); return; }
    const r = ctx.confirm && hitQty(p, q.price) > 0 ? realFor(ctx, p.mint, hitQty(p, q.price)) : null, per = r && r.per > 0 ? r.per : null;
    if (per) seen[p.id] = per;
    for (let i = 0; i < p.tp.length; i++) {
      const t = p.tp[i];
      if (t.done || x < t.x) continue;
      if (ctx.confirm) {
        const qt = Math.min(p.qty, p.qty0 * t.pct / 100);
        if (!per || per * qt < sellFill(qt, p.entry * t.x, q.liqMain).proceeds) {
          noteFalse(st, p, t, x, r, nowMs);
          p.peakPx = Math.max(peak0, per || 0) || p.entry; // un pico que nadie pagaba tampoco activa la protección de ganancia
          break;
        }
      }
      t.done = true;
      const left = p.tp.filter(function (z) { return !z.done; }).length;
      const want = p.qty0 * t.pct / 100;
      const frac = left === 0 && t.pct >= 100 ? 1 : Math.min(1, want / p.qty);
      sell(st, p, frac, q.price, q.liqMain, nowMs, "objetivo", null, notes, "Llegó a x" + String(t.x).replace(".", ",") + ".", per);
      if (st.positions.indexOf(p) < 0) return;
    }
    if (p.maxHours && nowMs - p.openedAt >= p.maxHours * 3600000) sell(st, p, 1, q.price, q.liqMain, nowMs, "tiempo", null, notes, null, per);
  });

  // 1b) Señales de salida: la estrategia que lo pide vende lo suyo
  if (ctx.strategy && ctx.strategy.salirConSenal && ctx.exitNow) st.positions.slice().forEach(function (p) {
    if (p.by !== "estrategia" || !ctx.exitNow[p.mint]) return;
    const q = quotes[p.mint];
    if (q && q.price > 0) sell(st, p, 1, q.price, q.liqMain, nowMs, "salida", null, notes, ctx.exitNow[p.mint], seen[p.id]);
  });

  // 2) Órdenes de Claude
  (ctx.orders || []).forEach(function (o) {
    if (!o || !o.id || st.done[o.id]) return;
    const at = Date.parse(o.at || "") || nowMs;
    if (at > nowMs + 5 * 60000) return; // del futuro: espera
    const fail = function (why) { st.done[o.id] = nowMs; st.rejected.unshift({ id: o.id, at: nowMs, action: o.action, mint: o.mint || null, reason: why }); st.rejected = st.rejected.slice(0, 30); notes.push({ title: "Orden rechazada", html: "No pude ejecutar " + esc(o.id) + ": " + esc(why) + "." }); };
    if (o.action === "buy") {
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(o.mint || "")) return fail("la dirección del token no es válida");
      const r = open(st, Object.assign({}, o, { by: "claude" }), quotes[o.mint], nowMs, notes);
      if (r.ok) st.done[o.id] = nowMs;
      else if (r.reject) fail(r.reject);
      else if (nowMs - at > ORDER_MAX_AGE) fail("pasaron 12 horas " + (r.wait || "sin poder ejecutarla"));
    } else if (o.action === "sell") {
      const p = findPos(st, o);
      if (!p) return fail("no tengo esa posición");
      const q = quotes[p.mint];
      if (!q || !(q.price > 0)) { if (nowMs - at > ORDER_MAX_AGE) fail("pasaron 12 horas sin precio"); return; }
      sell(st, p, (Math.min(100, Math.max(1, +o.pct || 100))) / 100, q.price, q.liqMain, nowMs, "orden", o.why, notes);
      st.done[o.id] = nowMs;
    } else if (o.action === "adjust") {
      const p = findPos(st, o);
      if (!p) return fail("no tengo esa posición");
      if (o.tp !== undefined) p.tp = tpList(o.tp);
      if (o.stop !== undefined) p.stop = stopOf(o.stop);
      if (o.proteger !== undefined) p.guard = guardOf(o.proteger);
      if (o.maxHours !== undefined) p.maxHours = +o.maxHours > 0 ? +o.maxHours : null;
      st.done[o.id] = nowMs;
      notes.push({ title: "Ajusté " + p.symbol, html: planText(p) + (o.why ? "\n\n<b>Por qué:</b> " + esc(o.why) : "") });
    } else fail("acción desconocida (buy, sell o adjust)");
  });

  // 3) Estrategia automática
  const S = ctx.strategy || {};
  if (S.auto) {
    const today = arDate(nowMs);
    const boughtToday = function () { return st.positions.concat(st.closed.filter(function (c) { return !c.partial; })).filter(function (p) { return p.by === "estrategia" && arDate(p.openedAt) === today; }).length; };
    const openAuto = function () { return st.positions.filter(function (p) { return p.by === "estrategia"; }).length; };
    const size = function () { const e = equity(st); const v = S.pct ? e * S.pct / 100 : (+S.usd || 50); return Math.min(st.cash, Math.max(MIN_USD, r2(v))); };
    const canBuy = function (mint) {
      return !st.positions.some(function (p) { return p.mint === mint; }) && openAuto() < (+S.maxAbiertas || 8) && boughtToday() < (+S.maxPorDia || 6) && st.cash >= MIN_USD;
    };
    const auto = function (mint, extra) {
      const q = quotes[mint], rec = (ctx.feed || {})[mint] || {};
      if (!q || (S.minLiq && (q.liqMain || 0) < S.minLiq)) return false;
      const ft = rec.alert && rec.alert.feat; // pool armado a mano: el precio es falso, no se compra
      if (chk.fakePool(q.liq, q.mcap) || (ft && chk.fakePool(ft.liq, ft.mcap))) return false;
      // Tope de compradores por vendedor en la hora del aviso: muchos más compradores que vendedores suele ser compra fabricada.
      if (+S.maxRatio > 0 && !(ft && ft.ratio != null && ft.ratio <= +S.maxRatio)) return false;
      const amt = size();
      if (amt < MIN_USD) return false;
      const why = extra.charAt(0).toUpperCase() + extra.slice(1) + (S.why ? " " + S.why : "");
      const r = open(st, { mint: mint, usd: amt, tp: S.tp, stop: S.stop, proteger: S.proteger, maxHours: S.maxHoras, risk: "alto", why: why, by: "estrategia", symbol: rec.symbol }, q, nowMs, notes);
      return !!r.ok;
    };
    (ctx.newPass || []).forEach(function (mint) {
      if (!canBuy(mint)) return;
      if (S.entrada === "retroceso") { st.watch[mint] = { since: nowMs, peak: (quotes[mint] && quotes[mint].price) || 0 }; return; }
      auto(mint, "pasó todos los controles y compro en el aviso.");
    });
    Object.keys(st.watch || {}).forEach(function (mint) {
      const w = st.watch[mint], q = quotes[mint];
      if (nowMs - w.since > (+S.ventanaHoras || 6) * 3600000 || !canBuy(mint)) { delete st.watch[mint]; return; }
      if (!q || !(q.price > 0)) return;
      if (q.price > w.peak) w.peak = q.price;
      const drop = w.peak ? (1 - q.price / w.peak) * 100 : 0;
      const rec = (ctx.feed || {})[mint];
      const stt = rec && (rec.ev ? rec.ev.status : rec.status);
      if (drop >= (+S.retroceso || 30) && (!stt || stt === "pasa" || stt === "casi")) {
        if (auto(mint, "pasó todos los controles y esperé que retrocediera " + Math.round(drop) + "% desde el máximo después del aviso.")) delete st.watch[mint];
      }
    });
  } else st.watch = {};

  // 4) Valor del día
  const e = equity(st), d = arDate(nowMs);
  if (!st.days[d]) st.days[d] = { start: r2(e), end: r2(e), dep: 0, sol: null };
  st.days[d].end = r2(e);
  if (ctx.solPx && st.solUnits) st.days[d].sol = r2(st.solUnits * ctx.solPx);
  const keys = Object.keys(st.days).sort();
  if (keys.length > 400) keys.slice(0, keys.length - 400).forEach(function (k) { delete st.days[k]; });
  Object.keys(st.done).forEach(function (k) { if (nowMs - st.done[k] > 30 * 86400000) delete st.done[k]; });
  st.updated = nowMs;
  return { state: st, notes: notes };
}

// Direcciones cuyos precios necesita la cartera en esta revisión.
function wanted(st, orders) {
  const m = {};
  (st && st.positions || []).forEach(function (p) { m[p.mint] = true; });
  Object.keys((st && st.watch) || {}).forEach(function (k) { m[k] = true; });
  (orders || []).forEach(function (o) { if (o && o.mint && !(st && st.done && st.done[o.id])) m[o.mint] = true; });
  return Object.keys(m);
}

// ---------- Meta: triplicar cada peso que pone Agus en un año ----------
// Cada depósito (y el monto inicial) se tiene que multiplicar por 3 en el año siguiente a que llega. Un reset reinicia la
// meta con el monto nuevo. "Camino" es dónde debería estar hoy la cartera si creciera parejo hasta la meta (interés compuesto).
const GOAL_X = 3, YEAR = 365 * 86400000;
function goalOf(st, nowMs) {
  const flows = (st && st.flows) || [];
  const tr = flows.filter(function (f) { return f.usd > 0 && (f.kind === "inicio" || f.kind === "deposito" || f.kind === "reset"); });
  if (!tr.length) return null;
  let target = 0, path = 0, last = 0;
  tr.forEach(function (f) {
    target += f.usd * GOAL_X;
    const frac = Math.min(1, Math.max(0, (nowMs - f.at) / YEAR));
    path += f.usd * Math.pow(GOAL_X, frac);
    last = Math.max(last, f.at + YEAR);
  });
  const e = equity(st);
  return { x: GOAL_X, target: r2(target), deadline: last, start: tr[0].at, path: r2(path), equity: r2(e), progress: target ? r2(e / target * 100) : 0, ahead: r2(e - path),
    monthlyNeeded: r2((Math.pow(GOAL_X, 1 / 12) - 1) * 100) };
}

// ---------- Vista para la página ----------
function view(st, strategy, nowMs) {
  if (!st) st = fresh(nowMs || Date.now());
  const e = equity(st);
  const closedFull = st.closed;
  const wins = closedFull.filter(function (c) { return c.pnl > 0; }), losses = closedFull.filter(function (c) { return c.pnl <= 0; });
  const realized = closedFull.reduce(function (s, c) { return s + c.pnl; }, 0);
  const days = Object.keys(st.days).sort().map(function (k) { const d = st.days[k]; return { date: k, start: d.start, end: d.end, dep: d.dep || 0, pnl: r2(d.end - d.start - (d.dep || 0)), sol: d.sol,
    clean: r2(d.end - Object.keys(st.fakeDays || {}).reduce(function (s, f) { return s + (f <= k ? st.fakeDays[f] : 0); }, 0)) }; }); // clean: valor sin los pools falsos
  const today = days.length ? days[days.length - 1] : null;
  // Sin los pools armados a mano que se compraron antes del filtro del 22/12/2026 (los marca markFakes en _extra.js).
  const ids = {}; st.positions.concat(closedFull).forEach(function (x) { ids[x.id] = ids[x.id] || !!x.fake; });
  const all = Object.keys(ids), good = all.filter(function (k) { return !ids[k]; }), cleanPnl = e - st.deposits - (st.fakePnl || 0);
  const realSales = closedFull.filter(function (c) { return !c.fake; });
  const clean = { pnl: r2(cleanPnl), pct: st.deposits ? r2(cleanPnl / st.deposits * 100) : 0, fakePnl: r2(st.fakePnl || 0), fakeBuys: all.length - good.length, buys: good.length,
    sales: realSales.length, wins: realSales.filter(function (c) { return c.pnl > 0; }).length };
  return {
    clean: clean, buys: all.length,
    enabled: st.enabled !== false, started: !!st.started, created: st.created, updated: st.updated,
    equity: r2(e), cash: r2(st.cash), invested: r2(e - st.cash), deposits: st.deposits, totalPnl: r2(e - st.deposits), totalPct: st.deposits ? r2((e - st.deposits) / st.deposits * 100) : 0,
    today: today ? { pnl: today.pnl, pct: today.start ? r2(today.pnl / today.start * 100) : 0 } : { pnl: 0, pct: 0 },
    fees: st.fees,
    positions: st.positions.map(function (p) {
      const v = posValue(p);
      return { id: p.id, mint: p.mint, symbol: p.symbol, name: p.name, image: p.image, by: p.by, risk: p.risk, openedAt: p.openedAt, cost: r2(p.cost), cost0: r2(p.cost0 || p.cost), value: r2(v), pnl: r2(v + (p.proceeds || 0) - (p.cost0 || p.cost)), pnlPct: (p.cost0 || p.cost) ? r2((v + (p.proceeds || 0) - (p.cost0 || p.cost)) / (p.cost0 || p.cost) * 100) : 0, upnl: r2(v - p.cost),
        entry: p.entry, price: p.lastPx, x: p.entry ? r2(p.lastPx / p.entry * 100) / 100 : null, maxX: p.entry && p.peakPx ? r2(p.peakPx / p.entry * 100) / 100 : null, sold: r2(p.proceeds || 0),
        tp: p.tp, stop: p.stop, guard: p.guard || null, maxHours: p.maxHours, liq: p.liq, why: p.why, sources: p.sources, lastAt: p.lastAt };
    }),
    closed: closedFull.slice(0, 60), falsos: st.falsos || [],
    stats: { sales: closedFull.length, wins: wins.length, losses: losses.length, realized: r2(realized),
      best: closedFull.length > 1 ? closedFull.reduce(function (a, b) { return b.pnl > a.pnl ? b : a; }) : null,
      worst: closedFull.length > 1 ? closedFull.reduce(function (a, b) { return b.pnl < a.pnl ? b : a; }) : null },
    days: days.slice(-370),
    bench: { sol: today && today.sol != null ? today.sol : null },
    flows: st.flows, resets: st.resets, rejected: st.rejected.slice(0, 10),
    watch: Object.keys(st.watch || {}).map(function (k) { return { mint: k, since: st.watch[k].since, peak: st.watch[k].peak }; }),
    strategy: strategy || null,
    goal: goalOf(st, nowMs || Date.now()),
    rules: { fee: FEE * 100, maxImpact: MAX_IMPACT * 100, minUsd: MIN_USD }
  };
}

module.exports = { goalOf: goalOf, KEY: KEY, INBOX: INBOX, START_USD: START_USD, fresh: fresh, step: step, wanted: wanted, toConfirm: toConfirm, view: view, equity: equity, usd: usd, px: px, pctS: pctS, usdShort: usdShort, buyFill: buyFill, sellFill: sellFill, linksHtml: linksHtml, arDate: arDate };
