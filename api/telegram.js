// Bot de Telegram en las dos direcciones: recibe los comandos y los botones de los avisos.
// POST /api/telegram           lo llama Telegram (webhook) con cada mensaje o botón tocado
// GET  /api/telegram?setup=1   conecta el webhook y carga la lista de comandos (abrirlo una vez después de publicar)
// GET  /api/telegram           muestra el estado del webhook
// Solo responde al chat de TELEGRAM_CHAT_ID. Guarda niveles y ajustes en la memoria fija (Upstash).

const tg = require("./_telegram");
const store = require("./_store");
const signals = require("./_signals");
const futures = require("./_futures");
const journal = require("./_journal");
const calc = require("./_calc");
const positions = require("./_positions");
const learn = require("./_learn");
const demo = require("./_demo");
const preguntas = require("./_preguntas");
const espejo = require("./_espejo");
const real = require("./_real");
const candado = require("./_candado");

const SETTINGS = "radar:settings", LEVELS = "radar:levels";
const DEFAULTS = { learn: true, filter: false, muteUntil: 0, capital: null, marginPct: 10, lev: 5, fee: 0.05 };
const COMMANDS = [
  ["nivel", "Avisame cuando una acción pase un precio: /nivel TSLA 400"],
  ["niveles", "Ver tus niveles"],
  ["borrar", "Borrar un nivel: /borrar 2 o /borrar TSLA"],
  ["calc", "Calcular una posición: /calc TSLA 364,18 (o /calc TSLA 364,18 corto)"],
  ["capital", "Tu capital en BingX: /capital 1000"],
  ["margen", "Margen por operación en % de tu capital: /margen 10"],
  ["apalancamiento", "Apalancamiento para los cálculos: /apalancamiento 5"],
  ["comision", "Comisión por lado en %: /comision 0,05"],
  ["posiciones", "Tus posiciones abiertas en BingX"],
  ["sec", "Tu nombre y email para la SEC: /sec Agus Lopez tu@email.com"],
  ["filtro", "Recibir solo las rupturas sin historial en contra (activar o desactivar)"],
  ["silencio", "Pausar los avisos: /silencio 2h, /silencio 30m o /silencio no"],
  ["diario", "Cómo vienen las señales"],
  ["rupturas", "Qué rupturas te avisa: /rupturas mejores, /rupturas si (todas) o /rupturas no"],
  ["aprendizaje", "Qué tipos de señal vienen funcionando y cuáles dejé de mandarte (/aprendizaje no para apagarlo)"],
  ["demo", "Cartera de prueba de Claude: /demo, /demo depositar 500 o /demo reset 1000"],
  ["pregunta", "Preguntarle a Claude por una operación: /pregunta ¿cómo ves un largo x3 en NVDA?"],
  ["preguntas", "Tus últimas preguntas a Claude y sus respuestas"],
  ["bingxdemo", "La copia de mi cartera en tu cuenta demo de BingX"],
  ["bingxreal", "La copia de mi cartera en tu BingX real: saldo, posiciones y freno"],
  ["frenar", "Frena la copia en tu BingX real: no abre nada nuevo"],
  ["reanudar", "Vuelve a copiar en tu BingX real"],
  ["cerrarreal", "Cierra todas las posiciones que copié en tu BingX real (pide confirmación)"],
  ["freno", "Cambia el freno de la cuenta real: /freno 80 (en USDT)"],
  ["enlace", "Marcar tu celular o tu compu como tuyos en la página (para ver el botón de Telegram)"],
  ["clave", "Proteger la revisión de cada minuto con una clave"],
  ["estado", "Cómo está el Radar"],
  ["ayuda", "Lista de comandos"]
];

function num(x) { if (x == null) return NaN; let v = String(x).trim().replace(/^[<>]/, "").replace(/\s/g, ""); if (v.indexOf(",") !== -1) v = v.replace(/\./g, "").replace(",", "."); return parseFloat(v); }
function n2(x, d) { return Number(x).toLocaleString("es-AR", { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d }); }
function fmtAR(ms) { return new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms)); }
const esc = tg.esc;

async function settings() { return Object.assign({}, DEFAULTS, (await store.getJSON(SETTINGS)) || {}); }
async function saveSettings(patch) { const s = Object.assign(await settings(), patch); await store.setJSON(SETTINGS, s); return s; }

// Precio actual: Yahoo y, si falla, el perpetuo de BingX.
async function priceOf(ticker) {
  try {
    const s = await signals.yahooChart(ticker, "1d", "1m");
    const p = s.meta.regularMarketPrice || s.meta.chartPreviousClose;
    if (p) return { price: p, currency: s.meta.currency || "USD", name: s.meta.shortName || s.meta.longName || ticker };
  } catch (e) { /* sigue con BingX */ }
  const maps = await futures.futuresMaps().catch(function () { return {}; });
  const bx = signals.directPerp(maps.bingx, ticker);
  return bx ? { price: bx.price, currency: "USD", name: ticker } : null;
}

