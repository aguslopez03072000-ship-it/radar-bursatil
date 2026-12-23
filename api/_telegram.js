// Envío de mensajes al bot de Telegram de Agus. Empieza con "_" para que Vercel no lo publique como ruta.
// Cada tipo de aviso lleva un encabezado distinto para que se distingan de un vistazo.

// Avisos que llegan al chat sin sonar ni vibrar (pedido de Agus del 21/12/2026): los de la pestaña Señales.
const SILENT = { senal: true, setups: true, diario: true };

const HEADERS = {
  rapido: "⚡ MOVIMIENTO RÁPIDO",
  fuerte: "📊 MOVIMIENTO FUERTE",
  estudio: "🎓 LO QUE APRENDIÓ LA CARTERA",
  motivo: "📰 MOVIMIENTOS DEL DÍA (con el motivo)",
  reporte: "📅 REPORTES DE TU LISTA",
  bitcoin: "₿ BITCOIN",
  radar: "🗂️ RADAR",
  error: "⚠️ RADAR: ALGO FALLÓ",
  previa: "⏰ REPORTA EN 1 HORA",
  post: "📣 MOVIMIENTO TRAS EL REPORTE",
  senal: "🎯 SEÑAL: RUPTURA DEL RANGO DE APERTURA",
  setups: "🔎 SETUPS DEL DÍA",
  nivel: "🔔 NIVEL ALCANZADO",
  sec: "🏛️ PRESENTACIÓN ANTE LA SEC",
  diario: "📒 DIARIO DE SEÑALES",
  posicion: "📌 TU POSICIÓN",
  demo: "🤖 CARTERA DE CLAUDE (dinero de prueba)",
  carteras: "🧭 COMPARACIÓN DE CARTERAS (dinero de prueba)",
  respuesta: "💬 CLAUDE TE RESPONDE",
  codigo: "🔐 CÓDIGO PARA LA PÁGINA",
  espejo: "🧪 BINGX DEMO (copia de la cartera de Claude)",
  real: "💵 BINGX REAL (copia de la cartera de Claude)",
  prueba: "✅ PRUEBA"
};

function esc(t) { return String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

// buttons (opcional): filas de botones [[{ text, callback_data }]] que llegan a /api/telegram al tocarlos.
// La conexión del servidor con Telegram a veces se corta unos minutos. Si el pedido no llegó a salir (error de conexión),
// se reintenta dos veces más con una pequeña espera; los errores que responde Telegram no se reintentan.
const NET_ERR = /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET/;
async function tgFetch(url, opts) {
  let last;
  for (let i = 0; i < 3; i++) {
    try { return await fetch(url, Object.assign({}, opts, { signal: AbortSignal.timeout(10000) })); }
    catch (e) {
      last = e;
      const code = String(e && e.cause && (e.cause.code || e.cause.name) || "");
      if (!NET_ERR.test(code) && !/fetch failed/.test(String(e && e.message))) throw e;
      await new Promise(function (r) { setTimeout(r, 1500 * (i + 1)); });
    }
  }
  throw last;
}

async function send(token, chatId, kind, title, body, link, buttons) {
  const head = HEADERS[kind] || HEADERS.radar;
  const silent = SILENT[kind] ? { disable_notification: true } : {};
  const text = "<b>" + esc(head) + "</b>" + (title ? "\n<b>" + esc(title) + "</b>" : "") + (body ? "\n\n" + esc(body) : "") + (link ? "\n\n" + esc(link) : "");
  const r = await tgFetch("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(Object.assign({ chat_id: chatId, text: text.slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true }, silent, buttons && buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}))
  });
  if (!r.ok) throw new Error("Telegram HTTP " + r.status);
}

// Respuesta simple (sin encabezado), para los comandos del bot.
async function reply(token, chatId, text, buttons) {
  const r = await tgFetch("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(Object.assign({ chat_id: chatId, text: String(text).slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true }, buttons && buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}))
  });
  if (!r.ok) throw new Error("Telegram HTTP " + r.status);
}

async function api(token, method, payload) {
  const r = await tgFetch("https://api.telegram.org/bot" + token + "/" + method, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload || {}) });
  const j = await r.json().catch(function () { return null; });
  if (!r.ok || !j || !j.ok) throw new Error("Telegram " + method + ": " + ((j && j.description) || ("HTTP " + r.status)));
  return j.result;
}

// Clave secreta del webhook, derivada del token (Telegram la manda en cada mensaje para probar que es él).
function webhookSecret(token) { return require("crypto").createHash("sha256").update("radar|" + token).digest("hex").slice(0, 40); }

function config() {
  return { token: process.env.TELEGRAM_TOKEN || "", chat: process.env.TELEGRAM_CHAT_ID || "" };
}

module.exports = { send: send, reply: reply, api: api, esc: esc, webhookSecret: webhookSecret, config: config, HEADERS: HEADERS };
