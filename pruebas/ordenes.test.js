// Pruebas para que no se repitan órdenes: api/_real.js y api/_espejo.js. Uso: node --test pruebas/*.test.js
// BingX y la memoria se simulan acá adentro, con claves inventadas, y la red queda cerrada.

const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");

net.Socket.prototype.connect = function () { throw new Error("Las pruebas no pueden salir a la red"); };

process.env.KV_REST_API_URL = "https://memoria.prueba";
process.env.KV_REST_API_TOKEN = "token-de-prueba";
process.env.TELEGRAM_TOKEN = "bot-de-prueba";
process.env.TELEGRAM_CHAT_ID = "1";
process.env.BINGX_DEMO_KEY = "clave-simulada-demo-000";
process.env.BINGX_DEMO_SECRET = "secreto-simulado-demo-000";

let ahora = Date.parse("2027-01-04T15:00:00Z");
Date.now = function () { return ahora; };

// ---------- memoria simulada ----------
let db = new Map(), caida = false, telegram = [], pausa = null, noGuarda = null; // noGuarda(clave) -> true: falla ese guardado
function redis(c) {
  const [op, key, ...a] = c;
  if (caida) throw new Error("memoria caída");
  if (op === "GET") return db.has(key) ? db.get(key) : null;
  if (op === "SET") { if (noGuarda && noGuarda(key)) throw new Error("memoria caída"); if (a.includes("NX") && db.has(key)) return null; db.set(key, a[0]); return "OK"; }
  if (op === "DEL") return db.delete(key) ? 1 : 0;
  if (op === "LRANGE") return db.get(key) || [];
  throw new Error("Comando sin simular: " + op);
}

// ---------- BingX simulado ----------
// falla(orden) -> "perdida" (la ejecuta y no contesta), "sin-llegar" (ni la ejecuta ni contesta), "sin-red" (no salió),
// "rechazo" (BingX la rechaza) o nada.
let b;
function nuevoBingx() { return { compras: [], cierres: [], stops: [], pedidosStop: 0, porId: {}, enviados: [], falla: function () {}, sinConsulta: false }; }
function corte() { return new DOMException("The operation was aborted due to timeout", "TimeoutError"); }
function contestar(method, path, q) {
  const ok = function (data) { return { code: 0, data: data }; };
  if (path === "/openApi/v1/account/apiPermissions") return { permissions: [2, 3], ipAddresses: ["157.151.157.152"] };
  if (path === "/openApi/swap/v2/user/balance") return ok({ balance: { equity: "200", availableMargin: "200" } });
  if (path === "/openApi/swap/v2/user/income") return ok([]);
  if (path === "/openApi/swap/v2/user/positions") return ok([{ symbol: "AAA-USDT", positionSide: "LONG", positionAmt: "1" }]);
  if (path === "/openApi/swap/v2/quote/contracts") return ok([{ symbol: "AAA-USDT", quantityPrecision: 4, pricePrecision: 2, tradeMinQuantity: 0.0001, tradeMinUSDT: 2 }]);
  if (path === "/openApi/swap/v2/quote/trades") return ok([{ time: ahora }]);
  if (path === "/openApi/swap/v1/positionSide/dual") return ok({ dualSidePosition: "true" });
  if (path === "/openApi/swap/v2/trade/marginType" || path === "/openApi/swap/v2/trade/leverage") return ok({});
  if (path === "/openApi/swap/v2/trade/openOrders") return ok({ orders: b.stops });
  if (path !== "/openApi/swap/v2/trade/order") throw new Error("Pedido a BingX sin simular: " + method + " " + path);
  if (method === "DELETE") { b.stops = b.stops.filter(function (s) { return s.orderId !== q.orderId; }); return ok({}); }
  if (method === "GET") {
    if (b.sinConsulta) throw corte();
    const o = q.clientOrderId && b.porId[q.clientOrderId];
    return o ? ok({ order: { status: "FILLED", executedQty: o.quantity, avgPrice: "100" } }) : { code: 109421, msg: "order not exist" };
  }
  const f = b.falla(q);
  if (q.type === "STOP_MARKET") b.pedidosStop++;
  if (f === "sin-red") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  if (f === "sin-llegar") throw new TypeError("fetch failed: other side closed");
  if (q.type === "MARKET") b.enviados.push(q.clientOrderId);
  if (f === "rechazo") return { code: 101204, msg: "Insufficient margin" };
  if (f === "cerrado") return { code: 109400, msg: "Market is closed outside trading hours" };
  const orderId = "o" + (b.compras.length + b.cierres.length + b.pedidosStop);
  if (q.type === "STOP_MARKET") {
    assert.equal(q.clientOrderId, undefined); // BingX no lo admite en los stops
    b.stops.push({ orderId: orderId, symbol: q.symbol, type: q.type, side: q.side, positionSide: q.positionSide, stopPrice: q.stopPrice, origQty: q.quantity });
  } else {
    assert.match(q.clientOrderId, /^[a-z0-9]{1,40}$/);
    if (b.porId[q.clientOrderId]) return { code: 101481, msg: "The clientOrderId has already been used" };
    b.porId[q.clientOrderId] = q;
    (q.side === "BUY" ? b.compras : b.cierres).push(q);
  }
  if (f === "perdida") throw corte();
  return ok({ order: { orderId: orderId, avgPrice: q.type === "MARKET" ? "100" : "0" } });
}

