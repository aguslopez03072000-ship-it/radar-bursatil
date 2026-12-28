// Copia de la cartera de Claude en la cuenta REAL de BingX de Agus (plata de verdad). Empieza con "_": no es ruta.
//
// Pedido de Agus del 21/12/2026: replicar en su BingX real las posiciones en futuros que Claude abre en la página, con
// 200 USDT. Cada minuto, después de la cartera de prueba (_demo.js) y de la copia en la demo (_espejo.js):
//   - posición nueva en la página → la abre en BingX real, al TAMAÑO PROPORCIONAL a la cuenta real (si la cartera de la
//     página vale US$2.000 y la cuenta real 200 USDT, copia el 10%), con el mismo lado, apalancamiento y margen aislado;
//   - le pone en BingX un STOP de verdad (orden en el exchange, no depende de este servidor): el stop de la página o, si
//     queda más lejos o no tiene, el que pierde el 30% del margen de esa posición (regla de Agus del 21/12; primero fue 15%);
//   - cierre total o parcial en la página → cierra lo mismo en BingX real y cancela el stop si ya no hace falta.
// Cada orden de mercado se anota antes de mandarla y no se repite si no se sabe si entró (ver _ordenes.js).
//
// Las operaciones con "solo_prueba" NO se copian acá. Las de riesgo "alto" se copian solo si la orden lleva "real": true
// (criterio de Claude en cada caso; pedido de Agus del 26/12/2026, antes no se copiaba ninguna), y con cuidado: a la MITAD
// del tamaño proporcional y sin que el margen de todas las de riesgo alto juntas pase el 15% de la cuenta.
//
// PROTECCIONES (además del stop en el exchange):
//   - FRENO: si la cuenta real baja de "floor" (100 USDT por defecto), no se abre nada más y se avisa. Se frena a mano desde la pestaña Real (con contraseña, ver _candado.js) o con /frenar si todavía no hay contraseña.
//   - FRENO DEL DÍA: si en el día (hora de Argentina) la cuenta pierde 8% o más, contando lo abierto y sin contar
//     depósitos ni retiros, no se abre nada más hasta el día siguiente. Lo abierto sigue con su stop.
//   - Topes: margen de una posición ≤ 35% de la cuenta; margen total ≤ 97%, o sea toda la cuenta menos un resto para comisiones (la copia que no entra se achica); apalancamiento ≤ 5; hasta 8 aperturas por día.
//   - La clave se rechaza si tiene permiso de retiro o de transferencia, o si no está limitada a una IP.
//   - Solo copia las posiciones que se abran desde que se conecta (las anteriores quedan solo en la página).

const crypto = require("crypto");
const store = require("./_store");
const tg = require("./_telegram");
const stops = require("./_stops");
const candado = require("./_candado");
const ordenes = require("./_ordenes");

const HOST = "https://open-api.bingx.com";
const PERM_PATH = "/openApi/v1/account/apiPermissions";
const SERVER_IP = "157.151.157.152";
const KEY = "radar:real";            // estado: posiciones copiadas, fallas, registro
const CONF = "radar:real:conf";      // { paused, floor }
const CRED = "radar:real:clave";     // clave cifrada
const MAX_TRIES = 4;
const MAX_LEV = 5;
const MAX_POS_SHARE = 0.35;          // margen de una posición / cuenta
const MAX_TOTAL_SHARE = 0.97;        // margen total / cuenta: toda, menos un resto para comisiones. Agus sacó el tope de 60% el 22/12/2026 y quiere volver a ponerlo cuando sume más plata
const MIN_FIT = 0.25;                // si no entra ni un cuarto de la copia, no se abre
const MAX_DAY_LOSS = 0.08;           // pérdida del día desde la que no se abre nada más hasta mañana
const MAX_OPENS_DAY = 8;
const RISKY_SCALE = 0.5;            // las de riesgo alto se copian a la mitad del tamaño proporcional
const MAX_RISKY_SHARE = 0.15;       // margen de todas las de riesgo alto juntas / cuenta
const MAX_SCALE = 0.5;               // nunca más de la mitad del tamaño de la página
const PROTECT_LOSS = 0.30;           // regla de Agus (21/12): cerrar si se pierde el 30% del margen o más
const RULE = "loss30";                // si cambia la regla, se vuelven a poner los stops de lo abierto
const DEFAULT_FLOOR = 100;           // USDT
const GIVE_UP = 86400000;            // cuánto se sigue preguntando por una apertura sin confirmar

// ---------- uno por vez ----------
// step() y closeAll() corren en el mismo proceso y cambian el mismo estado: nunca a la vez.
let queue = Promise.resolve();
function exclusive(fn) { const run = queue.then(fn); queue = run.catch(function () {}); return run; }
let halted = null;      // "cerrar todo" pidió frenar: vale aunque la memoria no lo haya podido guardar
let haltSaved = false;  // ese freno ya quedó en la memoria
let known = null;       // último estado leído, por si la memoria no responde
let pending = null;     // estado que "cerrar todo" no pudo guardar
let SLOW_MS = 10000;    // desde cuándo se avisa que "cerrar todo" está esperando

// ---------- clave (cifrada, igual que la de la demo pero con otra llave) ----------
let credCache = { at: 0, c: null };
function boxKey() { return crypto.createHash("sha256").update("real|" + (process.env.TELEGRAM_TOKEN || "") + "|" + (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "")).digest(); }
function seal(obj) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", boxKey(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return { iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") };
}
function unseal(b) {
  const d = crypto.createDecipheriv("aes-256-gcm", boxKey(), Buffer.from(b.iv, "base64"));
  d.setAuthTag(Buffer.from(b.tag, "base64"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(b.data, "base64")), d.final()]).toString("utf8"));
}
async function conf() {
  if (!store.enabled()) return { key: "", secret: "" };
  if (Date.now() - credCache.at > 60000) {
    let c = null;
    try { const b = await store.getJSON(CRED); c = b ? Object.assign(unseal(b), { at: b.at }) : null; }
    catch (e) { c = credCache.c; } // si la memoria no responde, sigue la clave ya leída: "cerrar todo" tiene que poder
    credCache = { at: Date.now(), c: c };
  }
  return credCache.c || { key: "", secret: "" };
}
async function enabled() { const c = await conf(); return !!(c.key && c.secret) && store.enabled(); }
async function settings() {
  const s = (await store.getJSON(CONF).catch(function () { return null; })) || {};
  return { paused: !!s.paused || !!halted, floor: s.floor != null ? +s.floor : DEFAULT_FLOOR, pausedWhy: s.pausedWhy || halted };
}
// Si no se puede leer, no se escribe: pisaría el freno en USDT con el de fábrica.
async function setSettings(patch) {
  const s = (await store.getJSON(CONF)) || {};
  await store.setJSON(CONF, Object.assign(s, patch));
  if (patch.paused === false) halted = null;
  return settings();
}

function parseBig(text) { return JSON.parse(String(text).replace(/([:\[,]\s*)(\d{16,})(?=\s*[,\}\]])/g, '$1"$2"')); }
async function call(method, path, params, signed, creds) {
  const c = creds || await conf();
  const all = Object.assign({}, params || {}, signed ? { timestamp: Date.now(), recvWindow: 5000 } : {});
  const qs = Object.keys(all).sort().map(function (k) { return k + "=" + all[k]; }).join("&");
  const url = HOST + path + "?" + qs + (signed ? "&signature=" + crypto.createHmac("sha256", c.secret).update(qs).digest("hex") : "");
  const r = await fetch(url, { method: method, headers: Object.assign({ "X-SOURCE-KEY": "BX-AI-SKILL" }, signed ? { "X-BX-APIKEY": c.key } : {}), redirect: "error", signal: AbortSignal.timeout(8000) });
  const j = parseBig(await r.text());
  // La consulta de permisos contesta el objeto pelado ({ apiKey, permissions, ipAddresses, note }), sin "code" ni "data".
  if (r.ok && path === PERM_PATH && j && j.code === undefined && j.data === undefined && !j.msg) return j;
  if (!r.ok || (j && j.code !== 0)) { const e = new Error((j && j.msg) || ("HTTP " + r.status)); e.code = j && j.code; e.bingx = true; throw e; }
  return j.data;
}

