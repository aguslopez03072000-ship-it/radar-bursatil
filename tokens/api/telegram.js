// Bot de Telegram del Radar de tokens (un bot nuevo, aparte del Radar bursátil).
// POST /api/telegram           lo llama Telegram con cada mensaje
// GET  /api/telegram?setup=1   conecta el bot a la página (abrirlo una vez después de publicar)
// GET  /api/telegram           estado de la conexión
// Solo le responde al chat de TELEGRAM_CHAT_ID. Si todavía no está esa variable, le dice a quien le escriba cuál es su
// número de chat, para poder cargarlo en el servidor.

const tg = require("./_tg");
const store = require("./_store");
const engine = require("./_engine");
const chk = require("./_checks");
const demo = require("./_demo");
const mineMod = require("./_mine");

const esc = tg.esc;
const COMMANDS = [
  ["token", "Analizar un token: /token <dirección> (o pegá la dirección sola)"],
  ["compre", "Seguir un token que compraste: /compre <dirección> 50 (US$) [precio]"],
  ["mis", "Tus tokens y cómo van"],
  ["vendi", "Dejar de seguir un token tuyo: /vendi <sigla> (o /vendi <sigla> 50 si vendiste la mitad)"],
  ["alerta", "Aviso de precio: /alerta <dirección> x2, -30% o un precio"],
  ["alertas", "Tus avisos de precio (/alertas borrar 2 para borrar uno)"],
  ["resumen", "El resumen del día ahora (/resumen no para no recibirlo a las 22)"],
  ["ultimos", "Los últimos avisos y cómo les fue"],
  ["cartera", "Cartera de prueba de Claude: /cartera, /cartera depositar 500, /cartera reset 1000"],
  ["avisos", "Qué te mando: /avisos si (todo), /avisos operaciones o /avisos no"],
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
  bloque: ["maxBundleHeld", "% máximo de francotiradores, compras en bloque y billeteras nuevas"], redes: ["maxNetworkPct", "% máximo en redes de billeteras conectadas"], serial: ["maxCreatorLaunches", "tokens lanzados antes por el creador (máximo)"],
  salidacaida: ["exitDrop", "señal de salida: caída desde el máximo (%)"], salidaliquidez: ["exitLiqDrop", "señal de salida: baja de la liquidez (%)"], salidaventas: ["exitSellRatio", "señal de salida: vendedores por comprador"],
  capmin: ["minMcapAlert", "capitalización mínima en US$ para avisar"], capmax: ["maxMcapAlert", "capitalización máxima en US$ para avisar"], horasaviso: ["maxAgeAlertH", "horas máximas desde la graduación para avisar"]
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
  // Enlaces compartidos desde Fomo, DexScreener, pump.fun o RugCheck: se saca la dirección del token.
  const link = /(?:address=|\/coin\/|\/solana\/|\/tokens\/|\/token\/)([1-9A-HJ-NP-Za-km-z]{32,44})/.exec(t);
  if (link && /^https?:\/\//.test(t)) return { html: engine.analysisMessage(await engine.analyze(link[1]), Date.now()) };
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
    if (/^(si|sí|on)$/.test(a)) { await saveSettings({ envio: "todo", alerts: true }); return { html: "Listo: vuelvo a mandarte los avisos: tokens que pasen los controles, tus avisos de precio, la cartera de Claude y el resumen." }; }
    if (/^operaciones?$/.test(a)) { await saveSettings({ envio: "operaciones" }); return { html: "Listo: te aviso solo las operaciones de la cartera de Claude." }; }
    if (/^(no|off)$/.test(a)) { await saveSettings({ envio: "nada" }); return { html: "Listo: no te mando nada más por mi cuenta; solo contesto lo que me pidas. Los avisos se vuelven a prender con /avisos si." }; }
    const s = await engine.settings();
    return { html: "Te mando " + (s.envio === "todo" ? "<b>todos los avisos</b>" : s.envio === "nada" ? "<b>nada</b> por mi cuenta" : "<b>solo las operaciones</b> de la cartera de Claude") + ". Para cambiarlo: /avisos si (todo), /avisos operaciones o /avisos no." };
  }
  if (cmd === "compre") {
    const addr = args[0], usdIn = num(args[1]), pxIn = args[2] != null ? num(args[2].replace(/^us\$|^\$/i, "")) : null;
    if (!addr || !ADDR.test(addr) || !(usdIn > 0)) return { html: "Mandame la dirección y cuánto pusiste en dólares: /compre 6p6x…pump 50. Si querés, agregá el precio al que compraste: /compre 6p6x…pump 50 0,00012." };
    const a = await engine.analyze(addr, now);
    if (!a.found || !(a.market.price > 0)) return { html: "No encontré el precio de ese token ahora. Probá en un minuto." };
    const entry = pxIn > 0 ? pxIn : a.market.price;
    const prev = store.parse(await store.cmd(["HGET", mineMod.MINE, addr]));
    let p;
    if (prev) { const q0 = prev.usd / prev.entry, q1 = usdIn / entry; p = Object.assign(prev, { usd: prev.usd + usdIn, entry: (prev.usd + usdIn) / (q0 + q1) }); }
    else p = { mint: addr, symbol: a.market.symbol, usd: usdIn, entry: entry, at: now, stop: 0.5, peakX: a.market.price / entry, maxLiq: a.market.liq, creatorPct0: a.rug && !chk.rugEmpty(a.rug) ? a.rug.creatorPct : null, top100: a.rug && a.rug.holdersKnown ? a.rug.top10 : null };
    await store.cmd(["HSET", mineMod.MINE, addr, JSON.stringify(p)]);
    return { html: "Listo, sigo <b>$" + esc(p.symbol || "?") + "</b>: " + demo.usd(p.usd) + " a " + esc(demo.px(p.entry)) + (prev ? " promedio" : "") + ".\n\nTe aviso cuando llegue a x2, x3, x5 y x10, si cae a la mitad (tu stop) y si aparece una señal de salida: caída fuerte desde el máximo, liquidez que se va, más vendedores que compradores, el creador que vende o billeteras conectadas.\n\nControles ahora: " + a.eval.passed + " de " + a.eval.total + (a.eval.status === "pasa" ? " ✅" : " (" + a.eval.checks.filter(function (c) { return c.ok === false && !c.info; }).map(function (c) { return esc(c.label.toLowerCase()); }).slice(0, 3).join("; ") + ")") + ".\n\nCuando vendas: /vendi " + esc(p.symbol || addr.slice(0, 6)) + "." };
  }
  if (cmd === "mis" || cmd === "vendi") {
    const h = await store.hgetall(mineMod.MINE);
    const list = Object.keys(h).map(function (k) { return store.parse(h[k]); }).filter(Boolean);
    if (cmd === "vendi") {
      const q = (args[0] || "").replace(/^\$/, "").toLowerCase();
      if (!q) return { html: "Decime cuál: /vendi " + (list[0] ? esc(list[0].symbol || "") : "SIGLA") + " (o /vendi SIGLA 50 si vendiste la mitad)." };
      const p = list.find(function (x) { return x.mint.toLowerCase() === q || (x.symbol || "").toLowerCase() === q || x.mint.toLowerCase().indexOf(q) === 0; });
      if (!p) return { html: "No tengo ese token en tu lista. Mirá /mis." };
      const pc = args[1] ? Math.min(100, Math.max(1, num(String(args[1]).replace("%", "")))) : 100;
      if (pc >= 100) { await store.hdel(mineMod.MINE, [p.mint]); return { html: "Listo, dejé de seguir <b>$" + esc(p.symbol || "?") + "</b>" + (p.lastX ? ": la última vez estaba en " + esc("x" + (Math.round(p.lastX * 100) / 100).toLocaleString("es-AR")) + " de tu compra" : "") + "." }; }
      p.usd = p.usd * (1 - pc / 100);
      await store.cmd(["HSET", mineMod.MINE, p.mint, JSON.stringify(p)]);
      return { html: "Listo: anoté que vendiste " + pc + "% de <b>$" + esc(p.symbol || "?") + "</b>. Sigo el resto (" + demo.usd(p.usd) + " a tu precio de compra)." };
    }
    if (!list.length) return { html: "No tenés tokens anotados. Cuando compres uno: /compre <dirección> 50." };
    return { html: "<b>Tus tokens</b>\n\n" + list.map(function (p) {
      const x = p.lastX || 1;
      return "<b>$" + esc(p.symbol || "?") + "</b>: " + esc("x" + (Math.round(x * 100) / 100).toLocaleString("es-AR")) + " (" + demo.pctS((x - 1) * 100) + ") · " + demo.usd(p.usd) + " → unos " + demo.usd(p.usd * x) + " · máximo " + esc("x" + (Math.round((p.peakX || x) * 100) / 100).toLocaleString("es-AR")) + (p.exits && Object.keys(p.exits).length ? " · 🚪 con señal de salida" : "");
    }).join("\n") + "\n\nLos valores no descuentan comisiones ni deslizamiento." };
  }
  if (cmd === "alerta") {
    if (!args[0] || !ADDR.test(args[0]) || !args[1]) return { html: "Mandame la dirección y el nivel: /alerta 6p6x…pump x2, /alerta 6p6x…pump -30% o /alerta 6p6x…pump 0,0005." };
    const a = await engine.analyze(args[0], now);
    if (!a.found || !(a.market.price > 0)) return { html: "No encontré el precio de ese token ahora. Probá en un minuto." };
    const lv = mineMod.parseLevel(args[1], a.market.price);
    if (!lv) return { html: "No entendí el nivel. Usá x2, -30%, +50% o un precio como 0,0005." };
    const id = args[0] + "|" + lv.dir + "|" + lv.target.toPrecision(6);
    await store.cmd(["HSET", mineMod.LEVELS, id, JSON.stringify({ mint: args[0], symbol: a.market.symbol, target: lv.target, dir: lv.dir, label: lv.label, base: a.market.price, at: now })]);
    return { html: "Listo: te aviso cuando <b>$" + esc(a.market.symbol || "?") + "</b> " + (lv.dir === "up" ? "llegue a " : "baje a ") + esc(lv.label) + " (" + esc(demo.px(lv.target)) + "). Ahora está a " + esc(demo.px(a.market.price)) + ". El aviso dura 14 días." };
  }
  if (cmd === "alertas") {
    const h = await store.hgetall(mineMod.LEVELS);
    const ids = Object.keys(h).sort(), list = ids.map(function (k) { return store.parse(h[k]); });
    if ((args[0] || "").toLowerCase() === "borrar") {
      const n = parseInt(args[1], 10);
      if (!(n >= 1 && n <= ids.length)) return { html: "Decime el número: /alertas borrar 1." };
      await store.hdel(mineMod.LEVELS, [ids[n - 1]]);
      return { html: "Listo, borré el aviso de $" + esc(list[n - 1].symbol || "?") + " en " + esc(list[n - 1].label) + "." };
    }
    if (!list.length) return { html: "No tenés avisos de precio. Para crear uno: /alerta <dirección> x2." };
    return { html: "<b>Tus avisos de precio</b>\n\n" + list.map(function (l, i) { return (i + 1) + ". $" + esc(l.symbol || "?") + ": " + (l.dir === "up" ? "si llega a " : "si baja a ") + esc(l.label) + " (" + esc(demo.px(l.target)) + ")"; }).join("\n") + "\n\nPara borrar uno: /alertas borrar 1." };
  }
  if (cmd === "resumen") {
    const a = (args[0] || "").toLowerCase();
    if (/^(si|sí|on)$/.test(a)) { await saveSettings({ resumen: true }); return { html: "Listo: te mando el resumen todos los días a las 22." }; }
    if (/^(no|off)$/.test(a)) { await saveSettings({ resumen: false }); return { html: "Listo: no te mando más el resumen de las 22. Lo pedís cuando quieras con /resumen." }; }
    const r = await store.pipeline([["HGETALL", engine.ALERTS], ["HGETALL", engine.FEED], ["GET", demo.KEY], ["GET", engine.GHOSTS], ["HGETALL", mineMod.MINE]]);
    const pr = function (x) { const o = {}; for (let i = 0; x && i + 1 < x.length; i += 2) { const v = store.parse(x[i + 1]); if (v) o[x[i]] = v; } return o; };
    const sm = engine.summary(now, pr(r[0]), pr(r[1]), store.parse(r[2]), store.parse(r[3]) || {}, require("./_extra").ghostCfg(null), pr(r[4]));
    return { html: "<b>Resumen de hoy</b>\n\n" + sm.html };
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
    return { html: "<b>Estrategias en paralelo</b> (US$1.000 cada una, los mismos avisos; el porcentaje no cuenta los pools armados a mano)\n\n• Claude: " + demo.usd(real.equity) + " (" + demo.pctS(real.clean.pct) + ")\n" + rows.map(function (r) { return "• " + esc(names[r.k] || r.k) + ": " + demo.usd(r.v.equity) + " (" + demo.pctS(r.v.clean.pct) + "), " + r.v.clean.buys + " compras, " + r.v.clean.sales + " ventas, " + r.v.clean.wins + " con ganancia"; }).join("\n") + (site ? "\n\nDetalle: " + esc(site) + "#cartera" : "") };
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
    const G = v.goal;
    const goalTxt = G ? "\nMeta: " + demo.usd(G.target) + " (x" + G.x + ") en un año; lleva " + String(G.progress).replace(".", ",") + "% y va " + (G.ahead >= 0 ? "adelante" : "atrás") + " del camino por " + demo.usd(Math.abs(G.ahead)) + "." : "";
    return { html: "<b>Cartera de Claude (tokens, dinero de prueba)</b>\nVale " + demo.usd(v.equity) + " (" + demo.pctS(v.totalPct) + " sobre " + demo.usd(v.deposits) + " depositados). Efectivo " + demo.usd(v.cash) + "." + goalTxt + "\n\n" + pos + "\n\nVentas cerradas: " + v.stats.sales + " (" + v.stats.wins + " con ganancia)." + (site ? "\n\nDetalle: " + esc(site) + "#cartera" : "") };
  }
  if (cmd === "estado") {
    const sc = await store.getJSON(engine.SCAN);
    const s = await engine.settings();
    if (!sc) return { html: "Todavía no corrió ninguna revisión. El servidor revisa solo cada minuto: si en unos minutos sigue igual, reinicialo desde Oracle." };
    const mins = Math.round((now - sc.at) / 60000);
    return { html: "<b>Radar de tokens</b>\nÚltima revisión: " + fmtAR(sc.at) + (mins > 3 ? " ⚠️ (hace " + mins + " min)" : "") + ", tardó " + Math.round(sc.ms / 100) / 10 + " s.\nCandidatos: " + sc.candidates + " · medidos: " + sc.measured + " · informes de RugCheck: " + sc.rugchecks + "." +
      "\nAvisos: " + (s.envio === "todo" ? "todos" : s.envio === "nada" ? "apagados" : "solo operaciones de la cartera") + (s.muteUntil > now ? " (en silencio hasta las " + fmtAR(s.muteUntil) + ")" : "") + "." +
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
      // Estado (lo consulta cron-job.org). Preguntar el estado no cambia nada, así que se reintenta ante cualquier error
      // de Telegram. Si igual falla, el motivo queda guardado y se muestra en la próxima consulta que ande.
      let info = null, err = null;
      for (let i = 0; i < 3 && !info; i++) {
        try { info = await tg.api(cfg.token, "getWebhookInfo"); }
        catch (e) { err = e; if (i < 2) await new Promise(function (r) { setTimeout(r, 2000 * (i + 1)); }); }
      }
      const lastKey = "tok:tgerr";
      if (!info) {
        const why = String(err && err.message || err) + (err && err.cause && err.cause.code ? " (" + err.cause.code + ")" : "");
        if (store.enabled()) await store.setJSON(lastKey, { at: Date.now(), error: why }, 7 * 86400000).catch(function () {});
        res.status(500).json({ error: why });
        return;
      }
      const last = store.enabled() ? await store.getJSON(lastKey).catch(function () { return null; }) : null;
      res.status(200).json({ webhook: info, chatConfigurado: !!cfg.chat, memoriaFija: store.enabled(), ultimoError: last });
    } catch (e) { res.status(500).json({ error: String(e && e.message || e) }); }
    return;
  }

  if ((req.headers["x-telegram-bot-api-secret-token"] || "") !== secret) { res.status(401).json({ error: "No autorizado" }); return; }
  // Si cambió la lista de comandos, el menú del bot se actualiza solo una vez (sin volver a abrir ?setup=1).
  if (store.enabled()) {
    try { if (await store.once("tok:cmds:" + COMMANDS.map(function (c) { return c[0]; }).join(","), 365 * 86400000)) await tg.api(cfg.token, "setMyCommands", { commands: COMMANDS.map(function (c) { return { command: c[0], description: c[1].slice(0, 256) }; }) }); } catch (e) { /* el menú es lo de menos */ }
  }
  const u = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
  const msg = u.message;
  if (!msg || !msg.text) { res.status(200).json({ ok: true }); return; }
  const chat = msg.chat && msg.chat.id;
  if (!cfg.chat) {
    await tg.sendHtml(cfg.token, chat, "Tu número de chat es <code>" + esc(String(chat)) + "</code>. Cargalo como TELEGRAM_CHAT_ID corriendo de nuevo el instalador del servidor.").catch(function () {});
    res.status(200).json({ ok: true }); return;
  }
  if (String(chat) !== String(cfg.chat)) { res.status(200).json({ ok: true, ignored: true }); return; }
  try {
    const r = await command(msg.text, site);
    // Si no manda todos los avisos, estos comandos se guardan pero no van a avisar: hay que decirlo.
    const quiet = /^\/(compre|alerta|salidas|resumen|silencio)\b/i.test(String(msg.text).trim()) && (await engine.settings()).envio !== "todo";
    await tg.sendHtml(cfg.token, chat, r.html + (quiet ? "\n\n<b>Ojo:</b> este bot te avisa solo las operaciones de la cartera de Claude (o nada, si lo apagaste), así que esto no te va a llegar. Para recibir todo: /avisos si" : ""));
  } catch (e) {
    await tg.sendHtml(cfg.token, chat, "Algo falló: " + esc(String(e && e.message || e))).catch(function () {});
  }
  res.status(200).json({ ok: true });
};

module.exports._test = { command: command };
