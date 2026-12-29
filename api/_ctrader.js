// Conexión con cTrader (Open API, mensajes JSON por WebSocket). La usa _ftmo.js para la prueba gratis de FTMO.
//
// SOLO CUENTAS DE PRUEBA: la dirección es la de demostración (demo.ctraderapi.com) y está fija acá. Si cTrader dice que una
// cuenta es "live", no se puede elegir. No hay forma de cambiarlo desde la página.
// Clave de la aplicación y permisos: los carga Agus desde la página y se guardan cifrados (radar:ctrader:clave), igual que las
// claves de BingX. Nunca vuelven a la página ni aparecen en los errores.
// Mensajes y unidades: github.com/spotware/openapi-proto-messages. Volumen en centésimos de unidad; precios relativos en 1/100000.
// El archivo empieza con "_" para que no se publique como ruta.

const crypto = require("crypto");
const store = require("./_store");

const WS = "wss://demo.ctraderapi.com:5036";
const AUTH = "https://id.ctrader.com/my/settings/openapi/grantingaccess/", TOKEN = "https://openapi.ctrader.com/apps/token";
const CRED = "radar:ctrader:clave", STATE = "radar:ctrader:estado:";
const T = { appAuth: 2100, accAuth: 2102, order: 2106, amend: 2110, close: 2111, symbols: 2114, symbolById: 2116, trader: 2121, reconcile: 2124, exec: 2126, spots: 2127, spot: 2131, orderErr: 2132, deals: 2133, err: 2142, accounts: 2149, pnl: 2187, dealsByPos: 2179, errCommon: 50, beat: 51 };
const WAIT = 8000, SESSION = 30000, REFRESH_BEFORE = 5 * 86400000;
let Socket = typeof WebSocket === "function" ? WebSocket : null;

// ---------- clave cifrada ----------
function boxKey() { return crypto.createHash("sha256").update("ctrader|" + (process.env.TELEGRAM_TOKEN || "") + "|" + (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "")).digest(); }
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
async function conf() { const b = await store.getJSON(CRED); return b ? unseal(b) : null; }
async function saveConf(c) { await store.setJSON(CRED, seal(c)); }
async function clear() { await store.del(CRED); }

// ---------- permiso (OAuth) ----------
async function setApp(id, secret) {
  id = String(id || "").trim(); secret = String(secret || "").trim();
  if (!/^[A-Za-z0-9_-]{8,200}$/.test(id) || !/^[A-Za-z0-9_-]{8,200}$/.test(secret)) throw new Error("Las claves de la aplicación no tienen el formato de cTrader. Copialas de nuevo, sin espacios.");
  await saveConf({ id: id, secret: secret });
}
async function authUrl(redirect) {
  const c = await conf(); if (!c) throw new Error("Primero cargá las claves de la aplicación.");
  const s = crypto.randomBytes(18).toString("base64url");
  await store.setJSON(STATE + s, 1, 10 * 60000);
  return AUTH + "?" + new URLSearchParams({ client_id: c.id, redirect_uri: redirect, scope: "trading", product: "web", state: s });
}
async function tokenCall(params) {
  let j;
  try { const r = await fetch(TOKEN + "?" + new URLSearchParams(params), { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(10000) }); j = await r.json(); }
  catch (e) { throw new Error("cTrader no respondió al pedir el permiso"); } // sin el error original: la dirección lleva claves
  if (!j || !j.accessToken || !j.refreshToken) throw new Error("cTrader no dio el permiso" + (j && j.errorCode ? " (" + String(j.errorCode).slice(0, 60) + ")" : ""));
  return { access: j.accessToken, refresh: j.refreshToken, until: Date.now() + (+j.expiresIn || 2628000) * 1000 };
}
// Vuelta de cTrader: "state" tiene que ser uno que haya pedido Agus en los últimos 10 minutos, y sirve una sola vez.
async function callback(code, state, redirect) {
  if (!/^[A-Za-z0-9_-]{10,60}$/.test(String(state || "")) || !(await store.del(STATE + state))) throw new Error("Ese pedido de permiso venció. Empezá de nuevo desde la página.");
  const c = await conf(); if (!c || !code) throw new Error("Faltan datos para terminar la conexión.");
  await saveConf(Object.assign({ id: c.id, secret: c.secret }, await tokenCall({ grant_type: "authorization_code", code: code, redirect_uri: redirect, client_id: c.id, client_secret: c.secret })));
}
// El permiso dura unos 30 días y se renueva solo. Al renovarlo el anterior deja de servir, así que se guarda en el momento.
async function fresh() {
  let c = await conf();
  if (!c || !c.access) throw new Error("Falta darle permiso al radar en cTrader.");
  if (c.until - Date.now() < REFRESH_BEFORE) { c = Object.assign({}, c, await tokenCall({ grant_type: "refresh_token", refresh_token: c.refresh, client_id: c.id, client_secret: c.secret })); await saveConf(c); }
  return c;
}

// ---------- mensajes ----------
function num(x) { return x == null || x === "" ? null : Number(x); }
function is(v, name, n) { return v === n || v === name || v === String(n); } // los valores fijos pueden venir como número o como nombre
function fail(p) { const e = new Error("cTrader: " + String(p.errorCode || "error") + (p.description ? " (" + String(p.description).slice(0, 160) + ")" : "")); e.code = p.errorCode; return e; }

