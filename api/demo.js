// Cartera de prueba de Claude, para la página (pestaña "Claude") y para las revisiones programadas de Claude.
// GET /api/demo   → efectivo, valor, posiciones abiertas con su resultado, operaciones cerradas, días (gráfico y calendario).
// Es dinero ficticio: las órdenes salen de demo/orders.json y las ejecuta /api/rapid (ver _demo.js).

const demo = require("./_demo");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=60");
  try {
    res.status(200).json(await demo.getView(Date.now()));
  } catch (e) {
    res.status(200).json({ enabled: true, started: false, error: String(e && e.message || e) });
  }
};
