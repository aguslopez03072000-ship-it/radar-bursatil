#!/usr/bin/env python3
"""Control de las órdenes nuevas de la Cartera de Claude, antes de subirlas.

Uso, desde la carpeta del repositorio, después de escribir demo/orders.json y antes del commit:
    python3 demo/control.py
    python3 demo/control.py --probar <id>     (revisa una orden puntual, aunque ya esté subida)

Solo mira las aperturas que todavía no están en origin/main. No escribe nada.
Termina con 0 si se puede subir, 1 si hay algo para corregir y 2 si no pudo leer los datos.
"""
import json, subprocess, sys
from datetime import datetime, timezone

API = "https://bursatil.157-151-157-152.sslip.io/api/"
MIN_VECES = 1.5      # distancia mínima a la salida, en movimientos diarios típicos
MAX_MARGEN = 30.0    # BingX corta cuando se pierde este % del margen (regla de Agus)
YA_CORRIO = 3.0      # % del día a favor de la orden desde el que hay que explicar la entrada
MAX_FUND = 0.03      # % cada 8 horas en contra desde el que se avisa (aprendizaje del 14/12)
MIN_RELACION = 1.5   # el objetivo tiene que estar al menos 1,5 veces más lejos que la salida
MAX_DIA_MALO = 6.0   # % de la cartera de prueba que se perdería en un día malo (ver riesgo_dia()); era 3 hasta el 23/12
MAX_REAL = 3.0       # lo mismo, para la parte que se copia en la cuenta real de Agus
MAX_PARTE = 35.0     # % de la cartera en una posición
MAX_BALANCE = 5.5    # % de la cartera en margen para las de tipo "balance" (aprobado por Agus el 24/12/2026; ver demo/ESTRATEGIA.md)
PAUSA_HASTA = "2027-01-15"  # hasta ese día inclusive rigen las dos reglas de abajo (aprobadas por Agus el 28/12/2026)
MAX_PAUSA = 11.0     # % de la cartera en margen para cualquier apertura (era 5,5; Agus lo volvió a 11 el 29/12/2026)
                     # y ninguna apertura detrás de un salto del día (YA_CORRIO): solo con orden a un precio mejor
SOLO_PRUEBA = True   # nada nuevo se copia en la cuenta real hasta que Agus lo diga (decisión de Agus, 29/12/2026)
TIPOS = ("balance", "noticia", "tendencia", "rebote", "cobertura")
MAX_SECTOR = 2       # posiciones en la misma dirección y el mismo sector sin explicación extra
SECTORES = {"NVDA": "chips e IA", "AVGO": "chips e IA", "ORCL": "chips e IA", "JBL": "chips e IA", "MU": "chips e IA",
            "AMD": "chips e IA", "XOM": "petróleo y energía", "TLT": "bonos", "TSLA": "autos", "JPM": "bancos y finanzas", "BTC": "cripto", "ETH": "cripto"}


def leer(url):
    for _ in range(2):
        r = subprocess.run(["curl", "-sS", "-m", "30", url], capture_output=True, text=True)
        try:
            return json.loads(r.stdout)
        except ValueError:
            pass
    raise RuntimeError("no pude leer " + url)


def tipico(simbolo, hoy):
    """Movimiento diario promedio (de cierre a cierre, sin signo) de los últimos 20 días y el último cierre anterior a hoy."""
    d = leer(API + "ticker?hist=0&range=3mo&s=" + simbolo)
    c = [p for t, p in d.get("points", []) if p and datetime.fromtimestamp(t / 1000, timezone.utc).date().isoformat() < hoy]
    if len(c) < 21:
        raise RuntimeError("faltan cierres de " + simbolo)
    return sum(abs(c[i] / c[i - 1] - 1) * 100 for i in range(-20, 0)) / 20, c[-1]


