// Avisos de movimientos rápidos en los futuros perpetuos de acciones de BingX, para el Radar bursátil.
// GET /api/rapid            revisa y, si hay algo nuevo, manda la notificación por ntfy
// GET /api/rapid?dry=1      revisa y devuelve el resultado sin mandar nada (para probar desde el navegador)
// GET /api/rapid?test=1     manda una notificación de prueba
// La llama cron-job.org cada minuto. Un movimiento rápido es una variación de 8% o más en los últimos
// 4 minutos (velas de 1 minuto del perpetuo). Para no repetir el aviso, solo avisa cuando la variación
// pasa a un escalón nuevo (8%, 16%, 24%...) respecto de lo que se veía en la revisión anterior.
//
// También avisa de los movimientos fuertes (los mismos que muestra la página), solo de acciones con perpetuo:
//   - en la rueda normal, acciones de Wall Street que suben o bajan 15% o más en el día (listas de Yahoo);
//   - fuera de la rueda (pre-apertura, después del cierre, noches y fines de semana), el perpetuo de las
//     acciones vigiladas contra su último cierre normal, desde 10%;
//   - bitcoin, 10% o más en 24 horas.
// Para no repetirlos, avisa la primera vez que la variación llega a 15% (o 10%) y después cada 10 puntos más,
// comparando contra lo que ya se veía antes en el día (o en las últimas dos horas, para los perpetuos).
//
// Variables de entorno en Vercel:
//   NTFY_TOPIC         nombre secreto del canal de ntfy al que está suscripto el celular
//   TELEGRAM_TOKEN     token del bot de Telegram (de BotFather)
//   TELEGRAM_CHAT_ID   chat al que manda el bot; si falta, ?test=1 lo busca y lo muestra
//   (hace falta al menos uno de los dos canales)
//   RAPID_KEY    si se define, la ruta exige ?key=<RAPID_KEY>
//   RAPID_EXTRA  tickers extra separados por coma (opcional)

const futures = require("./_futures");
const tg = require("./_telegram");
const signals = require("./_signals");
const store = require("./_store");
const journal = require("./_journal");
const learn = require("./_learn");
const demo = require("./_demo");
const carteras = require("./_carteras");
const retos = require("./_retos");
const fondeo = require("./_fondeo");
const liga = require("./_liga");
const ftmo = require("./_ftmo");
const positions = require("./_positions");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

// Acciones con perpetuo confirmado en BingX (noviembre de 2026).
const TICKERS = [
  "TSLA", "AAPL", "GOOGL", "AMZN", "META", "MSTR", "COIN", "HOOD", "INTC", "APP", "ORCL", "PLTR", "RIOT", "GME",
  "NVDA", "MRVL", "ARM", "BABA", "ASML", "CRCL", "GE", "MCD",
  "MSFT", "AVGO", "MU", "SNDK", "COST", "MDLZ", "CTAS", "GH", "COF", "KMB", "FISV", "ENPH", "ALNY", "ULTA", "GM", "MSCI",
  "PLD", "FRHC", "CCJ", "GLXY", "ONON", "ANT", "ADI",
  // Lista de seguimiento y oportunidades: se vigilan solo si tienen perpetuo (si no, quedan como "Sin contrato encontrado").
  "DELL", "ANF", "PANW", "TSM", "AMD", "LLY", "HUT", "NU", "BRK-B", "YPF", "MELI"
];
const NAMES = { ANT: "Anthropic" };

// Fuera de la rueda, además de la lista fija, se revisa TODO el universo de acciones con perpetuo en BingX
// (contratos "NCSK<TICKER>2USD"), para no perder casos como Summit Therapeutics (+70% antes de la apertura
// del 30/11/2026 por un dato clínico, con una acción que no estaba en la lista fija). Como candidatas se toman
// las que se movieron SCAN_MIN_24H% o más en las últimas 24 horas en BingX; después se comparan, como las demás,
// contra su último cierre normal (Yahoo), y solo se avisa desde 10%.
const SCAN_MIN_24H = 6, SCAN_MAX = 25;
const STOCK_PERP_RE = /^NCSK([A-Z]{1,6})\d?USD$/;
function bingxStockCandidates(map, skip) {
  if (!map) return [];
  const seen = {};
  (skip || []).forEach(function (t) { seen[String(t).toUpperCase().replace(/[.\-]/g, "")] = true; });
  const out = [];
  Object.keys(map).forEach(function (k) {
    const m = STOCK_PERP_RE.exec(k);
    if (!m || seen[m[1]]) return;
    const c = map[k];
    const ch = c.open ? (c.price / c.open - 1) * 100 : c.change24h;
    if (!isFinite(ch) || Math.abs(ch) < SCAN_MIN_24H || c.price < 1) return;
    seen[m[1]] = true;
    out.push({ ticker: m[1], ch: Math.abs(ch) });
  });
  return out.sort(function (a, b) { return b.ch - a.ch; }).slice(0, SCAN_MAX).map(function (x) { return x.ticker; });
}
const CANDLE_MIN = 1;
const MAX_TICKERS = 150; // tope de acciones vigiladas (lista fija + automática)
const REF_TTL = 10 * 60 * 1000;
const refCache = {};
const SYMBOL_OK = /^[A-Z0-9.\-]{1,10}$/;

async function getJson(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let i = 0;
  async function worker() { while (i < items.length) { const k = i++; try { out[k] = await fn(items[k]); } catch (e) { out[k] = { error: String(e && e.message || e) }; } } }
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

// Precio de referencia de la acción (último precio normal), para reconocer el contrato correcto.
async function refPrice(symbol) {
  const j = await getJson("https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(symbol) + "?range=5d&interval=1d");
  const res = j && j.chart && j.chart.result && j.chart.result[0];
  const m = (res && res.meta) || {};
  const px = typeof m.regularMarketPrice === "number" ? m.regularMarketPrice : m.chartPreviousClose;
  if (!px) throw new Error("Sin precio");
  return { price: px, name: m.shortName || m.longName || null };
}

// Sesión de Wall Street según la hora de Nueva York (sin contemplar feriados: en un feriado el último
// precio normal de Yahoo es el cierre anterior, así que la comparación igual es correcta).
function nySession(ms) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(ms));
  const get = function (t) { const p = parts.find(function (x) { return x.type === t; }); return p ? p.value : ""; };
  const wd = get("weekday"), mins = (parseInt(get("hour"), 10) % 24) * 60 + parseInt(get("minute"), 10);
  if (wd === "Sat" || wd === "Sun") return "fin de semana";
  if (mins >= 570 && mins < 960) return "rueda";
  if (mins >= 240 && mins < 570) return "pre-apertura";
  if (mins >= 960 && mins < 1200) return "después del cierre";
  return "noche";
}

// Los precios de referencia cambian poco: se guardan 10 minutos mientras la función siga activa.
async function cachedRef(symbol) {
  const c = refCache[symbol];
  const sess = nySession(Date.now());
  // Si el precio se guardó durante la rueda y la rueda ya terminó, se vuelve a pedir para tener el cierre.
  const stale = c && c.sess === "rueda" && sess !== "rueda";
  if (c && !stale && Date.now() - c.at < REF_TTL) return c.v;
  const v = await refPrice(symbol);
  refCache[symbol] = { at: Date.now(), v: v, sess: sess };
  return v;
}

