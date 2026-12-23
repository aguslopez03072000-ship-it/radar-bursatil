// Señales técnicas para el Radar bursátil, adaptadas de la skill "day-trader-skill" (Jake Schincariol, licencia MIT):
// trader-scanner (setups diarios y ruptura del rango de apertura), trader-entry (la vela que confirma la entrada),
// trader-timemachine (el historial de la regla), trader-alerts (avisos por nivel de precio)
// y trader-news (presentaciones 8-K ante la SEC).
// La llama /api/rapid cada minuto (para mandar los avisos por Telegram) y /api/signals (para la página).
// El archivo empieza con "_" para que Vercel no lo publique como ruta.
//
// Nada de esto es una recomendación: una señal dice que el gráfico cumplió una regla, no que la acción vaya a subir o bajar.

const futures = require("./_futures");
const learn = require("./_learn");
const store = require("./_store");
const sectores = require("./_sectores");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const YAHOO = ["https://query1.finance.yahoo.com", "https://query2.finance.yahoo.com"];

async function getJson(url, headers) {
  const r = await fetch(url, { headers: Object.assign({ "User-Agent": UA, Accept: "application/json" }, headers || {}) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}
async function getText(url, headers) {
  const r = await fetch(url, { headers: Object.assign({ "User-Agent": UA }, headers || {}) });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.text();
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() { while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch (e) { out[k] = { error: String(e && e.message || e) }; } } }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

// ---------- Reloj de Nueva York y calendario de la NYSE ----------
// Feriados y cierres anticipados (13:00) de nyse.com, los mismos que usa la skill.
const HOLIDAYS = {
  "2026-01-01": 1, "2026-01-19": 1, "2026-02-16": 1, "2026-04-03": 1, "2026-05-25": 1, "2026-06-19": 1, "2026-07-03": 1,
  "2026-09-07": 1, "2026-11-26": 1, "2026-12-25": 1,
  "2027-01-01": 1, "2027-01-18": 1, "2027-02-15": 1, "2027-03-26": 1, "2027-05-31": 1, "2027-06-18": 1, "2027-07-05": 1,
  "2027-09-06": 1, "2027-11-25": 1, "2027-12-24": 1
};
const EARLY_CLOSE = { "2026-11-27": 1, "2026-12-24": 1, "2027-11-26": 1 };
const OPEN_MIN = 570; // 9:30

function ny(ms) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(ms));
  const g = function (t) { const p = parts.find(function (x) { return x.type === t; }); return p ? p.value : ""; };
  return { date: g("year") + "-" + g("month") + "-" + g("day"), wd: g("weekday"), mins: (parseInt(g("hour"), 10) % 24) * 60 + parseInt(g("minute"), 10) };
}
function isTradingDay(dateIso) {
  const d = new Date(dateIso + "T12:00:00Z").getUTCDay();
  return d !== 0 && d !== 6 && !HOLIDAYS[dateIso];
}
function closeMin(dateIso) { return EARLY_CLOSE[dateIso] ? 780 : 960; }
function nyToUtc(dateIso, hhmm) {
  const [y, m, d] = dateIso.split("-").map(Number), [h, mi] = hhmm.split(":").map(Number);
  let guess = Date.UTC(y, m - 1, d, h + 5, mi);
  for (let i = 0; i < 2; i++) { const p = ny(guess); guess += ((h * 60 + mi) - p.mins) * 60000; }
  return guess;
}
function hm(mins) { return Math.floor(mins / 60) + ":" + String(mins % 60).padStart(2, "0"); }
function fmtAR(ms) { return new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms)); }
function fmtPx(x) { return "US$" + (x >= 100 ? x.toFixed(2) : x >= 1 ? x.toFixed(2) : x.toPrecision(3)).replace(".", ","); }
function fmtPct(x) { return (x >= 0 ? "+" : "") + x.toFixed(1).replace(".", ",") + "%"; }
function normTicker(t) { return String(t || "").toUpperCase().replace(/[.\-]/g, ""); }

// ---------- Memoria de avisos mandados (mientras la función siga activa) ----------
const sent = {};
function wasSent(key, nowMs) { const s = sent[key]; return !!(s && nowMs < s.until); }
function markSent(keys, nowMs, ttl) {
  (keys || []).forEach(function (k) { sent[k] = { until: nowMs + (ttl || 24 * 3600000) }; });
  Object.keys(sent).forEach(function (k) { if (sent[k].until < nowMs) delete sent[k]; });
}