def cierre_anterior(t, hoy):
    """Cierre de la rueda anterior a hoy según la consulta del día (range=1d). None si no se puede saber.
    Los cierres de 3 meses a veces llegan sin la última rueda (pasó el 23/12/2026) y "ya corrió" comparaba con otro día."""
    try:
        dia = datetime.fromisoformat(t["marketTime"].replace("Z", "+00:00")).date().isoformat()
    except (KeyError, AttributeError, ValueError):
        return None
    # Antes de la apertura, la consulta todavía muestra la rueda anterior: su último precio es el cierre que buscamos.
    return t.get("prevClose") if dia >= hoy else t.get("price")


HIST = {}


def cierres(simbolo, hoy):
    if simbolo not in HIST:
        d = leer(API + "ticker?hist=0&range=6mo&s=" + simbolo)
        HIST[simbolo] = {datetime.fromtimestamp(t / 1000, timezone.utc).date().isoformat(): p for t, p in d.get("points", []) if p}
    return {f: p for f, p in HIST[simbolo].items() if f < hoy}


def riesgo_dia(cartera, valor, hoy):
    """Repite los últimos 60 días de mercado con esta cartera entera, sin contar los stops. Devuelve (día malo, peor día) en %
    del valor: el día malo es el cuarto peor de los 60, algo que pasa más o menos una vez cada tres semanas.
    cartera: [(símbolo, posición en US$ con signo)]. Mira todo junto, así ve cuando varias posiciones caen a la vez."""
    if not cartera:
        return 0.0, 0.0
    h = {s: cierres(s, hoy) for s, _ in cartera}
    dias = sorted(set.intersection(*[set(x) for x in h.values()]))[-61:]
    if len(dias) < 31:
        raise RuntimeError("faltan cierres para medir el riesgo de la cartera (%d días en común)" % len(dias))
    r = sorted(sum(q * (h[s][b] / h[s][a] - 1) for s, q in cartera) / valor * 100 for a, b in zip(dias, dias[1:]))
    return max(0.0, -r[min(3, len(r) - 1)]), max(0.0, -r[0])


def solo_prueba(o):
    return o.get("solo_prueba") is True or o.get("soloPrueba") is True or (o.get("risk") == "alto" and o.get("real") is not True)


def expuesto_real(o):
    """Las de riesgo alto se copian en la cuenta real a la mitad del tamaño (ver api/_real.js)."""
    s, monto = expuesto(o)
    return s, monto * (0.5 if o.get("risk") == "alto" else 1)


def yahoo(o):
    s = o["symbol"]
    return s + "-USD" if o.get("asset") == "cripto" and not s.endswith("-USD") else s


def expuesto(o):
    monto = o.get("notional") or float(o.get("usd") or 0) * float(o.get("lev") or 1)
    return (yahoo(o), monto * (1 if o["side"] == "long" else -1))


def sector(o):
    return (o.get("sector") or SECTORES.get(o.get("symbol")) or "").strip().lower()


def faltan_descartadas(o):
    """Qué le falta a la orden para medir si elijo bien (aprobado por Agus el 27/12/2026). Solo avisa: nunca frena."""
    def precio(x):
        return isinstance(x, (int, float)) and not isinstance(x, bool) and x > 0
    lista = o.get("descartadas")
    lista = lista if isinstance(lista, list) else []
    bien = [d for d in lista if isinstance(d, dict) and d.get("symbol") and d.get("side") in ("long", "short") and precio(d.get("precio"))]
    falta = []
    if not precio(o.get("precio_ahora")):
        falta.append('"precio_ahora"')
    if len(bien) < 2:
        falta.append('al menos dos "descartadas" con symbol, side y precio (hay %d completas)' % len(bien))
    return falta


