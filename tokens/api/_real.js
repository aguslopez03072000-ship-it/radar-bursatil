// ¿La ganancia de prueba aguantaría con plata real? En cada compra o venta simulada (la cartera de Claude y las que corren en
// paralelo) le pide a Jupiter cuánto daría de verdad en ese momento y unos 20 segundos después, y guarda la diferencia.
// Solo pide precios: no usa billetera, no firma y no compra nada. Sin clave, Jupiter permite 30 consultas por minuto.
// No mide las órdenes que la red rechaza ni la propina para que las procese antes: lo real sería algo peor.
const store = require("./_store");

const KEY = "tok:real", PROBE = "tok:real:prueba";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", SOL = "So11111111111111111111111111111111111111112";
const KEEP = 90 * 86400000, GAP = 2100, LATER = 20000, MAX_OPS = 6;
const r4 = function (x) { return x == null || !isFinite(x) ? null : Math.round(x * 1e4) / 1e4; };
const wait = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

// { out, fee } si hay precio; { sinRuta } si no hay a quién venderle o comprarle; { error } si falló la consulta.
async function quote(input, output, raw) {
  let r, t;
  try {
    r = await fetch("https://api.jup.ag/swap/v2/order?inputMint=" + input + "&outputMint=" + output + "&amount=" + raw, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    t = await r.text();
  } catch (e) { return { error: "Jupiter no respondió" }; }
  const j = store.parse(t) || {}, out = Number(j.outAmount);
  if (r.ok && out > 0) return { out: out, fee: j.feeBps == null ? null : Number(j.feeBps) };
  const msg = String(j.errorMessage || j.error || j.message || t || "").replace(/\s+/g, " ").slice(0, 160);
  if (r.status !== 429 && r.status < 500 && /no.{0,12}route|routes? (not )?found|not tradable|insufficient liquidity/i.test(msg)) return { sinRuta: msg };
  return { error: "Jupiter HTTP " + r.status + (msg ? ": " + msg : "") };
}

// Operaciones de esta revisión. Si varias carteras hicieron lo mismo por un monto parecido, se consulta una sola vez.
function collect(wallets, nowMs) {
  const ops = [];
  const add = function (o, who) {
    const same = ops.find(function (x) { return x.mint === o.mint && x.side === o.side && Math.abs(x.usd / o.usd - 1) <= 0.2; });
    if (same) same.who.push(who); else ops.push(Object.assign(o, { who: [who] }));
  };
  Object.keys(wallets).forEach(function (w) {
    const st = wallets[w];
    if (!st) return;
    (st.positions || []).forEach(function (p) { if (p.openedAt === nowMs && p.cost0 > 0 && p.qty0 > 0) add({ mint: p.mint, symbol: p.symbol, side: "compra", usd: p.cost0, qty: p.qty0 }, { w: w, id: p.id }); });
    (st.closed || []).forEach(function (c) { if (c.closedAt === nowMs && c.qty > 0 && c.proceeds > 0) add({ mint: c.mint, symbol: c.symbol, side: "venta", usd: c.proceeds, qty: c.qty, reason: c.reason }, { w: w, id: c.id, cost: c.invested, got: c.proceeds, fake: !!c.fake }); });
  });
  return ops.slice(0, MAX_OPS).map(function (o, i) { return Object.assign({ id: nowMs + ":" + i, at: nowMs, q: [] }, o); });
}
// Los decimales del token salen de la primera compra: es la potencia de diez que hace coincidir las dos cantidades.
function decOf(raw, qty) { const d = Math.round(Math.log10(raw / qty)); return d >= 0 && d <= 12 ? d : null; }

async function measure(o, decs) {
  const ms = Date.now() - o.at;
  if (o.side === "compra") {
    const a = await quote(USDC, o.mint, Math.round(o.usd * 1e6));
    if (a.out) { if (decs[o.mint] == null) decs[o.mint] = decOf(a.out, o.qty); o.dec = decs[o.mint]; }
    return { ms: ms, diff: a.out && o.dec != null ? r4(a.out / Math.pow(10, o.dec) / o.qty - 1) : null, fee: a.fee, sinRuta: a.sinRuta, error: a.error };
  }
  const d = decs[o.mint] != null ? decs[o.mint] : /pump$/.test(o.mint) ? 6 : null;
  if (d == null) return { ms: ms, diff: null, error: "No sé cuántos decimales usa (se compró antes de empezar a medir)" };
  const a = await quote(o.mint, USDC, BigInt(Math.floor(o.qty * Math.pow(10, d))).toString());
  return { ms: ms, diff: a.out ? r4(a.out / 1e6 / o.usd - 1) : a.sinRuta ? -1 : null, fee: a.fee, sinRuta: a.sinRuta, error: a.error };
}

// Antes de cobrar un objetivo: ¿cuánto paga Jupiter ahora por esa cantidad? Junta las carteras que venden parecido (hasta 20%
// de diferencia) y consulta todo a la vez, porque la revisión espera la respuesta.
// asks: [{ mint, qty, price }]. Devuelve { mint: [{ qty, per | sinRuta | error }] }, con per en US$ por token.
const MAX_CONFIRM = 8;
async function confirm(asks) {
  const groups = [], out = {}, decs = {};
  asks.forEach(function (a) { if (!groups.some(function (g) { return g.mint === a.mint && Math.abs(a.qty / g.qty - 1) <= 0.2; })) groups.push(a); });
  if (!groups.length) return out;
  if (groups.some(function (g) { return !/pump$/.test(g.mint); })) {
    const all = await store.hgetall(KEY).catch(function () { return {}; }) || {};
    Object.keys(all).forEach(function (k) { const o = store.parse(all[k]); if (o && o.dec != null) decs[o.mint] = o.dec; });
  }
  await Promise.all(groups.slice(0, MAX_CONFIRM).map(async function (g) {
    let d = decs[g.mint] != null ? decs[g.mint] : /pump$/.test(g.mint) ? 6 : null, a;
    if (d == null) { // no se conocen los decimales: salen de cuántos tokens da por US$10
      const b = await quote(USDC, g.mint, 10000000);
      if (b.out) d = decOf(b.out, 10 / g.price);
      if (d == null) a = { sinRuta: b.sinRuta, error: b.error || "No sé cuántos decimales usa" };
    }
    if (!a) a = await quote(g.mint, USDC, BigInt(Math.floor(g.qty * Math.pow(10, d))).toString());
    (out[g.mint] = out[g.mint] || []).push(a.out ? { qty: g.qty, per: a.out / 1e6 / g.qty } : a.sinRuta ? { qty: g.qty, sinRuta: a.sinRuta } : { qty: g.qty, error: a.error });
  }));
  return out;
}

let queue = Promise.resolve();
async function run(ops, nowMs) {
  const all = await store.hgetall(KEY), decs = {}, old = [];
  Object.keys(all).forEach(function (k) { const o = store.parse(all[k]); if (!o || nowMs - o.at > KEEP) old.push(k); else if (o.dec != null) decs[o.mint] = o.dec; });
  if (old.length) await store.hdel(KEY, old);
  for (let round = 0; round < 2; round++) {
    const t0 = Date.now();
    for (const o of ops) { o.q[round] = await measure(o, decs); await store.hset(KEY, o.id, o); await wait(GAP); }
    if (!round) await wait(Math.max(0, LATER - (Date.now() - t0)));
  }
}
// No hace esperar a la revisión: corre por detrás, de a una tanda por vez.
function step(wallets, nowMs) {
  if (!store.enabled()) return queue;
  const ops = collect(wallets, nowMs);
  const go = async function () {
    if (ops.length) await run(ops, nowMs);
    else if (await store.once("tok:real:dia", 6 * 3600000)) { // cada 6 horas prueba que Jupiter responda
      const a = await quote(USDC, SOL, 10000000);
      await store.setJSON(PROBE, { at: Date.now(), ok: !!a.out, error: a.error || a.sinRuta || null });
    }
  };
  queue = queue.then(go).catch(function (e) { console.error("Precios reales:", String(e && e.message || e)); });
  return queue;
}

const median = function (v) { const s = v.slice().sort(function (a, b) { return a - b; }), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : r4((s[m - 1] + s[m]) / 2)) : null; };
// Por cartera: cuánto dieron las operaciones completas (compra y venta medidas) en la prueba y cuánto habrían dado de verdad.
function summary(ops) {
  const buy = {}, W = {};
  ops.forEach(function (o) { if (o.side === "compra") o.who.forEach(function (x) { buy[x.w + "|" + x.id] = o; }); });
  const at = function (o, i) { const q = o && o.q && o.q[i]; return q && q.diff != null ? q.diff : null; };
  ops.forEach(function (o) {
    if (o.side !== "venta") return;
    o.who.forEach(function (x) {
      if (x.fake) return;
      const b = buy[x.w + "|" + x.id], w = W[x.w] = W[x.w] || { n: 0, cost: 0, sim: 0, now: 0, later: 0 };
      const v = [at(b, 0), at(o, 0), at(b, 1), at(o, 1)];
      if (v.some(function (z) { return z == null; })) return;
      w.n++; w.cost += x.cost; w.sim += x.got - x.cost;
      w.now += x.got * (1 + v[0]) * (1 + v[1]) - x.cost; w.later += x.got * (1 + v[2]) * (1 + v[3]) - x.cost;
    });
  });
  Object.keys(W).forEach(function (k) { ["cost", "sim", "now", "later"].forEach(function (f) { W[k][f] = Math.round(W[k][f] * 100) / 100; }); });
  const side = function (s) {
    const l = ops.filter(function (o) { return o.side === s; }), g = function (i) { return l.map(function (o) { return at(o, i); }).filter(function (x) { return x != null; }); };
    return { n: g(0).length, now: median(g(0)), later: median(g(1)), worst: g(1).length ? Math.min.apply(null, g(1)) : null, sinRuta: l.filter(function (o) { return o.q.some(function (q) { return q && q.sinRuta; }); }).length, errors: l.filter(function (o) { return o.q.some(function (q) { return q && q.error; }); }).length };
  };
  return { compra: side("compra"), venta: side("venta"), wallets: W };
}
async function view() {
  if (!store.enabled()) return { list: [] };
  const r = await Promise.all([store.hgetall(KEY), store.getJSON(PROBE)]);
  const list = Object.keys(r[0]).map(function (k) { return store.parse(r[0][k]); }).filter(Boolean).sort(function (a, b) { return a.at - b.at; });
  const sum = summary(list);
  return Object.assign({ probe: r[1], n: list.length }, sum, { list: list.reverse().slice(0, 300) });
}
module.exports = { step: step, confirm: confirm, view: view, _t: { collect: collect, decOf: decOf, summary: summary, quote: quote } };
