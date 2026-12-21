// Espejo de la cartera de Claude en la cuenta DEMO de BingX de Agus (USDT virtual, "VST"). Empieza con "_": no es ruta.
//
// Cada minuto, después de ejecutar las órdenes de la cartera de prueba (_demo.js), compara las posiciones en futuros de
// la página con las que abrió en BingX demo y corrige la diferencia con órdenes de mercado:
//   - posición nueva en la página → la abre en BingX demo con el mismo margen, apalancamiento (margen aislado) y lado;
//   - cierre total o parcial en la página (por decisión, stop, objetivo o liquidación) → cierra lo mismo en BingX demo;
//   - cada posición lleva un stop en BingX demo donde se pierde el 30% del margen (o el de la página, si está más
//     cerca). Regla de Agus del 21/12 (primero 15%, cambiada a 30% el mismo día). Si lo toca, BingX la cierra y la página la cierra también, al mismo precio
//     (la cartera de Claude tiene que ser idéntica a la demo, salvo lo abierto antes de conectarla).
// Solo copia las posiciones abiertas después de activarse (las de antes quedan solo en la página).
//
// SEGURIDAD: las órdenes van SOLO a la cuenta demo (open-api-vst). No hay forma de que este código opere con plata real.
// La única consulta a la dirección principal es la de permisos de la clave, para diagnosticar un error al conectar. Usa su propia clave (BINGX_DEMO_KEY y BINGX_DEMO_SECRET, en /etc/radar/bursatil.env
// del servidor), distinta de la de solo lectura. Esa clave tiene que estar limitada a la IP del servidor y sin permiso
// de retiro ni de transferencias.

const crypto = require("crypto");
const store = require("./_store");

const VST_HOSTS = ["https://open-api-vst.bingx.com", "https://open-api-vst.bingx.pro"];
const KEY = "radar:espejo";
const MAX_TRIES = 4;
const CLOSED = /clos|cerrad|trading hours|trading time|not open|suspend|halt|rest time|non-trading/i;
// Topes duros, por si algo saliera mal en la página: la cartera de Claude es de US$1.000 y opera hasta x5.
const MAX_NOTIONAL = 5000;   // tamaño máximo de una posición (margen × apalancamiento), en USDT
const MAX_MARGIN = 1500;     // margen total abierto en la demo, en USDT
const MAX_OPENS_DAY = 15;    // aperturas por día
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
    if (!r.ok || (j && j.code !== 0)) { const e = new Error((j && j.msg) || ("HTTP " + r.status)); e.code = j && j.code; throw e; }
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

