// La revisión de cada minuto del Radar de tokens:
//   1. Busca tokens que se graduaron de pump.fun y se están moviendo (GeckoTerminal, DexScreener, pump.fun).
//   2. Mide su mercado (DexScreener + GeckoTerminal) y, a los que vale la pena, les pide el informe a RugCheck.
//   3. Si un token pasa TODOS los controles por primera vez, le avisa a Agus por Telegram.
//   4. Sigue cómo les va a los avisados (máximo, a 1, 6 y 24 horas) para saber si los controles sirven.
//   5. Mueve la cartera de prueba de Claude.

const store = require("./_store");
const src = require("./_src");
const viejos = require("./_viejos");
const fomo = require("./_fomo");
const real = require("./_real");
const chk = require("./_checks");
const demo = require("./_demo");
const tg = require("./_tg");
const extra = require("./_extra");
const GHOSTS = "tok:ghosts", LEARN = "tok:learn", TURNS = "tok:turns";
const mineMod = require("./_mine");

const FEED = "tok:feed", ALERTS = "tok:alerts", SETTINGS = "tok:settings", SCAN = "tok:scan", OUTBOX = "tok:outbox";
const SOL = "So11111111111111111111111111111111111111112";
const FEED_MAX = 160;
const RUG_PER_SCAN = 4;
const RUG_REFRESH = 20 * 60000;     // un informe de RugCheck vale 20 minutos para decidir un aviso
const TRACK_DAYS = 7;
// envio: qué manda el bot por su cuenta. "operaciones" (pedido de Agus del 21/12) = solo lo que hace la cartera de
// Claude; "todo" y "nada" se eligen con /avisos si y /avisos no.
const DEFAULT_SETTINGS = { envio: "operaciones", alerts: true, muteUntil: 0, th: {} };

const esc = tg.esc;

async function settings() { return Object.assign({}, DEFAULT_SETTINGS, (store.enabled() && await store.getJSON(SETTINGS).catch(function () { return null; })) || {}); }

function quoteOf(m) { return m ? { price: m.price, liqMain: m.liqMain, liq: m.liq, mcap: m.mcap, symbol: m.symbol, name: m.name, image: m.image, change: m.change } : null; }

// ---------- Análisis de un token (bot y buscador de la página) ----------
async function analyze(mint, nowMs) {
  nowMs = nowMs || Date.now();
  const S = await settings().catch(function () { return DEFAULT_SETTINGS; });
  const res = await Promise.allSettled([src.dsTokens([mint]), src.gtTokenPools(mint), src.rugReport(mint), stBudget(1).then(function (ok) { return ok ? src.stRisk(mint, ST_KEY()) : null; })]);
  let twins = null;
  const bundle = res[3].status === "fulfilled" ? res[3].value : null;
  const bundleErr = res[3].status === "rejected" ? String(res[3].reason && res[3].reason.message || res[3].reason) : (ST_KEY() ? null : "falta SOLANATRACKER_KEY");
  const ds = res[0].status === "fulfilled" ? (res[0].value[mint] || []) : [];
  const gts = res[1].status === "fulfilled" ? res[1].value : [];
  const gt = gts.filter(function (p) { return p.mint === mint; }).sort(function (a, b) { return (a.dex === "pumpswap" ? -1 : 0) - (b.dex === "pumpswap" ? -1 : 0) || (b.liq || 0) - (a.liq || 0); })[0] || null;
  const rug = res[2].status === "fulfilled" ? res[2].value : null;
  if (!ds.length && !gt && !rug) return { mint: mint, found: false, errors: res.filter(function (r) { return r.status === "rejected"; }).map(function (r) { return String(r.reason && r.reason.message || r.reason); }) };
  const m = chk.market(mint, ds, gt);
  if (!m.symbol && rug) { m.symbol = rug.symbol; m.name = rug.name; }
  if (!m.image) m.image = (gt && gt.image) || (rug && rug.image) || null;
  if (m.symbol) { try { twins = await src.dsSearchSymbol(m.symbol); } catch (e) { twins = null; } }
  const ev = chk.evaluate(m, rug, nowMs, S.th, twins, bundle);
  // Si el token ya está en la lista de la página, se guarda lo encontrado para que la tarjeta diga lo mismo que el detalle.
  if (twins && store.enabled()) {
    try {
      const f = store.parse(await store.cmd(["HGET", FEED, mint]));
      if (f) { f.twins = twins.slice(0, 12); f.twinsAt = nowMs; if (rug) f.rug = slimRug(rug); if (bundle) f.bundle = slimBundle(bundle); const e2 = chk.evaluate(f.m || m, f.rug || null, nowMs, Object.assign({}, chk.DEFAULTS, S.th || {}), twins, f.bundle || null); f.ev = { passed: e2.passed, total: e2.total, status: e2.status, missing: e2.missing, unknown: e2.unknown, checks: e2.checks }; await store.cmd(["HSET", FEED, mint, JSON.stringify(f)]); }
    } catch (e) { /* lo corrige la próxima revisión */ }
  }
  return { mint: mint, found: true, market: m, rug: rug ? slimRug(rug) : null, bundle: bundle ? slimBundle(bundle) : null, bundleKeys: bundle ? bundle.keys : null, bundleErr: bundleErr, eval: ev, twins: twins ? twins.slice(0, 8) : null, at: nowMs };
}