// ---------- Yahoo ----------
async function yahooChart(sym, range, interval) {
  let lastErr;
  for (const host of YAHOO) {
    try {
      const j = await getJson(host + "/v8/finance/chart/" + encodeURIComponent(sym) + "?range=" + range + "&interval=" + interval + "&includePrePost=false");
      return parseChart(j);
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}
function parseChart(j) {
  const res = j && j.chart && j.chart.result && j.chart.result[0];
  if (!res) throw new Error("Sin datos");
  const q = (res.indicators && res.indicators.quote && res.indicators.quote[0]) || {};
  const t = res.timestamp || [];
  return { meta: res.meta || {}, t: t, o: q.open || [], h: q.high || [], l: q.low || [], c: q.close || [], v: q.volume || [] };
}

// ================= 1. Setups diarios (trader-scanner "daily") =================
// Reglas sobre cierres diarios completos (sin la vela de hoy hasta que cierra la rueda).
// A las alcistas de la skill se suman sus espejos bajistas, porque Agus opera perpetuos en las dos direcciones.
const SETUPS = {
  breakout_20d: { dir: "alza", text: "cerró arriba de todos los cierres de las 20 ruedas anteriores" },
  bull_flag: { dir: "alza", text: "bandera alcista: subió más de 10% y consolida en un rango de menos de 5%" },
  reclaim_ma20: { dir: "alza", text: "recuperó la media de 20 ruedas" },
  oversold: { dir: "alza", text: "sobrevendida (RSI 14 debajo de 30)" },
  oversold_bounce: { dir: "alza", text: "rebote desde sobreventa (el RSI 14 estaba debajo de 30 y el último cierre fue en suba)" },
  breakdown_20d: { dir: "baja", text: "cerró debajo de todos los cierres de las 20 ruedas anteriores" },
  lost_ma20: { dir: "baja", text: "perdió la media de 20 ruedas" },
  overbought: { dir: "baja", text: "sobrecomprada (RSI 14 arriba de 70)" }
};

function rsi(closes, n) {
  n = n || 14;
  if (closes.length < n + 1) return null;
  const g = [], lo = [];
  for (let i = 1; i < closes.length; i++) { g.push(Math.max(0, closes[i] - closes[i - 1])); lo.push(Math.max(0, closes[i - 1] - closes[i])); }
  let ag = g.slice(0, n).reduce(function (a, b) { return a + b; }, 0) / n;
  let al = lo.slice(0, n).reduce(function (a, b) { return a + b; }, 0) / n;
  for (let i = n; i < g.length; i++) { ag = (ag * (n - 1) + g[i]) / n; al = (al * (n - 1) + lo[i]) / n; }
  return al ? 100 - 100 / (1 + ag / al) : 100;
}

// Serie de RSI 14 (Wilder) para todas las ruedas: r[i] da lo mismo que rsi(c.slice(0, i + 1)).
function rsiSeries(c, n) {
  n = n || 14;
  const out = new Array(c.length).fill(null);
  if (c.length < n + 1) return out;
  let ag = 0, al = 0;
  for (let i = 1; i <= n; i++) { ag += Math.max(0, c[i] - c[i - 1]); al += Math.max(0, c[i - 1] - c[i]); }
  ag /= n; al /= n;
  out[n] = al ? 100 - 100 / (1 + ag / al) : 100;
  for (let i = n + 1; i < c.length; i++) {
    ag = (ag * (n - 1) + Math.max(0, c[i] - c[i - 1])) / n;
    al = (al * (n - 1) + Math.max(0, c[i - 1] - c[i])) / n;
    out[i] = al ? 100 - 100 / (1 + ag / al) : 100;
  }
  return out;
}

// closes: de la más vieja a la más nueva, al menos 30.
function findSetups(c) {
  if (!c || c.length < 30) return null;
  return setupFacts(c, c.length - 1, rsi(c), rsi(c.slice(0, -1)));
}
// Los setups tal como se veían al cierre de la rueda i (sirve para hoy y para mirar hacia atrás).
function setupFacts(c, i, r, rPrev) {
  const n = i + 1, last = c[n - 1];
  const prev20 = c.slice(n - 21, n - 1);
  const hi20 = Math.max.apply(null, prev20), lo20 = Math.min.apply(null, prev20);
  const avg = function (a) { return a.reduce(function (x, y) { return x + y; }, 0) / a.length; };
  const ma20 = avg(c.slice(n - 20, n)), ma20Prev = avg(prev20);
  const run = c[n - 6] / c[n - 16] - 1;
  const last5 = c.slice(n - 5, n);
  const rng5 = (Math.max.apply(null, last5) - Math.min.apply(null, last5)) / last;
  const tags = [];
  if (last > hi20) tags.push("breakout_20d");
  if (run > 0.10 && rng5 < 0.05) tags.push("bull_flag");
  if (c[n - 2] < ma20Prev && last > ma20) tags.push("reclaim_ma20");
  if (r !== null && r < 30) tags.push("oversold");
  if (rPrev !== null && rPrev < 30 && last > c[n - 2]) tags.push("oversold_bounce");
  if (last < lo20) tags.push("breakdown_20d");
  if (c[n - 2] > ma20Prev && last < ma20) tags.push("lost_ma20");
  if (r !== null && r > 70) tags.push("overbought");
  return { tags: tags, close: last, rsi: r, rsiPrev: rPrev, high20: hi20, low20: lo20, ma20: ma20, runPct: run * 100, range5Pct: rng5 * 100 };
}

// Cierres diarios completos: deja afuera la vela de hoy mientras la rueda sigue abierta.
function dailyCloses(series, nowMs) {
  const now = ny(nowMs);
  const todayDone = !isTradingDay(now.date) || now.mins >= closeMin(now.date);
  const byDate = {};
  for (let i = 0; i < series.t.length; i++) {
    const c = series.c[i];
    if (typeof c !== "number") continue;
    const d = ny(series.t[i] * 1000).date;
    if (d > now.date || (d === now.date && !todayDone)) continue;
    byDate[d] = c;
  }
  const dates = Object.keys(byDate).sort();
  return { dates: dates, closes: dates.map(function (d) { return byDate[d]; }) };
}

// ---------- Chance de cada setup ----------
// Mira hacia atrás (2 años de cierres) cada rueda en que una acción tuvo la misma combinación de setups y cuánto se
// movió en las 5 ruedas siguientes. Sin ventanas superpuestas: si el mismo setup se repite al otro día, cuenta una vez.
const ODDS_H = 5;      // ruedas hacia adelante
const ODDS_K = 20;     // cuánto pesa el promedio de todas las acciones frente al historial de la propia acción
function setupEvents(c) {
  const rs = rsiSeries(c), ev = [], lastAt = {};
  for (let i = 29; i < c.length - ODDS_H; i++) {
    const f = setupFacts(c, i, rs[i], rs[i - 1]);
    if (!f.tags.length) continue;
    const key = f.tags.slice().sort().join("+");
    if (lastAt[key] != null && i - lastAt[key] < ODDS_H) continue;
    lastAt[key] = i;
    ev.push({ key: key, ret: c[i + ODDS_H] / c[i] - 1 });
  }
  return ev;
}
function oddsAdd(acc, ret) {
  acc.n++; if (ret > 0) acc.up++; else if (ret < 0) acc.down++; acc.sum += ret;
}
function oddsOut(a) { return { n: a.n, up: a.up, down: a.down, avg: a.n ? Math.round(a.sum / a.n * 1000) / 10 : null }; }
// Chance de que un largo (o un corto) termine a favor a 5 ruedas: el historial de la acción, corrido hacia el de todas
// las acciones con el mismo setup cuando la acción tiene pocos casos.
function setupOdds(all, own) {
  const z = { n: 0, up: 0, down: 0, sum: 0 };
  all = all || z; own = own || z;
  const baseUp = (all.up + 5) / (all.n + 10), baseDown = (all.down + 5) / (all.n + 10);
  const pUp = (own.up + ODDS_K * baseUp) / (own.n + ODDS_K), pDown = (own.down + ODDS_K * baseDown) / (own.n + ODDS_K);
  return { h: ODDS_H, long: Math.round(pUp * 100), short: Math.round(pDown * 100), all: oddsOut(all), own: oddsOut(own) };
}

const setupCache = {};
// Puntaje de un setup: qué tan fuerte cumple cada regla (cuánto pasó el máximo o la media, qué tan extremo está el
// RSI...) más un extra por volumen en dólares, para que primero aparezcan los más claros y en acciones con liquidez.
// Si tiene reglas en las dos direcciones, se resta la contraria.
function setupScore(f, dollarVol) {
  const pct = function (a, b) { return (a / b - 1) * 100; };
  const part = {
    breakout_20d: function () { return 1 + 2 * Math.max(0, pct(f.close, f.high20)); },
    breakdown_20d: function () { return 1 + 2 * Math.max(0, pct(f.low20, f.close)); },
    reclaim_ma20: function () { return 0.5 + Math.abs(pct(f.close, f.ma20)); },
    lost_ma20: function () { return 0.5 + Math.abs(pct(f.close, f.ma20)); },
    bull_flag: function () { return 1 + f.runPct / 5; },
    oversold: function () { return 0.5 + (30 - f.rsi) / 3; },
    overbought: function () { return 0.5 + (f.rsi - 70) / 3; },
    oversold_bounce: function () { return 1 + Math.max(0, 30 - (f.rsiPrev || 30)) / 3; }
  };
  let up = 0, down = 0;
  f.tags.forEach(function (t) { const v = part[t] ? part[t]() : 1; if (SETUPS[t].dir === "alza") up += v; else down += v; });
  const liq = dollarVol > 0 ? 0.6 * Math.log10(Math.max(dollarVol, 1e5) / 1e6) : 0;
  return { score: Math.round((Math.max(up, down) - 0.5 * Math.min(up, down) + liq) * 100) / 100, dir: up >= down ? "alza" : "baja" };
}

// opts.odds: además calcula la chance de cada setup con 2 años de cierres (lo usa la página; el escaneo de cada minuto no).
async function dailySetups(tickers, nowMs, opts) {
  const withOdds = !!(opts && opts.odds);
  const now = ny(nowMs);
  const key = now.date + "|" + (now.mins >= closeMin(now.date) ? "post" : "pre") + "|" + (withOdds ? "odds|" : "") + tickers.slice().sort().join(",");
  const c = setupCache[key];
  if (c && nowMs - c.at < 6 * 3600000) return c.v;
  // Cierres diarios en lote (20 acciones por consulta), como la etapa "daily" del escáner de la skill.
  const syms = tickers.map(function (t) { return t.replace(".", "-"); });
  let sp = await yahooSpark(syms, withOdds ? "2y" : "3mo", "1d");
  let oddsOk = withOdds;
  // Si Yahoo no da los 2 años, sigue como siempre con 3 meses y sin chance.
  if (withOdds && Object.keys(sp).length < tickers.length / 2) { sp = await yahooSpark(syms, "3mo", "1d"); oddsOk = false; }
  const allEv = {};
  let since = null;
  const rows = tickers.map(function (t) {
    const s = sp[t.replace(".", "-").toUpperCase()];
    if (!s) return { ticker: t, error: "Sin datos" };
    const d = dailyCloses(s, nowMs);
    const f = findSetups(d.closes);
    if (!f) return { ticker: t, error: "Pocas ruedas" };
    const vol = s.meta.regularMarketVolume || 0;
    const sc = f.tags.length ? setupScore(f, vol * f.close) : { score: 0, dir: null };
    let own = null;
    if (oddsOk) {
      own = {};
      setupEvents(d.closes).forEach(function (e) {
        oddsAdd(own[e.key] = own[e.key] || { n: 0, up: 0, down: 0, sum: 0 }, e.ret);
        oddsAdd(allEv[e.key] = allEv[e.key] || { n: 0, up: 0, down: 0, sum: 0 }, e.ret);
      });
      if (d.dates.length && (!since || d.dates[0] < since)) since = d.dates[0];
    }
    return Object.assign({ ticker: t, name: s.meta.shortName || s.meta.longName || t, asOf: d.dates[d.dates.length - 1], dollarVol: vol * f.close, score: sc.score, bias: sc.dir, ownEv: own }, f);
  });
  const ok = rows.filter(function (r) { return r && !r.error; });
  const v = {
    asOf: ok.length ? ok.map(function (r) { return r.asOf; }).sort().pop() : null,
    scanned: tickers.length, fetched: ok.length,
    oddsSince: oddsOk ? since : null,
    // Ordenados por puntaje: los más claros primero.
    hits: ok.filter(function (r) { return r.tags.length; }).sort(function (a, b) { return b.score - a.score; }).map(function (r) {
      const out = { ticker: r.ticker, name: r.name, close: r.close, rsi: r.rsi === null ? null : Math.round(r.rsi * 10) / 10, high20: r.high20, low20: r.low20, ma20: Math.round(r.ma20 * 100) / 100, tags: r.tags, asOf: r.asOf, score: r.score, bias: r.bias, dollarVol: Math.round(r.dollarVol) };
      if (r.ownEv) { const k = r.tags.slice().sort().join("+"); out.odds = setupOdds(allEv[k], r.ownEv[k]); }
      return out;
    }),
    errors: rows.filter(function (r) { return r && r.error; }).map(function (r) { return (r.ticker || "?") + ": " + r.error; })
  };
  Object.keys(setupCache).forEach(function (k) { if (nowMs - setupCache[k].at > 24 * 3600000) delete setupCache[k]; });
  setupCache[key] = { at: nowMs, v: v };
  return v;
}

const SETUPS_TOP = 10;
// Lo aprendido sobre cada setup (ver _learn.js): 🔥 si alguno de sus setups viene funcionando; afuera si todos los
// setups que tiene en su dirección vienen perdiendo (con el aprendizaje activado y si no tenés posición).
function setupLearn(h, L) {
  const tags = h.tags.filter(function (t) { return SETUPS[t] && SETUPS[t].dir === h.bias; });
  const j = learn.judge(learn.setupGroups(tags), L && L.state && L.state.setups);
  const loseAll = tags.length > 0 && j.lose.length === tags.length;
  return { win: j.win, lose: j.lose, loseAll: loseAll, muted: !!(L && L.on) && loseAll };
}
function setupsMessage(S, nowMs, held, L) {
  const isHeld = function (h) { return (held || []).some(function (t) { return normTicker(t) === normTicker(h.ticker); }); };
  const info = {};
  S.hits.forEach(function (h) { info[h.ticker] = setupLearn(h, L); });
  const hidden = S.hits.filter(function (h) { return info[h.ticker].muted && !isHeld(h); });
  const shown = S.hits.filter(function (h) { return hidden.indexOf(h) < 0; });
  // Las de tu lista primero; después, las que tienen un setup que viene funcionando.
  const hot = function (h) { return info[h.ticker].win.length ? 0 : 1; };
  const ordered = shown.filter(isHeld).concat(shown.filter(function (h) { return !isHeld(h); }).map(function (h, i) { return { h: h, i: i }; })
    .sort(function (a, b) { return hot(a.h) - hot(b.h) || a.i - b.i; }).map(function (x) { return x.h; }));
  const top = ordered.slice(0, SETUPS_TOP), rest = ordered.length - top.length;
  const lines = top.map(function (h) {
    const txt = h.tags.slice().sort(function (a, b) { return (SETUPS[a].dir === h.bias ? 0 : 1) - (SETUPS[b].dir === h.bias ? 0 : 1); }).map(function (t) { return SETUPS[t].text; });
    const k = info[h.ticker];
    return (k.win.length ? "🔥 " : k.loseAll ? "📉 " : "") + (h.bias === "baja" ? "▼ " : "▲ ") + h.ticker + (isHeld(h) ? " 📌" : "") + " (" + fmtPx(h.close) + "): " + txt.join("; ") + ".";
  });
  const asOf = S.asOf ? S.asOf.split("-").reverse().slice(0, 2).map(Number).join("/") : "-";
  let body = "Revisé " + S.fetched + (S.fetched === 1 ? " acción" : " acciones") + " con perpetuo en BingX, con cierres hasta el " + asOf + ". Ordenadas de la señal más clara a la menos clara (▲ se inclina al alza, ▼ a la baja):\n\n" + lines.join("\n");
  if (!lines.length) body = "Revisé " + S.fetched + (S.fetched === 1 ? " acción" : " acciones") + " con perpetuo en BingX, con cierres hasta el " + asOf + ". Hoy no hay setups para mostrarte.";
  if (rest > 0) body += "\n\nSon las " + SETUPS_TOP + " más claras, por fuerza de la señal y volumen. Hay " + rest + " más en la página, en Señales.";
  const wins = {}, loses = {};
  S.hits.forEach(function (h) { info[h.ticker].win.forEach(function (a) { wins[a.label] = a; }); info[h.ticker].lose.forEach(function (a) { loses[a.label] = a; }); });
  const wl = Object.keys(wins), ll = Object.keys(loses);
  if (wl.length) body += "\n\n🔥 Viene funcionando " + wl.map(function (l) { return l + " (" + learn.statText(wins[l]) + ")"; }).join("; ") + ".";
  if (hidden.length) body += "\n\n📉 Dejé afuera " + hidden.length + (hidden.length === 1 ? " acción" : " acciones") + " (" + hidden.map(function (h) { return h.ticker; }).slice(0, 8).join(", ") + (hidden.length > 8 ? "…" : "") + ") porque " + (ll.length === 1 ? ll[0] + " viene perdiendo" : "sus setups vienen perdiendo") + ". Detalle: /aprendizaje.";
  else if (ll.length) body += "\n\n📉 Ojo: viene perdiendo " + ll.map(function (l) { return l + " (" + learn.statText(loses[l]) + ")"; }).join("; ") + ".";
  const first = nowMs ? fmtAR(nyToUtc(ny(nowMs).date, "09:50")) : "las 9:50 de Nueva York";
  body += "\n\nCumplen una regla del gráfico, no son recomendaciones. Desde las " + first + " te aviso si alguna rompe su rango de apertura.";
  return { kind: "setups", title: shown.length ? shown.length + (shown.length === 1 ? " acción" : " acciones") + " con setup para hoy" : "Hoy no hay setups para mostrarte", text: body };
}

// ================= 2. Ruptura del rango de apertura (trader-scanner "orb" + trader-entry + trader-exit) =================
// Rango de apertura: los primeros 15 minutos (velas de 5 minutos de 9:30, 9:35 y 9:40 de Nueva York).
// Señal: la primera vela de 5 minutos COMPLETA que cierra arriba del máximo del rango (largo) o debajo del mínimo
// (corto, el espejo que se suma para los perpetuos). Una mecha no alcanza: tiene que cerrar afuera.
// Se aceptan señales hasta las 15:30. Stop de referencia: la mitad del rango; objetivo: 2 veces el riesgo (2R).
const BAR = 5, OR_MIN = 15, NO_ENTRY_AFTER = 15 * 60 + 30;

// Redondea al centavo, alejándose de la entrada (para abajo en un largo, para arriba en un corto).
function centsAway(x, long) { const c = Math.round(x * 1e6) / 1e4; return (long ? Math.floor(c) : Math.ceil(c)) / 100; }

function sessionBars(s, dateIso, nowMs) {
  const close = closeMin(dateIso);
  const out = {};
  for (let i = 0; i < s.t.length; i++) {
    const c = s.c[i];
    if (typeof c !== "number") continue;
    const ms = s.t[i] * 1000, p = ny(ms);
    if (p.date !== dateIso || (s.t[i] % 60) || p.mins % BAR) continue; // otro día, o el precio en vivo fuera de la grilla
    if (p.mins < OPEN_MIN || p.mins >= close) continue;
    if (ms + BAR * 60000 > nowMs) continue; // vela todavía abierta
    out[p.mins] = { start: p.mins, endMs: ms + BAR * 60000, c: c, h: typeof s.h[i] === "number" ? s.h[i] : null, l: typeof s.l[i] === "number" ? s.l[i] : null, v: s.v[i] || 0 };
  }
  return Object.keys(out).map(Number).sort(function (a, b) { return a - b; }).map(function (k) { return out[k]; });
}

function orbState(bars) {
  const nRange = OR_MIN / BAR;
  const rng = bars.filter(function (b) { return b.start < OPEN_MIN + OR_MIN; });
  if (rng.length !== nRange || rng.some(function (b) { return b.h === null || b.l === null; })) return { status: "sin rango" };
  const hi = Math.max.apply(null, rng.map(function (b) { return b.h; }));
  const lo = Math.min.apply(null, rng.map(function (b) { return b.l; }));
  const mid = (hi + lo) / 2;
  const after = bars.filter(function (b) { return b.start >= OPEN_MIN + OR_MIN && b.start + BAR <= NO_ENTRY_AFTER; });
  function trigger(dir) {
    for (let k = 0; k < after.length; k++) {
      const b = after[k];
      if (dir === "largo" ? b.c > hi : b.c < lo) {
        const prior = bars.filter(function (x) { return x.start < b.start; });
        const avgV = prior.length ? prior.reduce(function (a, x) { return a + x.v; }, 0) / prior.length : 0;
        return {
          dir: dir, at: hm(b.start + BAR), endMs: b.endMs, price: b.c,
          pctOver: dir === "largo" ? (b.c / hi - 1) * 100 : (b.c / lo - 1) * 100,
          relVol: avgV > 0 ? Math.round(b.v / avgV * 10) / 10 : null
        };
      }
    }
    return null;
  }
  const last = bars[bars.length - 1];
  return { status: "ok", high: hi, low: lo, mid: mid, last: last ? last.c : null, long: trigger("largo"), short: trigger("corto") };
}

// ---------- Precios en lote y respaldo con BingX ----------
// Yahoo "spark": cierres de hasta 20 acciones por consulta (como la etapa 1 del escáner de la skill).
async function yahooSpark(symbols, range, interval) {
  const out = {};
  const batches = [];
  for (let i = 0; i < symbols.length; i += 20) batches.push(symbols.slice(i, i + 20));
  await pool(batches, 3, async function (b) {
    let lastErr;
    for (const host of YAHOO) {
      try {
        const j = await getJson(host + "/v7/finance/spark?symbols=" + encodeURIComponent(b.join(",")) + "&range=" + range + "&interval=" + interval);
        Object.assign(out, parseSpark(j));
        return;
      } catch (e) { lastErr = e; }
    }
    throw lastErr;
  });
  return out;
}
function parseSpark(j) {
  const out = {};
  const res = (j && j.spark && j.spark.result) || [];
  res.forEach(function (it) {
    const r = it && it.response && it.response[0];
    if (!r) return;
    const q = (r.indicators && r.indicators.quote && r.indicators.quote[0]) || {};
    out[String(it.symbol || (r.meta && r.meta.symbol) || "").toUpperCase()] = { meta: r.meta || {}, t: r.timestamp || [], c: q.close || [], h: [], l: [], o: [], v: [] };
  });
  return out;
}

// Contrato perpetuo de BingX de una acción por su nombre (NCSK<TICKER>2USD), sin necesitar el precio de Yahoo.
// refPrice (opcional): precio de la acción en Yahoo. Si el del contrato no se le parece (menos de la mitad o más del
// doble), no es la misma acción: por ejemplo, el ETF IBMR (US$25) no es el perpetuo de IBM (US$270).
function directPerp(map, ticker, refPrice) {
  if (!map) return null;
  const t = normTicker(ticker);
  const re = new RegExp("^NCSK" + t + "\\d?USD$");
  const k = Object.keys(map).find(function (x) { return re.test(x); });
  if (!k) return null;
  if (refPrice > 0) { const r = map[k].price / refPrice; if (!(r > 0.5 && r < 2)) return null; }
  return map[k];
}
// Todas las acciones con perpetuo en BingX (contratos NCSK<TICKER>2USD).
function stockUniverse(map) {
  if (!map) return [];
  const out = [];
  Object.keys(map).forEach(function (k) { const m = /^NCSK([A-Z]{1,6})\d?USD$/.exec(k); if (m && out.indexOf(m[1]) === -1) out.push(m[1]); });
  return out.sort();
}
// Lista automática: las acciones con perpetuo en BingX que más se operan (US$ en 24 horas), sin las de la lista fija.
// Se arma una vez por rueda, después del cierre de Wall Street, y queda fija hasta el cierre siguiente, así no entran y
// salen acciones cada minuto ni la cambia el poco volumen del fin de semana. Hasta el 22/12/2026 iba por orden
// alfabético y el cupo se terminaba en la I.
const UNIVERSE = "radar:universe";
const TICKER_ALIAS = { BRKB: "BRK-B", BRKA: "BRK-A", BFB: "BF-B" };
let universeMem = null;
function rankUniverse(map) {
  const vol = {};
  Object.keys(map || {}).forEach(function (k) { const m = /^NCSK([A-Z]{1,6})\d?USD$/.exec(k); if (m) vol[m[1]] = Math.max(vol[m[1]] || 0, +map[k].vol || 0); });
  if (!Object.keys(vol).some(function (t) { return vol[t] > 0; })) return null; // BingX no mandó el volumen
  return stockUniverse(map).sort(function (a, b) { return vol[b] - vol[a] || (a < b ? -1 : 1); });
}
// total: cuántas acciones se vigilan en total. Las de la lista fija que hoy no tienen perpetuo en BingX no ocupan lugar.
async function autoUniverse(map, fixed, total, nowMs) {
  if (!map) return [];
  const max = total - fixed.filter(function (t) { return directPerp(map, t) || /^(TSM|ANT)$/.test(t); }).length; // TSM y ANT están en BingX con otro nombre
  const now = ny(nowMs);
  let saved = universeMem;
  if (!saved && store.enabled()) saved = await store.getJSON(UNIVERSE).catch(function () { return null; });
  const due = !saved || (isTradingDay(now.date) && now.mins >= 16 * 60 + 15 && saved.date !== now.date);
  if (due) {
    const list = rankUniverse(map);
    if (list) {
      saved = { date: now.date, at: nowMs, list: list };
      if (store.enabled()) await store.setJSON(UNIVERSE, saved).catch(function () {});
    }
  }
  universeMem = saved || null;
  const all = stockUniverse(map), has = {}, skip = {};
  all.forEach(function (t) { has[t] = true; });
  fixed.forEach(function (t) { skip[String(t).toUpperCase().replace(/[.\-]/g, "")] = true; });
  // Solo las que siguen en BingX; las que BingX sumó después van al final.
  const ranked = saved ? saved.list.filter(function (t) { return has[t]; }) : [];
  ranked.forEach(function (t) { delete has[t]; });
  const pool = ranked.concat(all.filter(function (t) { return has[t]; })).filter(function (t) { return !skip[t] && !sectores.isLevered(t); });
  return spread(pool, Math.max(0, max)).map(function (t) { return TICKER_ALIAS[t] || t; });
}
// Reparte el cupo: primero los lugares reservados por sector (las más operadas de cada uno) y el resto por volumen, sin
// mirar el sector. Queda en orden de volumen.
function spread(list, max) {
  const left = Object.assign({}, sectores.RESERVE), take = {};
  let n = 0;
  list.forEach(function (t) { const s = sectores.of(t); if (n < max && left[s] > 0) { left[s]--; take[t] = true; n++; } });
  list.forEach(function (t) { if (n < max && !take[t]) { take[t] = true; n++; } });
  return list.filter(function (t) { return take[t]; });
}

// Velas de 5 minutos del perpetuo de BingX, con el mismo formato que Yahoo (segundos).
async function bingx5m(symbol, n) {
  const j = await getJson("https://open-api.bingx.com/openApi/swap/v3/quote/klines?symbol=" + encodeURIComponent(symbol) + "&interval=5m&limit=" + (n || 90));
  if (!j || !Array.isArray(j.data)) throw new Error((j && j.msg) || "Sin velas");
  const rows = j.data.map(function (k) {
    if (Array.isArray(k)) return { t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] };
    return { t: +(k.time != null ? k.time : k.openTime), o: +k.open, h: +k.high, l: +k.low, c: +k.close, v: +k.volume };
  }).filter(function (k) { return isFinite(k.t) && k.c > 0; }).sort(function (a, b) { return a.t - b.t; });
  return { meta: {}, t: rows.map(function (k) { return Math.round(k.t / 1000); }), o: rows.map(function (k) { return k.o; }), h: rows.map(function (k) { return k.h; }), l: rows.map(function (k) { return k.l; }), c: rows.map(function (k) { return k.c; }), v: rows.map(function (k) { return k.v || 0; }) };
}

// ¿Puede haber ruptura? Con cierres solamente (etapa 1): alguna vela después del rango cerró arriba del mayor cierre
// del rango o debajo del menor. Es condición necesaria (el máximo del rango es mayor o igual que cualquier cierre),
// así que no se pierde ninguna. Con freshOnly mira solo la última vela completa, cerrada hace 4 minutos o menos.
function sparkCandidate(bars, nowMs, freshOnly) {
  const rng = bars.filter(function (b) { return b.start < OPEN_MIN + OR_MIN; });
  if (rng.length !== OR_MIN / BAR) return false;
  const top = Math.max.apply(null, rng.map(function (b) { return b.c; })), bot = Math.min.apply(null, rng.map(function (b) { return b.c; }));
  const post = bars.filter(function (b) { return b.start >= OPEN_MIN + OR_MIN && b.start + BAR <= NO_ENTRY_AFTER; });
  if (!post.length) return false;
  if (freshOnly) { const b = post[post.length - 1]; return nowMs - b.endMs <= 4 * 60000 && (b.c >= top || b.c <= bot); }
  return post.some(function (b) { return b.c >= top || b.c <= bot; });
}

// opts: { freshOnly: solo rupturas recién confirmadas, perps: { TICKER: "símbolo de BingX" } para el respaldo }
async function orbScan(tickers, nowMs, opts) {
  opts = opts || {};
  const now = ny(nowMs);
  if (!isTradingDay(now.date)) return { active: false, reason: "La bolsa de Nueva York está cerrada hoy" };
  if (now.mins < OPEN_MIN + OR_MIN + BAR) return { active: false, reason: "El rango de apertura se completa a las 9:45 de Nueva York; la primera señal posible es a las 9:50" };
  const perps = opts.perps || {};
  // Etapa 1: cierres en lote.
  let spark = {}, sparkError = null;
  try { spark = await yahooSpark(tickers.map(function (t) { return t.replace(".", "-"); }), "1d", "5m"); }
  catch (e) { sparkError = String(e && e.message || e); }
  const cands = [], fallback = [];
  let checked = 0;
  tickers.forEach(function (t) {
    const sp = spark[t.replace(".", "-").toUpperCase()];
    if (!sp) { if (perps[t]) fallback.push(t); return; }
    checked++;
    if (sparkCandidate(sessionBars(sp, now.date, nowMs), nowMs, opts.freshOnly)) cands.push(t);
  });
  // Etapa 2: máximos y mínimos reales de las candidatas (Yahoo y, si falla, el perpetuo de BingX).
  // Las que Yahoo no devolvió en la etapa 1 se revisan directo con las velas del perpetuo.
  const work = cands.map(function (t) { return { t: t, src: "yahoo" }; }).concat(fallback.map(function (t) { return { t: t, src: "bingx" }; }));
  const rows = await pool(work, 6, async function (w) {
    let s, source = "Yahoo";
    if (w.src === "yahoo") {
      try { s = await yahooChart(w.t, "1d", "5m"); }
      catch (e) { if (!perps[w.t]) throw e; s = await bingx5m(perps[w.t]); source = "BingX"; }
    } else { s = await bingx5m(perps[w.t]); source = "BingX"; }
    const st = orbState(sessionBars(s, now.date, nowMs));
    if (w.src === "bingx") checked++;
    return Object.assign({ ticker: w.t, name: s.meta.shortName || s.meta.longName || w.t, source: source }, st);
  });
  return {
    active: true, date: now.date, expired: now.mins > NO_ENTRY_AFTER, checked: checked, candidates: cands.length, fallback: fallback.length, sparkError: sparkError,
    items: rows.map(function (r, i) { return r && r.error ? { ticker: work[i].t, error: r.error } : r; })
  };
}

// ---------- Historial de la regla (la parte "history" del Time Machine de la skill) ----------
// La misma señal (ruptura del rango de apertura) sobre cada rueda completa de los últimos 60 días de la acción:
// lo que pasó de verdad, no una simulación. Agus opera sin stop loss ni take profit, con margen aislado, así que
// se mide entrando al cierre de la vela de la señal y saliendo al cierre de la rueda, y cuánto fue en contra
// en el camino (lo que decide si el apalancamiento lo habría liquidado).
const FULL_BARS = (960 - OPEN_MIN) / BAR; // 78 velas de 5 minutos, de 9:30 a 16:00

function fullSessions(s, beforeDate) {
  const days = {};
  for (let i = 0; i < s.t.length; i++) {
    const c = s.c[i], h = s.h[i], l = s.l[i];
    if (typeof c !== "number" || typeof h !== "number" || typeof l !== "number" || (s.t[i] % 60)) continue;
    const p = ny(s.t[i] * 1000);
    if (p.date >= beforeDate || p.mins < OPEN_MIN || p.mins >= 960 || p.mins % BAR) continue;
    (days[p.date] = days[p.date] || {})[(p.mins - OPEN_MIN) / BAR] = { c: c, h: h, l: l };
  }
  return Object.keys(days).sort().filter(function (d) { return Object.keys(days[d]).length === FULL_BARS; })
    .map(function (d) { const D = []; for (let k = 0; k < FULL_BARS; k++) D.push(days[d][k]); return { date: d, bars: D }; });
}

function historyStats(sessions, dir, entryCutoffMin) {
  const long = dir === "largo", n = OR_MIN / BAR;
  const lastEntry = ((entryCutoffMin || NO_ENTRY_AFTER) - OPEN_MIN) / BAR - 1; // última vela que puede dar la entrada
  const trades = [];
  sessions.forEach(function (S) {
    const D = S.bars;
    let oh = -Infinity, ol = Infinity;
    for (let k = 0; k < n; k++) { oh = Math.max(oh, D[k].h); ol = Math.min(ol, D[k].l); }
    let kk = -1;
    for (let k = n; k <= Math.min(lastEntry, FULL_BARS - 1); k++) { if (long ? D[k].c > oh : D[k].c < ol) { kk = k; break; } }
    if (kk < 0) return;
    const e = D[kk].c;
    let lo = Infinity, hi = -Infinity;
    for (let k = kk + 1; k < FULL_BARS; k++) { lo = Math.min(lo, D[k].l); hi = Math.max(hi, D[k].h); }
    if (!isFinite(lo)) return; // la señal fue en la última vela
    const cl = D[FULL_BARS - 1].c;
    trades.push({
      date: S.date,
      closePct: (long ? cl / e - 1 : 1 - cl / e) * 100,          // resultado al cierre, a favor positivo
      adversePct: Math.max(0, (long ? 1 - lo / e : hi / e - 1) * 100),   // lo máximo que fue en contra
      favorablePct: Math.max(0, (long ? hi / e - 1 : 1 - lo / e) * 100)  // lo máximo que fue a favor
    });
  });
  const n2 = trades.length;
  const avg = function (k) { return n2 ? trades.reduce(function (a, x) { return a + x[k]; }, 0) / n2 : null; };
  return {
    sessions: sessions.length, triggered: n2,
    favor: trades.filter(function (x) { return x.closePct > 0; }).length,
    avgClose: avg("closePct"), avgAdverse: avg("adversePct"), avgFavorable: avg("favorablePct"),
    worstAdverse: n2 ? Math.max.apply(null, trades.map(function (x) { return x.adversePct; })) : null,
    from: sessions.length ? sessions[0].date : null, to: sessions.length ? sessions[sessions.length - 1].date : null
  };
}

function fp(x, d) { return (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x).toFixed(d == null ? 1 : d).replace(".", ",") + "%"; }
function ap(x, d) { return Math.abs(x).toFixed(d == null ? 1 : d).replace(".", ",") + "%"; }

function historyVerdict(h) {
  if (!h || h.triggered < 8) return "Pasó muy pocas veces para sacar conclusiones.";
  const share = h.favor / h.triggered;
  if (h.avgClose > 0.3 && share >= 0.55) return "Viene funcionando en esta acción.";
  if (h.avgClose < -0.3 && share <= 0.45) return "Viene fallando en esta acción.";
  return "Resultado mixto.";
}

// Con margen aislado, la liquidación queda aproximadamente a 100/x % de la entrada (un poco antes por el margen
// de mantenimiento). lev: el apalancamiento guardado con /apalancamiento.
function levLine(h, lev) {
  if (!h || !h.triggered || !(lev > 1)) return "";
  const liq = (1 - (1 - 1 / lev) / (1 - 0.004)) * 100; // distancia a la liquidación, como en BingX
  if (h.worstAdverse >= liq * 0.8) return " ⚠️ Con tu x" + lev + " la liquidación queda a ~" + ap(liq) + ": en el peor caso de este historial te habría liquidado.";
  if (h.avgAdverse >= liq * 0.4) return " Con tu x" + lev + " la liquidación queda a ~" + ap(liq) + ", cerca de lo que suele ir en contra.";
  return " Con tu x" + lev + " la liquidación queda a ~" + ap(liq) + ", más lejos que el peor caso.";
}

function historyLine(h, ticker, dir, lev) {
  if (!h || h.error) return "Historial: no lo pude calcular" + (h && h.error ? " (" + h.error + ")" : "") + ".";
  if (!h.sessions) return "Historial: no hay ruedas completas para revisar.";
  if (!h.triggered) return "Historial: en las últimas " + h.sessions + " ruedas completas, " + ticker + " nunca dio esta señal " + (dir === "largo" ? "en largo" : "en corto") + ".";
  return "Historial de " + ticker + " en las últimas " + h.sessions + " ruedas: la misma señal " + (dir === "largo" ? "en largo" : "en corto") + " se dio " + h.triggered + (h.triggered === 1 ? " vez" : " veces") + " y " + h.favor + " terminaron la rueda a favor. Promedio al cierre: " + fp(h.avgClose) + ". En contra llegó a ir " + ap(h.avgAdverse) + " en promedio y " + ap(h.worstAdverse) + " en el peor caso. " + historyVerdict(h) + levLine(h, lev) + " Es lo que pasó, no una predicción.";
}

const histCache = {};
async function orbHistory(ticker, dir, nowMs) {
  const today = ny(nowMs).date, key = ticker + "|" + today + "|" + dir;
  if (histCache[key]) return histCache[key];
  const s = await yahooChart(ticker, "60d", "5m");
  const h = historyStats(fullSessions(s, today), dir);
  Object.keys(histCache).forEach(function (k) { if (k.split("|")[1] !== today) delete histCache[k]; });
  histCache[key] = h;
  return h;
}

// ---------- Marca por historial y registro para el diario ----------
const MARK_ORDER = { buena: 0, "-": 1, mala: 2 };
// Las rupturas que valen la pena: volumen fuerte (1,5 veces el promedio o más), historial a favor en esa acción
// (⭐: 8 o más casos en 60 días y promedio al cierre de +0,2% o más) y que el peor recorrido en contra de esos casos,
// con el apalancamiento de Agus, no se acerque a la liquidación (menos de 70% del margen). Y que el aprendizaje no
// la marque como de un tipo que viene perdiendo.
function isBest(x, lev) {
  const h = x.hist, s = x.sig;
  if (!s || s.relVol == null || s.relVol < 1.5) return false;
  if (histMark(h) !== "buena") return false;
  if (!(h.worstAdverse >= 0) || h.worstAdverse * (lev || 5) >= 70) return false;
  if (x.learn && x.learn.lose.length && !x.learn.win.length) return false;
  return true;
}
function histMark(h) {
  if (!h || h.error || h.triggered < 8 || h.avgClose == null) return null;
  // Con un margen de 0,2% para no marcar como buena o mala una regla que da casi cero.
  return h.avgClose > 0.2 ? "buena" : h.avgClose < -0.2 ? "mala" : null;
}
function journalRecord(x, date, sent) {
  const s = x.sig;
  return {
    relVol: s.relVol == null ? null : s.relVol, filteredBy: sent ? null : x.muted ? "aprendizaje" : x.off ? "apagadas" : "historial",
    id: x.key, date: date, ticker: x.ticker, name: x.name || x.ticker, dir: s.dir, at: s.at, endMs: s.endMs,
    entry: Math.round(s.price * 100) / 100, high: x.high, low: x.low, source: x.source || "Yahoo",
    hist: x.hist && !x.hist.error ? { triggered: x.hist.triggered, avgClose: x.hist.avgClose == null ? null : Math.round(x.hist.avgClose * 100) / 100 } : null,
    mark: x.mark || null, sent: sent, outcome: null, closePct: null,
    // Solo los setups diarios que van en la misma dirección que la señal.
    tags: (x.tags || []).filter(function (k) { return SETUPS[k] && SETUPS[k].dir === (s.dir === "largo" ? "alza" : "baja"); })
  };
}

// Señales recién confirmadas: la vela que confirma cerró hace 4 minutos o menos.
function freshOrb(scan, nowMs, setupHits) {
  if (!scan || !scan.active) return [];
  const tags = {};
  ((setupHits && setupHits.hits) || []).forEach(function (h) { tags[h.ticker] = h.tags; });
  const out = [];
  (scan.items || []).forEach(function (r) {
    if (!r || r.status !== "ok") return;
    [r.long, r.short].forEach(function (s) {
      if (!s || nowMs - s.endMs > 4 * 60000 || nowMs < s.endMs) return;
      const key = "ORB|" + r.ticker + "|" + scan.date + "|" + s.dir;
      if (wasSent(key, nowMs)) return;
      out.push({ ticker: r.ticker, name: r.name, sig: s, high: r.high, low: r.low, tags: tags[r.ticker] || [], key: key, source: r.source || "Yahoo" });
    });
  });
  return out;
}

function orbMessage(list, lev) {
  const lines = list.map(function (x) {
    const s = x.sig, up = s.dir === "largo";
    let t = (x.learn && x.learn.win.length && !x.learn.lose.length ? "🔥 " : "") + (x.mark === "buena" ? "⭐ " : x.mark === "mala" ? "⚠️ " : "") + (up ? "▲ " : "▼ ") + x.ticker + (x.name && x.name !== x.ticker ? " (" + x.name + ")" : "") + ": la vela que cerró a las " + s.at + " de Nueva York (" + fmtAR(s.endMs) + " de Argentina) terminó en " + fmtPx(s.price) + ", " + (s.pctOver >= 0 ? "+" : "") + s.pctOver.toFixed(2).replace(".", ",") + "%" + (up ? " arriba del máximo" : " debajo del mínimo") + " del rango de apertura (" + fmtPx(x.low) + " a " + fmtPx(x.high) + ").";
    if (x.best) t += "\n✅ Cumple todo: volumen fuerte, historial a favor en esta acción y su peor recorrido en contra (" + String(x.hist.worstAdverse).replace(".", ",") + "%) no te habría liquidado con x" + (lev || 5) + ".";
    if (s.relVol !== null) t += "\nVolumen de la vela: " + String(s.relVol).replace(".", ",") + " veces el promedio de la mañana" + (s.relVol < 1 ? " (flojo)" : "") + ".";
    const conf = x.tags.filter(function (k) { return SETUPS[k] && SETUPS[k].dir === (up ? "alza" : "baja"); });
    if (conf.length) t += " Además venía con setup: " + conf.map(function (k) { return SETUPS[k].text; }).join("; ") + ".";
    if (x.source === "BingX") t += " (Yahoo no respondió: calculado con las velas del perpetuo de BingX.)";
    if (x.held) t += "\n📌 Ya tenés una posición abierta en " + x.ticker + ".";
    if (x.learn && x.learn.win.length) t += "\n🔥 Vienen funcionando " + x.learn.win.map(function (a) { return a.label + " (" + learn.statText(a) + ")"; }).join("; ") + ".";
    if (x.learn && x.learn.lose.length) t += "\n📉 Ojo: vienen perdiendo " + x.learn.lose.map(function (a) { return a.label + " (" + learn.statText(a) + ")"; }).join("; ") + ".";
    if (x.hist) t += "\n" + historyLine(x.hist, x.ticker, s.dir, lev);
    return t;
  });
  const f = list[0];
  const title = (list.length === 1 && f.learn && f.learn.win.length && !f.learn.lose.length ? "🔥 " : "") + (list.length === 1 && f.mark === "buena" ? "⭐ " : "") + (list.length === 1 ? f.ticker + (f.sig.dir === "largo" ? " rompió su rango hacia arriba" : " rompió su rango hacia abajo") : list.length + " acciones rompieron su rango de apertura");
  return { kind: "senal", title: title, text: lines.join("\n\n") + "\n\nEs una regla del gráfico, no una recomendación. El precio es de Yahoo y puede llegar con demora; mirá el perpetuo en BingX antes de entrar." };
}

// ================= 3. Avisos por nivel de precio (trader-alerts) =================
// Los niveles se cargan en levels.json. Si la acción tiene perpetuo en BingX, se mira el perpetuo (24/7);
// si no (por ejemplo, acciones argentinas o CEDEARs), las velas de 1 minuto de Yahoo en el horario de su mercado.
// Avisa cuando el precio CRUZA el nivel. Después espera 6 horas antes de volver a avisar el mismo nivel,
// para no repetir si el precio va y viene alrededor.
const LEVEL_TTL = 6 * 3600000;
const SEEN_GAP = 2 * 60000;

// Junta los niveles de levels.json con los que se cargan desde Telegram (/nivel), guardados en la memoria fija.
function mergeLevels(doc, botHash) {
  const levels = ((doc && doc.levels) || []).slice();
  Object.keys(botHash || {}).forEach(function (k) { try { const l = JSON.parse(botHash[k]); if (l && l.ticker) levels.push(l); } catch (e) {} });
  return { levels: levels };
}

function cleanLevels(doc, nowMs) {
  const today = ny(nowMs).date;
  const out = [];
  ((doc && doc.levels) || []).forEach(function (l) {
    if (!l || !/^[A-Z0-9.\-^=]{1,15}$/i.test(String(l.ticker || ""))) return;
    if (l.until && String(l.until) < today) return;
    ["above", "below"].forEach(function (dir) {
      const p = parseFloat(l[dir]);
      if (!(p > 0)) return;
      out.push({ ticker: String(l.ticker).toUpperCase(), dir: dir, price: p, note: l.note || "", id: "LVL|" + String(l.ticker).toUpperCase() + "|" + dir + "|" + p });
    });
  });
  return out;
}

async function bingxCloses(symbol, n) {
  const j = await getJson("https://open-api.bingx.com/openApi/swap/v3/quote/klines?symbol=" + encodeURIComponent(symbol) + "&interval=1m&limit=" + n);
  if (!j || !Array.isArray(j.data)) throw new Error((j && j.msg) || "Sin velas");
  return j.data.map(function (k) {
    if (Array.isArray(k)) return { t: +k[0], c: +k[4] };
    return { t: +(k.time != null ? k.time : k.openTime), c: +k.close };
  }).filter(function (k) { return isFinite(k.t) && k.c > 0; }).sort(function (a, b) { return a.t - b.t; });
}

// ¿Cruzó el nivel desde la revisión anterior? La revisión anterior veía hasta la vela que empezó antes de "cut".
function crossed(candles, lv, nowMs) {
  if (!candles || candles.length < 2) return { price: candles && candles.length ? candles[candles.length - 1].c : null, alert: false };
  const last = candles[candles.length - 1];
  const cut = Math.floor(nowMs / 60000) * 60000 - SEEN_GAP;
  let pi = candles.length - 2;
  while (pi >= 0 && candles[pi].t >= cut) pi--;
  const fresh = nowMs - last.t <= 5 * 60000;
  if (pi < 0 || !fresh) return { price: last.c, alert: false };
  const before = candles[pi].c;
  const since = candles.slice(pi + 1).map(function (k) { return k.c; });
  const hit = lv.dir === "above" ? before < lv.price && Math.max.apply(null, since) >= lv.price : before > lv.price && Math.min.apply(null, since) <= lv.price;
  return { price: last.c, before: before, alert: hit };
}

const refCache = {};
async function levelScan(levels, maps, nowMs) {
  const byTicker = {};
  levels.forEach(function (l) { (byTicker[l.ticker] = byTicker[l.ticker] || []).push(l); });
  const tickers = Object.keys(byTicker);
  const rows = await pool(tickers, 6, async function (t) {
    let ref = refCache[t];
    let ychart = null;
    if (!ref || nowMs - ref.at > 10 * 60000) {
      try {
        ychart = await yahooChart(t, "1d", "1m");
        const m = ychart.meta;
        ref = { at: nowMs, price: m.regularMarketPrice || m.chartPreviousClose, name: m.shortName || m.longName || t, currency: m.currency || "USD" };
        refCache[t] = ref;
      } catch (e) {
        // Si Yahoo no responde y la acción tiene perpetuo NCSK en BingX, se sigue con el perpetuo.
        if (!directPerp(maps && maps.bingx, t)) throw e;
        ref = { at: 0, price: null, name: t, currency: "USD" };
      }
    }
    const bx = maps && maps.bingx && /^[A-Z.\-]{1,6}$/.test(t) ? ((ref.price ? futures.match(maps.bingx, t, ref.price) : null) || directPerp(maps.bingx, t, ref.price)) : null;
    let candles, source;
    if (bx) { candles = await bingxCloses(bx.symbol, 8); source = "perpetuo de BingX " + bx.symbol; }
    else {
      if (!ychart) ychart = await yahooChart(t, "1d", "1m");
      candles = [];
      for (let i = 0; i < ychart.t.length; i++) if (typeof ychart.c[i] === "number") candles.push({ t: ychart.t[i] * 1000, c: ychart.c[i] });
      source = "Yahoo Finance";
    }
    return byTicker[t].map(function (lv) {
      const x = crossed(candles, lv, nowMs);
      // level: el nivel cargado; now: el precio actual.
      return Object.assign({}, lv, { level: lv.price, now: x.price, name: ref.name, currency: bx ? "USD" : ref.currency, source: source, distPct: x.price ? (x.price / lv.price - 1) * 100 : null, alert: x.alert && !wasSent(lv.id, nowMs) });
    });
  });
  const items = [], errors = [];
  rows.forEach(function (r, i) {
    if (r && r.error) { errors.push(tickers[i] + ": " + r.error); byTicker[tickers[i]].forEach(function (lv) { items.push(Object.assign({}, lv, { error: r.error })); }); }
    else if (r) Array.prototype.push.apply(items, r);
  });
  return { items: items, errors: errors };
}

function money(x, cur) {
  if (x == null) return "-";
  const s = (x >= 1 ? x.toFixed(2) : x.toPrecision(3)).replace(".", ",");
  return (cur === "ARS" ? "$" : "US$") + s;
}

function levelMessage(list) {
  const lines = list.map(function (l) {
    return (l.dir === "above" ? "▲ " : "▼ ") + l.ticker + (l.name && l.name !== l.ticker ? " (" + l.name + ")" : "") + (l.dir === "above" ? " pasó " : " perdió ") + money(l.level, l.currency) + ": ahora está en " + money(l.now, l.currency) + " (" + l.source + ")." + (l.note ? " Nota: " + l.note : "");
  });
  const f = list[0];
  const title = list.length === 1 ? f.ticker + (f.dir === "above" ? " pasó " : " perdió ") + money(f.level, f.currency) : list.length + " niveles alcanzados";
  return { kind: "nivel", title: title, text: lines.join("\n") };
}

// ================= 4. Presentaciones 8-K ante la SEC (trader-news) =================
// Lee la lista de las últimas 8-K de EDGAR (una sola consulta para todo el mercado) y avisa las de tus acciones
// que traen un punto importante. La SEC pide identificarse: conviene poner SEC_USER_AGENT en Vercel
// con "Nombre Apellido tu@email.com".
const SEC_ITEMS = {
  "1.01": "firmó un acuerdo importante", "1.02": "terminó un acuerdo importante", "1.03": "quiebra o concurso de acreedores",
  "1.05": "incidente de ciberseguridad", "2.01": "completó una compra o venta de activos", "2.02": "resultados del trimestre",
  "2.03": "tomó deuda nueva", "2.04": "le aceleraron una deuda", "2.05": "costos de reestructuración o despidos",
  "2.06": "desvalorización de activos", "3.01": "aviso de deslistado o de incumplir las reglas de la bolsa",
  "3.02": "vendió acciones no registradas", "3.03": "cambios en los derechos de los accionistas", "4.01": "cambio de auditor",
  "4.02": "los balances anteriores dejan de ser confiables", "5.01": "cambio de control", "5.02": "cambio de directores o ejecutivos",
  "5.03": "cambio de estatutos o del año fiscal", "5.07": "votación de accionistas", "7.01": "comunicación al mercado",
  "8.01": "otros hechos", "9.01": "estados financieros y anexos"
};
// Los mismos puntos importantes que marca la skill.
const SEC_IMPORTANT = { "1.03": 1, "1.05": 1, "2.02": 1, "2.04": 1, "2.06": 1, "3.01": 1, "4.02": 1, "5.01": 1, "5.02": 1 };
const SEC_FRESH = 6 * 60000;

// Identificación ante la SEC: la que cargues con /sec en el bot, o SEC_USER_AGENT en Vercel.
let secUAValue = null;
function secUA() { return secUAValue || process.env.SEC_USER_AGENT || "Radar bursatil radar-bursatil.vercel.app"; }

let cikCache = null;
async function cikMap() {
  if (cikCache && Date.now() - cikCache.at < 24 * 3600000) return cikCache.map;
  const j = await getJson("https://www.sec.gov/files/company_tickers.json", { "User-Agent": secUA() });
  const map = {};
  Object.keys(j || {}).forEach(function (k) { const r = j[k]; if (r && r.ticker) map[normTicker(r.ticker)] = { cik: String(r.cik_str).padStart(10, "0"), title: r.title }; });
  cikCache = { at: Date.now(), map: map };
  return map;
}

function decode(s) { return String(s).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&"); }

function parseCurrentFeed(xml) {
  const out = [], seen = {};
  const re = /<entry>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = re.exec(xml))) {
    const e = m[1];
    const title = decode((/<title>([\s\S]*?)<\/title>/.exec(e) || [])[1] || "");
    const cik = (/\((\d{10})\)/.exec(title) || [])[1];
    const form = (/^\s*([^\s]+)\s+-/.exec(title) || [])[1] || "";
    const link = (/<link[^>]*href="([^"]+)"/.exec(e) || [])[1] || null;
    const updated = (/<updated>([^<]+)<\/updated>/.exec(e) || [])[1];
    const summary = decode((/<summary[^>]*>([\s\S]*?)<\/summary>/.exec(e) || [])[1] || "");
    const acc = (/accession-number=([\d-]+)/.exec(e) || /AccNo:<\/b>\s*([\d-]+)/.exec(summary) || [])[1] || link;
    if (!cik || !acc || seen[acc + cik]) continue;
    seen[acc + cik] = true;
    const items = [];
    const ir = /Item\s+(\d\.\d\d)/g;
    let k;
    while ((k = ir.exec(summary))) if (items.indexOf(k[1]) === -1) items.push(k[1]);
    const name = title.replace(/^\s*[^\s]+\s+-\s+/, "").replace(/\s*\(\d{10}\).*$/, "").trim();
    out.push({ form: form, cik: cik, name: name, link: link ? decode(link) : null, updated: updated ? Date.parse(updated) : null, accession: acc, items: items });
  }
  return out;
}

