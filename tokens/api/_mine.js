// Los tokens de Agus y sus avisos de precio. Todo se maneja desde el bot (la página es pública y no los muestra).
//   /compre <dirección> <US$> [precio]   el Radar lo sigue: avisa en x2, x3, x5 y x10, en el stop (−50%) y con las
//                                         señales de salida (las mismas de los avisos, sin límite de 48 horas).
//   /vendi <sigla o dirección> [%]        deja de seguirlo (o descuenta la parte vendida).
//   /alerta <dirección> x2 | -30% | 0,0005  aviso de precio en cualquier token; se borra al cumplirse.

const tg = require("./_tg");
const chk = require("./_checks");
const extra = require("./_extra");
const demo = require("./_demo");
const esc = tg.esc;

const MINE = "tok:mine", LEVELS = "tok:levels";
const TARGETS = [2, 3, 5, 10];
const LEVEL_DAYS = 14;

function xs(x) { return "x" + (Math.round(x * 100) / 100).toLocaleString("es-AR"); }
function linkRow(mint) { return [[{ text: "Abrir en Fomo", url: "https://fomo.family/coin?address=" + mint + "&chainId=1399811149" }, { text: "DexScreener", url: "https://dexscreener.com/solana/" + mint }]]; }

// mine: { id: posición }, levels: { id: nivel }, markets: { mint: mercado }, feed: { mint: registro }
// Devuelve { notes, mine (cambiado), levels (cambiado), delLevels: [ids] }
function step(mine, levels, markets, feed, th, nowMs) {
  const notes = [], delLevels = [];
  Object.keys(mine || {}).forEach(function (id) {
    const p = mine[id], m = markets[p.mint];
    if (!m || !(m.price > 0)) return;
    const x = m.price / p.entry;
    p.lastX = x; p.lastAt = nowMs; p.symbol = p.symbol || m.symbol;
    if (!p.peakX || x > p.peakX) p.peakX = x;
    // Objetivos
    p.hit = p.hit || {};
    TARGETS.forEach(function (t) {
      if (x >= t && !p.hit[t]) {
        p.hit[t] = nowMs;
        notes.push({ kind: "mio", title: "$" + (p.symbol || "?") + " llegó a x" + t, buttons: linkRow(p.mint), html:
          "Lo compraste a " + esc(demo.px(p.entry)) + " y ahora está a " + esc(demo.px(m.price)) + " (" + esc(xs(x)) + "). Tus " + esc(demo.usd(p.usd)) + " valen unos " + esc(demo.usd(p.usd * x)) + " antes de comisiones.\n\n" +
          (t === 2 ? "Es un buen momento para sacar lo que pusiste y dejar correr el resto." : "Pensá en asegurar otra parte: en estos tokens la suba se puede dar vuelta en minutos.") +
          "\n\n<code>" + esc(p.mint) + "</code>" });
      }
    });
    // Stop
    if (p.stop && x <= p.stop && !p.stopHit) {
      p.stopHit = nowMs;
      notes.push({ kind: "mio", title: "$" + (p.symbol || "?") + " tocó tu stop", buttons: linkRow(p.mint), html:
        "Cayó a " + esc(demo.px(m.price)) + " (" + esc(xs(x)) + " de tu compra, " + esc(demo.pctS((x - 1) * 100)) + "). Tus " + esc(demo.usd(p.usd)) + " valen unos " + esc(demo.usd(p.usd * x)) + ".\n\nSi decidiste salir en este punto, es ahora. Si ya vendiste, avisame con /vendi " + esc(p.symbol || p.mint.slice(0, 6)) + "." });
    }
    // Señales de salida (las mismas que en los avisos, mientras lo tengas)
    const f = { mint: p.mint, symbol: p.symbol, name: m.name, m: m, rug: feed[p.mint] && feed[p.mint].rug, exits: p.exits || {},
      alert: { at: p.at, price: p.entry, maxLiq: p.maxLiq, creatorPct: p.creatorPct0, top10: p.top100 }, track: { peakX: p.peakX, lastX: x } };
    if (p.creatorPct0 == null && f.rug && !chk.rugEmpty(f.rug) && f.rug.creatorPct != null) p.creatorPct0 = f.alert.creatorPct = f.rug.creatorPct;
    if (p.top100 == null && f.rug && f.rug.holdersKnown && f.rug.top10 != null) p.top100 = f.alert.top10 = f.rug.top10;
    const ex = extra.exitCheck(f, m, th, nowMs, Infinity);
    p.maxLiq = f.alert.maxLiq; p.exits = f.exits;
    if (ex.length) {
      notes.push({ kind: "mio", title: "$" + (p.symbol || "?") + ": señal de salida", buttons: linkRow(p.mint), html:
        ex.map(function (r) { return "🚪 " + esc(r.text.replace("desde su máximo después del aviso", "desde el máximo que tuvo desde tu compra").replace(" del precio del aviso", " de tu precio de compra")); }).join("\n") + "\n\nEstá a " + esc(demo.px(m.price)) + " (" + esc(xs(x)) + " de tu compra; máximo " + esc(xs(p.peakX)) + "). Si todavía lo tenés, pensá en vender todo o una parte. Te aviso una sola vez por motivo." });
    }
  });
  Object.keys(levels || {}).forEach(function (id) {
    const l = levels[id], m = markets[l.mint];
    if (nowMs - l.at > LEVEL_DAYS * 86400000) { delLevels.push(id); return; }
    if (!m || !(m.price > 0)) return;
    const hit = l.dir === "up" ? m.price >= l.target : m.price <= l.target;
    if (!hit) return;
    delLevels.push(id);
    notes.push({ kind: "nivel", title: "$" + (l.symbol || m.symbol || "?") + " " + (l.dir === "up" ? "llegó a " : "bajó a ") + l.label, buttons: linkRow(l.mint), html:
      "Ahora está a " + esc(demo.px(m.price)) + (l.base ? " (" + esc(xs(m.price / l.base)) + " del precio de cuando pediste el aviso, " + esc(demo.px(l.base)) + ")" : "") + ". Capitalización " + esc(chk.usdK(m.mcap)) + ", liquidez " + esc(chk.usdK(m.liq)) + ".\n\nEl aviso se borró. <code>" + esc(l.mint) + "</code>" });
  });
  return { notes: notes, delLevels: delLevels };
}