const PX = "tok:px:";
// Velas armadas con los precios de cada minuto que guarda el escaneo. tf: 1h (velas de 1 minuto), 6h (5), 24h (15) o
// 7d (60). Si hay poca historia (token recién graduado) se usan velas más finas, así el gráfico siempre tiene detalle.
const PX_TF = { "1h": [60000, 60], "6h": [300000, 72], "24h": [900000, 96], "7d": [3600000, 168] };
const PX_STEPS = [3600000, 900000, 300000, 60000];
async function pxCandles(mint, tf, nowMs) {
  let cfg = PX_TF[tf];
  if (!cfg || !store.enabled()) return null;
  const raw = (await store.cmd(["LRANGE", PX + mint, "0", "-1"]).catch(function () { return null; })) || [];
  const pts = raw.map(function (s) { const a = String(s).split(","); return [+a[0], +a[1]]; }).filter(function (p) { return p[1] > 0; });
  if (!pts.length) return [];
  const range = cfg[0] * cfg[1], span = Math.min(range, nowMs - pts[0][0]);
  const step = PX_STEPS.find(function (s) { return s <= cfg[0] && span / s >= 24; }) || 60000;
  cfg = [step, Math.round(range / step)];
  const from = Math.floor(nowMs / cfg[0]) * cfg[0] - (cfg[1] - 1) * cfg[0];
  const buckets = [];
  let prevClose = null, cur = null;
  pts.forEach(function (p) {
    const b = Math.floor(p[0] / cfg[0]) * cfg[0];
    if (b < from) { prevClose = p[1]; return; }
    if (p[0] > nowMs + 60000) return;
    if (!cur || cur[0] !== b) {
      if (cur) { buckets.push(cur); prevClose = cur[4]; }
      const o = prevClose != null ? prevClose : p[1];
      cur = [b, o, Math.max(o, p[1]), Math.min(o, p[1]), p[1], null];
    } else { cur[2] = Math.max(cur[2], p[1]); cur[3] = Math.min(cur[3], p[1]); cur[4] = p[1]; }
  });
  if (cur) buckets.push(cur);
  return buckets;
}

// Historia para probar estrategias: a las 12 horas de cada aviso real se copian sus precios por minuto, desde una hora
// antes del aviso, a tok:hist:<mint> (120 días). Así no se pierden cuando vence tok:px. Son pocos por revisión.
const HIST = "tok:hist:", HIST_AFTER = 12 * 3600000, HIST_KEEP = 120 * 86400000;
async function saveHist(alerts, nowMs) {
  const due = Object.keys(alerts).filter(function (k) {
    const a = alerts[k], age = nowMs - a.at;
    return age >= HIST_AFTER && age < 24 * 3600000 && !extra.isFake(a);
  });
  if (!due.length) return 0;
  const have = await store.pipeline(due.map(function (k) { return ["EXISTS", HIST + k]; }));
  let n = 0;
  for (const k of due.filter(function (_, i) { return !+have[i]; }).slice(0, 3)) {
    const a = alerts[k], raw = (await store.cmd(["LRANGE", PX + k, "0", "-1"])) || [];
    const pts = raw.map(function (s) { const z = String(s).split(","); return [+z[0], +z[1]]; })
      .filter(function (p) { return p[1] > 0 && p[0] >= a.at - 3600000 && p[0] <= a.at + HIST_AFTER; });
    if (!pts.length) continue;
    await store.setJSON(HIST + k, { mint: k, symbol: a.symbol, at: a.at, price: a.price, liq: a.feat && a.feat.liq, points: pts }, HIST_KEEP);
    n++;
  }
  return n;
}
async function hist(mint) { return store.enabled() ? store.getJSON(HIST + mint) : null; }

function slimBundle(b) { return b ? { at: b.at, held: b.held, snipers: b.snipers, bundlers: b.bundlers, fresh: b.fresh, insiders: b.insiders, devPct: b.devPct, score: b.score } : null; }

// Solana Tracker: clave y tope diario de consultas (el plan gratis trae 2.500 por mes).
function ST_KEY() { return process.env.SOLANATRACKER_KEY || ""; }
async function stBudget(n) {
  if (!ST_KEY()) return false;
  if (!store.enabled()) return true;
  const k = "tok:stq:" + demo.arDate(Date.now());
  const used = await store.cmd(["INCRBY", k, n]).catch(function () { return 0; });
  if (used === n) await store.cmd(["PEXPIRE", k, 2 * 86400000]).catch(function () {});
  return used <= (+process.env.SOLANATRACKER_DAILY || 75);
}

function slimRug(r) {
  return { at: r.at, mintAuthority: !!r.mintAuthority, freezeAuthority: !!r.freezeAuthority, top1: r.top1, top10: r.top10, creatorPct: r.creatorPct,
    image: r.image || null, networks: r.networks, networkPct: r.networkPct, networkMax: r.networkMax, creatorLaunches: r.creatorLaunches, transferFeePct: r.transferFeePct, launchpad: r.launchpad,
    insidersDetected: r.insidersDetected, insiderHolders: r.insiderHolders, totalHolders: r.totalHolders, score: r.score, rugged: r.rugged, holdersKnown: r.holdersKnown,
    risks: (r.risks || []).slice(0, 12), name: r.name, symbol: r.symbol };
}

// ---------- Mensajes ----------
function checksHtml(ev, onlyFails) {
  return ev.checks.filter(function (c) { return !onlyFails || c.ok !== true; }).map(function (c) {
    return (c.ok === true ? "✅ " : c.ok === false ? (c.info ? "▫️ " : "❌ ") : "❔ ") + esc(c.label) + ": " + esc(c.detail);
  }).join("\n");
}

function headline(m, nowMs) {
  const parts = [];
  parts.push("Precio " + demo.px(m.price) + " · capitalización " + chk.usdK(m.mcap) + " · liquidez " + chk.usdK(m.liq));
  const b = [];
  if (m.gradAt) b.push("se graduó hace " + chk.ago(m.gradAt, nowMs));
  if (m.buyers1h != null) b.push(m.buyers1h + " compradores distintos en la última hora");
  else if (m.buys1h != null) b.push(m.buys1h + " compras en la última hora");
  if (m.change.h1 != null) b.push(demo.pctS(m.change.h1) + " en 1 hora");
  if (b.length) parts.push(b.join(" · ").replace(/^./, function (c) { return c.toUpperCase(); }));
  return parts.join("\n");
}

