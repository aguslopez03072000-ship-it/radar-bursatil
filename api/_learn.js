// Aprendizaje del Radar bursátil: mira cómo terminaron las señales de las últimas semanas (las del diario) y decide
// qué tipos de señal vienen funcionando y cuáles vienen perdiendo. Con eso, el Radar deja de avisar los tipos que
// pierden (siguen anotándose en el diario, así que pueden volver si mejoran) y marca con 🔥 los que ganan.
//
// Dos cosas se aprenden:
//   1. Rupturas del rango de apertura, agrupadas por dirección (largo o corto), si venían con setup diario a favor,
//      hora de la ruptura, volumen de la vela y acción. Resultado: del cierre de la vela de la señal al cierre de la rueda.
//   2. Setups diarios (la lista de las 9 de Nueva York), por setup. Resultado: de los primeros 5 minutos de la rueda
//      al cierre, en la dirección del setup.
// A cada resultado se le descuenta la comisión de BingX (0,1% entre entrar y salir) y un grupo necesita 30 casos.
//
// Para no reaccionar a la suerte de unos pocos días, un grupo se marca solo si el promedio está claramente lejos de
// cero comparado con cuánto varían sus resultados (el promedio dividido por su error, al menos 1,5 veces) y si
// además es de 0,15% o más. Con 30 casos hace falta una diferencia grande; con muchos, alcanza una más chica.
// Y para no ir y venir todos los días, un tipo que ya está marcado sale solo si vuelve a menos de la mitad de eso.
// El archivo empieza con "_" para que Vercel no lo publique como ruta.

const store = require("./_store");

const STATE_KEY = "radar:learn";
const SETUP_KEY = "radar:setupjournal";
const WINDOW_DAYS = 45;      // se aprende de las señales de los últimos 45 días
const MIN_N = 30;            // casos mínimos de un grupo para opinar (eran 8 hasta el 22/12/2026: con tan pocos, muchos parecían buenos por azar)
const COST = 0.1;            // comisión de entrar y salir en BingX, en % de la posición (0,05% por lado)
const RULES = 2;             // versión de estas reglas: si cambia, lo guardado se vuelve a juzgar
const T_MIN = 1.5;           // cuántas veces su error tiene que estar el promedio lejos de cero
const AVG_MIN = 0.15;        // y por lo menos esta diferencia, en %
const MIN_ORB = 30;          // rupturas evaluadas mínimas antes de aprender algo
const MIN_SET = 30;          // setups evaluados mínimos antes de aprender algo
const KEEP_DAYS = 120;

const SETUP_NAMES = {
  breakout_20d: "máximo de 20 ruedas", bull_flag: "bandera alcista", reclaim_ma20: "recuperó la media de 20",
  oversold: "sobrevendida", oversold_bounce: "rebote desde sobreventa", breakdown_20d: "mínimo de 20 ruedas",
  lost_ma20: "perdió la media de 20", overbought: "sobrecomprada"
};

function sg() { return require("./_signals"); } // a pedido, para no armar un círculo al cargar
function daysAgo(dateIso, n) { const d = new Date(dateIso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); }
function r2(x) { return Math.round(x * 100) / 100; }
function fp(x) { const v = Math.abs(x).toFixed(1); return (v === "0.0" ? "" : x > 0 ? "+" : "−") + v.replace(".", ",") + "%"; }

