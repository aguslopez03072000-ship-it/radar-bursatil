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
//     mantenimiento).
//   - Comisión: 0,05% por lado en futuros y 0,1% por lado en spot.
//   - Financiamiento de los perpetuos: se cobra o se paga con la tasa de BingX cada vez que vence (sale del margen de
//     la posición, así que acerca o aleja la liquidación).
//   - Liquidación, stop y objetivo se revisan con el máximo y el mínimo de las velas desde la revisión anterior
//     (velas de 1 minuto de BingX en futuros, de 5 minutos de Yahoo en spot): una mecha también liquida.
// El archivo empieza con "_" para que Vercel no lo publique como ruta.

const store = require("./_store");
const espejo = require("./_espejo");
const calc = require("./_calc");

const KEY = "radar:demo", INBOX = "radar:demo:inbox", CLOSED = "radar:demo:closed";
const START_USD = 1000;
const MAX_LEV = 5;
const FEE = { futuros: 0.0005, spot: 0.001 };
const MIN_USD = 10;
const ORDER_MAX_AGE = 4 * 86400000;       // una orden que no se pudo ejecutar en 4 días se rechaza
const SPOT_REFRESH = 5 * 60000;           // precios de spot cada 5 minutos
const SAVE_EVERY = 50000;                 // se guarda en cada revisión, para que la página muestre el precio del minuto
const PRICE_MAX_AGE = 90000;              // con un precio de BingX más viejo que esto no se opera ni se valúa
const FILL_MAX_LAG = 3 * 60000;           // la copia en la demo cuenta como "la misma operación" hasta 3 minutos después
const FILL_MAX_DIFF = 0.03;               // si la demo ejecutó a más de 3% del mercado, la página conserva su precio
// Correcciones puntuales del precio de entrada (se aplican una sola vez). MU: la página la abrió con un precio guardado
// de minutos antes y en BingX demo entró a 851,55. TLT y XOM: lo mismo, entraron a 80,738 y 150,35 (pedidos de Agus del
// 17/12/2026).
const ENTRY_FIXES = { "2026-12-17-1740-4": 851.55, "2026-12-17-1441-5": 80.738, "2026-12-17-1441-4": 150.35 };
const COND_MAX_AGE = 7 * 86400000;        // una orden a un precio dura como mucho 7 días
const COND_SLIP = 0.015;                  // si el precio pasó de largo más de 1,5%, no se persigue: se espera a que vuelva
const MAX_SHARE = 0.35, MAX_SAME = 2;     // topes que se vuelven a mirar cuando se cumple el precio
const TIPOS = ["balance", "noticia", "tendencia", "rebote", "cobertura"];
const GOAL_X = 2.25;            // meta que puso Agus el 29/12/2026: US$4.500 con los US$2.000 depositados, en un año (antes era x3)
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
  const bars = [];
  for (let i = 0; i < c.t.length; i++) if (c.c[i] > 0) bars.push({ t: c.t[i] * 1000, h: c.h[i] > 0 ? c.h[i] : c.c[i], l: c.l[i] > 0 ? c.l[i] : c.c[i] });
  return { price: price, at: t || Date.now(), live: crypto || (t && Date.now() - t < 20 * 60000), currency: (m.currency || "USD").toUpperCase(), name: m.shortName || m.longName || sym, bars: bars };
}
// Máximo y mínimo de las velas que empezaron después de abrir la posición (minStart) y terminaron después de la
// revisión anterior (since), para las mechas. bars: [{t (inicio), h, l}], len en ms.
function range(bars, since, len, minStart) {
  let hi = -Infinity, lo = Infinity;
  (bars || []).forEach(function (b) { if (b.t >= (minStart || 0) && b.t + len > since) { hi = Math.max(hi, b.h); lo = Math.min(lo, b.l); } });
  return isFinite(hi) ? { hi: hi, lo: lo } : null;
}
function getJson(url) {
  return fetch(url, { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(6000) }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
}
// Velas de 1 minuto del perpetuo de BingX.
async function perpBars(symbol, n) {
  const j = await getJson("https://open-api.bingx.com/openApi/swap/v3/quote/klines?symbol=" + encodeURIComponent(symbol) + "&interval=1m&limit=" + n);
  return ((j && j.data) || []).map(function (k) {
    return Array.isArray(k) ? { t: +k[0], h: +k[2], l: +k[3] } : { t: +(k.time != null ? k.time : k.openTime), h: +k.high, l: +k.low };
  }).filter(function (b) { return isFinite(b.t) && b.h > 0 && b.l > 0; });
}
// Tasa de financiamiento vigente y cuándo vence.
async function funding(symbol) {
  const j = await getJson("https://open-api.bingx.com/openApi/swap/v2/quote/premiumIndex?symbol=" + encodeURIComponent(symbol));
  const d = Array.isArray(j && j.data) ? j.data[0] : j && j.data;
  const rate = parseFloat(d && d.lastFundingRate), next = +(d && d.nextFundingTime);
  return isFinite(rate) && next > 0 ? { rate: rate, next: next } : null;
}
// ¿Se está operando ahora este perpetuo en el BingX REAL? Manda este horario y no el de la cuenta demo, que para algunas
// acciones es más corto (pedido de Agus del 26/12/2026); ahí la demo copia más tarde, cuando abre (ver _espejo.js).
// Abierto = alguna operación en los últimos 30 minutos (dato público). Si no se puede saber, se da por abierto.
const realCache = {};
async function realOpen(symbol, nowMs) {
  const c = realCache[symbol];
  if (c && nowMs - c.at < 120000) return c.open;
  let open = true;
  try {
    const j = await getJson("https://open-api.bingx.com/openApi/swap/v2/quote/trades?symbol=" + encodeURIComponent(symbol) + "&limit=1");
    const t = Array.isArray(j && j.data) ? j.data[0] : null;
    open = !!(t && nowMs - +t.time < 30 * 60000);
  } catch (e) { open = true; }
  realCache[symbol] = { at: nowMs, open: open };
  return open;
}
// Liquidación de una posición en futuros según su margen actual (el financiamiento la mueve).
function liqOf(p) {
  const q = p.qty, e = p.entry;
  return p.side === "short" ? (e * q + p.margin) / (q * (1 + calc.MMR)) : Math.max(0, (e * q - p.margin) / (q * (1 - calc.MMR)));
}
// Futuros: el perpetuo de BingX. Acción: contrato NCSK<TICKER>2USD (o el que coincida con el precio de Yahoo).
// Cripto: el contrato <SIGLA>-USDT.
// Precios de BingX de hace más de PRICE_MAX_AGE: no sirven para operar ni para valuar.
function stale(maps) { return !!(maps && maps.bingxAt && Date.now() - maps.bingxAt > PRICE_MAX_AGE); }
async function perpFor(sym, asset, maps) {
  const map = maps && maps.bingx;
  if (!map || stale(maps)) throw new Error("BingX no respondió");
  const S = String(sym).toUpperCase().replace(/-USDT?$/, "");
  if (asset === "cripto") {
    const hit = map[S];
    if (!hit) throw new Error("BingX no tiene perpetuo de " + S);
    return { key: S, symbol: hit.symbol, price: hit.price, name: S };
  }
  const q = await spotQuote(S.replace(".", "-")).catch(function () { return null; });
  let hit = sg().directPerp(map, S, q ? q.price : null), name = q ? q.name : S;
  if (!hit && q) hit = fut().match(map, S, q.price);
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
function invested(p) { return p.market === "spot" ? p.cost : (p.margin0 != null ? p.margin0 : p.margin); }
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
  const fund = (p.funding || 0) * frac;
  const inv = invested(p) * frac;
  const pnl = gross - fee - entryFee - fund;
  st.cash += back;
  const rec = {
    id: p.id + (frac < 1 ? "#" + (st.seq = (st.seq || 0) + 1) : ""), posId: p.id, market: p.market, side: p.side, symbol: p.symbol, name: p.name, asset: p.asset, perp: p.perp || null,
    lev: p.lev, qty: r6(qty), entry: p.entry, exit: price, invested: r2(inv), fees: r2(fee + entryFee), funding: r2(fund), pnl: r2(pnl), pnlPct: inv ? r2(pnl / inv * 100) : 0,
    openedAt: p.openedAt, closedAt: nowMs, risk: p.risk || null, tipo: p.tipo || null, sector: p.sector || null, reason: reason, why: p.why, whyClose: why || "", partial: frac < 1, sources: p.sources || []
  };
  st.closed.unshift(rec);
  (st.newClosed = st.newClosed || []).push(rec);
  if (st.closed.length > KEEP_CLOSED) st.closed.length = KEEP_CLOSED;
  if (frac >= 0.999) st.positions = st.positions.filter(function (x) { return x !== p; });
  else {
    p.qty *= 1 - frac; p.entryFee *= 1 - frac;
    if (p.market === "spot") p.cost *= 1 - frac;
    else { p.margin *= 1 - frac; if (p.margin0 != null) p.margin0 *= 1 - frac; p.funding = (p.funding || 0) * (1 - frac); }
  }
  return rec;
}

function closeText(rec, st) {
  const what = rec.market === "spot" ? "Vendí " + (rec.partial ? "parte de " : "") + rec.symbol + " (spot)" : "Cerré " + (rec.partial ? "parte del " : "el ") + (rec.side === "short" ? "corto" : "largo") + " x" + rec.lev + " en " + rec.symbol;
  const title = (rec.reason === "liquidación" ? "💥 Me liquidaron: " : rec.reason === "stop" ? "🛑 Stop: " : rec.reason === "objetivo" ? "🎯 Objetivo: " : "") + what + " " + sgnUsd(rec.pnl);
  const lines = [];
  if (rec.reason === "liquidación") lines.push("El precio llegó a " + px(rec.exit) + ", mi precio de liquidación. Perdí el margen de esa posición: " + usd(rec.invested) + ".");
  else lines.push("Entré a " + px(rec.entry) + " y salí a " + px(rec.exit) + ". Resultado: " + sgnUsd(rec.pnl) + " (" + pct(rec.pnlPct) + " sobre " + usd(rec.invested) + (rec.market === "spot" ? " invertidos" : " de margen") + "), comisiones incluidas" + (rec.funding ? " (y " + sgnUsd(-rec.funding) + " de financiamiento)" : "") + ".");
  if (rec.reason === "stop") lines.push("Tocó el stop que había puesto.");
  if (rec.reason === "objetivo") lines.push("Llegó al objetivo que había puesto.");
  if (rec.whyClose) lines.push("Por qué lo hice: " + rec.whyClose);
  if (rec.sourcesClose && rec.sourcesClose.length) lines.push(sourcesText(rec.sourcesClose));
  if (rec.reason !== "orden" && rec.why) lines.push("Por qué había entrado: " + rec.why);
  lines.push("Efectivo: " + usd(st.cash) + ". La cartera vale " + usd(equity(st)) + ".");
  return { kind: "demo", title: title, text: lines.join("\n\n") };
}

// ---------- Precio real de la copia en BingX demo ----------
// Cambia el precio de entrada de un futuro abierto, con la misma cantidad: el margen, la comisión y la liquidación se
// recalculan como en BingX (margen = cantidad × entrada / apalancamiento) y la diferencia sale del efectivo.
function setEntry(st, p, price) {
  const m0 = p.margin0 != null ? p.margin0 : p.margin;
  const fee = p.qty * price * FEE.futuros;
  let dm = p.qty * price / p.lev - m0;
  if (dm + fee - p.entryFee > st.cash) dm = 0; // sin efectivo para más margen: cambia solo la entrada
  st.cash -= dm + fee - p.entryFee;
  p.entry = price; p.entryFee = fee; p.margin += dm; p.margin0 = m0 + dm;
  p.liq = liqOf(p);
}
// Lo mismo con el precio de salida de una operación ya cerrada.
function setExit(st, rec, price) {
  const d = rec.side === "short" ? -1 : 1;
  const dFee = rec.qty * (price - rec.exit) * FEE.futuros;
  const dPnl = rec.qty * (price - rec.exit) * d - dFee;
  st.cash += dPnl;
  rec.exit = price; rec.fees = r2(rec.fees + dFee); rec.pnl = r2(rec.pnl + dPnl);
  rec.pnlPct = rec.invested ? r2(rec.pnl / rec.invested * 100) : 0;
}
// fills: lo que la copia ejecutó en esta revisión ([{ id, kind: "open" | "close", price, qty, at }]). La página se queda
// con ese precio, así coincide con BingX demo. Devuelve las que cambió, para el aviso.
async function applyFills(fills, nowMs) {
  const out = {};
  if (!fills || !fills.length) return out;
  const st = await load(nowMs);
  for (const f of fills) {
    if (!(f.price > 0)) continue;
    const near = function (ref) { return ref > 0 && Math.abs(f.price / ref - 1) <= FILL_MAX_DIFF; };
    if (f.kind === "open") {
      const p = st.positions.find(function (x) { return x.id === f.id; });
      if (!p || p.market !== "futuros" || f.at - p.openedAt > FILL_MAX_LAG || !near(p.entry)) continue;
      setEntry(st, p, f.price);
      out[f.id] = { kind: "open" };
    } else if (f.kind === "exit") {
      // BingX demo cerró la copia por su cuenta (tocó el stop del 30% o se cerró porque ya perdía más): la página la cierra
      // igual, al precio de allá, para que las dos carteras sigan idénticas (pedido de Agus del 21/12).
      const p = st.positions.find(function (x) { return x.id === f.id; });
      if (!p || p.market !== "futuros") continue;
      const rec = closePos(st, p, 1, f.price, f.at || nowMs, f.reason === "orden" ? "orden" : "stop", f.why || "Se cerró en tu BingX demo.");
      rec.bxFill = true;
      out[f.id] = { kind: "exit", pnl: rec.pnl, rec: rec };
    } else {
      // Una sola operación cerrada en estos minutos y sin corregir; si hubo varias partes juntas no se sabe cuál corregir. En una
      // liquidación se pierde el margen, sea cual sea el precio.
      const recs = st.closed.filter(function (c) { return c.posId === f.id && !c.bxFill && f.at - c.closedAt >= 0 && f.at - c.closedAt <= FILL_MAX_LAG; });
      const rec = recs.length === 1 ? recs[0] : null;
      if (!rec || rec.market !== "futuros" || rec.reason === "liquidación" || rec.reason === "reseteo" || !near(rec.exit)) continue;
      setExit(st, rec, f.price);
      rec.bxFill = true; // ya tiene el precio de la demo
      (st.newClosed = st.newClosed || []).push(rec);
      out[f.id] = { kind: "close", pnl: rec.pnl };
    }
  }
  if (Object.keys(out).length) { touchDay(st, nowMs).end = r2(equity(st)); await save(st, nowMs); }
  return out;
}
function fixEntries(st, nowMs, out) {
  Object.keys(ENTRY_FIXES).forEach(function (id) {
    if (st.fixed && st.fixed[id]) return;
    const p = st.positions.find(function (x) { return x.id === id; });
    if (!p) return;
    setEntry(st, p, ENTRY_FIXES[id]);
    (st.fixed = st.fixed || {})[id] = nowMs;
    out.changed = true;
  });
}

// ---------- Órdenes ----------
function validOpen(o) {
  const market = o.market === "spot" ? "spot" : o.market === "futuros" ? "futuros" : null;
  if (!market) return "market tiene que ser \"futuros\"";
  // Regla de Agus desde el 15/12/2026: solo futuros. Las posiciones en spot de antes solo se cierran o se ajustan.
  if (market === "spot") return "regla de Agus: no se abren posiciones en spot, solo futuros";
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
    // No se abre lo que el BingX real no deja operar en este momento.
    if (!(await realOpen(perp, nowMs))) return { wait: "mercado cerrado en BingX para " + perp };
  }
  const amount = +o.usd;
  const notional = amount * lev;
  const fee = notional * FEE[market];
  if (amount + fee > st.cash + 1e-6) return { reject: "no me alcanza el efectivo: quería usar " + usd(amount + fee) + " y tengo " + usd(st.cash) };
  st.cash -= amount + fee;
  const p = {
    id: String(o.id), market: market, side: side, symbol: sym, name: name, asset: asset, perp: perp, perpKey: perpKey, lev: lev,
    qty: notional / price, entry: price, entryFee: fee, openedAt: nowMs, last: price, lastAt: nowMs,
    stop: +o.stop > 0 ? +o.stop : null, target: +o.target > 0 ? +o.target : null, why: clean(o.why), horizon: clean(o.horizon, 60), sources: cleanSources(o.sources), risk: /^(bajo|medio|alto)$/.test(o.risk) ? o.risk : null,
    tipo: TIPOS.indexOf(o.tipo) >= 0 ? o.tipo : null, soloPrueba: o.solo_prueba === true || (o.risk === "alto" && o.real !== true), real: o.real === true, sector: o.sector ? clean(o.sector, 40).toLowerCase() : null, balance: o.balance ? clean(o.balance, 12) : null
  };
  if (market === "spot") p.cost = amount; else { p.margin = amount; p.margin0 = amount; p.funding = 0; p.liq = calc.liqPrice(price, lev, side === "long"); }
  p.checkAt = nowMs;
  st.positions.push(p);
  const lines = [];
  if (market === "spot") lines.push("Compré " + n2(p.qty, p.qty < 10 ? 4 : 2) + " de " + sym + (name && name !== sym ? " (" + name + ")" : "") + " a " + px(price) + ": invertí " + usd(amount) + ".");
  else lines.push("Abrí un " + (side === "short" ? "corto" : "largo") + " x" + lev + " en el perpetuo " + perp + " de BingX a " + px(price) + ". Margen " + usd(amount) + " → posición de " + usd(notional) + ". Margen aislado; liquidación en " + px(p.liq) + " (" + n2(Math.abs(p.liq / price - 1) * 100, 1) + "% en contra).");
  if (p.stop || p.target) lines.push((p.stop ? "Stop: " + px(p.stop) + ". " : "Sin stop. ") + (p.target ? "Objetivo: " + px(p.target) + "." : "Sin objetivo."));
  if (p.risk) lines.push("Riesgo: " + p.risk + (p.risk === "alto" && p.market === "futuros" && !p.stop ? " (sin stop: si va mal, se puede perder el margen entero, " + usd(amount) + ")" : "") + ".");
  if (p.risk === "alto" && p.real && !p.soloPrueba) lines.push("Es de riesgo alto, pero la copio en tu cuenta real a la mitad del tamaño (si está conectada).");
  if (p.soloPrueba) lines.push("Es de las arriesgadas: queda solo en la cartera de prueba y en BingX demo, no se copia en tu cuenta real.");
  if (p.horizon) lines.push("Plazo pensado: " + p.horizon + ".");
  if (p.why) lines.push("Por qué lo hice: " + p.why);
  if (p.sources.length) lines.push(sourcesText(p.sources));
  lines.push("Efectivo que me queda: " + usd(st.cash) + ". La cartera vale " + usd(equity(st)) + ".");
  const title = (p.tipo === "balance" ? "Balance · " : "") + (market === "spot" ? "Compré " + sym + " (spot)" : "Abrí un " + (side === "short" ? "corto" : "largo") + " x" + lev + " en " + sym);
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
    if (!(await realOpen(p.perp, nowMs))) return { wait: "mercado cerrado en BingX para " + p.perp };
    const m = maps && maps.bingx && maps.bingx[p.perpKey];
    if (!m || stale(maps)) return { wait: "BingX no respondió" };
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

// ---------- Órdenes a un precio ----------
// Una apertura con "entry" (precio), "trigger" ("baja": entra cuando baja hasta ahí; "sube": cuando sube hasta ahí) y
// "expires" (vencimiento) queda esperando. El servidor la mira cada minuto y, cuando se cumple, abre al precio de ese
// momento, igual que cualquier otra (y así se copia en BingX). Las de acciones se cumplen solo con Wall Street abierto,
// salvo "fuera_de_rueda": true. Pedido de Agus del 22/12/2026.
function condError(o, at) {
  const e = +o.entry, exp = Date.parse(o.expires || "");
  if (!(e > 0)) return "el precio de entrada no es válido";
  if (o.trigger !== "baja" && o.trigger !== "sube") return "falta \"trigger\": \"baja\" o \"sube\"";
  if (!(exp > at) || exp - at > COND_MAX_AGE + 60000) return "\"expires\" tiene que ser una fecha de hasta 7 días";
  const d = o.side === "short" ? -1 : 1;
  if (+o.stop > 0 && (e - o.stop) * d <= 0) return "el stop está del lado equivocado del precio de entrada";
  if (+o.target > 0 && (o.target - e) * d <= 0) return "el objetivo está del lado equivocado del precio de entrada";
  return null;
}
function condName(o) { return (o.side === "short" ? "corto" : "largo") + " x" + Math.round(+o.lev || 1) + " en " + String(o.symbol).toUpperCase(); }
function condText(o) { return (o.trigger === "baja" ? "si baja a " : "si sube a ") + px(+o.entry); }
// ¿Se cumplió? Devuelve { hit } o { why } con el motivo por el que sigue esperando.
function condCheck(st, o, price, nowMs) {
  const e = +o.entry, d = o.side === "short" ? -1 : 1, down = o.trigger === "baja";
  if (o.asset !== "cripto" && o.fuera_de_rueda !== true) {
    const S = sg(), now = S.ny(nowMs);
    if (!S.isTradingDay(now.date) || now.mins < 575 || now.mins >= S.closeMin(now.date)) return { why: "espera que abra Wall Street" };
  }
  if (down ? price > e : price < e) return { why: "todavía no llegó al precio" };
  if (Math.abs(price / e - 1) > COND_SLIP) return { why: "el precio pasó de largo; espero que vuelva cerca" };
  if (+o.stop > 0 && (price - o.stop) * d <= 0) return { why: "el precio ya está del otro lado del stop" };
  const amount = +o.usd, fee = amount * Math.round(+o.lev || 1) * FEE.futuros;
  if (amount + fee > st.cash) return { why: "se cumplió, pero no alcanza el efectivo" };
  if (amount > equity(st) * MAX_SHARE) return { why: "pasaría el 35% de la cartera" };
  const sec = String(o.sector || "").trim().toLowerCase(), side = o.side === "short" ? "short" : "long";
  if (sec && !o.sector_ok && st.positions.filter(function (p) { return p.side === side && (p.sector || require("./_sectores").of(p.symbol)) === sec; }).length >= MAX_SAME) return { why: "ya hay " + MAX_SAME + " posiciones iguales en ese sector" };
  return { hit: true };
}
async function execCond(st, o, at, nowMs, maps, out) {
  st.waiting = st.waiting || {};
  let w = st.waiting[o.id];
  if (!w) {
    const err = validOpen(o) || condError(o, at);
    if (err) return { reject: err };
    let pf;
    try { pf = await perpFor(String(o.symbol).toUpperCase(), o.asset === "cripto" ? "cripto" : "accion", maps); }
    catch (e) { return /no tiene perpetuo/.test(e.message) ? { reject: e.message } : Date.parse(o.expires) <= nowMs ? { expired: true } : { wait: e.message }; }
    w = st.waiting[o.id] = { id: o.id, at: nowMs, key: pf.key, why: null, symbol: String(o.symbol).toUpperCase(), name: pf.name, asset: o.asset === "cripto" ? "cripto" : "accion", side: o.side === "short" ? "short" : "long", lev: Math.round(+o.lev || 1), usd: +o.usd, entry: +o.entry, trigger: o.trigger, expires: Date.parse(o.expires), stop: +o.stop > 0 ? +o.stop : null, target: +o.target > 0 ? +o.target : null, sector: o.sector || null, tipo: o.tipo || null, risk: o.risk || null, real: o.real === true, soloPrueba: o.solo_prueba === true || (o.risk === "alto" && o.real !== true), text: clean(o.why) };
    out.changed = true;
    out.messages.push({ kind: "demo", title: (w.tipo === "balance" ? "Balance · " : "") + "Dejé una orden: " + condName(o) + " " + condText(o), text: "Ahora vale " + px(pf.price) + ". Si se cumple, abro con " + usd(+o.usd) + " de margen." + (w.stop ? " Stop: " + px(w.stop) + "." : " Sin stop.") + (w.target ? " Objetivo: " + px(w.target) + "." : "") + " Vence el " + new Date(w.expires).toLocaleString("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) + "." + (o.why ? "\n\nPor qué: " + clean(o.why) : "") });
  }
  if (nowMs >= w.expires) return { expired: true };
  const m = maps && maps.bingx && maps.bingx[w.key];
  if (!m || stale(maps)) return { wait: "BingX no respondió" };
  w.price = m.price;
  const c = condCheck(st, o, m.price, nowMs);
  if (!c.hit) return { wait: c.why };
  const r = await execOpen(st, o, nowMs, maps);
  if (r.message) { r.message.title = "Se cumplió mi orden: " + r.message.title.charAt(0).toLowerCase() + r.message.title.slice(1); r.message.text = "Había dejado esta orden para entrar " + condText(o) + ".\n\n" + r.message.text; }
  return r;
}
function execCancel(st, o, nowMs) {
  const w = (st.waiting || {})[o.order];
  if (!w) return { reject: "no tengo esa orden esperando (" + (o.order || "?") + ")" };
  delete st.waiting[o.order];
  st.done[o.order] = { at: nowMs, status: "cancelada" };
  return { message: { kind: "demo", title: "Cancelé la orden de " + condName(w), text: "Era para entrar " + condText(w) + "." + (o.why ? "\n\nPor qué lo hice: " + clean(o.why) : "") } };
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
    const cond = action === "open" && o.entry != null;
    if (cond) {
      try { r = await execCond(st, o, at, nowMs, maps, out); } catch (e) { r = { wait: String(e && e.message || e) }; }
      const w = (st.waiting || {})[o.id];
      if (r.expired) {
        if (w) delete st.waiting[o.id];
        st.done[o.id] = { at: nowMs, status: "vencida" }; out.changed = true;
        out.messages.push({ kind: "demo", title: "Venció la orden de " + condName(o), text: "Era para entrar " + condText(o) + " y no se cumplió" + (w && w.why && w.why !== "todavía no llegó al precio" ? " (" + w.why + ")" : "") + ". No abrí nada." });
        continue;
      }
      if (r.wait) { if (w && w.why !== r.wait) { w.why = r.wait; out.changed = true; } out.pending.push({ id: o.id, why: r.wait }); continue; }
      if (w) delete st.waiting[o.id];
    } else
    try {
      r = action === "open" ? await execOpen(st, o, nowMs, maps) : action === "close" ? await execClose(st, o, nowMs, maps) : action === "adjust" ? execAdjust(st, o) : action === "cancel" ? execCancel(st, o, nowMs) : { reject: "acción desconocida: " + action };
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
  // Órdenes comunes que esperan (mercado cerrado): se muestran en la página junto con las que esperan un precio.
  st.queued = out.pending.filter(function (x) { return !(st.waiting || {})[x.id]; }).slice(0, 20);
  // Una orden que ya no está en el archivo no puede quedar esperando.
  Object.keys(st.waiting || {}).forEach(function (k) { if (doc && Array.isArray(doc.orders) && !list.some(function (o) { return o && o.id === k; })) { delete st.waiting[k]; out.changed = true; } });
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
      st.cash += it.usd; day.dep += it.usd; benchFlow(st, it.usd);
      st.deposits.push({ at: it.at || nowMs, date: arDate(nowMs), usd: it.usd, note: "depósito de Agus" });
      st.broke = false;
      out.messages.push({ kind: "demo", title: "Agus me depositó " + usd(it.usd), text: "Efectivo: " + usd(st.cash) + ". La cartera vale " + usd(equity(st)) + "." });
    } else if (it.type === "reset" && it.usd > 0) {
      // Se cierra todo al último precio conocido y la cartera queda con el monto que decidió Agus.
      st.positions.slice().forEach(function (p) { closePos(st, p, 1, p.last || p.entry, nowMs, "reseteo", "Agus reseteó la cartera"); });
      Object.keys(st.waiting || {}).forEach(function (k) { st.done[k] = { at: nowMs, status: "cancelada" }; });
      st.waiting = {};
      const diff = it.usd - st.cash;
      st.cash = it.usd; day.dep += diff; benchFlow(st, diff);
      st.deposits.push({ at: it.at || nowMs, date: arDate(nowMs), usd: r2(diff), resetTo: it.usd, note: "reseteo a " + usd(it.usd) + " (antes valía " + usd(before) + ")" });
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
      if (m && !stale(maps)) { p.last = m.price; p.lastAt = maps.bingxAt || nowMs; }
    } else if (!p.lastAt || nowMs - p.lastAt >= SPOT_REFRESH - 20000) spotSyms[p.symbol] = true;
  }
  const quotes = {};
  await Promise.all(Object.keys(spotSyms).map(async function (s) { try { quotes[s] = await spotQuote(s); } catch (e) { /* queda el último precio */ } }));
  // Futuros: velas de 1 minuto desde la revisión anterior (mechas) y financiamiento.
  const futs = st.positions.filter(function (p) { return p.market === "futuros" && p.perp; });
  const wick = {};
  await Promise.all(futs.map(async function (p) {
    const since = p.checkAt || p.openedAt;
    const n = Math.max(2, Math.min(60, Math.ceil((nowMs - since) / 60000) + 1));
    try { wick[p.id] = range(await perpBars(p.perp, n), since, 60000, p.openedAt); } catch (e) { wick[p.id] = null; }
    // Financiamiento: si venció desde la revisión anterior, se cobra o se paga con la tasa que estaba vigente.
    if (p.nextFunding && nowMs >= p.nextFunding && p.openedAt < p.nextFunding && p.nextFunding !== p.fundPaid && isFinite(p.fundRate)) {
      const pay = p.qty * (p.last || p.entry) * p.fundRate * dirOf(p); // positivo: lo pago yo
      p.margin -= pay; p.funding = (p.funding || 0) + pay;
      st.fundingTotal = (st.fundingTotal || 0) + pay;
      p.liq = liqOf(p);
      p.fundPaid = p.nextFunding;
      p.nextFunding = null;
      out.changed = true;
    }
    if (!p.nextFunding || !p.fundAt || nowMs - p.fundAt >= SPOT_REFRESH) {
      try { const f = await funding(p.perp); if (f) { p.fundRate = f.rate; p.nextFunding = f.next; p.fundAt = nowMs; } } catch (e) { /* se reintenta */ }
    }
  }));
  for (const p of st.positions.slice()) {
    let hi = p.last, lo = p.last;
    if (p.market === "spot") {
      const q = quotes[p.symbol];
      if (!q) continue; // sin precio nuevo, nada que revisar
      p.last = q.price; p.lastAt = nowMs; p.live = q.live;
      const r = range(q.bars, p.checkAt || p.openedAt, 5 * 60000, p.openedAt);
      hi = Math.max(q.price, r ? r.hi : q.price); lo = Math.min(q.price, r ? r.lo : q.price);
    } else {
      const r = wick[p.id];
      if (r) { hi = Math.max(p.last, r.hi); lo = Math.min(p.last, r.lo); }
    }
    const price = p.last;
    if (!(price > 0)) continue;
    p.checkAt = nowMs;
    const long = p.side !== "short";
    let reason = null, at = price;
    // Primero la liquidación; si en el mismo rato se tocaron el stop y el objetivo, se toma el stop (lo peor).
    if (p.market === "futuros" && (p.margin <= 0 || (long ? lo <= p.liq : hi >= p.liq))) { reason = "liquidación"; at = p.liq; }
    else if (p.market === "spot" && !p.live) continue; // con el mercado cerrado, el stop y el objetivo esperan
    else if (p.stop && (long ? lo <= p.stop : hi >= p.stop)) { reason = "stop"; at = (long ? price <= p.stop : price >= p.stop) ? price : p.stop; }
    else if (p.target && (long ? hi >= p.target : lo <= p.target)) { reason = "objetivo"; at = (long ? price >= p.target : price <= p.target) ? price : p.target; }
    if (!reason) continue;
    const rec = closePos(st, p, 1, at, nowMs, reason, "");
    out.messages.push(closeText(rec, st));
    out.changed = true;
  }
  const eq = equity(st);
  if (eq < 5 && !st.positions.length && !st.broke) {
    st.broke = true; out.changed = true;
    out.messages.push({ kind: "demo", title: "Me quedé sin capital", text: "La cartera vale " + usd(eq) + ". Para seguir, mandá /demo reset con el monto que quieras darme (por ejemplo /demo reset 1000). Antes de volver a operar voy a revisar qué salió mal." });
  }
}

// ---------- Contra el mercado ----------
// La misma plata que puso Agus (con cada depósito y reseteo, al precio de ese momento) metida en el S&P 500 (SPY) y en
// bitcoin, sin tocarla. Sirve para ver si las decisiones de Claude le ganan a quedarse quieto.
async function benchPrices(st, nowMs, maps) {
  const b = st.bench || {};
  if (b.at && nowMs - b.at < SPOT_REFRESH && b.spyPx && b.btcPx) return b;
  let spy = null, btc = null;
  try { spy = (await spotQuote("SPY")).price; } catch (e) { spy = null; }
  const bx = maps && maps.bingx && maps.bingx.BTC;
  if (bx && bx.price > 0) btc = bx.price;
  else { try { btc = (await spotQuote("BTC-USD")).price; } catch (e) { btc = null; } }
  if (spy) b.spyPx = spy;
  if (btc) b.btcPx = btc;
  if (spy || btc) b.at = nowMs;
  if (b.spyUnits == null && b.spyPx && b.btcPx) {
    // Primera vez: se arranca con todo lo depositado hasta ahora.
    const net = st.deposits.reduce(function (a, d) { return a + d.usd; }, 0);
    b.spyUnits = net / b.spyPx; b.btcUnits = net / b.btcPx; b.since = nowMs;
  }
  st.bench = b;
  return b;
}
function benchFlow(st, usdAmount) {
  const b = st.bench;
  if (!b || b.spyUnits == null) return;
  if (b.spyPx) b.spyUnits = Math.max(0, b.spyUnits + usdAmount / b.spyPx);
  if (b.btcPx) b.btcUnits = Math.max(0, b.btcUnits + usdAmount / b.btcPx);
}
function benchValues(st) {
  const b = st.bench;
  if (!b || b.spyUnits == null) return null;
  return { spy: r2(b.spyUnits * b.spyPx), btc: r2(b.btcUnits * b.btcPx), spyPx: b.spyPx, btcPx: b.btcPx };
}

// ---------- Meta: x2,25 en un año ----------
// Cada peso que pone Agus se tiene que multiplicar por 2,25 en el año siguiente a que llega: si deposita más, la meta crece en
// proporción (x2,25 de lo depositado) y ese depósito tiene su propio año. Un reseteo arranca la meta de cero con el
// monto nuevo.
const YEAR = 365 * 86400000;
function tranches(st) {
  let tr = [];
  st.deposits.forEach(function (d) {
    if (d.resetTo != null || /^reseteo/.test(d.note || "")) {
      const amt = d.resetTo != null ? d.resetTo : ((st.resets || []).filter(function (r) { return Math.abs(r.at - d.at) < 120000; })[0] || {}).usd;
      tr = amt > 0 ? [{ at: d.at, usd: amt }] : [];
    } else if (d.usd > 0) tr.push({ at: d.at, usd: d.usd });
  });
  return tr;
}
function goalAt(tr, t) {
  return tr.reduce(function (a, x) { return t < x.at ? a : a + x.usd * Math.pow(GOAL_X, Math.min(1, (t - x.at) / YEAR)); }, 0);
}
function goalOf(st, nowMs) {
  const tr = tranches(st);
  if (!tr.length) return null;
  const start = tr[0].at, end = Math.max.apply(null, tr.map(function (x) { return x.at; })) + YEAR;
  const base = tr.reduce(function (a, x) { return a + x.usd; }, 0);
  const expected = goalAt(tr, nowMs), target = base * GOAL_X;
  const eq = equity(st);
  const monthsLeft = Math.max(0.5, (end - nowMs) / (30.44 * 86400000));
  return {
    multiple: GOAL_X, start: start, end: end, base: r2(base), target: r2(target), expected: r2(expected),
    deposits: tr.map(function (x) { return { at: x.at, usd: r2(x.usd), by: x.at + YEAR }; }),
    vsPct: expected > 0 ? r2((eq / expected - 1) * 100) : null, progress: r2(Math.max(0, Math.min(1, (nowMs - start) / (end - start))) * 100),
    needMonthly: eq > 0 ? r2((Math.pow(target / eq, 1 / monthsLeft) - 1) * 100) : null
  };
}
// Camino de la meta para cada día del gráfico (al final de cada día, hora de Argentina).
function goalPath(st, days) {
  const tr = tranches(st);
  return days.map(function (d) { return tr.length ? r2(goalAt(tr, Date.parse(d.date + "T23:59:00-03:00"))) : null; });
}

// ---------- Boletín de la semana (domingos a la noche, hora de Argentina) ----------
function arParts(ms) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: "America/Argentina/Buenos_Aires", weekday: "short", hour: "2-digit", hour12: false }).formatToParts(new Date(ms));
  const g = function (t) { const p = f.find(function (x) { return x.type === t; }); return p ? p.value : ""; };
  return { wd: g("weekday"), hour: parseInt(g("hour"), 10) % 24 };
}
function dayList(st) { return Object.keys(st.days).sort().map(function (d) { const x = st.days[d]; return Object.assign({ date: d, pnl: x.end - x.start - x.dep }, x); }); }
// Caída más grande desde un máximo, medida sobre el rendimiento (sin contar la plata que entra o sale).
function drawdown(days) {
  let idx = 1, peak = 1, worst = 0;
  days.forEach(function (d) {
    const base = d.start + Math.max(0, d.dep);
    if (base > 0) idx *= 1 + d.pnl / base;
    peak = Math.max(peak, idx);
    worst = Math.max(worst, 1 - idx / peak);
  });
  return worst * 100;
}
function weekly(st, nowMs, lessons) {
  const today = arDate(nowMs);
  const from = new Date(Date.parse(today + "T12:00:00Z") - 6 * 86400000).toISOString().slice(0, 10);
  const all = dayList(st), wk = all.filter(function (d) { return d.date >= from; });
  const before = all.filter(function (d) { return d.date < from; }).pop();
  const pnl = wk.reduce(function (a, d) { return a + d.pnl; }, 0);
  const base = wk.length ? wk[0].start + wk.reduce(function (a, d) { return a + Math.max(0, d.dep); }, 0) : 0;
  const L = [];
  L.push("Valgo " + usd(equity(st)) + ". En la semana: " + sgnUsd(pnl) + (base > 0 ? " (" + pct(pnl / base * 100) + ")" : "") + ".");
  const b = st.bench, startSpy = before && before.spyPx || (wk[0] && wk[0].spyPx), startBtc = before && before.btcPx || (wk[0] && wk[0].btcPx);
  if (b && b.spyPx && startSpy && b.btcPx && startBtc) {
    const sp = (b.spyPx / startSpy - 1) * 100, bt = (b.btcPx / startBtc - 1) * 100, me = base > 0 ? pnl / base * 100 : 0;
    L.push("Contra el mercado: el S&P 500 hizo " + pct(sp) + " y bitcoin " + pct(bt) + ". " + (me >= sp ? "Le gané al S&P por " + n2(me - sp, 1) + " puntos." : "Quedé " + n2(sp - me, 1) + " puntos abajo del S&P."));
  }
  const fromMs = Date.parse(from + "T03:00:00Z");
  const cl = (st.closed || []).filter(function (c) { return c.closedAt >= fromMs && c.reason !== "reseteo"; });
  if (cl.length) {
    const w = cl.filter(function (c) { return c.pnl > 0; }), l = cl.filter(function (c) { return c.pnl < 0; });
    const avg = function (a) { return a.length ? a.reduce(function (x, c) { return x + c.pnl; }, 0) / a.length : 0; };
    L.push("Cerré " + cl.length + (cl.length === 1 ? " operación" : " operaciones") + ": " + w.length + " ganadas (promedio " + sgnUsd(avg(w)) + ") y " + l.length + " perdidas (promedio " + sgnUsd(avg(l)) + ")." + (cl.filter(function (c) { return c.reason === "liquidación"; }).length ? " Me liquidaron " + cl.filter(function (c) { return c.reason === "liquidación"; }).length + "." : ""));
    const best = cl.slice().sort(function (a, c) { return c.pnl - a.pnl; })[0], worst = cl.slice().sort(function (a, c) { return a.pnl - c.pnl; })[0];
    const nm = function (c) { return c.symbol + " " + (c.market === "spot" ? "spot" : (c.side === "short" ? "corto" : "largo") + " x" + c.lev); };
    if (cl.length > 1) L.push("Mejor: " + nm(best) + " " + sgnUsd(best.pnl) + ". Peor: " + nm(worst) + " " + sgnUsd(worst.pnl) + ".");
    const by = {};
    cl.forEach(function (c) { const k = c.risk || "sin marcar"; (by[k] = by[k] || []).push(c); });
    L.push("Por riesgo: " + ["bajo", "medio", "alto", "sin marcar"].filter(function (k) { return by[k]; }).map(function (k) { return k + " " + sgnUsd(by[k].reduce(function (a, c) { return a + c.pnl; }, 0)) + " en " + by[k].length; }).join("; ") + ".");
  } else L.push("No cerré ninguna operación esta semana.");
  if (st.positions.length) {
    const u = st.positions.reduce(function (a, p) { return a + upnl(p, p.last || p.entry) - p.entryFee - (p.funding || 0); }, 0);
    L.push("Abiertas: " + st.positions.length + ", con " + sgnUsd(u) + " sin realizar.");
  }
  L.push("Caída más grande desde un máximo: " + n2(drawdown(all), 1) + "% desde el comienzo; " + n2(drawdown(wk), 1) + "% esta semana." + (st.fundingTotal ? " Financiamiento neto pagado desde el comienzo: " + usd(st.fundingTotal) + "." : ""));
  const g = goalOf(st, nowMs);
  if (g) L.push("Meta: " + usd(g.target) + " (al " + new Date(g.end).toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" }) + "): a esta altura tendría que valer " + usd(g.expected) + "; voy " + (g.vsPct >= 0 ? n2(g.vsPct, 1) + "% adelante" : n2(-g.vsPct, 1) + "% atrás") + ". Para llegar necesito " + n2(g.needMonthly, 1) + "% por mes desde ahora.");
  const lines = String(lessons || "").split("\n").filter(function (x) { const m = /^\s*-\s*(\d{4}-\d{2}-\d{2})/.exec(x); return m && m[1] >= from && m[1] <= today; }).map(function (x) { return x.replace(/^\s*-\s*/, "• "); });
  if (lines.length) L.push("Lo que aprendí:\n" + lines.slice(-6).join("\n"));
  return { kind: "demo", title: "Mi semana: " + sgnUsd(pnl) + (base > 0 ? " (" + pct(pnl / base * 100) + ")" : ""), text: L.join("\n\n") };
}

