// Señal de que una tarea programada de Claude terminó. La llama cada tarea en su último paso:
// GET /api/latido?t=<id>&estado=ok|sin-datos|sin-subir
// Los ids y los horarios están en api/_tareas.js. No acepta textos libres: la dirección es pública.

const store = require("./_store");
const tareas = require("./_tareas");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const q = req.query || {};
  const id = String(q.t || ""), estado = String(q.estado || "ok");
  const task = tareas.TASKS.find(function (t) { return t.id === id && !t.file; });
  if (!task || !Object.prototype.hasOwnProperty.call(tareas.STATES, estado)) { res.status(400).json({ ok: false, error: "Tarea o estado desconocido" }); return; }
  if (!store.enabled()) { res.status(503).json({ ok: false, error: "Sin memoria fija" }); return; }
  try {
    await store.cmd(["HSET", tareas.KEY, id, JSON.stringify({ at: Date.now(), estado: estado })]);
    res.status(200).json({ ok: true, tarea: task.name, estado: estado });
  } catch (e) { res.status(503).json({ ok: false, error: "No se pudo guardar" }); }
};
