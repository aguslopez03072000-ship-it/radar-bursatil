// Los controles de seguridad de un token y el resumen de su mercado. Un token "pasa" cuando cumple TODOS los controles
// obligatorios. Pasar no lo hace seguro: solo descarta las trampas más comunes (ver "Cómo funciona" en la página).

const DEFAULTS = {
  minLiq: 25000,      // liquidez mínima en US$ (subida de 15.000 el 15/12: los más chicos son los más fáciles de hundir)
  minBuyers: 120,     // compradores distintos en la última hora (GeckoTerminal)
  minBuysTx: 250,     // si no hay dato de compradores distintos: compras en la última hora (DexScreener)
  minAgeMin: 15,      // minutos desde que se graduó (para que pase la primera ola de ventas)
  maxAgeH: 72,        // después de 3 días ya no es "recién graduado"
  maxTop10: 25,       // % de los 10 mayores tenedores (sin contar el pool)
  maxTop1: 5,         // % del mayor tenedor
  maxCreator: 3,      // % que conserva el creador
  maxInsiders: 3,     // billeteras conectadas entre sí que detecta RugCheck
  maxDrop1h: -40,     // caída máxima en la última hora (%)
  minBuyRatio: 0.85,  // compradores / vendedores en la última hora
  // Topes para AVISAR (y para que compre la estrategia): tokens de nicho y recién graduados. Los demás se siguen
  // mostrando en la página, sin aviso.
  maxBundleHeld: 10,     // % que todavía tienen francotiradores, compras en bloque y billeteras nuevas (Solana Tracker)
  maxNetworkPct: 10,     // % del total que tienen las redes de billeteras conectadas
  maxCreatorLaunches: 5, // tokens que lanzó antes el creador (más es un lanzador en serie)
  exitDrop: 50,          // aviso de salida: caída desde el máximo después del aviso (%)
  exitLiqDrop: 40,       // aviso de salida: baja de la liquidez desde su máximo (%)
  exitSellRatio: 1.5,    // aviso de salida: vendedores / compradores en la última hora
  minMcapAlert: 100000,  // capitalización mínima en US$ para avisar
  maxMcapAlert: 5000000, // capitalización máxima en US$
  maxAgeAlertH: 24,      // horas máximas desde la graduación
  maxLiqRatio: 1         // liquidez / capitalización máxima: en un pool normal da 0,5 o menos; más de 1 es un pool armado a mano
};

const GRAD_DEXES = { pumpswap: true, raydium: true, meteora: true, "meteora-damm-v2": true, orca: true };

// Pool armado a mano: más liquidez que capitalización. Su precio es falso (muestra subas que no se pueden cobrar). El
// 22/12/2026 eran 14 de los 45 avisos, todos con 1,28 o más; los demás daban 0,5 o menos.
function fakePool(liq, mcap, max) { return liq > 0 && mcap > 0 && liq / mcap > (max || DEFAULTS.maxLiqRatio); }
function isPumpMint(mint) { return /pump$/.test(String(mint || "")); }

