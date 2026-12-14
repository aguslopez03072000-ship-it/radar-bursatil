// Señales técnicas para la página del Radar bursátil (sección "Señales técnicas").
// GET /api/signals
// Devuelve los setups del día, las rupturas del rango de apertura de hoy y cómo están los niveles de levels.json,
// solo de acciones con perpetuo en BingX (los niveles pueden ser de cualquier acción). No manda avisos:
// los avisos por Telegram los manda /api/rapid.

const signals = require("./_signals");
const futures = require("./_futures");
const rapid = require("./rapid");
const journal = require("./_journal");
const learn = require("./_learn");

module.exports = async function handler(req, res) {
  const nowMs = Date.now();
  const host = req.headers && (req.headers["x-forwarded-host"] || req.headers.host);
  const base = host ? "https://" + host : null;
  const extra = String(process.env.RAPID_EXTRA || "").split(",").map(function (s) { return s.trim().toUpperCase(); }).filter(function (s) { return /^[A-Z0-9.\-]{1,10}$/.test(s); });
  const fixed = Array.from(new Set(rapid.TICKERS.concat(extra)));

  const store = require("./_store");
  const [maps, levelsFile, botLevels] = await Promise.all([
    futures.futuresMaps().catch(function () { return {}; }),
    base ? fetch(base + "/levels.json?t=" + Math.floor(nowMs / 60000)).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }) : null,
    store.enabled() ? store.hgetall("radar:levels").catch(function () { return {}; }) : {}
  ]);
  const levelsDoc = signals.mergeLevels(levelsFile, botLevels);
  // Lista fija + todas las acciones con perpetuo en BingX (como /api/rapid).
  const norm = {};
  fixed.forEach(function (t) { norm[t.replace(/[.\-]/g, "")] = true; });
  const ALIAS = { BRKB: "BRK-B", BRKA: "BRK-A", BFB: "BF-B" };
  const tickers = fixed.concat(signals.stockUniverse(maps.bingx).filter(function (t) { return !norm[t]; }).map(function (t) { return ALIAS[t] || t; })).slice(0, 150);
  const perps = {};
  tickers.forEach(function (t) { const d = signals.directPerp(maps.bingx, t); if (d) perps[t] = d.symbol; });
  const levels = signals.cleanLevels(levelsDoc, nowMs);
  const learnP = Promise.all([learn.getState(), store.enabled() ? store.getJSON("radar:settings").catch(function () { return null; }) : null]);
  const journalP = journal.summary(nowMs).catch(function (e) { return { enabled: true, error: String(e && e.message || e) }; });
  const [setups, orb, lv] = await Promise.all([
    signals.dailySetups(tickers, nowMs, { odds: true }).catch(function (e) { return { error: String(e && e.message || e) }; }),
    signals.orbScan(tickers, nowMs, { perps: perps }).catch(function (e) { return { error: String(e && e.message || e) }; }),
    levels.length ? signals.levelScan(levels, maps, nowMs).catch(function (e) { return { error: String(e && e.message || e), items: [] }; }) : Promise.resolve({ items: [] })
  ]);

  function perp(t, px) { return maps.bingx ? (futures.match(maps.bingx, t, px) || signals.directPerp(maps.bingx, t, px)) : null; }
  const [lState, lSettings] = await learnP;
  const L = { state: lState, on: !(lSettings && lSettings.learn === false) };
  const hits = (setups.hits || []).map(function (h) {
    const bx = perp(h.ticker, h.close);
    const k = signals.setupLearn(h, L);
    return bx ? Object.assign({}, h, { learn: { win: k.win.map(function (a) { return a.id.slice(4); }), lose: k.lose.map(function (a) { return a.id.slice(4); }), muted: k.muted } }, { futures: bx.symbol, labels: h.tags.map(function (k) { return { key: k, dir: signals.SETUPS[k].dir, text: signals.SETUPS[k].text }; }) }) : null;
  }).filter(Boolean);
  const breaks = [];
  ((orb && orb.items) || []).forEach(function (r) {
    if (!r || r.status !== "ok" || !perp(r.ticker, r.last || r.high)) return;
    [r.long, r.short].forEach(function (s) {
      if (s) breaks.push({ ticker: r.ticker, name: r.name, high: r.high, low: r.low, last: r.last, dir: s.dir, at: s.at, price: s.price, pctOver: s.pctOver, relVol: s.relVol });
    });
  });
  breaks.sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : 0; });
  // Historial de la regla para las 12 rupturas más recientes (se guarda en memoria el resto del día).
  await Promise.all(breaks.slice(0, 12).map(function (x) {
    return signals.orbHistory(x.ticker, x.dir, nowMs).then(function (h) {
      x.history = { sessions: h.sessions, triggered: h.triggered, favor: h.favor, avgClose: h.avgClose, avgAdverse: h.avgAdverse, worstAdverse: h.worstAdverse, verdict: signals.historyVerdict(h) };
    }, function () { x.history = null; });
  }));

  const diary = await journalP;
  res.setHeader("Cache-Control", "s-maxage=120, stale-while-revalidate=300");
  res.status(200).json({
    updated: new Date(nowMs).toISOString(),
    bingxOk: !!maps.bingx,
    setups: { asOf: setups.asOf || null, fetched: setups.fetched || 0, scanned: setups.scanned || tickers.length, oddsSince: setups.oddsSince || null, hits: hits, error: setups.error || null },
    orb: { active: !!(orb && orb.active), reason: (orb && orb.reason) || null, expired: !!(orb && orb.expired), error: (orb && orb.error) || null, checked: (orb && orb.checked) || 0, breaks: breaks },
    journal: diary,
    learn: learn.forPage(lState, L.on),
    lev: (lSettings && lSettings.lev) || 5,
    levels: { items: (lv.items || []).map(function (l) { return { ticker: l.ticker, name: l.name || null, dir: l.dir, level: l.price, now: l.now != null ? l.now : null, distPct: l.distPct != null ? l.distPct : null, currency: l.currency || "USD", source: l.source || null, note: l.note || "", error: l.error || null }; }), error: lv.error || null }
  });
};
