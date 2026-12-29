// Servidor propio de los radares: hace lo que antes hacía Vercel (páginas, funciones de /api y revisión de cada minuto).
// Uso: node servidor/servidor.js <bursatil|tokens>
// Se corre un proceso por radar, porque cada uno tiene su bot y sus claves. Ver servidor/README.md.
// Variables propias: PORT, PUBLIC_HOST (dirección pública, sin https://) y REVISAR=no (apaga la revisión de cada minuto).
// No usa ningún paquete: solo Node 20 o más nuevo.

const http = require("http");
const fs = require("fs");
const path = require("path");

const SITES = {
  bursatil: { root: path.join(__dirname, ".."), port: 8081, job: rapidJob },
  tokens: { root: path.join(__dirname, "..", "tokens"), port: 8082, job: scanJob }
};
const NAME = process.argv[2];
const SITE = SITES[NAME];
if (!SITE) { console.error("Falta decir qué radar: bursatil o tokens"); process.exit(1); }
const ROOT = fs.realpathSync(SITE.root);
const PORT = parseInt(process.env.PORT || "", 10) || SITE.port;
const HOST = process.env.PUBLIC_HOST || "";
const MAX_BODY = 1024 * 1024;

const TYPES = {
  ".html": "text/html; charset=utf-8", ".json": "application/json; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".jpg": "image/jpeg",
  ".webmanifest": "application/manifest+json; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".txt": "text/plain; charset=utf-8"
};

// ---------- Funciones de /api ----------
function queryOf(u) {
  const q = {};
  for (const k of new Set(u.searchParams.keys())) { const v = u.searchParams.getAll(k); q[k] = v.length > 1 ? v : v[0]; }
  return q;
}
// La función de /api/<nombre>, o null. Los archivos que empiezan con "_" no se publican (igual que en Vercel).
function apiFile(name) {
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(name)) return null;
  const f = path.join(ROOT, "api", name + ".js");
  return fs.existsSync(f) ? f : null;
}
// Corre una función con la misma forma que le daba Vercel y devuelve { status, headers, body }.
function run(file, req) {
  return new Promise(function (resolve, reject) {
    const out = { status: 200, headers: {}, body: Buffer.alloc(0) };
    let done = false;
    function finish(body) { if (done) return res; done = true; if (body != null) out.body = Buffer.isBuffer(body) ? body : Buffer.from(String(body)); resolve(out); return res; }
    const res = {
      setHeader: function (k, v) { out.headers[k.toLowerCase()] = v; return res; },
      status: function (n) { out.status = n; return res; },
      json: function (o) { if (!out.headers["content-type"]) out.headers["content-type"] = "application/json; charset=utf-8"; return finish(JSON.stringify(o)); },
      send: function (b) { if (b && typeof b === "object" && !Buffer.isBuffer(b)) return res.json(b); return finish(b); },
      end: finish
    };
    Promise.resolve().then(function () { return require(file)(req, res); })
      .then(function () { if (!done) reject(new Error("La función terminó sin responder")); }, reject);
  });
}

// Guarda un rato las respuestas con s-maxage, como hacía la red de Vercel. Así varias visitas no repiten el trabajo.
const cache = new Map();
const CACHE_MAX = 300, CACHE_MAX_BYTES = 2 * 1024 * 1024;
function cacheTtl(out) {
  const cc = String(out.headers["cache-control"] || "");
  if (out.status !== 200 || /no-store|private/.test(cc)) return 0;
  const m = /s-maxage=(\d+)/.exec(cc);
  return m ? Math.min(parseInt(m[1], 10), 86400) * 1000 : 0;
}
async function api(file, req, key) {
  const cacheable = req.method === "GET" || req.method === "HEAD";
  if (cacheable) {
    const c = cache.get(key);
    if (c && c.until > Date.now()) return c.out;
    cache.delete(key);
  }
  const out = await run(file, req);
  const ttl = cacheable ? cacheTtl(out) : 0;
  if (ttl && out.body.length <= CACHE_MAX_BYTES) {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(key, { until: Date.now() + ttl, out: out });
  }
  return out;
}

function readBody(req) {
  return new Promise(function (resolve, reject) {
    const parts = []; let n = 0;
    req.on("data", function (b) { n += b.length; if (n > MAX_BODY) { reject(Object.assign(new Error("Pedido demasiado grande"), { status: 413 })); req.destroy(); } else parts.push(b); });
    req.on("end", function () {
      const s = Buffer.concat(parts).toString("utf8");
      if (/json/.test(req.headers["content-type"] || "") && s) {
        try { resolve(JSON.parse(s)); } catch (e) { reject(Object.assign(new Error("JSON inválido"), { status: 400 })); }
      } else resolve(s);
    });
    req.on("error", reject);
  });
}