function alertMessage(rec, nowMs, site) {
  const m = rec.m;
  const html = [
    "<b>$" + esc(m.symbol || "?") + "</b>" + (m.name ? " · " + esc(m.name) : ""),
    esc(headline(m, nowMs)),
    checksHtml(rec.ev),
    "⚠️ Pasar los controles descarta las trampas más comunes, no hace que sea seguro: la mayoría de estos tokens termina cayendo fuerte. Usá solo plata que puedas perder entera y vendé una parte si sube.",
    "<code>" + esc(rec.mint) + "</code>"
  ].join("\n\n");
  const buttons = [[{ text: "Abrir en Fomo", url: "https://fomo.family/coin?address=" + rec.mint + "&chainId=1399811149" }], [
    { text: "DexScreener", url: "https://dexscreener.com/solana/" + rec.mint },
    { text: "pump.fun", url: "https://pump.fun/coin/" + rec.mint },
    { text: "RugCheck", url: "https://rugcheck.xyz/tokens/" + rec.mint }
  ]];
  if (site) buttons.push([{ text: "Ver en la página", url: site + "#t=" + rec.mint }]);
  return { title: null, html: html, buttons: buttons };
}

function analysisMessage(a, nowMs) {
  if (!a.found) return "No encontré ese token en DexScreener, GeckoTerminal ni RugCheck. Revisá la dirección (la de Solana, la que termina en «pump» si viene de pump.fun).";
  const m = a.market, ev = a.eval;
  const verdict = ev.status === "pasa" ? "✅ <b>Pasa todos los controles</b> (" + ev.passed + " de " + ev.total + ")." :
    ev.status === "pendiente" ? "❔ <b>Le faltan datos</b> para decidir (" + ev.passed + " de " + ev.total + " confirmados)." :
    "❌ <b>No pasa</b>: cumple " + ev.passed + " de " + ev.total + ".";
  return [
    "<b>$" + esc(m.symbol || "?") + "</b>" + (m.name ? " · " + esc(m.name) : ""),
    esc(headline(m, nowMs)),
    verdict,
    checksHtml(ev),
    ev.status === "pasa" ? "Ojo: pasar los controles no lo hace seguro. La mayoría de estos tokens termina cayendo." : "",
    "<code>" + esc(a.mint) + "</code>\n" + demo.linksHtml(a.mint)
  ].filter(Boolean).join("\n\n");
}

// ---------- Envío con reintentos ----------
async function deliver(items, cfg, muted, off) {
  if (off) { if (store.enabled()) await store.cmd(["DEL", OUTBOX]).catch(function () {}); return { sent: 0, pending: 0, off: true }; }
  // items: [{ kind, title, html, buttons, at }]
  let queue = [];
  if (store.enabled()) {
    try {
      const r = await store.pipeline([["LRANGE", OUTBOX, 0, -1], ["DEL", OUTBOX]]);
      queue = (r[0] || []).map(store.parse).filter(Boolean);
    } catch (e) { queue = []; }
  }
  queue = queue.concat(items.map(function (x) { return Object.assign({ tries: 0, at: Date.now() }, x); }));
  const keep = [];
  let sent = 0;
  for (const it of queue) {
    if (muted || !cfg.token || !cfg.chat) { keep.push(it); continue; }
    try {
      const late = Date.now() - it.at > 15 * 60000 ? "\n\n<i>Aviso demorado: es de las " + new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(it.at)) + ".</i>" : "";
      await tg.notify(cfg.token, cfg.chat, it.kind, it.title, it.html + late, it.buttons);
      sent++;
    } catch (e) { it.tries = (it.tries || 0) + 1; if (it.tries < 20) keep.push(it); }
  }
  if (keep.length && store.enabled()) await store.cmd(["RPUSH", OUTBOX].concat(keep.slice(-60).map(function (x) { return JSON.stringify(x); }))).catch(function () {});
  return { sent: sent, pending: keep.length };
}

async function loadJson(site, path, nowMs) {
  if (!site) return null;
  try { return await src.getJson(site.replace(/\/$/, "") + "/" + path + "?t=" + Math.floor(nowMs / 60000), 5000); } catch (e) { return null; }
}