// Une lo de DexScreener (pares) y GeckoTerminal (pool) en un solo resumen del mercado del token.
function market(mint, dsPairs, gt) {
  const pairs = (dsPairs || []).filter(function (p) { return p.mint === mint; });
  const traded = pairs.filter(function (p) { return p.dex !== "pumpfun"; });
  const main = traded.slice().sort(function (a, b) { return (b.liq || 0) - (a.liq || 0); })[0] || pairs[0] || null;
  const swap = pairs.filter(function (p) { return p.dex === "pumpswap"; });
  let gradAt = null, bornAt = null;
  pairs.forEach(function (p) { if (p.createdAt && (!bornAt || p.createdAt < bornAt)) bornAt = p.createdAt; });
  swap.forEach(function (p) { if (p.createdAt && (!gradAt || p.createdAt < gradAt)) gradAt = p.createdAt; });
  if (!gradAt && gt && gt.dex === "pumpswap" && gt.createdAt) gradAt = gt.createdAt;
  if (!gradAt && isPumpMint(mint)) traded.forEach(function (p) { if (GRAD_DEXES[p.dex] && p.createdAt && (!gradAt || p.createdAt < gradAt)) gradAt = p.createdAt; });
  const onCurve = pairs.some(function (p) { return p.dex === "pumpfun"; }) && !traded.length;
  const liqAll = traded.reduce(function (s, p) { return s + (p.liq || 0); }, 0);
  const g = gt && gt.mint === mint ? gt : null;
  const pick = function (a, b) { return a != null ? a : b; };
  const h1 = main ? main.tx.h1 : {};
  const m = {
    mint: mint,
    symbol: main && main.symbol || null, name: main && main.name || null, image: main && main.image || null,
    dex: main ? main.dex : (g ? g.dex : null), pool: main ? main.pool : (g ? g.pool : null), url: main && main.url || null,
    price: pick(main && main.price, g && g.price), mcap: pick(main && (main.mcap || main.fdv), g && (g.mcap || g.fdv)),
    liq: liqAll || (main && main.liq) || (g && g.liq) || null, liqMain: pick(main && main.liq, g && g.liq),
    change: { m5: pick(main && main.change.m5, g && g.change.m5), h1: pick(main && main.change.h1, g && g.change.h1), h6: pick(main && main.change.h6, g && g.change.h6), h24: pick(main && main.change.h24, g && g.change.h24) },
    vol: { h1: pick(main && main.vol.h1, g && g.vol.h1), h24: pick(main && main.vol.h24, g && g.vol.h24) },
    buys1h: pick(h1 && h1.buys, g && g.tx.h1.buys), sells1h: pick(h1 && h1.sells, g && g.tx.h1.sells),
    buyers1h: g ? g.tx.h1.buyers : null, sellers1h: g ? g.tx.h1.sellers : null,
    graduated: !!gradAt || (!!traded.length && !isPumpMint(mint)), gradAt: gradAt, bornAt: bornAt || gradAt, onCurve: onCurve, fromPump: isPumpMint(mint) || swap.length > 0,
    websites: main ? main.websites : [], socials: main ? main.socials : [],
    at: Date.now()
  };
  return m;
}

function pct(x, d) { return x == null ? "sin dato" : (Math.round(x * Math.pow(10, d || 1)) / Math.pow(10, d || 1)).toLocaleString("es-AR") + "%"; }
function usdK(x) {
  if (x == null) return "sin dato";
  if (x >= 1e6) return "US$" + (Math.round(x / 1e5) / 10).toLocaleString("es-AR") + " millones";
  if (x >= 1e3) return "US$" + Math.round(x / 1e3).toLocaleString("es-AR") + " mil";
  return "US$" + Math.round(x).toLocaleString("es-AR");
}
function ago(ms, now) {
  if (!ms) return "sin dato";
  const m = Math.max(0, Math.round((now - ms) / 60000));
  if (m < 60) return m + " min";
  const h = Math.floor(m / 60);
  return h < 48 ? h + " h" + (m % 60 && h < 6 ? " " + (m % 60) + " min" : "") : Math.round(h / 24) + " días";
}

// Alertas graves de RugCheck que no repiten nuestros propios controles.
function extraDangers(rug, m) {
  return ((rug && rug.risks) || []).filter(function (r) {
    if (r.level !== "danger") return false;
    if (/holder|ownership|liquidity|mint authority|freeze authority/i.test(r.name || "")) return false;
    if (m && m.dex === "pumpswap" && /\bLP\b|lp unlocked/i.test(r.name || "")) return false; // en PumpSwap el pool lo arma pump.fun
    return true;
  });
}

// Devuelve { checks: [{ id, label, ok, detail, info }], passed, total, status, missing }
//   ok: true / false / null (sin dato). Los de info: true no son obligatorios.
// Otro token con la misma sigla que nació antes y sigue vivo (capitalización de al menos US$50.000 y de 20% de esta):
// lo más probable es que este sea una copia que se aprovecha del nombre.
function copyOf(m, twins) {
  if (!twins || !m.bornAt) return [];
  return twins.filter(function (t) {
    return t.mint !== m.mint && t.createdAt && t.createdAt < m.bornAt - 10 * 60000 && (t.mcap || 0) >= Math.max(50000, 0.2 * (m.mcap || 0));
  }).sort(function (a, b) { return (b.mcap || 0) - (a.mcap || 0); });
}

// RugCheck a veces tarda horas en cargar un token nuevo y mientras tanto devuelve un informe vacío (todo en cero y sin tenedores).
function rugEmpty(rug) { return !!rug && !rug.holdersKnown && !rug.totalHolders; }
const RUG_IDS = ["mint", "freeze", "top10", "top1", "creador", "insiders", "coordinadas", "serial", "alertas"];

