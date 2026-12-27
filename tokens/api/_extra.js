// Tres piezas que se apoyan en los avisos:
//   1. Señales de salida: después de un aviso, el Radar sigue vigilando el token y avisa una vez por motivo si aparece
//      una razón para irse (caída fuerte desde el máximo, liquidez que se va, más vendedores que compradores, el creador
//      que vende, tenencia que se concentra o redes de billeteras nuevas en RugCheck).
//   2. Estrategias en paralelo: carteras fantasma con reglas distintas sobre los mismos avisos (sin avisos por Telegram),
//      para medir cuál rinde. Las reglas están en demo/comparar.json (las puede cambiar Claude).
//   3. Aprendizaje: guarda rasgos de cada token al avisarlo y compara cómo les fue (a las 6 horas) a los que tenían
//      más y menos de cada rasgo.

const demo = require("./_demo");
const chk = require("./_checks");
const tg = require("./_tg");
const esc = tg.esc;

const EXIT_WINDOW = 48 * 3600000;

// ---------- 1. Señales de salida ----------
function xs(x) { return "x" + (Math.round(x * 100) / 100).toLocaleString("es-AR"); }

function exitCheck(f, m, th, nowMs, window) {
  if (!f.alert || nowMs - f.alert.at > (window || EXIT_WINDOW) || !m) return [];
  const a = f.alert, t = f.track || {}, r = f.rug && !chk.rugEmpty(f.rug) && nowMs - f.rug.at < 90 * 60000 ? f.rug : null;
  if (m.liq != null && (!a.maxLiq || m.liq > a.maxLiq)) a.maxLiq = m.liq;
  const out = [];
  if (t.peakX && t.lastX && t.peakX > 0) {
    const dd = (1 - t.lastX / t.peakX) * 100;
    if (dd >= th.exitDrop) out.push({ id: "caida", text: "Cayó " + Math.round(dd) + "% desde su máximo después del aviso (de " + xs(t.peakX) + " a " + xs(t.lastX) + " del precio del aviso)." });
  }
  if (a.maxLiq && m.liq != null && m.liq <= a.maxLiq * (1 - th.exitLiqDrop / 100)) out.push({ id: "liquidez", text: "La liquidez bajó " + Math.round((1 - m.liq / a.maxLiq) * 100) + "% (de " + chk.usdK(a.maxLiq) + " a " + chk.usdK(m.liq) + "): se está yendo la plata del pool." });
  if (m.sellers1h != null && m.buyers1h > 0 && m.sellers1h >= 60 && m.sellers1h / m.buyers1h >= th.exitSellRatio) out.push({ id: "ventas", text: "En la última hora vendieron " + m.sellers1h + " billeteras y compraron " + m.buyers1h + "." });
  if (r) {
    if (a.creatorPct != null && a.creatorPct >= 0.5 && r.creatorPct != null && r.creatorPct <= a.creatorPct * 0.5) out.push({ id: "creador", text: "El creador vendió: tenía " + chk.pct(a.creatorPct) + " y ahora " + chk.pct(r.creatorPct) + "." });
    if (r.holdersKnown && r.top10 >= th.maxTop10 * 1.3 && !(a.top10 >= th.maxTop10 * 1.3)) out.push({ id: "concentra", text: "Se concentró: los 10 mayores pasaron a tener " + chk.pct(r.top10) + "." });
    if ((r.networkPct || 0) >= th.maxNetworkPct) out.push({ id: "redes", text: "RugCheck detectó billeteras conectadas con " + chk.pct(r.networkPct) + " del total." });
    if (r.rugged) out.push({ id: "estafa", text: "RugCheck lo marca como estafa." });
  }
  f.exits = f.exits || {};
  const fresh = out.filter(function (x) { return !f.exits[x.id]; });
  fresh.forEach(function (x) { f.exits[x.id] = nowMs; });
  return fresh;
}

function exitMessage(f, reasons, nowMs, site) {
  const m = f.m || {}, t = f.track || {};
  const html = [
    "<b>$" + esc(f.symbol || "?") + "</b>" + (f.name ? " · " + esc(f.name) : ""),
    reasons.map(function (r) { return "🚪 " + esc(r.text); }).join("\n"),
    "Ahora: " + esc(demo.px(m.price)) + " (" + esc(xs(t.lastX || 1)) + " del precio del aviso, máximo " + esc(xs(t.peakX || 1)) + ") · liquidez " + esc(chk.usdK(m.liq)) + ".",
    "Si tenés este token, es momento de pensar en salir o vender una parte. Te aviso una sola vez por cada motivo.",
    "<code>" + esc(f.mint) + "</code>"
  ].join("\n\n");
  const buttons = [[{ text: "Abrir en Fomo", url: "https://fomo.family/coin?address=" + f.mint + "&chainId=1399811149" }, { text: "DexScreener", url: "https://dexscreener.com/solana/" + f.mint }]];
  if (site) buttons.push([{ text: "Ver en la página", url: site + "#t=" + f.mint }]);
  return { kind: "salida", title: null, html: html, buttons: buttons };
}

