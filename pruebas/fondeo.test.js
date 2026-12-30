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
// ---------- Segundo examen: reglas de FTMO ----------
test("FTMO: los días cambian a la medianoche de Praga, 20 de Argentina (19 en verano)", function () {
  const E = F.EXAMS.ftmo;
  assert.equal(F.dayOf(E, Date.parse("2027-01-04T22:59:00Z")), "2027-01-04"); assert.equal(F.dayOf(E, Date.parse("2027-01-04T23:00:00Z")), "2027-01-05");
  assert.equal(F.resetHour(E, T0), 20); assert.equal(F.resetHour(E, Date.parse("2027-07-01T12:00:00Z")), 19); assert.equal(F.resetHour(F.EXAMS.propr, T0), 21);
});
test("FTMO: límite del día de 5% del capital inicial y total de 10%", function () {
  const st = F.fresh(T0, "ftmo"); st.cash = 10800; tick(st, T0 + 86400000);
  st.cash = 10301; tick(st, T0 + 86460000); assert.equal(st.stage, "examen");
  st.cash = 10300; tick(st, T0 + 86520000); assert.equal(st.breach.rule, "diario");
  const s2 = F.fresh(T0, "ftmo"); s2.cash = 9001; s2.days = { "2027-01-04": { start: 9400, bal: 9400, end: 9400, min: 9400, pnl: 0, reset: 0 } };
  tick(s2, T0); assert.equal(s2.stage, "examen"); s2.cash = 9000; tick(s2, T0 + 60000); assert.equal(s2.breach.rule, "total");
});
test("FTMO: dos etapas, cuatro días con operaciones, cobro recién a los 14 días", function () {
  const st = F.fresh(T0, "ftmo"), D = 86400000; let t = T0;
  const go = function (cash) { st.positions = []; st.cash = cash; F.check(st, t); F.finishTick(st, t); };
  const trade = function () { assert.ok(F.open(st, { t: "NVDA", stop: 0.05, why: "x" }, { name: "N", symbol: "N", key: "N", price: 100 }, t)); };
  for (let i = 0; i < 3; i++) { trade(); go(10000); t += D; }
  go(11050); assert.equal(st.stage, "examen", "con tres días no aprueba");
  trade(); go(11050); assert.equal(st.stage, "verificacion"); assert.equal(st.cash, 10000); assert.ok(!st.passedAt);
  go(10550); assert.equal(st.stage, "verificacion");
  for (let i = 0; i < 4; i++) { t += D; trade(); go(10000); }
  go(10550); assert.equal(st.stage, "fondeada"); assert.ok(st.passedAt);
  trade(); go(10450); assert.equal(st.payouts.length, 0); t += 14 * D; go(10450); assert.equal(st.payouts[0].usd, 360); assert.equal(st.cash, 10000);
  assert.deepEqual(st.phases.map(function (p) { return p.result; }), ["aprobado", "aprobado", null]);
});
test("FTMO: sin apalancar, y sin los activos no confirmados", async function () {
  const ok = { price: 95, ma: 90, exitMa: 97, min: 96, atr: 0.02, mom: 5 }, st = F.fresh(T0, "ftmo"), D = {}; F.LIST.forEach(function (t) { D[t] = ok; });
  await F.decide(st, D, "2027-01-04", T0, async function (t) { return { name: t, symbol: t, key: t, price: 95 }; });
  assert.equal(st.positions.length, 0); // decide al cierre y compra en la rueda siguiente
  await F.fill(st, T0 + 19.5 * 3600000, async function (t) { return { name: t, symbol: t, key: t, price: 95 }; }, async function () { return { get: function () { return null; } }; });
  assert.ok(st.positions.length > 0 && st.cash >= 0);
  st.positions.forEach(function (p) { assert.equal(p.lev, 1); assert.ok(F.EXAMS.ftmo.without.indexOf(p.symbol) < 0); assert.ok(!(p.liq > 0)); });
  assert.equal(st.reviews[0].seen, 20);
});
test("el examen de Propr que ya está corriendo se lee igual que antes", function () {
  const st = F.fresh(T0); assert.equal(st.exam, undefined); assert.equal(F.EXAMS.propr.key, "radar:fondeo"); assert.notEqual(F.EXAMS.ftmo.key, F.EXAMS.propr.key);
  const v = F.view(st, [], T0); assert.equal(v.exam.id, "propr"); assert.equal(v.exam.goal, 5500); assert.equal(v.exam.floor, 4700); assert.equal(v.dayFloor, 4850);
});
test("está aislada: ni Telegram, ni BingX demo ni real, ni la Cartera de Claude", function () {
  const s = fs.readFileSync(path.join(__dirname, "../api/_fondeo.js"), "utf8").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/_telegram|_espejo|_real|_candado|orders\.json|outbox|radar:demo|demo\.(KEY|step|enqueue|INBOX)/.test(s));
  ["_real.js", "_espejo.js", "_demo.js", "_carteras.js"].forEach(function (f) { assert.ok(!/_fondeo|radar:fondeo/.test(fs.readFileSync(path.join(__dirname, "../api", f), "utf8")), f); });
});
test("FTMO: cuenta los días sin operar, avisa una vez a los 20 y a los 30, y no elimina", function () {
  const D = 86400000, st = F.fresh(T0, "ftmo"), n = function () { return st.events.filter(function (e) { return e.type === "quieta"; }).length; };
  assert.equal(F.idle(st, T0 + 5 * D).days, 5);
  F.noteIdle(st, T0 + 19 * D); assert.equal(n(), 0);
  F.noteIdle(st, T0 + 20 * D); F.noteIdle(st, T0 + 21 * D); assert.equal(n(), 1);
  F.noteIdle(st, T0 + 30 * D); F.noteIdle(st, T0 + 31 * D); assert.equal(n(), 2); assert.equal(st.finished, false);
  st.positions.push({ openedAt: T0 + 32 * D }); assert.equal(F.idle(st, T0 + 33 * D).days, 1);
  st.positions = []; st.closed.push({ openedAt: T0 + 32 * D, closedAt: T0 + 40 * D }); assert.equal(F.idle(st, T0 + 41 * D).days, 1);
  F.noteIdle(st, T0 + 60 * D); assert.equal(n(), 3);
  st.phases.push({ kind: "fondeada", from: T0 + 61 * D }); assert.equal(F.idle(st, T0 + 99 * D), null);
  assert.equal(F.idle(F.fresh(T0), T0 + 99 * D), null);
});
test("FTMO: compra en la rueda siguiente, lejos del cierre, una sola vez y sin balances cerca", async function () {
  const H = 3600000, at = function (s) { return Date.parse(s + "Z"); }, px = async function (t) { return { name: t, symbol: t, key: t, price: 95 }; };
  const none = async function () { return { get: function () { return null; } }; }, D = { NVDA: { price: 95, ma: 90, exitMa: 97, min: 96, atr: 0.02, mom: 5 }, BTC: { price: 95, ma: 90, exitMa: 97, min: 96, atr: 0.02, mom: 9 } };
  const make = async function () { const st = F.fresh(T0, "ftmo"); await F.decide(st, D, "2027-01-04", T0, px); return st; };
  let st = await make(); assert.deepEqual(st.reviews[0].queued, ["BTC", "NVDA"]);
  assert.equal(await F.fill(st, T0 + 60000, px, none), false); assert.equal(await F.fill(st, at("2027-01-05T14:45:00"), px, none), false); // 9:45 en Nueva York
  assert.ok(await F.fill(st, at("2027-01-05T15:00:00"), px, none)); assert.equal(st.positions.length, 2); assert.equal(await F.fill(st, at("2027-01-05T15:01:00"), px, none), false);
  st = await make(); await F.fill(st, at("2027-01-05T19:00:00"), px, none); assert.equal(st.positions.length, 0); assert.ok(st.reviews[1].late); // 14:00: ya es tarde
  st = await make(); await F.fill(st, at("2027-01-06T16:00:00"), px, none); assert.equal(st.positions.length, 0); // pasó una rueda entera
  st = await make(); await F.fill(st, at("2027-01-05T16:00:00"), px, async function () { return { get: function () { return "cerca"; } }; });
  assert.deepEqual(st.positions.map(function (p) { return p.symbol; }), ["BTC"]); assert.deepEqual(st.reviews[1].earnings, ["NVDA"]);
  assert.equal(F.allowed(at("2027-01-05T18:59:00")), true); assert.equal(F.allowed(at("2027-01-05T19:00:00")), false); assert.equal(F.allowed(at("2027-01-05T14:00:00")), false); assert.equal(F.allowed(at("2027-01-09T16:00:00")), false);
});
test("cambio de regla: la que no operó arranca de nuevo y la que operó sigue; Propr no cambia", function () {
  let st = F.fresh(T0, "ftmo"); delete st.rev; const n = F.renew(st, F.EXAMS.ftmo, T0 + 5000); assert.equal(n.created, T0 + 5000); assert.equal(n.rev, 2);
  st = F.fresh(T0, "ftmo"); delete st.rev; st.seq = 3; assert.equal(F.renew(st, F.EXAMS.ftmo, T0 + 5000), st); assert.equal(st.rev, 2); assert.equal(st.created, T0);
  st = F.fresh(T0); assert.equal(F.renew(st, F.EXAMS.propr, T0 + 5000), st); assert.equal(st.events.length, 1);
});
test("balances: la ventana frena desde la rueda anterior, y sin fecha futura no se compra", async function () {
  const B = require("../api/_balances"), x = { desde: "2027-01-14", hasta: "2027-01-14", antes_de_abrir: true, confirmado: true }, w = { desde: "2027-01-26", hasta: "2027-01-29" };
  assert.equal(B.status(x, "2027-01-12"), null); assert.equal(B.status(x, "2027-01-13"), "cerca"); assert.equal(B.status(x, "2027-01-14"), null); assert.equal(B.status(x, "2027-01-15"), "falta");
  assert.equal(B.status(w, "2027-01-22"), null); assert.equal(B.status(w, "2027-01-25"), "cerca"); assert.equal(B.status(w, "2027-01-29"), "cerca"); assert.equal(B.status(null, "2027-01-05"), "falta");
  const b = await B.near("2027-01-05"); require("../api/_fondeo").assets().forEach(function (t) { if (["BTC", "ETH", "SOL", "COIN", "MU"].indexOf(t) < 0 && JSON.parse(fs.readFileSync(path.join(__dirname, "../demo/balances.json"))).updated < "2027-01-10") assert.equal(b.get(t), null, t); });
  assert.equal(B.check(b, "TLT", "no tiene", "2027-01-05"), null); assert.equal(B.check(b, "DIS", "2027-01-06", "2027-01-05"), "cerca"); assert.equal(B.check(b, "DIS", "2027-02-02", "2027-01-05"), null); assert.equal(B.check(b, "DIS", null, "2027-01-05"), "falta");
});