// ---------- Revisión ----------
async function scan(opts) {
  const nowMs = opts.nowMs || Date.now(), site = opts.site || null, errors = [];
  const t0 = Date.now();
  const S = await settings();
  const th = Object.assign({}, chk.DEFAULTS, S.th || {});
  const minute = Math.floor(nowMs / 60000);

  // Memoria
  let feed = {}, alerts = {}, st = null, inbox = [], ghosts = {}, learned = null, mine = {}, levels = {}, turns = {};
  if (store.enabled()) {
    const r = await store.pipeline([["HGETALL", FEED], ["HGETALL", ALERTS], ["GET", demo.KEY], ["LRANGE", demo.INBOX, 0, -1], ["DEL", demo.INBOX], ["GET", GHOSTS], ["GET", LEARN], ["HGETALL", mineMod.MINE], ["HGETALL", mineMod.LEVELS], ["GET", TURNS]]);
    ghosts = store.parse(r[5]) || {}; learned = store.parse(r[6]); turns = store.parse(r[9]) || {};
    const pr = function (a) { const o = {}; for (let i = 0; a && i + 1 < a.length; i += 2) { const v = store.parse(a[i + 1]); if (v) o[a[i]] = v; } return o; };
    mine = pr(r[7]); levels = pr(r[8]);
    const pairs = function (a) { const o = {}; for (let i = 0; a && i + 1 < a.length; i += 2) { const v = store.parse(a[i + 1]); if (v) o[a[i]] = v; } return o; };
    feed = pairs(r[0]); alerts = pairs(r[1]); st = store.parse(r[2]); inbox = (r[3] || []).map(store.parse).filter(Boolean);
  }

  // 1) Descubrir
  const disc = await Promise.allSettled([
    src.gtCandidates(),
    minute % 3 === 0 ? src.dsDiscovery() : Promise.resolve([]),
    minute % 2 === 0 ? src.pumpGraduated() : Promise.resolve([])
  ]);
  const gtMap = {};
  const cand = {};
  if (disc[0].status === "fulfilled") {
    disc[0].value.errors.forEach(function (e) { errors.push("GeckoTerminal: " + e); });
    disc[0].value.pools.forEach(function (p) {
      if (p.dex !== "pumpswap") return;
      if (p.createdAt && nowMs - p.createdAt > th.maxAgeH * 3600000) return;
      if (!gtMap[p.mint] || (p.liq || 0) > (gtMap[p.mint].liq || 0)) gtMap[p.mint] = p;
      cand[p.mint] = true;
    });
  } else errors.push("GeckoTerminal: " + String(disc[0].reason && disc[0].reason.message || disc[0].reason));
  if (disc[1].status === "fulfilled") disc[1].value.forEach(function (mint) { if (chk.isPumpMint(mint)) cand[mint] = true; });
  else errors.push("DexScreener (perfiles): " + String(disc[1].reason && disc[1].reason.message || disc[1].reason));
  const pumpInfo = {};
  if (disc[2].status === "fulfilled") disc[2].value.forEach(function (c) { cand[c.mint] = true; pumpInfo[c.mint] = c; });
  // pump.fun suele bloquear servidores: no se cuenta como error.

  // 2) Universo a medir: lo nuevo + lo que ya seguíamos y sigue vigente + lo que necesita la cartera
  const orders = (await loadJson(site, "demo/orders.json", nowMs)) || {};
  const strategy = (await loadJson(site, "demo/estrategia.json", nowMs)) || {};
  const orderList = Array.isArray(orders.orders) ? orders.orders : [];
  const ghostList = extra.ghostCfg(await loadJson(site, "demo/comparar.json", nowMs));
  const keepFeed = Object.keys(feed).filter(function (k) {
    const f = feed[k];
    if (f.alert) return nowMs - f.alert.at < TRACK_DAYS * 86400000;
    return nowMs - (f.gradAt || f.firstSeen) < th.maxAgeH * 3600000 && nowMs - (f.lastActive || f.firstSeen) < 6 * 3600000;
  });
  const mineMints = Object.keys(mine).map(function (k) { return mine[k].mint; }).concat(Object.keys(levels).map(function (k) { return levels[k].mint; }));
  const needDemo = mineMints.concat(demo.wanted(st, orderList), extra.ghostsWanted(ghosts));
  const newOnes = Object.keys(cand).filter(function (k) { return !feed[k]; });
  // Entran 119 por minuto (cuatro pedidos a DexScreener, con SOL). Si no alcanzan para todos, se miden por turnos.
  const universe = extra.pickTurns({ must: needDemo, fresh: newOnes, keep: keepFeed, feed: feed, turns: turns, nowMs: nowMs, max: 119 });
  turns = extra.nextTurns(turns, universe, nowMs);
  universe.push(SOL);
  const ds = await src.dsTokens(universe).catch(function (e) { errors.push("DexScreener: " + e.message); return {}; });
  if (!Object.keys(ds).length && universe.length > 1) errors.push("DexScreener no devolvió datos");
  let solPx = null;
  (ds[SOL] || []).forEach(function (p) { if (p.mint === SOL && p.price && (p.quoteSymbol === "USDC" || p.quoteSymbol === "USDT") && (p.liq || 0) > 100000) solPx = solPx || p.price; });

  // 3) Mercado y controles
  const markets = {};
  universe.forEach(function (mint) {
    if (mint === SOL) return;
    if (!ds[mint] && !gtMap[mint]) return;
    const m = chk.market(mint, ds[mint] || [], gtMap[mint] || null);
    if (!m.symbol && pumpInfo[mint]) { m.symbol = pumpInfo[mint].symbol; m.name = pumpInfo[mint].name; m.image = m.image || pumpInfo[mint].image; }
    markets[mint] = m;
  });

  // Precio de cada minuto de los tokens que se miden, para dibujar los gráficos sin esperar a GeckoTerminal
  // (que comparte su tope de pedidos con este escaneo). Se guarda el último día: tok:px:<mint> = ["ms,precio", ...].
  if (store.enabled()) {
    const pxOps = [], tMin = Math.floor(nowMs / 60000) * 60000;
    Object.keys(markets).forEach(function (k) {
      const p = markets[k].price;
      if (!(p > 0)) return;
      const key = PX + k;
      pxOps.push(["RPUSH", key, tMin + "," + p], ["LTRIM", key, "-1500", "-1"], ["PEXPIRE", key, String(2 * 86400000)]);
    });
    if (pxOps.length) await store.pipeline(pxOps).catch(function (e) { errors.push("Precios por minuto: " + String(e && e.message || e)); });
  }

  // ¿A quiénes vale la pena pedirles RugCheck? A los graduados que ya cumplen lo de mercado.
  const marketOk = function (m) {
    const ev = chk.evaluate(m, null, nowMs, th);
    return ev.checks.every(function (c) { return c.info || c.ok !== false || ["mint", "freeze", "top10", "top1", "creador", "insiders", "alertas"].indexOf(c.id) >= 0; });
  };
  const rugWant = Object.keys(markets).filter(function (mint) {
    const f = feed[mint];
    if (f && f.alert) return false;
    if (f && f.rug && nowMs - f.rug.at < RUG_REFRESH) return false;
    return marketOk(markets[mint]);
  }).sort(function (a, b) { return (markets[b].buyers1h || markets[b].buys1h || 0) - (markets[a].buyers1h || markets[a].buys1h || 0); }).slice(0, RUG_PER_SCAN);
  // Y a los avisados de las últimas 48 horas y a los tokens de Agus, cada media hora, para las señales de salida.
  const owned = {}; Object.keys(mine).forEach(function (k) { owned[mine[k].mint] = true; });
  Object.keys(markets).filter(function (mint) {
    const f = feed[mint];
    if (owned[mint] && rugWant.indexOf(mint) < 0) return !f || !f.rug || nowMs - f.rug.at > 30 * 60000;
    return f && f.alert && nowMs - f.alert.at < extra.EXIT_WINDOW && (!f.rug || nowMs - f.rug.at > 30 * 60000);
  }).sort(function (a, b) { return ((feed[a].rug && feed[a].rug.at) || 0) - ((feed[b].rug && feed[b].rug.at) || 0); }).slice(0, 2).forEach(function (k) { rugWant.push(k); });
  const rugs = {}, bundles = {};
  const rr = await Promise.allSettled(rugWant.map(function (mint) { return src.rugReport(mint); }));
  rr.forEach(function (r, i) { if (r.status === "fulfilled" && r.value) rugs[rugWant[i]] = r.value; else errors.push("RugCheck " + rugWant[i].slice(0, 6) + ": " + String(r.reason && r.reason.message || r.reason)); });

  // Copias: tokens con la misma sigla entre los que se miden, más una búsqueda en DexScreener para los que están por pasar.
  const twinIdx = {};
  const addTwin = function (mint, sym, mcap, born) { const k = src.symKey(sym); if (!k) return; (twinIdx[k] = twinIdx[k] || {})[mint] = { mint: mint, symbol: sym, mcap: mcap, createdAt: born }; };
  Object.keys(feed).forEach(function (k) { const f = feed[k]; if (f.m) addTwin(k, f.symbol, f.m.mcap, f.m.bornAt); });
  Object.keys(markets).forEach(function (k) { const m = markets[k]; addTwin(k, m.symbol, m.mcap, m.bornAt); });
  const searchWant = Object.keys(markets).filter(function (mint) {
    const f = feed[mint], m = markets[mint];
    if (!m.symbol) return false;
    // Avisados de las últimas 48 horas: se vuelve a buscar cada 2 horas (pueden aparecer copias o el original).
    if (f && f.alert) return nowMs - f.alert.at < extra.EXIT_WINDOW && (!f.twinsAt || nowMs - f.twinsAt > 2 * 3600000);
    if (f && f.twinsAt && nowMs - f.twinsAt < 6 * 3600000) return false;
    return !!((f && f.rug) || rugs[mint]) && marketOk(m);
  }).sort(function (a, b) { return ((feed[a] && feed[a].twinsAt) || 0) - ((feed[b] && feed[b].twinsAt) || 0); }).slice(0, 3);
  const searched = {};
  (await Promise.allSettled(searchWant.map(function (mint) { return src.dsSearchSymbol(markets[mint].symbol); }))).forEach(function (r, i) {
    if (r.status === "fulfilled") searched[searchWant[i]] = r.value.slice(0, 12);
  });
  const twinsOf = function (mint, f) {
    const m = markets[mint], list = {};
    const k = src.symKey(m.symbol);
    Object.keys((k && twinIdx[k]) || {}).forEach(function (x) { list[x] = twinIdx[k][x]; });
    (searched[mint] || (f && f.twins) || []).forEach(function (t) { if (!list[t.mint] || (t.createdAt && (!list[t.mint].createdAt || t.createdAt < list[t.mint].createdAt))) list[t.mint] = t; });
    return Object.keys(list).map(function (x) { return list[x]; });
  };

  // Francotiradores y compras en bloque (Solana Tracker): solo para los que, con todo lo demás, estarían por pasar.
  if (ST_KEY()) {
    const stWant = Object.keys(markets).filter(function (mint) {
      const f = feed[mint], m = markets[mint];
      if (!m.graduated || (f && f.alert)) return false;
      // Solo los que entran en los topes del aviso: los demás nunca se avisarían y gastaban el cupo diario.
      if (m.mcap == null || m.mcap < th.minMcapAlert || m.mcap > th.maxMcapAlert || !m.gradAt || nowMs - m.gradAt > th.maxAgeAlertH * 3600000) return false;
      // Dato reciente: no se repite. Si ya falló este control (los grupos tienen mucho), se vuelve a mirar recién a las 3 horas.
      if (f && f.bundle && nowMs - f.bundle.at < (f.bundle.held >= th.maxBundleHeld ? 3 * 3600000 : 30 * 60000)) return false;
      const rug = rugs[mint] ? slimRug(rugs[mint]) : (f && f.rug && nowMs - f.rug.at < RUG_REFRESH * 2 ? f.rug : null);
      if (!rug) return false;
      const ev0 = chk.evaluate(m, rug, nowMs, th, twinsOf(mint, Object.assign({}, f, searched[mint] ? { twins: searched[mint] } : {})), null);
      return ev0.status === "pasa";
    }).slice(0, 2);
    for (const mint of stWant) {
      if (!(await stBudget(1))) { errors.push("Solana Tracker: se llegó al tope diario de consultas"); break; }
      try { const b = await src.stRisk(mint, ST_KEY()); if (b) bundles[mint] = b; } catch (err) { errors.push("Solana Tracker: " + String(err && err.message || err)); }
    }
  }

  const changed = {}, newPass = [], alertItems = [], exitItems = [], exitNow = {};
  Object.keys(markets).forEach(function (mint) {
    const m = markets[mint];
    const f = feed[mint] || { mint: mint, firstSeen: nowMs };
    if (rugs[mint]) f.rug = slimRug(rugs[mint]);
    if (searched[mint]) { f.twins = searched[mint]; f.twinsAt = nowMs; }
    if (bundles[mint]) f.bundle = slimBundle(bundles[mint]);
    const twins = twinsOf(mint, f);
    if (!m.graduated && !f.alert && !owned[mint] && !(st && st.positions.some(function (p) { return p.mint === mint; }))) { if (feed[mint]) { f.m = m; changed[mint] = f; } return; }
    f.symbol = m.symbol || f.symbol; f.name = m.name || f.name; f.gradAt = m.gradAt || f.gradAt;
    // Foto: DexScreener (si pagó el perfil), GeckoTerminal o la que el token tiene registrada (informe de RugCheck).
    f.image = m.image || (gtMap[mint] && gtMap[mint].image) || (pumpInfo[mint] && pumpInfo[mint].image) || (f.rug && f.rug.image) || f.image || null;
    if (!m.image && f.image) m.image = f.image;
    f.m = m; f.updated = nowMs;
    // Historia corta de precio para el minigráfico de la página: un punto cada 5 minutos, las últimas 4 horas.
    if (m.price > 0) {
      f.hist = f.hist || [];
      const last = f.hist[f.hist.length - 1];
      if (!last || nowMs - last[0] >= 5 * 60000 - 20000) f.hist.push([nowMs, +m.price.toPrecision(5)]);
      else f.hist[f.hist.length - 1] = [last[0], +m.price.toPrecision(5)];
      if (f.hist.length > 48) f.hist = f.hist.slice(-48);
    }
    if ((m.buyers1h || m.buys1h || 0) > 0) f.lastActive = nowMs;
    // Para avisar, el informe de RugCheck tiene que ser reciente.
    const rugFresh = f.rug && nowMs - f.rug.at < RUG_REFRESH * 2 ? f.rug : null;
    const bundleFresh = f.bundle && nowMs - f.bundle.at < 60 * 60000 ? f.bundle : null;
    const ev = chk.evaluate(m, rugFresh, nowMs, th, twins, bundleFresh);
    if (ST_KEY() && !bundleFresh && ev.status === "pasa") ev.status = "pendiente"; // esperar el dato antes de avisar
    const evShow = chk.evaluate(m, f.rug || null, nowMs, th, twins, f.bundle || null);
    f.ev = { passed: evShow.passed, total: evShow.total, status: evShow.status, missing: evShow.missing, unknown: evShow.unknown, checks: evShow.checks };
    // Topes para avisar: de nicho (capitalización chica) y recién graduado.
    f.skip = null;
    if (ev.status === "pasa" && !f.alert) {
      if (m.mcap != null && m.mcap > th.maxMcapAlert) f.skip = "capitalización de más de " + chk.usdK(th.maxMcapAlert);
      else if (m.mcap == null || m.mcap < th.minMcapAlert) f.skip = "capitalización de menos de " + chk.usdK(th.minMcapAlert);
      else if (!m.gradAt || nowMs - m.gradAt > th.maxAgeAlertH * 3600000) f.skip = "se graduó hace más de " + th.maxAgeAlertH + " horas";
    }
    if (ev.status === "pasa" && !f.alert && !f.skip) {
      f.alert = { at: nowMs, price: m.price, mcap: m.mcap, liq: m.liq, maxLiq: m.liq, buyers: m.buyers1h, creatorPct: rugFresh.creatorPct, top10: rugFresh.top10, feat: extra.features(m, rugFresh, nowMs) };
      newPass.push(mint);
      alertItems.push(Object.assign({ kind: "aviso", at: nowMs }, alertMessage(f, nowMs, site)));
    }
    if (f.alert && m.price && f.alert.price) {
      const x = m.price / f.alert.price, age = nowMs - f.alert.at;
      f.track = f.track || {};
      f.track.lastX = x; f.track.lastAt = nowMs;
      if (!f.track.peakX || x > f.track.peakX) f.track.peakX = x;
      if (!f.track.lowX || x < f.track.lowX) f.track.lowX = x;
      if (age >= 3600000 && f.track.h1 == null) f.track.h1 = x;
      if (age >= 6 * 3600000 && f.track.h6 == null) f.track.h6 = x;
      if (age >= 24 * 3600000 && f.track.h24 == null) f.track.h24 = x;
      const ex = extra.exitCheck(f, m, th, nowMs);
      if (ex.length) { exitItems.push(Object.assign({ at: nowMs }, extra.exitMessage(f, ex, nowMs, site))); exitNow[mint] = ex.map(function (x) { return x.text; }).join(" "); }
      alerts[mint] = { mint: mint, symbol: f.symbol, name: f.name, image: f.image, at: f.alert.at, price: f.alert.price, mcap: f.alert.mcap, track: f.track, feat: f.alert.feat || null, exits: f.exits || null };
    }
    changed[mint] = f;
  });

  // 4) Cartera
  const quotes = {};
  Object.keys(markets).forEach(function (k) { quotes[k] = quoteOf(markets[k]); });
  const allFeed = Object.assign({}, feed, changed);
  // Objetivos de venta alcanzados, en todas las carteras: se cobran solo si Jupiter pagaba eso. Sin respuesta, esperan al otro minuto.
  let asks = demo.toConfirm(st, quotes);
  ghostList.forEach(function (g) { asks = asks.concat(demo.toConfirm(ghosts[g.id], quotes)); });
  const confirm = await real.confirm(asks).catch(function (e) { errors.push("Confirmar objetivos: " + String(e && e.message || e)); return {}; });
  Object.keys(confirm).forEach(function (k) { confirm[k].forEach(function (c) { if (c.error) errors.push("Confirmar objetivos: " + c.error); }); });
  const d = demo.step(st, { nowMs: nowMs, confirm: confirm, quotes: quotes, solPx: solPx, orders: orderList, strategy: strategy, feed: allFeed, newPass: newPass, inbox: inbox, exitNow: exitNow });
  const ghostsNew = extra.ghostsStep(ghosts, ghostList, { nowMs: nowMs, confirm: confirm, quotes: quotes, solPx: solPx, feed: allFeed, newPass: newPass, exitNow: exitNow });
  extra.markFakes(d.state, alerts);
  Object.keys(ghostsNew).forEach(function (k) { extra.markFakes(ghostsNew[k], alerts); });
  // Tokens de Agus y avisos de precio
  const mres = mineMod.step(mine, levels, markets, allFeed, th, nowMs);
  const mineItems = mres.notes.map(function (n) { return Object.assign({ at: nowMs }, n); });
  // Resumen de la noche (22 h de Argentina, una vez por día)
  let summaryItems = [];
  const arNow = new Date(nowMs - 3 * 3600000);
  if (S.resumen !== false && arNow.getUTCHours() === 22 && arNow.getUTCMinutes() < 10 && store.enabled() && await store.once("tok:resumen:" + demo.arDate(nowMs), 26 * 3600000)) {
    summaryItems = [Object.assign({ kind: "resumen", at: nowMs, title: null }, summary(nowMs, alerts, allFeed, d.state, ghostsNew, ghostList, mine))];
  }

  // Aprendizaje: cada media hora, con los avisos que ya tienen resultado a las 6 horas.
  let learnNew = null, learnItems = [];
  if (minute % 30 === 0 || !learned) {
    learnNew = extra.learn(Object.keys(alerts).map(function (k) { return alerts[k]; }));
    const news = learned ? extra.learnNews(learned, learnNew) : [];
    if (news.length) learnItems.push({ kind: "aprendizaje", at: nowMs, title: null, html: news.map(function (n) { return "• " + esc(n.text); }).join("\n\n") + "\n\nLo tomo en cuenta para la cartera de Claude. Si querés que también cambie los controles de los avisos, decímelo o usá /controles. Todo lo que aprendió: /aprendizaje." });
  }
  const demoItems = d.notes.map(function (n) { return { kind: "demo", title: n.title, html: n.html, at: nowMs }; });

  // 5) Avisos
  const cfg = tg.config();
  const muted = S.muteUntil && S.muteUntil > nowMs;
  const outAlerts = S.alerts === false ? [] : alertItems;
  const outExits = S.exits === false ? [] : exitItems;
  const del = await deliver(S.envio === "todo" ? outAlerts.concat(outExits, mineItems, demoItems, learnItems, summaryItems) : demoItems, cfg, muted, S.envio === "nada");

  if (store.enabled()) await saveHist(alerts, nowMs).catch(function (e) { errors.push("Historia de precios: " + String(e && e.message || e)); });

  // Tokens con historia que despiertan (solo se anotan)
  await viejos.step(disc[0].status === "fulfilled" ? disc[0].value.pools : [], nowMs).catch(function (e) { errors.push("Tokens con historia: " + String(e && e.message || e)); });

  // 6) Guardar
  const keepSet = {};
  Object.keys(allFeed).sort(function (a, b) {
    const fa = allFeed[a], fb = allFeed[b];
    return ((fb.alert ? 1 : 0) - (fa.alert ? 1 : 0)) || ((fb.updated || 0) - (fa.updated || 0));
  }).forEach(function (k, i) {
    const f = allFeed[k];
    const stale = f.alert ? nowMs - f.alert.at > TRACK_DAYS * 86400000 : nowMs - (f.gradAt || f.firstSeen) > th.maxAgeH * 3600000 || nowMs - (f.lastActive || f.firstSeen) > 6 * 3600000 || nowMs - (f.updated || f.firstSeen) > 12 * 3600000;
    if (!stale && i < FEED_MAX) keepSet[k] = true;
  });
  const drop = Object.keys(feed).filter(function (k) { return !keepSet[k]; });
  const dropAlerts = Object.keys(alerts).filter(function (k) { return nowMs - alerts[k].at > 45 * 86400000; });
  if (store.enabled()) {
    const cmds = [];
    Object.keys(changed).forEach(function (k) { if (keepSet[k]) cmds.push(["HSET", FEED, k, JSON.stringify(changed[k])]); });
    if (drop.length) cmds.push(["HDEL", FEED].concat(drop));
    Object.keys(alerts).forEach(function (k) { if (changed[k] && changed[k].alert) cmds.push(["HSET", ALERTS, k, JSON.stringify(alerts[k])]); });
    if (dropAlerts.length) cmds.push(["HDEL", ALERTS].concat(dropAlerts));
    cmds.push(["SET", demo.KEY, JSON.stringify(d.state)]);
    cmds.push(["SET", GHOSTS, JSON.stringify(ghostsNew)]);
    cmds.push(["SET", TURNS, JSON.stringify(turns)]);
    Object.keys(mine).forEach(function (k) { cmds.push(["HSET", mineMod.MINE, k, JSON.stringify(mine[k])]); });
    if (mres.delLevels.length) cmds.push(["HDEL", mineMod.LEVELS].concat(mres.delLevels));
    if (learnNew) cmds.push(["SET", LEARN, JSON.stringify(learnNew)]);
    const info = { at: nowMs, ms: Date.now() - t0, candidates: Object.keys(cand).length, measured: Object.keys(markets).length, rugchecks: rugWant.length, newPass: newPass.length, alertsSent: outAlerts.length, exitsSent: outExits.length, delivered: del, solPx: solPx, errors: Array.from(new Set(errors)).slice(0, 8) };
    cmds.push(["SET", SCAN, JSON.stringify(info)]);
    await store.pipeline(cmds);
    real.step(Object.assign({ claude: d.state }, ghostsNew), nowMs); // cuánto habría dado Jupiter; corre por detrás
    // Traders de Fomo en cada aviso (solo se anota). Va al final: si falla o tarda, la cartera ya quedó guardada.
    await fomo.step(newPass, nowMs).catch(function (e) { errors.push("Fomo: " + String(e && e.message || e)); });
  }
  return { ok: true, ms: Date.now() - t0, candidates: Object.keys(cand).length, measured: Object.keys(markets).length, rugchecks: rugWant.length, newPass: newPass.map(function (k) { return allFeed[k].symbol || k; }), demoNotes: d.notes.length, delivered: del, errors: Array.from(new Set(errors)) };
}