// Velas de 1 minuto, de la más vieja a la más nueva: [{t, o, c}]
async function bingxCandles(symbol, n) {
  const j = await getJson("https://open-api.bingx.com/openApi/swap/v3/quote/klines?symbol=" + encodeURIComponent(symbol) + "&interval=1m&limit=" + n);
  if (!j || !Array.isArray(j.data)) throw new Error((j && j.msg) || "Sin velas");
  return normalize(j.data.map(function (k) {
    if (Array.isArray(k)) return { t: +k[0], o: +k[1], c: +k[4] };
    return { t: +(k.time != null ? k.time : k.openTime), o: +k.open, c: +k.close };
  }));
}

async function bitgetCandles(symbol, n) {
  const j = await getJson("https://api.bitget.com/api/v2/mix/market/candles?symbol=" + encodeURIComponent(symbol) + "&productType=usdt-futures&granularity=1m&limit=" + n);
  if (!j || !Array.isArray(j.data)) throw new Error((j && j.msg) || "Sin velas");
  return normalize(j.data.map(function (k) { return { t: +k[0], o: +k[1], c: +k[4] }; }));
}

function normalize(arr) {
  return arr.filter(function (k) { return isFinite(k.t) && k.o > 0 && k.c > 0; }).sort(function (a, b) { return a.t - b.t; });
}

// Mayor variación dentro de la ventana que termina en la vela "end" (incluida):
// del precio actual contra el mínimo o el máximo de la ventana (apertura de la primera vela y cierres).
function moveAt(c, end, w) {
  const start = end - w + 1;
  if (start < 0) return null;
  const now = c[end].c;
  const pts = [c[start].o];
  for (let i = start; i < end; i++) pts.push(c[i].c);
  const lo = Math.min.apply(null, pts), hi = Math.max.apply(null, pts);
  const up = (now / lo - 1) * 100, down = (now / hi - 1) * 100;
  return Math.abs(up) >= Math.abs(down) ? { pct: up, from: lo, now: now } : { pct: down, from: hi, now: now };
}

function level(pct, min) { return Math.floor(Math.abs(pct) / min) * (pct < 0 ? -1 : 1); }

// ¿Qué vio la revisión anterior? La función corre cada minuto, al empezar el minuto. La última vela (la del minuto
// en curso) tiene pocos segundos y su precio es casi igual al cierre de la vela anterior, que se cerró recién:
// esa vela anterior NO la vio la revisión de hace un minuto (para ella estaba recién empezando). Por eso, para
// decidir si un escalón es nuevo, hay que dejar afuera la vela en curso y también la anterior. Antes se dejaba
// afuera solo la vela en curso, y casi todos los cruces de umbral (los que pasan entre una revisión y la siguiente)
// se tomaban como "ya vistos" y no se avisaban (pasó con HUT +17% el 1/12/2026).
// SEEN_GAP deja afuera un minuto más, por si una revisión se salteó; la memoria de avisos mandados evita el repetido.
const SEEN_GAP = 2 * 60000;
function seenCut(nowMs) { return Math.floor(nowMs / 60000) * 60000 - SEEN_GAP; }

// Memoria de avisos mandados mientras la función siga activa: evita repetir el mismo escalón si dos revisiones
// seguidas lo ven como nuevo. Clave -> { level, at }.
const sentLevels = {};
function alreadySent(key, L, nowMs, ttl) {
  const s = sentLevels[key];
  return !!(s && nowMs - s.at < ttl && Math.sign(s.level) === Math.sign(L) && Math.abs(s.level) >= Math.abs(L));
}
function markSent(key, L, nowMs) {
  sentLevels[key] = { level: L, at: nowMs };
  Object.keys(sentLevels).forEach(function (k) { if (nowMs - sentLevels[k].at > 26 * 3600000) delete sentLevels[k]; });
}

// Hay aviso nuevo si la variación llegó a un escalón que no se veía en la revisión anterior.
// La revisión anterior veía la ventana que terminaba dos velas antes de la última (ver SEEN_GAP).
function evaluate(candles, min, w, nowMs) {
  if (!candles || candles.length < w + 1) return null;
  const last = candles[candles.length - 1];
  if (nowMs - last.t > 5 * 60000) return null; // el contrato no está operando
  const cur = moveAt(candles, candles.length - 1, w);
  const cut = seenCut(nowMs);
  let pi = candles.length - 2;
  while (pi >= 0 && candles[pi].t >= cut) pi--;
  const prev = pi >= 0 ? moveAt(candles, pi, w) : null;
  if (!cur) return null;
  const L = level(cur.pct, min);
  const P = prev ? level(prev.pct, min) : 0;
  const fresh = L !== 0 && (Math.sign(L) !== Math.sign(P) || Math.abs(L) > Math.abs(P));
  return { pct: cur.pct, from: cur.from, price: cur.now, level: L, prevLevel: P, alert: fresh };
}

function fmtPct(x) { return (x >= 0 ? "+" : "") + x.toFixed(1).replace(".", ",") + "%"; }
function fmtPx(x) { return "US$" + (x >= 100 ? x.toFixed(2) : x.toPrecision(4)).replace(".", ","); }

async function ntfy(topic, title, message, high, click) {
  const r = await fetch("https://ntfy.sh/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topic: topic, title: title, message: message, priority: high ? 5 : 4, tags: ["chart_with_upwards_trend"], click: click || undefined })
  });
  if (!r.ok) throw new Error("ntfy HTTP " + r.status);
}

// Chats que le escribieron al bot (para averiguar el TELEGRAM_CHAT_ID).
async function telegramChats(token) {
  const j = await getJson("https://api.telegram.org/bot" + token + "/getUpdates");
  const seen = {};
  ((j && j.result) || []).forEach(function (u) {
    const c = (u.message || u.edited_message || u.channel_post || {}).chat;
    if (c && c.id != null) seen[c.id] = { chatId: c.id, name: [c.first_name, c.last_name].filter(Boolean).join(" ") || c.title || c.username || null };
  });
  return Object.keys(seen).map(function (k) { return seen[k]; });
}

// Manda por todos los canales configurados; devuelve los errores (vacío si salió todo bien).
// "kind" define el encabezado en Telegram (⚡ rápido, 📊 fuerte...), para distinguir los avisos.
// Silencio (/silencio en Telegram): mientras dure, los avisos no se mandan pero cuentan como avisados.
let muteUntil = 0;
async function notify(ch, kind, title, message, high, click, buttons) {
  const errors = [];
  if (muteUntil > Date.now()) return errors;
  if (ch.topic) { try { await ntfy(ch.topic, title, message, high, click); } catch (e) { errors.push(String(e && e.message || e)); } }
  if (ch.tgToken && ch.tgChat) { try { await tg.send(ch.tgToken, ch.tgChat, kind, title, message, click, buttons); } catch (e) { errors.push(String(e && e.message || e)); } }
  return errors;
}

// ---------- Movimientos fuertes (los de la página) ----------
const STRONG_REGULAR = 15, STRONG_EXTENDED = 10, STRONG_STEP = 10, STRONG_LOOKBACK = 121;
const REGULAR_EXTRA_GAP = 3 * 60000;
const DAY_TTL = 20 * 3600000, PERP_TTL = 3 * 3600000;
const movers = require("./movers");
const preguntas = require("./_preguntas");
const espejo = require("./_espejo");
const real = require("./_real");

// Escalón de un movimiento fuerte: 0 debajo del umbral; 1 al llegar al umbral y uno más cada 10 puntos. Con signo.
function strongLevel(pct, thr, step) {
  const a = Math.abs(pct);
  if (a < thr) return 0;
  return (1 + Math.floor((a - thr) / (step || STRONG_STEP))) * (pct < 0 ? -1 : 1);
}

