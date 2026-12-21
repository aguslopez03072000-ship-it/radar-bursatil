const store = require("./_store");
function n(x, d) { return Number(x).toLocaleString("es-AR", { minimumFractionDigits: d, maximumFractionDigits: d }); }
function px(x) { return "US$" + (x >= 1 ? n(x, 2) : Number(x).toPrecision(4).replace(".", ",")); }
function nice(sym) { return String(sym).replace(/^NCSK/, "").replace(/2USD-USDT$|-USDT$/, ""); }

// ¿Los stops siguen puestos en BingX? Lo usan la copia en la demo (_espejo.js) y la real (_real.js) (pedido de Agus del 21/12). Solo lee y avisa: no pone ni cancela órdenes.
// Compara cada posición copiada con las órdenes abiertas de verdad: que haya un stop de cierre, al precio anotado y por
// toda la cantidad. live: posiciones abiertas leídas DESPUÉS que las órdenes, para no avisar de un stop que recién saltó.
function stopIssues(label, pos, orders, live, nowMs) {
  const seen = {}, issues = [];
  const isOpen = function (m) { return live.some(function (x) { const a = +x.positionAmt, sd = String(x.positionSide || "").toUpperCase(); return a && x.symbol === m.symbol && (sd === "SHORT" || (sd === "BOTH" && a < 0) ? "short" : "long") === m.side; }); };
  Object.keys(pos).forEach(function (id) {
    const m = pos[id];
    if (m.waitClose || nowMs - m.at < 5 * 60000 || !isOpen(m)) return;
    const close = m.side === "short" ? "BUY" : "SELL", ps = m.side === "short" ? "SHORT" : "LONG";
    const cand = orders.filter(function (o) {
      const sd = String(o.positionSide || "BOTH").toUpperCase();
      return o.symbol === m.symbol && /^(STOP|STOP_MARKET|TRIGGER_MARKET)$/i.test(String(o.type || "")) && String(o.side).toUpperCase() === close && (sd === ps || sd === "BOTH") && +o.stopPrice > 0;
    });
    const o = cand.filter(function (x) { return m.stopId && String(x.orderId) === String(m.stopId); })[0] || cand[0];
    const nm = nice(m.symbol);
    if (!o) { issues.push({ k: "sin:" + id, t: nm + ": la posición está abierta SIN stop en " + label + (m.stopPrice ? " (tendría que estar en " + px(m.stopPrice) + ")" : "") + (m.stopErrMsg ? ". Último error: " + m.stopErrMsg : "") + "." }); return; }
    const qty = +o.origQty || +o.quantity || 0;
    seen[id] = { price: +o.stopPrice, qty: qty };
    if (m.stopPrice && Math.abs(+o.stopPrice - m.stopPrice) > Math.max(1e-9, m.stopPrice * 1e-5)) issues.push({ k: "precio:" + id + ":" + o.stopPrice, t: nm + ": el stop en " + label + " está en " + px(+o.stopPrice) + " y tendría que estar en " + px(m.stopPrice) + "." });
    if (qty > 0 && qty < m.qty * 0.98) issues.push({ k: "cant:" + id + ":" + qty, t: nm + ": el stop cubre solo " + n(qty, Math.min(m.prec || 4, 6)) + " de " + n(m.qty, Math.min(m.prec || 4, 6)) + "." });
  });
  return { seen: seen, issues: issues };
}
// o: { key, call, label, repeatH }
async function check(o, pos, nowMs) {
  const KEY = o.key, STOPS = KEY + ":stops", call = o.call;
  const prev = (await store.getJSON(STOPS).catch(function () { return null; })) || {};
  try {
    const d = await call("GET", "/openApi/swap/v2/trade/openOrders", {}, true);
    const orders = Array.isArray(d) ? d : d && d.orders;
    if (!Array.isArray(orders)) throw new Error("BingX no devolvió la lista de órdenes");
    const live = await call("GET", "/openApi/swap/v2/user/positions", {}, true);
    if (!Array.isArray(live)) throw new Error("BingX no devolvió las posiciones");
    const r = stopIssues(o.label, pos, orders, live, nowMs);
    await store.setJSON(STOPS, { at: nowMs, seen: r.seen, fails: 0 });
    const fresh = [];
    for (const it of r.issues) if (await store.once(KEY + ":stopaviso:" + it.k, o.repeatH * 3600000)) fresh.push(it.t);
    return fresh.length ? [{ title: "🛑 Revisá los stops en " + o.label, text: fresh.join("\n") + "\n\nMiralo en BingX, en TP/SL de la posición. Lo controlo cada 10 minutos; si sigue igual, te lo repito en " + o.repeatH + (o.repeatH === 1 ? " hora." : " horas.") }] : [];
  } catch (e) {
    const fails = (prev.fails || 0) + 1, why = String(e && e.message || e).slice(0, 160);
    await store.setJSON(STOPS, { at: prev.at || null, seen: prev.seen || {}, fails: fails, err: why }).catch(function () {});
    // Una lectura fallida es común; tres seguidas (media hora) dejan los stops sin control y conviene saberlo.
    if (fails >= 3 && await store.once(KEY + ":stopaviso:lectura", 12 * 3600000)) return [{ title: "No puedo controlar los stops en " + o.label, text: "Hace media hora que BingX no me deja leer las órdenes abiertas (" + why + "). Los stops ya puestos siguen en BingX; lo que falla es mi control." }];
    return [];
  }
}

module.exports = { stopIssues: stopIssues, check: check };