// Cuánto se mueve la acción en un día normal: promedio de (máximo − mínimo) / cierre de las últimas 14 ruedas.
async function dailyMove(ticker) {
  try {
    const s = await signals.yahooChart(ticker, "1mo", "1d");
    const r = [];
    for (let i = 0; i < s.t.length; i++) if (s.h[i] > 0 && s.l[i] > 0 && s.c[i] > 0) r.push((s.h[i] - s.l[i]) / s.c[i] * 100);
    const last = r.slice(-14);
    return last.length >= 5 ? last.reduce(function (a, b) { return a + b; }, 0) / last.length : null;
  } catch (e) { return null; }
}

async function botLevels() {
  const h = await store.hgetall(LEVELS);
  return Object.keys(h).sort().map(function (k) { return Object.assign({ id: k }, store.parse(h[k]) || {}); });
}

async function addLevel(ticker, dir, price, note) {
  const id = ticker + "|" + dir + "|" + price;
  const l = { ticker: ticker }; l[dir] = price;
  if (note) l.note = note;
  l.added = new Date().toISOString().slice(0, 10);
  await store.cmd(["HSET", LEVELS, id, JSON.stringify(l)]);
  return l;
}

const HELP = "Comandos del Radar:\n\n" + COMMANDS.map(function (c) { return "/" + c[0] + " — " + c[1]; }).join("\n");
const NEED_STORE = "Para guardar eso necesito la memoria del servidor, que no está configurada. Se arregla corriendo de nuevo el instalador (servidor/README.md).";

