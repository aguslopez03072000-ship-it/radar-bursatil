// Contraseña de los controles de la cuenta real (frenar, reanudar, freno, cerrar todo, desconectar y conectar otra clave).
// Pedido de Agus del 26/12/2026. Empieza con "_": no es ruta.
//
// La crea y la cambia Agus desde la pestaña Real, en un dispositivo suyo. Acá se guarda solo una huella (scrypt con sal):
// no se puede leer de vuelta, ni desde la memoria ni desde su respaldo. No se escribe en ningún registro ni pasa por
// Telegram: una vez creada, los comandos del bot que tocan la cuenta real mandan a la página.
// Después de 5 intentos fallidos se bloquea 15 minutos. No toca los frenos automáticos ni los stops.
// Si Agus la olvida: borra la clave "Radar real" en BingX (eso corta todo) y le pide a Claude que borre KEY.
const crypto = require("crypto");
const store = require("./_store");

const KEY = "radar:real:candado", TRIES = KEY + ":intentos";
const MAX_TRIES = 5, LOCK_MS = 15 * 60000, MIN = 8, MAX = 100;

function hash(pass, salt) {
  return new Promise(function (ok, bad) { crypto.scrypt(String(pass).normalize("NFC"), salt, 32, { N: 16384, r: 8, p: 1 }, function (e, k) { if (e) bad(e); else ok(k); }); });
}
// Si la memoria falla, tira error: nunca se toma como "sin contraseña".
async function exists() { return !!(await store.getJSON(KEY)); }
async function check(pass) {
  const c = await store.getJSON(KEY);
  if (!c) return;
  if (typeof pass !== "string" || !pass) throw new Error("Falta la contraseña de los controles.");
  if (pass.length > MAX) throw new Error("Contraseña equivocada.");
  // El intento se cuenta antes de mirar si es correcta, para que muchos pedidos a la vez no esquiven el tope.
  const n = await store.cmd(["INCR", TRIES]);
  if (n === 1 || n === MAX_TRIES) await store.cmd(["PEXPIRE", TRIES, LOCK_MS]);
  if (n > MAX_TRIES) throw new Error("Demasiados intentos fallidos. Esperá 15 minutos. Si es urgente, cerrá desde la app de BingX.");
  const k = await hash(pass, Buffer.from(c.salt, "base64"));
  if (!crypto.timingSafeEqual(k, Buffer.from(c.hash, "base64"))) throw new Error(n >= MAX_TRIES ? "Contraseña equivocada. Se bloqueó por 15 minutos." : "Contraseña equivocada. Te quedan " + (MAX_TRIES - n) + (MAX_TRIES - n === 1 ? " intento." : " intentos."));
  await store.del(TRIES);
}
async function set(pass, old) {
  await check(old);
  if (typeof pass !== "string" || pass.length < MIN) throw new Error("La contraseña tiene que tener al menos " + MIN + " caracteres.");
  if (pass.length > MAX) throw new Error("La contraseña es muy larga (máximo " + MAX + " caracteres).");
  const salt = crypto.randomBytes(16);
  await store.setJSON(KEY, { salt: salt.toString("base64"), hash: (await hash(pass, salt)).toString("base64"), at: Date.now() });
}
module.exports = { exists: exists, check: check, set: set, MIN: MIN };