// ---------- conectar ----------
// Permisos de BingX (apiPermissions): 1 spot, 2 leer, 3 futuros perpetuos, 4 transferencia, 5 retiro, 7 transferir entre
// subcuentas. Se rechaza la clave si puede retirar o transferir, si no puede operar futuros o si no está atada a la IP del
// servidor. Si BingX contesta algo que no se entiende, también se rechaza (y se dice qué campos vinieron, nunca los valores).
function permIssues(p) {
  const issues = [];
  const list = Array.isArray(p && p.permissions) ? p.permissions.map(String) : null;
  const raw = p && (p.ipAddresses || p.ips || p.ipList);
  const ips = (Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : []).map(function (x) { return String(x).trim(); }).filter(Boolean);
  if (!list) return ["llegó sin la lista de permisos (BingX mandó: " + (Object.keys(p || {}).join(", ") || "nada") + ")"];
  if (["4", "5", "7"].some(function (k) { return list.indexOf(k) >= 0; })) issues.push("tiene permiso de retiro o de transferencia: sacáselo");
  if (list.indexOf("3") < 0) issues.push("no tiene permiso de futuros perpetuos: agregáselo");
  if (!ips.length) issues.push("no está limitada a una IP: agregale " + SERVER_IP);
  else if (ips.some(function (x) { return x !== SERVER_IP; })) issues.push("tiene que estar limitada solo a la IP " + SERVER_IP);
  return issues;
}
async function balanceOf(creds) {
  const b = await call("GET", "/openApi/swap/v2/user/balance", {}, true, creds);
  const x = b && (b.balance || b);
  return { equity: x ? +x.equity || +x.balance || 0 : 0, available: x ? +x.availableMargin || 0 : 0, asset: x && x.asset || "USDT" };
}
async function connect(key, secret) {
  key = String(key || "").trim(); secret = String(secret || "").trim();
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(key) || !/^[A-Za-z0-9_-]{16,128}$/.test(secret)) throw new Error("Las claves no tienen el formato de BingX. Copialas de nuevo, sin espacios.");
  let creds = { key: key, secret: secret }, perm;
  try { perm = await call("GET", PERM_PATH, {}, true, creds); }
  catch (e) {
    if (+e.code === 100413) {
      try { perm = await call("GET", PERM_PATH, {}, true, { key: secret, secret: key }); creds = { key: secret, secret: key }; }
      catch (e2) { throw new Error("BingX no reconoce esa API Key (error 100413). Copiala de nuevo; si la acabás de crear, esperá un par de minutos."); }
    } else throw new Error("BingX no aceptó la clave: " + (e && e.message || e) + ".");
  }
  const issues = permIssues(perm);
  if (issues.length) throw new Error("Por seguridad no la uso: la clave " + issues.join(" y ") + ".");
  let bal;
  try { bal = await balanceOf(creds); }
  catch (e) { throw new Error("La clave entra pero no pude leer el saldo de futuros: " + (e && e.message || e) + ". Revisá que tenga permiso de futuros perpetuos."); }
  await store.setJSON(CRED, Object.assign(seal(creds), { at: Date.now() }));
  const E = (await store.getJSON(KEY).catch(function () { return null; })) || { pos: {}, failed: {} };
  E.since = Date.now(); E.sinceEquity = bal.equity; E.startEquity = E.startEquity || bal.equity; await store.setJSON(KEY, E);
  credCache = { at: 0, c: null };
  return { balance: bal.equity, asset: bal.asset, perm: perm };
}
async function disconnect() { await store.del(CRED); credCache = { at: 0, c: null }; }

// ---------- órdenes ----------
let contractsCache = { at: 0, map: null };
async function contracts() {
  if (contractsCache.map && Date.now() - contractsCache.at < 3600000) return contractsCache.map;
  const list = await call("GET", "/openApi/swap/v2/quote/contracts", {}, false);
  const map = {};
  (list || []).forEach(function (c) { if (c && c.symbol) map[c.symbol] = { prec: +c.quantityPrecision || 0, pricePrec: +c.pricePrecision || 2, minQty: +c.tradeMinQuantity || 0, minUsd: +c.tradeMinUSDT || 0 }; });
  contractsCache = { at: Date.now(), map: map };
  return map;
}
function roundQty(q, prec) { const f = Math.pow(10, prec); return Math.floor(q * f + 1e-9) / f; }
function roundPx(p, prec) { const f = Math.pow(10, prec); return Math.round(p * f) / f; }
async function dualMode() {
  try { const d = await call("GET", "/openApi/swap/v1/positionSide/dual", {}, true); return String(d && d.dualSidePosition) !== "false"; }
  catch (e) { return true; }
}
function ps(side, dual) { return dual ? (side === "short" ? "SHORT" : "LONG") : "BOTH"; }
// Deja el contrato listo (no compra nada).
async function prepare(sym, side, lev, dual) {
  try { await call("POST", "/openApi/swap/v2/trade/marginType", { symbol: sym, marginType: "ISOLATED" }, true); } catch (e) { /* ya estaba en aislado */ }
  await call("POST", "/openApi/swap/v2/trade/leverage", { symbol: sym, side: ps(side, dual), leverage: lev }, true);
}
function openOn(sym, side, qty, dual, id) {
  return call("POST", "/openApi/swap/v2/trade/order", { symbol: sym, side: side === "short" ? "SELL" : "BUY", positionSide: ps(side, dual), type: "MARKET", quantity: qty, clientOrderId: id }, true);
}
async function closeOn(sym, side, qty, dual, id) {
  const o = { symbol: sym, side: side === "short" ? "BUY" : "SELL", positionSide: ps(side, dual), type: "MARKET", quantity: qty };
  if (!dual) o.reduceOnly = "true";
  if (id) o.clientOrderId = id;
  return call("POST", "/openApi/swap/v2/trade/order", o, true);
}
// Stop en el exchange: cierra toda la posición si el precio de marca toca stopPrice.
// BingX pide la cantidad en las órdenes de stop ("quantity or stopPrice is must"): se pone la de la posición y, si se
// cierra una parte, se vuelve a poner con la cantidad nueva.
async function placeStop(sym, side, stopPrice, dual, qty) {
  const o0 = { symbol: sym, side: side === "short" ? "BUY" : "SELL", positionSide: ps(side, dual), type: "STOP_MARKET", stopPrice: stopPrice, quantity: qty, workingType: "MARK_PRICE" };
  if (!dual) o0.reduceOnly = "true";
  const d = await call("POST", "/openApi/swap/v2/trade/order", o0, true);
  const o = d && (d.order || d);
  return o && (o.orderId || o.orderID) ? String(o.orderId || o.orderID) : null;
}
// Si no se puede cancelar un stop, se anota en E.cancel y se vuelve a probar: un stop colgado puede cerrar otra posición.
async function cancelOrder(sym, orderId, E) {
  if (!orderId) return;
  try { await call("DELETE", "/openApi/swap/v2/trade/order", { symbol: sym, orderId: orderId }, true); }
  catch (e) { if (E && !ordenes.noPosition(e)) E.cancel = (E.cancel || []).concat([{ symbol: sym, id: orderId, tries: 0 }]).slice(-20); }
}
// Pone el stop salvo que ya esté puesto uno igual (porque se perdió la respuesta o no se llegó a guardar).
async function ensureStop(E, m, price, dual) {
  const used = Object.keys(E.pos).map(function (k) { return E.pos[k].stopId; }).concat((E.cancel || []).map(function (c) { return c.id; }));
  return (await ordenes.findStop(call, m.symbol, m.side, ps(m.side, dual), price, m.qty, used)) || placeStop(m.symbol, m.side, price, dual, m.qty);
}
// Cuándo reintentar un stop que falló: 2, 4, 8… minutos (hasta 30), o lo que diga BingX si avisa que frenó los pedidos.
function retryAt(err, tries, nowMs) {
  const m = /retry after time:\s*(\d{13})/i.exec(String(err && err.message || err));
  return m ? +m[1] + 5000 : nowMs + Math.min(30, Math.pow(2, Math.max(1, tries))) * 60000;
}
function fillPrice(d) { const o = d && (d.order || d); const p = +(o && (o.avgPrice || o.price)); return p > 0 ? p : null; }
// Stop en BingX: el de la página si es más cercano; si no (o si no tiene), el que pierde el 30% del margen.
function stopFor(p, entry) {
  const k = PROTECT_LOSS / p.lev;
  const cap = p.side === "short" ? entry * (1 + k) : entry * (1 - k);
  if (p.stop > 0 && (p.side === "short" ? p.stop <= cap : p.stop >= cap)) return { price: p.stop, page: true };
  return { price: cap, page: false, pageWider: p.stop > 0 };
}

