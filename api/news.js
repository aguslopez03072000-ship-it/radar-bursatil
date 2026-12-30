// Noticias del día con foto, para el costado del titular en la computadora.
// GET /api/news
// Toma los links de la revisión del día (data.json): primero "news" si la tarea diaria lo agrega, después las fuentes
// del termómetro, empezando por la del Merval, que suele ser la nota principal. De cada nota lee la vista previa que
// publica el propio diario para compartirla (og:title, og:image, og:site_name). Devuelve hasta 3, con foto primero.
// La foto se muestra desde el sitio del diario y la tarjeta lleva a la nota original.

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const ORDER = ["merval", "riesgo", "ccl", "spx", "nasdaq", "btc", "wti", "vix"];

const ENT = { aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú", Aacute: "Á", Eacute: "É", Iacute: "Í", Oacute: "Ó", Uacute: "Ú",
  ntilde: "ñ", Ntilde: "Ñ", uuml: "ü", Uuml: "Ü", iexcl: "¡", iquest: "¿", laquo: "«", raquo: "»", nbsp: " ", ndash: "–", mdash: "—",
  hellip: "…", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", deg: "°", euro: "€" };
function decode(s) {
  return String(s || "").replace(/&([A-Za-z]+);/g, function (m, n) { return ENT[n] || m; })
    .replace(/&#x([0-9a-f]+);/gi, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
    .replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#39;|&#x27;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(+n); }).replace(/\s+/g, " ").trim();
}

// Lee <meta property="og:..." content="..."> sin importar el orden de los atributos.
function meta(html, names) {
  const tags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const name of names) {
    for (const t of tags) {
      const key = /(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(t);
      if (!key || key[1].toLowerCase() !== name) continue;
      const c = /content\s*=\s*"([^"]*)"/i.exec(t) || /content\s*=\s*'([^']*)'/i.exec(t);
      if (c && c[1].trim()) return decode(c[1]);
    }
  }
  return null;
}

// Algunas notas (por ejemplo las de agencias en Infobae) no tienen foto y comparten el logo del diario o una imagen de
// relleno. Eso cuenta como "sin foto", así la tarjeta grande queda para una nota con foto de verdad.
const RELLENO = /(^|[\/_.-])(logos?|logotipo|fallback|placeholder|no-?image|sin-?(imagen|foto)|default-?(image|img|share|og|social)|(og|share|social)-?default)(?=[\/_.-]|\d|$)/i;
function esRelleno(url) {
  try { return RELLENO.test(decodeURIComponent(new URL(url).pathname)); } catch (e) { return false; }
}

// Páginas de cotización (Rava, Yahoo, CoinGlass): sirven como fuente del dato, pero no son una noticia.
const COTIZACION = /\/(perfil|quote|quotes|currencies|symbols|cotizacion|cotizaciones)\/[^\/]+\/?$/i;
function esCotizacion(url) {
  try { return COTIZACION.test(new URL(url).pathname); } catch (e) { return false; }
}

async function preview(link) {
  try {
    const r = await fetch(link.url, { headers: { "User-Agent": UA, Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(6000) });
    if (!r.ok || !/html/i.test(r.headers.get("content-type") || "")) return null;
    const html = (await r.text()).slice(0, 400000);
    let image = meta(html, ["og:image:secure_url", "og:image", "twitter:image", "twitter:image:src"]);
    if (image) { try { image = new URL(image, r.url || link.url).href; } catch (e) { image = null; } }
    if (image && !/^https:\/\//.test(image)) image = null; // la página es https: no se mezclan fotos http
    if (image && esRelleno(image)) image = null;
    const title = meta(html, ["og:title", "twitter:title"]) || decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [])[1]) || link.title;
    // Si el diario pone su dirección como nombre (www.diario.com.ar), se usa el nombre que trae la revisión.
    let site = meta(html, ["og:site_name"]);
    if (!site || /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(site)) site = link.name || new URL(link.url).hostname.replace(/^www\./, "");
    if (!title) return null;
    return { title: title.slice(0, 220), url: r.url || link.url, image: image, site: site, about: link.about || null };
  } catch (e) { return null; }
}

module.exports = async function handler(req, res) {
  const host = req.headers && (req.headers["x-forwarded-host"] || req.headers.host);
  if (!host) { res.status(400).json({ error: "Sin dirección" }); return; }
  let d = null;
  try { const r = await fetch("https://" + host + "/data.json?t=" + Math.floor(Date.now() / 600000)); if (r.ok) d = await r.json(); } catch (e) { d = null; }
  if (!d) { res.status(200).json({ items: [] }); return; }

  const links = [], seen = {};
  function add(url, name, about, title) {
    if (!url || !/^https?:\/\//.test(url)) return;
    const k = url.replace(/[#?].*$/, "");
    if (seen[k]) return;
    seen[k] = true; links.push({ url: url, name: name, about: about, title: title });
  }
  (d.news || []).forEach(function (n) { add(n.url, n.source || n.name, null, n.title); });
  const inds = (d.indicators || []).slice().sort(function (a, b) {
    const ia = ORDER.indexOf(a.id), ib = ORDER.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  inds.forEach(function (i) { if (i.source && !esCotizacion(i.source.url)) add(i.source.url, i.source.name, i.label); });

  const got = (await Promise.all(links.slice(0, 7).map(preview))).filter(Boolean);
  // Con foto primero, respetando el orden de importancia.
  const items = got.filter(function (x) { return x.image; }).concat(got.filter(function (x) { return !x.image; })).slice(0, 3);
  res.setHeader("Cache-Control", "public, max-age=0, s-maxage=3600");
  res.status(200).json({ updated: d.updated || null, items: items });
};

module.exports._test = { meta: meta, decode: decode, esRelleno: esRelleno, esCotizacion: esCotizacion };