// pausa(camino, pedido) -> promesa: deja un pedido a BingX en espera hasta que se suelte.
global.fetch = async function (url, opts) {
  const u = new URL(url);
  let body;
  if (u.host === "api.telegram.org") { telegram.push(JSON.parse(opts.body).text); return { ok: true, status: 200, json: async function () { return { ok: true, result: {} }; }, text: async function () { return "{}"; } }; }
  if (pausa) await pausa(u.pathname, opts.method, Object.fromEntries(u.searchParams));
  if (u.host === "memoria.prueba") body = { result: redis(JSON.parse(opts.body)) };
  else if (/^open-api(-vst)?\.bingx\.(com|pro)$/.test(u.host)) body = contestar(opts.method || "GET", u.pathname, Object.fromEntries(u.searchParams));
  else throw new Error("Las pruebas no pueden salir a la red: " + u.host);
  return { ok: true, status: 200, json: async function () { return body; }, text: async function () { return JSON.stringify(body); } };
};

const real = require("../api/_real");
const espejo = require("../api/_espejo");

// ---------- armado ----------
const cuentas = [
  { nombre: "real", clave: "radar:real", preparar: function () { return real.connect("clave-simulada-000000", "secreto-simulado-000000"); }, step: function (ps) { return real.step(ps, 2000, ahora); } },
  { nombre: "demo", clave: "radar:espejo", preparar: function () { return espejo.step([], ahora); }, step: function (ps) { return espejo.step(ps, ahora); } }
];

