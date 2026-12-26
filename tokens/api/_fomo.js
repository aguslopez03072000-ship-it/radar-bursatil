// Datos de Fomo (fomoapi.io, no oficial): en cada aviso anota qué traders de Fomo ya tenían el token y cuántos de ellos
// están entre los mejores de los últimos 7 y 30 días. Solo mide: no compra, no avisa ni cambia ningún control.
// Plan gratis: 250.000 créditos por mes, 250 por consulta. Se gastan unas 8 consultas por día más una por aviso.
// La clave va en la variable FOMO_API_KEY del servidor. Sin clave no hace nada.
const store = require("./_store");

const KEY = "tok:fomo", BOARD = "tok:fomo:board", ERR = "tok:fomo:err";
const HOST = "https://api.fomoapi.io", SOLANA = "1399811149";
const BOARD_MS = 6 * 3600000, RETRY_MS = 20 * 60000, KEEP = 120 * 86400000;
function key() { return process.env.FOMO_API_KEY || ""; }

async function get(path) {
  const r = await fetch(HOST + path, { headers: { accept: "application/json", authorization: "Bearer " + key() }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error("fomoapi.io HTTP " + r.status);
  return r.json();
}
function rows(j, names) { if (Array.isArray(j)) return j; for (const n of names) if (j && Array.isArray(j[n])) return j[n]; return null; }
const low = function (s) { return String(s || "").replace(/^@/, "").toLowerCase(); };
const num = function (x) { const v = x == null || x === "" ? NaN : Number(x); return isFinite(v) ? v : null; };

// Puestos de cada trader: { usuario: puesto }
function ranks(j) {
  const l = rows(j, ["traders", "leaderboard", "data"]);
  if (!l || !l.length) throw new Error("fomoapi.io: el ranking llegó vacío o con otro formato");
  const out = {};
  l.forEach(function (t, i) { if (t && t.handle) out[low(t.handle)] = num(t.rank) || i + 1; });
  return out;
}
function measure(j, board, nowMs) {
  const l = rows(j, ["holders", "traders", "data", "rows"]);
  if (!l) throw new Error("fomoapi.io: los tenedores llegaron con otro formato");
  const list = l.filter(function (h) { return h && h.handle; }).map(function (h) { const k = low(h.handle); return { h: k, usd: num(h.valueUsd), r7: board.d7[k] || null, r30: board.d30[k] || null }; });
  return { at: nowMs, scope: (j && j.scope) || null, total: num(j && j.totalHolders), n: list.length,
    usd: Math.round(list.reduce(function (s, h) { return s + (h.usd || 0); }, 0)),
    top7: list.filter(function (h) { return h.r7; }).length, top30: list.filter(function (h) { return h.r30; }).length,
    best: list.filter(function (h) { return h.r7 || h.r30; }).slice(0, 20) };
}

// newPass: avisos de esta revisión. Si una consulta falla, se reintenta cada 5 minutos hasta 20 minutos después del aviso.
async function step(newPass, nowMs) {
  if (!key() || !store.enabled()) return;
  const turn = Math.floor(nowMs / 60000) % 5 === 3;
  if (!newPass.length && !turn) return;
  const all = await store.hgetall(KEY), todo = {}, old = [];
  newPass.forEach(function (m) { todo[m] = { alertAt: nowMs }; });
  Object.keys(all).forEach(function (m) {
    const d = store.parse(all[m]);
    if (!d || nowMs - d.alertAt > KEEP) old.push(m);
    else if (!d.at && !todo[m] && nowMs - d.alertAt <= RETRY_MS) todo[m] = d;
  });
  if (old.length) await store.hdel(KEY, old);
  // Primero queda anotado como pendiente, por si la consulta falla.
  for (const m of newPass) await store.hset(KEY, m, todo[m]);
  try {
    let board = await store.getJSON(BOARD);
    if (!board || nowMs - board.at >= BOARD_MS) {
      try {
        const r = await Promise.all([get("/v2/leaderboard/7d?limit=150"), get("/v2/leaderboard/30d?limit=150")]);
        board = { at: nowMs, d7: ranks(r[0]), d30: ranks(r[1]) };
        await store.setJSON(BOARD, board, 2 * 86400000);
      } catch (e) { if (!board) throw e; } // sirve el anterior, de hasta 2 días
    }
    for (const m of Object.keys(todo)) {
      const j = await get("/token/" + m + "/holders?network=" + SOLANA + "&limit=100");
      await store.hset(KEY, m, Object.assign({}, todo[m], measure(j, board, nowMs), { boardAt: board.at }));
    }
    await store.del(ERR);
  } catch (e) {
    await store.setJSON(ERR, { at: nowMs, error: String(e && e.message || e) }, 2 * 86400000);
    throw e;
  }
}

// Todo lo medido junto al resultado de cada aviso: /api/token?fomo=1
async function view(alertsKey) {
  if (!store.enabled()) return { ready: false, list: [] };
  const r = await Promise.all([store.hgetall(KEY), store.hgetall(alertsKey), store.getJSON(BOARD), store.getJSON(ERR)]);
  const list = Object.keys(r[0]).map(function (m) {
    const a = store.parse(r[1][m]) || {}, t = a.track || {};
    return Object.assign({ mint: m, symbol: a.symbol || null }, store.parse(r[0][m]), { peakX: t.peakX || null, h1: t.h1 == null ? null : t.h1, h6: t.h6 == null ? null : t.h6, h24: t.h24 == null ? null : t.h24, feat: a.feat || null });
  }).sort(function (a, b) { return b.alertAt - a.alertAt; });
  return { key: !!key(), ready: !!r[2], boardAt: r[2] ? r[2].at : null, traders: r[2] ? { d7: Object.keys(r[2].d7).length, d30: Object.keys(r[2].d30).length } : null, error: r[3], list: list };
}
module.exports = { step: step, view: view, _t: { ranks: ranks, measure: measure } };