// ---------- Resumen del día ----------
function summary(nowMs, alerts, feed, st, ghosts, ghostList, mine) {
  const today = demo.arDate(nowMs), xs = function (x) { return x == null ? "—" : "x" + (Math.round(x * 100) / 100).toLocaleString("es-AR"); };
  const al = Object.keys(alerts).map(function (k) { return alerts[k]; }).filter(function (a) { return demo.arDate(a.at) === today && !extra.isFake(a); }).sort(function (a, b) { return a.at - b.at; });
  const parts = [];
  if (al.length) {
    const up = al.filter(function (a) { return a.track && a.track.lastX > 1; }).length;
    parts.push("<b>Avisos de hoy: " + al.length + "</b> (" + up + " arriba ahora)\n" + al.map(function (a) { const t = a.track || {}; return "• $" + esc(a.symbol || "?") + ": ahora " + xs(t.lastX) + ", máximo " + xs(t.peakX) + (a.exits && Object.keys(a.exits).length ? " · tuvo señal de salida" : ""); }).join("\n"));
  } else parts.push("<b>Hoy no hubo avisos.</b> Ningún token de nicho pasó todos los controles.");
  const mk = Object.keys(mine || {}).map(function (k) { return mine[k]; });
  if (mk.length) parts.push("<b>Tus tokens</b>\n" + mk.map(function (p) { return "• $" + esc(p.symbol || "?") + ": " + xs(p.lastX) + " de tu compra (tus " + demo.usd(p.usd) + " valen unos " + demo.usd(p.usd * (p.lastX || 1)) + "), máximo " + xs(p.peakX); }).join("\n"));
  const v = demo.view(st, null, nowMs);
  parts.push("<b>Cartera de Claude</b>: " + demo.usd(v.equity) + " (" + demo.pctS(v.today.pct) + " hoy, " + demo.pctS(v.totalPct) + " desde el inicio), " + v.positions.length + " posiciones abiertas." + (v.goal ? " Meta x" + v.goal.x + ": " + demo.usd(v.goal.target) + "; va " + (v.goal.ahead >= 0 ? "adelante" : "atrás") + " del camino por " + demo.usd(Math.abs(v.goal.ahead)) + "." : ""));
  const gv = extra.ghostsView(ghosts, ghostList, nowMs).concat([{ name: "Claude", clean: v.clean }]).sort(function (a, b) { return b.clean.pct - a.clean.pct; });
  parts.push("<b>Estrategias</b> (sin pools falsos): " + gv.map(function (g, i) { return (i + 1) + ". " + esc(g.name) + " " + demo.pctS(g.clean.pct); }).join(" · "));
  return { html: parts.join("\n\n") };
}

