// Control de las tareas programadas de Claude. Empieza con "_" para que no se publique como ruta.
// Cada tarea, al terminar, llama a /api/latido?t=<id>. Si pasan más de GRACE_MIN minutos desde su horario y no llamó,
// es que no corrió o se cortó (por ejemplo, por el límite de uso de Claude), y /api/health avisa por Telegram.
// Si cambia el horario de una tarea en Claude, hay que cambiarlo también acá.

const fs = require("fs");
const path = require("path");

const KEY = "radar:latidos";
const GRACE_MIN = 45;        // una corrida normal tarda menos de 15 minutos
const EARLY_MS = 2 * 60000;  // margen por diferencias de reloj
const SINCE = Date.parse("2026-12-16T11:59:00-03:00"); // antes de esta hora las tareas todavía no mandaban el latido
const AR_MS = -3 * 3600000;  // Argentina no cambia la hora
const ALL = [0, 1, 2, 3, 4, 5, 6], WEEK = [1, 2, 3, 4, 5], WEEKEND = [0, 6];

const hourly = [];
for (let h = 10; h <= 22; h++) hourly.push(h + ":07");
const TASKS = [
  // { id: "lista", ... } — apagada el 21/12: Agus quiere el motivo una sola vez por día (lo da la tarea de las 18:20)
  { id: "movimientos", name: "Alertas ±15% y reportes de la lista", days: WEEK, times: ["18:20"] }, // una vez por día desde el 21/12 (para ahorrar el plan)
  { id: "finde", name: "Alertas fin de semana (BingX 24/7)", days: WEEKEND, times: ["10:20", "21:20"], since: Date.parse("2026-12-21T12:05:00-03:00") }, // reactivada el 21/12 a las 12:05 (estuvo pausada desde el 19/12)
  { id: "bitcoin", name: "Alerta bitcoin ±10% (diaria)", days: ALL, times: ["8:17"], since: Date.parse("2026-12-21T12:05:00-03:00") }, // reactivada el 21/12 a las 12:05 (estuvo pausada desde el 19/12)
  { id: "cartera", name: "Cartera de Claude", days: ALL, times: ["12:37", "14:37", "17:37"], since: Date.parse("2026-12-21T12:05:00-03:00") }, // reactivada el 21/12 a las 12:05 (estuvo pausada desde el 19/12)
  { id: "estudio", name: "Estudio semanal de la Cartera de Claude", days: [0], times: ["18:47"], since: Date.parse("2026-12-23T00:00:00-03:00") }, // aprobada por Agus el 22/12
  { id: "tokens", name: "Cartera de tokens de Claude", days: ALL, times: ["17:43"], since: Date.parse("2026-12-21T12:05:00-03:00") }, // una vez por día desde el 21/12 (para ahorrar el plan); reactivada el 21/12 a las 12:05 (estuvo pausada desde el 19/12)
  { id: "preguntas", name: "Preguntas a Claude", days: ALL, times: ["10:27"], since: Date.parse("2026-12-21T12:05:00-03:00") }, // una vez por día desde el 21/12
  // Esta no manda latido: se nota que corrió porque actualiza data.json.
  { id: "diario", name: "Radar bursátil diario", days: WEEK, times: ["8:40"], file: "data.json" }
];
const STATES = {
  ok: null,
  "sin-datos": "corrió, pero no pudo leer los precios o los datos que necesita",
  "sin-subir": "corrió, pero no pudo subir los cambios a GitHub"
};

// Último horario que ya tendría que haber terminado (en ms), o null si es anterior a SINCE.
function lastDue(task, nowMs) {
  const limit = nowMs - GRACE_MIN * 60000;
  const ar = new Date(nowMs + AR_MS);
  for (let back = 0; back < 8; back++) {
    const midnight = Date.UTC(ar.getUTCFullYear(), ar.getUTCMonth(), ar.getUTCDate() - back);
    if (task.days.indexOf(new Date(midnight).getUTCDay()) < 0) continue;
    const slots = task.times.map(function (t) { const p = t.split(":"); return midnight - AR_MS + (+p[0] * 60 + +p[1]) * 60000; })
      .filter(function (s) { return s <= limit; });
    if (slots.length) { const s = Math.max.apply(null, slots); return s >= Math.max(SINCE, task.since || 0) ? s : null; }
  }
  return null;
}

function arDay(ms) { return new Date(ms + AR_MS).toISOString().slice(0, 10); }
function fileBeat(task) {
  try { return Date.parse(JSON.parse(fs.readFileSync(path.join(__dirname, "..", task.file), "utf8")).updated) || 0; } catch (e) { return 0; }
}

// Qué tareas fallaron: [{ id, name, slot, why }]. beats: { id: { at, estado } }.
function failures(beats, nowMs, readFile) {
  const out = [];
  TASKS.forEach(function (t) {
    const slot = lastDue(t, nowMs);
    const b = (beats && beats[t.id]) || null;
    if (t.file) {
      if (slot && arDay((readFile || fileBeat)(t)) < arDay(slot)) out.push({ id: t.id, name: t.name, slot: slot, why: "no actualizó la página" });
      return;
    }
    // Una corrida que avisó que le fue mal se informa enseguida, sin esperar el plazo.
    if (b && b.at >= SINCE && STATES[b.estado] && (!slot || b.at >= slot - EARLY_MS)) { out.push({ id: t.id, name: t.name, slot: b.at, why: STATES[b.estado] }); return; }
    if (slot && (!b || b.at < slot - EARLY_MS)) out.push({ id: t.id, name: t.name, slot: slot, why: "no corrió o se cortó antes de terminar" });
  });
  return out;
}

module.exports = { KEY: KEY, TASKS: TASKS, STATES: STATES, GRACE_MIN: GRACE_MIN, SINCE: SINCE, lastDue: lastDue, failures: failures };