def main():
    ordenes = json.load(open("demo/orders.json", encoding="utf-8"))["orders"]
    if len(sys.argv) == 3 and sys.argv[1] == "--probar":
        nuevas = [o for o in ordenes if o["id"] == sys.argv[2]]
        if not nuevas:
            raise RuntimeError("no existe la orden " + sys.argv[2])
    else:
        viejo = subprocess.run(["git", "show", "origin/main:demo/orders.json"], capture_output=True, text=True, check=True).stdout
        ya = {o["id"] for o in json.loads(viejo)["orders"]}
        nuevas = [o for o in ordenes if o["id"] not in ya]
    cancelan = {o.get("order") for o in nuevas if o["action"] == "cancel"}
    cierran = {o.get("position") for o in nuevas if o["action"] == "close" and o.get("pct", 100) >= 100}
    abren = [o for o in nuevas if o["action"] == "open"]
    if not abren:
        print("Sin aperturas nuevas: nada para controlar.")
        return 0
    por_id = {o["id"]: o for o in ordenes}
    nuevas_ids = {o["id"] for o in abren}
    demo = leer(API + "demo")
    abiertas = [dict(p, sector=por_id.get(p["id"], {}).get("sector")) for p in demo["positions"] + demo.get("pending", [])
                if p["id"] not in cierran and p["id"] not in cancelan and p["id"] not in nuevas_ids]
    mal = False
    for o in abren:
        s, lev, usd = o["symbol"], float(o.get("lev", 1)), float(o["usd"])
        signo = 1 if o["side"] == "long" else -1
        y = s + "-USD" if o.get("asset") == "cripto" and not s.endswith("-USD") else s
        tip, cierre = tipico(y, o["at"][:10])
        t = leer(API + "ticker?hist=0&range=1d&fund=1&s=" + y)
        if o.get("asset") != "cripto":
            cierre = cierre_anterior(t, o["at"][:10])
        precio = (t.get("perp") or {}).get("price") or t["price"]
        espera = o.get("entry") is not None  # orden a un precio: se controla como si entrara ahí
        ahora = precio
        if espera:
            precio = float(o["entry"])
        corrio = (precio / cierre - 1) * 100 * signo if cierre else 0.0
        errores, avisos = [], []
        if not cierre:
            avisos.append("no pude confirmar el cierre de la rueda anterior: no sé cuánto corrió hoy. Miralo con /api/ticker?range=5d.")
        if espera:
            if o.get("trigger") not in ("baja", "sube"):
                errores.append('falta "trigger": "baja" (entra cuando baja hasta el precio) o "sube".')
            elif (o["trigger"] == "baja" and precio >= ahora) or (o["trigger"] == "sube" and precio <= ahora):
                errores.append("el precio de ahora (%.2f) ya cumple la orden: si querés entrar ya, sacá entry, trigger y expires." % ahora)
            try:
                dias = (datetime.fromisoformat(o["expires"]) - datetime.fromisoformat(o["at"])).total_seconds() / 86400
                if not 0 < dias <= 7:
                    errores.append('"expires" tiene que ser de hasta 7 días.')
            except (KeyError, ValueError, TypeError):
                errores.append('falta "expires" (fecha y hora con -03:00, hasta 7 días).')
        if o.get("tipo") not in TIPOS:
            errores.append('falta "tipo": ' + ", ".join(TIPOS) + " (ver demo/ESTRATEGIA.md).")
        # Condición de Agus para dejar el límite de 6% (23/12/2026): que cada operación tenga fundamento sólido.
        urls = {str(f.get("url", "")).split("/")[2] for f in (o.get("sources") or []) if str(f.get("url", "")).startswith("http")}
        if len(urls) < 2:
            errores.append('"sources" tiene que traer al menos dos fuentes de sitios distintos, leídas en esta revisión.')
        por_que = str(o.get("why") or "").lower()
        falta = [n for n, claves in (("Qué vi", ("qué vi",)), ("En contra", ("en contra",)), ("Qué me haría salir", ("qué me haría salir",))) if not any(c in por_que for c in claves)]
        if falta:
            errores.append("al why le falta: " + ", ".join(falta) + ".")
        if usd > demo["equity"] * MAX_PARTE / 100:
            errores.append("US$%.0f pasa el %.0f%% de la cartera." % (usd, MAX_PARTE))
        tope = demo["equity"] * MAX_BALANCE / 100
        if o.get("tipo") == "balance" and usd > tope + 0.5:
            errores.append("las de tipo balance van con hasta 5,5%% de la cartera en margen: US$%.0f como máximo, no US$%.0f." % (tope, usd))

        pausa = o["at"][:10] <= PAUSA_HASTA
        tope = demo["equity"] * MAX_PAUSA / 100
        if pausa and usd > tope + 0.5:
            errores.append("hasta el 15/1/2027 toda apertura va con hasta 11%% de la cartera en margen: US$%.0f como máximo, no US$%.0f. No lo compenses con más apalancamiento." % (tope, usd))
        if pausa and corrio >= YA_CORRIO and not (espera and o.get("trigger") == "baja" and signo == 1) and not (espera and o.get("trigger") == "sube" and signo == -1):
            errores.append("ya corrió %.1f%% hoy a favor: hasta el 15/1/2027 no se entra detrás de un salto del día. Dejá una orden a un precio mejor o buscá otra idea." % corrio)

        corte = MAX_MARGEN / lev
        dist = corte
        if o.get("stop"):
            propio = (precio - o["stop"]) / precio * 100 * signo
            if propio <= 0:
                errores.append("el stop está del lado equivocado del precio actual (%.2f)." % precio)
            dist = min(corte, propio)
        minimo = MIN_VECES * tip
        if 0 < dist < minimo:
            riesgo = usd * lev * dist / 100
            nivel = precio * (1 - signo * minimo / 100)
            maxlev = max(1, min(5, int(MAX_MARGEN / minimo)))
            opciones = ["x%d con US$%.0f" % (l, riesgo / (l * minimo / 100)) for l in range(1, maxlev + 1)]
            errores.append("la salida queda a %.1f%% y %s se mueve %.1f%% en un día común: un vaivén normal la toca. "
                           "Tiene que quedar a %.1f%% o más (stop cerca de %.2f). Para arriesgar los mismos US$%.0f: %s."
                           % (dist, s, tip, minimo, nivel, riesgo, "; ".join(opciones)))
        if o.get("target") and dist > 0:
            gana = (float(o["target"]) - precio) / precio * 100 * signo
            if gana < MIN_RELACION * dist:
                errores.append("el objetivo está a %.1f%% y la salida a %.1f%%: tiene que ser al menos %.1f veces más. Buscá otra entrada (por ejemplo, una orden a un precio mejor) u otra idea."
                               % (gana, dist, MIN_RELACION))
        elif not o.get("target"):
            avisos.append("sin objetivo: decí en el why cuánto esperás ganar contra lo que arriesgás.")
        if not pausa and not espera and corrio >= YA_CORRIO:
            avisos.append("ya corrió %.1f%% hoy a favor de la orden. No está prohibido (varias de las mejores fueron así), "
                          "pero el why tiene que decir qué noticia lo sostiene y por qué puede seguir." % corrio)
        fund = (t.get("perp") or {}).get("fundRatePct")
        if fund is not None and fund * signo > MAX_FUND:
            avisos.append("el financiamiento cobra %.3f%% cada 8 horas en tu contra (cerca de %.1f%% del margen por día). "
                          "Achicá el plazo, bajá el apalancamiento o elegí otro activo." % (fund * signo, fund * signo * 3 * lev))
        if o.get("asset") != "cripto":
            bal = str(o.get("balance") or "").strip()
            if not bal:
                errores.append('falta el campo "balance": la fecha del próximo balance (AAAA-MM-DD), o "no tiene" si es un fondo.')
            elif bal != "no tiene":
                try:
                    faltan = (datetime.strptime(bal, "%Y-%m-%d") - datetime.strptime(o["at"][:10], "%Y-%m-%d")).days
                    if faltan < 0:
                        errores.append('la fecha de "balance" (%s) ya pasó: buscá la próxima.' % bal)
                    elif faltan <= 14:
                        avisos.append("presenta balance en %d días (%s). Decí en el why si salís antes o si esa es la apuesta: "
                                      "un salto en el balance pasa por encima del stop." % (faltan, bal))
                except ValueError:
                    errores.append('"balance" tiene que ser AAAA-MM-DD o "no tiene".')
        if SOLO_PRUEBA and o.get("solo_prueba") is not True:
            errores.append('falta "solo_prueba": true. Agus pidió el 29/12/2026 que no se copie nada nuevo en su cuenta real hasta que él lo diga.')
        if o.get("real") is True:
            if o.get("solo_prueba") is True:
                errores.append('"real" y "solo_prueba" se contradicen: dejá uno solo.')
            if o.get("risk") == "alto" and len(str(o.get("real_porque") or "").strip()) < 60:
                errores.append('es de riesgo alto y va a la cuenta real: falta "real_porque", con qué aprendizaje o dato justifica arriesgar la plata de Agus.')
        if o.get("real") is True and o.get("risk") == "alto":
            if not o.get("stop"):
                errores.append('de riesgo alto y en la cuenta real tiene que llevar stop propio (o sacale "real").')
            if lev > 3:
                errores.append('de riesgo alto y en la cuenta real va con x3 como mucho (o sacale "real").')
            if o.get("tipo") == "balance":
                errores.append('las apuestas a un balance de riesgo alto van solo en prueba: sacale "real".')
        sin = faltan_descartadas(o)
        if sin:
            avisos.append("falta " + " y ".join(sin) + ". Completalo si lo tenés de esta revisión; si no, se puede subir igual, "
                          "pero no inventes precios.")
        sec = sector(o)
        if not sec:
            errores.append('falta el campo "sector" (el que figura en /api/mesa, por ejemplo "bancos y finanzas").')
        else:
            otras = [p for p in abiertas + [x for x in abren if x is not o] if p["side"] == o["side"] and sector(p) == sec]
            if len(otras) >= MAX_SECTOR and not o.get("sector_ok"):
                errores.append('ya hay %d posiciones iguales en "%s" (%s). Elegí otra, o agregá "sector_ok" con el motivo.'
                               % (len(otras), sec, ", ".join(p["symbol"] for p in otras)))
        mal = mal or bool(errores)
        print("%s %s x%g US$%g: %s" % (s, o["side"], lev, usd, "CORREGIR" if errores else "bien"))
        for e in errores:
            print("  - Corregir: " + e)
        for a in avisos:
            print("  - Ojo: " + a)
    # Toda la cartera junta: cuánto se perdería en un día malo. Una apertura que baja ese riesgo (una cobertura) siempre pasa.
    # Dos medidas: la cartera de prueba entera y la parte que se copia en la cuenta real de Agus.
    hoy, valor = max(o["at"][:10] for o in abren), demo["equity"]
    for nombre, limite, vale, mide in (("la cartera de prueba", MAX_DIA_MALO, lambda x: True, expuesto), ("lo que se copia en la cuenta real", MAX_REAL, lambda x: not solo_prueba(x), expuesto_real)):
        base, suma = [mide(p) for p in abiertas if vale(p)], [mide(o) for o in abren if vale(o)]
        if not suma:
            continue
        antes, _ = riesgo_dia(base, valor, hoy)
        despues, peor = riesgo_dia(base + suma, valor, hoy)
        print("Día malo de %s: %.1f%% antes, %.1f%% con estas órdenes (límite %.1f%%; el peor de 60 días: %.1f%%)."
              % (nombre, antes, despues, limite, peor))
        if despues > limite and despues > antes:
            mal = True
            entra = next((k for k in range(95, 0, -5) if riesgo_dia(base + [(s, q * k / 100) for s, q in suma], valor, hoy)[0] <= limite), 0)
            print("  - Corregir: pasa el límite. " + ("Con el %d%% del tamaño entra." % entra if entra else "No entra ni achicándola: bajá antes otra posición.")
                  + (' O marcala con "solo_prueba": true, y no se copia en la cuenta real.' if limite == MAX_REAL else " También podés elegir algo que no caiga junto con lo que ya tenés."))
    return 1 if mal else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:
        print("No pude hacer el control: %s. No subas aperturas nuevas." % e)
        sys.exit(2)