// ---------- 2. Estrategias en paralelo ----------
const DEFAULT_GHOSTS = [
  { id: "x2", name: "Vende todo en x2", desc: "Compra en el aviso y vende todo apenas duplica; corta en −40% o a las 24 horas.", entrada: "aviso", pct: 4, tp: [{ x: 2, pct: 100 }], stop: 0.6, maxHoras: 24 },
  { id: "retroceso", name: "Espera un retroceso", desc: "Después del aviso espera que caiga 30% desde el máximo (hasta 6 horas) y recién ahí compra; mismas ventas que Claude.", entrada: "retroceso", retroceso: 30, ventanaHoras: 6, pct: 4, tp: [{ x: 2, pct: 50 }, { x: 5, pct: 30 }, { x: 10, pct: 100 }], stop: 0.5, maxHoras: 72 },
  { id: "24h", name: "Compra y espera 24 horas", desc: "Compra en el aviso y vende todo a las 24 horas, sin objetivos ni stop.", entrada: "aviso", pct: 4, tp: [], stop: null, maxHoras: 24 },
  { id: "salida", name: "Sale con la señal de salida", desc: "Compra en el aviso, vende la mitad en x3 y el resto cuando llega una señal de salida (o a los 3 días).", entrada: "aviso", pct: 4, tp: [{ x: 3, pct: 50 }], stop: null, maxHoras: 72, salirConSenal: true }
];

function ghostCfg(raw) {
  const list = raw && Array.isArray(raw.estrategias) ? raw.estrategias : DEFAULT_GHOSTS;
  return list.filter(function (g) { return g && /^[a-z0-9-]{1,20}$/.test(g.id || ""); }).slice(0, 8).map(function (g) {
    return Object.assign({ maxAbiertas: 10, maxPorDia: 8, minLiq: 25000 }, g, { auto: true });
  });
}
function sig(g) { return JSON.stringify([g.entrada, g.retroceso, g.ventanaHoras, g.pct, g.usd, g.tp, g.stop, g.maxHoras, g.salirConSenal, g.maxAbiertas, g.maxPorDia, g.minLiq].concat(g.proteger ? [g.proteger] : []).concat(+g.maxRatio > 0 ? ["ratio" + g.maxRatio] : [])); } // lo nuevo se suma solo si está, para no reiniciar las demás

function ghostsStep(states, cfg, ctx) {
  const out = {};
  cfg.forEach(function (g) {
    let st = states && states[g.id];
    if (!st || st.cfgSig !== sig(g)) { st = demo.fresh(ctx.nowMs); st.cfgSig = sig(g); }
    const r = demo.step(st, Object.assign({}, ctx, { orders: [], inbox: [], strategy: g }));
    r.state.closed = r.state.closed.slice(0, 60);
    out[g.id] = r.state;
  });
  return out;
}
// Pools armados a mano: el filtro del 22/12/2026 ya no los deja comprar, pero los de antes siguen en la historia de cada
// cartera. Se marca cada venta (fake) y se suma aparte su resultado (fakePnl, fakeSales), para poder mostrar cómo va la
// estrategia sin ellos aunque la venta vieja ya no esté en la lista. No cambia la plata de la cartera.
function markFakes(st, alerts) {
  if (!st) return st;
  (st.closed || []).forEach(function (c) {
    if (c.fake != null) return;
    const a = (alerts || {})[c.mint];
    if (!a || !a.feat) return; // sin datos del aviso no se puede saber: se vuelve a mirar
    c.fake = isFake(a);
    if (c.fake) { st.fakePnl = Math.round(((st.fakePnl || 0) + c.pnl) * 100) / 100; st.fakeSales = (st.fakeSales || 0) + 1; }
  });
  // En qué día se perdió o ganó con cada uno, para dibujar la evolución sin ellos. Se arma una vez y queda guardado.
  if (st.fakePnl && !st.fakeDays) {
    st.fakeDays = {};
    (st.closed || []).forEach(function (c) { if (c.fake) { const k = demo.arDate(c.closedAt); st.fakeDays[k] = Math.round(((st.fakeDays[k] || 0) + c.pnl) * 100) / 100; } });
  }
  return st;
}
function ghostsWanted(states) {
  let m = [];
  Object.keys(states || {}).forEach(function (k) { m = m.concat(demo.wanted(states[k], [])); });
  return m;
}
function ghostsView(states, cfg, nowMs) {
  return cfg.map(function (g) {
    const v = demo.view(states && states[g.id], null, nowMs);
    return { id: g.id, name: g.name || g.id, desc: g.desc || "", since: (states && states[g.id] && states[g.id].created) || null, equity: v.equity, totalPnl: v.totalPnl, totalPct: v.totalPct, clean: v.clean, buys: v.buys, sales: v.stats.sales, wins: v.stats.wins, falsos: v.falsos.length, open: v.positions.length, invested: v.invested,
      days: v.days.slice(-60).map(function (d) { return [d.date, d.end, d.clean]; }) };
  });
}

