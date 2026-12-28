// Espejo de la cartera de Claude en la cuenta DEMO de BingX de Agus (USDT virtual, "VST"). Empieza con "_": no es ruta.
//
// Cada minuto, después de ejecutar las órdenes de la cartera de prueba (_demo.js), compara las posiciones en futuros de
// la página con las que abrió en BingX demo y corrige la diferencia con órdenes de mercado:
//   - posición nueva en la página → la abre en BingX demo con el mismo margen, apalancamiento (margen aislado) y lado;
//   - cierre total o parcial en la página (por decisión, stop, objetivo o liquidación) → cierra lo mismo en BingX demo;
//   - cada posición lleva un stop en BingX demo donde se pierde el 30% del margen (o el de la página, si está más
//     cerca). Regla de Agus del 21/12 (primero 15%, cambiada a 30% el mismo día). Si lo toca, BingX la cierra y la página la cierra también, al mismo precio
//     (la cartera de Claude tiene que ser idéntica a la demo, salvo lo abierto antes de conectarla).
// El horario que manda es el del BingX real (pedido de Agus del 26/12/2026). Si la demo tiene cerrada una acción que en el
// real se opera, la copia espera: abre o cierra acá apenas la demo abre, quizás a otro precio.
// Solo copia las posiciones abiertas después de activarse (las de antes quedan solo en la página).
//
// SEGURIDAD: las órdenes van SOLO a la cuenta demo (open-api-vst). No hay forma de que este código opere con plata real.
// La única consulta a la dirección principal es la de permisos de la clave, para diagnosticar un error al conectar. Usa su propia clave (BINGX_DEMO_KEY y BINGX_DEMO_SECRET, en /etc/radar/bursatil.env
// del servidor), distinta de la de solo lectura. Esa clave tiene que estar limitada a la IP del servidor y sin permiso
// de retiro ni de transferencias.

const crypto = require("crypto");
const store = require("./_store");
const stops = require("./_stops");
const ordenes = require("./_ordenes");

const VST_HOSTS = ["https://open-api-vst.bingx.com", "https://open-api-vst.bingx.pro"];
const KEY = "radar:espejo";
const MAX_TRIES = 4;
const GIVE_UP = 86400000;     // cuánto se sigue preguntando por una apertura sin confirmar
// Topes duros, por si algo saliera mal en la página: la cartera de Claude es de US$1.000 y opera hasta x5.
const MAX_NOTIONAL = 5000;   // tamaño máximo de una posición (margen × apalancamiento), en USDT
const MAX_MARGIN = 1500;     // margen total abierto en la demo, en USDT
const MAX_OPENS_DAY = 15;    // aperturas por día
const WAIT_MAX = 5 * 86400000; // cuánto espera una copia a que la demo abra (alcanza para un fin de semana largo)
const MAX_LOSS = 0.30;       // stop en el exchange: se cierra si pierde el 30% del margen
const RULE = "loss30";

// La clave sale de las variables del servidor o, si no están, de la que Agus pegó en la página (pestaña Claude). Esa se
// guarda cifrada en la memoria con una llave que sale de las variables del servidor (TELEGRAM_TOKEN y la de la base),
// así que ni la memoria ni su respaldo diario la tienen legible.
const CRED = "radar:espejo:clave";
let credCache = { at: 0, c: null };
function boxKey() { return crypto.createHash("sha256").update("espejo|" + (process.env.TELEGRAM_TOKEN || "") + "|" + (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "")).digest(); }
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
  if (process.env.BINGX_DEMO_KEY && process.env.BINGX_DEMO_SECRET) return { key: process.env.BINGX_DEMO_KEY, secret: process.env.BINGX_DEMO_SECRET, from: "servidor" };
  if (!store.enabled()) return { key: "", secret: "" };
  if (Date.now() - credCache.at > 60000) {
    let c = null;
    try { const b = await store.getJSON(CRED); c = b ? Object.assign(unseal(b), { from: "pagina", at: b.at }) : null; } catch (e) { c = null; }
    credCache = { at: Date.now(), c: c };
  }
  return credCache.c || { key: "", secret: "" };
}
async function enabled() { const c = await conf(); return !!(c.key && c.secret) && store.enabled(); }

