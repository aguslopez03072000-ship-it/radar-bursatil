// Pruebas de las protecciones de la cuenta real (api/_real.js). Uso: node --test pruebas/*.test.js
// Todo es simulado: BingX y la memoria se contestan acá adentro, con claves inventadas. La red queda cerrada,
// así que ninguna prueba puede mandar una orden de verdad.

const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");

net.Socket.prototype.connect = function () { throw new Error("Las pruebas no pueden salir a la red"); };

process.env.KV_REST_API_URL = "https://memoria.prueba";
process.env.KV_REST_API_TOKEN = "token-de-prueba";
process.env.TELEGRAM_TOKEN = "bot-de-prueba";

// Mediodía en Argentina, para que ninguna prueba quede partida entre dos días.
const MEDIODIA = Date.parse("2027-01-04T15:00:00Z");
let ahora = MEDIODIA;
Date.now = function () { return ahora; };

// ---------- memoria simulada ----------
let db = new Map();
function redis(c) {
  const [op, key, ...a] = c;
  if (op === "GET") return db.has(key) ? db.get(key) : null;
  if (op === "SET") { if (a.includes("NX") && db.has(key)) return null; db.set(key, a[0]); return "OK"; }
  if (op === "DEL") return db.delete(key) ? 1 : 0;
  if (op === "RPUSH") { db.set(key, (db.get(key) || []).concat(a)); return db.get(key).length; }
  if (op === "LRANGE") return (db.get(key) || []).slice(+a[0]);
  throw new Error("Comando sin simular: " + op);
}

// ---------- BingX simulado ----------
let bingx;
function contestar(method, path, q) {
  if (path === "/openApi/v1/account/apiPermissions") return { permissions: [2, 3], ipAddresses: ["157.151.157.152"] };
  const ok = function (data) { return { code: 0, data: data }; };
  if (path === "/openApi/swap/v2/user/balance") return ok({ balance: { equity: String(bingx.saldo), availableMargin: String(bingx.saldo), asset: "USDT" } });
  if (path === "/openApi/swap/v2/user/income") return ok(bingx.transferencias);
  if (path === "/openApi/swap/v2/user/positions") return ok([]);
  if (path === "/openApi/swap/v2/quote/contracts") return ok([{ symbol: "AAA-USDT", quantityPrecision: 4, pricePrecision: 2, tradeMinQuantity: 0.0001, tradeMinUSDT: 2 }]);
  if (path === "/openApi/swap/v1/positionSide/dual") return ok({ dualSidePosition: "true" });
  if (path === "/openApi/swap/v2/trade/marginType" || path === "/openApi/swap/v2/trade/leverage") return ok({});
  if (path === "/openApi/swap/v2/trade/order") {
    if (method === "DELETE") return ok({});
    bingx.ordenes.push(q);
    return ok({ order: { orderId: "o" + bingx.ordenes.length, avgPrice: q.type === "MARKET" ? "100" : "0" } });
  }
  throw new Error("Pedido a BingX sin simular: " + method + " " + path);
}

global.fetch = async function (url, opts) {
  const u = new URL(url);
  let body;
  if (u.host === "memoria.prueba") {
    const j = JSON.parse(opts.body);
    body = u.pathname === "/pipeline" ? j.map(function (c) { return { result: redis(c) }; }) : { result: redis(j) };
  } else if (u.host === "open-api.bingx.com") {
    body = contestar(opts.method, u.pathname, Object.fromEntries(u.searchParams));
  } else throw new Error("Las pruebas no pueden salir a la red: " + u.host);
  return { ok: true, status: 200, json: async function () { return body; }, text: async function () { return JSON.stringify(body); } };
};

const real = require("../api/_real");

// ---------- armado ----------
// Cuenta recién conectada con "saldo" USDT. La página vale 10 veces más, así que se copia al 10%.
async function conectar(saldo) {
  db = new Map();
  ahora = MEDIODIA;
  bingx = { saldo: saldo, transferencias: [], ordenes: [] };
  await real.connect("clave-simulada-000000", "secreto-simulado-000000");
  ahora += 60000;
}
// Posición de la página cuya copia usa "margen" USDT en la cuenta real (con la página al 10%).
function posicion(id, extra) {
  const p = Object.assign({ id: id, market: "futuros", perp: "AAA-USDT", symbol: "AAA", side: "long", lev: 2, entry: 100, last: 100, openedAt: ahora, margen: 10 }, extra);
  p.qty = p.margen * p.lev / p.entry * 10;
  return p;
}
function paso(posiciones) { return real.step(posiciones, bingx.saldo * 10, ahora); }
function aperturas() { return bingx.ordenes.filter(function (o) { return o.type === "MARKET"; }); }
function stopsPuestos() { return bingx.ordenes.filter(function (o) { return o.type === "STOP_MARKET"; }).map(function (o) { return +o.stopPrice; }); }
function motivo(r) { return r.messages.map(function (m) { return m.text; }).join(" "); }