// ---------- 3. Aprendizaje ----------
// Rasgos que se guardan al avisar.
function features(m, rug, nowMs) {
  return {
    liq: m.liq, mcap: m.mcap, buyers: m.buyers1h != null ? m.buyers1h : m.buys1h,
    ratio: m.buyers1h != null && m.sellers1h ? m.buyers1h / m.sellers1h : (m.buys1h && m.sells1h ? m.buys1h / m.sells1h : null),
    ageMin: m.gradAt ? Math.round((nowMs - m.gradAt) / 60000) : null, ch1h: m.change && m.change.h1,
    top10: rug ? rug.top10 : null, holders: rug ? rug.totalHolders : null,
    socials: ((m.socials || []).length + (m.websites || []).length) > 0 ? 1 : 0
  };
}
const FEATS = [
  { id: "buyers", more: "más compradores", less: "menos compradores", unit: function (v) { return Math.round(v) + " por hora"; } },
  { id: "liq", more: "más liquidez", less: "menos liquidez", unit: function (v) { return chk.usdK(v); } },
  { id: "mcap", more: "más capitalización", less: "menos capitalización", unit: function (v) { return chk.usdK(v); } },
  { id: "ageMin", more: "más tiempo desde la graduación", less: "menos tiempo desde la graduación", unit: function (v) { return Math.round(v) + " min"; } },
  { id: "ch1h", more: "más suba en la hora previa", less: "menos suba en la hora previa", unit: function (v) { return Math.round(v) + "%"; } },
  { id: "ratio", more: "más compradores por vendedor", less: "menos compradores por vendedor", unit: function (v) { return (Math.round(v * 10) / 10).toLocaleString("es-AR") + " por vendedor"; } },
  { id: "top10", more: "más concentración en los 10 mayores", less: "menos concentración", unit: function (v) { return Math.round(v) + "%"; } },
  { id: "holders", more: "más tenedores", less: "menos tenedores", unit: function (v) { return Math.round(v) + " tenedores"; } },
  { id: "socials", binary: true, more: "redes o página", less: "sin redes ni página" }
];
const LEARN_MIN = 8; // avisos con resultado por grupo

function median(a) { const s = a.slice().sort(function (x, y) { return x - y; }); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; }
function grp(list) { const xs = list.map(function (a) { return a.x; }); return { n: xs.length, median: median(xs), up: xs.filter(function (x) { return x > 1; }).length }; }

