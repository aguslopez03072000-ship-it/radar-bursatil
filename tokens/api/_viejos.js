// Tokens con historia que despiertan: el plan B si los recién graduados no dan (idea aprobada por Agus el 24/12/2026).
// No compra ni avisa: solo anota. Cada 5 minutos mira los pools de Solana con más movimiento que tienen más de una semana.
//   despierta: subió 30% o más en 24 horas
//   quieto:    se movió menos de 15%; sirve para comparar (si suben los dos igual, el despertar no aporta nada)
// Después sigue su precio una semana. Las reglas de la prueba están en demo/INSTRUCCIONES.md.
const store = require("./_store");
const src = require("./_src");

const KEY = "tok:viejos", PATH = "tok:vpx:";
const DAY = 86400000, HOUR = 3600000;
const CFG = { minAgeD: 7, minLiq: 50000, minMcap: 300000, maxMcap: 30000000, up: 30, flat: 15, perDay: 10, again: 7 * DAY, follow: 7 * DAY, keep: 60 * DAY };
const MARKS = { h1: HOUR, h6: 6 * HOUR, h24: DAY, h72: 3 * DAY, h168: 7 * DAY };
// Una lista más por revisión, por turnos, para no pasar el tope de pedidos de GeckoTerminal.
const LISTS = ["trending_pools?page=1&duration=24h", "pools?page=1&sort=h24_volume_usd_desc", "trending_pools?page=2&duration=24h", "pools?page=2&sort=h24_volume_usd_desc", "trending_pools?page=1&duration=6h",
  "dexes/pumpswap/pools?page=1&sort=h24_volume_usd_desc", "pools?page=3&sort=h24_volume_usd_desc", "dexes/pumpswap/pools?page=2&sort=h24_volume_usd_desc", "trending_pools?page=3&duration=24h", "dexes/raydium/pools?page=1&sort=h24_volume_usd_desc"];
const r3 = function (x) { return x == null ? null : Math.round(x * 1000) / 1000; };

function ok(p, nowMs) {
  const mc = p.mcap || p.fdv;
  return p.price > 0 && p.createdAt && nowMs - p.createdAt >= CFG.minAgeD * DAY && p.liq >= CFG.minLiq && mc >= CFG.minMcap && mc <= CFG.maxMcap && p.liq <= mc && p.change && p.change.h24 != null;
}
function groupOf(p) { const c = p.change.h24; return c >= CFG.up ? "despierta" : Math.abs(c) < CFG.flat ? "quieto" : null; }
function fresh() { return { since: null, sig: {}, seen: {} }; }