// ---------- Datos para la página ----------
// Una cartera en paralelo con sus operaciones: /api/data?ghost=<id>
async function ghostData(id, nowMs, ghostRaw) {
  const g = extra.ghostCfg(ghostRaw).find(function (x) { return x.id === id; });
  if (!g) return { ok: false, error: "Esa cartera ya no está en la comparación." };
  const st = store.enabled() ? ((await store.getJSON(GHOSTS)) || {})[id] : null;
  const v = demo.view(st || null, g, nowMs);
  return { ok: true, id: id, name: g.name || id, desc: g.desc || "", demo: v };
}
async function pageData(nowMs, strategy, ghostRaw) {
  nowMs = nowMs || Date.now();
  if (!store.enabled()) return { ok: false, error: "Falta conectar la base Upstash (variables KV_REST_API_URL y KV_REST_API_TOKEN)." };
  const r = await store.pipeline([["HGETALL", FEED], ["HGETALL", ALERTS], ["GET", demo.KEY], ["GET", SCAN], ["GET", SETTINGS], ["GET", GHOSTS], ["GET", LEARN]]);
  const pairs = function (a) { const o = []; for (let i = 0; a && i + 1 < a.length; i += 2) { const v = store.parse(a[i + 1]); if (v) o.push(v); } return o; };
  const feed = pairs(r[0]), alerts = pairs(r[1]);
  const S = Object.assign({}, DEFAULT_SETTINGS, store.parse(r[4]) || {});
  const rank = { pasa: 0, pendiente: 1, casi: 2, no: 3 };
  const tokens = feed.filter(function (f) { return f.m && f.ev && f.m.graduated; }).map(function (f) {
    return { mint: f.mint, symbol: f.symbol, name: f.name, image: f.image, gradAt: f.gradAt, firstSeen: f.firstSeen, updated: f.updated, m: f.m, ev: f.ev, rug: f.rug || null, alert: f.alert || null, track: f.track || null, skip: f.skip || null, exits: f.exits || null, hist: f.hist || null };
  }).sort(function (a, b) {
    return (rank[a.ev.status] - rank[b.ev.status]) || (b.ev.passed - a.ev.passed) || ((b.m.buyers1h || b.m.buys1h || 0) - (a.m.buyers1h || a.m.buys1h || 0));
  });
  const hist = alerts.sort(function (a, b) { return b.at - a.at; });
  // Las estadísticas no cuentan los pools armados a mano (precio falso); en el historial quedan marcados.
  hist.forEach(function (a) { if (extra.isFake(a)) a.fake = true; });
  const good = hist.filter(function (a) { return !a.fake; });
  const done = good.filter(function (a) { return a.track && a.track.h24 != null; });
  const stat = function (list, key) {
    const xs = list.map(function (a) { return a.track && a.track[key]; }).filter(function (x) { return x != null; });
    if (!xs.length) return null;
    const sorted = xs.slice().sort(function (a, b) { return a - b; });
    return { n: xs.length, up: xs.filter(function (x) { return x > 1; }).length, median: sorted[Math.floor(sorted.length / 2)], x2: xs.filter(function (x) { return x >= 2; }).length };
  };
  return {
    ok: true, now: nowMs, scan: store.parse(r[3]), settings: { alerts: S.alerts !== false && S.envio === "todo", muteUntil: S.muteUntil || 0, th: Object.assign({}, chk.DEFAULTS, S.th || {}) },
    tokens: tokens.slice(0, 80),
    alerts: hist.slice(0, 100),
    alertStats: { total: good.length, fake: hist.length - good.length, h1: stat(good, "h1"), h6: stat(good, "h6"), h24: stat(done, "h24"), peak: stat(good, "peakX") },
    demo: demo.view(store.parse(r[2]), strategy, nowMs),
    ghosts: extra.ghostsView(store.parse(r[5]) || {}, extra.ghostCfg(ghostRaw), nowMs),
    learn: store.parse(r[6]) || null,
    viejos: await viejos.view().catch(function () { return null; })
  };
}

// Hace cuánto se graduó un token que se viene siguiendo (ms), o null si no se sabe.
async function gradAge(mint, nowMs) {
  const f = store.enabled() ? store.parse(await store.cmd(["HGET", FEED, mint])) : null;
  return f && f.gradAt ? nowMs - f.gradAt : null;
}

module.exports = { gradAge: gradAge, ghostData: ghostData, hist: hist, saveHist: saveHist, pxCandles: pxCandles, summary: summary, LEARN: LEARN, GHOSTS: GHOSTS, scan: scan, analyze: analyze, analysisMessage: analysisMessage, pageData: pageData, settings: settings, deliver: deliver, SETTINGS: SETTINGS, SCAN: SCAN, FEED: FEED, ALERTS: ALERTS, _test: { alertMessage: alertMessage, checksHtml: checksHtml } };