async function command(text, site) {
  const parts = text.trim().split(/\s+/);
  const cmd = parts[0].replace(/^\//, "").replace(/@.*$/, "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const args = parts.slice(1);
  const needs = ["clave", "sec", "nivel", "niveles", "borrar", "capital", "margen", "riesgo", "apalancamiento", "comision", "filtro", "silencio", "diario", "calc", "aprendizaje", "enlace", "demo", "rupturas", "pregunta", "preguntas", "bingxreal", "frenar", "reanudar", "freno", "cerrarreal"];
  if (needs.indexOf(cmd) !== -1 && !store.enabled()) return { text: NEED_STORE };

  if (cmd === "start" || cmd === "ayuda" || cmd === "help") return { text: HELP };

  if (cmd === "nivel") {
    const t = (args[0] || "").toUpperCase();
    if (!/^[A-Z0-9.\-^=]{1,15}$/.test(t) || args.length < 2) return { text: esc("Así: /nivel TSLA 400 (te aviso cuando lo cruce). Con > o < elegís el sentido: /nivel TSLA >400, /nivel TSLA <350. Podés agregar una nota al final.") };
    const lv = num(args[1]);
    if (!(lv > 0)) return { text: "No entendí el precio. Ejemplo: /nivel TSLA 400" };
    let dir = /^>/.test(args[1]) ? "above" : /^</.test(args[1]) ? "below" : null;
    const p = await priceOf(t);
    if (!dir) {
      if (!p) return { text: esc("No encontré el precio de " + t + " para saber si el nivel está arriba o abajo. Indicá el sentido: /nivel " + t + " >" + args[1] + " o /nivel " + t + " <" + args[1]) };
      dir = lv > p.price ? "above" : "below";
    }
    await addLevel(t, dir, lv, args.slice(2).join(" ").slice(0, 120));
    return { text: "Listo: te aviso cuando " + esc(t) + (dir === "above" ? " pase hacia arriba " : " pierda ") + n2(lv) + "." + (p ? " Ahora está en " + n2(p.price) + " (" + (p.price ? n2((lv / p.price - 1) * 100, 1) : "-") + "% de distancia)." : "") + "\nSi tiene perpetuo en BingX lo miro las 24 horas; si no, en el horario de su mercado." };
  }

  if (cmd === "niveles") {
    const mine = await botLevels();
    let file = [];
    if (site) { try { const r = await fetch(site + "levels.json?t=" + Date.now()); if (r.ok) file = ((await r.json()).levels) || []; } catch (e) { /* sin archivo */ } }
    if (!mine.length && !file.length) return { text: "No tenés niveles cargados. Agregá uno con /nivel TSLA 400" };
    const lines = mine.map(function (l, i) { return (i + 1) + ". " + l.ticker + (l.above ? " pasa " + n2(l.above) : " pierde " + n2(l.below)) + (l.note ? " — " + esc(l.note) : ""); });
    file.forEach(function (l) { ["above", "below"].forEach(function (d) { if (l[d]) lines.push("• " + l.ticker + (d === "above" ? " pasa " : " pierde ") + n2(+l[d]) + " (de levels.json)"); }); });
    return { text: "Tus niveles:\n" + lines.join("\n") + (mine.length ? "\n\nPara borrar: /borrar 1 o /borrar " + mine[0].ticker : "") };
  }

  if (cmd === "borrar") {
    const mine = await botLevels();
    const a = (args[0] || "").toUpperCase();
    let del = [];
    if (/^\d+$/.test(a)) { const l = mine[parseInt(a, 10) - 1]; if (l) del = [l]; }
    else if (a === "TODO" || a === "TODOS") del = mine;
    else if (a) del = mine.filter(function (l) { return l.ticker === a; });
    if (!del.length) return { text: "No encontré ese nivel. Mirá la lista con /niveles y borrá con /borrar 1, /borrar TSLA o /borrar todos." };
    await store.cmd(["HDEL", LEVELS].concat(del.map(function (l) { return l.id; })));
    return { text: "Borré " + del.length + (del.length === 1 ? " nivel." : " niveles.") };
  }

  if (cmd === "sec") {
    const txt = args.join(" ").trim();
    const s0 = await settings();
    if (!txt) return { text: s0.secUA ? "Te identificás ante la SEC como: " + esc(s0.secUA) + ". Para cambiarlo: /sec Nombre Apellido tu@email.com" : "La SEC pide un nombre y un email de contacto para dejar consultar su base. Mandame: /sec Nombre Apellido tu@email.com" };
    if (!/\S+@\S+\.\S+/.test(txt) || txt.length > 120) return { text: "Necesito tu nombre y un email, por ejemplo: /sec Agus Lopez tu@email.com" };
    await saveSettings({ secUA: txt.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7E]/g, "") });
    return { text: "Guardado. Desde la próxima revisión, el Radar consulta a la SEC con ese nombre y email. En un par de minutos mirá /estado: el error de la SEC tendría que desaparecer." };
  }

  if (cmd === "clave") {
    const rk = await store.getJSON("radar:rapidkey");
    if (rk && rk.key && rk.active && !/^nueva$/i.test(args[0] || "")) return { text: "🔒 La revisión de cada minuto ya está protegida con clave desde " + fmtAR(rk.since || Date.now()) + ". Si necesitás cambiarla, mandá /clave nueva." };
    if (rk && rk.key && !rk.active && !/^nueva$/i.test(args[0] || "")) return { text: "La clave todavía no se activó. Tu servidor la toma solo en la próxima revisión: esperá un minuto y mirá /estado." };
    const key = require("crypto").randomBytes(12).toString("base64url");
    await store.setJSON("radar:rapidkey", { key: key, old: rk && rk.key ? rk.key : null, active: false, created: Date.now() });
    return { text: "Generé una clave nueva." + (rk && rk.key ? " La anterior sigue valiendo hasta que se active esta." : "") + " No tenés que hacer nada: tu servidor la usa solo desde la próxima revisión." };
  }

  if (cmd === "posiciones") {
    if (!positions.enabled()) return { text: "Para ver tus posiciones necesito una clave de API de BingX de solo lectura: corré de nuevo el instalador en tu servidor (sudo bash instalar.sh) y pegala cuando pida BINGX_API_KEY y BINGX_API_SECRET. En las demás, Enter." };
    return { text: esc(positions.describe(await positions.snapshot())) };
  }

  if (cmd === "comision" && /^auto/i.test(args[0] || "")) {
    if (!positions.enabled()) return { text: "Para traer tu comisión de BingX necesito la clave de solo lectura (BINGX_API_KEY y BINGX_API_SECRET): se carga corriendo de nuevo el instalador en tu servidor." };
    const f = await positions.takerFee();
    if (!(f >= 0)) return { text: "BingX no me dio la comisión. Cargala a mano: /comision 0,05" };
    await saveSettings({ fee: f * 100 });
    return { text: "Tu comisión en BingX (taker) es " + n2(f * 100, 3) + "% por lado. La guardé para los cálculos." };
  }

  if (cmd === "riesgo") return { text: "Como operás sin stop loss, ahora el cálculo va por margen: cuánto de tu capital ponés en cada operación. Usá /margen, por ejemplo /margen 10 (10% de tu capital por operación)." };

  if (cmd === "capital" || cmd === "margen" || cmd === "apalancamiento" || cmd === "comision") {
    const v = num(args[0]);
    const key = { capital: "capital", margen: "marginPct", apalancamiento: "lev", comision: "fee" }[cmd];
    const lim = { capital: [1, 1e9], marginPct: [0.5, 100], lev: [1, 200], fee: [0, 1] }[key];
    if (!(v >= lim[0] && v <= lim[1])) {
      const s = await settings();
      const now = "Valor actual: " + (s[key] == null ? "sin cargar" : n2(s[key])) + ". ";
      const ex = { capital: "1000", marginPct: "10", lev: "5", fee: "0,05" }[key];
      if (args[0]) return { text: now + "Tiene que estar entre " + n2(lim[0], lim[0] % 1 ? 2 : 0) + " y " + n2(lim[1], 0) + ". Ejemplo: /" + cmd + " " + ex };
      return { text: now + "Para cambiarlo: /" + cmd + " " + ex };
    }
    const patch = {}; patch[key] = v;
    await saveSettings(patch);
    return { text: "Guardado: " + { capital: "capital US$" + n2(v), marginPct: "margen " + n2(v, v % 1 ? 1 : 0) + "% de tu capital por operación", lev: "apalancamiento x" + n2(v, 0), fee: "comisión " + n2(v) + "% por lado" }[key] + "." + (key === "lev" && v >= 20 ? " Ojo: con x" + n2(v, 0) + " un movimiento de " + n2(100 / v, 1) + "% en contra te liquida." : "") };
  }

  if (cmd === "calc") {
    const t = (args[0] || "").toUpperCase();
    const hasT = /^[A-Z][A-Z0-9.\-]{0,9}$/.test(t);
    const rest = args.slice(hasT ? 1 : 0);
    const short = rest.some(function (a) { return /^(corto|short|c)$/i.test(a); });
    let entry = num(rest.filter(function (a) { return !/^(corto|short|largo|long|c|l)$/i.test(a); })[0]);
    let daily = null;
    if (hasT) daily = await dailyMove(t);
    if (!(entry > 0) && hasT) { const p0 = await priceOf(t); entry = p0 ? p0.price : NaN; }
    if (!(entry > 0)) return { text: "Así: /calc TSLA 364,18 (largo) o /calc TSLA 364,18 corto. Si no ponés precio, uso el actual." };
    const s = await settings();
    const r = calc.size({ ticker: hasT ? t : null, entry: entry, long: !short, capital: s.capital, marginPct: s.marginPct, lev: s.lev, fee: s.fee, dailyMovePct: daily });
    return { text: esc(r.text) };
  }

  if (cmd === "filtro") {
    const s = await settings();
    const on = args[0] ? /^(si|sí|on|activar|1)$/i.test(args[0]) : !s.filter;
    await saveSettings({ filter: on });
    return { text: on ? "Filtro activado: las rupturas con historial en contra (⚠️) no te llegan, pero se anotan igual en el diario para comparar." : "Filtro desactivado: te llegan todas las rupturas, con ⭐ o ⚠️ según su historial." };
  }

  if (cmd === "rupturas") {
    const s = await settings();
    const a = (args[0] || "").toLowerCase();
    const cur = s.orbAlerts === true || s.orbAlerts === "todas" ? "todas" : s.orbAlerts === false || s.orbAlerts === "no" ? "no" : "mejores";
    const DESC = { todas: "te llegan todas", no: "no te llega ninguna", mejores: "te llegan solo las mejores: volumen fuerte, historial a favor en esa acción y un peor recorrido en contra que no te liquidaría con tu apalancamiento" };
    let mode = null;
    if (/^(mejores|buenas|filtradas|algunas)$/.test(a)) mode = "mejores";
    else if (/^(si|sí|todas|on|1|prender|activar)$/.test(a)) mode = "todas";
    else if (/^(no|ninguna|off|0|apagar|desactivar)$/.test(a)) mode = "no";
    else return { text: "Avisos de rupturas del rango de apertura: " + DESC[cur] + ". Con /rupturas mejores, /rupturas si (todas) o /rupturas no (ninguna) lo cambiás. Las que no te llegan se siguen buscando: aparecen en la página (Señales), entran en el resumen después del cierre y cuentan para el aprendizaje." };
    await saveSettings({ orbAlerts: mode });
    return { text: "Listo: de las rupturas del rango de apertura, " + DESC[mode] + ". Las demás las ves en la página, en Señales, y en el resumen después del cierre." };
  }

  if (cmd === "aprendizaje") {
    const s = await settings();
    let on = s.learn !== false;
    const a = (args[0] || "").toLowerCase();
    let head = "";
    if (a) {
      if (/^(si|sí|on|activar|1)$/.test(a)) on = true;
      else if (/^(no|off|desactivar|0)$/.test(a)) on = false;
      else return { text: "Así: /aprendizaje para verlo, /aprendizaje no para apagarlo o /aprendizaje si para prenderlo." };
      await saveSettings({ learn: on });
      head = (on ? "Aprendizaje activado: las señales de tipos que vienen perdiendo no te llegan (se anotan igual en el diario y vuelven si mejoran)." : "Aprendizaje desactivado: te llegan todas las señales. Las de tipos que vienen perdiendo llegan marcadas con 📉.") + "\n\n";
    }
    // Se recalcula con lo último del diario (sin avisar cambios: eso lo hace el resumen de después del cierre).
    let st = null;
    try { st = (await learn.refresh(Date.now(), on, { quiet: true })).state; } catch (e) { st = await learn.getState(); }
    const t = head + learn.describe(st, on);
    return { text: esc(t.length > 4000 ? t.slice(0, 3990) + "…" : t) };
  }

  if (cmd === "demo") {
    // Solo Agus pone plata en la cartera de prueba de Claude. Se aplica en la próxima revisión (menos de un minuto).
    const a = (args[0] || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    if (a) {
      const amount = num(args[1]);
      if (!/^(depositar|deposito|sumar|agregar|reset|resetear|reiniciar)$/.test(a)) return { text: "Así: /demo para ver cómo va, /demo depositar 500 para darle más plata o /demo reset 1000 para cerrar todo y dejarla en ese monto." };
      if (!(amount > 0 && amount <= 1e7)) return { text: "Decime el monto en dólares, por ejemplo: /demo " + (/^res|^rei/.test(a) ? "reset 1000" : "depositar 500") };
      const reset = /^(reset|resetear|reiniciar)$/.test(a);
      await demo.enqueue({ type: reset ? "reset" : "dep", usd: Math.round(amount * 100) / 100 });
      return { text: reset ? "Anotado: en menos de un minuto cierro todo lo que tengo abierto y la cartera queda en US$" + n2(amount) + ". Te aviso cuando esté." : "Anotado: en menos de un minuto se acreditan US$" + n2(amount) + " en mi cartera. Te aviso cuando esté." };
    }
    const v = await demo.getView(Date.now());
    if (!v.started) return { text: "La cartera todavía no arrancó: se crea sola con US$1.000 en la próxima revisión del Radar." };
    const pc = function (x) { if (x == null) return "-"; const v = n2(Math.abs(x), 1); return (v === "0,0" ? "" : x > 0 ? "+" : "−") + v + "%"; };
    const sg = function (x) { return (Math.abs(x) < 0.005 ? "" : x > 0 ? "+" : "−") + "US$" + n2(Math.abs(x)); };
    const lines = ["Vale US$" + n2(v.equity) + " (pusiste US$" + n2(v.deposits) + ": " + sg(v.totalPnl) + ", " + pc(v.totalPct) + ").", "Hoy " + sg(v.today.pnl) + " · 7 días " + sg(v.d7.pnl) + " · 30 días " + sg(v.d30.pnl) + ".", "Efectivo US$" + n2(v.cash) + ", invertido US$" + n2(v.invested) + "."];
    if (v.positions.length) lines.push("\nAbiertas:\n" + v.positions.map(function (p) { return (p.market === "spot" ? p.symbol + " spot" : p.symbol + " " + (p.side === "short" ? "corto" : "largo") + " x" + p.lev) + ": " + sg(p.pnl) + " (" + pc(p.pnlPct) + ")"; }).join("\n"));
    else lines.push("\nSin posiciones abiertas.");
    lines.push("\nOperaciones cerradas: " + v.trades.closed + " (" + v.trades.wins + " ganadas, " + v.trades.losses + " perdidas). Detalle en la página, pestaña Claude.");
    return { text: esc(lines.join("\n")) };
  }

  if (cmd === "pregunta") {
    const body = text.trim().replace(/^\S+\s*/, "");
    if (!body) return { text: "Escribí la pregunta después del comando, por ejemplo:\n/pregunta ¿cómo ves un largo x3 en NVDA a 180?" };
    try { await preguntas.add(body, "telegram", Date.now()); }
    catch (e) { return { text: esc(String(e && e.message || e)) }; }
    return { text: "Anotada. Te contesto acá a las 10:27 (reviso las preguntas una vez por día, antes de que abra Wall Street) y la respuesta también queda en la página, pestaña Claude." };
  }

  if (cmd === "bingxreal") {
    if (!(await real.enabled())) return { text: "Todavía no conectaste tu BingX real. Se conecta desde la página, pestaña Real (no mandes la clave por acá)." };
    const s = await real.status();
    const lines = [];
    if (s.balance && s.balance.error) lines.push("Saldo: no pude leerlo (" + s.balance.error + ").");
    else lines.push("Saldo de futuros: " + n2(s.balance.equity) + " USDT" + (s.startEquity ? " (empezó con " + n2(s.startEquity) + ")" : "") + ".");
    lines.push(s.settings.paused ? "FRENADA" + (s.settings.pausedWhy ? ": " + s.settings.pausedWhy : "") + ". Para volver a copiar, tocá \"Reanudar\" en la pestaña Real." : "Copiando. Freno automático si baja de " + n2(s.settings.floor, 0) + " USDT.");
    lines.push(s.dayStop ? "⚠️ Saltó el freno del día: hoy la cuenta perdió más de " + n2(s.dayLoss * 100, 0) + "%, así que no abro nada hasta mañana." : "Freno del día: si hoy pierde " + n2(s.dayLoss * 100, 0) + "% o más, no abro nada hasta mañana.");
    const pos = Array.isArray(s.positions) ? s.positions.filter(function (p) { return +p.positionAmt; }) : [];
    lines.push(pos.length ? "Posiciones abiertas:\n" + pos.map(function (p) { return p.symbol + " " + (p.positionSide === "SHORT" ? "corto" : "largo") + " x" + p.leverage + ": " + n2(+p.unrealizedProfit) + " USDT"; }).join("\n") : "Sin posiciones abiertas.");
    const tr = s.tracked || {};
    const stops = Object.keys(tr).map(function (k) { return tr[k].symbol + ": stop en " + (tr[k].stopPrice ? n2(tr[k].stopPrice) : "⚠️ sin stop"); });
    if (stops.length) lines.push("Stops que puse en BingX:\n" + stops.join("\n"));
    const sc = s.stops || {}, miss = Object.keys(tr).filter(function (k) { return sc.at && sc.at > tr[k].at + 5 * 60000 && !(sc.seen || {})[k]; });
    if (stops.length) lines.push(!sc.at ? "Todavía no los controlé contra las órdenes de BingX." : (miss.length ? "⚠️ En el control de las " + fmtAR(sc.at) + " NO encontré el de: " + miss.map(function (k) { return tr[k].symbol; }).join(", ") + "." : "Control de las " + fmtAR(sc.at) + ": los que revisé siguen puestos en BingX.") + (sc.fails ? " Las últimas " + sc.fails + " lecturas fallaron: " + sc.err + "." : ""));
    return { text: esc(lines.join("\n\n")) };
  }

  // Con la contraseña creada, la cuenta real se maneja solo desde la página: por acá quedaría escrita en el chat.
  if (cmd === "frenar" || cmd === "reanudar" || cmd === "cerrarreal" || (cmd === "freno" && args.length)) {
    if (await candado.exists()) return { text: "Los controles de tu cuenta real tienen contraseña: usalos desde la página, pestaña Real. No la escribas por acá. Si la página no anda y es urgente, cerrá desde la app de BingX." };
  }

  if (cmd === "frenar") {
    if (!(await real.enabled())) return { text: "No hay BingX real conectado." };
    await real.setSettings({ paused: true, pausedWhy: "lo frenaste con /frenar" });
    return { text: "Frenado: no abro nada nuevo en tu BingX real. Lo que está abierto sigue con su stop en BingX y se cierra cuando lo cierre en la página. Para cerrar todo ya: /cerrarreal. Para volver: /reanudar." };
  }

  if (cmd === "reanudar") {
    if (!(await real.enabled())) return { text: "No hay BingX real conectado." };
    await real.setSettings({ paused: false, pausedWhy: null });
    return { text: "Listo: vuelvo a copiar en tu BingX real las posiciones nuevas que abra." + ((await real.info()).dayStop ? " Ojo: hoy saltó el freno del día, así que recién abro a partir de mañana." : "") };
  }

  if (cmd === "freno") {
    const v = parseFloat(String(args[0] || "").replace(",", "."));
    if (!(v >= 0)) { const s = await real.settings(); return { text: "El freno está en " + n2(s.floor, 0) + " USDT: si la cuenta real baja de eso, no abro nada más. Se cambia desde la pestaña Real." }; }
    await real.setSettings({ floor: v });
    return { text: "Freno en " + n2(v, 0) + " USDT." + (v === 0 ? " Ojo: con 0 no frena nunca." : "") };
  }

  if (cmd === "cerrarreal") {
    if (!/^(si|sí)$/i.test(args[0] || "")) return { text: "Esto cierra YA, a precio de mercado, todas las posiciones que copié en tu BingX real, y frena la copia. Si estás seguro, mandá: /cerrarreal si" };
    const r = await real.closeAll();
    return { text: esc("Cerré " + r.closed + (r.closed === 1 ? " posición" : " posiciones") + (r.names.length ? " (" + r.names.join(", ") + ")" : "") + (r.paused ? " y frené la copia." : ".") + (r.errors.length ? "\nNo pude cerrar: " + r.errors.join("; ") + ". Cerralas desde la app de BingX." : "") + (r.warnings.length ? "\n⚠️ " + r.warnings.join("; ") + "." : "")) };
  }

  if (cmd === "bingxdemo") {
    if (!(await espejo.enabled())) return { text: "Todavía no tengo la clave de tu cuenta demo de BingX. Cargala en la página: pestaña Claude, recuadro \"Copia en tu BingX demo\" (desde un navegador tuyo). No la mandes por acá." };
    const s = await espejo.status();
    const lines = [];
    const b = s.balance && (s.balance.balance || s.balance);
    if (s.balance && s.balance.error) lines.push("Saldo: no pude leerlo (" + s.balance.error + ").");
    else if (b) lines.push("Saldo de la cuenta demo: " + n2(+b.equity || +b.balance || 0) + " " + (b.asset || "VST") + (b.unrealizedProfit != null ? " (resultado abierto " + n2(+b.unrealizedProfit) + ")" : "") + ".");
    const pos = Array.isArray(s.positions) ? s.positions.filter(function (p) { return +p.positionAmt; }) : [];
    lines.push(pos.length ? "Posiciones abiertas en la demo:\n" + pos.map(function (p) { return p.symbol + " " + (p.positionSide === "SHORT" ? "corto" : "largo") + " x" + p.leverage + ": " + n2(+p.unrealizedProfit) + " de resultado"; }).join("\n") : "Sin posiciones abiertas en la demo.");
    const ids = Object.keys(s.tracked || {});
    lines.push(ids.length ? "Copiando " + ids.length + " posición(es) de la página." : "Por ahora no hay posiciones de la página para copiar: copio las que abra desde " + (s.since ? fmtAR(s.since) : "ahora") + ".");
    const sc = s.stops || {};
    if (ids.length) lines.push(sc.at ? "Stops vistos en BingX (control de las " + fmtAR(sc.at) + "):\n" + ids.map(function (k) {
      const v = (sc.seen || {})[k], m = s.tracked[k];
      return m.symbol.replace(/^NCSK/, "").replace(/2USD-USDT$|-USDT$/, "") + ": " + (v ? n2(v.price) : m.at > sc.at - 5 * 60000 ? "recién abierta, todavía sin controlar" : "NO lo encontré");
    }).join("\n") + (sc.fails ? "\nLas últimas " + sc.fails + " lecturas fallaron: " + sc.err + "." : "") : "Todavía no pude controlar los stops en BingX" + (sc.err ? " (" + sc.err + ")" : "") + ".");
    const fails = Object.keys(s.failed || {}).filter(function (k) { return s.failed[k].final; });
    if (fails.length) lines.push("No pude copiar " + fails.length + ": " + fails.map(function (k) { return s.failed[k].why; }).join("; ") + ".");
    return { text: esc(lines.join("\n\n")) };
  }

  if (cmd === "preguntas") {
    const items = (await preguntas.all()).slice(0, 5);
    if (!items.length) return { text: "Todavía no me hiciste ninguna pregunta. Probá con /pregunta ¿cómo ves un largo x3 en NVDA?" };
    return { text: esc(items.map(function (x) {
      return fmtAR(x.at) + " — " + x.q + "\n" + (x.answer ? (x.answer.view ? "Mi opinión: " + x.answer.view + ". " : "") + (x.answer.text.length > 300 ? x.answer.text.slice(0, 297) + "…" : x.answer.text) : "Todavía sin responder.");
    }).join("\n\n")) };
  }

  if (cmd === "enlace") {
    // Clave de dueño para la página (ver api/ticker.js). Con /enlace nuevo se cambia y los dispositivos viejos dejan de verse como tuyos.
    let o = await store.getJSON("radar:owner");
    const fresh = /^(nuevo|nueva|otra|otro)$/i.test(args[0] || "");
    if (!o || !o.token || fresh) {
      o = { token: require("crypto").randomBytes(12).toString("base64url"), created: Date.now() };
      await store.setJSON("radar:owner", o);
    }
    const url = (site || "https://bursatil.157-151-157-152.sslip.io/") + "#yo=" + o.token;
    return { text: (fresh ? "Enlace nuevo: los dispositivos que marcaste antes ya no se ven como tuyos (en unos minutos). " : "") + "En cada celular o compu que uses, copiá este enlace (mantenelo apretado) y pegalo en el navegador donde abrís la página, una sola vez. Si lo tocás acá, se abre en el navegador de Telegram y queda marcado solo ese:\n\n" + url + "\n\nDesde ahí, en la ficha de cada acción vas a ver el botón \"Crear aviso en Telegram\". En cualquier otro dispositivo ese botón no aparece. No lo compartas; si se te escapa, mandá /enlace nuevo." };
  }

  if (cmd === "silencio") {
    const a = (args[0] || "").toLowerCase();
    if (!a || /^(no|off|fin|0)$/.test(a)) { await saveSettings({ muteUntil: 0 }); return { text: "Avisos activados de nuevo." }; }
    const m = /^(\d+(?:[.,]\d+)?)\s*(h|hs|horas?|m|min|minutos?)?$/.exec(a);
    if (!m) return { text: "Así: /silencio 2h, /silencio 30m o /silencio no" };
    const mins = num(m[1]) * (/^m/.test(m[2] || "h") ? 1 : 60);
    const until = Date.now() + Math.min(mins, 7 * 24 * 60) * 60000;
    await saveSettings({ muteUntil: until });
    return { text: "Silencio hasta las " + fmtAR(until) + ". Los avisos de esos minutos no te van a llegar después. Los avisos de fallas del Radar sí llegan. Para cortarlo: /silencio no" };
  }

  if (cmd === "diario") {
    const j = await journal.summary(Date.now());
    if (!j.recent || !j.recent.length) return { text: "Todavía no hay señales anotadas en el diario." };
    const pc = function (x) { return (x >= 0 ? "+" : "") + n2(x, 1) + "%"; };
    const line = function (label, st) { return label + ": " + (st.n ? st.n + " señales, " + st.favor + " a favor y " + st.contra + " en contra al cierre, promedio " + pc(st.avgPct) : "sin señales"); };
    return { text: [line("Semana", j.week), line("30 días", j.month), line("Total", j.all)].join("\n") + "\n\nÚltimas:\n" + j.recent.slice(0, 8).map(function (r) { return r.date.slice(8) + "/" + r.date.slice(5, 7) + " " + (r.dir === "largo" ? "▲ " : "▼ ") + r.ticker + ": " + (r.outcome ? pc(r.closePct) + " al cierre" : "en curso"); }).join("\n") };
  }

  if (cmd === "estado") {
    const lines = [];
    if (!store.enabled()) lines.push("Memoria fija: no conectada (el diario, los niveles por Telegram y los ajustes no funcionan).");
    else {
      const [last, s, lv] = await Promise.all([store.getJSON("radar:lastRun"), settings(), botLevels()]);
      if (last) lines.push("Última revisión: " + fmtAR(last.at) + " (hace " + Math.round((Date.now() - last.at) / 60000) + " min)" + (last.problems && last.problems.length ? ". Problemas: " + esc(last.problems.join("; ")) : ", sin problemas") + ".");
      else lines.push("Todavía no hay revisiones guardadas.");
      const rk = await store.getJSON("radar:rapidkey").catch(function () { return null; });
      lines.push(process.env.RAPID_KEY || (rk && rk.active) ? "Revisión de cada minuto: protegida con clave." : rk && rk.key ? "Revisión de cada minuto: clave creada, se activa sola en la próxima revisión." : "Revisión de cada minuto: sin clave (/clave para protegerla).");
      lines.push("Avisos de rupturas: " + (s.orbAlerts === true || s.orbAlerts === "todas" ? "todas" : s.orbAlerts === false || s.orbAlerts === "no" ? "ninguna" : "solo las mejores") + " (/rupturas para cambiarlo).");
      lines.push("Filtro por historial: " + (s.filter ? "activado" : "desactivado") + ".");
      const ls = await learn.getState();
      const nLose = ls ? [ls.orb || {}, ls.setups || {}].reduce(function (n, t) { return n + Object.keys(t).filter(function (k) { return t[k].verdict === "pierde"; }).length; }, 0) : 0;
      lines.push("Aprendizaje: " + (s.learn !== false ? "activado" : "desactivado") + (ls ? " (" + (ls.orbN || 0) + " rupturas y " + (ls.setN || 0) + " setups evaluados" + (nLose ? "; " + nLose + (nLose === 1 ? " tipo que viene perdiendo" : " tipos que vienen perdiendo") : "") + ")" : " (todavía sin datos)") + ". Detalle: /aprendizaje.");
      lines.push(s.muteUntil > Date.now() ? "Avisos en silencio hasta " + fmtAR(s.muteUntil) + "." : "Avisos activos.");
      lines.push("Niveles cargados desde Telegram: " + lv.length + ".");
      lines.push("Calculadora: capital " + (s.capital ? "US$" + n2(s.capital) : "sin cargar (/capital)") + ", margen " + n2(s.marginPct, s.marginPct % 1 ? 1 : 0) + "% por operación, x" + n2(s.lev, 0) + ", comisión " + n2(s.fee) + "%, margen aislado.");
    }
    return { text: lines.join("\n") };
  }

  return { text: "No conozco ese comando. " + HELP };
}