// ---------- Grupos ----------
// r: { dir, at ("HH:MM" de Nueva York, cierre de la vela), tags (setups a favor), relVol, ticker }
// Cada grupo va separado por dirección: si los cortos vienen mal, eso no tiene que arrastrar a los largos de la misma
// hora o del mismo volumen.
function orbGroups(r) {
  const d = r.dir === "corto" ? "corto" : "largo";
  const base = "las rupturas en " + d;
  const g = [{ id: "dir:" + d, label: base }];
  g.push((r.tags || []).length ? { id: "setup:si:" + d, label: base + " con setup diario a favor" } : { id: "setup:no:" + d, label: base + " sin setup diario" });
  const m = /^(\d{1,2}):(\d{2})/.exec(r.at || "");
  if (m) {
    const mins = +m[1] * 60 + +m[2];
    g.push(mins <= 630 ? { id: "hora:1:" + d, label: base + " hasta las 10:30 de Nueva York" }
      : mins <= 720 ? { id: "hora:2:" + d, label: base + " entre las 10:30 y las 12 de Nueva York" }
        : { id: "hora:3:" + d, label: base + " después de las 12 de Nueva York" });
  }
  if (r.relVol != null) {
    g.push(r.relVol >= 1.5 ? { id: "vol:fuerte:" + d, label: base + " con volumen fuerte (1,5 veces el promedio o más)" }
      : r.relVol < 1 ? { id: "vol:flojo:" + d, label: base + " con volumen flojo (menos que el promedio)" }
        : { id: "vol:normal:" + d, label: base + " con volumen normal" });
  }
  if (r.ticker) g.push({ id: "t:" + r.ticker + ":" + d, label: "las rupturas de " + r.ticker + " en " + d, ticker: true });
  return g;
}
function setupGroups(tags) {
  return (tags || []).map(function (t) { return { id: "tag:" + t, label: "el setup " + (SETUP_NAMES[t] || t) }; });
}

function net(r) { return r.closePct - COST; }
// ¿Gana, pierde o nada? avg ya viene sin la comisión. Para entrar hace falta pasar los dos umbrales; para salir, volver
// a menos de la mitad.
function verdictOf(n, avg, t, was) {
  if (n < MIN_N) return null;
  if ((t <= -T_MIN && avg <= -AVG_MIN) || (was === "pierde" && t <= -T_MIN / 2 && avg <= -AVG_MIN / 2)) return "pierde";
  if ((t >= T_MIN && avg >= AVG_MIN) || (was === "gana" && t >= T_MIN / 2 && avg >= AVG_MIN / 2)) return "gana";
  return null;
}
// Un subgrupo con el mismo veredicto que toda su dirección no dice nada nuevo: se marca para no repetirlo en los avisos.
function markDups(out) {
  Object.keys(out).forEach(function (id) {
    delete out[id].dup;
    const m = /:(largo|corto)$/.exec(id);
    if (!m || /^dir:/.test(id) || !out[id].verdict) return;
    const parent = out["dir:" + m[1]];
    if (parent && parent.verdict === out[id].verdict) out[id].dup = true;
  });
  return out;
}
// Lo guardado con reglas anteriores (sin descontar comisión y con 8 casos) se vuelve a juzgar con las de ahora.
function migrate(st) {
  if (!st || st.rules === RULES) return st;
  [st.orb, st.setups].forEach(function (tbl) {
    Object.keys(tbl || {}).forEach(function (id) {
      const a = tbl[id], err = a.t ? Math.abs(a.avg / a.t) : 0;
      a.avg = r2(a.avg - COST);
      a.t = err > 0 ? r2(a.avg / err) : 0;
      a.verdict = verdictOf(a.n, a.avg, a.t, null);
    });
    if (tbl) markDups(tbl);
  });
  st.rules = RULES;
  return st;
}

// Tabla de un tipo de señal: por grupo, casos, promedio, promedio achicado y veredicto.
function table(list, groupsOf, prev, minTotal) {
  const acc = {};
  list.forEach(function (r) {
    groupsOf(r).forEach(function (g) {
      const a = acc[g.id] || (acc[g.id] = { label: g.label, n: 0, sum: 0, sq: 0, favor: 0, contra: 0, ticker: !!g.ticker });
      const x = net(r);
      a.n++; a.sum += x; a.sq += x * x;
      if (x > 0) a.favor++; else if (x < 0) a.contra++;
    });
  });
  const ready = list.length >= minTotal;
  const out = {};
  Object.keys(acc).forEach(function (id) {
    const a = acc[id];
    const avg = a.sum / a.n;
    const sd = a.n > 1 ? Math.sqrt(Math.max(0, (a.sq - a.n * avg * avg) / (a.n - 1))) : 0;
    const t = sd > 0 ? avg / (sd / Math.sqrt(a.n)) : avg ? (avg > 0 ? 99 : -99) : 0;
    const was = prev && prev[id] && prev[id].verdict;
    const v = ready ? verdictOf(a.n, avg, t, was) : null;
    // Las acciones sueltas sin veredicto no se guardan, para que el estado no crezca de más.
    if (a.ticker && !v && a.n < MIN_N) return;
    out[id] = { label: a.label, n: a.n, favor: a.favor, contra: a.contra, avg: r2(avg), t: r2(Math.max(-99, Math.min(99, t))), verdict: v, ticker: a.ticker || undefined };
  });
  return markDups(out);
}

