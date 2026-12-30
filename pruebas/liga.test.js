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
  const A = L.fresh(T0, "tendencia", "ftmo"), near = async function () { return { full: true, near: {} }; }, go = function (ms) { return L.tick(A, { nowMs: ms, maps: maps(100, ms), perp: perp, near: near }, async function () { return { NVDA: up() }; }); };
  await go(T0); assert.equal(A.st.positions.length, 0); assert.deepEqual(L.view(A, T0).queue, ["NVDA"]);
  await go(Date.parse("2027-01-05T15:30:00Z")); assert.equal(A.st.positions.length, 1); assert.equal(A.queue, null); assert.equal(A.st.phases[0].openDays.length, 1);
  const O = L.fresh(T0, "tendencia", "ftmo"); delete O.st.rev; assert.equal(L.renew(O, T0 + 9).created, T0 + 9);
  const P = L.fresh(T0, "tendencia", "propr"); assert.equal(L.renew(P, T0 + 9), P);
});
test("en FTMO arriesga hasta 1% por operación y no apalanca", async function () {
  const A = L.fresh(T0, "tendencia", "ftmo"), data = {}; ["NVDA", "JPM", "XOM", "GLD", "BTC", "AAPL"].forEach(function (t) { data[t] = up({ atr: 0.008 }); });
  const go = function (ms) { return L.tick(A, { nowMs: ms, maps: maps(100, ms), perp: perp, near: async function () { return { full: true, near: {} }; } }, async function () { return data; }); };
  await go(T0); await go(Date.parse("2027-01-05T15:30:00Z"));
  assert.ok(A.st.positions.length >= 3); assert.ok(A.st.positions.every(function (p) { return p.lev === 1 && p.riskUsd <= 100.01; }));
  assert.ok(A.st.positions.reduce(function (a, p) { return a + p.qty * p.entry; }, 0) <= 9800.01); assert.ok(A.st.cash >= 0);
});
