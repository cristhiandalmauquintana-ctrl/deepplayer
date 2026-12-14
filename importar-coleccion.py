#!/usr/bin/env python3
"""Anade a data/juegos.json los juegos de una COLECCION del Internet Archive (los mas descargados primero).

Uso:  python3 importar-coleccion.py COLECCION [Categoria] [cuantos] [min_descargas]
Ej.:  python3 importar-coleccion.py softwarelibrary_flash_showcase Flash 200
Cada juego de esa coleccion es un item con su .swf. Ponlo en la carpeta del repo, junto a server.py.
"""
import json, re, sys, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

MAX = 25 * 1024 * 1024    # el servidor no entrega SWF mas grandes
MALO = re.compile(r"furry|mutilate|dollmaker|happy tree|pico|madness|nick jr|goofy|donald|hoops|mario|pok[eé]mon|pac-?(man|xon)|minecraft|portal|mud and blood|reimu|loituma", re.I)
MIN = 10 * 1024           # descarta archivos diminutos (suelen ser basura o partes de otro juego)


MINDESC = int(sys.argv[4]) if len(sys.argv) > 4 else 0


def pedir(url):
    req = urllib.request.Request(url, headers={"User-Agent": "DeepPlayer"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def juego(doc, cat):
    ident = doc["identifier"]
    if MALO.search(str(doc.get("title") or "")) or int(doc.get("downloads") or 0) < MINDESC:
        return None
    try:
        meta = pedir("https://archive.org/metadata/" + ident)
    except Exception:
        return None
    swfs = [f for f in meta.get("files", []) if str(f.get("name", "")).lower().endswith(".swf") and MIN <= int(f.get("size") or 0) <= MAX]
    if not swfs:
        return None
    f = max(swfs, key=lambda f: int(f.get("size") or 0))
    titulo = doc.get("title") or (meta.get("metadata") or {}).get("title") or Path(f["name"]).stem
    if isinstance(titulo, list):
        titulo = titulo[0]
    return {"nombre": str(titulo).strip()[:80], "categoria": cat,
            "swf": "https://archive.org/download/%s/%s" % (ident, urllib.parse.quote(f["name"], safe="/")),
            "fuente": "Internet Archive: " + ident, "licencia": "Subido por terceros al Archive; derechos de su autor",
            "img": "https://archive.org/services/img/" + ident}


def main():
    if len(sys.argv) < 2 or not re.fullmatch(r"[\w.\-]+", sys.argv[1]):
        sys.exit(__doc__)
    col, cat = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else "Flash")
    cuantos = max(1, min(1000, int(sys.argv[3]))) if len(sys.argv) > 3 else 100
    q = urllib.parse.urlencode([("q", "collection:" + col), ("fl[]", "identifier"), ("fl[]", "title"), ("fl[]", "downloads"), ("rows", cuantos),
                                ("page", 1), ("output", "json"), ("sort[]", "downloads desc")])
    docs = pedir("https://archive.org/advancedsearch.php?" + q).get("response", {}).get("docs", [])
    if not docs:
        sys.exit("La coleccion no existe o esta vacia.")
    print("Revisando %d items (tarda un poco)..." % len(docs))
    with ThreadPoolExecutor(6) as ex:
        nuevos = [j for j in ex.map(lambda d: juego(d, cat), docs) if j]
    dest = Path(__file__).resolve().parent / "data" / "juegos.json"
    data = json.loads(dest.read_text(encoding="utf-8")) if dest.exists() else []
    tiene = {g.get("swf") for g in data}
    anadidos = [j for j in nuevos if j["swf"] not in tiene]
    por_swf = {n["swf"]: n for n in nuevos}
    for g in data:   # los que ya estaban reciben su miniatura
        if g.get("swf") in por_swf and "img" not in g:
            g["img"] = por_swf[g["swf"]]["img"]
    data += anadidos
    data.sort(key=lambda g: g["nombre"].lower())
    dest.parent.mkdir(exist_ok=True)
    dest.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("%d juegos nuevos (de %d items revisados). Total en el catalogo: %d" % (len(anadidos), len(docs), len(data)))


main()