async function secScan(tickers, nowMs) {
  const map = await cikMap();
  const want = {};
  tickers.forEach(function (t) { const r = map[normTicker(t)]; if (r) (want[r.cik] = want[r.cik] || []).push(t); });
  const xml = await getText("https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&company=&dateb=&owner=include&start=0&count=100&output=atom", { "User-Agent": secUA(), Accept: "application/atom+xml" });
  const all = parseCurrentFeed(xml);
  const mine = all.filter(function (f) { return want[f.cik] && /^8-K/.test(f.form); }).map(function (f) {
    const important = f.items.filter(function (i) { return SEC_IMPORTANT[i]; });
    return Object.assign(f, { tickers: want[f.cik], important: important, key: "SEC|" + f.accession });
  });
  return {
    watched: Object.keys(want).length, feed: all.length, filings: mine,
    fresh: mine.filter(function (f) { return f.important.length && f.updated && nowMs - f.updated <= SEC_FRESH && !wasSent(f.key, nowMs); })
  };
}

function secMessage(list) {
  const lines = list.map(function (f) {
    const what = f.items.filter(function (i) { return i !== "9.01"; }).map(function (i) { return SEC_ITEMS[i] || "punto " + i; });
    return (f.held ? "📌 " : "") + f.tickers.join("/") + " (" + f.name + ") presentó un " + f.form + " a las " + fmtAR(f.updated) + " de Argentina: " + what.join("; ") + "." + (f.link ? "\n" + f.link : "");
  });
  const f = list[0];
  const title = list.length === 1 ? f.tickers[0] + ": " + (SEC_ITEMS[f.important[0]] || "presentación importante") : list.length + " presentaciones importantes ante la SEC";
  return { kind: "sec", title: title, text: lines.join("\n\n") + "\n\nEs el aviso oficial de la empresa; leelo antes de operar. Puede mover el precio en segundos." };
}

