// Memoria fija del Radar bursátil: una base Upstash Redis conectada desde el Marketplace de Vercel.
// Vercel pone solas las variables KV_REST_API_URL y KV_REST_API_TOKEN (o UPSTASH_REDIS_REST_URL y UPSTASH_REDIS_REST_TOKEN).
// Sin esas variables todo sigue funcionando como antes, con la memoria de la función (que se borra cuando Vercel la apaga).
// El archivo empieza con "_" para que Vercel no lo publique como ruta.

function conf() {
  return {
    url: (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/$/, ""),
    token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || ""
  };
}
function enabled() { const c = conf(); return !!(c.url && c.token); }

async function post(path, body) {
  const c = conf();
  const r = await fetch(c.url + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + c.token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000)
  });
  const j = await r.json().catch(function () { return null; });
  if (!r.ok) throw new Error("Upstash HTTP " + r.status + (j && j.error ? ": " + j.error : ""));
  return j;
}

// Un comando: cmd(["SET", "clave", "valor"]) -> resultado
async function cmd(args) {
  const j = await post("", args.map(String));
  if (j && j.error) throw new Error("Upstash: " + j.error);
  return j ? j.result : null;
}
// Varios comandos en una sola llamada -> [resultado, ...]
async function pipeline(list) {
  if (!list.length) return [];
  const j = await post("/pipeline", list.map(function (a) { return a.map(String); }));
  return (j || []).map(function (x) { if (x && x.error) throw new Error("Upstash: " + x.error); return x ? x.result : null; });
}

function parse(s) { if (s == null) return null; try { return JSON.parse(s); } catch (e) { return null; } }

async function getJSON(key) { return parse(await cmd(["GET", key])); }
async function setJSON(key, val, ttlMs) { return cmd(ttlMs ? ["SET", key, JSON.stringify(val), "PX", Math.round(ttlMs)] : ["SET", key, JSON.stringify(val)]); }
// SET solo si no existe: devuelve true si la puso (sirve para "avisar una sola vez").
async function once(key, ttlMs) { return (await cmd(["SET", key, "1", "NX", "PX", Math.round(ttlMs)])) === "OK"; }
async function del(key) { return cmd(["DEL", key]); }
async function hgetall(key) {
  const a = (await cmd(["HGETALL", key])) || [];
  if (!Array.isArray(a)) return a || {};
  const o = {};
  for (let i = 0; i + 1 < a.length; i += 2) o[a[i]] = a[i + 1];
  return o;
}

// ---------- Avisos ya mandados ----------
// Cada módulo guarda en memoria lo que ya avisó. Al empezar cada revisión se completa esa memoria con lo que quedó
// guardado en la base (hydrate) y al terminar se guardan los cambios (flush). Se usa un solo hash, "radar:sent",
// con campos "PREFIJO|clave" y el valor en JSON.
const SENT = "radar:sent";
let snapshot = {};

// mems: { L: objeto, M: objeto, ... }; prune(prefijo, clave, valor) -> true si ya venció y hay que descartarlo.
async function hydrate(mems, prune) {
  if (!enabled()) return { ok: false, reason: "sin base" };
  const all = await hgetall(SENT);
  snapshot = {};
  const stale = [];
  Object.keys(all).forEach(function (f) {
    const i = f.indexOf("|"); if (i < 0) { stale.push(f); return; }
    const p = f.slice(0, i), k = f.slice(i + 1), v = parse(all[f]);
    if (!mems[p] || v == null || (prune && prune(p, k, v))) { stale.push(f); return; }
    snapshot[f] = all[f];
    if (!(k in mems[p])) mems[p][k] = v;
  });
  if (stale.length) await cmd(["HDEL", SENT].concat(stale)).catch(function () {});
  return { ok: true, loaded: Object.keys(snapshot).length, dropped: stale.length };
}

async function flush(mems) {
  if (!enabled()) return { ok: false };
  const set = [], gone = [];
  const now = {};
  Object.keys(mems).forEach(function (p) {
    Object.keys(mems[p]).forEach(function (k) { now[p + "|" + k] = JSON.stringify(mems[p][k]); });
  });
  Object.keys(now).forEach(function (f) { if (snapshot[f] !== now[f]) set.push(f, now[f]); });
  Object.keys(snapshot).forEach(function (f) { if (!(f in now)) gone.push(f); });
  const ops = [];
  if (set.length) ops.push(["HSET", SENT].concat(set));
  if (gone.length) ops.push(["HDEL", SENT].concat(gone));
  if (ops.length) await pipeline(ops);
  snapshot = now;
  return { ok: true, written: set.length / 2, deleted: gone.length };
}

module.exports = { enabled: enabled, cmd: cmd, pipeline: pipeline, getJSON: getJSON, setJSON: setJSON, once: once, del: del, hgetall: hgetall, hydrate: hydrate, flush: flush, parse: parse };