// ---------- estado de cada orden ----------
// La apertura quedó confirmada: se la sigue como posición.
function register(E, id, it, qty, price, nowMs) {
  const m = E.pos[id] = { symbol: it.symbol, side: it.side, lev: it.lev, qty: qty, qty0: qty, page0: it.page0 * qty / it.qty, minQty: it.minQty, prec: it.prec, pricePrec: it.pricePrec, at: nowMs, price: price || it.entry, margin: it.margin * qty / it.qty, risky: it.risky, stopId: null, stopPrice: null, pageStop: it.stop, rule: RULE, stopQty: null };
  delete E.intent[id]; delete E.failed[id];
  E.log = (E.log || []).concat([{ posId: id, at: nowMs, open: true, price: m.price, qty: qty, symbol: m.symbol, side: m.side, lev: m.lev, margin: m.margin, stopPrice: null }]).slice(-150);
  return m;
}
function openedMessage(m, it, stopErr) {
  const st = stopFor(it, m.price);
  return { title: "Abrí " + (m.side === "short" ? "corto" : "largo") + " x" + m.lev + " en " + it.name, text: "En tu BingX REAL: " + n(m.qty, Math.min(m.prec, 6)) + " de " + m.symbol + " a " + px(m.price) + ", con " + usdt(m.margin) + " de margen (" + n(m.qty / m.page0 * 100, 1) + "% del tamaño de la página). " + (m.risky ? "Es de riesgo alto: la copié a la mitad del tamaño. " : "") + (it.shrunk ? "La achiqué para no pasar el " + MAX_TOTAL_SHARE * 100 + "% de margen en total. " : "") + (m.stopId ? "Stop puesto en BingX en " + px(m.stopPrice) + (st.page ? " (el de la página, más cerca que el límite del " + PROTECT_LOSS * 100 + "%)." : " (ahí se pierde el " + PROTECT_LOSS * 100 + "% del margen" + (st.pageWider ? "; el stop de la página está más lejos" : "") + ").") : "⚠️ No pude poner el stop en BingX (" + stopErr + "): vuelvo a intentar en el próximo minuto.") };
}
// Cierre confirmado: se descuenta de lo que se sigue.
async function closed(E, id, price, qty, part, why, nowMs, messages) {
  const m = E.pos[id];
  E.log = (E.log || []).concat([{ posId: id, at: nowMs, price: price, qty: qty, part: part, entry: m.price || null, symbol: m.symbol, side: m.side, lev: m.lev, openAt: m.at, margin: m.margin * qty / (m.qty0 || qty) }]).slice(-150);
  if (part) { m.qty = roundQty(m.qty - qty, m.prec); m.closes = (m.closes || 0) + 1; delete m.close; m.waitClose = false; }
  else { await cancelOrder(m.symbol, m.stopId, E); delete E.pos[id]; }
  if (why === "loss") {
    E.failed[id] = { tries: 0, final: true, stopped: true, why: "la cerré porque perdía más del " + PROTECT_LOSS * 100 + "% del margen" };
    messages.push({ title: "Cerré " + nice(m.symbol) + " en BingX real: perdía más del " + PROTECT_LOSS * 100 + "%", text: "La posición real ya perdía más del " + PROTECT_LOSS * 100 + "% del margen, así que la cerré" + (price ? " a " + px(price) : "") + (m.price ? " (entré a " + px(m.price) + ")" : "") + ". En la Cartera de Claude puede seguir abierta; acá no la vuelvo a abrir." });
    return;
  }
  if (why === "all") E.failed[id] = { tries: 0, final: true, stopped: true, why: "la cerraste con \"cerrar todo\"" }; // no se vuelve a abrir
  const pnl = price && m.price ? (m.side === "short" ? m.price - price : price - m.price) * qty : null;
  messages.push({ title: (part ? "Cerré una parte de " : "Cerré ") + nice(m.symbol) + " en BingX real", text: (why === "all" ? "Confirmé el cierre que pediste con \"cerrar todo\": cerré " : "Como en la página, cerré ") + n(qty, Math.min(m.prec, 6)) + " de " + m.symbol + (price ? " a " + px(price) : "") + (m.price ? " (entré a " + px(m.price) + ")" : "") + (pnl != null ? ". Resultado aproximado, antes de comisiones: " + (pnl >= 0 ? "+" : "−") + usdt(Math.abs(pnl)) : "") + "." });
}
// Manda un cierre una sola vez: primero lo anota y, si no se sabe si entró, queda en m.close hasta confirmarlo.
async function sendClose(E, id, qty, part, why, dual, nowMs, messages, save) {
  const m = E.pos[id];
  const c = m.close = { cid: ordenes.clientId("c", ["real", id, m.at, m.closes || 0]), qty: qty, part: part, why: why, at: nowMs };
  try { await save(); } catch (e) { delete m.close; throw e; } // sin anotarlo no se manda
  try {
    const d = await closeOn(m.symbol, m.side, qty, dual, c.cid);
    await closed(E, id, fillPrice(d), qty, part, why, nowMs, messages);
    return null;
  } catch (e) {
    if (ordenes.noPosition(e) || ordenes.notEntered(e)) { delete m.close; m.closes = (m.closes || 0) + 1; return e; }
    const r = await ordenes.lookup(call, m.symbol, c.cid);
    if (r.state === "in") await closed(E, id, r.price, r.qty, part, why, nowMs, messages);
    else messages.push({ title: "No sé si se cerró " + nice(m.symbol) + " en BingX real", text: "Mandé el cierre y no recibí la respuesta (" + (e && e.message || e) + "). No lo vuelvo a mandar para no cerrar de más: sigo consultando. Revisá la posición en BingX." });
    return null;
  }
}

function onlyTest(p) { return !!p && (p.soloPrueba === true || (p.risk === "alto" && p.real !== true)); }
function risky(p) { return !!p && p.risk === "alto"; }
function n(x, d) { return Number(x).toLocaleString("es-AR", { minimumFractionDigits: d, maximumFractionDigits: d }); }
function px(x) { return "US$" + (x >= 1 ? n(x, 2) : Number(x).toPrecision(4).replace(".", ",")); }
function usdt(x) { return n(x, 2) + " USDT"; }
function nice(sym) { return String(sym).replace(/^NCSK/, "").replace(/2USD-USDT$|-USDT$/, ""); }

// ---------- freno del día ----------
function arDay(ms) { return new Date(ms - 3 * 3600000).toISOString().slice(0, 10); }
// Cuánto perdió hoy la cuenta (0,08 = 8%). base: { t, eq }, el último saldo guardado antes de la medianoche de Argentina
// (o el de cuando se conectó, si fue hoy); moved: lo que entró (+) o salió (−) de futuros desde entonces.
function dayLossOf(equity, base, moved) {
  const from = base ? base.eq + Math.max(0, moved || 0) : 0; // un depósito agranda la base; un retiro solo se devuelve al saldo
  return from > 0 ? (from - (equity + Math.max(0, -(moved || 0)))) / from : 0;
}
async function dayBase(E, nowMs) {
  const start = Date.parse(arDay(nowMs) + "T00:00:00Z") + 3 * 3600000;
  const hist = (await store.cmd(["LRANGE", HIST, -200, -1]) || []).map(store.parse).filter(function (h) { return h && h.eq > 0 && h.t >= (E.since || 0); });
  const before = hist.filter(function (h) { return h.t < start; }).pop();
  if (before) return before;
  if ((E.since || 0) >= start && E.sinceEquity > 0) return { t: E.since, eq: E.sinceEquity };
  return hist[0] || null;
}
// Devuelve true si hoy ya no se abre nada. Si no puede leer los datos, tira error y step no abre nada ese minuto.
async function dayBrake(E, equity, nowMs, messages) {
  const day = arDay(nowMs);
  if (E.dayStop === day) return true;
  const base = await dayBase(E, nowMs);
  if (!base) return false;
  const r = await call("GET", "/openApi/swap/v2/user/income", { incomeType: "TRANSFER", startTime: base.t, endTime: nowMs, limit: 100 }, true);
  const moved = (Array.isArray(r) ? r : []).filter(function (x) { return /TRANSFER/i.test(String(x.incomeType || "TRANSFER")); }).reduce(function (a, x) { return a + (+x.income || 0); }, 0);
  const loss = dayLossOf(equity, base, moved);
  if (loss < MAX_DAY_LOSS) return false;
  E.dayStop = day;
  messages.push({ title: "Freno del día activado", text: "Hoy tu cuenta real perdió " + n(loss * 100, 1) + "% (el saldo es " + usdt(equity) + "), más que el límite de " + n(MAX_DAY_LOSS * 100, 0) + "% por día. No abro nada más hasta mañana. Lo abierto sigue con su stop en BingX; para cerrar todo ya: \"Cerrar todo\" en la pestaña Real." });
  return true;
}