// Veredictos que tocan a una señal: cuáles de sus grupos vienen perdiendo y cuáles ganando.
function judge(groups, tbl) {
  const lose = [], win = [];
  groups.forEach(function (g) {
    const a = tbl && tbl[g.id];
    if (!a || !a.verdict) return;
    (a.verdict === "pierde" ? lose : win).push(Object.assign({ id: g.id }, a));
  });
  // Para mostrar, sin los subgrupos que repiten lo de su dirección (para decidir alcanza con que haya alguno).
  [lose, win].forEach(function (l) {
    for (let i = l.length - 1; i >= 0; i--) if (l[i].dup) l.splice(i, 1);
  });
  return { lose: lose, win: win };
}
function statText(a) { return fp(a.avg) + " promedio en " + a.n + ", " + a.favor + " a favor y " + a.contra + " en contra"; }

// ---------- Diario de setups ----------
async function setupsAll() {
  if (!store.enabled()) return [];
  const h = await store.hgetall(SETUP_KEY);
  return Object.keys(h).map(function (k) { return store.parse(h[k]); }).filter(Boolean);
}
// Anota los setups del día (una vez por acción y día; si se repite, se pisa igual).
async function recordSetups(recs, nowMs) {
  if (!store.enabled() || !recs || !recs.length) return 0;
  const args = ["HSET", SETUP_KEY];
  recs.forEach(function (r) { args.push(r.id, JSON.stringify(r)); });
  const ops = [args];
  if (Math.random() < 0.2) {
    const cut = daysAgo(sg().ny(nowMs).date, KEEP_DAYS);
    const old = (await setupsAll()).filter(function (r) { return r.date < cut; }).map(function (r) { return r.id; });
    if (old.length) ops.push(["HDEL", SETUP_KEY].concat(old));
  }
  await store.pipeline(ops);
  return recs.length;
}
function setupRecord(h, date) {
  return {
    id: "SET|" + date + "|" + h.ticker, date: date, ticker: h.ticker, bias: h.bias, score: h.score,
    tags: (h.tags || []).filter(function (t) { return sg().SETUPS[t] && sg().SETUPS[t].dir === h.bias; }),
    outcome: null, closePct: null
  };
}
// Resultado de un setup con las velas de 5 minutos del día: entra al cierre de la primera vela (9:35) y sale al cierre.
function evaluateSetup(rec, bars) {
  if (!bars || bars.length < 2) return null;
  const up = rec.bias !== "baja";
  const e = bars[0].c, cl = bars[bars.length - 1].c;
  let lo = Infinity, hi = -Infinity;
  for (let k = 1; k < bars.length; k++) { lo = Math.min(lo, bars[k].l == null ? bars[k].c : bars[k].l); hi = Math.max(hi, bars[k].h == null ? bars[k].c : bars[k].h); }
  const closePct = r2((up ? cl / e - 1 : 1 - cl / e) * 100);
  return { entry: r2(e), exit: cl, closePct: closePct, outcome: closePct > 0 ? "favor" : closePct < 0 ? "contra" : "plano", adversePct: r2(Math.max(0, (up ? 1 - lo / e : hi / e - 1) * 100)) };
}
async function evaluateSetupsDay(dateIso, nowMs) {
  const S = sg();
  const pend = (await setupsAll()).filter(function (r) { return r.date === dateIso && !r.outcome; });
  if (!pend.length) return 0;
  const tickers = Array.from(new Set(pend.map(function (r) { return r.ticker; })));
  const sp = await S.yahooSpark(tickers.map(function (t) { return t.replace(".", "-"); }), "1d", "5m");
  const args = ["HSET", SETUP_KEY];
  let n = 0;
  pend.forEach(function (r) {
    const s = sp[r.ticker.replace(".", "-").toUpperCase()];
    const ev = s ? evaluateSetup(r, S.sessionBars(s, dateIso, nowMs)) : null;
    if (!ev) return;
    Object.assign(r, ev);
    args.push(r.id, JSON.stringify(r));
    n++;
  });
  if (n) await store.cmd(args);
  return n;
}

