#!/usr/bin/env python3
"""Anade a data/juegos.json los .swf de un repositorio de GitHub, con la licencia que declare el repo.

Uso:  python3 importar-github.py usuario/repo [Categoria] [rama]
Ej.:  python3 importar-github.py usuario/mis-juegos-flash Arcade
Ponlo en la carpeta del repo, junto a server.py.
"""
import json, re, sys, urllib.parse, urllib.request
from pathlib import Path

MAX = 25 * 1024 * 1024   # el servidor no entrega SWF mas grandes


def pedir(url):
    req = urllib.request.Request(url, headers={"User-Agent": "DeepPlayer", "Accept": "application/vnd.github+json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def main():
    repo = sys.argv[1] if len(sys.argv) > 1 else ""
    if not re.fullmatch(r"[\w.\-]+/[\w.\-]+", repo):
        sys.exit(__doc__)
    cat = sys.argv[2] if len(sys.argv) > 2 else "Flash"
    info = pedir("https://api.github.com/repos/" + repo)
    rama = sys.argv[3] if len(sys.argv) > 3 else info.get("default_branch", "main")
    lic = (info.get("license") or {}).get("spdx_id")
    lic = lic if lic and lic != "NOASSERTION" else None
    if not lic:
        print("OJO: este repo NO declara licencia. Sin permiso expreso de su autor, no deberias publicar sus juegos.")
    tree = pedir("https://api.github.com/repos/%s/git/trees/%s?recursive=1" % (repo, urllib.parse.quote(rama)))
    if tree.get("truncated"):
        print("Aviso: el repo es enorme y GitHub devolvio la lista incompleta.")
    swfs = [t for t in tree.get("tree", []) if t.get("type") == "blob" and t["path"].lower().endswith(".swf") and 0 < int(t.get("size") or 0) <= MAX]
    if not swfs:
        sys.exit("No encontre archivos .swf (de hasta 25 MB) en ese repo.")
    dest = Path(__file__).resolve().parent / "data" / "juegos.json"
    data = json.loads(dest.read_text(encoding="utf-8")) if dest.exists() else []
    tiene = {g.get("swf") for g in data}
    nuevos = 0
    for t in swfs:
        url = "https://raw.githubusercontent.com/%s/%s/%s" % (repo, urllib.parse.quote(rama), urllib.parse.quote(t["path"], safe="/"))
        if url in tiene:
            continue
        nombre = re.sub(r"[_\-]+", " ", Path(t["path"]).stem).strip().title()
        data.append({"nombre": nombre, "categoria": cat, "swf": url, "fuente": "GitHub: " + repo,
                     "licencia": ("Licencia " + lic) if lic else "SIN licencia declarada en el repo", "img": ""})
        nuevos += 1
    data.sort(key=lambda g: g["nombre"].lower())
    dest.parent.mkdir(exist_ok=True)
    dest.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("%d juegos nuevos. Total en el catalogo: %d" % (nuevos, len(data)))


main()
