// Bot de Telegram del Radar de tokens (un bot nuevo, aparte del Radar bursátil).
// POST /api/telegram           lo llama Telegram con cada mensaje
// GET  /api/telegram?setup=1   conecta el bot a la página (abrirlo una vez después de publicar)
// GET  /api/telegram           estado de la conexión
// Solo le responde al chat de TELEGRAM_CHAT_ID. Si todavía no está esa variable, le dice a quien le escriba cuál es su
// número de chat, para poder cargarlo en Vercel.

const tg = require("./_tg");
const store = require("./_store");
const engine = require("./_engine");
const chk = require("./_checks");
const demo = require("./_demo");

const esc = tg.esc;
const COMMANDS = [
  ["token", "Analizar un token: /token <dirección> (o pegá la dirección sola)"],
  ["ultimos", "Los últimos avisos y cómo les fue"],
  ["cartera", "Cartera de prueba de Claude: /cartera, /cartera depositar 500, /cartera reset 1000"],
  ["avisos", "Prender o apagar los avisos: /avisos si o /avisos no"],
  ["salidas", "Prender o apagar las señales de salida: /salidas si o /salidas no"],
  ["comparar", "Cómo le va a cada estrategia en paralelo"],
  ["aprendizaje", "Qué rasgos tenían los avisos que mejor salieron"],
  ["silencio", "Pausar los avisos: /silencio 2h, /silencio 30m o /silencio no"],
  ["controles", "Ver o cambiar los controles: /controles liquidez 20000"],
  ["estado", "Cómo está el Radar de tokens"],
  ["ayuda", "Lista de comandos"]
];
const HELP = COMMANDS.map(function (c) { return "/" + c[0] + " — " + esc(c[1]); }).join("\n");
const TH_NAMES = {
  liquidez: ["minLiq", "liquidez mínima en US$"], compradores: ["minBuyers", "compradores distintos en la última hora"], compras: ["minBuysTx", "compras en la última hora (si no hay dato de compradores)"],
  minutos: ["minAgeMin", "minutos desde la graduación"], horas: ["maxAgeH", "horas máximas desde la graduación para seguirlo"], top10: ["maxTop10", "% máximo de los 10 mayores"],
  mayor: ["maxTop1", "% máximo del mayor tenedor"], creador: ["maxCreator", "% máximo del creador"], conectadas: ["maxInsiders", "billeteras conectadas máximas"],
  caida: ["maxDrop1h", "caída máxima en 1 hora (negativo, en %)"], balance: ["minBuyRatio", "compradores / vendedores mínimo"],
  redes: ["maxNetworkPct", "% máximo en redes de billeteras conectadas"], serial: ["maxCreatorLaunches", "tokens lanzados antes por el creador (máximo)"],
  salidacaida: ["exitDrop", "señal de salida: caída desde el máximo (%)"], salidaliquidez: ["exitLiqDrop", "señal de salida: baja de la liquidez (%)"], salidaventas: ["exitSellRatio", "señal de salida: vendedores por comprador"],
  capmax: ["maxMcapAlert", "capitalización máxima en US$ para avisar"], horasaviso: ["maxAgeAlertH", "horas máximas desde la graduación para avisar"]
};

function num(x) { let v = String(x || "").trim().replace(/\s/g, "").replace(/^US\$/i, ""); if (v.indexOf(",") !== -1 || /^-?\d{1,3}(\.\d{3})+$/.test(v)) v = v.replace(/\./g, "").replace(",", "."); return parseFloat(v); }
function fmtAR(ms) { return new Intl.DateTimeFormat("es-AR", { timeZone: "America/Argentina/Buenos_Aires", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms)); }
function xs(x) { return x == null ? "—" : "x" + (Math.round(x * 100) / 100).toLocaleString("es-AR"); }
const ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function saveSettings(patch) {
  const s = Object.assign(await engine.settings(), patch);
  await store.setJSON(engine.SETTINGS, s);
  return s;
}