// Conectar desde la página: prueba la clave contra la cuenta demo y, si anda, la guarda cifrada.
async function connect(key, secret) {
  key = String(key || "").trim(); secret = String(secret || "").trim();
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(key) || !/^[A-Za-z0-9_-]{16,128}$/.test(secret)) throw new Error("Las claves no tienen el formato de BingX. Copialas de nuevo, sin espacios.");
  let bal;
  try { bal = await call("GET", "/openApi/swap/v2/user/balance", {}, true, { key: key, secret: secret }); }
  catch (e) {
    // "Incorrect apiKey" (100413) casi siempre es que se pegaron al revés: se prueba dando vuelta las dos.
    let ok = false;
    if (+e.code === 100413) { try { bal = await call("GET", "/openApi/swap/v2/user/balance", {}, true, { key: secret, secret: key }); const t = key; key = secret; secret = t; ok = true; } catch (e2) { /* sigue el error original */ } }
    if (!ok) {
      // ¿La cuenta demo acepta claves de la cuenta principal? Se prueba con la de solo lectura que ya está en el servidor
      // (una consulta de saldo, en la demo: no opera nada).
      let ro = null;
      if (+e.code === 100413 && process.env.BINGX_API_KEY && process.env.BINGX_API_SECRET) {
        try { await call("GET", "/openApi/swap/v2/user/balance", {}, true, { key: process.env.BINGX_API_KEY, secret: process.env.BINGX_API_SECRET }); ro = "ok"; }
        catch (e3) { ro = +e3.code === 100413 ? "no" : "otro: " + e3.message; }
      }
      // Diagnóstico: ¿la clave existe en la cuenta? Se consulta SOLO qué permisos tiene la clave (no saldo ni órdenes)
      // en la dirección principal de BingX. Es la única consulta de este archivo fuera de la demo y no puede operar.
      let perm = null;
      if (+e.code === 100413) {
        try {
          const all = { timestamp: Date.now(), recvWindow: 5000 };
          const qs = Object.keys(all).sort().map(function (k) { return k + "=" + all[k]; }).join("&");
          const r = await fetch("https://open-api.bingx.com/openApi/v1/account/apiPermissions?" + qs + "&signature=" + crypto.createHmac("sha256", secret).update(qs).digest("hex"), { headers: { "X-BX-APIKEY": key, "X-SOURCE-KEY": "BX-AI-SKILL" }, redirect: "error", signal: AbortSignal.timeout(8000) });
          const j = parseBig(await r.text());
          perm = j && j.code === 0 ? { ok: true, data: j.data } : { ok: false, code: j && j.code, msg: j && j.msg };
        } catch (e4) { perm = { ok: false, msg: String(e4 && e4.message || e4) }; }
      }
      if (perm && perm.ok) throw new Error("La clave es válida en tu cuenta de BingX, pero la cuenta demo no la acepta (error 100413). Avisale a Claude: hay que buscar otra forma de conectar la demo.");
      if (perm && !perm.ok && +perm.code === 100413) throw new Error("BingX no reconoce esa API Key en ninguna cuenta (error 100413): está mal copiada o no se terminó de crear. Fijate en Gestión de API que \"Radar demo\" aparezca en la lista y copiá de nuevo la API Key desde ahí.");
      if (perm && !perm.ok && perm.code) throw new Error("BingX respondió " + perm.code + ": " + perm.msg + ".");
      const why = +e.code === 100413 && ro === "no" ? "La cuenta demo de BingX no acepta claves de la cuenta principal (probé también con tu clave de solo lectura y da el mismo error 100413). Hace falta una clave propia de la demo: avisale a Claude."
        : +e.code === 100413 && ro === "ok" ? "La cuenta demo sí acepta claves de tu cuenta (tu clave de solo lectura entra), así que el problema es la clave nueva: BingX no la reconoce (error 100413). Revisá que esté activa en Gestión de API y copiala de nuevo, o creá otra."
        : +e.code === 100413 ? "BingX no reconoce esa API Key (error 100413). Copiala de nuevo desde Gestión de API: es la que se ve en la lista, no la secreta. Si la acabás de crear, esperá un par de minutos y probá otra vez."
        : /ip/i.test(String(e.message)) ? "BingX rechazó la IP: revisá que la clave tenga la IP 157.151.157.152."
        : "BingX no aceptó la clave: " + (e && e.message || e) + ". Revisá que tenga permiso de futuros perpetuos y la IP 157.151.157.152.";
      throw new Error(why);
    }
  }
  await store.setJSON(CRED, Object.assign(seal({ key: key, secret: secret }), { at: Date.now() }));
  // Se copian solo las posiciones que se abran desde este momento (no las que se abrieron mientras estaba desconectada).
  const E = (await store.getJSON(KEY).catch(function () { return null; })) || { pos: {}, failed: {} };
  E.since = Date.now(); await store.setJSON(KEY, E);
  credCache = { at: 0, c: null };
  const b = bal && (bal.balance || bal);
  return { balance: b ? +b.equity || +b.balance || 0 : null, asset: b && b.asset || "VST" };
}
async function disconnect() { await store.del(CRED); credCache = { at: 0, c: null }; }
async function info() {
  const c = await conf();
  const E = (await store.getJSON(KEY).catch(function () { return null; })) || {};
  return { connected: !!(c.key && c.secret), from: c.from || null, since: E.since || null, copying: Object.keys(E.pos || {}).length };
}

function parseBig(text) { return JSON.parse(String(text).replace(/([:\[,]\s*)(\d{16,})(?=\s*[,\}\]])/g, '$1"$2"')); }

async function call(method, path, params, signed, creds) {
  const c = creds || await conf();
  const all = Object.assign({}, params || {}, signed ? { timestamp: Date.now(), recvWindow: 5000 } : {});
  const qs = Object.keys(all).sort().map(function (k) { return k + "=" + all[k]; }).join("&");
  const url = path + "?" + qs + (signed ? "&signature=" + crypto.createHmac("sha256", c.secret).update(qs).digest("hex") : "");
  let lastErr;
  for (const host of VST_HOSTS) {
    let r;
    try {
      r = await fetch(host + url, { method: method, headers: Object.assign({ "X-SOURCE-KEY": "BX-AI-SKILL" }, signed ? { "X-BX-APIKEY": c.key } : {}), redirect: "error", signal: AbortSignal.timeout(8000) });
    } catch (e) { lastErr = e; if (method !== "GET") break; continue; } // una orden no se repite en el otro dominio
    const j = parseBig(await r.text());
    if (!r.ok || (j && j.code !== 0)) { const e = new Error((j && j.msg) || ("HTTP " + r.status)); e.code = j && j.code; e.bingx = true; throw e; }
    return j.data;
  }
  throw lastErr || new Error("BingX demo no respondió");
}

