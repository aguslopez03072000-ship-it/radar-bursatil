// Pruebas de la prueba de fondeo (api/_fondeo.js). Uso: node --test pruebas/*.test.js. No sale a la red.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const F = require("../api/_fondeo")._test;

const T0 = Date.parse("2027-01-04T20:35:00Z");
function pos(st, sym, stop) { return F.open(st, { t: sym, stop: stop || 0.05, why: "prueba" }, { name: sym, symbol: sym + "-USDT", key: sym, price: 100 }, T0); }
function tick(st, ms) { F.check(st, ms); F.finishTick(st, ms); }

test("arriesga 0,5% y menos cerca del límite", function () {
  const st = F.fresh(T0); assert.ok(pos(st, "NVDA"));
  const p = st.positions[0];
  assert.ok(Math.abs(p.qty * 5 - 25) < 0.01);
  st.positions = []; st.cash = 4750; assert.equal(F.riskUsd(st), 5);
  st.cash = 4700; assert.equal(F.riskUsd(st), 0);
});
test("el saldo cuenta el margen y no lo abierto", function () {
  const st = F.fresh(T0); pos(st, "NVDA"); st.positions[0].last = 110;
  assert.ok(Math.abs(F.balance(st) - (5000 - st.positions[0].entryFee)) < 1e-9);
});
test("límite total: elimina, congela y conserva todo", function () {
  const st = F.fresh(T0); st.cash = 4760; pos(st, "NVDA"); st.positions[0].last = 100;
  tick(st, T0); assert.equal(st.stage, "examen");
  st.positions[0].qty = 10; st.positions[0].last = 93; tick(st, T0 + 60000);
  assert.equal(st.stage, "eliminada"); assert.ok(st.finished); assert.equal(st.breach.rule, "total"); assert.equal(st.lostIn, "examen");
  assert.equal(st.positions.length, 0); assert.equal(st.closed.length, 1); assert.equal(st.phases[0].result, "eliminada"); assert.equal(st.closed[0].phase, 0);
  assert.equal(F.view(st, st.closed, T0).closed.length, 1);
});
test("límite del día: 3% sobre el saldo del comienzo del día", function () {
  const st = F.fresh(T0); st.cash = 5400; tick(st, T0 + 86400000);
  st.cash = 5400 * 0.971; tick(st, T0 + 86460000); assert.equal(st.stage, "examen");
  st.cash = 5400 * 0.97; tick(st, T0 + 86520000); assert.equal(st.breach.rule, "diario");
});
test("freno propio al 2%, y se levanta al día siguiente", async function () {
  const st = F.fresh(T0); pos(st, "NVDA"); st.positions[0].qty = 10; st.positions[0].margin = 500; st.cash = 4500;
  st.positions[0].last = 89.9; tick(st, T0);
  assert.equal(st.stage, "examen"); assert.equal(st.positions.length, 0);
  const data = { NVDA: { price: 95, ma: 90, exitMa: 97, min: 96, atr: 0.02, mom: 5 } };
  const perp = async function () { return { name: "NVDA", symbol: "N", key: "N", price: 95 }; };
  await F.decide(st, data, "2027-01-04", T0, perp); assert.equal(st.positions.length, 0); assert.ok(st.reviews[0].braked);
  await F.decide(st, data, "2027-01-05", T0 + 86400000, perp); assert.equal(st.positions.length, 1);
});
test("aprueba, pasa a fondeada, cobra 80% y sigue; el salto de saldo no cuenta como pérdida", function () {
  const st = F.fresh(T0); tick(st, T0 - 60000); st.cash = 5510; tick(st, T0);
  assert.equal(st.stage, "fondeada"); assert.equal(st.cash, 5000); assert.equal(st.phases[0].result, "aprobado"); assert.equal(st.phases[0].end, 5510);
  st.cash = 5250; tick(st, T0 + 60000);
  assert.equal(st.payouts[0].usd, 200); assert.equal(st.cash, 5000); assert.equal(st.stage, "fondeada");
  assert.ok(Math.abs(Object.values(st.days)[0].pnl - 760) < 0.01);
  st.cash = 4840; tick(st, T0 + 120000); assert.equal(st.stage, "eliminada"); assert.equal(st.lostIn, "fondeada");
});
test("compra solo bajadas dentro de una suba y respeta topes", async function () {
  const ok = { price: 95, ma: 90, exitMa: 97, min: 96, atr: 0.02, mom: 5 };
  assert.equal(F.picks({ A: ok, B: Object.assign({}, ok, { ma: 99 }), C: Object.assign({}, ok, { min: 94 }) }).length, 1);
  const st = F.fresh(T0), D = {}; F.LIST.forEach(function (t) { D[t] = ok; });
  await F.decide(st, D, "2027-01-04", T0, async function (t) { return { name: t, symbol: t, key: t, price: 95 }; });
  assert.equal(st.positions.length, 5);
  const g = {}; st.positions.forEach(function (p) { g[p.sector] = (g[p.sector] || 0) + 1; }); assert.ok(Object.values(g).every(function (n) { return n <= 2; }));
  D[st.positions[0].symbol] = Object.assign({}, ok, { price: 98 });
  const id = st.positions[0].symbol; await F.decide(st, D, "2027-01-05", T0 + 86400000, async function () { throw new Error("sin precio"); });
  assert.ok(!st.positions.some(function (p) { return p.symbol === id; }));
});
test("cripto: sin fines de semana y con la vela de hoy", function () {
  const ch = { t: [], c: [], h: [], l: [] };
  for (let d = Date.parse("2026-09-01T00:00:00Z"); d <= Date.parse("2027-01-04T00:00:00Z"); d += 86400000) { ch.t.push(d / 1000); ch.c.push(100); ch.h.push(101); ch.l.push(99); }
  assert.equal(F.facts(ch, "2027-01-04", true).ma, 100); assert.equal(F.facts(ch, "2027-01-05", true), null);
});
test("está aislada: ni Telegram, ni BingX demo ni real, ni la Cartera de Claude", function () {
  const s = fs.readFileSync(path.join(__dirname, "../api/_fondeo.js"), "utf8").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/_telegram|_espejo|_real|_candado|orders\.json|outbox|radar:demo|demo\.(KEY|step|enqueue|INBOX)/.test(s));
  ["_real.js", "_espejo.js", "_demo.js", "_carteras.js"].forEach(function (f) { assert.ok(!/_fondeo|radar:fondeo/.test(fs.readFileSync(path.join(__dirname, "../api", f), "utf8")), f); });
});
