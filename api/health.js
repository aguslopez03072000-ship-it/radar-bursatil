// Control de fallas del Radar bursátil.
// GET /api/health          revisa y, si algo anda mal, avisa por Telegram (⚠️ RADAR: ALGO FALLÓ)
// GET /api/health?dry=1    revisa sin avisar
// Lo llama el propio servidor cada 5 minutos (servidor/servidor.js). La acción de GitHub .github/workflows/health.yml
// también lo llama, pero GitHub la corre una o dos veces por día.
//
// Con la memoria fija (Upstash) mira la última revisión de /api/rapid: avisa si no corre hace más de 8 minutos
// (la revisión del servidor se frenó) o si las últimas 10 revisiones seguidas tuvieron errores.
// También avisa si el Radar de tokens no revisa hace más de 10 minutos y si una tarea programada de Claude no corrió
// o le fue mal (api/_tareas.js).
// Avisa una vez y, si el problema sigue, repite cada 2 horas. Si aparece uno distinto, lo avisa enseguida. Cuando se arregla, avisa que volvió a funcionar.
// Sin la memoria fija solo puede probar que Yahoo, BingX y Telegram respondan, y avisa como mucho una vez por hora.

const tg = require("./_telegram");
const store = require("./_store");
const futures = require("./_futures");
const tareas = require("./_tareas");

const STALE_MIN = 8, TOKENS_STALE_MIN = 10, STREAK = 10, REPEAT = 2 * 3600000;
const CLAUDE_REPEAT = 6 * 3600000; // una tarea que sigue sin correr
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

function fmtAR(ms) { return new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms)); }

async function probe() {
  const out = [];
  try {
    const r = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/SPY?range=1d&interval=5m", { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) out.push("Yahoo respondió HTTP " + r.status);
  } catch (e) { out.push("Yahoo no respondió"); }
  const maps = await futures.futuresMaps().catch(function () { return {}; });
  if (!maps.bingx) out.push("BingX no respondió");
  return out;
}