// Reglas de cada contrato (decimales de la cantidad y mínimo), una vez por hora.
let contractsCache = { at: 0, map: null };
async function contracts() {
  if (contractsCache.map && Date.now() - contractsCache.at < 3600000) return contractsCache.map;
  const list = await call("GET", "/openApi/swap/v2/quote/contracts", {}, false);
  const map = {};
  (list || []).forEach(function (c) { if (c && c.symbol) map[c.symbol] = { prec: +c.quantityPrecision || 0, pricePrec: c.pricePrecision != null ? +c.pricePrecision : 2, minQty: +c.tradeMinQuantity || 0, minUsd: +c.tradeMinUSDT || 0 }; });
  contractsCache = { at: Date.now(), map: map };
  return map;
}
function roundQty(q, prec) { const f = Math.pow(10, prec); return Math.floor(q * f + 1e-9) / f; }

async function dualMode() {
  try { const d = await call("GET", "/openApi/swap/v1/positionSide/dual", {}, true); return String(d && d.dualSidePosition) !== "false"; }
  catch (e) { return true; } // por defecto BingX usa largos y cortos separados
}

// Deja el contrato listo (no compra nada).
async function prepare(sym, side, lev, dual) {
  try { await call("POST", "/openApi/swap/v2/trade/marginType", { symbol: sym, marginType: "ISOLATED" }, true); } catch (e) { /* ya estaba en aislado o tiene posición */ }
  await call("POST", "/openApi/swap/v2/trade/leverage", { symbol: sym, side: ps(side, dual), leverage: lev }, true);
}
function ps(side, dual) { return dual ? (side === "short" ? "SHORT" : "LONG") : "BOTH"; }
function openOn(sym, side, qty, dual, id) {
  return call("POST", "/openApi/swap/v2/trade/order", { symbol: sym, side: side === "short" ? "SELL" : "BUY", positionSide: ps(side, dual), type: "MARKET", quantity: qty, clientOrderId: id }, true);
}
async function closeOn(sym, side, qty, dual, id) {
  const o = { symbol: sym, side: side === "short" ? "BUY" : "SELL", positionSide: ps(side, dual), type: "MARKET", quantity: qty, clientOrderId: id };
  if (!dual) o.reduceOnly = "true";
  return call("POST", "/openApi/swap/v2/trade/order", o, true);
}
function roundPx(p, prec) { const f = Math.pow(10, prec); return Math.round(p * f) / f; }
async function placeStop(sym, side, stopPrice, dual, qty) {
  // BingX pide la cantidad ("quantity or stopPrice is must"); si se cierra una parte, se vuelve a poner.
  const o = { symbol: sym, side: side === "short" ? "BUY" : "SELL", positionSide: dual ? (side === "short" ? "SHORT" : "LONG") : "BOTH", type: "STOP_MARKET", stopPrice: stopPrice, quantity: qty, workingType: "MARK_PRICE" };
  if (!dual) o.reduceOnly = "true";
  const d = await call("POST", "/openApi/swap/v2/trade/order", o, true);
  const x = d && (d.order || d); const id = x && (x.orderId || x.orderID);
  if (!id) throw new Error("BingX no devolvió el número de la orden de stop");
  return String(id);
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
// El de la página si está más cerca; si no (o si no tiene), donde se pierde el 30% del margen.
function stopFor(p, entry) {
  const k = MAX_LOSS / p.lev;
  const cap = p.side === "short" ? entry * (1 + k) : entry * (1 - k);
  if (p.stop > 0 && (p.side === "short" ? p.stop <= cap : p.stop >= cap)) return { price: p.stop, page: true };
  return { price: cap, page: false, pageWider: p.stop > 0 };
}
// Cuándo reintentar un stop que falló: 2, 4, 8… minutos (hasta 30), o lo que diga BingX si avisa que frenó los pedidos.
function retryAt(err, tries, nowMs) {
  const m = /retry after time:\s*(\d{13})/i.exec(String(err && err.message || err));
  return m ? +m[1] + 5000 : nowMs + Math.min(30, Math.pow(2, Math.max(1, tries))) * 60000;
}
function fillPrice(d) { const o = d && (d.order || d); const p = +(o && (o.avgPrice || o.price)); return p > 0 ? p : null; }

function short(sym) { return String(sym).replace(/^NCSK|2USD-USDT$|-USDT$/g, ""); }
// La apertura quedó confirmada: se la sigue, y la página toma el precio de la demo.
function register(E, id, it, qty, price, nowMs, out) {
  E.pos[id] = { symbol: it.symbol, side: it.side, lev: it.lev, qty: qty, qty0: qty, page0: it.page0 * qty / it.qty, minQty: it.minQty, prec: it.prec, pricePrec: it.pricePrec, at: nowMs, price: price, margin: it.margin * qty / it.qty };
  delete E.intent[id]; delete E.failed[id];
  if (price) out.fills.push({ id: id, kind: "open", price: price, qty: qty, at: nowMs });
  out.messages.push({ fill: id, title: "Abrí " + (it.side === "short" ? "corto" : "largo") + " x" + it.lev + " en " + it.name, text: "Copié en tu cuenta demo la posición de la página: " + n(qty, Math.min(it.prec, 6)) + " de " + it.symbol + (price ? " a " + px(price) : "") + " (en la página entró a " + px(it.entry) + "), margen aislado. Le pongo un stop en BingX donde se pierde el " + MAX_LOSS * 100 + "% del margen, o el de la página si está más cerca." });
}
// Cierre confirmado: se descuenta de lo que se sigue.
async function closed(E, id, price, qty, part, why, nowMs, out) {
  const m = E.pos[id], loss = why === "loss";
  if (part) { m.qty = roundQty(m.qty - qty, m.prec); m.closes = (m.closes || 0) + 1; delete m.close; m.waitClose = false; }
  else { await cancelOrder(m.symbol, m.stopId, E); delete E.pos[id]; }
  // Registro de cierres en la demo, para mostrar en la página a qué precio se cerró allá.
  E.log = (E.log || []).concat([{ posId: id, at: nowMs, price: price, qty: qty, part: part, entry: m.price || null, stop: loss || undefined }]).slice(-150);
  if (loss) {
    E.failed[id] = { tries: 0, final: true, stopped: true, why: "la cerré porque perdía más del " + MAX_LOSS * 100 + "% del margen" };
    if (price || m.pageLast) out.fills.push({ id: id, kind: "exit", price: price || m.pageLast, qty: qty, at: nowMs, why: "Ya perdía más del " + MAX_LOSS * 100 + "% del margen en tu BingX demo y la cerré ahí; la cierro también acá para que la cartera sea idéntica a la demo." });
    out.messages.push({ fill: id, title: "Cerré " + short(m.symbol) + " en la demo: perdía más del " + MAX_LOSS * 100 + "%", text: "En tu cuenta demo la posición ya perdía más del " + MAX_LOSS * 100 + "% del margen, así que la cerré" + (price ? " a " + px(price) : "") + (m.price ? " (había entrado a " + px(m.price) + ")" : "") + "." });
    return;
  }
  if (price) out.fills.push({ id: id, kind: "close", price: price, qty: qty, at: nowMs });
  out.messages.push({ fill: id, title: (part ? "Cerré una parte de " : "Cerré ") + short(m.symbol), text: "Como en la página, cerré " + n(qty, Math.min(m.prec, 6)) + " de " + m.symbol + " en tu cuenta demo" + (price ? " a " + px(price) : "") + (m.price && price ? " (había entrado a " + px(m.price) + ")" : "") + "." });
}
// Manda un cierre una sola vez: primero lo anota y, si no se sabe si entró, queda en m.close hasta confirmarlo.
async function sendClose(E, id, qty, part, why, dual, nowMs, out, save) {
  const m = E.pos[id];
  const c = m.close = { cid: ordenes.clientId("c", ["demo", id, m.at, m.closes || 0]), qty: qty, part: part, why: why, at: nowMs };
  try { await save(); } catch (e) { delete m.close; throw e; } // sin anotarlo no se manda
  try {
    const d = await closeOn(m.symbol, m.side, qty, dual, c.cid);
    await closed(E, id, fillPrice(d), qty, part, why, nowMs, out);
    return null;
  } catch (e) {
    // Con la demo cerrada no se ejecuta nada: un error que contestó BingX es seguro.
    if (ordenes.noPosition(e) || ordenes.notEntered(e) || (e.bingx && !(await demoOpen(m.symbol, nowMs)))) { delete m.close; m.closes = (m.closes || 0) + 1; return e; }
    const r = await ordenes.lookup(call, m.symbol, c.cid);
    if (r.state === "in") await closed(E, id, r.price, r.qty, part, why, nowMs, out);
    else out.messages.push({ title: "No sé si se cerró " + short(m.symbol) + " en la demo", text: "Mandé el cierre y no recibí la respuesta (" + (e && e.message || e) + "). No lo vuelvo a mandar: sigo consultando. Revisá la posición en tu BingX demo." });
    return null;
  }
}

function n(x, d) { return Number(x).toLocaleString("es-AR", { minimumFractionDigits: d, maximumFractionDigits: d }); }
function px(x) { return "US$" + (x >= 1 ? n(x, 2) : Number(x).toPrecision(4).replace(".", ",")); }

// positions: las posiciones abiertas de la cartera de la página (st.positions de _demo.js).
async function step(positions, nowMs) {
  const out = { messages: [], fills: [], error: null }; // fills: precios reales, para que la página use los mismos
  if (!(await enabled())) return out;
  let E = await store.getJSON(KEY);
  if (!E) { E = { since: nowMs, pos: {}, failed: {} }; await store.setJSON(KEY, E); } // desde acá se copian las nuevas
  E.pos = E.pos || {}; E.failed = E.failed || {}; E.intent = E.intent || {};
  const save = function () { return store.setJSON(KEY, E); };
  const futs = (positions || []).filter(function (p) { return p.market === "futuros" && p.perp; });
  const want = futs.filter(function (p) { return p.openedAt >= E.since && !E.pos[p.id] && !E.intent[p.id] && !(E.failed[p.id] && E.failed[p.id].final); });
  const byId = {}; futs.forEach(function (p) { byId[p.id] = p; });
  const toFixNow = function () { return Object.keys(E.pos).filter(function (id) {
    const m = E.pos[id], p = byId[id];
    if (!p) return true;
    const target = m.qty0 * (p.qty / m.page0);
    return m.qty - target > Math.max(m.minQty || 0, m.qty0 * 0.02);
  }); };
  const unsure = Object.keys(E.intent).length || (E.cancel || []).length || Object.keys(E.pos).some(function (id) { return E.pos[id].close; });
  const restop = Object.keys(E.pos).filter(function (id) { const p = byId[id], m = E.pos[id]; return p && m && (!m.stopId || m.rule !== RULE || (p.stop > 0 && Math.abs((m.pageStop || 0) - p.stop) > 1e-9) || (m.stopQty != null && Math.abs(m.stopQty - m.qty) > 1e-12)); });
  const checkGone = Object.keys(E.pos).some(function (id) { return E.pos[id].stopId; }) && nowMs - (E.checkedAt || 0) > 5 * 60000;
  if (!want.length && !toFixNow().length && !restop.length && !checkGone && !unsure) return out;
  let changed = false;
  try {
    const cmap = await contracts();
    const dual = E.dual != null && nowMs - (E.dualAt || 0) < 6 * 3600000 ? E.dual : (E.dual = await dualMode(), E.dualAt = nowMs, E.dual);
    // Lo que quedó sin confirmar: se pregunta por su identificador, nunca se manda de nuevo.
    for (const id of Object.keys(E.intent)) {
      const it = E.intent[id];
      if (it.nextAt && nowMs < it.nextAt) continue;
      const r = await ordenes.lookup(call, it.symbol, it.cid);
      changed = true;
      if (r.state === "in") register(E, id, it, r.qty, r.price, nowMs, out); // el stop se pone más abajo
      else if (r.state === "out" || nowMs - it.at > GIVE_UP) {
        delete E.intent[id];
        E.failed[id] = { tries: 1, final: true, why: r.state === "out" ? "BingX canceló la orden" : "no pude confirmar si la orden entró" };
        out.messages.push({ title: "No pude copiar " + it.name, text: r.state === "out" ? "BingX demo canceló la orden sin ejecutarla." : "Pasó un día y no pude confirmar si la orden entró: mirá en tu BingX demo si hay una posición en " + it.symbol + "." });
      } else if (nowMs - it.at > 10 * 60000) it.nextAt = nowMs + 10 * 60000;
    }
    for (const id of Object.keys(E.pos)) {
      const m = E.pos[id], c = m.close;
      if (!c) continue;
      const r = await ordenes.lookup(call, m.symbol, c.cid);
      if (r.state === "in") { await closed(E, id, r.price, r.qty, c.part, c.why, nowMs, out); changed = true; }
      else if (r.state === "out") { delete m.close; m.closes = (m.closes || 0) + 1; changed = true; }
    }
    if ((E.cancel || []).length) {
      const pending = E.cancel; E.cancel = []; changed = true;
      for (const c of pending) {
        try { await call("DELETE", "/openApi/swap/v2/trade/order", { symbol: c.symbol, orderId: c.id }, true); }
        catch (e) { if (!ordenes.noPosition(e) && ++c.tries < 30) E.cancel.push(c); }
      }
    }
    const toFix = toFixNow().filter(function (id) { return !E.pos[id].close; });
    // ¿BingX cerró alguna por el stop del 30%? Se deja de seguir (la página sigue igual).
    if (checkGone) {
      E.checkedAt = nowMs; changed = true;
      const open = await call("GET", "/openApi/swap/v2/user/positions", {}, true);
      const live = {}; (Array.isArray(open) ? open : []).forEach(function (q) { if (Math.abs(+q.positionAmt) > 0) live[q.symbol + "|" + String(q.positionSide || "").toUpperCase()] = true; });
      for (const id of Object.keys(E.pos)) {
        const m = E.pos[id];
        if (!m.stopId || nowMs - m.at < 2 * 60000) continue;
        if (live[m.symbol + "|" + (m.side === "short" ? "SHORT" : "LONG")] || live[m.symbol + "|BOTH"]) continue;
        // ¿La cerró el stop (orden ejecutada) o la cerraste a mano en BingX demo?
        let exitPx = null, byStop = false;
        try { const o = await call("GET", "/openApi/swap/v2/trade/order", { symbol: m.symbol, orderId: m.stopId }, true); const x = o && (o.order || o); if (+(x && x.avgPrice) > 0 && /FILLED/i.test(String(x.status || "FILLED"))) { exitPx = +x.avgPrice; byStop = true; } } catch (e) { exitPx = null; }
        if (!byStop) { await cancelOrder(m.symbol, m.stopId, E); const pg = byId[id]; exitPx = pg && pg.last > 0 ? pg.last : null; }
        exitPx = exitPx || m.stopPrice || null;
        delete E.pos[id];
        if (exitPx) out.fills.push({ id: id, kind: "exit", reason: byStop ? "stop" : "orden", price: exitPx, qty: m.qty, at: nowMs, why: byStop
          ? "Tocó el stop en tu BingX demo (" + px(exitPx) + "): la regla es cerrar si se pierde el " + MAX_LOSS * 100 + "% del margen, o antes si mi stop estaba más cerca. La cierro también acá para que la cartera sea idéntica a la demo."
          : "Ya no estaba abierta en tu BingX demo (la cerraste ahí o la cerró BingX). La cierro también acá, al último precio (" + px(exitPx) + "), para que la cartera sea idéntica a la demo." });
        E.failed[id] = { tries: 0, final: true, stopped: true, why: "BingX la cerró el " + new Date(nowMs - 3 * 3600000).toISOString().slice(5, 16).replace(/^(\d\d)-(\d\d)T/, "$2/$1 ") + " por el stop en " + (m.stopPrice ? px(m.stopPrice) : "el exchange") + " (el " + MAX_LOSS * 100 + "% del margen o el de la página)" };
        E.log = (E.log || []).concat([{ posId: id, at: nowMs, price: exitPx, qty: m.qty, part: false, entry: m.price || null, stop: true }]).slice(-150);
        const nm = m.symbol.replace(/^NCSK|2USD-USDT$|-USDT$/g, "");
        out.messages.push(byStop
          ? { fill: id, title: "BingX demo cerró " + nm + " por el stop", text: "En tu cuenta demo tocó el stop" + (exitPx ? " y se cerró a " + px(exitPx) : "") + (m.price ? " (había entrado a " + px(m.price) + ")" : "") + ". La regla: cerrar si se pierde el " + MAX_LOSS * 100 + "% del margen, o antes si el stop de la cartera estaba más cerca." }
          : { fill: id, title: nm + " ya no está en BingX demo", text: "La posición de " + m.symbol + " se cerró en tu cuenta demo sin pasar por mí (a mano o por BingX)" + (exitPx ? "; tomo el último precio, " + px(exitPx) : "") + "." });
      }
    }
    for (const p of want) {
      const c = cmap[p.perp];
      const fail = function (why, final) {
        const f = E.failed[p.id] = E.failed[p.id] || { tries: 0 };
        f.tries++; f.why = why; f.final = final || f.tries >= MAX_TRIES; changed = true;
        if (f.final) out.messages.push({ title: "No pude copiar " + p.symbol, text: "La posición de la página (" + (p.side === "short" ? "corto" : "largo") + " x" + p.lev + " en " + p.perp + ") no se abrió en tu cuenta demo: " + why + "." });
      };
      const wait = function (why) {
        const f = E.failed[p.id] = E.failed[p.id] || { tries: 0 };
        if (!f.waiting) { f.waiting = true; changed = true; out.messages.push({ title: "Espero la apertura para copiar " + p.symbol, text: "La cuenta demo de BingX no deja operar " + p.perp + " ahora" + (why ? " (" + why + ")" : "") + ". La copio ahí apenas abra; el precio puede ser distinto al de la página." }); }
      };
      // En la demo está cerrada aunque en el BingX real se opere: se espera sin intentar.
      if (nowMs - p.openedAt < WAIT_MAX && !(await demoOpen(p.perp, nowMs))) { wait(); continue; }
      if (!c) { fail("ese contrato no está en la cuenta demo de BingX", true); continue; }
      const qty = roundQty(p.qty, c.prec);
      if (!(qty > 0) || qty < c.minQty) { fail("la cantidad (" + p.qty + ") es menor que el mínimo de BingX (" + c.minQty + ")", true); continue; }
      const notional = qty * p.entry, margin = notional / p.lev;
      const openMargin = Object.keys(E.pos).reduce(function (s, k) { return s + (E.pos[k].margin || 0) * (E.pos[k].qty / E.pos[k].qty0); }, 0) + Object.keys(E.intent).reduce(function (s, k) { return s + E.intent[k].margin; }, 0);
      const day = new Date(nowMs - 3 * 3600000).toISOString().slice(0, 10);
      if (E.day !== day) { E.day = day; E.opens = 0; }
      if (!(notional <= MAX_NOTIONAL)) { fail("la posición sería de " + Math.round(notional) + " USDT y el tope es " + MAX_NOTIONAL, true); continue; }
      if (openMargin + margin > MAX_MARGIN) { fail("con esta pasaría de " + MAX_MARGIN + " USDT de margen abierto en la demo", true); continue; }
      if (E.opens >= MAX_OPENS_DAY) { fail("ya abrí " + MAX_OPENS_DAY + " posiciones hoy en la demo", true); continue; }
      // No se abrió. Mercado cerrado o contrato suspendido (los perpetuos de la mayoría de las acciones siguen el horario
      // de Wall Street): no cuenta como intento; se vuelve a probar cada minuto hasta que abra, por hasta 5 días.
      const rejected = async function (e) {
        const msg = String(e && e.message || e), shut = ordenes.marketClosed(e);
        if (shut) await store.setJSON("radar:espejo:cerrado:" + p.perp, { at: nowMs, msg: msg.slice(0, 120) }, 7 * 86400000).catch(function () {});
        if (shut && nowMs - p.openedAt < WAIT_MAX) wait(msg);
        else fail(msg);
      };
      try { await prepare(p.perp, p.side, p.lev, dual); } catch (e) { await rejected(e); continue; }
      const attempt = E.failed[p.id] && E.failed[p.id].attempt || 0;
      const it = { cid: ordenes.clientId("o", ["demo", p.id, attempt]), symbol: p.perp, name: p.symbol, side: p.side, lev: p.lev, qty: qty, page0: p.qty, entry: p.entry, minQty: c.minQty, prec: c.prec, pricePrec: c.pricePrec, margin: margin, at: nowMs };
      // Primero se anota la intención. Si no se puede guardar, no se abre.
      E.intent[p.id] = it; E.opens = (E.opens || 0) + 1;
      try { await save(); } catch (e) { delete E.intent[p.id]; E.opens--; out.error = "BingX demo: no pude guardar antes de abrir " + p.symbol + ", no la abro (" + (e && e.message || e) + ")"; break; }
      let filled = null;
      try {
        const d = await openOn(p.perp, p.side, qty, dual, it.cid);
        filled = { qty: qty, price: fillPrice(d) };
      } catch (e) {
        if (ordenes.notEntered(e)) {
          delete E.intent[p.id]; E.opens--; changed = true; await rejected(e);
          // Rechazada por BingX: la próxima va con otro identificador. Si no llegó a salir, puede repetir el mismo.
          if (e.bingx) (E.failed[p.id] = E.failed[p.id] || { tries: 0 }).attempt = attempt + 1;
          continue;
        }
        const r = await ordenes.lookup(call, p.perp, it.cid);
        if (r.state === "in") filled = r;
        else {
          E.failed[p.id] = { tries: 1, why: "no sé si la orden entró" }; changed = true;
          out.messages.push({ title: "No sé si se abrió " + p.symbol + " en la demo", text: "Mandé la orden y no recibí la respuesta (" + (e && e.message || e) + "). No la vuelvo a mandar: sigo consultando." });
          continue;
        }
      }
      register(E, p.id, it, filled.qty, filled.price, nowMs, out);
      changed = true;
      // Se guarda antes del stop; el último guardado, al final, deja anotado el stop.
      await save().catch(function (e) { out.error = "BingX demo, guardar " + p.symbol + ": " + (e && e.message || e); });
    }
    // Stops: el que falta, el de la regla nueva o el que movió la página.
    for (const id of Object.keys(E.pos)) {
      const m = E.pos[id], p = byId[id];
      if (!p || m.close || toFix.indexOf(id) >= 0) continue;
      const pageChanged = p.stop > 0 && Math.abs((m.pageStop || 0) - p.stop) > 1e-9;
      const qtyChanged = m.stopQty != null && Math.abs(m.stopQty - m.qty) > 1e-12;
      if (m.stopTryAt && nowMs < m.stopTryAt) continue; // BingX limita los pedidos con error: se espera antes de reintentar
      if (m.stopId && m.rule === RULE && !pageChanged && !qtyChanged) continue;
      const st = stopFor(p, m.price || p.entry), stopPrice = roundPx(st.price, m.pricePrec != null ? m.pricePrec : 2);
      if (m.stopId && m.rule === RULE && !qtyChanged && Math.abs((m.stopPrice || 0) - stopPrice) < 1e-12) { m.pageStop = p.stop || 0; changed = true; continue; }
      // Ya pierde el 30% o más (por ejemplo, una que estaba abierta antes de la regla): se cierra ahora.
      if (!st.page && p.last > 0 && (m.side === "short" ? p.last >= stopPrice : p.last <= stopPrice)) {
        try {
          m.pageLast = p.last;
          const e = await sendClose(E, id, m.qty, false, "loss", dual, nowMs, out, save);
          changed = true;
          if (e) { if (!m.lossErr) out.error = "BingX demo, cierre por pérdida de " + p.symbol + ": " + (e && e.message || e); m.lossErr = (m.lossErr || 0) + 1; }
        } catch (e) { out.error = "BingX demo, cierre por pérdida de " + p.symbol + ": " + (e && e.message || e); }
        continue;
      }
      try {
        const newId = await ensureStop(E, m, stopPrice, dual);
        if (m.stopId && m.stopId !== newId) await cancelOrder(m.symbol, m.stopId, E);
        const moved = !!m.stopId;
        const samePx = moved && Math.abs((m.stopPrice || 0) - stopPrice) < 1e-12;
        m.stopId = newId; m.stopPrice = stopPrice; m.pageStop = p.stop || 0; m.rule = RULE; m.stopQty = m.qty; m.stopErrMsg = null; m.stopErr = 0; m.stopTryAt = 0; changed = true;
        if (moved && !samePx) out.messages.push({ title: "Moví el stop de " + p.symbol + " en la demo", text: "Stop en BingX demo en " + px(stopPrice) + (st.page ? ", igual que en la página." : ": ahí se pierde el " + MAX_LOSS * 100 + "% del margen" + (st.pageWider ? " (el de la página está más lejos)." : ".")) });
        else m.stopNote = st.page ? "el de la página" : MAX_LOSS * 100 + "% del margen";
      } catch (e) {
        if (!m.stopErr) out.error = "BingX demo, stop de " + p.symbol + ": " + (e && e.message || e);
        m.stopErr = (m.stopErr || 0) + 1; m.stopErrMsg = String(e && e.message || e).slice(0, 160); m.stopTryAt = retryAt(e, m.stopErr, nowMs); changed = true;
      }
    }
    for (const id of toFix) {
      const m = E.pos[id], p = byId[id];
      const target = p ? roundQty(m.qty0 * (p.qty / m.page0), m.prec) : 0;
      const qty = p ? roundQty(m.qty - target, m.prec) : m.qty;
      const e = await sendClose(E, id, qty, !!p, "page", dual, nowMs, out, save);
      changed = true;
      if (!e) continue;
      // Con la demo cerrada, cualquier error es de horario: se espera a que abra y se vuelve a probar cada minuto.
      const demoClosed = !(await demoOpen(m.symbol, nowMs));
      // Si BingX dice que no hay posición (por ejemplo, la liquidó antes), se deja de seguir.
      if (!demoClosed && ordenes.noPosition(e)) { await cancelOrder(m.symbol, m.stopId, E); delete E.pos[id]; out.messages.push({ title: "Dejé de seguir " + m.symbol, text: "BingX demo ya no tenía esa posición (" + e.message + "); puede que la haya liquidado antes que la página." }); }
      else if (demoClosed || ordenes.marketClosed(e)) {
        await store.setJSON("radar:espejo:cerrado:" + m.symbol, { at: nowMs, msg: String(e.message).slice(0, 120) }, 7 * 86400000).catch(function () {});
        if (!m.waitClose) { m.waitClose = true; out.messages.push({ title: "Espero la apertura para cerrar " + m.symbol, text: "En la página ya la cerré, pero la cuenta demo de BingX no deja operar " + m.symbol + " ahora (" + e.message + "). La cierro en tu cuenta demo apenas abra el mercado." }); }
      }
      else { m.errors = (m.errors || 0) + 1; out.error = "BingX demo: " + (e && e.message || e); }
    }
  } catch (e) { out.error = "BingX demo: " + String(e && e.message || e); }
  if (changed) await store.setJSON(KEY, E);
  return out;
}

// Para /bingxdemo: saldo, posiciones abiertas en la cuenta demo y lo que sigue el espejo.
async function status() {
  if (!(await enabled())) return { enabled: false };
  const E = (await store.getJSON(KEY)) || { pos: {}, failed: {} };
  const [bal, pos] = await Promise.all([
    call("GET", "/openApi/swap/v2/user/balance", {}, true).catch(function (e) { return { error: e.message }; }),
    call("GET", "/openApi/swap/v2/user/positions", {}, true).catch(function (e) { return { error: e.message }; })
  ]);
  const S = (await store.getJSON(KEY + ":stops").catch(function () { return null; })) || {};
  return { enabled: true, stops: S, since: E.since || null, tracked: E.pos, failed: E.failed, balance: bal, positions: pos };
}

// ¿Se está operando ahora este perpetuo en la cuenta demo? Algunas acciones tienen ahí un horario más corto que en la
// cuenta real (XOM cerraba a las 17:45 de Argentina). Se mira la última operación del contrato en la demo (dato público).
// Cerrado = ninguna operación en los últimos 30 minutos. Si no se puede saber, se da por abierto.
const openCache = {};
async function demoOpen(symbol, nowMs) {
  const c = openCache[symbol];
  if (c && nowMs - c.at < 120000) return c.open;
  let open = true;
  try {
    const d = await call("GET", "/openApi/swap/v2/quote/trades", { symbol: symbol, limit: 1 }, false);
    const t = Array.isArray(d) ? d[0] : null;
    open = !!(t && nowMs - +t.time < 30 * 60000);
  } catch (e) { open = e && e.code != null ? false : true; } // si BingX contestó con un error, ese contrato no se está operando
  openCache[symbol] = { at: nowMs, open: open };
  return open;
}

// Para la página: qué se copió en la demo (precio de entrada, cierres y lo que espera la apertura).
async function viewInfo() {
  const E = (await store.getJSON(KEY).catch(function () { return null; })) || {};
  const S = (await store.getJSON(KEY + ":stops").catch(function () { return null; })) || {};
  return { stops: S, pos: E.pos || {}, failed: E.failed || {}, log: E.log || [], since: E.since || null };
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
  futs.forEach(function (p) {
    const f = failed[p.id];
    if (p.openedAt >= since && !pos[p.id] && !(f && (f.final || f.waiting)) && nowMs - p.openedAt > 10 * 60000)
      issues.push({ k: "falta:" + p.id, t: p.symbol + ": abierta en la Cartera de Claude desde " + hhmm(p.openedAt) + ", pero no en BingX demo" + (f && f.why ? " (último error: " + f.why + ")" : "") + "." });
  });
  Object.keys(pos).forEach(function (id) {
    const m = pos[id];
    if (!byId[id] && !m.waitClose && nowMs - m.at > 10 * 60000) issues.push({ k: "sobra:" + id, t: nice(m.symbol) + ": la Cartera de Claude ya la cerró, pero en BingX demo sigue abierta (" + n(m.qty, Math.min(m.prec || 4, 6)) + ")." });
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
        if (Math.abs(have - w.qty) > Math.max(w.minQty || 0, w.qty * 0.02)) issues.push({ k: "cant:" + k + ":" + w.qty + ":" + have, t: nice(w.symbol) + " (" + (w.side === "short" ? "corto" : "largo") + "): en BingX demo hay " + n(have, Math.min(w.prec || 4, 6)) + " y la copia espera " + n(w.qty, Math.min(w.prec || 4, 6)) + ". ¿Cerraste una parte a mano?" });
      });
    }
  }
  const fresh = [];
  for (const it of issues) if (await store.once(KEY + ":desync:" + it.k, 12 * 3600000)) fresh.push(it.t);
  if (Object.keys(pos).length) out.messages = await stops.check({ key: KEY, call: call, label: "BingX demo", repeatH: 6 }, pos, nowMs).catch(function () { return []; });
  if (fresh.length) out.messages.push({ title: "⚠️ BingX demo y la Cartera de Claude no coinciden", text: fresh.join("\n") + "\n\nLo reviso solo cada 10 minutos; si sigue igual no te lo repito hasta dentro de 12 horas." });
  return out;
}
function nice(sym) { return String(sym).replace(/^NCSK/, "").replace(/2USD-USDT$|-USDT$/, ""); }
function hhmm(ms) { const d = new Date(ms - 3 * 3600000); return String(d.getUTCDate()).padStart(2, "0") + "/" + String(d.getUTCMonth() + 1).padStart(2, "0") + " " + String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0"); }

module.exports = { audit: audit, viewInfo: viewInfo, demoOpen: demoOpen, enabled: enabled, step: step, status: status, connect: connect, disconnect: disconnect, info: info, VST_HOSTS: VST_HOSTS };