let chain = Promise.resolve();
// Una conexión por vez: la revisión de cada minuto y los botones de la página nunca se pisan.
function session(fn, o) { const p = chain.then(function () { return run(fn, o || {}); }); chain = p.catch(function () {}); return p; }
async function run(fn, o) {
  if (!Socket) throw new Error("El servidor necesita Node 22 o más nuevo para hablar con cTrader");
  const c = await fresh(), waiting = {}, watchers = new Set();
  let n = 0, beat = null, dead = null;
  const ws = new Socket(WS);
  const kill = function (e) { dead = dead || e; Object.keys(waiting).forEach(function (k) { waiting[k].no(dead); delete waiting[k]; }); watchers.forEach(function (w) { w.no(dead); }); watchers.clear(); };
  ws.onmessage = function (ev) {
    let m; try { m = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8")); } catch (e) { return; }
    const p = m.payload || {}, w = m.clientMsgId && waiting[m.clientMsgId];
    if (w) { delete waiting[m.clientMsgId]; if (m.payloadType === T.err || m.payloadType === T.errCommon || m.payloadType === T.orderErr) w.no(fail(p)); else w.ok({ type: m.payloadType, p: p }); }
    watchers.forEach(function (x) { if (x.test(m.payloadType, p)) { watchers.delete(x); x.ok(p); } });
  };
  ws.onerror = function () { kill(new Error("se cortó la conexión con cTrader")); };
  ws.onclose = function () { kill(new Error("cTrader cerró la conexión")); };
  const timed = function (make, ms, what) { let t; return new Promise(function (ok, no) { t = setTimeout(function () { const e = new Error("cTrader no contestó a tiempo (" + what + ")"); e.timeout = true; no(e); }, ms); make(ok, no); }).finally(function () { clearTimeout(t); }); };
  const raw = function (type, payload, what) {
    if (dead) return Promise.reject(dead);
    const id = "r" + (++n);
    return timed(function (ok, no) { waiting[id] = { ok: ok, no: no }; ws.send(JSON.stringify({ clientMsgId: id, payloadType: type, payload: payload })); }, WAIT, what).finally(function () { delete waiting[id]; });
  };
  const api = {
    accountId: c.accountId,
    req: async function (type, payload, what) { return (await raw(type, o.noAccount ? payload : Object.assign({ ctidTraderAccountId: c.accountId }, payload), what || "consulta")).p; },
    event: function (test, ms, what) { let w; return timed(function (ok, no) { if (dead) return no(dead); w = { test: test, ok: ok, no: no }; watchers.add(w); }, ms || WAIT, what || "aviso").finally(function () { watchers.delete(w); }); }
  };
  const limit = setTimeout(function () { kill(new Error("la conexión con cTrader tardó demasiado")); }, SESSION);
  try {
    await timed(function (ok, no) { ws.onopen = ok; watchers.add({ test: function () { return false; }, ok: ok, no: no }); }, WAIT, "conexión");
    beat = setInterval(function () { try { ws.send(JSON.stringify({ payloadType: T.beat, payload: {} })); } catch (e) { /* ya se cortó */ } }, 10000);
    await raw(T.appAuth, { clientId: c.id, clientSecret: c.secret }, "aplicación");
    if (o.noAccount) return await fn(api, c);
    if (!c.accountId) throw new Error("Falta elegir la cuenta de cTrader.");
    await raw(T.accAuth, { ctidTraderAccountId: c.accountId, accessToken: c.access }, "cuenta");
    return await fn(api, c);
  } finally { clearTimeout(limit); clearInterval(beat); dead = dead || new Error("conexión terminada"); try { ws.close(); } catch (e) { /* nada */ } }
}

// ---------- cuentas ----------
async function accounts() {
  return session(async function (x, c) {
    const r = await x.req(T.accounts, { accessToken: c.access }, "lista de cuentas");
    return { canTrade: is(r.permissionScope, "SCOPE_TRADE", 1), list: (r.ctidTraderAccount || []).map(function (a) { return { id: num(a.ctidTraderAccountId), login: num(a.traderLogin), broker: a.brokerTitleShort || "", live: a.isLive === true }; }) };
  }, { noAccount: true });
}
async function choose(id) {
  const a = await accounts(), hit = a.list.find(function (x) { return x.id === Number(id); });
  if (!hit) throw new Error("Esa cuenta no está en tu cTrader.");
  if (hit.live) throw new Error("Esa cuenta es de plata real y el radar solo se conecta a cuentas de prueba.");
  if (!a.canTrade) throw new Error("El permiso que diste es solo para mirar. Volvé a darlo con permiso para operar.");
  const c = await conf(); await saveConf(Object.assign({}, c, { accountId: hit.id, login: hit.login, broker: hit.broker }));
  return hit;
}
async function info() { const c = await conf().catch(function () { return null; }); return { app: !!c, permiso: !!(c && c.access), account: c && c.accountId ? { login: c.login, broker: c.broker } : null, until: c && c.until || null, node: !!Socket }; }

module.exports = { T: T, num: num, is: is, session: session, setApp: setApp, authUrl: authUrl, callback: callback, accounts: accounts, choose: choose, info: info, conf: conf, clear: clear, _test: { setSocket: function (s) { Socket = s; }, seal: seal, unseal: unseal, WS: WS, CRED: CRED } };