// Avisa las tareas de Claude que fallaron y las que volvieron a correr. Devuelve true si mandó algo.
async function claudeAlerts(cfg, claude, nowMs, site) {
  const DOWN = "radar:health:claude";
  const before = (await store.getJSON(DOWN).catch(function () { return null; })) || {};
  const now = {}, fresh = [];
  claude.forEach(function (f) {
    const b = before[f.id];
    const again = !b || (b.slot !== f.slot && nowMs - b.alertedAt > CLAUDE_REPEAT);
    if (again) fresh.push(f);
    now[f.id] = { name: f.name, slot: again ? f.slot : b.slot, alertedAt: again ? nowMs : b.alertedAt };
  });
  const back = Object.keys(before).filter(function (id) { return !now[id]; });
  if (fresh.length) {
    await tg.send(cfg.token, cfg.chat, "error", fresh.length === 1 ? "Falló una tarea de Claude" : "Fallaron " + fresh.length + " tareas de Claude",
      fresh.map(function (f) { return "• " + f.name + " (" + fmtAR(f.slot) + "): " + f.why + "."; }).join("\n") +
      "\n\nSi no corrió, lo más común es que se haya alcanzado el límite de uso de Claude. El detalle está en Claude, en las tareas programadas.", null);
  }
  if (back.length) {
    await tg.send(cfg.token, cfg.chat, "radar", "Volvieron a correr bien", back.map(function (id) { return "• " + before[id].name; }).join("\n"), null);
  }
  if (claude.length) await store.setJSON(DOWN, now, 14 * 86400000);
  else if (back.length) await store.del(DOWN);
  return !!(fresh.length || back.length);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const q = req.query || {};
  const dry = q.dry === "1";
  const nowMs = Date.now();
  const cfg = tg.config();
  const host = req.headers && (req.headers["x-forwarded-host"] || req.headers.host);
  const site = host ? "https://" + host + "/" : null;
  const problems = [], kinds = []; // kinds: qué tipo de problema es cada uno, para avisar enseguida si aparece otro
  function add(kind, text) { kinds.push(kind); problems.push(text); }
  let tokensAt = null, claude = [];
  let last = null, streak = 0, mode;

  if (store.enabled()) {
    mode = "memoria fija";
    try {
      [last, streak] = await Promise.all([store.getJSON("radar:lastRun"), store.cmd(["GET", "radar:errStreak"]).then(function (x) { return parseInt(x || "0", 10) || 0; })]);
    } catch (e) { add("memoria", "No pude leer la memoria del servidor: " + String(e && e.message || e)); }
    if (last && last.at) {
      const age = Math.round((nowMs - last.at) / 60000);
      if (age > STALE_MIN) add("frenado", "El Radar no revisa el mercado desde hace " + age + " minutos (última revisión: " + fmtAR(last.at) + "). El servidor responde, pero la revisión está frenada: probá reiniciarlo desde Oracle (Compute > Instances > radares > Reboot).");
      const crit = last.critical || last.problems || [];
      if (streak >= STREAK && crit.length) add("errores", "Las últimas " + streak + " revisiones tuvieron errores. El último: " + crit.slice(0, 3).join("; ") + ".");
    } else if (!problems.length) {
      add("sin-revision", "Todavía no hay ninguna revisión guardada. Si conectaste la base recién, esperá un par de minutos.");
    }
    // Radar de tokens: usa la misma memoria.
    try {
      const scan = await store.getJSON("tok:scan");
      tokensAt = scan && scan.at || null;
      const age = tokensAt ? Math.round((nowMs - tokensAt) / 60000) : 0;
      if (age > TOKENS_STALE_MIN) add("tokens", "El Radar de tokens no revisa desde hace " + age + " minutos (última revisión: " + fmtAR(tokensAt) + ").");
    } catch (e) { /* si la memoria no responde, ya lo avisa lo de arriba */ }
    // Tareas programadas de Claude.
    try {
      const raw = await store.hgetall(tareas.KEY), beats = {};
      Object.keys(raw).forEach(function (k) { beats[k] = store.parse(raw[k]); });
      claude = tareas.failures(beats, nowMs);
    } catch (e) { claude = []; }
  } else {
    mode = "sin memoria fija";
    (await probe()).forEach(function (t) { add("prueba", t); });
  }

  let action = "nada";
  const firstRun = store.enabled() && !last && problems.length === 1 && /Todavía no hay/.test(problems[0]);
  if (!dry && cfg.token && cfg.chat && !firstRun) {
    if (store.enabled()) {
      const down = await store.getJSON("radar:health:down").catch(function () { return null; });
      if (problems.length) {
        const fresh = down ? kinds.filter(function (k) { return (down.kinds || []).indexOf(k) < 0; }) : kinds;
        if (fresh.length || nowMs - down.alertedAt > REPEAT) {
          await tg.send(cfg.token, cfg.chat, "error", down && !fresh.length ? "Sigue con problemas" : down ? "Apareció otro problema" : "El Radar tiene un problema", problems.join("\n\n"), site);
          await store.setJSON("radar:health:down", { since: down ? down.since : nowMs, alertedAt: nowMs, kinds: kinds }, 7 * 86400000);
          action = "avisó";
        } else action = "ya avisado";
      } else if (down) {
        await tg.send(cfg.token, cfg.chat, "radar", "El Radar volvió a funcionar", "Tenía problemas desde " + fmtAR(down.since) + ". Ya revisa el mercado con normalidad.", site);
        await store.del("radar:health:down");
        action = "avisó que volvió";
      }
      if (await claudeAlerts(cfg, claude, nowMs, site)) action = action === "nada" ? "avisó por las tareas de Claude" : action + " y avisó por las tareas de Claude";
    } else if (problems.length && new Date(nowMs).getUTCMinutes() < 15) {
      await tg.send(cfg.token, cfg.chat, "error", "El Radar tiene un problema", problems.join("\n\n"), site);
      action = "avisó";
    }
  }

  res.status(200).json({ ok: !problems.length, mode: mode, problems: problems, tokensAt: tokensAt, claude: claude, lastRun: last, errStreak: streak, action: action, dry: dry });
};
