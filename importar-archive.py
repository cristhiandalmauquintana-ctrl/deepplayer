#!/usr/bin/env python3
"""Anade a data/juegos.json todos los .swf de un item del Internet Archive.

Uso:  python3 importar-archive.py IDENTIFICADOR [Categoria]
Ej.:  python3 importar-archive.py flash_games Arcade
El identificador es la parte final de la direccion: https://archive.org/details/IDENTIFICADOR
"""
import json, re, sys, urllib.parse, urllib.request
from pathlib import Path

MAX = 25 * 1024 * 1024   # el servidor no entrega SWF mas grandes que esto


def main():
    if len(sys.argv) < 2 or not re.fullmatch(r"[\w.\-]+", sys.argv[1]):
        sys.exit(__doc__)
    ident = sys.argv[1]
    cat = sys.argv[2] if len(sys.argv) > 2 else "Flash"
    req = urllib.request.Request("https://archive.org/metadata/" + ident, headers={"User-Agent": "DeepPlayer"})
    with urllib.request.urlopen(req, timeout=60) as r:
        meta = json.load(r)
    swfs = [f for f in meta.get("files", []) if str(f.get("name", "")).lower().endswith(".swf")]
    if not swfs:
        sys.exit("Ese item no tiene archivos .swf.")
    dest = Path(__file__).resolve().parent / "data" / "juegos.json"
    data = json.loads(dest.read_text(encoding="utf-8")) if dest.exists() else []
    tiene = {g.get("swf") for g in data}
    nuevos = grandes = 0
    for f in swfs:
        if int(f.get("size") or 0) > MAX:
            grandes += 1
            continue
        url = "https://archive.org/download/%s/%s" % (ident, urllib.parse.quote(f["name"], safe="/"))
        if url in tiene:
            continue
        nombre = re.sub(r"[_\-]+", " ", Path(f["name"]).stem).strip().title()
        data.append({"nombre": nombre, "categoria": cat, "swf": url,
                     "fuente": "Internet Archive: " + ident, "licencia": "Gratis para jugar; derechos de su autor"})
        nuevos += 1
    data.sort(key=lambda g: g["nombre"].lower())
    dest.parent.mkdir(exist_ok=True)
    dest.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("%d juegos nuevos (%d omitidos por pesar mas de 25 MB). Total: %d" % (nuevos, grandes, len(data)))


main()