// ---------- tope por posición ----------
test("abre una posición que usa justo el 35% de la cuenta", async function () {
  await conectar(200);
  const r = await paso([posicion("p1", { margen: 70 })]);
  assert.equal(r.error, null);
  assert.equal(aperturas().length, 1);
});
test("no abre una posición que usa más del 35%", async function () {
  await conectar(200);
  const r = await paso([posicion("p1", { margen: 71 })]);
  assert.equal(aperturas().length, 0);
  assert.match(motivo(r), /más del 35% de la cuenta/);
});

// ---------- apalancamiento ----------
test("abre con x5", async function () {
  await conectar(200);
  await paso([posicion("p1", { lev: 5 })]);
  assert.equal(aperturas().length, 1);
});
test("no abre con x6", async function () {
  await conectar(200);
  const r = await paso([posicion("p1", { lev: 6 })]);
  assert.equal(bingx.ordenes.length, 0);
  assert.match(motivo(r), /pasa el tope de x5/);
});

// ---------- aperturas por día ----------
test("abre hasta 8 por día y al día siguiente vuelve a abrir", async function () {
  await conectar(200);
  const nueve = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(function (i) { return posicion("p" + i, { margen: 5 }); });
  const r = await paso(nueve);
  assert.equal(aperturas().length, 8);
  assert.match(motivo(r), /ya abrí 8 posiciones hoy/);
  ahora += 86400000;
  await paso(nueve.concat(posicion("p10", { margen: 5 })));
  assert.equal(aperturas().length, 9);
});

// ---------- stop ----------
test("el stop queda donde se pierde el 30% del margen, en largo y en corto", async function () {
  await conectar(200);
  await paso([posicion("largo", { lev: 3 }), posicion("corto", { lev: 3, side: "short" })]);
  assert.deepEqual(stopsPuestos(), [90, 110]);
});
test("usa el stop de la página si está más cerca, y no si está más lejos", async function () {
  await conectar(200);
  await paso([posicion("cerca", { lev: 3, stop: 95 }), posicion("lejos", { lev: 3, stop: 80 })]);
  assert.deepEqual(stopsPuestos(), [95, 90]);
});

// ---------- freno del día ----------
test("con una pérdida del día menor al 8% todavía abre", async function () {
  await conectar(200);
  bingx.saldo = 184.5;
  await paso([posicion("p1")]);
  assert.equal(aperturas().length, 1);
});
test("al perder 8% en el día no abre más, aunque después se recupere", async function () {
  await conectar(200);
  bingx.saldo = 184;
  const r = await paso([posicion("p1")]);
  assert.equal(aperturas().length, 0);
  assert.match(motivo(r), /freno del día/i);
  bingx.saldo = 200;
  ahora += 60000;
  await paso([posicion("p2")]);
  assert.equal(aperturas().length, 0);
});
test("un retiro no cuenta como pérdida del día", async function () {
  await conectar(200);
  bingx.saldo = 150;
  bingx.transferencias = [{ incomeType: "TRANSFER", income: "-50", time: ahora }];
  await paso([posicion("p1")]);
  assert.equal(aperturas().length, 1);
});

// ---------- freno en 100 USDT ----------
test("con 100 USDT justos todavía abre", async function () {
  await conectar(104);
  bingx.saldo = 100;
  await paso([posicion("p1")]);
  assert.equal(aperturas().length, 1);
});
test("debajo de 100 USDT se frena y no abre hasta reanudar", async function () {
  await conectar(104);
  bingx.saldo = 99.9;
  const vieja = posicion("p1");
  const r = await paso([vieja]);
  assert.equal(aperturas().length, 0);
  assert.match(motivo(r), /debajo del freno/);
  assert.equal((await real.settings()).paused, true);
  // Al reanudar no se copia lo que se abrió con la copia frenada.
  bingx.saldo = 104;
  await real.setSettings({ paused: false, pausedWhy: null });
  ahora += 60000;
  await paso([vieja]);
  assert.equal(aperturas().length, 0);
});