// ---------- Archivos de la página ----------
// Nunca se publican archivos ocultos (.git, claves), el código de /api ni esta carpeta.
// En el bursátil se publica solo esta lista: lo que usan la página y los avisos. Las instrucciones, órdenes, respuestas y
// avisos quedan adentro. Si la página necesita un archivo nuevo, hay que sumarlo acá.
const PUBLIC = NAME === "bursatil" ? ["index.html", "data.json", "movers.json", "watchlist.json", "levels.json", "btc.json", "manifest.webmanifest", "icon-192.png", "icon-512.png"] : null;
function staticFile(pathname) {
  let p;
  try { p = decodeURIComponent(pathname); } catch (e) { return null; }
  if (p.indexOf("\0") >= 0) return null;
  const parts = p.split("/").filter(Boolean);
  if (parts.some(function (x) { return x[0] === "."; }) || parts.some(function (x) { return x === "api" || x === "servidor" || x === "node_modules"; })) return null;
  if (PUBLIC && parts.length && PUBLIC.indexOf(parts.join("/")) < 0) return null;
  let f = path.join.apply(path, [ROOT].concat(parts));
  try {
    if (fs.statSync(f).isDirectory()) f = path.join(f, "index.html");
    const real = fs.realpathSync(f);
    if (real !== ROOT && real.indexOf(ROOT + path.sep) !== 0) return null;
    const st = fs.statSync(real);
    return st.isFile() ? { file: real, st: st } : null;
  } catch (e) { return null; }
}

// ---------- Pedidos ----------
let active = 0, closing = false;
async function handle(req, res) {
  const u = new URL(req.url, "http://local");
  const head = req.method === "HEAD";
  const m = /^\/api\/([^/]+)\/?$/.exec(u.pathname);
  if (m) {
    const file = apiFile(m[1]);
    if (!file) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); res.end("No existe"); return; }
    const headers = Object.assign({}, req.headers);
    // La dirección pública es siempre la configurada: no se le cree a lo que mande el visitante.
    if (HOST) { headers.host = HOST; headers["x-forwarded-host"] = HOST; } else delete headers["x-forwarded-host"];
    const body = req.method === "GET" || head ? undefined : await readBody(req);
    const out = await api(file, { method: req.method, url: req.url, headers: headers, query: queryOf(u), body: body }, u.pathname + u.search);
    res.writeHead(out.status, Object.assign({ "content-length": out.body.length }, out.headers));
    res.end(head ? undefined : out.body);
    return;
  }
  if (req.method !== "GET" && !head) { res.writeHead(405); res.end(); return; }
  const s = staticFile(u.pathname);
  if (!s) { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); res.end("No existe"); return; }
  const tag = '"' + s.st.size.toString(36) + "-" + Math.round(s.st.mtimeMs).toString(36) + '"';
  const h = { "content-type": TYPES[path.extname(s.file).toLowerCase()] || "application/octet-stream", "cache-control": "public, max-age=0, must-revalidate", etag: tag };
  if (req.headers["if-none-match"] === tag) { res.writeHead(304, h); res.end(); return; }
  const data = await fs.promises.readFile(s.file);
  h["content-length"] = data.length;
  res.writeHead(200, h);
  res.end(head ? undefined : data);
}

const server = http.createServer(function (req, res) {
  active++;
  res.on("close", function () { active--; });
  handle(req, res).catch(function (e) {
    console.error(req.method, String(req.url).split("?")[0], String(e && e.stack || e));
    if (!res.headersSent) res.writeHead(e && e.status || 500, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: e && e.status ? e.message : "Error interno" }));
  });
});

// ---------- Revisión de cada minuto (antes la pedía cron-job.org) ----------
async function rapidJob() {
  let key = process.env.RAPID_KEY || "";
  const store = require(path.join(ROOT, "api", "_store.js"));
  if (!key && store.enabled()) { const rk = await store.getJSON("radar:rapidkey"); key = rk && rk.key || ""; }
  return { file: apiFile("rapid"), query: key ? { key: key } : {} };
}
async function scanJob() { return { file: apiFile("scan"), query: { key: process.env.SCAN_KEY || "" } }; }