cuentas.forEach(function (c) {
  let mensajes;
  async function empezar() {
    db = new Map(); noGuarda = null; caida = false; pausa = null; telegram = []; real._test.reset(); b = nuevoBingx(); mensajes = [];
    ahora += 3600000 * 30; // cada prueba en otro día
    await c.preparar();
    ahora += 60000;
    // En la real la página vale 10 veces la cuenta: la copia usa 10 USDT de margen. La demo copia el mismo tamaño.
    return { id: "p1", market: "futuros", perp: "AAA-USDT", symbol: "AAA", side: "long", lev: 2, qty: 2, entry: 100, last: 100, openedAt: ahora };
  }
  async function minutos(ps, n, cada) {
    for (let i = 0; i < n; i++) {
      const r = await c.step(ps).catch(function (e) { return { messages: [], error: e.message }; });
      mensajes = mensajes.concat(r.messages);
      ahora += cada || 60000;
    }
  }
  const estado = function () { return JSON.parse(db.get(c.clave)); };
  const avisos = function (re) { return mensajes.filter(function (m) { return re.test(m.title); }).length; };
  function unaCompraConUnStop() {
    assert.equal(b.compras.length, 1, "compras");
    assert.equal(b.stops.length, 1, "stops puestos");
    assert.equal(estado().pos.p1.stopId, b.stops[0].orderId);
    assert.deepEqual(estado().intent, {});
  }
  const apertura = function (como) { return function (q) { if (q.type === "MARKET" && q.side === "BUY") return como; }; };
  const caso = function (nombre, fn) { test(c.nombre + ": " + nombre, fn); };

  caso("respuesta perdida al abrir: una compra, registrada y con stop", async function () {
    const p = await empezar(); b.falla = apertura("perdida");
    await minutos([p], 8);
    unaCompraConUnStop();
  });

  caso("respuesta y consulta perdidas: no reintenta, avisa y la recupera cuando BingX contesta", async function () {
    const p = await empezar(); b.falla = apertura("perdida"); b.sinConsulta = true;
    await minutos([p], 8);
    assert.equal(b.compras.length, 1);
    assert.equal(b.stops.length, 0);
    assert.equal(avisos(/No sé si se abrió/), 1);
    b.sinConsulta = false;
    await minutos([p], 2);
    unaCompraConUnStop();
  });

  caso("orden sin confirmar que no aparece: se manda una sola vez y se abandona al día", async function () {
    const p = await empezar(); let intentos = 0;
    b.falla = function (q) { if (q.side === "BUY") { intentos++; return "sin-llegar"; } };
    await minutos([p], 40, 3600000);
    assert.equal(intentos, 1);
    assert.equal(avisos(/No sé si se abrió/), 1);
    assert.equal(avisos(/No (pude copiar|copié)/), 1);
    assert.equal(estado().failed.p1.final, true);
    assert.deepEqual(estado().intent, {});
  });

  caso("memoria caída antes de abrir: no abre, y abre una vez cuando vuelve", async function () {
    const p = await empezar(); noGuarda = function (k) { return k === c.clave; };
    await minutos([p], 3);
    assert.equal(b.compras.length, 0);
    noGuarda = null;
    await minutos([p], 3);
    unaCompraConUnStop();
  });

  caso("memoria caída después de abrir: la recupera sin volver a comprar ni duplicar el stop", async function () {
    const p = await empezar(); noGuarda = function (k) { return k === c.clave && b.compras.length > 0; };
    await minutos([p], 1);
    assert.equal(b.compras.length, 1);
    assert.equal(estado().intent.p1.symbol, "AAA-USDT"); // la intención había quedado guardada
    noGuarda = null;
    await minutos([p], 6);
    unaCompraConUnStop();
  });

  caso("stop rechazado: una sola compra y el stop se pone más tarde", async function () {
    const p = await empezar(); b.falla = function (q) { if (q.type === "STOP_MARKET") return "rechazo"; };
    await minutos([p], 6);
    assert.equal(b.compras.length, 1);
    assert.equal(b.stops.length, 0);
    b.falla = function () {};
    await minutos([p], 3, 3600000);
    unaCompraConUnStop();
  });

  caso("respuesta del stop perdida: queda un solo stop", async function () {
    const p = await empezar(); b.falla = function (q) { if (q.type === "STOP_MARKET") return "perdida"; };
    await minutos([p], 6, 600000);
    assert.equal(b.pedidosStop, 1);
    unaCompraConUnStop();
  });

  caso("si la orden no llegó a salir, reintenta y compra una sola vez", async function () {
    const p = await empezar(); b.falla = apertura("sin-red");
    await minutos([p], 1);
    b.falla = function () {};
    await minutos([p], 3);
    unaCompraConUnStop();
  });

  caso("respuesta perdida en un cierre parcial: cierra una sola vez", async function () {
    const p = await empezar(); await minutos([p], 1);
    b.falla = function (q) { if (q.type === "MARKET" && q.side === "SELL") return "perdida"; };
    const mitad = Object.assign({}, p, { qty: 1 });
    await minutos([mitad], 6);
    assert.equal(b.cierres.length, 1);
    assert.equal(estado().pos.p1.qty, estado().pos.p1.qty0 / 2);
    assert.equal(estado().pos.p1.close, undefined);
  });

  caso("cierre sin confirmar: no manda otro", async function () {
    const p = await empezar(); await minutos([p], 1);
    let intentos = 0;
    b.falla = function (q) { if (q.type === "MARKET" && q.side === "SELL") { intentos++; return "sin-llegar"; } };
    await minutos([Object.assign({}, p, { qty: 1 })], 8);
    await minutos([], 3);
    assert.equal(intentos, 1);
    assert.equal(b.compras.length, 1);
  });

  caso("memoria caída después de un cierre parcial: no cierra de más", async function () {
    const p = await empezar(); await minutos([p], 1);
    const mitad = Object.assign({}, p, { qty: 1 });
    noGuarda = function (k) { return k === c.clave && b.cierres.length > 0; };
    await minutos([mitad], 1);
    noGuarda = null;
    await minutos([mitad], 6);
    assert.equal(b.cierres.length, 1);
    assert.equal(estado().pos.p1.qty, estado().pos.p1.qty0 / 2);
  });

  caso("cierre que no llegó a salir: se reintenta", async function () {
    const p = await empezar(); await minutos([p], 1);
    b.falla = function (q) { if (q.side === "SELL" && q.type === "MARKET") return "sin-red"; };
    await minutos([], 2);
    b.falla = function () {};
    await minutos([], 2);
    assert.equal(b.cierres.length, 1);
    assert.deepEqual(estado().pos, {});
  });

  ["rechazo", "cerrado"].forEach(function (como) {
    caso("apertura rechazada (" + como + "): el próximo intento usa otro identificador", async function () {
      const p = await empezar(); b.falla = apertura(como);
      await minutos([p], 2);
      b.falla = function () {};
      await minutos([p], 3);
      assert.equal(b.enviados.length, 3);
      assert.equal(new Set(b.enviados).size, 3);
      unaCompraConUnStop();
    });
  });

  caso("si la orden no llegó a salir, repite el mismo identificador", async function () {
    const p = await empezar(); const usados = [];
    b.falla = function (q) { if (q.side === "BUY") { usados.push(q.clientOrderId); return "sin-red"; } };
    await minutos([p], 2);
    assert.equal(usados.length, 2);
    assert.equal(usados[0], usados[1]);
  });

  caso("apertura sin confirmar: conserva el identificador", async function () {
    const p = await empezar(); b.falla = apertura("sin-llegar");
    await minutos([p], 1);
    const id = estado().intent.p1.cid;
    await minutos([p], 5);
    assert.equal(estado().intent.p1.cid, id);
    assert.equal(b.compras.length, 0);
  });

  if (c.nombre !== "real") return;

  // ---------- cerrar todo (/cerrarreal) ----------
  async function abierta() { const p = await empezar(); await minutos([p], 1); return p; }
  const venta = function (como, cuenta) { return function (q) { if (q.type === "MARKET" && q.side === "SELL") { if (cuenta) cuenta.n++; return como; } }; };

  caso("cerrar todo: manda un identificador y deja la posición cerrada, sin reabrirla", async function () {
    const p = await abierta();
    const r = await real.closeAll();
    assert.deepEqual(r, { closed: 1, names: ["AAA"], errors: [], warnings: [], paused: true });
    assert.match(b.cierres[0].clientOrderId, /^[a-z0-9]{1,40}$/);
    await real.setSettings({ paused: false, pausedWhy: null });
    await minutos([p], 3);
    assert.equal(b.compras.length, 1);
  });

  caso("cerrar todo con la respuesta perdida: consulta y lo da por cerrado", async function () {
    await abierta(); b.falla = venta("perdida");
    const r = await real.closeAll();
    assert.deepEqual(r, { closed: 1, names: ["AAA"], errors: [], warnings: [], paused: true });
    assert.equal(b.cierres.length, 1);
    assert.equal(b.stops.length, 0);
  });

  caso("cerrar todo sin poder confirmar: no manda otro, aunque se toque de nuevo", async function () {
    await abierta(); const veces = { n: 0 }; b.falla = venta("perdida", veces); b.sinConsulta = true;
    const r1 = await real.closeAll(), r2 = await real.closeAll();
    assert.equal(veces.n, 1);
    assert.equal(r1.closed + r2.closed, 0);
    assert.match(r1.errors[0], /no sé si se cerró/);
    assert.match(r2.errors[0], /sin confirmar/);
    b.sinConsulta = false;
    await minutos([], 2);
    assert.equal(b.cierres.length, 1);
    assert.deepEqual(estado().pos, {});
    assert.equal(avisos(/Cerré AAA/), 1);
  });

  caso("cerrar todo con la memoria que no guarda: cierra igual y avisa", async function () {
    await abierta(); noGuarda = function (k) { return k === c.clave; };
    const r = await real.closeAll();
    assert.equal(b.cierres.length, 1);
    assert.equal(r.closed, 1);
    assert.match(r.warnings.join(), /no pude guardar/);
  });

  // ---------- cerrar todo mientras corre la revisión ----------
  // Deja en espera el primer pedido que cumpla "cuando". frenado se cumple al llegar ahí; soltar() lo deja seguir.
  function trabar(cuando) {
    let soltar, llegar, usado = false;
    const frenado = new Promise(function (r) { llegar = r; }), libre = new Promise(function (r) { soltar = r; });
    pausa = function (path, method, q) { if (!usado && cuando(path, method, q)) { usado = true; llegar(); return libre; } };
    return { frenado: frenado, soltar: soltar };
  }
  const compra = function (path, method, q) { return method === "POST" && q.type === "MARKET" && q.side === "BUY"; };
  const antesDeComprar = function (path) { return path === "/openApi/swap/v2/trade/leverage"; };
  const otra = function (p) { return Object.assign({}, p, { id: "p2", openedAt: ahora }); };
  const despacio = function () { return new Promise(function (r) { setTimeout(r, 40); }); };
  function nadaAbierto(compras) {
    assert.equal(b.compras.length, compras, "compras");
    assert.equal(b.cierres.length, compras, "cierres");
    assert.deepEqual(b.stops, []);
    assert.deepEqual(estado().pos, {});
  }

  caso("cerrar todo mientras se está abriendo: espera, cierra también la nueva y avisa que espera", async function () {
    const p = await abierta(), t = trabar(compra); real._test.slowMs(5);
    const revision = real.step([p, otra(p)], 2000, ahora);
    await t.frenado;
    const cierre = real.closeAll();
    await despacio();
    assert.equal(b.cierres.length, 0); // todavía está esperando
    assert.match(telegram.join(), /está esperando/);
    t.soltar();
    await revision;
    const r = await cierre;
    assert.equal(r.closed, 2);
    assert.equal(r.paused, true);
    nadaAbierto(2);
    await minutos([p, otra(p)], 3);
    assert.equal(b.compras.length, 2);
  });

  caso("cerrar todo justo antes de la compra: la revisión ya no abre", async function () {
    const p = await abierta(), t = trabar(antesDeComprar);
    const revision = real.step([p, otra(p)], 2000, ahora);
    await t.frenado;
    const cierre = real.closeAll();
    await despacio();
    t.soltar();
    await revision;
    assert.equal((await cierre).closed, 1);
    nadaAbierto(1);
    assert.deepEqual(estado().intent, {});
  });

  caso("frenar mientras corre la revisión: no abre", async function () {
    const p = await abierta(), t = trabar(antesDeComprar);
    const revision = real.step([p, otra(p)], 2000, ahora);
    await t.frenado;
    await real.setSettings({ paused: true, pausedWhy: "lo frenaste con /frenar" });
    t.soltar();
    await revision;
    assert.equal(b.compras.length, 1);
    assert.equal(estado().failed.p2.final, true);
  });

  caso("memoria que no guarda: dice qué cerró, avisa que no frenó, no abre y frena cuando vuelve", async function () {
    const p = await abierta(); noGuarda = function () { return true; };
    const r = await real.closeAll();
    assert.deepEqual(r.names, ["AAA"]);
    assert.equal(r.paused, false);
    assert.match(r.warnings.join(), /no pude frenar/);
    await minutos([p, otra(p)], 3);
    assert.equal(b.compras.length, 1);
    noGuarda = null;
    await minutos([p, otra(p)], 3);
    assert.equal(JSON.parse(db.get("radar:real:conf")).paused, true);
    nadaAbierto(1);
  });

  caso("memoria caída del todo: cierra lo último anotado y después no abre ni reabre", async function () {
    const p = await abierta(); ahora += 120000; caida = true; // la clave guardada en el proceso ya venció
    const r = await real.closeAll();
    assert.deepEqual(r.names, ["AAA"]);
    assert.equal(r.paused, false);
    assert.match(r.warnings.join(), /no pude frenar/);
    await minutos([p, otra(p)], 3);
    caida = false;
    await minutos([p, otra(p)], 3);
    nadaAbierto(1);
    assert.equal(JSON.parse(db.get("radar:real:conf")).paused, true);
  });
});