// ---------- Estado ----------
// Recalcula lo aprendido con el diario de rupturas y el de setups.
function compute(orbRecs, setRecs, today, prev) {
  const from = daysAgo(today, WINDOW_DAYS);
  const orb = orbRecs.filter(function (r) { return r.outcome && r.closePct != null && r.date >= from; });
  const set = setRecs.filter(function (r) { return r.outcome && r.closePct != null && r.date >= from; });
  return {
    rules: RULES, updated: Date.now(), date: today, orbN: orb.length, setN: set.length,
    orb: table(orb, orbGroups, prev && prev.orb, MIN_ORB),
    setups: table(set, function (r) { return setupGroups(r.tags); }, prev && prev.setups, MIN_SET)
  };
}

// Qué cambió entre el estado anterior y el nuevo, para avisarlo por Telegram.
function changes(prev, next, on) {
  const lines = [];
  [["orb", "señales", "del cierre de la vela de la señal al cierre de la rueda"], ["setups", "acciones", "de los primeros 5 minutos de la rueda al cierre"]].forEach(function (kind) {
    const P = (prev && prev[kind[0]]) || {}, N = next[kind[0]] || {};
    const subject = function (a) { return kind[0] === "setups" ? "las acciones con " + a.label : a.label; };
    Object.keys(N).forEach(function (id) {
      const a = N[id], was = P[id] && P[id].verdict;
      if (a.verdict === was) return;
      if (a.dup || (!a.verdict && P[id] && P[id].dup)) return;
      if (a.verdict === "pierde") lines.push((on ? "📉 Dejo de avisarte " : "📉 Vienen perdiendo ") + subject(a) + ": " + statText(a) + (on ? "." : ". Si activás /aprendizaje, dejo de avisártelas."));
      else if (a.verdict === "gana") lines.push("🔥 Vienen funcionando " + subject(a) + ": " + statText(a) + ". Te las marco con 🔥.");
      else if (was === "pierde") lines.push("✅ " + (on ? "Vuelvo a avisarte " : "Ya no vienen perdiendo ") + subject(a) + ": mejoraron a " + statText(a) + ".");
    });
    Object.keys(P).forEach(function (id) {
      if (N[id] || P[id].verdict !== "pierde" || P[id].dup) return;
      lines.push("✅ " + (on ? "Vuelvo a avisarte " : "Ya no vienen perdiendo ") + subject(P[id]) + ": ya no hay casos suficientes en los últimos " + WINDOW_DAYS + " días para decir que pierden.");
    });
  });
  if (!lines.length) return null;
  return {
    kind: "diario", title: "El Radar aprendió algo",
    text: lines.join("\n\n") + "\n\nCuenta todas las señales de los últimos " + WINDOW_DAYS + " días, también las que no te mandé (por eso pueden volver si mejoran). Resultados sin apalancamiento y ya sin la comisión. Todo lo aprendido: /aprendizaje. Para apagarlo: /aprendizaje no."
  };
}

async function getState() { if (!store.enabled()) return null; try { return migrate(await store.getJSON(STATE_KEY)); } catch (e) { return null; } }

// Recalcula, guarda y devuelve el estado nuevo y el aviso de cambios (si hubo).
async function refresh(nowMs, on, opts) {
  if (!store.enabled()) return { state: null, message: null };
  const journal = require("./_journal");
  const [prev, orbRecs, setRecs] = await Promise.all([getState(), journal.all(), setupsAll()]);
  const next = compute(orbRecs, setRecs, sg().ny(nowMs).date, prev);
  await store.setJSON(STATE_KEY, next);
  return { state: next, message: opts && opts.quiet ? null : changes(prev, next, on) };
}