// Aviso nuevo si el escalón actual supera a todos los que ya se vieron antes (misma dirección).
function freshLevel(cur, prevs) {
  if (!cur) return false;
  for (const p of prevs) { if (Math.sign(p) === Math.sign(cur) && Math.abs(p) >= Math.abs(cur)) return false; }
  return true;
}

// Perpetuo contra el último cierre normal, fuera de la rueda. Usa las velas de 1 minuto de las últimas dos horas.
function evaluateStrongPerp(candles, ref, nowMs, thr, step) {
  if (!candles || candles.length < 2 || !ref) return null;
  thr = thr || STRONG_EXTENDED;
  const last = candles[candles.length - 1];
  if (nowMs - last.t > 5 * 60000) return null;
  const pct = (last.c / ref - 1) * 100;
  const L = strongLevel(pct, thr, step);
  const cut = seenCut(nowMs);
  const prevs = candles.slice(0, -1).filter(function (k) { return k.t < cut; }).map(function (k) { return strongLevel((k.c / ref - 1) * 100, thr, step); });
  return { pct: pct, price: last.c, ref: ref, level: L, alert: freshLevel(L, prevs) };
}

// Rueda normal: candidatas de las listas de Yahoo; para no repetir, se mira la variación de más temprano en el día.
async function regularStrong(maps, nowMs) {
  const lists = await Promise.all(movers.LISTS.map(function (id) { return movers.screener(id).catch(function () { return []; }); }));
  const seen = {}, cands = [];
  lists.forEach(function (qs) {
    qs.forEach(function (q) {
      const chg = movers.num(q.regularMarketChangePercent), price = movers.num(q.regularMarketPrice), cap = movers.num(q.marketCap);
      if (chg === null || Math.abs(chg) < STRONG_REGULAR || seen[q.symbol]) return;
      if (price !== null && price < movers.MIN_PRICE) return;
      if (cap !== null && cap < movers.MIN_CAP) return;
      if (!futures.isCommonStock(q.symbol)) return;
      seen[q.symbol] = true;
      if (!futures.match(maps.bingx, q.symbol, price)) return; // Agus solo quiere avisos de acciones con perpetuo en BingX
      const where = "BingX";
      cands.push({ ticker: q.symbol, name: q.shortName || q.longName || q.symbol, pct: chg, price: price, where: where });
    });
  });
  const out = await pool(cands, 6, async function (c) {
    const j = await getJson("https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(c.ticker) + "?range=1d&interval=1m");
    const res = j && j.chart && j.chart.result && j.chart.result[0];
    const prevClose = res && res.meta && res.meta.chartPreviousClose;
    const ts = (res && res.timestamp) || [];
    const closes = (res && res.indicators && res.indicators.quote && res.indicators.quote[0] && res.indicators.quote[0].close) || [];
    const L = strongLevel(c.pct, STRONG_REGULAR);
    const prevs = [];
    // En la rueda se deja más margen (5 minutos): la lista de Yahoo puede tardar un poco en mostrar la acción,
    // y si el cruce del 15% quedara dentro de lo "ya visto" no se avisaría nunca. La memoria evita el repetido.
    const cut = seenCut(nowMs) - REGULAR_EXTRA_GAP;
    if (prevClose) for (let i = 0; i < ts.length; i++) {
      if (typeof closes[i] === "number" && ts[i] * 1000 < cut) prevs.push(strongLevel((closes[i] / prevClose - 1) * 100, STRONG_REGULAR));
    }
    return Object.assign(c, { kind: "fuerte", session: "en la rueda", level: L, alert: freshLevel(L, prevs) });
  });
  return out.filter(function (x) { return x && !x.error; });
}

// Bitcoin: 10% o más en 24 horas (velas de 15 minutos del perpetuo de BingX).
async function bitcoinStrong() {
  const j = await getJson("https://open-api.bingx.com/openApi/swap/v3/quote/klines?symbol=BTC-USDT&interval=15m&limit=106");
  const c = normalize(((j && j.data) || []).map(function (k) {
    if (Array.isArray(k)) return { t: +k[0], o: +k[1], c: +k[4] };
    return { t: +(k.time != null ? k.time : k.openTime), o: +k.open, c: +k.close };
  }));
  if (c.length < 97) return null;
  const at = function (i) { return (c[i].c / c[i - 96].c - 1) * 100; };
  const n = c.length - 1;
  const pct = at(n), L = strongLevel(pct, STRONG_EXTENDED);
  const prevs = [];
  for (let i = Math.max(96, n - 8); i < n; i++) prevs.push(strongLevel(at(i), STRONG_EXTENDED));
  return { ticker: "BTC", name: "Bitcoin", kind: "fuerte", session: "en 24 horas", pct: pct, price: c[n].c, where: "BingX", level: L, alert: freshLevel(L, prevs) };
}


// ---------- Aviso una hora antes de cada reporte de la lista ----------
// Lee watchlist.json de la propia página. Si el reporte tiene hora confirmada ("hour", hora de Nueva York) usa esa;
// si no, toma 7:00 para "antes de la apertura" y 16:05 para "después del cierre". Sin horario no avisa
// (la tarea de las 9:20 ya avisa las que reportan ese día).
const REMIND_BEFORE = 60, REMIND_WINDOW = 3; // minutos
const remindSent = {}; // evita repetir el aviso mientras la función sigue activa

// Milisegundos UTC de una fecha y hora de Nueva York (contempla el horario de verano).
function nyToUtc(dateIso, hhmm) {
  const [y, m, d] = dateIso.split("-").map(Number), [h, mi] = hhmm.split(":").map(Number);
  let guess = Date.UTC(y, m - 1, d, h + 5, mi);
  for (let i = 0; i < 2; i++) {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(guess));
    const gh = parseInt(parts.find(function (x) { return x.type === "hour"; }).value, 10) % 24;
    const gm = parseInt(parts.find(function (x) { return x.type === "minute"; }).value, 10);
    guess += ((h * 60 + mi) - (gh * 60 + gm)) * 60000;
  }
  return guess;
}

function fmtAR(ms) {
  return new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
}

