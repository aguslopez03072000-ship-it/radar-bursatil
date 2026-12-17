// Telegram del Radar de tokens (un bot aparte del Radar bursátil). Variables de Vercel:
//   TELEGRAM_TOKEN    el token del bot nuevo (BotFather)
//   TELEGRAM_CHAT_ID  el chat de Agus (el mismo número que en el Radar bursátil)

const HEADERS = {
  aviso: "🚀 TOKEN: PASÓ TODOS LOS CONTROLES",
  salida: "🚪 TOKEN: SEÑAL DE SALIDA",
  aprendizaje: "🧠 EL RADAR DE TOKENS APRENDIÓ ALGO",
  mio: "📍 TU TOKEN",
  nivel: "🔔 AVISO DE PRECIO",
  resumen: "🌙 RESUMEN DEL DÍA · TOKENS",
  demo: "🤖 CARTERA DE CLAUDE · TOKENS (dinero de prueba)",
  error: "⚠️ RADAR DE TOKENS: ALGO FALLÓ",
  info: "🪙 RADAR DE TOKENS",
  prueba: "✅ PRUEBA"
};

function esc(t) { return String(t == null ? "" : t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

function config() { return { token: process.env.TELEGRAM_TOKEN || "", chat: process.env.TELEGRAM_CHAT_ID || "" }; }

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

async function api(token, method, payload) {
  const r = await tgFetch("https://api.telegram.org/bot" + token + "/" + method, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload || {})
  });
  const j = await r.json().catch(function () { return null; });
  if (!r.ok || !j || !j.ok) throw new Error("Telegram " + method + ": " + ((j && j.description) || ("HTTP " + r.status)));
  return j.result;
}

// html: texto ya armado con <b>, <code> y <a>; lo demás tiene que venir escapado con esc().
// buttons: filas de botones [[{ text, url }]] o [[{ text, callback_data }]].
async function sendHtml(token, chatId, html, buttons) {
  return api(token, "sendMessage", Object.assign({ chat_id: chatId, text: String(html).slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true },
    buttons && buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {}));
}

// Aviso con encabezado: kind elige el encabezado, title va en negrita, body es HTML ya escapado.
async function notify(token, chatId, kind, title, body, buttons) {
  const html = "<b>" + esc(HEADERS[kind] || HEADERS.info) + "</b>" + (title ? "\n<b>" + esc(title) + "</b>" : "") + (body ? "\n\n" + body : "");
  return sendHtml(token, chatId, html, buttons);
}

function webhookSecret(token) { return require("crypto").createHash("sha256").update("tokens|" + token).digest("hex").slice(0, 40); }

module.exports = { HEADERS: HEADERS, esc: esc, config: config, api: api, sendHtml: sendHtml, notify: notify, webhookSecret: webhookSecret };
