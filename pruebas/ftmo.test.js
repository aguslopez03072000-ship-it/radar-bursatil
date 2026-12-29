// Pruebas de la copia en FTMO (api/_ftmo.js y api/_ctrader.js). cTrader y la memoria están simulados y la red cerrada.
const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("net"), fs = require("fs"), path = require("path");
net.Socket.prototype.connect = function () { throw new Error("Las pruebas no pueden salir a la red"); };
process.env.KV_REST_API_URL = "https://memoria.prueba"; process.env.KV_REST_API_TOKEN = "token-de-prueba"; process.env.TELEGRAM_TOKEN = "bot-de-prueba";

let ahora = Date.parse("2027-01-04T20:35:00Z"); Date.now = function () { return ahora; };
let db = new Map(), pedidos = [];
global.fetch = async function (u, o) {
  pedidos.push(String(u));
  if (String(u).startsWith("https://openapi.ctrader.com/apps/token")) return { ok: true, json: async function () { return { accessToken: "acceso2", refreshToken: "renueva2", expiresIn: 2628000 }; } };
  const one = function (c) { const k = c[1]; if (c[0] === "GET") return db.has(k) ? db.get(k) : null; if (c[0] === "SET") { db.set(k, c[2]); return "OK"; } if (c[0] === "DEL") return db.delete(k) ? 1 : 0; throw new Error("sin simular " + c[0]); };
  const b = JSON.parse(o.body); return { ok: true, json: async function () { return Array.isArray(b[0]) ? b.map(function (c) { return { result: one(c) }; }) : { result: one(b) }; } };
};

// ---------- cTrader simulado ----------
let B; // { positions, orders, closes, amends, mode }
function broker() { B = { balance: 10000, positions: [], orders: [], closes: [], amends: [], mode: "", px: { 1: 100, 2: 7000, 3: 50000 }, live: false, stopOff: false, urls: [], next: 500 }; }
class Falso {
  constructor(url) { B.urls.push(url); const me = this; setImmediate(function () { me.onopen(); }); }
  close() {}
  send(s) {
    const m = JSON.parse(s), me = this, p = m.payload; if (m.payloadType === 51) return;
    const say = function (type, payload, id) { setImmediate(function () { me.onmessage({ data: JSON.stringify({ clientMsgId: id === undefined ? m.clientMsgId : id, payloadType: type, payload: payload }) }); }); };
    switch (m.payloadType) {
      case 2100: return say(2101, {}); case 2102: return say(2103, {});
      case 2149: return say(2150, { permissionScope: "SCOPE_TRADE", ctidTraderAccount: [{ ctidTraderAccountId: 7, traderLogin: 70, brokerTitleShort: "FTMO", isLive: false }, { ctidTraderAccountId: 8, traderLogin: 80, isLive: true }] });
      case 2114: return say(2115, { symbol: [{ symbolId: 1, symbolName: "NVDA" }, { symbolId: 2, symbolName: "US500.cash" }, { symbolId: 3, symbolName: "BTCUSD" }] });
      case 2116: return say(2117, { symbol: [{ symbolId: p.symbolId[0], digits: 2, minVolume: 100, stepVolume: 100, maxVolume: 1e9 }] });
      case 2121: return say(2122, { trader: { balance: B.balance * 100, moneyDigits: 2 } });
      case 2124: return say(2125, { position: B.positions });
      case 2187: return say(2188, { moneyDigits: 2, positionUnrealizedPnL: B.positions.map(function (x) { return { positionId: x.positionId, netUnrealizedPnL: (x.pnl || 0) * 100 }; }) });
      case 2127: say(2128, {}); return say(2131, { symbolId: p.symbolId[0], ask: B.px[p.symbolId[0]] * 100000, bid: B.px[p.symbolId[0]] * 100000 }, null);
      case 2179: return say(2180, { deal: [{ executionPrice: 95, moneyDigits: 2, closePositionDetail: { grossProfit: -5000, swap: -10, commission: -20 } }] });
      case 2110: B.amends.push(p); return say(2126, { executionType: 4 });
      case 2111: B.closes.push(p); B.positions = B.positions.filter(function (x) { return x.positionId !== p.positionId; }); return say(2126, { executionType: 3 });
      case 2106: {
        B.orders.push(p);
        if (B.mode === "rechazo") return say(2132, { errorCode: "MARKET_CLOSED" });
        if (B.mode !== "perdida-sin-abrir") B.positions.push({ positionId: B.next++, price: B.px[p.symbolId], stopLoss: B.stopOff ? 0 : B.px[p.symbolId] - p.relativeStopLoss / 100000, tradeData: { symbolId: p.symbolId, volume: p.volume, tradeSide: "BUY", label: p.label, comment: p.comment, openTimestamp: ahora } });
        if (B.mode.startsWith("perdida")) { const e = this; return setImmediate(function () { e.onclose(); }); }
        return say(2126, { executionType: 2 });
      }
    }
    throw new Error("Pedido sin simular " + m.payloadType);
  }
}
const ct = require("../api/_ctrader"), F = require("../api/_ftmo"), fondeo = require("../api/_fondeo");
ct._test.setSocket(Falso);
const estado = function () { return JSON.parse(db.get(F._test.KEY)); };
function sim(list) { db.set("radar:fondeo:ftmo", JSON.stringify({ positions: list })); }
function pos(id, sym, extra) { return Object.assign({ id: id, symbol: sym, qty: 16, entry: 100, stop: 95, openedAt: ahora }, extra); }
async function minuto() { ahora += 60000; return F.step({ nowMs: ahora }); }
async function armar(on) {
  db = new Map(); broker(); sim([]);
  db.set(ct._test.CRED, JSON.stringify(ct._test.seal({ id: "app", secret: "secreto", access: "acceso", refresh: "renueva", until: ahora + 25 * 86400000, accountId: 7, login: 70 })));
  if (on) await F.turn(true, ahora);
}