async function openOn(sym, side, lev, qty, dual) {
  const ps = side === "short" ? "SHORT" : "LONG";
  try { await call("POST", "/openApi/swap/v2/trade/marginType", { symbol: sym, marginType: "ISOLATED" }, true); } catch (e) { /* ya estaba en aislado o tiene posición */ }
  await call("POST", "/openApi/swap/v2/trade/leverage", { symbol: sym, side: dual ? ps : "BOTH", leverage: lev }, true);
  const o = { symbol: sym, side: side === "short" ? "SELL" : "BUY", positionSide: dual ? ps : "BOTH", type: "MARKET", quantity: qty };
  return call("POST", "/openApi/swap/v2/trade/order", o, true);
}
async function closeOn(sym, side, qty, dual) {
  const o = { symbol: sym, side: side === "short" ? "BUY" : "SELL", positionSide: dual ? (side === "short" ? "SHORT" : "LONG") : "BOTH", type: "MARKET", quantity: qty };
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
async function cancelOrder(sym, orderId) { if (orderId) await call("DELETE", "/openApi/swap/v2/trade/order", { symbol: sym, orderId: orderId }, true).catch(function () {}); }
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

function n(x, d) { return Number(x).toLocaleString("es-AR", { minimumFractionDigits: d, maximumFractionDigits: d }); }
function px(x) { return "US$" + (x >= 1 ? n(x, 2) : Number(x).toPrecision(4).replace(".", ",")); }

// positions: las posiciones abiertas de la cartera de la página (st.positions de _demo.js).
async function step(positions, nowMs) {
  const out = { messages: [], fills: [], error: null }; // fills: precios reales, para que la página use los mismos
  if (!(await enabled())) return out;
  let E = await store.getJSON(KEY);
  if (!E) { E = { since: nowMs, pos: {}, failed: {} }; await store.setJSON(KEY, E); } // desde acá se copian las nuevas
  E.pos = E.pos || {}; E.failed = E.failed || {};
  const futs = (positions || []).filter(function (p) { return p.market === "futuros" && p.perp; });
  const want = futs.filter(function (p) { return p.openedAt >= E.since && !E.pos[p.id] && !(E.failed[p.id] && E.failed[p.id].final); });
  const byId = {}; futs.forEach(function (p) { byId[p.id] = p; });
  const toFix = Object.keys(E.pos).filter(function (id) {
    const m = E.pos[id], p = byId[id];
    if (!p) return true;
    const target = m.qty0 * (p.qty / m.page0);
    return m.qty - target > Math.max(m.minQty || 0, m.qty0 * 0.02);
  });
  const restop = Object.keys(E.pos).filter(function (id) { const p = byId[id], m = E.pos[id]; return p && m && (!m.stopId || m.rule !== RULE || (p.stop > 0 && Math.abs((m.pageStop || 0) - p.stop) > 1e-9) || (m.stopQty != null && Math.abs(m.stopQty - m.qty) > 1e-12)); });
  const checkGone = Object.keys(E.pos).some(function (id) { return E.pos[id].stopId; }) && nowMs - (E.checkedAt || 0) > 5 * 60000;
  if (!want.length && !toFix.length && !restop.length && !checkGone) return out;
  let changed = false;
  try {
    const cmap = await contracts();
    const dual = E.dual != null && nowMs - (E.dualAt || 0) < 6 * 3600000 ? E.dual : (E.dual = await dualMode(), E.dualAt = nowMs, E.dual);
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
        if (!byStop) { await cancelOrder(m.symbol, m.stopId); const pg = byId[id]; exitPx = pg && pg.last > 0 ? pg.last : null; }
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
      if (!c) { fail("ese contrato no está en la cuenta demo de BingX", true); continue; }
      const qty = roundQty(p.qty, c.prec);
      if (!(qty > 0) || qty < c.minQty) { fail("la cantidad (" + p.qty + ") es menor que el mínimo de BingX (" + c.minQty + ")", true); continue; }
      const notional = qty * p.entry, margin = notional / p.lev;
      const openMargin = Object.keys(E.pos).reduce(function (s, k) { return s + (E.pos[k].margin || 0) * (E.pos[k].qty / E.pos[k].qty0); }, 0);
      const day = new Date(nowMs - 3 * 3600000).toISOString().slice(0, 10);
      if (E.day !== day) { E.day = day; E.opens = 0; }
      if (!(notional <= MAX_NOTIONAL)) { fail("la posición sería de " + Math.round(notional) + " USDT y el tope es " + MAX_NOTIONAL, true); continue; }
      if (openMargin + margin > MAX_MARGIN) { fail("con esta pasaría de " + MAX_MARGIN + " USDT de margen abierto en la demo", true); continue; }
      if (E.opens >= MAX_OPENS_DAY) { fail("ya abrí " + MAX_OPENS_DAY + " posiciones hoy en la demo", true); continue; }
      try {
        const d = await openOn(p.perp, p.side, p.lev, qty, dual);
        const fp = fillPrice(d);
        E.pos[p.id] = { symbol: p.perp, side: p.side, lev: p.lev, qty: qty, qty0: qty, page0: p.qty, minQty: c.minQty, prec: c.prec, pricePrec: c.pricePrec, at: nowMs, price: fp, margin: margin };
        E.opens = (E.opens || 0) + 1;
        if (fp) out.fills.push({ id: p.id, kind: "open", price: fp, qty: qty, at: nowMs });
        delete E.failed[p.id]; changed = true;
        out.messages.push({ fill: p.id, title: "Abrí " + (p.side === "short" ? "corto" : "largo") + " x" + p.lev + " en " + p.symbol, text: "Copié en tu cuenta demo la posición de la página: " + n(qty, Math.min(c.prec, 6)) + " de " + p.perp + (fp ? " a " + px(fp) : "") + " (en la página entró a " + px(p.entry) + "), margen aislado. Le pongo un stop en BingX donde se pierde el " + MAX_LOSS * 100 + "% del margen, o el de la página si está más cerca." });
      } catch (e) {
        // Mercado cerrado o contrato suspendido (los perpetuos de la mayoría de las acciones siguen el horario de Wall
        // Street): no cuenta como intento; se vuelve a probar cada minuto hasta que abra, por hasta 3 días.
        const msg = String(e && e.message || e);
        if (CLOSED.test(msg)) await store.setJSON("radar:espejo:cerrado:" + p.perp, { at: nowMs, msg: msg.slice(0, 120) }, 7 * 86400000).catch(function () {});
        if (CLOSED.test(msg) && nowMs - p.openedAt < 3 * 86400000) {
          const f = E.failed[p.id] = E.failed[p.id] || { tries: 0 };
          if (!f.waiting) { f.waiting = true; changed = true; out.messages.push({ title: "Espero la apertura para copiar " + p.symbol, text: "BingX no deja operar " + p.perp + " ahora (" + msg + "). La copio en tu cuenta demo apenas abra el mercado; el precio puede ser distinto al de la página." }); }
        } else fail(msg);
      }
    }
    // Stops: el que falta, el de la regla nueva o el que movió la página.
    for (const id of Object.keys(E.pos)) {
      const m = E.pos[id], p = byId[id];
      if (!p || toFix.indexOf(id) >= 0) continue;
      const pageChanged = p.stop > 0 && Math.abs((m.pageStop || 0) - p.stop) > 1e-9;
      const qtyChanged = m.stopQty != null && Math.abs(m.stopQty - m.qty) > 1e-12;
      if (m.stopTryAt && nowMs < m.stopTryAt) continue; // BingX limita los pedidos con error: se espera antes de reintentar
      if (m.stopId && m.rule === RULE && !pageChanged && !qtyChanged) continue;
      const st = stopFor(p, m.price || p.entry), stopPrice = roundPx(st.price, m.pricePrec != null ? m.pricePrec : 2);
      if (m.stopId && m.rule === RULE && !qtyChanged && Math.abs((m.stopPrice || 0) - stopPrice) < 1e-12) { m.pageStop = p.stop || 0; changed = true; continue; }
      // Ya pierde el 30% o más (por ejemplo, una que estaba abierta antes de la regla): se cierra ahora.
      if (!st.page && p.last > 0 && (m.side === "short" ? p.last >= stopPrice : p.last <= stopPrice)) {
        try {
          const d = await closeOn(m.symbol, m.side, m.qty, dual), fp = fillPrice(d);
          await cancelOrder(m.symbol, m.stopId); delete E.pos[id]; changed = true;
          E.failed[id] = { tries: 0, final: true, stopped: true, why: "la cerré porque perdía más del " + MAX_LOSS * 100 + "% del margen" };
          E.log = (E.log || []).concat([{ posId: id, at: nowMs, price: fp, qty: m.qty, part: false, entry: m.price || null, stop: true }]).slice(-150);
          out.fills.push({ id: id, kind: "exit", price: fp || p.last, qty: m.qty, at: nowMs, why: "Ya perdía más del " + MAX_LOSS * 100 + "% del margen en tu BingX demo y la cerré ahí; la cierro también acá para que la cartera sea idéntica a la demo." });
          out.messages.push({ fill: id, title: "Cerré " + p.symbol + " en la demo: perdía más del " + MAX_LOSS * 100 + "%", text: "En tu cuenta demo la posición ya perdía más del " + MAX_LOSS * 100 + "% del margen, así que la cerré" + (fp ? " a " + px(fp) : "") + (m.price ? " (había entrado a " + px(m.price) + ")" : "") + "." });
        } catch (e) { if (!m.lossErr) out.error = "BingX demo, cierre por pérdida de " + p.symbol + ": " + (e && e.message || e); m.lossErr = (m.lossErr || 0) + 1; changed = true; }
        continue;
      }
      try {
        const newId = await placeStop(m.symbol, m.side, stopPrice, dual, m.qty);
        if (m.stopId) await cancelOrder(m.symbol, m.stopId);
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
      try {
        const d = await closeOn(m.symbol, m.side, qty, dual);
        const fp = fillPrice(d);
        if (p) { m.qty = roundQty(m.qty - qty, m.prec); m.waitClose = false; E.pos[id] = m; } else { await cancelOrder(m.symbol, m.stopId); delete E.pos[id]; }
        if (fp) out.fills.push({ id: id, kind: "close", price: fp, qty: qty, at: nowMs });
        // Registro de cierres en la demo, para mostrar en la página a qué precio se cerró allá.
        E.log = (E.log || []).concat([{ posId: id, at: nowMs, price: fp, qty: qty, part: !!p, entry: m.price || null }]).slice(-150);
        changed = true;
        out.messages.push({ fill: id, title: (p ? "Cerré una parte de " : "Cerré ") + m.symbol.replace(/^NCSK|2USD-USDT$|-USDT$/g, ""), text: "Como en la página, cerré " + n(qty, Math.min(m.prec, 6)) + " de " + m.symbol + " en tu cuenta demo" + (fp ? " a " + px(fp) : "") + (m.price && fp ? " (había entrado a " + px(m.price) + ")" : "") + "." });
      } catch (e) {
        // Si BingX dice que no hay posición (por ejemplo, la liquidó antes), se deja de seguir.
        if (/position|posición|not exist|no position|insufficient/i.test(String(e && e.message))) { await cancelOrder(m.symbol, m.stopId); delete E.pos[id]; changed = true; out.messages.push({ title: "Dejé de seguir " + m.symbol, text: "BingX demo ya no tenía esa posición (" + e.message + "); puede que la haya liquidado antes que la página." }); }
        else if (CLOSED.test(String(e && e.message))) {
          await store.setJSON("radar:espejo:cerrado:" + m.symbol, { at: nowMs, msg: String(e.message).slice(0, 120) }, 7 * 86400000).catch(function () {});
          if (!m.waitClose) { m.waitClose = true; changed = true; out.messages.push({ title: "Espero la apertura para cerrar " + m.symbol, text: "En la página ya la cerré, pero BingX no deja operar " + m.symbol + " ahora (" + e.message + "). La cierro en tu cuenta demo apenas abra el mercado." }); }
        }
        else { m.errors = (m.errors || 0) + 1; changed = true; out.error = "BingX demo: " + (e && e.message || e); }
      }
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
  const S = (await store.getJSON(STOPS).catch(function () { return null; })) || {};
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
  const S = (await store.getJSON(STOPS).catch(function () { return null; })) || {};
  return { stops: S, pos: E.pos || {}, failed: E.failed || {}, log: E.log || [], since: E.since || null };
}

// ¿Los stops siguen puestos en BingX demo? (pedido de Agus del 21/12). Solo lee y avisa: no pone ni cancela órdenes.
// Compara cada posición copiada con las órdenes abiertas de verdad: que haya un stop de cierre, al precio anotado y por
// toda la cantidad. live: posiciones abiertas leídas DESPUÉS que las órdenes, para no avisar de un stop que recién saltó.
const STOPS = KEY + ":stops";
function stopIssues(pos, orders, live, nowMs) {
  const seen = {}, issues = [];
  const isOpen = function (m) { return live.some(function (x) { const a = +x.positionAmt, sd = String(x.positionSide || "").toUpperCase(); return a && x.symbol === m.symbol && (sd === "SHORT" || (sd === "BOTH" && a < 0) ? "short" : "long") === m.side; }); };
  Object.keys(pos).forEach(function (id) {
    const m = pos[id];
    if (m.waitClose || nowMs - m.at < 5 * 60000 || !isOpen(m)) return;
    const close = m.side === "short" ? "BUY" : "SELL", ps = m.side === "short" ? "SHORT" : "LONG";
    const cand = orders.filter(function (o) {
      const sd = String(o.positionSide || "BOTH").toUpperCase();
      return o.symbol === m.symbol && /^(STOP|STOP_MARKET|TRIGGER_MARKET)$/i.test(String(o.type || "")) && String(o.side).toUpperCase() === close && (sd === ps || sd === "BOTH") && +o.stopPrice > 0;
    });
    const o = cand.filter(function (x) { return m.stopId && String(x.orderId) === String(m.stopId); })[0] || cand[0];
    const nm = nice(m.symbol);
    if (!o) { issues.push({ k: "sin:" + id, t: nm + ": la posición está abierta SIN stop en BingX demo" + (m.stopPrice ? " (tendría que estar en " + px(m.stopPrice) + ")" : "") + (m.stopErrMsg ? ". Último error: " + m.stopErrMsg : "") + "." }); return; }
    const qty = +o.origQty || +o.quantity || 0;
    seen[id] = { price: +o.stopPrice, qty: qty };
    if (m.stopPrice && Math.abs(+o.stopPrice - m.stopPrice) > Math.max(1e-9, m.stopPrice * 1e-5)) issues.push({ k: "precio:" + id + ":" + o.stopPrice, t: nm + ": el stop en BingX demo está en " + px(+o.stopPrice) + " y tendría que estar en " + px(m.stopPrice) + "." });
    if (qty > 0 && qty < m.qty * 0.98) issues.push({ k: "cant:" + id + ":" + qty, t: nm + ": el stop cubre solo " + n(qty, Math.min(m.prec || 4, 6)) + " de " + n(m.qty, Math.min(m.prec || 4, 6)) + "." });
  });
  return { seen: seen, issues: issues };
}
async function stopCheck(pos, nowMs) {
  const prev = (await store.getJSON(STOPS).catch(function () { return null; })) || {};
  try {
    const d = await call("GET", "/openApi/swap/v2/trade/openOrders", {}, true);
    const orders = Array.isArray(d) ? d : d && d.orders;
    if (!Array.isArray(orders)) throw new Error("BingX no devolvió la lista de órdenes");
    const live = await call("GET", "/openApi/swap/v2/user/positions", {}, true);
    if (!Array.isArray(live)) throw new Error("BingX no devolvió las posiciones");
    const r = stopIssues(pos, orders, live, nowMs);
    await store.setJSON(STOPS, { at: nowMs, seen: r.seen, fails: 0 });
    const fresh = [];
    for (const it of r.issues) if (await store.once(KEY + ":stopaviso:" + it.k, 6 * 3600000)) fresh.push(it.t);
    return fresh.length ? [{ title: "🛑 Revisá los stops en BingX demo", text: fresh.join("\n") + "\n\nMiralo en BingX, en TP/SL de la posición. Lo controlo cada 10 minutos; si sigue igual, te lo repito en 6 horas." }] : [];
  } catch (e) {
    const fails = (prev.fails || 0) + 1, why = String(e && e.message || e).slice(0, 160);
    await store.setJSON(STOPS, { at: prev.at || null, seen: prev.seen || {}, fails: fails, err: why }).catch(function () {});
    // Una lectura fallida es común; tres seguidas (media hora) dejan los stops sin control y conviene saberlo.
    if (fails >= 3 && await store.once(KEY + ":stopaviso:lectura", 12 * 3600000)) return [{ title: "No puedo controlar los stops en BingX demo", text: "Hace media hora que BingX no me deja leer las órdenes abiertas (" + why + "). Los stops ya puestos siguen en BingX; lo que falla es mi control." }];
    return [];
  }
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
  if (Object.keys(pos).length) out.messages = await stopCheck(pos, nowMs).catch(function () { return []; });
  if (fresh.length) out.messages.push({ title: "⚠️ BingX demo y la Cartera de Claude no coinciden", text: fresh.join("\n") + "\n\nLo reviso solo cada 10 minutos; si sigue igual no te lo repito hasta dentro de 12 horas." });
  return out;
}
function nice(sym) { return String(sym).replace(/^NCSK/, "").replace(/2USD-USDT$|-USDT$/, ""); }
function hhmm(ms) { const d = new Date(ms - 3 * 3600000); return String(d.getUTCDate()).padStart(2, "0") + "/" + String(d.getUTCMonth() + 1).padStart(2, "0") + " " + String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0"); }

module.exports = { stopIssues: stopIssues, STOPS: STOPS, audit: audit, viewInfo: viewInfo, demoOpen: demoOpen, enabled: enabled, step: step, status: status, connect: connect, disconnect: disconnect, info: info, VST_HOSTS: VST_HOSTS };