// Niveles de precio que Agus quiere vigilar (levels.json de la propia página).
async function loadLevels(site, nowMs) {
  if (!site) return null;
  const base = site.replace(/#.*$/, "").replace(/\/$/, "");
  return getJson(base + "/levels.json?t=" + Math.floor(nowMs / 60000));
}

// Órdenes de la cartera de prueba de Claude (demo/orders.json, ver _demo.js).
// Se lee del disco y no de la página: estos archivos ya no se publican (pedido de Agus del 29/12/2026).
const DEMO_DIR = require("path").join(__dirname, "..", "demo");
async function loadOrders(site) {
  if (!site) return null;
  return JSON.parse(await require("fs").promises.readFile(DEMO_DIR + "/orders.json", "utf8"));
}

// Operaciones propias de Claude en su examen de FTMO (demo/ftmo.json, ver _liga.js).
async function loadFtmo() { return JSON.parse(await require("fs").promises.readFile(DEMO_DIR + "/ftmo.json", "utf8")).orders; }
// Órdenes de las pruebas de 1% diario y 10% mensual (demo/retos.json, ver _retos.js).
async function loadRetos() { return JSON.parse(await require("fs").promises.readFile(DEMO_DIR + "/retos.json", "utf8")); }

// Respuestas de Claude a las preguntas de Agus (demo/respuestas.json, ver _preguntas.js).
async function loadAnswers(site) {
  if (!site) return null;
  return JSON.parse(await require("fs").promises.readFile(DEMO_DIR + "/respuestas.json", "utf8"));
}

async function loadWatchlist(site, nowMs) {
  if (!site) return [];
  const base = site.replace(/#.*$/, "").replace(/\/$/, "");
  const j = await getJson(base + "/watchlist.json?t=" + Math.floor(nowMs / 60000));
  return (j && j.items) || [];
}

function reportReminders(items, nowMs) {
  const out = [];
  (items || []).forEach(function (w) {
    const n = w.next || {};
    if (!n.date || !n.confirmed) return;
    const hour = /^\d{1,2}:\d{2}$/.test(n.hour || "") ? n.hour : n.time === "antes de la apertura" ? "07:00" : n.time === "después del cierre" ? "16:05" : null;
    if (!hour) return;
    const at = nyToUtc(n.date, hour);
    const mins = (at - nowMs) / 60000;
    const due = mins <= REMIND_BEFORE && mins > REMIND_BEFORE - REMIND_WINDOW;
    const key = w.ticker + "|" + n.date;
    out.push({ ticker: w.ticker, name: w.name, at: new Date(at).toISOString(), minutesLeft: Math.round(mins), due: due && !remindSent[key], hourNY: hour, exact: !!n.hour, time: n.time || null, quarter: n.quarter || null, expect: w.expect || "", key: key });
  });
  return out;
}


// ---------- Movimientos tras el reporte ----------
// Desde que una empresa de la lista presenta su balance y durante la conferencia (unas 3 horas; si reporta antes
// de la apertura, hasta las 9:30 de Nueva York), avisa cuando su perpetuo de BingX se mueve 7% o más contra el
// último cierre normal, y después cada 7 puntos más (14%, 21%...).
const EARN_THR = 7, EARN_STEP = 7, EARN_HOURS = 3;
function normTicker(t) { return String(t || "").toUpperCase().replace(/[.\-]/g, ""); }
function nyDate(ms) { return new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" }); }

function earningsWindows(items, nowMs) {
  const today = nyDate(nowMs), out = {};
  (items || []).forEach(function (w) {
    const n = w.next || {}, key = normTicker(w.ticker);
    let start = null, end = null;
    if (n.date === today && n.confirmed) {
      const hour = /^\d{1,2}:\d{2}$/.test(n.hour || "") ? n.hour : n.time === "antes de la apertura" ? "07:00" : n.time === "después del cierre" ? "16:05" : null;
      if (hour) {
        start = nyToUtc(today, hour) - 5 * 60000;
        end = start + EARN_HOURS * 3600000 + 5 * 60000;
        if (n.time === "antes de la apertura" || parseInt(hour, 10) < 9) end = Math.min(end, nyToUtc(today, "09:30"));
      }
    }
    // Si la tarea ya pasó el resultado a "last", el reporte fue hoy: se vigila el resto de la rueda extendida.
    // Para saber si fue antes de la apertura o después del cierre usa "last.time" o, si falta, el texto del resultado.
    if (!start && w.last && w.last.date === today) {
      const lt = w.last.time || (/antes de la apertura/i.test(w.last.text || "") ? "antes de la apertura" : /después del cierre/i.test(w.last.text || "") ? "después del cierre" : null);
      const lh = /^\d{1,2}:\d{2}$/.test(w.last.hour || "") ? w.last.hour : lt === "antes de la apertura" ? "07:00" : lt === "después del cierre" ? "16:05" : null;
      if (lh) {
        start = nyToUtc(today, lh) - 5 * 60000;
        end = start + EARN_HOURS * 3600000 + 5 * 60000;
        if (lt === "antes de la apertura" || parseInt(lh, 10) < 9) end = Math.min(end, nyToUtc(today, "09:30"));
      }
    }
    if (start && nowMs >= start && nowMs < end) out[key] = { start: new Date(start).toISOString(), end: new Date(end).toISOString(), name: w.name };
  });
  return out;
}

module.exports = async function handler(req, res) {
  const q = req.query || {};
  res.setHeader("Cache-Control", "no-store");
  // Clave de la revisión de cada minuto. Vale cualquiera de estas dos:
  //   - la de la variable RAPID_KEY de Vercel (si existe);
  //   - la creada desde el bot con /clave, guardada en la memoria fija: { key, old, active }. Mientras no está activa
  //     se acepta sin clave (y con la anterior); se activa la primera vez que llega con ?key= correcta, así cron-job.org
  //     nunca queda afuera mientras se cambia la dirección.
  {
    const given = String(q.key || "");
    const envKey = process.env.RAPID_KEY || "";
    let rk = null;
    if (store.enabled()) { try { rk = await store.getJSON("radar:rapidkey"); } catch (e) { rk = null; } }
    let allowed;
    if (rk && rk.key && given === rk.key) {
      allowed = true;
      if (!rk.active) { try { await store.setJSON("radar:rapidkey", { key: rk.key, active: true, since: Date.now() }); } catch (e) { /* se reintenta en la próxima */ } }
    } else if (envKey && given === envKey) allowed = true;
    else if (rk && rk.key && !rk.active && rk.old && given === rk.old) allowed = true;
    else if (envKey) allowed = false;
    else if (rk && rk.key) allowed = !rk.active && !rk.old && !given;
    else allowed = true;
    if (!allowed) { res.status(401).json({ error: "Falta la clave" }); return; }
  }
  const topic = process.env.NTFY_TOPIC || "";
  const host = req.headers && (req.headers["x-forwarded-host"] || req.headers.host);
  const site = host ? "https://" + host + "/#movimientos" : null;
  const ch = { topic: topic, tgToken: process.env.TELEGRAM_TOKEN || "", tgChat: process.env.TELEGRAM_CHAT_ID || "" };
  const hasChannel = !!(ch.topic || (ch.tgToken && ch.tgChat));
  const dry = q.dry === "1" || !hasChannel;
  const min = Math.max(1, Math.min(50, parseFloat(q.min || "8") || 8));
  const windowMin = Math.max(2, Math.min(60, parseInt(q.window || "4", 10) || 4));
  const w = Math.round(windowMin / CANDLE_MIN);

  if (q.test === "1") {
    if (ch.tgToken && !ch.tgChat) {
      let chats = [];
      try { chats = await telegramChats(ch.tgToken); } catch (e) { res.status(200).json({ error: "No pude leer el bot de Telegram: " + String(e && e.message || e) }); return; }
      res.status(200).json({ telegram: chats.length ? "Copiá el chatId en la variable TELEGRAM_CHAT_ID corriendo de nuevo el instalador del servidor" : "Mandale un mensaje cualquiera a tu bot en Telegram y volvé a abrir esta dirección", chats: chats });
      return;
    }
    if (!hasChannel) { res.status(400).json({ error: "Falta NTFY_TOPIC o TELEGRAM_TOKEN y TELEGRAM_CHAT_ID en el servidor" }); return; }
    const errs = await notify(ch, "prueba", "Radar bursátil", "Los avisos están funcionando.", false, site);
    res.status(200).json({ ok: !errs.length, sent: "prueba", ntfy: !!ch.topic, telegram: !!(ch.tgToken && ch.tgChat), errors: errs });
    return;
  }

  // ?check=A,B,C: dice en qué exchange tiene perpetuo cada acción, sin revisar movimientos.
  if (q.check) {
    const syms = String(q.check).split(",").map(function (s) { return s.trim().toUpperCase(); }).filter(function (s) { return SYMBOL_OK.test(s); }).slice(0, 60);
    const [mp, rf] = await Promise.all([futures.futuresMaps(), pool(syms, 10, cachedRef)]);
    const out = {};
    syms.forEach(function (t, i) {
      const r = rf[i];
      if (!r || r.error) { out[t] = { error: "Sin precio de la acción" }; return; }
      const bx = futures.match(mp.bingx, t, r.price), bg = futures.match(mp.bitget, t, r.price);
      out[t] = { price: r.price, bingx: bx ? bx.symbol + " " + bx.price : null, bitget: bg ? bg.symbol + " " + bg.price : null };
    });
    res.status(200).json({ updated: new Date().toISOString(), bingxOk: !!mp.bingx, bitgetOk: !!mp.bitget, check: out });
    return;
  }

  const extra = String(process.env.RAPID_EXTRA || "").split(",").map(function (s) { return s.trim().toUpperCase(); }).filter(function (s) { return SYMBOL_OK.test(s); });
  const fixed = Array.from(new Set(TICKERS.concat(extra)));
  const nowMs = Date.now();
  // Memoria fija (si está la base de Upstash): trae lo que ya se avisó en revisiones anteriores.
  const mems = { L: sentLevels, M: remindSent, S: signals.sent };
  let storeInfo = { ok: false, reason: store.enabled() ? null : "sin base" };
  if (store.enabled()) {
    const todayNY = nyDate(nowMs), yesterdayNY = nyDate(nowMs - 86400000);
    storeInfo = await store.hydrate(mems, function (p, k, v) {
      if (p === "L") return !v || nowMs - v.at > 26 * 3600000;
      if (p === "S") return !v || v.until < nowMs;
      if (p === "M") { const d = k.split("|")[1] || ""; return d < yesterdayNY && d < todayNY; }
      return false;
    }).catch(function (e) { return { ok: false, error: String(e && e.message || e) }; });
  }
  const session = nySession(nowMs);
  const outside = session !== "rueda";
  const nCandles = outside ? STRONG_LOOKBACK : w + 3;

  const levelsP = loadLevels(site, nowMs).catch(function () { return null; });
  const wlP = loadWatchlist(site, nowMs).catch(function () { return null; });
  const maps = await futures.futuresMaps();
  // Lista automática: además de la lista fija, todas las acciones que tienen perpetuo en BingX hoy
  // (contratos NCSK<TICKER>2USD). Así la lista no queda vieja cuando BingX suma acciones nuevas.
  // Entran las que más se operan (ver autoUniverse en _signals.js).
  const auto = await signals.autoUniverse(maps.bingx, fixed, MAX_TICKERS, nowMs);
  const base = fixed.concat(auto);
  const [refs0, wl] = await Promise.all([pool(base, 10, cachedRef), wlP]);
  // Fuera de la rueda se suman las acciones de BingX que se están moviendo, aunque no estén en la lista.
  const scanned = outside ? bingxStockCandidates(maps.bingx, base) : [];
  const refsScan = scanned.length ? await pool(scanned, 10, cachedRef) : [];
  const tickers = base.concat(scanned);
  const refs = refs0.concat(refsScan);
  const earnWin = outside ? earningsWindows(wl, nowMs) : {};

  const plan = [];
  tickers.forEach(function (t, i) {
    const ref = refs[i];
    const okRef = ref && !ref.error;
    // Agus solo opera en BingX: se vigilan únicamente las acciones con perpetuo en BingX.
    // Si Yahoo no da el precio, se usa igual el contrato NCSK<TICKER>2USD por su nombre: los movimientos rápidos
    // se miden en el propio perpetuo y no necesitan a Yahoo (los fuertes contra el cierre sí, y se saltean).
    const bx = (okRef ? futures.match(maps.bingx, t, ref.price) : null) || signals.directPerp(maps.bingx, t, okRef ? ref.price : null);
    if (!bx) { plan.push({ ticker: t, error: !maps.bingx ? "BingX no respondió" : okRef ? "Sin perpetuo en BingX" : "Sin precio de la acción" }); return; }
    plan.push({ ticker: t, name: NAMES[t] || (okRef && ref.name) || t, where: "BingX", bx: bx, ref: okRef ? ref.price : null, noYahoo: !okRef });
  });

  // Señales técnicas, niveles y presentaciones ante la SEC (ver _signals.js). Corren en paralelo con lo demás.
  const perpTickers = plan.filter(function (p) { return !p.error; }).map(function (p) { return p.ticker; });
  const perpSymbols = {};
  plan.forEach(function (p) { if (!p.error) perpSymbols[p.ticker] = p.bx.symbol; });
  // Ajustes que se cambian desde Telegram (por ejemplo /filtro). Sin la memoria fija, los de fábrica.
  const settingsP = store.enabled() ? store.getJSON("radar:settings").catch(function () { return null; }) : Promise.resolve(null);
  // Tus posiciones en BingX (solo si cargaste la clave de solo lectura). Las que reportan hoy, de watchlist.json.
  const todayNYpos = nyDate(nowMs);
  const reportsToday = (wl || []).filter(function (w) { return w.next && w.next.date === todayNYpos; }).map(function (w) { return normTicker(w.ticker); });
  const posP = positions.check(nowMs, signals.sent, reportsToday).catch(function (e) { return { enabled: true, error: String(e && e.message || e), messages: [], held: [] }; });
  const botLevelsP = store.enabled() ? store.hgetall("radar:levels").catch(function () { return {}; }) : Promise.resolve({});
  // Lo que aprendió el Radar de las señales anteriores (ver _learn.js).
  const learnP = learn.getState();
  const sigP = Promise.all([levelsP, settingsP, botLevelsP, posP, learnP]).then(function (x) {
    muteUntil = (x[1] && x[1].muteUntil) || 0;
    const levelsDoc = signals.mergeLevels(x[0], x[2]);
    const held = (x[3] && x[3].held) || [];
    return signals.run({ nowMs: nowMs, maps: maps, perpTickers: perpTickers, perpSymbols: perpSymbols, settings: x[1] || {}, learn: x[4] || null, held: held, watchTickers: (wl || []).map(function (w) { return w.ticker; }), levelsDoc: levelsDoc });
  }).catch(function (e) { return { messages: [], errors: [String(e && e.message || e)] }; });

  const strongP = Promise.all([
    outside ? Promise.resolve([]) : regularStrong(maps, nowMs).catch(function () { return []; }),
    bitcoinStrong().catch(function () { return null; })
  ]);

  const results = await pool(plan, 10, async function (p) {
    if (p.error) return p;
    const candles = await bingxCandles(p.bx.symbol, nCandles);
    const src = "BingX " + p.bx.symbol;
    const ev = evaluate(candles, min, w, nowMs);
    const out = Object.assign({ ticker: p.ticker, name: p.name, where: p.where, source: src }, ev || { idle: true });
    if (outside && earnWin[normTicker(p.ticker)]) out.earn = evaluateStrongPerp(candles, p.ref, nowMs, EARN_THR, EARN_STEP);
    else if (outside) out.strong = evaluateStrongPerp(candles, p.ref, nowMs);
    return out;
  });

  const [regular, btc] = await strongP;
  let reminders = [];
  try { reminders = wl ? reportReminders(wl, nowMs) : [{ error: "No pude leer watchlist.json" }]; } catch (e) { reminders = [{ error: String(e && e.message || e) }]; }
  // Claves para la memoria de avisos mandados (ver alreadySent).
  const today = nyDate(nowMs);
  const rapidTtl = (windowMin + 3) * 60000;
  const earn = results.filter(function (r) { return r && r.earn && r.earn.alert; }).map(function (r) {
    return { ticker: r.ticker, name: r.name, pct: r.earn.pct, price: r.earn.price, ref: r.earn.ref, key: "E|" + r.ticker, level: strongLevel(r.earn.pct, EARN_THR, EARN_STEP), ttl: PERP_TTL };
  }).filter(function (a) { return !alreadySent(a.key, a.level, nowMs, a.ttl); });
  const alerts = results.filter(function (r) { return r && r.alert; })
    .map(function (r) { return Object.assign(r, { key: "Q|" + r.ticker, ttl: rapidTtl }); })
    .filter(function (a) { return !alreadySent(a.key, a.level, nowMs, a.ttl); })
    .sort(function (a, b) { return Math.abs(b.pct) - Math.abs(a.pct); });
  const label = { "pre-apertura": "antes de la apertura", "después del cierre": "después del cierre", "noche": "a la noche (perpetuo 24/7)", "fin de semana": "en el fin de semana (perpetuo 24/7)" }[session] || session;
  const strong = regular.filter(function (x) { return x.alert; })
    .map(function (x) { return Object.assign(x, { key: "R|" + x.ticker + "|" + today, ttl: DAY_TTL }); })
    .concat(results.filter(function (r) { return r && r.strong && r.strong.alert; }).map(function (r) {
      return { ticker: r.ticker, name: r.name, kind: "fuerte", session: label, pct: r.strong.pct, price: r.strong.price, ref: r.strong.ref, where: r.where, perp: true, level: r.strong.level, key: "P|" + r.ticker, ttl: PERP_TTL };
    }))
    .concat(btc && btc.alert ? [Object.assign(btc, { key: "B|BTC", ttl: PERP_TTL })] : [])
    .filter(function (a) { return !alreadySent(a.key, a.level, nowMs, a.ttl); })
    .sort(function (a, b) { return Math.abs(b.pct) - Math.abs(a.pct); });
  // Si el mensaje salió (por al menos un canal sin error), se anotan los escalones avisados.
  function remember(list, errs, total) { if (errs.length < total) list.forEach(function (a) { markSent(a.key, a.level, nowMs); }); }
  const nChannels = (ch.topic ? 1 : 0) + (ch.tgToken && ch.tgChat ? 1 : 0);

  let sent = false, sendError = null;
  const errsAll = [];
  // Los movimientos fuertes y los rápidos van en mensajes separados, cada uno con su encabezado.
  if (strong.length && !dry) {
    const lines = strong.slice(0, 8).map(function (a) {
      let t = a.ticker + (a.name && a.name !== a.ticker ? " (" + a.name + ")" : "") + " " + fmtPct(a.pct) + " " + a.session + ", a " + fmtPx(a.price);
      if (a.perp) t += " en el perpetuo contra el cierre de " + fmtPx(a.ref);
      return t + ". Futuro en " + a.where + ".";
    });
    const f = strong[0];
    const title = strong.length === 1 ? f.ticker + " " + fmtPct(f.pct) + " " + f.session : strong.length + " acciones con movimientos fuertes";
    const errs = await notify(ch, f.ticker === "BTC" && strong.length === 1 ? "bitcoin" : "fuerte", title, lines.join("\n"), true, site);
    remember(strong.slice(0, 8), errs, nChannels);
    Array.prototype.push.apply(errsAll, errs);
    sent = true;
  }
  if (alerts.length && !dry) {
    const lines = alerts.slice(0, 8).map(function (a) {
      return a.ticker + " (" + a.name + ") " + fmtPct(a.pct) + " en " + windowMin + " min: de " + fmtPx(a.from) + " a " + fmtPx(a.price) + ". Futuro en " + a.where + ".";
    });
    const f = alerts[0];
    const title = alerts.length === 1 ? f.ticker + " " + fmtPct(f.pct) + " en " + windowMin + " minutos" : alerts.length + " acciones con movimientos rápidos";
    const errs = await notify(ch, "rapido", title, lines.join("\n"), alerts.some(function (a) { return Math.abs(a.pct) >= 2 * min; }), site);
    remember(alerts.slice(0, 8), errs, nChannels);
    Array.prototype.push.apply(errsAll, errs);
    sent = true;
  }
  if (earn.length && !dry) {
    const lines = earn.map(function (a) {
      return a.ticker + " (" + a.name + ") " + fmtPct(a.pct) + " después de su reporte: el perpetuo de BingX está en " + fmtPx(a.price) + " contra el cierre de " + fmtPx(a.ref) + ".";
    });
    const f = earn[0];
    const title = earn.length === 1 ? f.ticker + " " + fmtPct(f.pct) + " tras el reporte" : earn.length + " acciones se mueven tras su reporte";
    const errs = await notify(ch, "post", title, lines.join("\n"), true, site);
    remember(earn, errs, nChannels);
    Array.prototype.push.apply(errsAll, errs);
    sent = true;
  }
  for (const r of reminders) {
    if (!r.due || dry) continue;
    const when = (r.time ? r.time + ", " : "") + (r.exact ? "a las " : "alrededor de las ") + r.hourNY + " de Nueva York (" + fmtAR(Date.parse(r.at)) + " de Argentina)";
    let body = r.name + " presenta su balance" + (r.quarter ? " del " + r.quarter : "") + " hoy " + when + ".";
    if (r.expect) body += "\n\nQué espera el mercado: " + (r.expect.length > 600 ? r.expect.slice(0, 600) + "…" : r.expect);
    const errs = await notify(ch, "previa", r.ticker + " reporta en 1 hora", body, false, site);
    if (!errs.length) remindSent[r.key] = true;
    Array.prototype.push.apply(errsAll, errs);
    sent = true;
  }
  const sig = await sigP;
  const sigSite = site ? site.replace(/#.*$/, "") + "#senales" : null;
  const journalErrs = [];
  for (const m of sig.messages) {
    if (dry) break;
    const errs = await notify(ch, m.kind, m.title, m.text, !!m.high, sigSite, m.buttons);
    if (errs.length < nChannels) {
      signals.markSent(m.keys, nowMs, m.ttl);
      if (m.records) await journal.record(m.records, nowMs).catch(function (e) { journalErrs.push(String(e && e.message || e)); });
    }
    Array.prototype.push.apply(errsAll, errs);
    sent = true;
  }
  // Avisos sobre tus posiciones abiertas.
  const pos = await posP;
  for (const m of pos.messages || []) {
    if (dry) break;
    const errs = await notify(ch, m.kind, m.title, m.text, !!m.high, null);
    if (errs.length < nChannels) m.keys.forEach(function (k, i) { signals.markSent([k], nowMs, m.ttls[i]); });
    Array.prototype.push.apply(errsAll, errs);
    sent = true;
  }
  // Señales filtradas por historial en contra: no se mandan, pero se anotan en el diario.
  if (sig.journalOnly && !dry) {
    signals.markSent(sig.journalOnly.keys, nowMs, sig.journalOnly.ttl);
    await journal.record(sig.journalOnly.records, nowMs).catch(function (e) { journalErrs.push(String(e && e.message || e)); });
  }
  // Setups del día: se anotan para aprender cuáles funcionan.
  if (sig.setupRecords && !dry) await learn.recordSetups(sig.setupRecords, nowMs).catch(function (e) { journalErrs.push("Aprendizaje: " + String(e && e.message || e)); });
  // Diario: después del cierre evalúa las señales del día y manda el resumen (y el semanal, el último día hábil).
  let jt = { messages: [] };
  if (!dry) {
    const st = (await settingsP) || {};
    try { jt = await journal.tick(nowMs, perpSymbols, st.lev || 5, { learnOn: st.learn !== false }); } catch (e) { journalErrs.push(String(e && e.message || e)); }
    if (jt.learnError) journalErrs.push("Aprendizaje: " + jt.learnError);
    for (const m of jt.messages) {
      if (!(await store.once(m.onceKey, 3 * 86400000).catch(function () { return false; }))) continue;
      const errs = await notify(ch, m.kind, m.title, m.text, false, sigSite);
      if (errs.length >= nChannels) await store.del(m.onceKey).catch(function () {});
      Array.prototype.push.apply(errsAll, errs);
      sent = true;
    }
  }
  // Cartera de prueba de Claude: ejecuta sus órdenes, la valúa y avisa cada operación.
  let dm = null;
  if (!dry && store.enabled()) {
    try {
      const orders = await loadOrders(site).catch(function () { return null; });
      // La cartera opera y se valúa con el precio de este momento, no con el listado guardado de hasta 10 minutos.
      const dmMaps = await futures.futuresMaps(5000);
      dm = await demo.step({ nowMs: nowMs, maps: dmMaps, orders: orders, lessonsFile: DEMO_DIR + "/aprendizaje.md" });
      const demoSite = site ? site.replace(/#.*$/, "") + "#claude" : null;
      // Cada operación tiene que llegar: si Telegram falla, o si los avisos están en silencio (/silencio), el aviso
      // queda en una cola y sale en la próxima revisión que pueda mandarlo (se descarta tras 30 intentos fallidos).
      const OUT = "radar:demo:outbox";
      let queued = [];
      try { const r = await store.pipeline([["LRANGE", OUT, "0", "-1"], ["DEL", OUT]]); queued = ((r && r[0]) || []).map(store.parse).filter(Boolean); } catch (e) { queued = []; }
      const keep = [];
      for (const m of queued.concat(dm.messages)) {
        if (muteUntil > Date.now()) { keep.push(m); continue; }
        const late = m.queuedAt && Date.now() - m.queuedAt > 3 * 60000 ? "\n\n(Aviso demorado: la operación fue a las " + fmtAR(m.queuedAt) + ".)" : "";
        const errs = await notify(ch, m.kind, m.title, m.text + late, false, demoSite);
        if (errs.length >= nChannels) { m.tries = (m.tries || 0) + 1; if (m.tries < 30) keep.push(m); }
        Array.prototype.push.apply(errsAll, errs);
        sent = true;
      }
      if (keep.length) await store.cmd(["RPUSH", OUT].concat(keep.map(function (m) { if (!m.queuedAt) m.queuedAt = nowMs; return JSON.stringify(m); }))).catch(function () {});
    } catch (e) { journalErrs.push("Cartera de Claude: " + String(e && e.message || e)); }
    // Copia de la cartera en la cuenta demo de BingX de Agus (solo si cargó BINGX_DEMO_KEY y BINGX_DEMO_SECRET).
    if (dm && await espejo.enabled().catch(function () { return false; })) {
      try {
        const em = await espejo.step(dm.positionsList, nowMs);
        // La página se queda con el precio al que ejecutó BingX demo, para que coincidan.
        let used = {};
        try { used = await demo.applyFills(em.fills, nowMs); } catch (e) { journalErrs.push("Precio de BingX demo: " + String(e && e.message || e)); }
        em.messages.forEach(function (m) {
          const u = m.fill && used[m.fill];
          if (u) m.text += u.kind === "exit" ? " En la Cartera de Claude también la cerré, al mismo precio: resultado " + demo.sgnUsd(u.pnl) + "." : u.kind === "close" ? " La página quedó con ese precio de salida: resultado " + demo.sgnUsd(u.pnl) + "." : " La página quedó con ese precio de entrada.";
        });
        for (const m of em.messages) {
          let ok = false;
          if (ch.tgToken && ch.tgChat) { try { await tg.send(ch.tgToken, ch.tgChat, "espejo", m.title, m.text, null); sent = true; ok = true; } catch (e) { errsAll.push(String(e && e.message || e)); } }
          // Si Telegram no responde, el aviso va a la misma cola que los de la cartera y sale en la próxima revisión.
          if (!ok) await store.cmd(["RPUSH", "radar:demo:outbox", JSON.stringify({ kind: "espejo", title: m.title, text: m.text, queuedAt: nowMs })]).catch(function () {});
        }
        if (em.error) journalErrs.push(em.error);
        const ea = await espejo.audit(dm.positionsList, nowMs).catch(function () { return { messages: [] }; });
        for (const m of ea.messages) {
          let ok = false;
          if (ch.tgToken && ch.tgChat) { try { await tg.send(ch.tgToken, ch.tgChat, "espejo", m.title, m.text, null); sent = true; ok = true; } catch (e) { errsAll.push(String(e && e.message || e)); } }
          if (!ok) await store.cmd(["RPUSH", "radar:demo:outbox", JSON.stringify({ kind: "espejo", title: m.title, text: m.text, queuedAt: nowMs })]).catch(function () {});
        }
      } catch (e) { journalErrs.push("BingX demo: " + String(e && e.message || e)); }
    }
    // Copia en la cuenta REAL de BingX (plata de verdad; ver _real.js). Avisa siempre, aunque los avisos estén en silencio.
    if (dm && await real.enabled().catch(function () { return false; })) {
      try {
        const rm = await real.step(dm.positionsList, dm.equity, nowMs);
        for (const m of rm.messages) {
          let ok = false;
          if (ch.tgToken && ch.tgChat) { try { await tg.send(ch.tgToken, ch.tgChat, "real", m.title, m.text, null); sent = true; ok = true; } catch (e) { errsAll.push(String(e && e.message || e)); } }
          if (!ok) await store.cmd(["RPUSH", "radar:demo:outbox", JSON.stringify({ kind: "real", title: m.title, text: m.text, queuedAt: nowMs })]).catch(function () {});
        }
        if (rm.error) journalErrs.push(rm.error);
      } catch (e) { journalErrs.push("BingX real: " + String(e && e.message || e)); }
      await real.bench(dm.benchPx, nowMs).catch(function (e) { journalErrs.push("Comparación de BingX real: " + String(e && e.message || e)); });
      const sn = await real.snapshot(nowMs).catch(function () { return { messages: [] }; });
      const ra = await real.audit(dm.positionsList, nowMs).catch(function () { return { messages: [] }; });
      const rd = await real.daily(nowMs).catch(function (e) { journalErrs.push("Resumen de BingX real: " + String(e && e.message || e)); return { messages: [] }; });
      for (const m of (sn.messages || []).concat(ra.messages || [], rd.messages || [])) {
        let ok = false;
        if (ch.tgToken && ch.tgChat) { try { await tg.send(ch.tgToken, ch.tgChat, "real", m.title, m.text, null); sent = true; ok = true; } catch (e) { errsAll.push(String(e && e.message || e)); } }
        if (!ok) await store.cmd(["RPUSH", "radar:demo:outbox", JSON.stringify({ kind: "real", title: m.title, text: m.text, queuedAt: nowMs })]).catch(function () {});
      }
    }
    // Respuestas a las preguntas de Agus: llegan aunque los avisos estén en silencio, porque las pidió él.
    try {
      const doc = await loadAnswers(site).catch(function () { return null; });
      const fresh = await preguntas.ingest(doc, nowMs);
      for (const it of fresh) {
        const m = preguntas.message(it);
        let ok = false;
        if (ch.tgToken && ch.tgChat) { try { await tg.send(ch.tgToken, ch.tgChat, "respuesta", m.title, m.text, site ? site.replace(/#.*$/, "") + "#claude" : null); ok = true; } catch (e) { errsAll.push(String(e && e.message || e)); } }
        await preguntas.markSent(it, ok);
        if (ok) sent = true;
      }
    } catch (e) { journalErrs.push("Preguntas a Claude: " + String(e && e.message || e)); }
    // Carteras de comparación: van al final para no demorar a la principal ni a sus copias en BingX.
    try {
      const cm = await carteras.step({ nowMs: Date.now(), maps: await futures.futuresMaps(20000) });
      cm.errors.forEach(function (e) { journalErrs.push("Carteras de comparación: " + e); });
      // El resumen semanal sale por la misma cola que los avisos de la principal (respeta /silencio).
      for (const m of cm.messages) await store.cmd(["RPUSH", "radar:demo:outbox", JSON.stringify(m)]);
    } catch (e) { journalErrs.push("Carteras de comparación: " + String(e && e.message || e)); }
    // Pruebas de 1% diario y 10% mensual: aisladas, sin avisos por Telegram y sin relación con BingX demo ni real (ver _retos.js).
    try { (await retos.step({ nowMs: Date.now(), maps: await futures.futuresMaps(20000), doc: await loadRetos().catch(function () { return null; }) })).errors.forEach(function (e) { journalErrs.push("Prueba de " + e); }); }
    catch (e) { journalErrs.push("Pruebas de 1% y 10%: " + String(e && e.message || e)); }
    // Prueba de fondeo: aislada, sin avisos por Telegram y sin relación con BingX demo ni real (ver _fondeo.js).
    try { (await fondeo.step({ nowMs: Date.now(), maps: await futures.futuresMaps(20000) })).errors.forEach(function (e) { journalErrs.push("Prueba de fondeo: " + e); }); }
    catch (e) { journalErrs.push("Prueba de fondeo: " + String(e && e.message || e)); }
    // Competencia de estrategias de fondeo: dinero ficticio, sin avisos y sin pedidos por minuto a BingX (ver _liga.js).
    try {
      // La cuenta "Cartera de Claude" de la competencia mira lo que la Cartera tiene abierto. Solo lectura.
      const cart = await store.getJSON(demo.KEY).catch(function () { return null; });
      (await liga.step({ nowMs: Date.now(), maps: await futures.futuresMaps(20000), claude: cart && cart.positions ? { equity: demo.core.equity(cart), positions: cart.positions } : null, orders: await loadFtmo().catch(function () { return null; }) })).errors.forEach(function (e) { journalErrs.push("Competencia de fondeo: " + e); }); }
    catch (e) { journalErrs.push("Competencia de fondeo: " + String(e && e.message || e)); }
    // Copia del examen de FTMO en su cuenta de prueba (cTrader). Apagada hasta que Agus la prende; sin avisos (ver _ftmo.js).
    try { (await ftmo.step({ nowMs: Date.now() })).errors.forEach(function (e) { journalErrs.push("Copia en FTMO: " + e); }); }
    catch (e) { journalErrs.push("Copia en FTMO: " + String(e && e.message || e)); }
  }
  if (errsAll.length) sendError = errsAll.join("; ");

  // Qué salió mal en esta revisión (para el control de fallas de /api/health).
  const problems = [];
  if (!maps.bingx) problems.push("BingX no respondió" + (maps.bingxError ? " (" + maps.bingxError + ")" : ""));
  const refErr = refs0.filter(function (r) { return !r || r.error; }).length;
  if (refErr > base.length / 2) problems.push("Yahoo no dio precio para " + refErr + " de " + base.length + " acciones (los movimientos rápidos siguen con el perpetuo)");
  (sig.errors || []).forEach(function (e) { problems.push(e); });
  journalErrs.forEach(function (e) { problems.push("Diario: " + e); });
  if (pos.error) problems.push("Posiciones de BingX: " + pos.error);
  if (sendError) problems.push("Telegram: " + sendError);
  if (storeInfo && storeInfo.error) problems.push("Memoria: " + storeInfo.error);
  // Solo las fallas importantes cuentan para el control de fallas. Las de partes extra (SEC, setups, niveles,
  // diario) se ven en /estado pero no disparan alertas.
  const critical = problems.filter(function (p) { return !/^(SEC|setups|niveles|rango de apertura|Diario)/i.test(p); });
  if (store.enabled()) {
    try {
      await store.flush(mems);
      await store.pipeline([
        ["SET", "radar:lastRun", JSON.stringify({ at: nowMs, session: session, problems: problems, critical: critical, sent: sent, dry: dry }), "PX", 7 * 86400000],
        critical.length ? ["INCR", "radar:errStreak"] : ["DEL", "radar:errStreak"]
      ]);
    } catch (e) { storeInfo = Object.assign({}, storeInfo, { error: String(e && e.message || e) }); }
  }

  res.status(200).json({
    updated: new Date(nowMs).toISOString(),
    session: session,
    min: min, windowMin: windowMin, dry: dry, topicSet: !!topic, telegramSet: !!(ch.tgToken && ch.tgChat),
    bingxOk: !!maps.bingx, bitgetOk: !!maps.bitget, bingxError: maps.bingxError, bitgetError: maps.bitgetError,
    alerts: alerts, strong: strong, sent: sent, sendError: sendError,
    regularCandidates: regular, bitcoin: btc, reminders: reminders, earningsWindows: earnWin, earnings: earn, scanned: scanned,
    items: results,
    problems: problems, store: storeInfo, positions: pos.enabled ? { count: (pos.positions || []).length, error: pos.error || null, messages: (pos.messages || []).map(function (m) { return m.text; }) } : { enabled: false }, journal: { evaluated: jt.evaluated || 0, messages: jt.messages.map(function (m) { return m.title; }) }, demo: dm ? { equity: dm.equity, positions: dm.positions, pending: dm.pending, messages: dm.messages.map(function (m) { return m.title; }) } : null,
    signals: {
      messages: sig.messages.map(function (m) { return { kind: m.kind, title: m.title, text: m.text }; }),
      errors: sig.errors,
      setups: sig.setups || null,
      orb: sig.orb ? { active: sig.orb.active, reason: sig.orb.reason, triggered: (sig.orb.items || []).filter(function (r) { return r && (r.long || r.short); }).map(function (r) { return { ticker: r.ticker, high: r.high, low: r.low, long: r.long, short: r.short }; }), fresh: sig.orbFresh } : null,
      levels: sig.levels || null,
      sec: sig.sec ? { watched: sig.sec.watched, feed: sig.sec.feed, filings: sig.sec.filings } : null
    }
  });
};

module.exports._test = { bingxStockCandidates: bingxStockCandidates, earningsWindows: earningsWindows, nyToUtc: nyToUtc, reportReminders: reportReminders, moveAt: moveAt, evaluate: evaluate, level: level, strongLevel: strongLevel, freshLevel: freshLevel, evaluateStrongPerp: evaluateStrongPerp, nySession: nySession, seenCut: seenCut, alreadySent: alreadySent, markSent: markSent };
module.exports.TICKERS = TICKERS;