// ---------- cada minuto ----------
// positions: posiciones abiertas de la página; pageEquity: valor de la cartera de la página.
function step(positions, pageEquity, nowMs) { return exclusive(function () { return stepNow(positions, pageEquity, nowMs); }); }
async function stepNow(positions, pageEquity, nowMs) {
  const out = { messages: [], error: null };
  if (!(await enabled())) return out;
  // Lo que "cerrar todo" no pudo guardar va primero; hasta que entre no se hace nada.
  if (pending) {
    try { await store.setJSON(KEY, pending); pending = null; }
    catch (e) { out.error = "BingX real, no pude guardar lo que cerraste: " + (e && e.message || e); return out; }
  }
  if (halted && !haltSaved) await setSettings({ paused: true, pausedWhy: halted }).then(function () { haltSaved = true; }, function () {});
  let E = await store.getJSON(KEY);
  if (!E) { E = { since: nowMs, pos: {}, failed: {} }; await store.setJSON(KEY, E); }
  E.pos = E.pos || {}; E.failed = E.failed || {}; E.intent = E.intent || {};
  known = E;
  const save = function () { return store.setJSON(KEY, E); };
  const S = await settings();
  const futs = (positions || []).filter(function (p) { return p.market === "futuros" && p.perp; });
  const byId = {}; futs.forEach(function (p) { byId[p.id] = p; });
  const want = futs.filter(function (p) { return !onlyTest(p) && p.openedAt >= E.since && !E.pos[p.id] && !E.intent[p.id] && !(E.failed[p.id] && E.failed[p.id].final); });
  const toFixNow = function () { return Object.keys(E.pos).filter(function (id) {
    const m = E.pos[id], p = byId[id];
    if (!p) return true;
    const target = m.qty0 * (p.qty / m.page0);
    return m.qty - target > Math.max(m.minQty || 0, m.qty0 * 0.02);
  }); };
  const unsure = Object.keys(E.intent).length || (E.cancel || []).length || Object.keys(E.pos).some(function (id) { return E.pos[id].close; });
  const restop = Object.keys(E.pos).filter(function (id) { const p = byId[id], m = E.pos[id]; return p && m && ((p.stop > 0 && Math.abs((m.pageStop || 0) - p.stop) > 1e-9) || m.rule !== RULE || !m.stopId || (m.stopQty != null && Math.abs(m.stopQty - m.qty) > 1e-12)); });
  const checkGone = Object.keys(E.pos).length && nowMs - (E.checkedAt || 0) > 5 * 60000;
  if (!want.length && !toFixNow().length && !restop.length && !checkGone && !unsure) return out;
  let changed = false;
  try {
    const cmap = await contracts();
    const dual = E.dual != null && nowMs - (E.dualAt || 0) < 6 * 3600000 ? E.dual : (E.dual = await dualMode(), E.dualAt = nowMs, E.dual);

    // 0) Lo que quedó sin confirmar: se pregunta por su identificador, nunca se manda de nuevo.
    for (const id of Object.keys(E.intent)) {
      const it = E.intent[id];
      if (it.nextAt && nowMs < it.nextAt) continue;
      const r = await ordenes.lookup(call, it.symbol, it.cid);
      changed = true;
      if (r.state === "in") {
        const m = register(E, id, it, r.qty, r.price, nowMs);
        await save().catch(function () {});
        let stopErr = null;
        const price = roundPx(stopFor(it, m.price).price, it.pricePrec);
        try { m.stopId = await ensureStop(E, m, price, dual); m.stopPrice = m.stopId ? price : null; m.stopQty = m.stopId ? m.qty : null; } catch (e) { stopErr = String(e && e.message || e); }
        out.messages.push(openedMessage(m, it, stopErr));
      } else if (r.state === "out" || nowMs - it.at > GIVE_UP) {
        delete E.intent[id];
        E.failed[id] = { tries: 1, final: true, why: r.state === "out" ? "BingX canceló la orden" : "no pude confirmar si la orden entró" };
        out.messages.push({ title: "No copié " + it.name + " en BingX real", text: r.state === "out" ? "BingX canceló la orden sin ejecutarla. No la vuelvo a mandar." : "Pasó un día y no pude confirmar si la orden entró. Dejo de consultar: mirá en BingX si hay una posición en " + it.symbol + " sin stop." });
      } else if (nowMs - it.at > 10 * 60000) it.nextAt = nowMs + 10 * 60000;
    }
    for (const id of Object.keys(E.pos)) {
      const m = E.pos[id], c = m.close;
      if (!c) continue;
      const r = await ordenes.lookup(call, m.symbol, c.cid);
      if (r.state === "in") { await closed(E, id, r.price, r.qty, c.part, c.why, nowMs, out.messages); changed = true; }
      else if (r.state === "out") { delete m.close; m.closes = (m.closes || 0) + 1; changed = true; }
      else if (!c.told && nowMs - c.at > 5 * 60000) { c.told = true; changed = true; out.messages.push({ title: "Sigo sin confirmar un cierre de " + nice(m.symbol), text: "Pasaron 5 minutos y no sé si el cierre entró. No mando otro: cerrala vos en BingX si sigue abierta." }); }
    }
    if ((E.cancel || []).length) {
      const pending = E.cancel; E.cancel = []; changed = true;
      for (const c of pending) {
        try { await call("DELETE", "/openApi/swap/v2/trade/order", { symbol: c.symbol, orderId: c.id }, true); }
        catch (e) { if (!ordenes.noPosition(e) && ++c.tries < 30) E.cancel.push(c); }
      }
    }
    const toFix = toFixNow().filter(function (id) { return !E.pos[id].close; });

    // 1) ¿Alguna se cerró sola en BingX (tocó el stop del exchange o la liquidaron)?
    if (checkGone) {
      E.checkedAt = nowMs; changed = true;
      const open = await call("GET", "/openApi/swap/v2/user/positions", {}, true);
      const live = {}; (Array.isArray(open) ? open : []).forEach(function (q) { if (Math.abs(+q.positionAmt) > 0) live[q.symbol + "|" + String(q.positionSide || "").toUpperCase()] = true; });
      for (const id of Object.keys(E.pos)) {
        const m = E.pos[id];
        if (live[m.symbol + "|" + ps(m.side, dual)] || live[m.symbol + "|BOTH"]) continue;
        if (nowMs - m.at < 2 * 60000) continue;
        // ¿La cerró el stop (orden ejecutada) o la cerraste vos a mano? Si fue a mano, se cancela el stop que quedó colgado,
        // para que no cierre otra posición futura del mismo contrato.
        let exitPx = null, byStop = false;
        if (m.stopId) {
          try { const o = await call("GET", "/openApi/swap/v2/trade/order", { symbol: m.symbol, orderId: m.stopId }, true); const x = o && (o.order || o); if (+(x && x.avgPrice) > 0 && /FILLED/i.test(String(x.status || "FILLED"))) { exitPx = +x.avgPrice; byStop = true; } } catch (e) { /* sin dato */ }
          if (!byStop) await cancelOrder(m.symbol, m.stopId, E);
        }
        delete E.pos[id]; m.gone = true;
        E.failed[id] = { tries: 0, final: true, stopped: true, why: byStop ? "BingX la cerró por el stop en " + px(exitPx) : "la cerraste en BingX" }; // no se vuelve a abrir
        E.log = (E.log || []).concat([{ posId: id, at: nowMs, price: exitPx, qty: m.qty, gone: true, manual: !byStop, entry: m.price || null, symbol: m.symbol, side: m.side, lev: m.lev, openAt: m.at, margin: m.margin }]).slice(-150);
        out.messages.push(byStop
          ? { title: "BingX cerró " + nice(m.symbol) + " por el stop", text: "Tu posición real de " + m.symbol + " tocó el stop y se cerró a " + px(exitPx) + (m.price ? " (entré a " + px(m.price) + ")" : "") + ". En la Cartera de Claude puede seguir abierta; en tu cuenta real no la vuelvo a abrir." }
          : { title: nice(m.symbol) + " ya no está en tu BingX real", text: "La posición de " + m.symbol + " se cerró sin pasar por mí (a mano o por BingX). Cancelé su stop y dejo de seguirla: no la vuelvo a abrir aunque siga en la Cartera de Claude." });
      }
    }

    // 2) Aperturas
    let bal = null, dayStop = false;
    // Si falla la lectura del saldo o del día, no se abre nada este minuto, pero los stops y los cierres de abajo siguen.
    if (want.length || checkGone) {
      try {
        const b = await balanceOf(), was = E.dayStop;
        dayStop = await dayBrake(E, b.equity, nowMs, out.messages);
        if (E.dayStop !== was) changed = true;
        bal = b;
      } catch (e) { out.error = "BingX real, saldo del día: " + (e && e.message || e); }
    }
    if (bal && want.length) {
      if (bal.equity < S.floor && !S.paused) {
        await setSettings({ paused: true, pausedWhy: "la cuenta bajó a " + usdt(bal.equity) + " (el freno está en " + usdt(S.floor) + ")" });
        out.messages.push({ title: "Freno activado", text: "La cuenta real bajó a " + usdt(bal.equity) + ", debajo del freno de " + usdt(S.floor) + ". No abro nada más en BingX real hasta que toques \"Reanudar\" en la pestaña Real. Las posiciones abiertas siguen con su stop en BingX. Si bajó porque retiraste plata, primero ajustá el freno ahí mismo (por ejemplo, a la mitad de lo que quedó) y después reanudá." });
        S.paused = true;
      }
    }
    // Frenada: lo que se abre en la página mientras tanto no se copia tampoco después, para no entrar tarde a otro precio
    // (pedido de Agus del 26/12/2026). Al reanudar se copia solo lo que se abra desde ahí.
    if (S.paused && want.length) {
      want.forEach(function (p) { E.failed[p.id] = { tries: 0, final: true, why: p.symbol + " se abrió en la página mientras la copia estaba frenada" }; });
      changed = true;
    }
    for (const p of want) {
      if (S.paused || !bal) break;
      const fail = function (why, final) {
        const f = E.failed[p.id] = E.failed[p.id] || { tries: 0 };
        f.tries++; f.why = why; f.final = final || f.tries >= MAX_TRIES; changed = true;
        if (f.final) out.messages.push({ title: "No copié " + p.symbol + " en BingX real", text: "La posición de la página (" + (p.side === "short" ? "corto" : "largo") + " x" + p.lev + ") no se abrió en tu cuenta real: " + why + "." });
      };
      if (dayStop) { fail("hoy la cuenta perdió más de " + MAX_DAY_LOSS * 100 + "% y el freno del día no deja abrir nada hasta mañana", true); continue; }
      const c = cmap[p.perp];
      if (!c) { fail("ese contrato no está en BingX", true); continue; }
      if (!(p.lev >= 1 && p.lev <= MAX_LEV)) { fail("el apalancamiento x" + p.lev + " pasa el tope de x" + MAX_LEV, true); continue; }
      const scale = Math.min(MAX_SCALE, pageEquity > 0 ? bal.equity / pageEquity : 0) * (risky(p) ? RISKY_SCALE : 1);
      let qty = roundQty(p.qty * scale, c.prec);
      let notional = qty * p.entry, margin = notional / p.lev;
      if (!(qty > 0) || qty < c.minQty || notional < Math.max(c.minUsd, 2)) { fail("a tu escala (" + n(scale * 100, 1) + "% de la página) quedaría por debajo del mínimo de BingX", true); continue; }
      // Las que no se sabe si entraron cuentan como abiertas.
      const openMargin = Object.keys(E.pos).reduce(function (s, k) { return s + (E.pos[k].margin || 0) * (E.pos[k].qty / E.pos[k].qty0); }, 0) + Object.keys(E.intent).reduce(function (s, k) { return s + E.intent[k].margin; }, 0);
      const day = new Date(nowMs - 3 * 3600000).toISOString().slice(0, 10);
      if (E.day !== day) { E.day = day; E.opens = 0; }
      if (margin > bal.equity * MAX_POS_SHARE) { fail("usaría " + usdt(margin) + " de margen, más del " + MAX_POS_SHARE * 100 + "% de la cuenta", true); continue; }
      if (risky(p)) {
        const riskyMargin = Object.keys(E.pos).reduce(function (s, k) { const m = E.pos[k]; return s + (m.risky ? (m.margin || 0) * (m.qty / m.qty0) : 0); }, 0) + Object.keys(E.intent).reduce(function (s, k) { return s + (E.intent[k].risky ? E.intent[k].margin : 0); }, 0);
        if (riskyMargin + margin > bal.equity * MAX_RISKY_SHARE) { fail("con esta, las de riesgo alto pasarían el " + MAX_RISKY_SHARE * 100 + "% de la cuenta en margen", true); continue; }
      }
      // Tope total: si no entra completa, se achica al lugar que queda.
      const room = bal.equity * MAX_TOTAL_SHARE - openMargin;
      let shrunk = false;
      if (margin > room) {
        const q2 = room > 0 ? roundQty(qty * room / margin, c.prec) : 0;
        if (!(q2 >= qty * MIN_FIT) || q2 < c.minQty || q2 * p.entry < Math.max(c.minUsd, 2)) { fail("con esta, el margen abierto pasaría el " + MAX_TOTAL_SHARE * 100 + "% de la cuenta", true); continue; }
        qty = q2; notional = qty * p.entry; margin = notional / p.lev; shrunk = true;
      }
      if (E.opens >= MAX_OPENS_DAY) { fail("ya abrí " + MAX_OPENS_DAY + " posiciones hoy en la cuenta real", true); continue; }
      // No se abrió: si es porque el mercado está cerrado, se espera; si no, cuenta como intento.
      const rejected = function (e) {
        const msg = String(e && e.message || e);
        if (ordenes.marketClosed(e) && nowMs - p.openedAt < 3 * 86400000) {
          const f = E.failed[p.id] = E.failed[p.id] || { tries: 0 };
          if (!f.waiting) { f.waiting = true; changed = true; out.messages.push({ title: "Espero la apertura para copiar " + p.symbol, text: "BingX no deja operar " + p.perp + " ahora (" + msg + "). La copio en tu cuenta real apenas abra; el precio puede ser otro." }); }
        } else fail(msg);
      };
      try { await prepare(p.perp, p.side, p.lev, dual); } catch (e) { rejected(e); continue; }
      const attempt = E.failed[p.id] && E.failed[p.id].attempt || 0;
      const it = { cid: ordenes.clientId("o", ["real", p.id, attempt]), symbol: p.perp, name: p.symbol, side: p.side, lev: p.lev, qty: qty, page0: p.qty, entry: p.entry, stop: p.stop || 0, minQty: c.minQty, prec: c.prec, pricePrec: c.pricePrec, margin: margin, risky: risky(p), shrunk: shrunk, at: nowMs };
      // Primero se anota la intención. Si no se puede guardar, no se abre.
      E.intent[p.id] = it; E.opens = (E.opens || 0) + 1;
      try { await save(); } catch (e) { delete E.intent[p.id]; E.opens--; out.error = "BingX real: no pude guardar antes de abrir " + p.symbol + ", no la abro (" + (e && e.message || e) + ")"; break; }
      // El freno se mira otra vez justo antes de mandar: pueden haber frenado mientras tanto.
      if ((await settings()).paused) {
        delete E.intent[p.id]; E.opens--; S.paused = true;
        want.filter(function (q) { return !E.pos[q.id] && !(E.failed[q.id] && E.failed[q.id].final); }).forEach(function (q) { E.failed[q.id] = { tries: 0, final: true, why: q.symbol + " se abrió en la página mientras la copia estaba frenada" }; });
        break;
      }
      let filled = null;
      try {
        const d = await openOn(p.perp, p.side, qty, dual, it.cid);
        filled = { qty: qty, price: fillPrice(d) };
      } catch (e) {
        if (ordenes.notEntered(e)) {
          delete E.intent[p.id]; E.opens--; changed = true; rejected(e);
          // Rechazada por BingX: la próxima va con otro identificador. Si no llegó a salir, puede repetir el mismo.
          if (e.bingx) (E.failed[p.id] = E.failed[p.id] || { tries: 0 }).attempt = attempt + 1;
          continue;
        }
        const r = await ordenes.lookup(call, p.perp, it.cid);
        if (r.state === "in") filled = r;
        else {
          E.failed[p.id] = { tries: 1, why: "no sé si la orden entró" }; changed = true;
          out.messages.push({ title: "No sé si se abrió " + p.symbol + " en BingX real", text: "Mandé la orden y no recibí la respuesta (" + (e && e.message || e) + "). No la vuelvo a mandar: sigo consultando y, si entró, le pongo el stop. Mientras tanto revisá en BingX si hay una posición en " + p.perp + "." });
          continue;
        }
      }
      const m = register(E, p.id, it, filled.qty, filled.price, nowMs);
      changed = true;
      // Se guarda antes del stop y después. Si falla, la intención ya guardada permite recuperarla.
      await save().catch(function (e) { out.error = "BingX real, guardar " + p.symbol + ": " + (e && e.message || e); });
      const stopPrice = roundPx(stopFor(p, m.price).price, c.pricePrec);
      let stopErr = null;
      try { m.stopId = await placeStop(p.perp, p.side, stopPrice, dual, m.qty); } catch (e) { stopErr = String(e && e.message || e); }
      if (m.stopId) { m.stopPrice = stopPrice; m.stopQty = m.qty; E.log[E.log.length - 1].stopPrice = stopPrice; }
      await save().catch(function (e) { out.error = "BingX real, guardar " + p.symbol + ": " + (e && e.message || e); });
      out.messages.push(openedMessage(m, it, stopErr));
    }

    // 3) Stops: poner el que faltó o moverlo si en la página cambió
    for (const id of Object.keys(E.pos)) {
      const m = E.pos[id], p = byId[id];
      if (!p || m.close) continue;
      const pageChanged = p.stop > 0 && Math.abs((m.pageStop || 0) - p.stop) > 1e-9;
      const qtyChanged = m.stopQty != null && Math.abs(m.stopQty - m.qty) > 1e-12;
      if (m.stopTryAt && nowMs < m.stopTryAt) continue; // BingX limita los pedidos con error: se espera antes de reintentar
      if (m.stopId && !pageChanged && m.rule === RULE && !qtyChanged) continue;
      const st = stopFor(p, m.price), stopPrice = roundPx(st.price, m.pricePrec || 2);
      if (m.stopId && m.rule === RULE && !qtyChanged && Math.abs((m.stopPrice || 0) - stopPrice) < 1e-12) { m.pageStop = p.stop || 0; changed = true; continue; }
      // Ya pierde el 30% o más: se cierra ahora a mercado.
      if (!st.page && p.last > 0 && (m.side === "short" ? p.last >= stopPrice : p.last <= stopPrice)) {
        try {
          const e = await sendClose(E, id, m.qty, false, "loss", dual, nowMs, out.messages, save);
          changed = true;
          if (e) out.error = "BingX real, cierre por pérdida de " + p.symbol + ": " + (e && e.message || e);
        } catch (e) { out.error = "BingX real, cierre por pérdida de " + p.symbol + ": " + (e && e.message || e); }
        continue;
      }
      try {
        const newId = await ensureStop(E, m, stopPrice, dual);
        if (m.stopId && m.stopId !== newId) await cancelOrder(m.symbol, m.stopId, E);
        const moved = !!m.stopId;
        const samePx = Math.abs((m.stopPrice || 0) - stopPrice) < 1e-12 && moved;
        m.stopId = newId; m.stopPrice = stopPrice; m.pageStop = p.stop || 0; m.rule = RULE; m.stopQty = m.qty; m.stopErr = 0; m.stopTryAt = 0; changed = true;
        if (!samePx) out.messages.push({ title: (moved ? "Moví el stop de " : "Puse el stop de ") + p.symbol, text: "Stop en BingX real en " + px(stopPrice) + (st.page ? ", igual que en la página." : ": ahí se pierde el " + PROTECT_LOSS * 100 + "% del margen" + (st.pageWider ? " (el de la página está más lejos)." : ".")) });
      } catch (e) { m.stopErr = (m.stopErr || 0) + 1; m.stopTryAt = retryAt(e, m.stopErr, nowMs); changed = true; if (m.stopErr === 1 || m.stopErr === 4) out.error = "BingX real, stop de " + p.symbol + ": " + (e && e.message || e); }
    }

    // 4) Cierres
    for (const id of toFix) {
      const m = E.pos[id]; if (!m) continue;
      const p = byId[id];
      const target = p ? roundQty(m.qty0 * (p.qty / m.page0), m.prec) : 0;
      const qty = p ? roundQty(m.qty - target, m.prec) : m.qty;
      const e = await sendClose(E, id, qty, !!p, "page", dual, nowMs, out.messages, save);
      changed = true;
      if (!e) continue;
      const msg = String(e && e.message || e);
      if (ordenes.noPosition(e)) { await cancelOrder(m.symbol, m.stopId, E); delete E.pos[id]; out.messages.push({ title: "Dejé de seguir " + nice(m.symbol), text: "BingX real ya no tenía esa posición (" + msg + "): probablemente la cerró el stop del exchange." }); }
      else if (ordenes.marketClosed(e)) { if (!m.waitClose) { m.waitClose = true; out.messages.push({ title: "Espero la apertura para cerrar " + nice(m.symbol), text: "En la página ya la cerré, pero BingX no deja operar " + m.symbol + " ahora (" + msg + "). La cierro en tu cuenta real apenas abra; mientras tanto sigue con su stop en BingX." }); } }
      else { m.errors = (m.errors || 0) + 1; out.error = "BingX real: " + msg; }
    }
  } catch (e) { out.error = "BingX real: " + String(e && e.message || e); }
  if (changed) await store.setJSON(KEY, E);
  return out;
}