// ================= Todo junto, para /api/rapid =================
// opts: { nowMs, maps, perpTickers, watchTickers, levelsDoc }
// Devuelve el detalle y los mensajes para mandar; /api/rapid manda cada mensaje y, si salió, llama a markSent(msg.keys).
async function run(opts) {
  const nowMs = opts.nowMs, now = ny(nowMs);
  const trading = isTradingDay(now.date);
  const out = { messages: [], errors: [] };
  const perp = opts.perpTickers || [];
  // Lo aprendido (ver _learn.js). Activado salvo que lo apagues con /aprendizaje no.
  const L = { state: opts.learn || null, on: !(opts.settings && opts.settings.learn === false) };

  // Setups del día: se mandan una vez, a las 9:00 de Nueva York (antes de la apertura).
  const wantSetups = trading && now.mins >= 540 && now.mins < 543;
  // Rupturas del rango: se revisan 1 y 2 minutos después de que cierra cada vela de 5 minutos.
  const wantOrb = trading && now.mins >= OPEN_MIN + OR_MIN + BAR && now.mins <= NO_ENTRY_AFTER + 3 && (now.mins % BAR === 1 || now.mins % BAR === 2);

  const tasks = [];
  if (wantSetups || wantOrb) tasks.push(dailySetups(perp, nowMs).then(function (v) { out.setups = v; }, function (e) { out.errors.push("setups: " + e.message); }));
  if (wantOrb) tasks.push(orbScan(perp, nowMs, { freshOnly: true, perps: opts.perpSymbols || {} }).then(function (v) { out.orb = v; }, function (e) { out.errors.push("rango de apertura: " + e.message); }));
  const levels = cleanLevels(opts.levelsDoc, nowMs);
  if (levels.length) tasks.push(levelScan(levels, opts.maps, nowMs).then(function (v) { out.levels = v; }, function (e) { out.errors.push("niveles: " + e.message); }));
  const secTickers = Array.from(new Set(perp.concat(opts.watchTickers || []).concat(levels.map(function (l) { return l.ticker; }))));
  secUAValue = (opts.settings && opts.settings.secUA) || null;
  if (process.env.SEC_OFF !== "1" && secTickers.length) tasks.push(secScan(secTickers, nowMs).then(function (v) { out.sec = v; }, function (e) {
    out.errors.push("SEC: " + e.message + (/403/.test(e.message) && !secUAValue && !process.env.SEC_USER_AGENT ? " (mandale al bot /sec con tu nombre y tu email)" : ""));
  }));
  await Promise.all(tasks);

  if (wantSetups && out.setups && out.setups.hits.length) {
    const key = "SETUPS|" + now.date;
    if (!wasSent(key, nowMs)) out.messages.push(Object.assign(setupsMessage(out.setups, nowMs, opts.held, L), { keys: [key], ttl: 24 * 3600000 }));
  }
  // Todos los setups del día se anotan para aprender cuáles funcionan (se evalúan al cierre, ver _learn.js).
  if (wantSetups && out.setups && out.setups.hits.length) out.setupRecords = out.setups.hits.map(function (h) { return learn.setupRecord(h, now.date); });
  if (out.orb) {
    const fresh = freshOrb(out.orb, nowMs, out.setups);
    out.orbFresh = fresh.map(function (x) { return x.key; });
    // Historial de la misma regla en cada acción que dio señal (una consulta de 60 días por acción).
    await pool(fresh, 3, async function (x) {
      try { x.hist = await orbHistory(x.ticker, x.sig.dir, nowMs); } catch (e) { x.hist = { error: String(e && e.message || e) }; }
    });
    // Marca según el historial de la regla en esa acción (con al menos 8 casos): ⭐ si viene dando positivo,
    // ⚠️ si viene dando negativo. Con el filtro activado (/filtro en Telegram), las ⚠️ no se mandan, pero se anotan
    // igual en el diario para poder comparar.
    fresh.forEach(function (x) {
      x.mark = histMark(x.hist); x.held = (opts.held || []).some(function (t) { return normTicker(t) === normTicker(x.ticker); });
      // Aprendizaje: si algún grupo de la señal viene perdiendo y ninguno ganando, no se manda (salvo que tengas posición).
      const conf = (x.tags || []).filter(function (k) { return SETUPS[k] && SETUPS[k].dir === (x.sig.dir === "largo" ? "alza" : "baja"); });
      x.learn = learn.judge(learn.orbGroups({ dir: x.sig.dir, at: x.sig.at, tags: conf, relVol: x.sig.relVol, ticker: x.ticker }), L.state && L.state.orb);
      x.muted = L.on && !x.held && x.learn.lose.length > 0 && x.learn.win.length === 0;
    });
    fresh.sort(function (a, b) { return MARK_ORDER[a.mark || "-"] - MARK_ORDER[b.mark || "-"]; });
    const filter = !!(opts.settings && opts.settings.filter);
    // Avisos de rupturas por Telegram (/rupturas): "todas", "no" o, por defecto, solo las mejores (Agus apagó el resto
    // porque se mezclaban con los avisos importantes). Las que no se avisan se siguen buscando y anotando en el
    // diario, para la página y el aprendizaje.
    const om = opts.settings && opts.settings.orbAlerts;
    const mode = om === true || om === "todas" ? "todas" : om === false || om === "no" ? "no" : "mejores";
    const levB = (opts.settings && opts.settings.lev) || 5;
    fresh.forEach(function (x) {
      x.best = isBest(x, levB);
      if (mode === "no" || (mode === "mejores" && !x.best)) x.off = true;
    });
    const out1 = function (x) { return x.off || (filter && x.mark === "mala") || x.muted; };
    const send = fresh.filter(function (x) { return !out1(x); });
    const skipped = fresh.filter(out1);
    // Botones: calcular la posición y dejar un aviso en el objetivo (llegan a /api/telegram).
    // Botón para calcular la posición con tu margen y apalancamiento (llega a /api/telegram).
    const buttons = send.slice(0, 4).map(function (x) {
      return [{ text: "🧮 Calcular " + x.ticker + (x.sig.dir === "largo" ? " (largo)" : " (corto)"), callback_data: ("c|" + x.ticker + "|" + (x.sig.dir === "largo" ? "L" : "S") + "|" + String(Math.round(x.sig.price * 100) / 100)).slice(0, 64) }];
    });
    const lev = opts.settings && opts.settings.lev;
    if (send.length) out.messages.push(Object.assign(orbMessage(send, lev), { keys: send.map(function (x) { return x.key; }), ttl: 24 * 3600000, high: true, buttons: buttons, records: send.map(function (x) { return journalRecord(x, now.date, true); }) }));
    if (skipped.length) out.journalOnly = { keys: skipped.map(function (x) { return x.key; }), ttl: 24 * 3600000, records: skipped.map(function (x) { return journalRecord(x, now.date, false); }) };
  }
  if (out.levels) {
    const hits = out.levels.items.filter(function (l) { return l.alert; });
    if (hits.length) out.messages.push(Object.assign(levelMessage(hits), { keys: hits.map(function (l) { return l.id; }), ttl: LEVEL_TTL, high: true }));
  }
  const heldSet = {};
  (opts.held || []).forEach(function (t) { heldSet[normTicker(t)] = true; });
  if (out.sec) out.sec.fresh.forEach(function (f) { f.held = f.tickers.some(function (t) { return heldSet[normTicker(t)]; }); });
  if (out.sec && out.sec.fresh.length) out.messages.push(Object.assign(secMessage(out.sec.fresh), { keys: out.sec.fresh.map(function (f) { return f.key; }), ttl: 3 * 24 * 3600000, high: true }));
  return out;
}

