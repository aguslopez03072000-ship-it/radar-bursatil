// Memoria de los radares en el propio servidor: un Redis local que atiende igual que Upstash, sin tope de operaciones.
// Los radares no cambian: solo apuntan KV_REST_API_URL a esta dirección. Lo instala servidor/memoria.sh.
//
//   node memoria.js servir                 atiende en 127.0.0.1:8079 (clave: MEMORIA_TOKEN)
//   node memoria.js importar               copia todo de Upstash a la memoria local, que tiene que estar vacía, y lo compara
//   node memoria.js respaldo               guarda en Upstash una copia comprimida de todo (una sola operación por día)
//   node memoria.js restaurar              vuelve a cargar esa copia en la memoria local, que tiene que estar vacía
//
// Variables: MEMORIA_TOKEN; para los otros tres, UPSTASH_URL y UPSTASH_TOKEN. REDIS_PORT (6379) y PORT (8079) son opcionales.

const http = require("http");
const net = require("net");
const zlib = require("zlib");
const crypto = require("crypto");

const REDIS_PORT = parseInt(process.env.REDIS_PORT || "6379", 10);
const PORT = parseInt(process.env.PORT || "8079", 10);
const BACKUP = "radar:respaldo";
const MAX_BODY = 20 * 1024 * 1024;

// ---------- Cliente de Redis ----------
class RedisError extends Error {}
// Lee una respuesta completa desde la posición i: [valor, siguiente posición], o null si todavía falta una parte.
function read(buf, i) {
  const e = buf.indexOf("\r\n", i);
  if (e < 0) return null;
  const type = buf[i], line = buf.toString("utf8", i + 1, e), next = e + 2;
  if (type === 43) return [line, next];                       // +
  if (type === 45) return [new RedisError(line), next];       // -
  if (type === 58) return [parseInt(line, 10), next];         // :
  const n = parseInt(line, 10);
  if (type === 36) {                                          // $
    if (n < 0) return [null, next];
    return buf.length < next + n + 2 ? null : [buf.toString("utf8", next, next + n), next + n + 2];
  }
  if (type === 42) {                                          // *
    if (n < 0) return [null, next];
    const out = []; let p = next;
    for (let k = 0; k < n; k++) { const r = read(buf, p); if (!r) return null; out.push(r[0]); p = r[1]; }
    return [out, p];
  }
  throw new Error("Respuesta de Redis desconocida");
}
function encode(args) {
  const parts = ["*" + args.length + "\r\n"];
  args.forEach(function (a) { const s = String(a); parts.push("$" + Buffer.byteLength(s) + "\r\n" + s + "\r\n"); });
  return parts.join("");
}
let sock = null, waiting = [], chunks = [];
function connect() {
  if (sock) return sock;
  const s = net.connect(REDIS_PORT, "127.0.0.1");
  sock = s; chunks = [];
  s.setNoDelay(true);
  s.on("data", function (d) {
    if (s !== sock) return;
    chunks.push(d);
    // Las respuestas terminan siempre en \r\n: si este pedazo no termina así, falta más.
    if (d[d.length - 1] !== 10) return;
    let buf = chunks.length > 1 ? Buffer.concat(chunks) : chunks[0], i = 0;
    try {
      while (i < buf.length) { const r = read(buf, i); if (!r) break; i = r[1]; const w = waiting.shift(); if (w) w.resolve(r[0]); }
    } catch (e) { s.destroy(e); return; }
    chunks = i < buf.length ? [buf.subarray(i)] : [];
  });
  const drop = function (e) {
    if (s !== sock) return;
    sock = null; const w = waiting; waiting = [];
    w.forEach(function (x) { x.reject(e instanceof Error ? e : new Error("Se cortó la conexión con Redis")); });
  };
  s.on("error", drop); s.on("close", drop);
  return s;
}
// Manda varios comandos juntos. Un comando con error devuelve un RedisError en su lugar.
function local(list) {
  const s = connect();
  const all = list.map(function () { return new Promise(function (resolve, reject) { waiting.push({ resolve: resolve, reject: reject }); }); });
  s.write(list.map(encode).join(""));
  return Promise.all(all);
}