// Texto de un nivel: "x2", "-30%", "+50%" o un precio. Devuelve { target, dir, label } o null.
function parseLevel(arg, price) {
  const a = String(arg || "").trim().toLowerCase().replace(/\s/g, "");
  let m;
  if ((m = /^x(\d+(?:[.,]\d+)?)$/.exec(a))) { const k = parseFloat(m[1].replace(",", ".")); if (!(k > 0)) return null; return { target: price * k, dir: k >= 1 ? "up" : "down", label: "x" + String(k).replace(".", ",") }; }
  if ((m = /^([+-])(\d+(?:[.,]\d+)?)%$/.exec(a))) { const v = parseFloat(m[2].replace(",", ".")) / 100 * (m[1] === "-" ? -1 : 1); if (v <= -1) return null; return { target: price * (1 + v), dir: v >= 0 ? "up" : "down", label: m[1] + m[2] + "%" }; }
  if ((m = /^(?:us\$|\$)?(\d+(?:[.,]\d+)?)$/.exec(a))) { const v = parseFloat(m[1].replace(",", ".")); if (!(v > 0)) return null; return { target: v, dir: v >= price ? "up" : "down", label: demo.px(v) }; }
  return null;
}

module.exports = { MINE: MINE, LEVELS: LEVELS, TARGETS: TARGETS, step: step, parseLevel: parseLevel };