module.exports = {
  cikMap: cikMap, secUA: secUA,
  run: run, markSent: markSent, sessionBars: sessionBars, yahooChart: yahooChart, bingx5m: bingx5m, closeMin: closeMin, nyToUtc: nyToUtc, histMark: histMark, sent: sent, dailySetups: dailySetups, orbScan: orbScan, orbHistory: orbHistory, historyVerdict: historyVerdict, levelScan: levelScan, cleanLevels: cleanLevels, mergeLevels: mergeLevels,
  SETUPS: SETUPS, isTradingDay: isTradingDay, yahooSpark: yahooSpark, setupLearn: setupLearn, ny: ny, directPerp: directPerp, stockUniverse: stockUniverse, rankUniverse: rankUniverse, autoUniverse: autoUniverse, closeMin: closeMin, dailyCloses: dailyCloses, rsiSeries: rsiSeries,
  _test: { isBest: isBest, rsi: rsi, rsiSeries: rsiSeries, setupFacts: setupFacts, setupEvents: setupEvents, setupOdds: setupOdds, findSetups: findSetups, dailyCloses: dailyCloses, sessionBars: sessionBars, orbState: orbState, freshOrb: freshOrb, orbMessage: orbMessage, crossed: crossed, fullSessions: fullSessions, historyStats: historyStats, historyLine: historyLine, levLine: levLine, setupScore: setupScore, levelMessage: levelMessage, parseCurrentFeed: parseCurrentFeed, secMessage: secMessage, setupsMessage: setupsMessage, parseChart: parseChart, parseSpark: parseSpark, sparkCandidate: sparkCandidate, bingx5m: bingx5m, nyToUtc: nyToUtc, wasSent: wasSent, sent: sent }
};
