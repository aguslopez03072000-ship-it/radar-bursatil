// Memoria fija del Radar de tokens: una base Upstash Redis (puede ser la misma del Radar bursátil; todo va con el
// prefijo "tok:"). Vercel pone solas las variables KV_REST_API_URL y KV_REST_API_TOKEN al conectar la base al proyecto
// (o UPSTASH_REDIS_REST_URL y UPSTASH_REDIS_REST_TOKEN). El archivo empieza con "_" para que Vercel no lo publique.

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
    signal: AbortSignal.timeout(6000)
  });
  const j = await r.json().catch(function () { return null; });
  if (!r.ok) throw new Error("Upstash HTTP " + r.status + (j && j.error ? ": " + j.error : ""));
  return j;
}

async function cmd(args) {
  const j = await post("", args.map(String));
  if (j && j.error) throw new Error("Upstash: " + j.error);
  return j ? j.result : null;
}
async function pipeline(list) {
  if (!list.length) return [];
  const j = await post("/pipeline", list.map(function (a) { return a.map(String); }));
  return (j || []).map(function (x) { if (x && x.error) throw new Error("Upstash: " + x.error); return x ? x.result : null; });
}

function parse(s) { if (s == null) return null; try { return JSON.parse(s); } catch (e) { return null; } }
async function getJSON(key) { return parse(await cmd(["GET", key])); }
async function setJSON(key, val, ttlMs) { return cmd(ttlMs ? ["SET", key, JSON.stringify(val), "PX", Math.round(ttlMs)] : ["SET", key, JSON.stringify(val)]); }
async function once(key, ttlMs) { return (await cmd(["SET", key, "1", "NX", "PX", Math.round(ttlMs)])) === "OK"; }
async function del(key) { return cmd(["DEL", key]); }
async function hgetall(key) {
  const a = (await cmd(["HGETALL", key])) || [];
  if (!Array.isArray(a)) return a || {};
  const o = {};
  for (let i = 0; i + 1 < a.length; i += 2) o[a[i]] = a[i + 1];
  return o;
}
async function hset(key, field, val) { return cmd(["HSET", key, field, typeof val === "string" ? val : JSON.stringify(val)]); }
async function hdel(key, fields) { return fields.length ? cmd(["HDEL", key].concat(fields)) : 0; }

module.exports = { enabled: enabled, cmd: cmd, pipeline: pipeline, parse: parse, getJSON: getJSON, setJSON: setJSON, once: once, del: del, hgetall: hgetall, hset: hset, hdel: hdel };