function evaluate(m, rug, nowMs, th, twins, bundle) {
  const T = Object.assign({}, DEFAULTS, th || {});
  const now = nowMs || Date.now();
  const c = [];
  const add = function (id, label, ok, detail, info) { c.push({ id: id, label: label, ok: ok, detail: detail, info: !!info }); };
  const ageMin = m.gradAt ? (now - m.gradAt) / 60000 : null;

  add("graduado", "Se graduó de pump.fun y opera en un pool real", m.onCurve ? false : !!m.graduated,
    m.onCurve ? "Todavía está en la curva de pump.fun" : m.graduated ? (m.gradAt ? "Hace " + ago(m.gradAt, now) + " en " + (m.dex || "un DEX") : "Opera en " + (m.dex || "un DEX")) : "No encontré un pool");
  add("tiempo", "Pasaron " + T.minAgeMin + " minutos desde la graduación", ageMin == null ? null : ageMin >= T.minAgeMin,
    ageMin == null ? "sin dato" : "Hace " + ago(m.gradAt, now));
  add("mint", "Nadie puede crear tokens nuevos", rug ? !rug.mintAuthority : null, rug ? (rug.mintAuthority ? "El creador todavía puede emitir" : "Permiso de emisión revocado") : "sin dato de RugCheck");
  add("freeze", "Nadie puede congelar tu billetera", rug ? !rug.freezeAuthority : null, rug ? (rug.freezeAuthority ? "Alguien puede congelar billeteras" : "Permiso de congelar revocado") : "sin dato de RugCheck");
  add("top10", "Los 10 mayores tienen menos de " + T.maxTop10 + "%", rug && rug.holdersKnown ? rug.top10 < T.maxTop10 : null, rug && rug.holdersKnown ? "Tienen " + pct(rug.top10) + " (sin contar el pool)" : "sin dato");
  add("top1", "Nadie tiene más de " + T.maxTop1 + "%", rug && rug.holdersKnown ? rug.top1 <= T.maxTop1 : null, rug && rug.holdersKnown ? "El mayor tiene " + pct(rug.top1) : "sin dato");
  add("creador", "El creador tiene menos de " + T.maxCreator + "%", rug && rug.creatorPct != null ? rug.creatorPct < T.maxCreator : (rug ? true : null), rug && rug.creatorPct != null ? "Tiene " + pct(rug.creatorPct, 2) : (rug ? "No figura con saldo" : "sin dato"));
  const ins = rug ? (rug.insidersDetected != null ? rug.insidersDetected : rug.insiderHolders) : null;
  add("insiders", "Sin grupo de billeteras conectadas", ins == null ? null : ins <= T.maxInsiders && (!rug || rug.insiderHolders <= 1), ins == null ? "sin dato" : ins === 0 ? "No se detectaron" : ins + " billeteras conectadas");
  add("coordinadas", "Sin compras coordinadas entre billeteras", rug ? (rug.networkPct || 0) < T.maxNetworkPct && (rug.networkMax || 0) < 20 : null,
    rug ? (rug.networks ? rug.networks + (rug.networks === 1 ? " red" : " redes") + " de billeteras conectadas con " + pct(rug.networkPct) + " del total" + (rug.networkMax ? " (la mayor, de " + rug.networkMax + " billeteras)" : "") : "RugCheck no detectó redes") : "sin dato");
  add("serial", "El creador no lanza tokens en serie", rug ? (rug.creatorLaunches == null || rug.creatorLaunches < T.maxCreatorLaunches) : null,
    rug ? (rug.creatorLaunches == null ? "Sin antecedentes en RugCheck" : "Lanzó " + rug.creatorLaunches + " token" + (rug.creatorLaunches === 1 ? "" : "s") + " antes") : "sin dato");
  const bHave = bundle && bundle.held != null;
  const part = function (o, name) { return o && o.n ? name + " " + pct(o.pct) + " (" + o.n + ")" : null; };
  // Sin dato de Solana Tracker el control se muestra pero no cuenta (no frena avisos si falta la clave o el servicio).
  add("bloque", "Francotiradores, compras en bloque y billeteras nuevas con menos de " + T.maxBundleHeld + "%", bHave ? bundle.held < T.maxBundleHeld : null,
    bHave ? (bundle.held < 0.05 ? "No tienen nada" : "Tienen " + pct(bundle.held) + ": " + [part(bundle.snipers, "francotiradores"), part(bundle.bundlers, "en bloque"), part(bundle.fresh, "billeteras nuevas")].filter(Boolean).join(", ")) : "Sin dato de Solana Tracker", !bHave);
  const cp = copyOf(m, twins);
  add("copia", "No copia el nombre de otro token", !cp.length,
    cp.length ? "Ya existía $" + (cp[0].symbol || m.symbol) + " (" + cp[0].mint.slice(0, 4) + "…" + cp[0].mint.slice(-4) + ", capitalización " + usdK(cp[0].mcap) + ")" + (cp.length > 1 ? " y " + (cp.length - 1) + " más con el mismo nombre" : "") :
    twins && twins.length > 1 ? "Hay otros con su nombre, pero este es el más viejo o los demás no tienen peso" : "No encontré otro token con su nombre");
  const dz = extraDangers(rug, m);
  const taxed = rug && rug.transferFeePct > 0;
  add("alertas", "RugCheck sin alertas graves", rug ? (!rug.rugged && !dz.length && !taxed) : null, rug ? (rug.rugged ? "RugCheck lo marca como estafa" : taxed ? "Cobra " + pct(rug.transferFeePct) + " en cada transferencia" : dz.length ? dz.map(function (r) { return r.name; }).join(", ") : "Ninguna") : "sin dato");
  // Con el informe vacío ningún control de RugCheck se puede dar por bueno (si algo falla, queda como falla).
  if (rugEmpty(rug)) c.forEach(function (x) { if (RUG_IDS.indexOf(x.id) >= 0 && x.ok !== false) { x.ok = null; x.detail = "sin dato: RugCheck todavía no cargó este token"; } });
  add("liquidez", "Liquidez de al menos " + usdK(T.minLiq), m.liq == null ? null : m.liq >= T.minLiq, usdK(m.liq));
  add("poolreal", "El pool no está armado a mano", m.liq == null || !(m.mcap > 0) ? null : !fakePool(m.liq, m.mcap, T.maxLiqRatio),
    m.liq == null || !(m.mcap > 0) ? "sin dato" : fakePool(m.liq, m.mcap, T.maxLiqRatio) ? "Tiene más liquidez (" + usdK(m.liq) + ") que capitalización (" + usdK(m.mcap) + "): es un pool armado a mano, con precio falso, o un token ya hundido" : "La liquidez es " + pct(m.liq / m.mcap * 100) + " de la capitalización");
  const actOk = m.buyers1h != null ? m.buyers1h >= T.minBuyers : (m.buys1h != null ? m.buys1h >= T.minBuysTx : null);
  add("actividad", "Actividad real: " + T.minBuyers + "+ compradores en la última hora", actOk,
    m.buyers1h != null ? m.buyers1h + " compradores distintos" : (m.buys1h != null ? m.buys1h + " compras" : "sin dato"));
  const ratio = m.buyers1h != null && m.sellers1h ? m.buyers1h / m.sellers1h : (m.buys1h != null && m.sells1h ? m.buys1h / m.sells1h : null);
  add("balance", "Compran más de lo que venden", ratio == null ? (m.buys1h > 0 && m.sells1h === 0 ? true : null) : ratio >= T.minBuyRatio,
    ratio == null ? "sin dato" : (m.buyers1h != null ? m.buyers1h + " compradores contra " + m.sellers1h + " vendedores" : m.buys1h + " compras contra " + m.sells1h + " ventas"));
  add("caida", "No se está desplomando (más de " + T.maxDrop1h + "% en 1 hora)", m.change.h1 == null ? null : m.change.h1 > T.maxDrop1h, m.change.h1 == null ? "sin dato" : pct(m.change.h1) + " en 1 hora");
  const soc = (m.socials || []).length + (m.websites || []).length;
  add("redes", "Tiene redes o página", soc > 0, soc ? (m.socials || []).map(function (s) { return s.type; }).concat((m.websites || []).length ? ["web"] : []).join(", ") : "Ninguna", true);

  const must = c.filter(function (x) { return !x.info; });
  const passed = must.filter(function (x) { return x.ok === true; }).length;
  const failed = must.filter(function (x) { return x.ok === false; });
  const unknown = must.filter(function (x) { return x.ok == null; });
  const status = failed.length === 0 && unknown.length === 0 ? "pasa" : failed.length === 0 ? "pendiente" : failed.length <= 2 ? "casi" : "no";
  return { checks: c, passed: passed, total: must.length, status: status, missing: failed.map(function (x) { return x.id; }), unknown: unknown.map(function (x) { return x.id; }) };
}

module.exports = { fakePool: fakePool, rugEmpty: rugEmpty, copyOf: copyOf, DEFAULTS: DEFAULTS, market: market, evaluate: evaluate, usdK: usdK, pct: pct, ago: ago, isPumpMint: isPumpMint };
