// Preguntas de Agus a Claude sobre operaciones ("¿cómo ves un largo x3 en NVDA?"). Empieza con "_" para que no sea ruta.
// Agus pregunta desde la pestaña Claude de la página (solo en sus dispositivos, marcados con /enlace) o con /pregunta en
// el bot. La tarea programada "Preguntas a Claude" las lee de /api/demo?preguntas=1, responde en demo/respuestas.json
// y /api/rapid, cada minuto, toma las respuestas nuevas y se las manda a Agus por Telegram.

const store = require("./_store");

const KEY = "radar:preguntas";
const MAX_LEN = 800;        // largo máximo de una pregunta
const MAX_PENDING = 10;     // preguntas sin responder a la vez
const KEEP = 200;           // se guardan las últimas
const NOTIFY_TRIES = 30;    // intentos de mandar la respuesta por Telegram

function clean(s, max) { return String(s == null ? "" : s).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max); }
function arStamp(ms) {
  const p = {};
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    .formatToParts(new Date(ms)).forEach(function (x) { p[x.type] = x.value; });
  return p.year + p.month + p.day + "-" + (p.hour === "24" ? "00" : p.hour) + p.minute;
}
function cleanSources(list) {
  return (Array.isArray(list) ? list : []).map(function (x) {
    return x && /^https?:\/\//.test(String(x.url || "")) ? { name: clean(x.name || x.url, 80), url: String(x.url).slice(0, 300) } : null;
  }).filter(Boolean).slice(0, 4);
}
const VIEWS = { "a favor": "a favor", "en contra": "en contra", "depende": "depende", "con cambios": "con cambios" };

// ¿La clave es la de dueño que creó el bot con /enlace? (la misma que usa api/ticker.js)
let ownerCache = { at: 0, token: null };
async function ownerOk(given) {
  if (!given || !store.enabled()) return false;
  if (Date.now() - ownerCache.at > 60000) {
    let o = null;
    try { o = await store.getJSON("radar:owner"); } catch (e) { o = null; }
    ownerCache = { at: Date.now(), token: o && o.token || null };
  }
  return !!ownerCache.token && String(given) === ownerCache.token;
}

async function all() {
  const h = await store.hgetall(KEY);
  return Object.keys(h || {}).map(function (k) { return typeof h[k] === "string" ? store.parse(h[k]) : h[k]; })
    .filter(function (x) { return x && x.id; })
    .sort(function (a, b) { return b.at - a.at; });
}

async function add(text, from, nowMs) {
  const q = clean(text, MAX_LEN + 1);
  if (q.length < 6) throw new Error("Escribí la pregunta completa, por ejemplo: ¿cómo ves un largo x3 en NVDA?");
  if (q.length > MAX_LEN) throw new Error("La pregunta es muy larga (máximo " + MAX_LEN + " caracteres).");
  const items = await all();
  if (items.filter(function (x) { return !x.answer; }).length >= MAX_PENDING) throw new Error("Ya hay " + MAX_PENDING + " preguntas esperando respuesta. Esperá a que conteste alguna.");
  const item = { id: "p-" + arStamp(nowMs) + "-" + Math.random().toString(36).slice(2, 6), at: nowMs, q: q, from: from === "telegram" ? "telegram" : "pagina" };
  const ops = [["HSET", KEY, item.id, JSON.stringify(item)]];
  items.slice(KEEP - 1).forEach(function (x) { ops.push(["HDEL", KEY, x.id]); });
  await store.pipeline(ops);
  return item;
}

// Lo que ve cada uno: Agus, todo; cualquier otro (y la tarea de Claude), solo las preguntas sin responder.
function view(items, owner) {
  if (owner) return items.slice(0, 40).map(function (x) { return { id: x.id, at: x.at, q: x.q, answer: x.answer || null }; });
  return items.filter(function (x) { return !x.answer; }).map(function (x) { return { id: x.id, at: x.at, q: x.q }; });
}

// Toma las respuestas nuevas de demo/respuestas.json. Devuelve las que falta avisar por Telegram.
async function ingest(doc, nowMs) {
  const list = doc && Array.isArray(doc.answers) ? doc.answers : [];
  const items = await all();
  const byId = {}; items.forEach(function (x) { byId[x.id] = x; });
  const ops = [];
  list.forEach(function (a) {
    const it = a && byId[a.id];
    if (!it || it.answer) return;
    const text = clean(a.text, 4000);
    if (!text) return;
    it.answer = { at: Date.parse(a.at) || nowMs, view: VIEWS[String(a.view || "").toLowerCase()] || null, text: text, sources: cleanSources(a.sources), notified: false, tries: 0 };
    ops.push(["HSET", KEY, it.id, JSON.stringify(it)]);
  });
  if (ops.length) await store.pipeline(ops);
  return items.filter(function (x) { return x.answer && !x.answer.notified && x.answer.tries < NOTIFY_TRIES && nowMs - x.answer.at < 3 * 86400000; });
}

async function markSent(item, ok) {
  item.answer.tries = (item.answer.tries || 0) + 1;
  if (ok) item.answer.notified = true;
  await store.cmd(["HSET", KEY, item.id, JSON.stringify(item)]);
}

function message(item) {
  const head = item.answer.view ? "Mi opinión: " + item.answer.view + "." : "";
  const src = item.answer.sources && item.answer.sources.length ? "\n\nFuentes: " + item.answer.sources.map(function (s) { return s.name + " (" + s.url + ")"; }).join("; ") : "";
  return { title: "«" + (item.q.length > 140 ? item.q.slice(0, 137) + "…" : item.q) + "»", text: (head ? head + "\n\n" : "") + item.answer.text + src };
}

module.exports = { KEY: KEY, MAX_LEN: MAX_LEN, ownerOk: ownerOk, all: all, add: add, view: view, ingest: ingest, markSent: markSent, message: message };