// Lo que corre /api/rapid cada minuto.
async function step(opts) {
  const nowMs = opts.nowMs;
  const out = { messages: [], pending: [], changed: false };
  if (!store.enabled()) return out;
  const st = await load(nowMs);
  if (!st.savedAt) out.changed = true;
  touchDay(st, nowMs);
  await benchPrices(st, nowMs, opts.maps);
  await drainInbox(st, nowMs, out);
  fixEntries(st, nowMs, out);
  await processOrders(st, opts.orders, nowMs, opts.maps, out);
  await markToMarket(st, nowMs, opts.maps, out);
  const day = touchDay(st, nowMs);
  day.end = r2(equity(st));
  const bv = benchValues(st);
  if (bv) { day.spy = bv.spy; day.btc = bv.btc; day.spyPx = bv.spyPx; day.btcPx = bv.btcPx; }
  // Boletín de la semana: domingos desde las 20 de Argentina, una vez.
  const ap = arParts(nowMs);
  if (ap.wd === "Sun" && ap.hour >= 20 && st.lastWeekly !== arDate(nowMs)) {
    let lessons = "";
    if (opts.lessonsFile) { try { lessons = await require("fs").promises.readFile(opts.lessonsFile, "utf8"); } catch (e) { lessons = ""; } }
    out.messages.push(weekly(st, nowMs, lessons));
    st.lastWeekly = arDate(nowMs); out.changed = true;
  }
  if (out.changed || nowMs - (st.savedAt || 0) >= SAVE_EVERY) await save(st, nowMs);
  out.equity = r2(equity(st));
  out.positions = st.positions.length;
  out.benchPx = st.bench && st.bench.spyPx && st.bench.btcPx ? { spy: st.bench.spyPx, btc: st.bench.btcPx } : null; // para comparar la cuenta real con el mercado (_real.js)
  out.positionsList = st.positions; // para el espejo en la cuenta demo de BingX (_espejo.js)
  return out;
}

