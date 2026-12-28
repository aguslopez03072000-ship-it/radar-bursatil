// Prueba el código antes de que el servidor lo use: node revisar.js <carpeta con la versión nueva>
// Lo corre radar-actualizar (ver instalar.sh). Sale con 0 si todo carga y los dos radares arrancan; si no, con 1.
// Ve errores de sintaxis, archivos que faltan y fallas al cargar o al arrancar. No ve errores de cálculo ni de lógica.
// No usa claves: los radares se prueban sin variables del servidor y sin la revisión de cada minuto.

const fs = require("fs");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

const dir = path.resolve(process.argv[2] || path.join(__dirname, ".."));
const env = { PATH: process.env.PATH || "/usr/bin:/bin" };
const errores = [];

function archivos(carpeta) {
  const full = path.join(dir, carpeta);
  return fs.existsSync(full) ? fs.readdirSync(full).filter(function (f) { return f.endsWith(".js"); }).map(function (f) { return path.join(full, f); }) : [];
}
function correr(args, f) {
  const r = spawnSync(process.execPath, args, { env: env, encoding: "utf8", timeout: 20000 });
  if (r.status !== 0) errores.push(path.relative(dir, f) + ": " + (String(r.stderr).split("\n").find(function (l) { return /Error/.test(l); }) || "no terminó de cargar"));
}
// Arranca el radar en un puerto de prueba y espera a que avise que está escuchando.
function arrancar(radar, port) {
  return new Promise(function (resolve) {
    const p = spawn(process.execPath, [path.join(dir, "servidor", "servidor.js"), radar], { env: Object.assign({ PORT: String(port), REVISAR: "no" }, env) });
    let salida = "", listo = false;
    const corte = setTimeout(function () { p.kill("SIGKILL"); }, 20000);
    const leer = function (d) { salida += d; if (!listo && salida.indexOf("en el puerto") >= 0) { listo = true; p.kill("SIGKILL"); } };
    p.stdout.on("data", leer); p.stderr.on("data", leer);
    p.on("close", function () {
      clearTimeout(corte);
      if (!listo) errores.push("el radar " + radar + " no arranca: " + (salida.split("\n").find(function (l) { return /Error/.test(l); }) || "sin respuesta"));
      resolve();
    });
  });
}

(async function () {
  const api = archivos("api").concat(archivos("tokens/api"));
  if (!api.length) errores.push("no encontré el código en " + dir);
  api.concat(archivos("servidor")).forEach(function (f) { correr(["--check", f], f); });
  if (!errores.length) api.forEach(function (f) { correr(["-e", "require(" + JSON.stringify(f) + "); process.exit(0)"], f); });
  if (!errores.length) { await arrancar("bursatil", 18081); await arrancar("tokens", 18082); }
  if (errores.length) { console.error(errores.slice(0, 5).join("\n")); process.exit(1); }
  console.log("Código revisado: " + api.length + " archivos cargan y los dos radares arrancan.");
})();
