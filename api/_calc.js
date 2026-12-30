// Precio de liquidación de un perpetuo con margen aislado. Lo usan las carteras.
// El archivo empieza con "_" para que Vercel no lo publique como ruta.

// Margen de mantenimiento: con 0,4% la cuenta coincide con la calculadora de BingX
// (NVDA largo x4 a 133,61 con margen aislado: liquidación 100,60).
const MMR = 0.004;
function liqPrice(e, lev, long) { return long ? e * (1 - 1 / lev) / (1 - MMR) : e * (1 + 1 / lev) / (1 + MMR); }

module.exports = { liqPrice: liqPrice, MMR: MMR };
