// Pruebas de la competencia de estrategias de fondeo (api/_liga.js). No sale a la red.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const L = require("../api/_liga")._test, F = require("../api/_fondeo");
const DAY = 86400000, T0 = Date.parse("2027-01-04T20:35:00Z"); // 15:35 en Nueva York
const up = function (x) { return Object.assign({ price: 100, ma50: 90, ma200: 80, hi20: 99, mom20: 0.1, mom50: 0.2, mom63: 0.3, atr: 0.02 }, x); };
const perp = async function (t) { return { key: t, symbol: t + "-USDT", name: t, price: 100 }; };
const maps = function (px, ms) { const m = {}; ["NVDA", "JPM", "XOM", "GLD", "BTC", "AAPL", "TSLA"].forEach(function (t) { m[t] = { price: px }; }); return { bingx: m, bingxAt: ms }; };
const run = function (A, ms, px, data) { return L.tick(A, { nowMs: ms, maps: maps(px, ms), perp: perp }, async function () { return data || { NVDA: up() }; }); };

test("compra una sola vez por rueda, dentro de los topes de riesgo y de 2x", async function () {
  const A = L.fresh(T0, "tendencia", "propr"), data = {}; ["NVDA", "AVGO", "AMD", "JPM", "XOM", "GLD", "BTC", "AAPL"].forEach(function (t) { data[t] = up(); });
  await run(A, T0, 100, data); await run(A, T0 + 60000, 100, data);
  assert.equal(A.st.positions.length, 5); assert.equal(A.st.positions.filter(function (p) { return p.sector === "chips"; }).length, 2);
  assert.ok(A.st.positions.every(function (p) { return p.riskUsd <= 37.6; }));
  assert.ok(A.st.positions.reduce(function (a, p) { return a + p.qty * p.entry; }, 0) <= 5000 * 2 * 0.981);
});
test("aprueba: se anota, paga otra entrada y arranca de nuevo; la ganancia se encadena", async function () {
  const A = L.fresh(T0, "tendencia", "propr"); await run(A, T0, 100);
  const p = A.st.positions[0]; p.qty = 60; p.margin = 3000; A.st.cash = 2000;
  await run(A, T0 + 60000, 110);
  assert.equal(A.tries.length, 1); assert.equal(A.tries[0].result, "aprobado"); assert.equal(A.fees, 2); assert.equal(A.st.stage, "examen"); assert.equal(A.tries[0].wins, 1);
  assert.ok(L.total(A) > 11 && L.total(A) < 13); assert.equal(L.view(A, T0).closed.length, 1);
});
test("FTMO necesita las dos etapas, y al perder se archiva con el motivo", async function () {
  const A = L.fresh(T0, "ruptura", "ftmo"); A.st.cash = 11100; A.st.phases[0].openDays = ["a", "b", "c", "d"];
  await run(A, T0 - 3600000, 100); assert.equal(A.st.stage, "verificacion"); assert.equal(A.tries.length, 0);
  A.st.cash = 8900; await run(A, T0 - 3540000, 100);
  assert.equal(A.tries[0].result, "eliminada"); assert.equal(A.tries[0].stages, 1); assert.ok(/límite/.test(A.tries[0].why)); assert.equal(L.view(A, T0).lost, 1);
  assert.ok(Math.abs(L.total(A) - 0) < 0.01);
});
test("el stop persigue el precio solo en las de tendencia y ruptura", async function () {
  for (const x of [["tendencia", true], ["azar", false]]) {
    const A = L.fresh(T0, "tendencia", "propr"); await run(A, T0, 100); A.strat = x[0]; const s0 = A.st.positions[0].stop;
    if (x[0] === "azar") A.st.positions[0].symbol = "ZZ";
    await run(A, T0 + DAY, 108); const p = A.st.positions[0]; assert.equal(p.stop > s0, x[1]);
  }
});
test("Las 5 más fuertes compra solo al empezar un mes, y vende lo que salió de la lista", async function () {
  const A = L.fresh(T0 - 6 * DAY, "fuertes", "propr"); await run(A, T0 - 6 * DAY, 100); assert.equal(A.st.positions.length, 0);
  await run(A, T0, 100); assert.equal(A.st.positions.length, 1);
  await run(A, T0 + DAY, 100, { NVDA: up({ mom63: -0.1 }) }); assert.equal(A.st.positions.length, 1);
  await run(A, Date.parse("2027-02-01T20:35:00Z"), 100, { NVDA: up({ mom63: -0.1 }) }); assert.equal(A.st.positions.length, 0);
});
test("sin precio nuevo no se cierra nada, y el sorteo es repetible", async function () {
  const A = L.fresh(T0, "tendencia", "propr"); await run(A, T0, 100);
  L.value(A.st, T0 + 600000, { bingx: { NVDA: { price: 1 } }, bingxAt: T0 }); assert.equal(A.st.positions.length, 1);
  const d = {}; F.assets().forEach(function (t) { d[t] = up(); });
  assert.deepEqual(L.signals("azar", d, "2027-01-04").buy, L.signals("azar", d, "2027-01-04").buy);
});
test("aislada: no nombra a Telegram, a la cuenta real ni a la demo, y los exámenes de siempre no cambian", function () {
  const s = fs.readFileSync(path.join(__dirname, "../api/_liga.js"), "utf8");
  assert.ok(!/require\("\.\/(_real|_espejo|_telegram|_candado|_ftmo)"\)/.test(s)); assert.ok(!/radar:(real|demo|ftmo)/.test(s));
  const E = F._test.EXAMS; assert.equal(E.propr.risk, 0.005); assert.equal(E.ftmo.risk, 0.008); assert.equal(E.ftmo.lev, 1); assert.equal(E.propr.room, undefined);
});
test("en FTMO compra en la rueda siguiente, y la que no operó arranca de nuevo con la regla", async function () {
  const A = L.fresh(T0, "tendencia", "ftmo"), near = async function () { return { get: function () { return null; } }; }, go = function (ms) { return L.tick(A, { nowMs: ms, maps: maps(100, ms), perp: perp, near: near }, async function () { return { NVDA: up() }; }); };
  await go(T0); assert.equal(A.st.positions.length, 0); assert.deepEqual(L.view(A, T0).queue, ["NVDA"]);
  await go(Date.parse("2027-01-05T15:30:00Z")); assert.equal(A.st.positions.length, 1); assert.equal(A.queue, null); assert.equal(A.st.phases[0].openDays.length, 1);
  const O = L.fresh(T0, "tendencia", "ftmo"); delete O.st.rev; assert.equal(L.renew(O, T0 + 9).created, T0 + 9);
  const P = L.fresh(T0, "tendencia", "propr"); assert.equal(L.renew(P, T0 + 9), P);
});
test("en FTMO arriesga hasta 1% por operación y no apalanca", async function () {
  const A = L.fresh(T0, "tendencia", "ftmo"), data = {}; ["NVDA", "JPM", "XOM", "GLD", "BTC", "AAPL"].forEach(function (t) { data[t] = up({ atr: 0.008 }); });
  const go = function (ms) { return L.tick(A, { nowMs: ms, maps: maps(100, ms), perp: perp, near: async function () { return { get: function () { return null; } }; } }, async function () { return data; }); };
  await go(T0); await go(Date.parse("2027-01-05T15:30:00Z"));
  assert.ok(A.st.positions.length >= 3); assert.ok(A.st.positions.every(function (p) { return p.lev === 1 && p.riskUsd <= 100.01; }));
  assert.ok(A.st.positions.reduce(function (a, p) { return a + p.qty * p.entry; }, 0) <= 9800.01); assert.ok(A.st.cash >= 0);
});
// ---------- La cuenta que sigue a la Cartera de Claude ----------
const N = Date.parse("2027-01-05T16:00:00Z"); // 11:00 en Nueva York
const pos = function (x) { return Object.assign({ id: "p1", market: "futuros", side: "long", symbol: "JPM", name: "JPM", asset: "accion", perp: "JPM", perpKey: "JPM", qty: 5, entry: 100, last: 100, stop: 95, target: 120, openedAt: N, why: "Qué vi: x" }, x); };
let ordenes = null;
const sigue = function (A, ms, px, list, near) { return L.tick(A, { nowMs: ms, maps: maps(px, ms), perp: perp, near: async function () { return { get: function (t) { return near && near[t] ? "cerca" : null; } }; }, claude: list && { equity: 2000, positions: list }, orders: ordenes, perpAny: perp }, async function () { throw new Error("no decide"); }); };
test("claude: solo en FTMO; copia con el tamaño completo, sin tocar la Cartera, y cierra cuando ella cierra", async function () {
  assert.deepEqual(L.ACCOUNTS.filter(function (x) { return x[0] === "claude"; }), [["claude", "ftmo"]]);
  const A = L.fresh(N - 1000, "claude", "ftmo"), P = pos(), copy = JSON.stringify([P, pos({ id: "vieja", openedAt: N - DAY })]), list = JSON.parse(copy);
  await sigue(A, N, 100, list); assert.equal(A.st.positions.length, 1); assert.equal(JSON.stringify(list), copy);
  const p = A.st.positions[0]; assert.ok(p.riskUsd <= 100.01); assert.ok(Math.abs(p.qty * p.entry - 2000) < 1); assert.ok(p.riskUsd > 99); // 1% de US$10.000 con el stop a 5% assert.equal(Math.round(p.stop), 95);
  await sigue(A, N + 60000, 101, null); assert.equal(A.st.positions.length, 1); // no se pudo leer la Cartera: no hace nada
  await sigue(A, N + 120000, 101, [pos({ stop: 99, qty: 2.5 })]); assert.equal(A.st.positions[0].stop, 99); assert.ok(Math.abs(A.st.positions[0].qty - 10) < 0.1);
  await sigue(A, N + 180000, 101, []); assert.equal(A.st.positions.length, 0); assert.ok(L.total(A) > 0);
});
test("claude: los cortos ganan cuando baja y saltan el stop cuando sube", async function () {
  const A = L.fresh(N - 1000, "claude", "ftmo"), S1 = pos({ side: "short", stop: 104, target: 90 });
  await sigue(A, N, 100, [S1]); await sigue(A, N + 60000, 97, [S1]); assert.ok(L.view(A, N).positions[0].pnl > 0 && L.total(A) > 0);
  await sigue(A, N + 120000, 104.5, [S1]); assert.equal(A.st.positions.length, 0); assert.equal(A.st.closed[0].reason, "stop"); assert.ok(L.total(A) < 0);
  await sigue(A, N + 180000, 100, [S1]); assert.equal(A.st.positions.length, 0); // no la vuelve a abrir
});
test("claude: respeta el horario y los balances de FTMO, la cripto entra en el momento, y no se pasa de la cuenta", async function () {
  const late = Date.parse("2027-01-05T20:40:00Z"), A = L.fresh(late - 1000, "claude", "ftmo"), list = [pos({ openedAt: late }), pos({ id: "p2", symbol: "BTC", perpKey: "BTC", asset: "cripto", openedAt: late }), pos({ id: "p3", symbol: "XOM", perpKey: "XOM", openedAt: late })];
  await sigue(A, late, 100, list); assert.deepEqual(A.st.positions.map(function (p) { return p.symbol; }), ["BTC"]); assert.deepEqual(L.view(A, late).wait, ["JPM", "XOM"]);
  await sigue(A, Date.parse("2027-01-06T14:31:00Z"), 100, list, { XOM: true });
  assert.deepEqual(A.st.positions.map(function (p) { return p.symbol; }), ["BTC", "JPM"]); assert.ok(/balance/.test(A.notes[0].text));
  const T = L.fresh(N - 1000, "claude", "ftmo"); await sigue(T, N, 100, ["NVDA", "JPM", "XOM", "GLD", "AAPL"].map(function (t, i) { return pos({ id: "q" + i, symbol: t, perpKey: t, qty: 40, stop: 98.5 }); }));
  assert.ok(T.st.positions.reduce(function (a, p) { return a + p.qty * p.entry; }, 0) <= 9800.01); assert.ok(T.st.cash >= 0); assert.ok(T.notes.length > 0);
});
// ---------- Operaciones propias de Claude en FTMO (demo/ftmo.json) ----------
const orden = function (x) { return Object.assign({ id: "f-1", at: new Date(N).toISOString(), action: "open", symbol: "NVDA", asset: "accion", side: "long", stop: 96, target: 110, why: "Qué vi: algo concreto de hoy" }, x); };
test("propias: abre una sola vez con su stop y objetivo, convive con las copiadas, y cierra o ajusta por orden", async function () {
  const A = L.fresh(N - 1000, "claude", "ftmo"); ordenes = [orden()]; await sigue(A, N, 100, [pos()]); await sigue(A, N + 60000, 100, [pos()]);
  assert.deepEqual(L.view(A, N).positions.map(function (p) { return p.from; }).sort(), ["cartera", "propia"]);
  const p = A.st.positions.find(function (x) { return x.oid; }); assert.ok(p.riskUsd > 99 && p.riskUsd <= 100.01);
  ordenes.push(orden({ id: "f-2", action: "adjust", position: p.id, stop: 90 })); await sigue(A, N + 120000, 100, [pos()]); assert.equal(p.stop, 96); // no se aleja
  ordenes.push(orden({ id: "f-3", action: "adjust", position: p.id, stop: 99 })); await sigue(A, N + 180000, 101, [pos()]); assert.equal(p.stop, 99);
  ordenes.push(orden({ id: "f-4", action: "close", position: "f-1" })); await sigue(A, N + 240000, 101, [pos()]); assert.equal(A.st.positions.length, 1);
  await sigue(A, N + 300000, 101, null); assert.equal(A.st.positions.length, 1); // sin leer la Cartera, lo copiado sigue
  ordenes = null;
});
test("propias: al objetivo cierra; de noche no abre ni cierra acciones; lo inválido y lo vencido se rechaza", async function () {
  let A = L.fresh(N - 1000, "claude", "ftmo"); ordenes = [orden()]; await sigue(A, N, 100, []); await sigue(A, N + 60000, 110, []); assert.equal(A.st.closed[0].reason, "objetivo");
  A = L.fresh(N - 1000, "claude", "ftmo"); ordenes = [orden({ id: "a", stop: null }), orden({ id: "b", stop: 103 }), orden({ id: "c", riesgo: 3 }), orden({ id: "d", why: "" })]; await sigue(A, N, 100, []); assert.equal(A.st.positions.length, 0); assert.equal(A.notes.length, 4);
  const night = Date.parse("2027-01-05T23:00:00Z"); A = L.fresh(N - 1000, "claude", "ftmo"); ordenes = [orden({ at: new Date(night).toISOString() })];
  await sigue(A, night, 100, []); assert.equal(A.st.positions.length, 0); assert.deepEqual(L.view(A, night).wait, ["NVDA"]);
  await sigue(A, Date.parse("2027-01-06T14:31:00Z"), 100, []); assert.equal(A.st.positions.length, 1);
  ordenes.push(orden({ id: "z", at: "2027-01-06T23:00:00Z", action: "close", position: "NVDA" })); await sigue(A, Date.parse("2027-01-06T23:01:00Z"), 100, []); assert.equal(A.st.positions.length, 1);
  await sigue(A, Date.parse("2027-01-07T14:31:00Z"), 100, []); assert.equal(A.st.positions.length, 0);
  A = L.fresh(N - 1000, "claude", "ftmo"); ordenes = [orden()]; await sigue(A, N + 3 * DAY, 100, []); assert.equal(A.st.positions.length, 0); assert.ok(/venció/.test(A.notes[0].text));
  ordenes = null;
});