// ---------- Upstash ----------
async function upstash(list) {
  const url = (process.env.UPSTASH_URL || "").replace(/\/$/, "");
  if (!/^https:\/\//.test(url) && process.env.PRUEBA !== "1") throw new Error("Falta UPSTASH_URL");
  const r = await fetch(url + "/pipeline", {
    method: "POST", headers: { Authorization: "Bearer " + process.env.UPSTASH_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(list.map(function (a) { return a.map(String); })), signal: AbortSignal.timeout(60000)
  });
  const j = await r.json().catch(function () { return null; });
  if (!r.ok || !Array.isArray(j)) throw new Error("Upstash HTTP " + r.status + (j && j.error ? ": " + j.error : ""));
  return j.map(function (x) { return x.error ? new RedisError(x.error) : x.result; });
}

// ---------- Copias ----------
const READ = { string: function (k) { return ["GET", k]; }, hash: function (k) { return ["HGETALL", k]; }, list: function (k) { return ["LRANGE", k, "0", "-1"]; }, set: function (k) { return ["SMEMBERS", k]; } };
const WRITE = { string: "SET", hash: "HSET", list: "RPUSH", set: "SADD" };
function ok(x) { if (x instanceof Error) throw x; return x; }

// Todo el contenido: [{ k, type, until (vencimiento o null), v }]
async function dump(db) {
  const keys = new Set(); let cur = "0";
  do { const r = ok((await db([["SCAN", cur, "COUNT", "500"]]))[0]); cur = String(r[0]); r[1].forEach(function (k) { if (k !== BACKUP) keys.add(k); }); } while (cur !== "0");
  const list = Array.from(keys).sort(), out = [];
  for (let i = 0; i < list.length; i += 20) {
    const ks = list.slice(i, i + 20);
    const meta = await db(ks.flatMap(function (k) { return [["TYPE", k], ["PTTL", k]]; }));
    const now = Date.now();
    const items = ks.map(function (k, j) { const ttl = +ok(meta[2 * j + 1]); return { k: k, type: ok(meta[2 * j]), until: ttl >= 0 ? now + ttl : null }; })
      .filter(function (x) { return x.type !== "none"; }); // venció mientras se copiaba
    items.forEach(function (x) { if (!READ[x.type]) throw new Error("No sé copiar " + x.k + " (" + x.type + ")"); });
    if (!items.length) continue;
    const vals = await db(items.map(function (x) { return READ[x.type](x.k); }));
    items.forEach(function (x, j) { x.v = ok(vals[j]); if (x.v != null && (x.type === "string" || x.v.length)) out.push(x); });
  }
  return out;
}
async function load(items) {
  if (ok((await local([["DBSIZE"]]))[0]) !== 0) throw new Error("La memoria local no está vacía: no la piso");
  for (const x of items) {
    if (x.until && x.until <= Date.now()) continue;
    // De a partes, para que ningún comando quede enorme.
    if (x.type === "string") ok((await local([["SET", x.k, x.v]]))[0]);
    else for (let i = 0; i < x.v.length; i += 200) ok((await local([[WRITE[x.type], x.k].concat(x.v.slice(i, i + 200))]))[0]);
    if (x.until) ok((await local([["PEXPIREAT", x.k, x.until]]))[0]);
  }
}
// Compara ignorando el orden de los hash y los conjuntos.
function canon(x) {
  if (x.type === "hash") { const p = []; for (let i = 0; i < x.v.length; i += 2) p.push([x.v[i], x.v[i + 1]]); return JSON.stringify(p.sort(function (a, b) { return a[0] < b[0] ? -1 : 1; })); }
  return JSON.stringify(x.type === "set" ? x.v.slice().sort() : x.v);
}
function compare(a, b) {
  const m = new Map(b.map(function (x) { return [x.k, canon(x)]; }));
  return a.filter(function (x) { return !(x.until && x.until <= Date.now() + 1000) && m.get(x.k) !== canon(x); }).map(function (x) { return x.k; });
}

async function importar() {
  const a = await dump(upstash);
  if (!a.length) throw new Error("Upstash no devolvió ningún dato");
  await load(a);
  const bad = compare(a, await dump(local));
  if (bad.length) { await local([["FLUSHALL"]]); throw new Error("La copia no coincide en: " + bad.slice(0, 5).join(", ")); }
  console.log("Copiadas y comparadas " + a.length + " claves.");
}
async function respaldo() {
  // La historia de precios (tok:hist:) queda afuera: ocupa mucho y solo sirve para probar estrategias.
  const a = (await dump(local)).filter(function (x) { return x.k.indexOf("tok:hist:") !== 0; });
  if (!a.length) throw new Error("La memoria local está vacía: no piso el respaldo");
  const z = zlib.gzipSync(JSON.stringify({ at: Date.now(), items: a })).toString("base64");
  ok((await upstash([["SET", BACKUP, z]]))[0]);
  console.log("Respaldo de " + a.length + " claves (" + Math.round(z.length / 1024) + " KB) guardado en Upstash.");
}
async function restaurar() {
  const z = ok((await upstash([["GET", BACKUP]]))[0]);
  if (!z) throw new Error("No hay ningún respaldo en Upstash");
  const j = JSON.parse(zlib.gunzipSync(Buffer.from(z, "base64")).toString("utf8"));
  await load(j.items);
  console.log("Restauradas " + j.items.length + " claves del respaldo del " + new Date(j.at).toISOString() + ".");
}

// ---------- Servidor ----------
function servir() {
  const token = process.env.MEMORIA_TOKEN || "";
  if (token.length < 20) throw new Error("Falta MEMORIA_TOKEN");
  const want = crypto.createHash("sha256").update("Bearer " + token).digest();
  const shape = function (x) { return x instanceof Error ? { error: x.message } : { result: x }; };
  const valid = function (a) { return Array.isArray(a) && a.length > 0 && a.every(function (x) { return typeof x === "string" || typeof x === "number"; }); };
  http.createServer(function (req, res) {
    const reply = function (status, o) { const b = JSON.stringify(o); res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(b) }); res.end(b); };
    const got = crypto.createHash("sha256").update(String(req.headers.authorization || "")).digest();
    if (!crypto.timingSafeEqual(got, want)) { reply(401, { error: "No autorizado" }); req.resume(); return; }
    const parts = []; let n = 0;
    req.on("data", function (d) { n += d.length; if (n > MAX_BODY) req.destroy(); else parts.push(d); });
    req.on("end", async function () {
      try {
        let j;
        try { j = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch (e) { reply(400, { error: "JSON inválido" }); return; }
        if (req.url === "/pipeline") {
          if (!Array.isArray(j) || !j.every(valid)) { reply(400, { error: "Pedido inválido" }); return; }
          reply(200, j.length ? (await local(j)).map(shape) : []);
        } else {
          if (!valid(j)) { reply(400, { error: "Pedido inválido" }); return; }
          const r = (await local([j]))[0];
          reply(r instanceof Error ? 400 : 200, shape(r));
        }
      } catch (e) { reply(500, { error: String(e && e.message || e) }); }
    });
  }).listen(PORT, "127.0.0.1", function () { console.log("Memoria local en el puerto " + PORT); });
}

const action = { servir: servir, importar: importar, respaldo: respaldo, restaurar: restaurar }[process.argv[2]];
if (!action) { console.error("Uso: node memoria.js servir|importar|respaldo|restaurar"); process.exit(1); }
Promise.resolve().then(action).then(function () { if (action !== servir) process.exit(0); }, function (e) { console.error("Error:", e && e.message || e); process.exit(1); });
