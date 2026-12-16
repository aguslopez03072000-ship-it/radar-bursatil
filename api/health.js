// Control de fallas del Radar bursátil.
// GET /api/health          revisa y, si algo anda mal, avisa por Telegram (⚠️ RADAR: ALGO FALLÓ)
// GET /api/health?dry=1    revisa sin avisar
// Lo llama la acción de GitHub .github/workflows/health.yml cada 15 minutos.
//
// Con la memoria fija (Upstash) mira la última revisión de /api/rapid: avisa si no corre hace más de 8 minutos
// (la revisión del servidor se frenó) o si las últimas 10 revisiones seguidas tuvieron errores.
// Avisa una vez y, si el problema sigue, repite cada 2 horas. Cuando se arregla, avisa que volvió a funcionar.
// Sin la memoria fija solo puede probar que Yahoo, BingX y Telegram respondan, y avisa como mucho una vez por hora.

const tg = require("./_telegram");
const store = require("./_store");
const futures = require("./_futures");

const STALE_MIN = 8, STREAK = 10, REPEAT = 2 * 3600000;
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

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const q = req.query || {};
  const dry = q.dry === "1";
  const nowMs = Date.now();
  const cfg = tg.config();
  const host = req.headers && (req.headers["x-forwarded-host"] || req.headers.host);
  const site = host ? "https://" + host + "/" : null;
  const problems = [];
  let last = null, streak = 0, mode;

  if (store.enabled()) {
    mode = "memoria fija";
    try {
      [last, streak] = await Promise.all([store.getJSON("radar:lastRun"), store.cmd(["GET", "radar:errStreak"]).then(function (x) { return parseInt(x || "0", 10) || 0; })]);
    } catch (e) { problems.push("No pude leer la memoria del servidor: " + String(e && e.message || e)); }
    if (last && last.at) {
      const age = Math.round((nowMs - last.at) / 60000);
      if (age > STALE_MIN) problems.push("El Radar no revisa el mercado desde hace " + age + " minutos (última revisión: " + fmtAR(last.at) + "). El servidor responde, pero la revisión está frenada: probá reiniciarlo desde Oracle (Compute > Instances > radares > Reboot).");
      const crit = last.critical || last.problems || [];
      if (streak >= STREAK && crit.length) problems.push("Las últimas " + streak + " revisiones tuvieron errores. El último: " + crit.slice(0, 3).join("; ") + ".");
    } else if (!problems.length) {
      problems.push("Todavía no hay ninguna revisión guardada. Si conectaste la base recién, esperá un par de minutos.");
    }
  } else {
    mode = "sin memoria fija";
    Array.prototype.push.apply(problems, await probe());
  }

  let action = "nada";
  const firstRun = store.enabled() && !last && problems.length === 1 && /Todavía no hay/.test(problems[0]);
  if (!dry && cfg.token && cfg.chat && !firstRun) {
    if (store.enabled()) {
      const down = await store.getJSON("radar:health:down").catch(function () { return null; });
      if (problems.length) {
        if (!down || nowMs - down.alertedAt > REPEAT) {
          await tg.send(cfg.token, cfg.chat, "error", down ? "Sigue con problemas" : "El Radar tiene un problema", problems.join("\n\n"), site);
          await store.setJSON("radar:health:down", { since: down ? down.since : nowMs, alertedAt: nowMs }, 7 * 86400000);
          action = "avisó";
        } else action = "ya avisado";
      } else if (down) {
        await tg.send(cfg.token, cfg.chat, "radar", "El Radar volvió a funcionar", "Tenía problemas desde " + fmtAR(down.since) + ". Ya revisa el mercado con normalidad.", site);
        await store.del("radar:health:down");
        action = "avisó que volvió";
      }
    } else if (problems.length && new Date(nowMs).getUTCMinutes() < 15) {
      await tg.send(cfg.token, cfg.chat, "error", "El Radar tiene un problema", problems.join("\n\n"), site);
      action = "avisó";
    }
  }

  res.status(200).json({ ok: !problems.length, mode: mode, problems: problems, lastRun: last, errStreak: streak, action: action, dry: dry });
};