// Texto de /aprendizaje.
function describe(st, on) {
  const out = [];
  out.push("Aprendizaje: " + (on ? "activado (las señales de tipos que vienen perdiendo no te llegan, pero se anotan igual)" : "desactivado (te llegan todas; las de tipos que vienen perdiendo, marcadas con 📉)") + ".");
  if (!st) { out.push("Todavía no hay nada aprendido."); return out.join("\n\n"); }
  const block = function (tbl, n, min, what, kind) {
    const ev = kind === "setups" ? "evaluados" : "evaluadas";
    const ids = Object.keys(tbl || {});
    const lose = ids.filter(function (i) { return tbl[i].verdict === "pierde" && !tbl[i].dup; }), win = ids.filter(function (i) { return tbl[i].verdict === "gana" && !tbl[i].dup; });
    const subj = function (a) { return kind === "setups" ? "Acciones con " + a.label : a.label.charAt(0).toUpperCase() + a.label.slice(1); };
    const parts = [];
    if (n < min) parts.push(what + ": " + n + " " + ev + " en los últimos " + WINDOW_DAYS + " días; necesito " + min + " para empezar a sacar conclusiones.");
    else {
      parts.push(what + ": " + n + " " + ev + " en los últimos " + WINDOW_DAYS + " días.");
      if (win.length) parts.push("🔥 Vienen funcionando:\n" + win.map(function (i) { return subj(tbl[i]) + ": " + statText(tbl[i]) + "."; }).join("\n"));
      if (lose.length) parts.push("📉 Vienen perdiendo" + (on ? " (no te las mando)" : "") + ":\n" + lose.map(function (i) { return subj(tbl[i]) + ": " + statText(tbl[i]) + "."; }).join("\n"));
      if (!win.length && !lose.length) parts.push("Ningún tipo se despega todavía: ni gana ni pierde de forma clara.");
    }
    const generic = ids.filter(function (i) { return !tbl[i].ticker && !tbl[i].verdict; }).sort(function (a, b) { return tbl[b].n - tbl[a].n; }).slice(0, 6);
    if (generic.length) parts.push("Sin veredicto por ahora:\n" + generic.map(function (i) { return subj(tbl[i]) + ": " + statText(tbl[i]) + "."; }).join("\n"));
    return parts.join("\n\n");
  };
  out.push(block(st.orb, st.orbN || 0, MIN_ORB, "Rupturas del rango de apertura", "orb"));
  out.push(block(st.setups, st.setN || 0, MIN_SET, "Setups diarios", "setups"));
  out.push("Las rupturas se miden del cierre de la vela de la señal al cierre de la rueda; los setups, de los primeros 5 minutos al cierre. Sin apalancamiento ni financiamiento, y ya descontada la comisión de BingX (0,1% entre entrar y salir). Un tipo necesita " + MIN_N + " casos o más para tener veredicto. Lo que pasó, no una predicción.");
  return out.join("\n\n");
}

// Resumen corto para la página.
function forPage(st, on) {
  if (!st) return { on: on, ready: false, orbN: 0, setN: 0, minOrb: MIN_ORB, minSet: MIN_SET, items: [] };
  const items = [];
  [["orb", st.orb], ["setups", st.setups]].forEach(function (p) {
    Object.keys(p[1] || {}).forEach(function (id) {
      const a = p[1][id];
      if (a.verdict && !a.dup) items.push({ kind: p[0], id: id, label: p[0] === "setups" ? "Acciones con " + a.label : a.label.charAt(0).toUpperCase() + a.label.slice(1), verdict: a.verdict, n: a.n, avg: a.avg, favor: a.favor, contra: a.contra });
    });
  });
  items.sort(function (a, b) { return (a.verdict === "gana" ? 0 : 1) - (b.verdict === "gana" ? 0 : 1) || b.n - a.n; });
  return { on: on, ready: (st.orbN || 0) >= MIN_ORB || (st.setN || 0) >= MIN_SET, orbN: st.orbN || 0, setN: st.setN || 0, minOrb: MIN_ORB, minSet: MIN_SET, updated: st.updated, items: items };
}

module.exports = {
  orbGroups: orbGroups, setupGroups: setupGroups, table: table, migrate: migrate, judge: judge, statText: statText, compute: compute, changes: changes,
  getState: getState, refresh: refresh, describe: describe, forPage: forPage,
  recordSetups: recordSetups, setupRecord: setupRecord, evaluateSetup: evaluateSetup, evaluateSetupsDay: evaluateSetupsDay, setupsAll: setupsAll,
  SETUP_NAMES: SETUP_NAMES, WINDOW_DAYS: WINDOW_DAYS, MIN_ORB: MIN_ORB, MIN_SET: MIN_SET
};
