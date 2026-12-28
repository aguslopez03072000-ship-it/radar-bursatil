// Para no repetir órdenes en BingX. Lo usan la copia real (_real.js) y la de la demo (_espejo.js). Empieza con "_": no es ruta.
//
// Una orden puede ejecutarse y que la respuesta no llegue. Por eso, ante un error solo se vuelve a mandar si es seguro
// que no entró; si no se sabe, se pregunta por su identificador (clientOrderId) y no se manda otra vez.
// BingX admite clientOrderId solo en órdenes MARKET y LIMIT: antes de reponer un stop se mira si ya está puesto.

const crypto = require("crypto");

const CLOSED = /clos|cerrad|trading hours|trading time|not open|suspend|halt|rest time|non-trading/i;
// Códigos con los que BingX rechaza el pedido sin ejecutar nada. Cualquier otro se trata como "no se sabe".
const REJECTED = [100001, 100004, 100410, 100412, 100413, 100419, 100421, 101204, 101206, 101211, 101400, 101415, 101419, 101487, 104103, 109400, 109425, 109429, 110206, 110400];
// Errores en los que el pedido ni llegó a salir del servidor.
const NOT_SENT = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"];

function msg(e) { return String(e && e.message || e); }
// Identificador propio y fijo: los mismos datos dan siempre el mismo (letras y números, menos de 40).
function clientId(prefix, parts) { return prefix + crypto.createHash("sha256").update(parts.join("|")).digest("hex").slice(0, 30); }
// e.bingx lo marca call(): es un error que contestó BingX, no de la red.
function marketClosed(e) { return !!(e && e.bingx) && CLOSED.test(msg(e)); }
function notEntered(e) {
  if (e && e.bingx) return !/clientorderid/i.test(msg(e)) && (REJECTED.indexOf(+e.code) >= 0 || CLOSED.test(msg(e)));
  return NOT_SENT.indexOf(e && e.cause && e.cause.code) >= 0;
}
function noPosition(e) { return !!(e && e.bingx) && !/clientorderid/i.test(msg(e)) && /position|posición|not exist|no position|insufficient/i.test(msg(e)); }

// ¿Qué pasó con la orden? { state: "in", qty, price }, { state: "out" } o { state: "unknown" }.
// Que BingX no la encuentre no alcanza para darla por no ejecutada: queda en "unknown".
async function lookup(call, symbol, id) {
  try {
    const d = await call("GET", "/openApi/swap/v2/trade/order", { symbol: symbol, clientOrderId: id }, true);
    const o = d && (d.order || d), qty = +(o && o.executedQty), status = String(o && o.status || "").toUpperCase();
    if (qty > 0 && status !== "NEW" && status !== "PENDING") return { state: "in", qty: qty, price: +o.avgPrice > 0 ? +o.avgPrice : null };
    if (/CANCEL|FAILED/.test(status)) return { state: "out" };
  } catch (e) { /* sin dato */ }
  return { state: "unknown" };
}

// Número de un stop que ya está puesto con ese precio y cantidad, o null. Si no se puede consultar, tira error
// (mejor reintentar que poner dos).
async function findStop(call, symbol, side, positionSide, price, qty, used) {
  const d = await call("GET", "/openApi/swap/v2/trade/openOrders", { symbol: symbol }, true);
  const list = Array.isArray(d) ? d : d && d.orders || [];
  const near = function (a, b) { return Math.abs(+a - b) <= Math.abs(b) * 1e-6; };
  const o = list.find(function (x) {
    return x.symbol === symbol && x.type === "STOP_MARKET" && x.side === (side === "short" ? "BUY" : "SELL") &&
      String(x.positionSide || "BOTH").toUpperCase() === positionSide && near(x.stopPrice, price) && near(x.origQty || x.quantity, qty) && used.indexOf(String(x.orderId)) < 0;
  });
  return o ? String(o.orderId) : null;
}

module.exports = { clientId: clientId, marketClosed: marketClosed, notEntered: notEntered, noPosition: noPosition, lookup: lookup, findStop: findStop };