const STUCK_MS = 5 * 60000; // una revisión normal tarda segundos
let running = false, startedAt = 0, lastBad = "";
async function tick() {
  if (closing) return;
  if (running) {
    if (Date.now() - startedAt > STUCK_MS) { console.error("La revisión quedó trabada: se reinicia el servicio"); process.exit(1); }
    console.error("La revisión anterior sigue en curso: se saltea este minuto"); return;
  }
  running = true;
  const t0 = startedAt = Date.now();
  let bad = "";
  try {
    const job = await SITE.job();
    const out = await run(job.file, { method: "GET", url: "/", headers: { host: HOST, "x-forwarded-host": HOST }, query: job.query, body: undefined });
    if (out.status !== 200) bad = "HTTP " + out.status + " " + out.body.toString("utf8").slice(0, 300);
  } catch (e) { bad = String(e && e.message || e); }
  running = false;
  if (bad) console.error("Revisión con error:", bad);
  else if (lastBad) console.log("La revisión volvió a andar (" + (Date.now() - t0) + " ms)");
  lastBad = bad;
}
// ---------- Control de fallas, cada 5 minutos ----------
// El proceso bursátil corre su propio /api/health, que avisa por Telegram. El de tokens vigila desde afuera que el
// bursátil responda y siga revisando, y si no, avisa con su propio bot: un proceso caído no puede avisar por sí mismo.
// Si se apaga la máquina entera no avisa ninguno de los dos: para eso hace falta un control externo.
const WATCH_MIN = 5, WATCH_FAILS = 3, WATCH_REPEAT = 2 * 3600000;
let watching = false, watchFails = 0, watchAlertedAt = 0;
async function watchSelf() {
  const out = await run(apiFile("health"), { method: "GET", url: "/", headers: { host: HOST, "x-forwarded-host": HOST }, query: {}, body: undefined });
  if (out.status !== 200) throw new Error("HTTP " + out.status);
}
async function watchOther() {
  const tg = require(path.join(ROOT, "api", "_tg.js")), cfg = tg.config();
  let bad = "";
  try {
    const r = await fetch("http://127.0.0.1:" + SITES.bursatil.port + "/api/health?dry=1", { signal: AbortSignal.timeout(20000) });
    const j = await r.json();
    if (!r.ok) bad = "responde con error (HTTP " + r.status + ")";
    else if (j.lastRun && j.lastRun.at && Date.now() - j.lastRun.at > 15 * 60000) bad = "no revisa el mercado desde hace " + Math.round((Date.now() - j.lastRun.at) / 60000) + " minutos";
  } catch (e) { bad = "no responde"; }
  watchFails = bad ? watchFails + 1 : 0;
  if (!cfg.token || !cfg.chat) return;
  if (watchFails >= WATCH_FAILS && Date.now() - watchAlertedAt > WATCH_REPEAT) {
    await tg.notify(cfg.token, cfg.chat, "error", "El Radar bursátil tiene un problema", tg.esc("El Radar bursátil " + bad + ". Lo detectó el Radar de tokens, que sigue andando en el mismo servidor. Probá reiniciarlo desde Oracle (Compute > Instances > radares > Reboot)."));
    watchAlertedAt = Date.now();
  } else if (!bad && watchAlertedAt) {
    await tg.notify(cfg.token, cfg.chat, "info", "El Radar bursátil volvió a funcionar", "");
    watchAlertedAt = 0;
  }
}
async function watch() {
  if (closing || watching) return;
  watching = true;
  try { await (NAME === "bursatil" ? watchSelf() : watchOther()); } catch (e) { console.error("Control de fallas con error:", String(e && e.message || e)); }
  watching = false;
}

function schedule() { setTimeout(function () { if (closing) return; schedule(); tick(); }, 60000 - Date.now() % 60000 + 500); }

// ---------- Arranque y apagado ----------
process.on("unhandledRejection", function (e) { console.error("Error sin atender:", String(e && e.stack || e)); });
// Al apagar o actualizar, espera a que termine la revisión en curso para no cortar una operación por la mitad.
function stop() {
  if (closing) return;
  closing = true;
  server.close();
  const t0 = Date.now();
  (function wait() { if ((!running && active <= 0) || Date.now() - t0 > 60000) process.exit(0); setTimeout(wait, 200); })();
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);

// Solo escucha adentro de la máquina: desde afuera se entra por Caddy, que pone el https.
server.listen(PORT, "127.0.0.1", function () {
  const on = process.env.REVISAR !== "no";
  console.log("Radar " + NAME + " en el puerto " + PORT + (HOST ? " para https://" + HOST : "") + (on ? ", revisando cada minuto" : ", sin revisión automática"));
  if (on && !HOST) console.error("Falta PUBLIC_HOST: la revisión no va a poder leer las órdenes ni la estrategia");
  if (on) { schedule(); setInterval(watch, WATCH_MIN * 60000); }
});
