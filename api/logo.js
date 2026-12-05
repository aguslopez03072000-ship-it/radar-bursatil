// Logo de una empresa por su ticker, servido desde la propia página.
// GET /api/logo?s=MU
// Prueba Financial Modeling Prep y, si no lo tiene, Parqet (su uso gratis pide un link a parqet.com, que está en el pie
// de la página). Al servirlo desde el mismo sitio, la página puede ver si el logo es blanco y ponerle fondo oscuro.
// Vercel lo guarda 30 días, así que cada logo se pide afuera muy pocas veces. Si ninguno lo tiene, responde 404
// (la página muestra la inicial) y lo vuelve a intentar al día siguiente.

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";

async function tryGet(url) {
  try {
    const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "image/*" }, signal: AbortSignal.timeout(6000) });
    const type = r.headers.get("content-type") || "";
    if (!r.ok || !/^image\//.test(type)) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 120) return null; // imágenes vacías
    return { buf: buf, type: type };
  } catch (e) { return null; }
}

module.exports = async function handler(req, res) {
  const s = String((req.query && req.query.s) || "").toUpperCase().trim();
  if (!/^[A-Z0-9.\-]{1,12}$/.test(s)) { res.status(400).end(); return; }
  const sources = [
    "https://financialmodelingprep.com/image-stock/" + encodeURIComponent(s) + ".png",
    "https://assets.parqet.com/logos/symbol/" + encodeURIComponent(s.replace(/USD$/, "")) + "?format=png"
  ];
  for (const src of sources) {
    const got = await tryGet(src);
    if (got) {
      res.setHeader("Content-Type", got.type);
      res.setHeader("Cache-Control", "public, max-age=604800, s-maxage=2592000, stale-while-revalidate=604800");
      res.status(200).send(got.buf);
      return;
    }
  }
  res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400");
  res.status(404).end();
};