// /bingxreal: saldo, posiciones y estado del freno.
async function status() {
  if (!(await enabled())) return { enabled: false };
  const E = (await store.getJSON(KEY)) || { pos: {}, failed: {} };
  const S = await settings();
  const SC = (await store.getJSON(KEY + ":stops").catch(function () { return null; })) || {};
  const [bal, pos] = await Promise.all([
    balanceOf().catch(function (e) { return { error: e.message }; }),
    call("GET", "/openApi/swap/v2/user/positions", {}, true).catch(function (e) { return { error: e.message }; })
  ]);
  return { enabled: true, stops: SC, settings: S, dayStop: E.dayStop === arDay(Date.now()), dayLoss: MAX_DAY_LOSS, since: E.since || null, startEquity: E.startEquity || null, tracked: E.pos, failed: E.failed, balance: bal, positions: pos };
}
// /cerrarreal: cierra todas las posiciones que copió y cancela sus stops (no toca otras posiciones de la cuenta).
async function closeAll() {
  if (!(await enabled())) return { closed: 0, names: [], errors: ["no hay clave real conectada, o no pude leerla"], warnings: [], paused: false };
  const why = "cerraste todo a mano";
  halted = why; haltSaved = false; // antes de cualquier espera: la revisión en curso no abre nada más
  const pause = function () { return setSettings({ paused: true, pausedWhy: why }).then(function () { return haltSaved = true; }, function () { return false; }); };
  await pause();
  let notice = null;
  const timer = setTimeout(function () {
    const cfg = tg.config();
    if (cfg.token && cfg.chat) notice = tg.send(cfg.token, cfg.chat, "real", "Cerrar todo está esperando", "Hay una revisión en curso y la espero para no pisarnos. La copia ya no abre nada: cierro apenas termine. Si es urgente, cerrá desde la app de BingX.", null).catch(function () {});
  }, SLOW_MS);
  const result = await exclusive(function () { clearTimeout(timer); return closeNow(); });
  await notice;
  // La memoria pudo haber vuelto mientras se cerraba.
  if (!haltSaved) await pause();
  if (!haltSaved) result.warnings.push("no pude frenar la copia en la memoria. No abro nada más mientras el radar siga prendido; si se reinicia, frenala de nuevo");
  result.paused = haltSaved;
  return result;
}
async function closeNow() {
  const names = [], errors = [], warnings = [];
  const out = function () { return { closed: names.length, names: names, errors: errors, warnings: warnings }; };
  // Se lee de nuevo: la revisión que se esperó pudo haber abierto algo.
  let E = pending, unsaved = false;
  if (!E) {
    try { E = (await store.getJSON(KEY)) || { pos: {} }; }
    catch (e) { E = known; warnings.push(E ? "la memoria no responde: cierro lo último que tenía anotado, revisá en BingX que no quede nada" : "la memoria no responde y no sé qué posiciones sigo: cerralas desde la app de BingX"); }
  }
  if (!E) return out();
  E.pos = E.pos || {}; E.failed = E.failed || {}; known = E;
  const dual = E.dual != null ? E.dual : await dualMode();
  // Es el botón de emergencia: si no se puede guardar, el cierre se manda igual. El identificador no cambia, así que
  // BingX no lo ejecuta dos veces.
  const save = function () { return store.setJSON(KEY, E).then(function () { pending = null; unsaved = false; }, function () { pending = E; unsaved = true; }); };
  for (const id of Object.keys(E.pos)) {
    const m = E.pos[id], name = nice(m.symbol);
    try {
      // Si ya había un cierre sin confirmar, primero se averigua qué pasó con ese.
      if (m.close) {
        const c = m.close, r = await ordenes.lookup(call, m.symbol, c.cid);
        if (r.state === "in") { await closed(E, id, r.price, r.qty, c.part, c.why, Date.now(), []); if (!E.pos[id]) { names.push(name); continue; } }
        else if (r.state === "out") { delete m.close; m.closes = (m.closes || 0) + 1; }
        else { errors.push(name + ": hay un cierre sin confirmar y no mando otro. Revisalo en BingX"); continue; }
      }
      const e = await sendClose(E, id, m.qty, false, "all", dual, Date.now(), [], save);
      if (!E.pos[id]) names.push(name);
      else errors.push(name + ": " + (e ? e.message || e : "no sé si se cerró y no mando otro. Sigo consultando: revisalo en BingX"));
    } catch (e) { errors.push(name + ": " + (e && e.message || e)); }
  }
  Object.keys(E.intent || {}).forEach(function (id) { errors.push(nice(E.intent[id].symbol) + ": no sé si la apertura entró, revisalo en BingX"); });
  await save();
  if (unsaved) warnings.push("no pude guardar el estado: revisá las posiciones en BingX");
  return out();
}
// Saldo cada 30 minutos, para el gráfico de la pestaña Real.
const HIST = "radar:real:hist";
// ---------- Contra el mercado (pedido de Agus del 26/12/2026) ----------
// La misma plata que hay en la cuenta de futuros, metida en el S&P 500 (SPY) y en bitcoin sin tocarla. Arranca con el
// saldo de ese momento y suma o resta cada transferencia, al precio de cuando se ve. Solo lee la cuenta: no opera.
// Se guarda en su propia clave, para no pisar el estado de la copia.
const BENCH = "radar:real:bench";
async function bench(px, nowMs) {
  if (!px || !(px.spy > 0) || !(px.btc > 0) || !(await enabled())) return;
  if (!(await store.once(BENCH + ":rev", 5 * 60000 - 20000))) return;
  const E = (await store.getJSON(KEY).catch(function () { return null; })) || {};
  let B = await store.getJSON(BENCH);
  if (!B || B.conn !== (E.since || null)) { // cuenta recién conectada (o conectada de nuevo): se arranca de cero
    const b = await balanceOf();
    if (!(b.equity > 0)) return;
    B = { conn: E.since || null, since: nowMs, base: b.equity, spyU: b.equity / px.spy, btcU: b.equity / px.btc, flowAt: nowMs };
  } else {
    try {
      const r = await call("GET", "/openApi/swap/v2/user/income", { incomeType: "TRANSFER", startTime: Math.max(B.flowAt, nowMs - 7 * 86400000), endTime: nowMs, limit: 100 }, true);
      (Array.isArray(r) ? r : []).filter(function (x) { return /TRANSFER/i.test(String(x.incomeType || "TRANSFER")) && +x.time > B.flowAt; }).sort(function (a, b) { return a.time - b.time; }).forEach(function (x) {
        const v = +x.income || 0;
        B.base += v; B.spyU = Math.max(0, B.spyU + v / px.spy); B.btcU = Math.max(0, B.btcU + v / px.btc); B.flowAt = +x.time;
      });
    } catch (e) { /* sin dato de transferencias: se prueba en la próxima */ }
  }
  B.spyPx = px.spy; B.btcPx = px.btc; B.at = nowMs;
  await store.setJSON(BENCH, B);
}
function r2(x) { return Math.round(x * 100) / 100; }
function benchView(B, equity, conn) {
  if (!B || !(B.base > 0) || !(equity > 0) || B.conn !== conn) return null;
  const mk = function (v) { return { value: r2(v), pnl: r2(v - B.base), pct: r2((v / B.base - 1) * 100) }; };
  return { since: B.since, at: B.at, base: r2(B.base), own: mk(equity), spy: mk(B.spyU * B.spyPx), btc: mk(B.btcU * B.btcPx) };
}
// También se fija si sacaste plata de futuros (transferencia a spot para retirar): el freno no distingue un retiro de
// una pérdida, así que te recuerda ajustarlo con /freno (pedido de Agus del 21/12).
async function snapshot(nowMs) {
  const out = { messages: [] };
  if (!(await enabled())) return out;
  if (!(await store.once("radar:real:snap", 29 * 60000))) return out;
  const b = await balanceOf();
  const S0 = (await store.getJSON(KEY).catch(function () { return null; })) || {};
  const bv = benchView(await store.getJSON(BENCH).catch(function () { return null; }), b.equity, S0.since || null);
  await store.pipeline([["RPUSH", HIST, JSON.stringify(Object.assign({ t: nowMs, eq: Math.round(b.equity * 100) / 100 }, bv ? { spy: bv.spy.value, btc: bv.btc.value } : {}))], ["LTRIM", HIST, -3000, -1]]);
  try {
    const E = (await store.getJSON(KEY).catch(function () { return null; })) || {};
    const from = Math.max(E.trAt || E.since || nowMs, nowMs - 7 * 86400000);
    const r = await call("GET", "/openApi/swap/v2/user/income", { incomeType: "TRANSFER", startTime: from, endTime: nowMs, limit: 100 }, true);
    const outs = (Array.isArray(r) ? r : []).filter(function (x) { return /TRANSFER/i.test(String(x.incomeType || "TRANSFER")) && +x.income < 0 && +x.time > (E.trLast || 0); });
    if (outs.length) {
      const amt = -outs.reduce(function (a, x) { return a + (+x.income || 0); }, 0);
      const S = await settings();
      const sug = Math.max(0, Math.floor(b.equity / 2 / 10) * 10);
      out.messages.push({ title: "Sacaste plata de futuros: acordate del freno", text: "Vi que pasaste " + usdt(amt) + " de futuros a otra cuenta (¿un retiro?). Ahora el saldo es " + usdt(b.equity) + " y el freno está en " + usdt(S.floor) + ": el freno no distingue un retiro de una pérdida." + (S.paused && S.pausedWhy && /bajó/.test(S.pausedWhy) ? " Ya se activó, así que no estoy abriendo nada." : b.equity < S.floor * 1.3 ? " Quedó muy cerca: con poco que baje, frena solo." : "") + " Si querés seguir operando con este saldo, poné el freno en " + sug + " (la mitad de lo que queda) desde la pestaña Real" + (S.paused ? " y después tocá \"Reanudar\"." : ".") });
      E.trLast = Math.max.apply(null, outs.map(function (x) { return +x.time || 0; }));
    }
    E.trAt = nowMs; await store.setJSON(KEY, E);
  } catch (e) { /* sin dato de transferencias: se prueba en la próxima */ }
  return out;
}
// Todo lo de la pestaña Real: saldo, posiciones vivas en BingX, stops, historial y lo que ganó o perdió según BingX.
async function cartera(nowMs) {
  nowMs = nowMs || Date.now();
  const base = await info();
  if (!base.connected) return { info: base };
  const E = (await store.getJSON(KEY).catch(function () { return null; })) || {};
  const since = E.since || nowMs - 7 * 86400000;
  const SC = (await store.getJSON(KEY + ":stops").catch(function () { return null; })) || {};
  const [bal, pos, inc, hist] = await Promise.all([
    call("GET", "/openApi/swap/v2/user/balance", {}, true).catch(function (e) { return { error: e.message }; }),
    call("GET", "/openApi/swap/v2/user/positions", {}, true).catch(function (e) { return { error: e.message }; }),
    incomeSince(since, nowMs).catch(function (e) { return { error: e.message }; }),
    store.cmd(["LRANGE", HIST, 0, -1]).catch(function () { return []; })
  ]);
  const b = bal && !bal.error ? (bal.balance || bal) : null;
  const BN = await store.getJSON(BENCH).catch(function () { return null; });
  const tracked = E.pos || {};
  const bySym = {}; Object.keys(tracked).forEach(function (id) { const m = tracked[id]; bySym[m.symbol + "|" + m.side] = Object.assign({ id: id }, m); });
  const live = Array.isArray(pos) ? pos.filter(function (q) { return Math.abs(+q.positionAmt) > 0; }).map(function (q) {
    const amt = +q.positionAmt, sideRaw = String(q.positionSide || "").toUpperCase();
    const side = sideRaw === "SHORT" || (sideRaw === "BOTH" && amt < 0) ? "short" : "long";
    const m = bySym[q.symbol + "|" + side] || null;
    const margin = +q.initialMargin || +q.margin || (Math.abs(amt) * (+q.avgPrice) / (+q.leverage || 1));
    return { symbol: q.symbol, name: nice(q.symbol), side: side, qty: Math.abs(amt), entry: +q.avgPrice || null, mark: +q.markPrice || null, pnl: +q.unrealizedProfit || 0, lev: +q.leverage || null, margin: margin, liq: +q.liquidationPrice || null, isolated: q.isolated === true || q.marginType === "ISOLATED" || q.marginType === "isolated",
      copied: !!m, stop: m ? m.stopPrice : null, stopLive: m && SC.seen && SC.seen[m.id] ? SC.seen[m.id].price : null, stopCheckedAt: m && SC.at > m.at + 5 * 60000 ? SC.at : null, openedAt: m ? m.at : (+q.updateTime || null), pageId: m ? m.id : null, waitClose: m ? !!m.waitClose : false };
  }) : null;
  const sums = { pnl: 0, fees: 0, funding: 0, other: 0, byDay: {} };
  if (Array.isArray(inc)) inc.forEach(function (x) {
    const t = String(x.incomeType || ""), v = +x.income || 0;
    if (/TRANSFER/i.test(t)) return;
    if (t === "REALIZED_PNL") sums.pnl += v; else if (t === "TRADING_FEE") sums.fees += v; else if (t === "FUNDING_FEE") sums.funding += v; else sums.other += v;
    const d = new Date(+x.time - 3 * 3600000).toISOString().slice(0, 10);
    sums.byDay[d] = (sums.byDay[d] || 0) + v;
  });
  return {
    info: base, since: E.since || null, startEquity: E.startEquity || null,
    balance: b ? { equity: +b.equity || 0, available: +b.availableMargin || 0, used: +b.usedMargin || 0, unrealized: +b.unrealizedProfit || 0, asset: b.asset || "USDT" } : { error: bal && bal.error || "sin datos" },
    positions: live, positionsError: live ? null : (pos && pos.error) || "sin datos",
    income: Array.isArray(inc) ? sums : { error: inc && inc.error },
    bench: b ? benchView(BN, +b.equity || 0, E.since || null) : null,
    log: (E.log || []).slice(-80), failed: E.failed || {},
    hist: (hist || []).map(store.parse).filter(Boolean),
    limits: { maxLev: MAX_LEV, posShare: MAX_POS_SHARE, totalShare: MAX_TOTAL_SHARE, opensDay: MAX_OPENS_DAY, dayLoss: MAX_DAY_LOSS, dayStop: E.dayStop === arDay(nowMs), opensToday: E.day === new Date(nowMs - 3 * 3600000).toISOString().slice(0, 10) ? (E.opens || 0) : 0, maxScale: MAX_SCALE }
  };
}
// Ingresos de la cuenta de futuros (ganancia realizada, comisiones, financiamiento) desde que se conectó; BingX da hasta 1000 por pedido.
async function incomeSince(since, nowMs) {
  const out = []; let start = Math.max(since, nowMs - 89 * 86400000);
  for (let i = 0; i < 6; i++) {
    const r = await call("GET", "/openApi/swap/v2/user/income", { startTime: start, endTime: nowMs, limit: 1000 }, true);
    const list = Array.isArray(r) ? r : [];
    out.push.apply(out, list);
    if (list.length < 1000) break;
    start = Math.max.apply(null, list.map(function (x) { return +x.time || 0; })) + 1;
  }
  return out;
}
async function viewInfo() {
  const E = (await store.getJSON(KEY).catch(function () { return null; })) || {};
  return { pos: E.pos || {}, failed: E.failed || {}, log: E.log || [], since: E.since || null };
}
async function info() {
  const c = await conf();
  const E = (await store.getJSON(KEY).catch(function () { return null; })) || {};
  const S = await settings();
  return { connected: !!(c.key && c.secret), since: E.since || null, copying: Object.keys(E.pos || {}).length, paused: S.paused, pausedWhy: S.pausedWhy, floor: S.floor, dayStop: E.dayStop === arDay(Date.now()), candado: await candado.exists().catch(function () { return true; }) };
}