// Agrega las señales nuevas. pools: los de GeckoTerminal; si un token tiene varios, cuenta el de más liquidez.
function add(st, pools, nowMs) {
  const by = {};
  pools.forEach(function (p) { if (ok(p, nowMs) && (!by[p.mint] || p.liq > by[p.mint].liq)) by[p.mint] = p; });
  st.since = st.since || nowMs;
  const today = { despierta: 0, quieto: 0 };
  Object.keys(st.sig).forEach(function (k) { const s = st.sig[k]; if (nowMs - s.at < DAY) today[s.g]++; });
  Object.keys(by).forEach(function (mint) {
    const p = by[mint], g = groupOf(p), sym = String(p.name || "").split(" / ")[0].slice(0, 20);
    st.seen[mint] = { pool: p.pool, symbol: sym, createdAt: p.createdAt, at: nowMs };
    if (!g || today[g] >= CFG.perDay) return;
    if (Object.keys(st.sig).some(function (k) { return st.sig[k].mint === mint && nowMs - st.sig[k].at < CFG.again; })) return;
    today[g]++;
    st.sig[mint + ":" + nowMs] = { mint: mint, pool: p.pool, symbol: sym, image: p.image || null, g: g, at: nowMs, price: null, x: null, peak: 1, low: 1,
      f: { ageD: Math.round((nowMs - p.createdAt) / DAY), liq: Math.round(p.liq), mcap: Math.round(p.mcap || p.fdv), h1: p.change.h1, h6: p.change.h6, h24: p.change.h24, vol24: p.vol && p.vol.h24,
        ratio: p.tx && p.tx.h1 && p.tx.h1.sellers ? r3(p.tx.h1.buyers / p.tx.h1.sellers) : null } };
  });
  const seen = Object.keys(st.seen).sort(function (a, b) { return st.seen[b].at - st.seen[a].at; });
  seen.slice(200).forEach(function (k) { delete st.seen[k]; });
  return st;
}
// Actualiza con los precios de DexScreener. El precio de entrada es el primero leído después de la señal.
function track(st, ds, nowMs) {
  const path = [];
  Object.keys(st.sig).forEach(function (id) {
    const s = st.sig[id], age = nowMs - s.at;
    if (age > CFG.keep) { delete st.sig[id]; return; }
    if (s.done) return;
    // Siempre el mismo pool: mezclar pools con precios distintos inventaría subas.
    const all = ds[s.mint] || [], p = all.find(function (q) { return q.pool === s.pool; });
    if (p && p.price > 0) {
      if (s.price == null) s.price = p.price;
      s.x = (p.liq || 0) < 1000 ? 0 : p.price / s.price;
      s.liq = p.liq; s.lastAt = nowMs;
      s.peak = r3(Math.max(s.peak, s.x)); s.low = r3(Math.min(s.low, s.x));
      path.push([id, nowMs + "," + r3(s.x)]);
      s.x = r3(s.x);
    }
    Object.keys(MARKS).forEach(function (k) {
      // La marca vale si hay un precio de los últimos 30 minutos; si no, queda como dato perdido.
      if (s[k] === undefined && age >= MARKS[k]) s[k] = s.lastAt && nowMs - s.lastAt < 1800000 ? s.x : null;
    });
    if (age >= CFG.follow) s.done = true;
  });
  return path;
}
async function step(pools, nowMs) {
  if (!store.enabled() || Math.floor(nowMs / 60000) % 5 !== 2) return;
  const st = (await store.getJSON(KEY)) || fresh();
  const extra = await src.gtList("/networks/solana/" + LISTS[Math.floor(nowMs / 300000) % LISTS.length]).catch(function () { return []; });
  add(st, (pools || []).concat(extra), nowMs);
  const mints = Array.from(new Set(Object.keys(st.sig).filter(function (k) { return !st.sig[k].done; }).map(function (k) { return st.sig[k].mint; })));
  const ds = mints.length ? await src.dsTokens(mints) : {};
  const path = track(st, ds, nowMs), cmds = [["SET", KEY, JSON.stringify(st)]];
  path.forEach(function (x) { cmds.push(["RPUSH", PATH + x[0], x[1]], ["PEXPIRE", PATH + x[0], String(CFG.keep)]); });
  await store.pipeline(cmds);
}
function stats(list, key) {
  const xs = list.map(function (s) { return s[key]; }).filter(function (x) { return x != null; }).sort(function (a, b) { return a - b; });
  if (!xs.length) return null;
  const cut = xs.slice(0, Math.max(0, xs.length - 2));
  return { n: xs.length, up: xs.filter(function (x) { return x > 1; }).length, median: xs[Math.floor(xs.length / 2)], mean: r3(xs.reduce(function (a, b) { return a + b; }, 0) / xs.length),
    meanCut: cut.length ? r3(cut.reduce(function (a, b) { return a + b; }, 0) / cut.length) : null };
}
async function view(all) {
  const st = (store.enabled() && await store.getJSON(KEY)) || fresh(), list = Object.keys(st.sig).map(function (k) { return Object.assign({ id: k }, st.sig[k]); }).sort(function (a, b) { return b.at - a.at; });
  const out = { since: st.since, cfg: CFG, groups: {}, list: all ? list : list.filter(function (s) { return s.g === "despierta"; }).slice(0, 40) };
  ["despierta", "quieto"].forEach(function (g) { const l = list.filter(function (s) { return s.g === g; }); out.groups[g] = { n: l.length, h24: stats(l, "h24"), h72: stats(l, "h72") }; });
  if (all) out.seen = st.seen;
  return out;
}
async function path(id) { return ((await store.cmd(["LRANGE", PATH + id, "0", "-1"])) || []).map(function (s) { const a = s.split(","); return [+a[0], +a[1]]; }); }
module.exports = { step: step, view: view, path: path, _t: { add: add, track: track, fresh: fresh, stats: stats } };