async function callback(data) {
  const p = String(data || "").split("|");
  if (!store.enabled()) return { text: NEED_STORE };
  if (p[0] === "c") {
    const s = await settings();
    const daily = await dailyMove(p[1]);
    const r = calc.size({ ticker: p[1], entry: +p[3], long: p[2] !== "S", capital: s.capital, marginPct: s.marginPct, lev: s.lev, fee: s.fee, dailyMovePct: daily });
    return { text: esc(r.text), toast: r.ok ? "Calculado" : "Falta un dato" };
  }
  if (p[0] === "n") {
    const dir = p[2] === "a" ? "above" : "below", lv = +p[3];
    await addLevel(p[1], dir, lv, "objetivo de la ruptura");
    return { text: "Listo: te aviso cuando " + esc(p[1]) + (dir === "above" ? " pase " : " pierda ") + n2(lv) + ". Lo borrás con /borrar " + esc(p[1]) + ".", toast: "Aviso cargado" };
  }
  return { text: "No entendí ese botón.", toast: "?" };
}

module.exports = async function handler(req, res) {
  const cfg = tg.config();
  const host = req.headers && (req.headers["x-forwarded-host"] || req.headers.host);
  const site = host ? "https://" + host + "/" : null;
  res.setHeader("Cache-Control", "no-store");
  if (!cfg.token) { res.status(500).json({ error: "Falta TELEGRAM_TOKEN" }); return; }
  const secret = tg.webhookSecret(cfg.token);

  if (req.method !== "POST") {
    const q = req.query || {};
    try {
      if (q.setup === "1") {
        if (!site) { res.status(400).json({ error: "No sé la dirección de la página" }); return; }
        await tg.api(cfg.token, "setWebhook", { url: site + "api/telegram", secret_token: secret, allowed_updates: ["message", "callback_query"], drop_pending_updates: true });
        await tg.api(cfg.token, "setMyCommands", { commands: COMMANDS.map(function (c) { return { command: c[0], description: c[1].slice(0, 256) }; }) });
        res.status(200).json({ ok: true, webhook: site + "api/telegram", mensaje: "Listo. Mandale /ayuda al bot." });
        return;
      }
      res.status(200).json({ webhook: await tg.api(cfg.token, "getWebhookInfo"), memoriaFija: store.enabled() });
    } catch (e) { res.status(500).json({ error: String(e && e.message || e) }); }
    return;
  }

  if ((req.headers["x-telegram-bot-api-secret-token"] || "") !== secret) { res.status(401).json({ error: "No autorizado" }); return; }
  // Si cambió la lista de comandos, se actualiza el menú del bot una sola vez (sin tener que abrir ?setup=1).
  if (store.enabled()) {
    try {
      if (await store.once("radar:cmds:" + COMMANDS.map(function (c) { return c[0]; }).join(","), 365 * 86400000)) await tg.api(cfg.token, "setMyCommands", { commands: COMMANDS.map(function (c) { return { command: c[0], description: c[1].slice(0, 256) }; }) });
    } catch (e) { /* el menú es lo de menos */ }
  }
  const u = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
  try {
    if (u.callback_query) {
      const cq = u.callback_query;
      const chat = cq.message && cq.message.chat && cq.message.chat.id;
      if (String(chat) !== String(cfg.chat)) { res.status(200).json({ ok: true, ignored: true }); return; }
      const r = await callback(cq.data);
      await tg.api(cfg.token, "answerCallbackQuery", { callback_query_id: cq.id, text: r.toast || "" }).catch(function () {});
      await tg.reply(cfg.token, chat, r.text);
    } else if (u.message && u.message.text) {
      const chat = u.message.chat && u.message.chat.id;
      if (String(chat) !== String(cfg.chat)) { res.status(200).json({ ok: true, ignored: true }); return; }
      if (!/^\//.test(u.message.text.trim())) { await tg.reply(cfg.token, chat, "Soy el bot del Radar. " + HELP); res.status(200).json({ ok: true }); return; }
      const r = await command(u.message.text, site);
      await tg.reply(cfg.token, chat, r.text);
    }
  } catch (e) {
    try { await tg.reply(cfg.token, cfg.chat, "Algo falló con ese comando: " + esc(String(e && e.message || e))); } catch (e2) { /* nada */ }
  }
  res.status(200).json({ ok: true });
};

module.exports._test = { command: command, callback: callback, num: num };
