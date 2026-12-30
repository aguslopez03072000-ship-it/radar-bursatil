// Pruebas de 1% diario y 10% mensual (api/_retos.js). No sale a la red.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
global.fetch = async function () { throw new Error("sin red"); };
const M = require("../api/_retos"), X = M._test, D = M.RETOS.diario, Q = M.RETOS.mensual;
const at = function (s) { return Date.parse(s + "-03:00"); };
const near = function (a, b, d) { assert.ok(Math.abs(a - b) <= (d || 0.02), a + " no es " + b); };
const maps = function (p) { return { bingx: { BTC: { symbol: "BTC-USDT", price: p }, NCCOGOLD2USD: { symbol: "NCCOGOLD2USD-USDT", price: 3500 } }, bingxAt: Date.now() }; };
const ord = function (id, when, x) { return Object.assign({ id: id, at: when + "-03:00", reto: "diario", action: "open", side: "long", symbol: "BTC", asset: "cripto", lev: 5, usd: 1000, why: "prueba" }, x); };
const go = function (R, st, when, price, list) { return X.tick(R, st, at(when), maps(price), { orders: list || [] }); };

test("arranca con US$2.000, el diario al día hábil siguiente y el mensual en enero", function () {
  const a = X.fresh(D, at("2026-12-29T23:00:00")); assert.equal(a.cash, 2000); assert.equal(a.from, "2026-12-30"); assert.equal(a.deposits[0].usd, 2000);
  assert.equal(X.fresh(D, at("2026-12-31T20:00:00")).from, "2027-01-04"); // el 1/1 es feriado y después viene el fin de semana
  assert.equal(X.fresh(Q, at("2026-12-30T10:00:00")).from, "2027-01"); assert.equal(D.goal, 20); assert.equal(Q.goal, 200);
});
test("diario: corta justo en US$20 con comisiones, no abre más ese día y al otro la meta vuelve a US$20", async function () {
  const st = X.fresh(D, at("2027-01-03T20:00:00")), o = [ord("a", "2027-01-04T12:40:00")];
  await go(D, st, "2027-01-04T12:41:00", 50000, o); assert.equal(st.positions.length, 1);
  const t = st.positions[0].target; assert.ok(t > 50000 && t < 50400);
  await go(D, st, "2027-01-04T12:50:00", t + 5, o);
  assert.equal(st.positions.length, 0); assert.equal(st.periods[0].status, "cumplida"); near(st.periods[0].pnl, 20, 0.6); assert.equal(st.closed[0].reason, "objetivo");
  o.push(ord("b", "2027-01-04T14:40:00")); await go(D, st, "2027-01-04T14:41:00", 50000, o); assert.equal(st.positions.length, 0); assert.equal(st.done.b.status, "vencida");
  await go(D, st, "2027-01-04T23:55:00", 50000, o); assert.equal(st.periods.length, 1);
  await go(D, st, "2027-01-05T00:01:00", 50000, o); assert.equal(st.periods[1].goal, 20); assert.equal(st.periods[1].owed, 0);
});
test("diario: si pierde, el día siguiente pide lo perdido más los US$20", async function () {
  const st = X.fresh(D, at("2027-01-03T20:00:00")), o = [ord("a", "2027-01-04T12:40:00", { stop: 49500 })];
  await go(D, st, "2027-01-04T12:41:00", 50000, o); await go(D, st, "2027-01-04T13:00:00", 49500, o); await go(D, st, "2027-01-04T23:50:00", 49000, o);
  const lost = st.periods[0].pnl; near(lost, -50 - 4.98, 0.1); assert.equal(st.periods[0].status, "fallada");
  await go(D, st, "2027-01-05T00:01:00", 49000, o); near(st.periods[1].goal, 20 - lost); near(X.summary(D, st, at("2027-01-05T00:01:00")).owed, -lost);
  o.push(ord("b", "2027-01-05T12:40:00", { side: "short" })); await go(D, st, "2027-01-05T12:41:00", 50000, o);
  await go(D, st, "2027-01-05T13:00:00", st.positions[0].target, o); assert.equal(st.periods[1].status, "cumplida"); near(st.cash, 2020, 0.05);
  await go(D, st, "2027-01-06T00:01:00", 50000, o); assert.equal(st.periods[2].goal, 20);
});
test("diario: a las 23:50 cierra todo, descansa sábados, domingos y feriados y las órdenes de ayer no valen", async function () {
  const st = X.fresh(D, at("2027-01-07T20:00:00")), o = [ord("a", "2027-01-08T17:40:00")];
  await go(D, st, "2027-01-08T17:41:00", 50000, o); await go(D, st, "2027-01-08T23:49:00", 50010, o); assert.equal(st.positions.length, 1);
  await go(D, st, "2027-01-08T23:50:00", 50010, o); assert.equal(st.positions.length, 0); assert.equal(st.periods[0].status, "fallada");
  o.push(ord("s", "2027-01-09T12:40:00")); await go(D, st, "2027-01-09T12:41:00", 50000, o);
  assert.equal(st.positions.length, 0); assert.equal(st.periods.length, 1); assert.equal(X.summary(D, st, at("2027-01-09T12:41:00")).state, "descansa"); assert.equal(st.days["2027-01-09"], undefined);
  assert.equal(X.periodAt(D, at("2027-01-18T12:00:00")), null); // feriado de Wall Street
  o.push(ord("v", "2027-01-08T18:00:00")); await go(D, st, "2027-01-11T12:41:00", 50000, o); assert.equal(st.done.v.status, "vencida"); assert.equal(st.periods.length, 2);
});
test("servidor caído a la hora de cierre: el resultado queda en el día que corresponde", async function () {
  const st = X.fresh(D, at("2027-01-03T20:00:00")), o = [ord("a", "2027-01-04T17:40:00")];
  await go(D, st, "2027-01-04T17:41:00", 50000, o); await go(D, st, "2027-01-05T03:00:00", 49900, o);
  assert.equal(st.periods[0].status, "fallada"); assert.equal(st.days["2027-01-04"].end, st.periods[0].end); assert.equal(st.days["2027-01-05"].start, st.periods[0].end); assert.equal(st.periods[1].id, "2027-01-05");
});
test("orden a un precio: espera, entra al cumplirse y se cancela al llegar a la meta o al terminar el día", async function () {
  const st = X.fresh(D, at("2027-01-03T20:00:00")), o = [ord("a", "2027-01-04T12:40:00", { entry: 49500, trigger: "baja", usd: "todo", lev: 10 })];
  await go(D, st, "2027-01-04T12:41:00", 50000, o); assert.ok(st.waiting.a); assert.equal(st.positions.length, 0);
  await go(D, st, "2027-01-04T12:50:00", 49450, o); assert.equal(st.positions.length, 1); assert.ok(st.cash >= 0 && st.cash < 0.05); assert.equal(st.waiting.a, undefined);
  const s2 = X.fresh(D, at("2027-01-03T20:00:00")); await go(D, s2, "2027-01-04T12:41:00", 50000, o); await go(D, s2, "2027-01-04T23:50:00", 50000, o); assert.deepEqual(s2.waiting, {}); assert.equal(s2.done.a.status, "cancelada");
});
test("mensual: opera fines de semana, corta en US$200, descansa hasta el mes siguiente y no arrastra lo perdido", async function () {
  const m = function (id, w, x) { return ord(id, w, Object.assign({ reto: "mensual", lev: 20, usd: 500 }, x)); };
  const st = X.fresh(Q, at("2026-12-30T10:00:00")), o = [m("z", "2026-12-30T12:40:00"), m("a", "2027-01-02T14:40:00")];
  await go(Q, st, "2026-12-30T12:41:00", 50000, o); assert.equal(st.positions.length, 0); assert.equal(X.summary(Q, st, at("2026-12-30T12:41:00")).state, "por arrancar");
  await go(Q, st, "2027-01-02T14:41:00", 50000, o); assert.equal(st.positions.length, 1);
  await go(Q, st, "2027-01-09T10:00:00", st.positions[0].target, o); near(st.periods[0].pnl, 200, 0.05); assert.equal(st.periods[0].status, "cumplida");
  o.push(m("b", "2027-01-20T14:40:00")); await go(Q, st, "2027-01-20T14:41:00", 50000, o); assert.equal(st.positions.length, 0);
  o.push(m("c", "2027-02-02T14:40:00")); await go(Q, st, "2027-02-02T14:41:00", 50000, o); await go(Q, st, "2027-02-03T10:00:00", 47000, o);
  assert.equal(st.closed[0].reason, "liquidación"); await go(Q, st, "2027-02-28T23:50:00", 47000, o); assert.equal(st.periods[1].status, "fallada");
  await go(Q, st, "2027-03-01T00:05:00", 47000, o); assert.equal(st.periods[2].goal, 200); const v = X.summary(Q, st, at("2027-03-01T00:05:00")); assert.equal(v.ok, 1); assert.equal(v.failed, 1); assert.equal(v.streak, 0);
});
test("rechaza lo que está mal escrito y no mezcla las órdenes de una prueba con la otra", async function () {
  const st = X.fresh(D, at("2027-01-03T20:00:00")), w = "2027-01-04T12:40:00";
  await go(D, st, "2027-01-04T12:41:00", 50000, [ord("1", w, { lev: 200 }), ord("2", w, { usd: 5 }), ord("3", w, { why: "" }), ord("4", w, { stop: 51000 }), ord("5", w, { usd: 9000 }), ord("6", w, { symbol: "NOEXISTE" }), ord("7", w, { reto: "mensual" })]);
  assert.equal(st.positions.length, 0); assert.equal(st.rejected.length, 6); assert.equal(st.cash, 2000);
  await go(D, st, "2027-01-04T12:42:00", 50000, [ord("8", w, { symbol: "GOLD", asset: "otro" })]); assert.equal(st.positions[0].perp, "NCCOGOLD2USD-USDT");
});
test("dos posiciones: al llegar entre las dos a la meta cierra ambas; ajustar y cerrar funcionan", async function () {
  const st = X.fresh(D, at("2027-01-03T20:00:00")), o = [ord("a", "2027-01-04T12:40:00", { usd: 500 }), ord("b", "2027-01-04T12:40:00", { usd: 500 })];
  await go(D, st, "2027-01-04T12:41:00", 50000, o); assert.equal(st.positions.length, 2); assert.equal(st.positions[0].target, null);
  o.push({ id: "c", at: "2027-01-04T12:45:00-03:00", reto: "diario", action: "adjust", position: "a", stop: 49000 }); await go(D, st, "2027-01-04T12:46:00", 50100, o); assert.equal(st.positions[0].stop, 49000);
  await go(D, st, "2027-01-04T12:50:00", 50350, o); assert.equal(st.positions.length, 0); assert.equal(st.periods[0].status, "cumplida");
});
test("está aislada: ni Telegram, ni BingX demo ni real, ni las órdenes de la principal", function () {
  const rd = function (f) { return fs.readFileSync(path.join(__dirname, "../api", f), "utf8").replace(/^\s*\/\/.*$/gm, ""); }, s = rd("_retos.js");
  assert.ok(!/_telegram|_espejo|_real\b|_candado|orders\.json|outbox|radar:demo|demo\.(KEY|step|enqueue|INBOX)|notify/.test(s));
  ["_real.js", "_espejo.js", "_demo.js", "_carteras.js", "_telegram.js"].forEach(function (f) { assert.ok(!/_retos|radar:reto/.test(rd(f)), f); });
});