test("apagada no manda nada", async function () { await armar(false); sim([pos("f1-NVDA", "NVDA")]); await minuto(); assert.equal(B.orders.length, 0); assert.equal(estado().last.balance, 10000); });
test("prendida copia una vez, con stop, y cierra cuando cierra el simulado", async function () {
  await armar(true); ahora += 1000; sim([pos("f1-NVDA", "NVDA")]);
  await minuto(); await minuto(); await minuto();
  assert.equal(B.orders.length, 1); const o = B.orders[0];
  assert.equal(o.volume, 1600); assert.equal(o.relativeStopLoss, 500000); assert.equal(o.label, "radar-ftmo"); assert.equal(o.tradeSide, 1); assert.equal(o.ctidTraderAccountId, 7);
  sim([]); await minuto(); assert.equal(B.closes.length, 1); assert.equal(B.closes[0].volume, 1600);
  await minuto(); assert.equal(Object.keys(estado().map).length, 0); assert.equal(estado().log.at(-1).pnl, -50.3); assert.equal(B.orders.length, 1);
});
test("no copia lo anterior ni lo viejo, ni lo que FTMO no tiene", async function () {
  await armar(true); sim([pos("a", "NVDA", { openedAt: ahora - 5000 }), pos("c", "COIN")]); ahora += 1000; await minuto();
  assert.equal(B.orders.length, 0); assert.match(estado().skip.c, /no tiene/);
  sim([pos("b", "NVDA", { openedAt: ahora - 11 * 60000 })]); const S = estado(); S.since = 0; db.set(F._test.KEY, JSON.stringify(S)); await minuto(); assert.equal(B.orders.length, 0);
});
test("respuesta perdida: no repite la orden, reconoce la posición", async function () {
  await armar(true); ahora += 1000; B.mode = "perdida"; sim([pos("f1-NVDA", "NVDA")]); await minuto(); B.mode = ""; await minuto(); await minuto();
  assert.equal(B.orders.length, 1); assert.equal(estado().map["f1-NVDA"].posId, 500);
});
test("orden que nunca llegó: tampoco se repite", async function () {
  await armar(true); ahora += 1000; B.mode = "perdida-sin-abrir"; sim([pos("f1-NVDA", "NVDA")]); for (let i = 0; i < 7; i++) await minuto();
  assert.equal(B.orders.length, 1); assert.equal(estado().skip["f1-NVDA"], "sin confirmar");
});
test("rechazo: queda anotado y no insiste", async function () { await armar(true); ahora += 1000; B.mode = "rechazo"; sim([pos("f1-NVDA", "NVDA")]); await minuto(); await minuto(); assert.equal(B.orders.length, 1); assert.match(estado().skip["f1-NVDA"], /MARKET_CLOSED/); });
test("sin stop: lo pone y, si no puede, cierra", async function () { await armar(true); ahora += 1000; B.stopOff = true; sim([pos("f1-NVDA", "NVDA")]); for (let i = 0; i < 4; i++) await minuto(); assert.equal(B.amends.length, 2); assert.equal(B.amends[0].stopLoss, 95); assert.equal(B.closes.length, 1); });
test("freno del día: cierra y se apaga", async function () {
  await armar(true); ahora += 1000; sim([pos("f1-NVDA", "NVDA")]); await minuto(); B.positions[0].pnl = -349; await minuto(); assert.equal(B.closes.length, 0);
  B.positions[0].pnl = -350; await minuto(); assert.equal(B.closes.length, 1); assert.equal(estado().on, false);
  sim([pos("f2-NVDA", "NVDA")]); await minuto(); assert.equal(B.orders.length, 1);
});
test("no toca posiciones que no abrió el radar", async function () { await armar(true); B.positions.push({ positionId: 9, price: 100, tradeData: { symbolId: 1, volume: 100, tradeSide: 1 } }); await minuto(); await F.flatten(ahora); assert.equal(B.closes.length, 0); assert.equal(B.amends.length, 0); });
test("cerrar todo apaga y cierra", async function () { await armar(true); ahora += 1000; sim([pos("f1-NVDA", "NVDA")]); await minuto(); await F.flatten(ahora); assert.equal(B.closes.length, 1); assert.equal(estado().on, false); await minuto(); assert.equal(B.orders.length, 1); });
test("topes y tamaños", function () {
  const s = { digits: 2, minVolume: 1, stepVolume: 1 }, P = F._test.plan, p = pos("x", "NVDA", { qty: 90 });
  assert.equal(P(p, 100, s, 10000, 0, 10000).notional, 3500); assert.equal(P(p, 100, s, 10000, 9000, 10000).notional, 500); assert.ok(P(p, 100, s, 10000, 9500, 10000).why);
  assert.ok(P(p, 110, s, 10000, 0, 10000).why); assert.ok(P(pos("y", "SPY"), 7000, s, 10000, 0, 10000).volume > 0); assert.ok(P(p, 100, { minVolume: 1e6, stepVolume: 100 }, 10000, 0, 10000).why);
});
test("solo cuentas de prueba y siempre a la dirección de prueba", async function () {
  await armar(false); await assert.rejects(ct.choose(8), /plata real/); assert.equal((await ct.choose(7)).login, 70);
  assert.ok(B.urls.length && B.urls.every(function (u) { return u === "wss://demo.ctraderapi.com:5036"; }));
  assert.ok(!/live\.ctraderapi/.test(fs.readFileSync(path.join(__dirname, "../api/_ctrader.js"), "utf8")));
});
test("permiso: el pedido vale una sola vez y las claves quedan cifradas", async function () {
  await armar(false); const u = new URL(await ct.authUrl("https://x/api/ctrader")), s = u.searchParams.get("state");
  await assert.rejects(ct.callback("cod", "inventado-inventado", "r"), /venció/); await ct.callback("cod", s, "r"); await assert.rejects(ct.callback("cod", s, "r"), /venció/);
  assert.equal((await ct.conf()).access, "acceso2"); assert.ok(![...db.values()].some(function (v) { return /acceso2|secreto/.test(v); })); assert.ok(!/acceso|secreto|renueva/.test(JSON.stringify(await F.view())));
});
test("renueva el permiso antes de que venza", async function () { await armar(false); const c = await ct.conf(); c.until = ahora + 86400000; db.set(ct._test.CRED, JSON.stringify(ct._test.seal(c))); await minuto(); assert.equal((await ct.conf()).refresh, "renueva2"); });
test("está aislada", function () {
  ["_ftmo.js", "_ctrader.js"].forEach(function (f) { const s = fs.readFileSync(path.join(__dirname, "../api", f), "utf8").replace(/^\s*\/\/.*$/gm, ""); assert.ok(!/_telegram|_espejo|_real|_demo|orders\.json|radar:demo/.test(s), f); });
  ["_real.js", "_espejo.js", "_demo.js"].forEach(function (f) { assert.ok(!/_ftmo|_ctrader/.test(fs.readFileSync(path.join(__dirname, "../api", f), "utf8")), f); });
});