// Los pools armados a mano no enseñan nada: su precio es falso.
function isFake(a) { return !!(a && a.feat) && chk.fakePool(a.feat.liq, a.feat.mcap); }
function learn(alerts) {
  const done = alerts.filter(function (a) { return a.feat && !isFake(a) && a.track && a.track.h6 != null; }).map(function (a) { return { f: a.feat, x: a.track.h6 }; });
  const items = [];
  FEATS.forEach(function (F) {
    const have = done.filter(function (d) { return d.f[F.id] != null && isFinite(d.f[F.id]); });
    let lo, hi, cut = null;
    if (F.binary) { hi = have.filter(function (d) { return d.f[F.id] >= 1; }); lo = have.filter(function (d) { return d.f[F.id] < 1; }); }
    else {
      if (have.length < LEARN_MIN * 2) { items.push({ id: F.id, n: have.length, ready: false }); return; }
      cut = median(have.map(function (d) { return d.f[F.id]; }));
      hi = have.filter(function (d) { return d.f[F.id] > cut; }); lo = have.filter(function (d) { return d.f[F.id] <= cut; });
    }
    const H = grp(hi), L = grp(lo);
    const ready = H.n >= LEARN_MIN && L.n >= LEARN_MIN;
    let finding = null;
    if (ready) {
      const dMed = H.median - L.median, dUp = H.up / H.n - L.up / L.n;
      if (Math.abs(dMed) >= 0.25 && Math.abs(dUp) >= 0.2 && Math.sign(dMed) === Math.sign(dUp)) {
        const better = dMed > 0 ? "hi" : "lo";
        const B = better === "hi" ? H : L, W = better === "hi" ? L : H;
        const bName = better === "hi" ? F.more : F.less, wName = better === "hi" ? F.less : F.more;
        finding = { better: better, text: "Les va mejor a los avisos con " + bName + (cut != null ? " (" + (better === "hi" ? "más de " : "hasta ") + F.unit(cut) + ")" : "") + ": a las 6 horas estaban típicamente en " + xs(B.median) + " y " + B.up + " de " + B.n + " arriba; los de " + wName + ", en " + xs(W.median) + " y " + W.up + " de " + W.n + " arriba." };
      }
    }
    items.push({ id: F.id, n: have.length, ready: ready, cut: cut, hi: H, lo: L, label: F.more, finding: finding });
  });
  return { at: Date.now(), n: done.length, min: LEARN_MIN, items: items, findings: items.filter(function (i) { return i.finding; }).map(function (i) { return { id: i.id, better: i.finding.better, text: i.finding.text }; }) };
}

function learnNews(prev, cur) {
  const old = {};
  ((prev && prev.findings) || []).forEach(function (f) { old[f.id + "|" + f.better] = true; });
  return cur.findings.filter(function (f) { return !old[f.id + "|" + f.better]; });
}

// ---------- Turnos para medir ----------
// Primero lo que no puede esperar (carteras, tokens de Agus y avisados de las últimas 48 horas). Lo demás se reparte entre
// los tokens nuevos, los que tienen movimiento y los que se quedaron sin operaciones; en cada grupo va primero el que
// hace más que no se mide, así ninguno queda congelado.
const DEAD_EVERY = 15 * 60000;
function isDead(m) { return !!m && m.buys1h != null && !(m.buys1h > 0) && !(m.sells1h > 0); }

function pickTurns(o) {
  const feed = o.feed, turns = o.turns || {}, used = {}, out = [];
  const take = function (list, n) {
    let c = 0;
    for (const k of list) { if (c >= n || out.length >= o.max) break; if (used[k]) continue; used[k] = true; out.push(k); c++; }
    return c;
  };
  const last = function (k) { return turns[k] || (feed[k] && feed[k].updated) || 0; };
  const byWait = function (a, b) { return last(a) - last(b); };
  const urgent = function (k) { const a = feed[k] && feed[k].alert; return !!a && o.nowMs - a.at < EXIT_WINDOW; };
  take(o.must, o.max);
  take(o.keep.filter(urgent), o.max);
  const free = function (k) { return !used[k]; };
  const fresh = o.fresh.filter(free).sort(byWait);
  const rest = o.keep.filter(free);
  const live = rest.filter(function (k) { return !isDead(feed[k].m); }).sort(byWait);
  const dead = rest.filter(function (k) { return isDead(feed[k].m) && o.nowMs - last(k) >= DEAD_EVERY - 30000; }).sort(byWait);
  const room = o.max - out.length;
  take(dead, Math.floor(room * 0.1));
  take(fresh, Math.floor(room * 0.45));
  take(live, o.max);
  take(fresh, o.max);
  take(dead, o.max);
  return out;
}

// Cuándo se midió por última vez cada token (se olvida a las 12 horas).
function nextTurns(turns, measured, nowMs) {
  const out = {};
  Object.keys(turns || {}).forEach(function (k) { if (nowMs - turns[k] < 12 * 3600000) out[k] = turns[k]; });
  measured.forEach(function (k) { out[k] = nowMs; });
  return out;
}

module.exports = { pickTurns: pickTurns, nextTurns: nextTurns, isDead: isDead, markFakes: markFakes, exitCheck: exitCheck, exitMessage: exitMessage, DEFAULT_GHOSTS: DEFAULT_GHOSTS, ghostCfg: ghostCfg, ghostsStep: ghostsStep, ghostsWanted: ghostsWanted, ghostsView: ghostsView, features: features, isFake: isFake, learn: learn, learnNews: learnNews, EXIT_WINDOW: EXIT_WINDOW };