async function command(text, site) {
  const t = text.trim();
  if (ADDR.test(t)) return { html: engine.analysisMessage(await engine.analyze(t), Date.now()) };
  const parts = t.split(/\s+/);
  const cmd = parts[0].toLowerCase().replace(/^\//, "").replace(/@.*$/, "");
  const args = parts.slice(1);
  const now = Date.now();

  if (cmd === "start" || cmd === "ayuda" || cmd === "help") {
    return { html: "Soy el <b>Radar de tokens</b>. Sigo los tokens que se gradúan de pump.fun y te aviso cuando uno pasa todos los controles de seguridad. También podés pegarme la dirección de cualquier token (por ejemplo, desde Fomo) y te lo analizo.\n\n" + HELP + (site ? "\n\nPágina: " + esc(site) : "") };
  }
  if (cmd === "token") {
    if (!args[0] || !ADDR.test(args[0])) return { html: "Mandame la dirección: /token 6p6x…pump (o pegala sola)." };
    return { html: engine.analysisMessage(await engine.analyze(args[0]), now) };
  }
  if (cmd === "avisos") {
    const a = (args[0] || "").toLowerCase();
    if (/^(si|sí|on)$/.test(a)) { await saveSettings({ alerts: true }); return { html: "Listo: te aviso cada token que pase todos los controles." }; }
    if (/^(no|off)$/.test(a)) { await saveSettings({ alerts: false }); return { html: "Listo: no te mando más avisos de tokens (la cartera de Claude te sigue avisando sus operaciones). Los volvés a prender con /avisos si." }; }
    const s = await engine.settings();
    return { html: "Los avisos están " + (s.alerts !== false ? "<b>prendidos</b>" : "<b>apagados</b>") + ". /avisos si o /avisos no." };
  }
  if (cmd === "salidas") {
    const a = (args[0] || "").toLowerCase();
    if (/^(si|sí|on)$/.test(a)) { await saveSettings({ exits: true }); return { html: "Listo: te aviso cuando un token avisado muestre motivos para salir." }; }
    if (/^(no|off)$/.test(a)) { await saveSettings({ exits: false }); return { html: "Listo: no te mando más señales de salida. Las volvés a prender con /salidas si." }; }
    const s = await engine.settings();
    return { html: "Las señales de salida están " + (s.exits !== false ? "<b>prendidas</b>" : "<b>apagadas</b>") + ". Te llegan durante las 48 horas siguientes a cada aviso: caída fuerte desde el máximo, liquidez que se va, más vendedores que compradores, el creador que vende o billeteras conectadas nuevas." };
  }
  if (cmd === "comparar") {
    const g = store.parse(await store.cmd(["GET", engine.GHOSTS])) || {};
    const rows = Object.keys(g).map(function (k) { const v = demo.view(g[k], null, now); return { k: k, v: v }; });
    const st = await store.getJSON(demo.KEY);
    const real = demo.view(st, null, now);
    const names = {}; require("./_extra").DEFAULT_GHOSTS.forEach(function (x) { names[x.id] = x.name; });
    if (!rows.length) return { html: "Las estrategias en paralelo arrancan con el próximo aviso." };
    return { html: "<b>Estrategias en paralelo</b> (US$1.000 cada una, los mismos avisos)\n\n• Claude: " + demo.usd(real.equity) + " (" + demo.pctS(real.totalPct) + ")\n" + rows.map(function (r) { return "• " + esc(names[r.k] || r.k) + ": " + demo.usd(r.v.equity) + " (" + demo.pctS(r.v.totalPct) + "), " + r.v.stats.sales + " ventas, " + r.v.stats.wins + " con ganancia"; }).join("\n") + (site ? "\n\nDetalle: " + esc(site) + "#cartera" : "") };
  }
  if (cmd === "aprendizaje") {
    const L = store.parse(await store.cmd(["GET", engine.LEARN]));
    if (!L || !L.findings || !L.findings.length) return { html: "Todavía no aprendí nada firme. Necesito al menos " + ((L && L.min) || 8) + " avisos con resultado a las 6 horas de cada lado de cada rasgo" + (L ? " (hay " + L.n + " avisos con resultado)" : "") + ". Te aviso cuando encuentre algo." };
    return { html: "<b>Lo que aprendió el Radar de tokens</b> (con " + L.n + " avisos)\n\n" + L.findings.map(function (f) { return "• " + esc(f.text); }).join("\n\n") };
  }
  if (cmd === "silencio") {
    const a = (args[0] || "").toLowerCase();
    if (/^(no|off|0)$/.test(a)) { await saveSettings({ muteUntil: 0 }); return { html: "Listo, sin silencio. Si quedó algo guardado, te llega en el próximo minuto." }; }
    const m = /^(\d+(?:[.,]\d+)?)(h|m)$/.exec(a);
    if (!m) return { html: "Decime cuánto: /silencio 2h o /silencio 30m. Lo que llegue mientras tanto te lo mando después." };
    const ms = num(m[1]) * (m[2] === "h" ? 3600000 : 60000);
    await saveSettings({ muteUntil: now + ms });
    return { html: "Listo: silencio hasta las " + fmtAR(now + ms) + ". Lo que llegue mientras tanto te lo mando después." };
  }
  if (cmd === "controles") {
    const s = await engine.settings();
    const th = Object.assign({}, chk.DEFAULTS, s.th || {});
    if (args.length >= 2 && TH_NAMES[args[0].toLowerCase()]) {
      const k = TH_NAMES[args[0].toLowerCase()][0], v = num(args[1]);
      if (!isFinite(v)) return { html: "Ese número no lo entendí." };
      const nth = Object.assign({}, s.th || {}); nth[k] = v;
      await saveSettings({ th: nth });
      return { html: "Listo: " + esc(TH_NAMES[args[0].toLowerCase()][1]) + " = " + esc(String(v)) + "." };
    }
    if (args[0] && /^(normal|original|reset)$/i.test(args[0])) { await saveSettings({ th: {} }); return { html: "Listo: volví a los controles originales." }; }
    return { html: "<b>Controles actuales</b>\n" + Object.keys(TH_NAMES).map(function (n) { return "• " + n + ": " + esc(String(th[TH_NAMES[n][0]])) + " (" + esc(TH_NAMES[n][1]) + ")"; }).join("\n") + "\n\nPara cambiar uno: /controles liquidez 20000. Para volver a los originales: /controles normal." };
  }
  if (cmd === "ultimos") {
    const al = store.parse ? await store.hgetall(engine.ALERTS) : {};
    const list = Object.keys(al).map(function (k) { return store.parse(al[k]); }).filter(Boolean).sort(function (a, b) { return b.at - a.at; }).slice(0, 10);
    if (!list.length) return { html: "Todavía no hubo avisos. Te llega uno apenas un token pase todos los controles." };
    return { html: "<b>Últimos avisos</b> (múltiplo contra el precio del aviso: ahora · máximo · a 1 h · a 24 h)\n\n" + list.map(function (a) {
      const t = a.track || {};
      return "<b>$" + esc(a.symbol || "?") + "</b> " + fmtAR(a.at) + ": " + xs(t.lastX) + " · máx " + xs(t.peakX) + " · 1 h " + xs(t.h1) + " · 24 h " + xs(t.h24);
    }).join("\n") };
  }
  if (cmd === "cartera" || cmd === "demo") {
    const sub = (args[0] || "").toLowerCase();
    if (sub === "depositar" || sub === "reset") {
      const v = num(args[1]);
      if (!(v > 0) || v > 1e7) return { html: "Decime el monto: /cartera " + sub + " 500." };
      await store.cmd(["RPUSH", demo.INBOX, JSON.stringify({ type: sub === "reset" ? "reset" : "deposit", usd: v, at: now })]);
      return { html: sub === "reset" ? "Listo: en el próximo minuto la cartera vuelve a empezar con " + demo.usd(v) + "." : "Listo: en el próximo minuto le sumo " + demo.usd(v) + " a la cartera de Claude." };
    }
    const st = await store.getJSON(demo.KEY);
    const v = demo.view(st, null, now);
    const pos = v.positions.length ? v.positions.map(function (p) { return "• $" + esc(p.symbol) + ": " + demo.usd(p.value) + " (" + demo.pctS(p.pnlPct) + ", " + xs(p.x) + ")"; }).join("\n") : "Sin posiciones abiertas.";
    return { html: "<b>Cartera de Claude (tokens, dinero de prueba)</b>\nVale " + demo.usd(v.equity) + " (" + demo.pctS(v.totalPct) + " sobre " + demo.usd(v.deposits) + " depositados). Efectivo " + demo.usd(v.cash) + ".\n\n" + pos + "\n\nVentas cerradas: " + v.stats.sales + " (" + v.stats.wins + " con ganancia)." + (site ? "\n\nDetalle: " + esc(site) + "#cartera" : "") };
  }
  if (cmd === "estado") {
    const sc = await store.getJSON(engine.SCAN);
    const s = await engine.settings();
    if (!sc) return { html: "Todavía no corrió ninguna revisión. Fijate que cron-job.org esté llamando a /api/scan cada minuto." };
    const mins = Math.round((now - sc.at) / 60000);
    return { html: "<b>Radar de tokens</b>\nÚltima revisión: " + fmtAR(sc.at) + (mins > 3 ? " ⚠️ (hace " + mins + " min)" : "") + ", tardó " + Math.round(sc.ms / 100) / 10 + " s.\nCandidatos: " + sc.candidates + " · medidos: " + sc.measured + " · informes de RugCheck: " + sc.rugchecks + "." +
      "\nAvisos: " + (s.alerts !== false ? "prendidos" : "apagados") + (s.muteUntil > now ? " (en silencio hasta las " + fmtAR(s.muteUntil) + ")" : "") + "." +
      (sc.errors && sc.errors.length ? "\n\nFuentes con problemas: " + sc.errors.map(esc).join("; ") : "\n\nTodas las fuentes respondieron.") };
  }
  return { html: "No conozco ese comando.\n\n" + HELP };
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
        await tg.api(cfg.token, "setWebhook", { url: site + "api/telegram", secret_token: secret, allowed_updates: ["message"], drop_pending_updates: true });
        await tg.api(cfg.token, "setMyCommands", { commands: COMMANDS.map(function (c) { return { command: c[0], description: c[1].slice(0, 256) }; }) });
        res.status(200).json({ ok: true, webhook: site + "api/telegram", chatConfigurado: !!cfg.chat, mensaje: "Listo. Mandale /ayuda al bot." });
        return;
      }
      res.status(200).json({ webhook: await tg.api(cfg.token, "getWebhookInfo"), chatConfigurado: !!cfg.chat, memoriaFija: store.enabled() });
    } catch (e) { res.status(500).json({ error: String(e && e.message || e) }); }
    return;
  }

  if ((req.headers["x-telegram-bot-api-secret-token"] || "") !== secret) { res.status(401).json({ error: "No autorizado" }); return; }
  const u = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
  const msg = u.message;
  if (!msg || !msg.text) { res.status(200).json({ ok: true }); return; }
  const chat = msg.chat && msg.chat.id;
  if (!cfg.chat) {
    await tg.sendHtml(cfg.token, chat, "Tu número de chat es <code>" + esc(String(chat)) + "</code>. Cargalo en Vercel como TELEGRAM_CHAT_ID (proyecto del Radar de tokens) y volvé a publicar.").catch(function () {});
    res.status(200).json({ ok: true }); return;
  }
  if (String(chat) !== String(cfg.chat)) { res.status(200).json({ ok: true, ignored: true }); return; }
  try {
    const r = await command(msg.text, site);
    await tg.sendHtml(cfg.token, chat, r.html);
  } catch (e) {
    await tg.sendHtml(cfg.token, chat, "Algo falló: " + esc(String(e && e.message || e))).catch(function () {});
  }
  res.status(200).json({ ok: true });
};

module.exports._test = { command: command };