// ¿La copia y la Cartera de Claude coinciden? Cada 10 minutos compara las tres cosas (la página, lo que sigue la copia
// y lo que hay de verdad en BingX) y avisa una vez por cada diferencia (pedido de Agus del 21/12). No avisa lo que ya
// avisó por otro lado (mercado cerrado esperando apertura).
async function audit(positions, nowMs) {
  const out = { messages: [] };
  if (!(await enabled())) return out;
  if (!(await store.once(KEY + ":audit", 10 * 60000))) return out;
  const E = (await store.getJSON(KEY).catch(function () { return null; })) || {};
  const pos = E.pos || {}, failed = E.failed || {}, since = E.since || nowMs;
  const futs = (positions || []).filter(function (p) { return p.market === "futuros" && p.perp; });
  const byId = {}; futs.forEach(function (p) { byId[p.id] = p; });
  const issues = [];
  const paused = (await settings()).paused; // frenada a propósito: lo que no copia no es una diferencia
  futs.forEach(function (p) {
    const f = failed[p.id];
    if (paused || onlyTest(p)) return;
    if (p.openedAt >= since && !pos[p.id] && !(f && (f.final || f.waiting)) && nowMs - p.openedAt > 10 * 60000)
      issues.push({ k: "falta:" + p.id, t: p.symbol + ": abierta en la Cartera de Claude desde " + hhmm(p.openedAt) + ", pero no en BingX real" + (f && f.why ? " (último error: " + f.why + ")" : "") + "." });
  });
  Object.keys(pos).forEach(function (id) {
    const m = pos[id];
    if (!byId[id] && !m.waitClose && nowMs - m.at > 10 * 60000) issues.push({ k: "sobra:" + id, t: nice(m.symbol) + ": la Cartera de Claude ya la cerró, pero en BingX real sigue abierta (" + n(m.qty, Math.min(m.prec || 4, 6)) + ")." });
  });
  if (Object.keys(pos).length) {
    let live = null;
    try { live = await call("GET", "/openApi/swap/v2/user/positions", {}, true); } catch (e) { live = null; }
    if (Array.isArray(live)) {
      const q = {}; live.forEach(function (x) { const a = +x.positionAmt; if (!a) return; const sd = String(x.positionSide || "").toUpperCase(); const side = sd === "SHORT" || (sd === "BOTH" && a < 0) ? "short" : "long"; q[x.symbol + "|" + side] = (q[x.symbol + "|" + side] || 0) + Math.abs(a); });
      const want = {}; Object.keys(pos).forEach(function (id) { const m = pos[id]; const k = m.symbol + "|" + m.side; want[k] = want[k] || { qty: 0, prec: m.prec, minQty: m.minQty, symbol: m.symbol, side: m.side, newest: 0 }; want[k].qty += m.qty; want[k].newest = Math.max(want[k].newest, m.at); });
      Object.keys(want).forEach(function (k) {
        const w = want[k], have = q[k] || 0;
        if (nowMs - w.newest < 5 * 60000 || have === 0) return; // si no está, la revisión de cada 5 minutos ya lo maneja
        if (Math.abs(have - w.qty) > Math.max(w.minQty || 0, w.qty * 0.02)) issues.push({ k: "cant:" + k + ":" + w.qty + ":" + have, t: nice(w.symbol) + " (" + (w.side === "short" ? "corto" : "largo") + "): en BingX real hay " + n(have, Math.min(w.prec || 4, 6)) + " y la copia espera " + n(w.qty, Math.min(w.prec || 4, 6)) + ". ¿Cerraste una parte a mano?" });
      });
    }
  }
  const fresh = [];
  for (const it of issues) if (await store.once(KEY + ":desync:" + it.k, 12 * 3600000)) fresh.push(it.t);
  // Con plata de verdad, un stop que falta se repite cada hora hasta que se arregle.
  if (Object.keys(pos).length) out.messages = await stops.check({ key: KEY, call: call, label: "BingX real", repeatH: 1 }, pos, nowMs).catch(function () { return []; });
  if (fresh.length) out.messages.push({ title: "⚠️ BingX real y la Cartera de Claude no coinciden", text: fresh.join("\n") + "\n\nLo reviso solo cada 10 minutos; si sigue igual no te lo repito hasta dentro de 12 horas." });
  return out;
}
function hhmm(ms) { const d = new Date(ms - 3 * 3600000); return String(d.getUTCDate()).padStart(2, "0") + "/" + String(d.getUTCMonth() + 1).padStart(2, "0") + " " + String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0"); }

// Resumen de la cuenta real por Telegram, todos los días a las 21 de Argentina (pedido de Agus del 21/12).
async function daily(nowMs) {
  const out = { messages: [] };
  if (!(await enabled())) return out;
  const ar = new Date(nowMs - 3 * 3600000), today = ar.toISOString().slice(0, 10);
  if (ar.getUTCHours() < 21) return out;
  if (!(await store.once("radar:real:daily:" + today, 30 * 3600000))) return out;
  const c = await cartera(nowMs);
  if (!c.info || !c.info.connected) return out;
  const b = c.balance || {}, inc = c.income || {}, pos = c.positions || [];
  const unreal = pos.reduce(function (a, q) { return a + (q.pnl || 0); }, 0);
  const lines = [];
  if (b.error) lines.push("No pude leer el saldo ahora (" + b.error + ").");
  else lines.push("Saldo: " + usdt(b.equity) + (b.available != null ? " (" + usdt(b.available) + " libres)" : "") + ".");
  if (!inc.error) {
    const dayRes = (inc.byDay || {})[today] || 0;
    const total = inc.pnl + inc.fees + inc.funding + inc.other + unreal;
    lines.push("Hoy, lo ya cerrado dejó " + sg(dayRes) + " (con comisiones y financiamiento). Desde que empezaste: " + sg(total) + (c.startEquity ? " (" + (total >= 0 ? "+" : "−") + n(Math.abs(total / c.startEquity * 100), 1) + "%)" : "") + ", contando lo abierto.");
  }
  if (c.bench) lines.push("Contra el mercado, desde el " + hhmm(c.bench.since) + ": tu cuenta " + pc(c.bench.own.pct) + ", el S&P 500 " + pc(c.bench.spy.pct) + " y bitcoin " + pc(c.bench.btc.pct) + ".");
  const dayStart = Date.parse(today + "T00:00:00Z") + 3 * 3600000;
  const todayLog = (c.log || []).filter(function (x) { return x.at >= dayStart; });
  const opened = todayLog.filter(function (x) { return x.open; }).length, closed = todayLog.filter(function (x) { return !x.open && !x.part; }).length;
  lines.push(opened || closed ? "Hoy abrí " + opened + " y se cerraron " + closed + "." : "Hoy no abrí ni cerré nada.");
  if (pos.length) {
    lines.push("Abierto ahora (" + sg(unreal) + "):");
    pos.forEach(function (q) { lines.push("• " + q.name + " " + (q.side === "short" ? "corto" : "largo") + (q.lev ? " x" + q.lev : "") + ": " + sg(q.pnl) + (q.margin > 0 ? " (" + (q.pnl >= 0 ? "+" : "−") + n(Math.abs(q.pnl / q.margin * 100), 1) + "% del margen)" : "") + (q.stop ? ", stop " + px(q.stop) : q.copied ? "" : ", no es del Radar")); });
  } else lines.push("No hay nada abierto.");
  if (c.info.paused) lines.push("La copia está frenada" + (c.info.pausedWhy ? " (" + c.info.pausedWhy + ")" : "") + ": para seguir, tocá \"Reanudar\" en la pestaña Real.");
  if (c.info.dayStop) lines.push("Saltó el freno del día (más de " + MAX_DAY_LOSS * 100 + "% de pérdida): vuelvo a abrir a partir de mañana.");
  out.messages.push({ title: "Resumen del día de tu BingX real", text: lines.join("\n") });
  return out;
}
function pc(x) { return (x > 0 ? "+" : x < 0 ? "−" : "") + n(Math.abs(x), 1) + "%"; }
function sg(x) { return (x > 0 ? "+" : x < 0 ? "−" : "") + usdt(Math.abs(x)); }

module.exports = { dayLossOf: dayLossOf, audit: audit, daily: daily, enabled: enabled, step: step, status: status, connect: connect, disconnect: disconnect, closeAll: closeAll, settings: settings, setSettings: setSettings, viewInfo: viewInfo, info: info, cartera: cartera, bench: bench, benchView: benchView, snapshot: snapshot, permIssues: permIssues, DEFAULT_FLOOR: DEFAULT_FLOOR };
// Solo para las pruebas.
module.exports._test = { slowMs: function (ms) { SLOW_MS = ms; }, reset: function () { halted = null; haltSaved = false; known = null; pending = null; SLOW_MS = 10000; queue = Promise.resolve(); credCache = { at: 0, c: null }; } };