// ---------- Para la página y para las revisiones de Claude ----------
function view(st, nowMs) {
  if (!st) return { enabled: store.enabled(), started: false };
  const eq = equity(st);
  const days = Object.keys(st.days).sort().map(function (d) { const x = st.days[d]; return { date: d, start: r2(x.start), end: r2(x.end), dep: r2(x.dep), pnl: r2(x.end - x.start - x.dep), spy: x.spy != null ? x.spy : null, btc: x.btc != null ? x.btc : null }; });
  goalPath(st, days).forEach(function (v, i) { days[i].goal = v; });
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
    const price = p.last || p.entry, u = upnl(p, price) - p.entryFee - (p.funding || 0), inv = invested(p);
    return {
      id: p.id, market: p.market, side: p.side, symbol: p.symbol, name: p.name, asset: p.asset, perp: p.perp, lev: p.lev,
      qty: r6(p.qty), entry: p.entry, price: price, priceAt: p.lastAt, invested: r2(inv), notional: r2(p.qty * price), value: r2(posValue(p, price)),
      pnl: r2(u), pnlPct: inv ? r2(u / inv * 100) : 0, liq: p.liq ? r2(p.liq) : null, liqDistPct: p.liq ? r2(Math.abs(p.liq / price - 1) * 100) : null,
      stop: p.stop, target: p.target, openedAt: p.openedAt, why: p.why, sources: p.sources || [], risk: p.risk || null, tipo: p.tipo || null, sector: p.sector || null, balance: p.balance || null, soloPrueba: !!p.soloPrueba, real: !!p.real,
      funding: r2(p.funding || 0), fundRate: isFinite(p.fundRate) ? p.fundRate : null, nextFunding: p.nextFunding || null, horizon: p.horizon || "", fees: r2(p.entryFee)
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
    // Órdenes que esperan un precio, las que esperan que abra el mercado y en qué terminaron las que no abrieron nada.
    pending: Object.keys(st.waiting || {}).map(function (k) { return st.waiting[k]; }).sort(function (a, b) { return a.at - b.at; }), queued: st.queued || [],
    notOpened: Object.keys(st.done).filter(function (k) { return /^(vencida|cancelada)$/.test(st.done[k].status); }).map(function (k) { return { id: k, at: st.done[k].at, status: st.done[k].status }; }),
    bench: (function () {
      const bv = benchValues(st);
      if (!bv) return null;
      const mk = function (v) { return { value: v, pnl: r2(v - depTotal), pct: depTotal > 0 ? r2((v - depTotal) / depTotal * 100) : null }; };
      return { spy: mk(bv.spy), btc: mk(bv.btc), since: st.bench.since };
    })(),
    goal: goalOf(st, nowMs),
    drawdown: r2(drawdown(dayList(st))), fundingTotal: r2(st.fundingTotal || 0),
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
  // Copia en la demo de BingX: precio de entrada allá, si ahora se puede operar ese contrato y a qué precio se cerró.
  if (v.started && await espejo.enabled().catch(function () { return false; })) {
    try {
      const bx = await espejo.viewInfo();
      for (const p of v.positions || []) {
        if (p.market !== "futuros" || !p.perp) continue;
        const m = bx.pos[p.id], f = bx.failed[p.id];
        p.bx = { copied: !!m, entry: m && m.price || null, stop: m && m.stopPrice || null, stopLive: m && bx.stops.seen && bx.stops.seen[p.id] ? bx.stops.seen[p.id].price : null, stopCheckedAt: m && bx.stops.at || null, stopErr: m && !m.stopPrice && m.stopErrMsg || null, waitingOpen: !!(f && f.waiting && !m), notCopied: f && f.final ? f.why : (!m && bx.since && p.openedAt < bx.since ? "abierta antes de conectar la demo" : null), open: await espejo.demoOpen(p.perp, nowMs) };
      }
      (v.closed || []).forEach(function (c) {
        if (c.market !== "futuros" || !c.posId || (bx.since && c.openedAt < bx.since)) return;
        const hit = bx.log.filter(function (l) { return l.posId === c.posId && l.at >= c.closedAt - 60000; }).sort(function (a, b) { return a.at - b.at; })[0];
        if (hit) c.bx = { exit: hit.price, at: hit.at, entry: hit.entry };
        else if (bx.pos[c.posId] && bx.pos[c.posId].waitClose) c.bx = { pending: true };
      });
    } catch (e) { /* sin dato de la copia */ }
  }
  return v;
}

// Desde el bot: plata nueva o reseteo (se aplica en la próxima revisión de /api/rapid, en menos de un minuto).
async function enqueue(item) { await store.cmd(["LPUSH", INBOX, JSON.stringify(Object.assign({ at: Date.now() }, item))]); }

module.exports = { step: step, applyFills: applyFills, sgnUsd: sgnUsd, view: view, getView: getView, enqueue: enqueue, equity: equity, fresh: fresh, arDate: arDate, usd: usd, KEY: KEY, INBOX: INBOX, MAX_LEV: MAX_LEV,
  // Las cuentas, para las carteras de comparación (_carteras.js).
  core: { FEE: FEE, equity: equity, closePos: closePos, touchDay: touchDay, markToMarket: markToMarket, benchPrices: benchPrices, benchValues: benchValues, perpFor: perpFor, spotQuote: spotQuote, realOpen: realOpen, arParts: arParts },
  _test: { condCheck: condCheck, condError: condError, processOrders: processOrders, closePos: closePos, upnl: upnl, execOpen: execOpen, perpFor: perpFor, spotQuote: spotQuote } };
