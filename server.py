#!/usr/bin/env python3
"""DeepPlayer local: sirve la web y hace de puente hacia YouTube con yt-dlp (usa la IP de tu equipo).

Uso:  python3 server.py   ->   http://localhost:8000
"""
import hashlib, json, os, re, shutil, subprocess, threading, time
import urllib.error, urllib.parse, urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HOST = os.environ.get("HOST", "127.0.0.1")   # solo tu equipo; no cambies esto sin saber lo que haces
PORT = int(os.environ.get("PORT", "8000"))
YTDLP = os.environ.get("YTDLP") or shutil.which("yt-dlp") or str(Path.home() / ".local" / "bin" / "yt-dlp")
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
ID_RE = re.compile(r"^[\w-]{11}$")
CH_RE = re.compile(r"^(UC[\w-]{22}|@[\w.\-]{1,60})$")   # id de canal o @usuario
KEY = os.environ.get("KEY", "")                      # clave secreta; con clave solo se expone la API
MAX_HEIGHT = int(os.environ.get("MAX_HEIGHT", "480"))  # calidad maxima para quien pasa del cupo (menos subida de internet)
# Las primeras PREMIUM_VIEWERS personas activas reciben conexion optima; las demas, calidad reducida y un tope de descarga.
PREMIUM_VIEWERS = int(os.environ.get("PREMIUM_VIEWERS", "3"))
MAX_HEIGHT_PREMIUM = int(os.environ.get("MAX_HEIGHT_PREMIUM", "720"))
REDUCED_KBPS = int(os.environ.get("REDUCED_KBPS", "1500"))   # KB/s por conexion para el resto; 0 = sin tope
VIEWER_TTL = 45   # segundos sin actividad para dejar de contar a una persona
_viewers = {}     # ip -> [primera vez, ultima vez]
_viewers_lock = threading.Lock()


def viewer_ip(h):
    return (h.headers.get("CF-Connecting-IP") or h.client_address[0]).strip()


def viewer_premium(ip):
    """True si esta persona esta entre las primeras PREMIUM_VIEWERS que llevan mas tiempo activas."""
    now = time.time()
    with _viewers_lock:
        for k in [k for k, v in _viewers.items() if now - v[1] > VIEWER_TTL]:
            del _viewers[k]
        v = _viewers.setdefault(ip, [now, now])
        v[1] = now
        return ip in sorted(_viewers, key=lambda k: _viewers[k][0])[:PREMIUM_VIEWERS]


def streams_para(ip, val):
    """Recorta la lista de calidades segun el nivel de esa persona (la copia guardada en cache queda completa)."""
    tope = MAX_HEIGHT_PREMIUM if viewer_premium(ip) else MAX_HEIGHT
    todos = val.get("videoStreams") or []
    ok = [f for f in todos if not f.get("h") or f["h"] <= tope]
    if not ok and todos:
        ok = [min(todos, key=lambda f: f.get("h") or 10**5)]
    out = dict(val)
    out["videoStreams"] = ok
    return out
# Dos carriles para que una búsqueda no espere detrás de una extracción de video (lo más lento).
# Se pueden ajustar en ~/.deepplayer.env (p. ej. SLOTS_HEAVY=4) sin tocar el código.
SLOTS_HEAVY = int(os.environ.get("SLOTS_HEAVY", "3"))  # yt-dlp extrayendo streams de video
SLOTS_LIGHT = int(os.environ.get("SLOTS_LIGHT", "4"))  # yt-dlp con búsquedas y canales
QUEUE_WAIT = int(os.environ.get("QUEUE_WAIT", "75"))   # segundos máximos esperando turno (el navegador se rinde a los 100)
_slots = {"heavy": threading.BoundedSemaphore(SLOTS_HEAVY), "light": threading.BoundedSemaphore(SLOTS_LIGHT)}

_cache = {}        # clave -> (cuando se guardó, valor, cuando caduca)
_inflight = {}     # clave -> petición en curso (para no repetir el mismo trabajo)
_lock = threading.Lock()

STATS = {"hits": 0, "misses": 0, "joined": 0, "stale": 0, "ytdlp_ok": 0, "ytdlp_err": 0, "busy": 0,
         "proxy_open": 0, "proxy_total": 0, "proxy_err": 0, "active_heavy": 0, "active_light": 0,
         "waiting_heavy": 0, "waiting_light": 0, "heavy_secs": 0.0, "heavy_n": 0}
_stats_lock = threading.Lock()
STARTED = time.time()


def bump(key, n=1):
    with _stats_lock:
        STATS[key] += n


def cached(key, ttl, fn, stale=0):
    """Guarda el resultado de fn(). Si varias personas piden lo mismo a la vez, solo una trabaja y las demás esperan ese resultado.
    ttl puede ser un número de segundos o una función que lo calcula a partir del resultado.
    stale: si fn falla, se sirve la copia vieja si caducó hace menos de estos segundos."""
    with _lock:
        hit = _cache.get(key)
        if hit and time.time() < hit[2]:
            STATS["hits"] += 1
            return hit[1]
        job = _inflight.get(key)
        leader = job is None
        if leader:
            job = _inflight[key] = {"ev": threading.Event(), "val": None, "err": None}
    if not leader:
        bump("joined")
        if not job["ev"].wait(timeout=QUEUE_WAIT + 110):
            raise RuntimeError("tardó demasiado")
        if job["err"] is not None:
            raise job["err"]
        return job["val"]
    bump("misses")
    try:
        val = fn()
        life = ttl(val) if callable(ttl) else ttl
        now = time.time()
        with _lock:
            _cache[key] = (now, val, now + life)
            if len(_cache) > 400:
                for k in sorted(_cache, key=lambda k: _cache[k][0])[:100]:
                    _cache.pop(k, None)
        job["val"] = val
        return val
    except Exception as e:
        with _lock:
            old = _cache.get(key)
        if stale and old and time.time() < old[2] + stale:
            bump("stale")
            job["val"] = old[1]
            return old[1]
        job["err"] = e
        raise
    finally:
        with _lock:
            _inflight.pop(key, None)
        job["ev"].set()


def ytdlp_ok():
    return os.path.isfile(YTDLP) and os.access(YTDLP, os.X_OK)


def js_args():
    deno = shutil.which("deno") or str(Path.home() / ".deno" / "bin" / "deno")
    if os.path.isfile(deno):
        return ["--js-runtimes", "deno:" + deno]
    node = shutil.which("node")
    if node:
        return ["--js-runtimes", "node:" + node]
    return []


def run_json(args, timeout, lane="light"):
    if not ytdlp_ok():
        raise RuntimeError("yt-dlp no está instalado en " + YTDLP)
    sem = _slots[lane]
    bump("waiting_" + lane)
    got = sem.acquire(timeout=QUEUE_WAIT)
    bump("waiting_" + lane, -1)
    if not got:
        bump("busy")
        raise RuntimeError("servidor ocupado, intenta otra vez")
    bump("active_" + lane)
    t0 = time.time()
    try:
        p = subprocess.run([YTDLP, "--no-warnings", "--socket-timeout", "15", "-J", *args],
                           capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        bump("ytdlp_err")
        raise RuntimeError("yt-dlp tardó demasiado")
    finally:
        sem.release()
        bump("active_" + lane, -1)
    if lane == "heavy":
        bump("heavy_secs", time.time() - t0)
        bump("heavy_n")
    if p.returncode != 0:
        bump("ytdlp_err")
        lines = [l for l in p.stderr.strip().splitlines() if l.strip()]
        raise RuntimeError(lines[-1] if lines else "yt-dlp falló")
    bump("ytdlp_ok")
    return json.loads(p.stdout)


def search(q, n=20):
    j = run_json(["--flat-playlist", "ytsearch%d:%s" % (n, q)], 60)
    items = []
    for e in j.get("entries") or []:
        vid = e.get("id")
        if not vid or not ID_RE.match(vid):
            continue
        items.append({
            "type": "stream", "url": "/watch?v=" + vid, "title": e.get("title") or vid,
            "thumbnail": "https://i.ytimg.com/vi/%s/mqdefault.jpg" % vid,
            "uploaderName": e.get("channel") or e.get("uploader") or "",
            "channelId": e.get("channel_id") or "",
            "handle": e.get("uploader_id") if str(e.get("uploader_id") or "").startswith("@") else "",
            "duration": int(e.get("duration") or 0),
        })
    return {"items": items}


# ---------- canales ----------
def _thumb(thumbs, tid):
    for t in thumbs or []:
        if t.get("id") == tid and t.get("url"):
            return t["url"]
    return ""


def _avatar(thumbs):
    a = _thumb(thumbs, "avatar_uncropped")
    if a:
        return a
    for t in thumbs or []:
        if t.get("url") and t.get("width") and t.get("height") and t["width"] == t["height"]:
            return t["url"]
    for t in thumbs or []:
        if t.get("url") and "yt3" in t["url"] and "banner" not in str(t.get("id", "")):
            return t["url"]
    return ""


def _entry_item(e, short):
    vid = e.get("id")
    if not vid or not ID_RE.match(vid):
        return None
    return {
        "type": "stream", "url": "/watch?v=" + vid, "title": e.get("title") or vid,
        "thumbnail": "https://i.ytimg.com/vi/%s/%s.jpg" % (vid, "hqdefault" if short else "mqdefault"),
        "uploaderName": e.get("channel") or e.get("uploader") or "",
        "channelId": e.get("channel_id") or "",
        "duration": int(e.get("duration") or 0), "views": int(e.get("view_count") or 0), "short": bool(short),
    }


def parse_channel(j, tab):
    thumbs = j.get("thumbnails") or []
    name = j.get("channel") or j.get("uploader") or re.sub(r"\s+-\s+(Videos|Shorts|Live|Directos|En vivo)$", "", j.get("title") or "")
    info = {
        "id": j.get("channel_id") or j.get("id") or "",
        "name": name,
        "handle": j.get("uploader_id") if str(j.get("uploader_id") or "").startswith("@") else "",
        "avatar": _avatar(thumbs), "banner": _thumb(thumbs, "banner_uncropped"),
        "subs": int(j.get("channel_follower_count") or 0),
        "desc": (j.get("description") or "")[:600],
    }
    items = []
    for e in j.get("entries") or []:
        it = _entry_item(e, tab == "shorts")
        if it:
            if not it["uploaderName"]:
                it["uploaderName"] = name
            if not it["channelId"]:
                it["channelId"] = info["id"]
            items.append(it)
    return {"channel": info, "items": items, "tab": tab}


TABS = {"videos": "videos", "shorts": "shorts", "streams": "streams"}


def channel(cid, tab, n):
    base = "https://www.youtube.com/" + ("channel/" + cid if cid.startswith("UC") else cid)
    j = run_json(["--flat-playlist", "--playlist-end", str(n), base + "/" + TABS[tab]], 80)
    return parse_channel(j, tab)


def parse_channel_search(j):
    out = []
    for e in j.get("entries") or []:
        cid = e.get("channel_id") or e.get("id") or ""
        if not str(cid).startswith("UC"):
            url = str(e.get("url") or "")
            m = re.search(r"/channel/(UC[\w-]{22})", url)
            cid = m.group(1) if m else ""
        if not cid:
            continue
        h = e.get("uploader_id") or ""
        out.append({
            "id": cid, "name": e.get("channel") or e.get("title") or e.get("uploader") or cid,
            "handle": h if str(h).startswith("@") else "",
            "avatar": _avatar(e.get("thumbnails")), "subs": int(e.get("channel_follower_count") or 0),
            "desc": (e.get("description") or "")[:200],
        })
    return {"items": out}


def search_channels(q, n):
    url = "https://www.youtube.com/results?search_query=%s&sp=EgIQAg%%3D%%3D" % urllib.parse.quote(q)
    return parse_channel_search(run_json(["--flat-playlist", "--playlist-end", str(n), url], 60))


def proxied(f):
    ua = (f.get("http_headers") or {}).get("User-Agent", "")
    u = "/api/proxy?u=" + urllib.parse.quote(f["url"], safe="")
    return u + ("&ua=" + urllib.parse.quote(ua, safe="") if ua else "")


def streams(vid):
    j = run_json(["--no-playlist", *js_args(), "https://www.youtube.com/watch?v=" + vid], 90, "heavy")
    video, audio = [], []
    for f in j.get("formats") or []:
        if not f.get("url") or f.get("protocol") not in ("https", "http"):
            continue
        vc, ac = f.get("vcodec") or "none", f.get("acodec") or "none"
        short_side = min(f.get("width") or 10**5, f.get("height") or 10**5)   # los shorts son verticales: 360p = 360x640
        if short_side == 10**5:
            short_side = f.get("height") or 0
        if vc != "none" and f.get("ext") == "mp4" and short_side <= MAX_HEIGHT_PREMIUM:
            h = short_side
            video.append({"h": h, "url": proxied(f), "quality": ("%sp" % h) if h else (f.get("format_note") or "?"),
                          "mimeType": "video/mp4", "videoOnly": ac == "none", "codec": vc})
        elif vc == "none" and ac != "none" and f.get("ext") in ("m4a", "mp4", "webm"):
            audio.append({"url": proxied(f), "mimeType": "audio/webm" if f.get("ext") == "webm" else "audio/mp4",
                          "bitrate": int((f.get("abr") or 0) * 1000)})
    return {"title": j.get("title") or vid, "uploader": j.get("uploader") or j.get("channel") or "",
            "description": j.get("description") or "", "thumbnailUrl": j.get("thumbnail") or "",
            "channelId": j.get("channel_id") or "",
            "handle": j.get("uploader_id") if str(j.get("uploader_id") or "").startswith("@") else "",
            "videoStreams": video, "audioStreams": audio, "relatedStreams": []}


def streams_ttl(val):
    """Los enlaces de googlevideo traen su caducidad (expire=). Se guardan hasta poco antes, máximo 4 h."""
    now = time.time()
    exps = []
    for f in (val.get("videoStreams") or []) + (val.get("audioStreams") or []):
        m = re.search(r"expire(?:=|%3D|/)(\d{9,11})", urllib.parse.unquote(f.get("url", "")))
        if m:
            exps.append(int(m.group(1)))
    if not exps:
        return 1200
    return max(300, min(4 * 3600, min(exps) - now - 900))

# ---------- Juegos Flash: el servidor baja el .swf una vez y lo entrega desde su cache ----------
SWF_DIR = Path(os.environ.get("SWF_DIR") or (Path.home() / ".cache" / "deepplayer-swf"))
SWF_MAX = 25 * 1024 * 1024                                        # un juego no puede pesar mas de esto
SWF_CACHE_MAX = int(os.environ.get("SWF_CACHE_MB", "500")) * 1024 * 1024   # tope del cache en disco; borra los menos usados
_swf_sem = threading.BoundedSemaphore(3)                          # descargas a la vez


_SWF_HOSTS = ("archive.org", "github.com", "raw.githubusercontent.com", "media.githubusercontent.com", "objects.githubusercontent.com")


def _swf_host_ok(host):
    host = (host or "").lower().rstrip(".")
    return any(host == h or host.endswith("." + h) for h in _SWF_HOSTS)


class _SwfRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        p = urllib.parse.urlparse(newurl)
        if p.scheme != "https" or not _swf_host_ok(p.hostname):
            raise urllib.error.URLError("redireccion a un host no permitido")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _swf_prune():
    try:
        fs = sorted(SWF_DIR.glob("*.swf"), key=lambda f: f.stat().st_mtime)
        total = sum(f.stat().st_size for f in fs)
        while fs and total > SWF_CACHE_MAX:
            f = fs.pop(0)
            total -= f.stat().st_size
            f.unlink()
    except OSError:
        pass


def swf_get(url):
    """Ruta del .swf en cache; lo descarga del Internet Archive si todavia no esta. ValueError = pedido no valido."""
    p = urllib.parse.urlparse(url)
    if p.scheme != "https" or not _swf_host_ok(p.hostname) or not p.path.lower().endswith(".swf"):
        raise ValueError("solo se permiten .swf de archive.org o github.com")
    SWF_DIR.mkdir(parents=True, exist_ok=True)
    f = SWF_DIR / (hashlib.sha1(url.encode()).hexdigest() + ".swf")
    if f.exists():
        try:
            f.touch()
        except OSError:
            pass
        return f
    tmp = f.with_name(f.name + ".part%d" % threading.get_ident())
    try:
        opener = urllib.request.build_opener(_SwfRedirect)
        with opener.open(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=30) as r, open(tmp, "wb") as out:
            n = 0
            while True:
                c = r.read(256 * 1024)
                if not c:
                    break
                if n == 0 and c[:3] not in (b"FWS", b"CWS", b"ZWS"):
                    raise ValueError("el archivo no es un SWF")
                n += len(c)
                if n > SWF_MAX:
                    raise ValueError("el juego pesa demasiado (maximo 25 MB)")
                out.write(c)
        os.replace(tmp, f)
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass
    print("juego: guardado %s (%d KB)" % (p.path, f.stat().st_size // 1024), flush=True)
    _swf_prune()
    return f


# ---------- Todo pasa por este servidor: miniaturas y Ruffle tambien se bajan aqui una vez y se guardan ----------
ASSET_DIR = Path(os.environ.get("ASSET_DIR") or (Path.home() / ".cache" / "deepplayer-assets"))
RUFFLE_VER = "0.8.0"
_RUFFLE_RE = re.compile(r"^[\w.\-]{1,120}\.(js|wasm)$")
_IMG_RE = re.compile(r"^https://archive\.org/services/img/[\w.\-]{1,120}$")
_IMG_MAGIC = ((b"\xff\xd8", "image/jpeg"), (b"\x89PNG", "image/png"), (b"GIF8", "image/gif"), (b"RIFF", "image/webp"))
_asset_sem = threading.BoundedSemaphore(3)


def _archive_host(host):
    host = (host or "").lower().rstrip(".")
    return host == "archive.org" or host.endswith(".archive.org")


def _bajar_asset(url, dest, limite, pred, primero=None):
    """Descarga url a dest de forma atomica. pred valida el host (tambien en cada redireccion); primero valida los primeros bytes."""
    if dest.exists():
        try:
            dest.touch()
        except OSError:
            pass
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(dest.name + ".part%d" % threading.get_ident())

    class _R(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            p = urllib.parse.urlparse(newurl)
            if p.scheme != "https" or not pred(p.hostname):
                raise urllib.error.URLError("redireccion a un host no permitido")
            return super().redirect_request(req, fp, code, msg, headers, newurl)
    try:
        with urllib.request.build_opener(_R).open(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=30) as r, open(tmp, "wb") as out:
            n = 0
            while True:
                c = r.read(256 * 1024)
                if not c:
                    break
                if n == 0 and primero and not primero(c):
                    raise ValueError("contenido no valido")
                n += len(c)
                if n > limite:
                    raise ValueError("archivo demasiado grande")
                out.write(c)
        os.replace(tmp, dest)
    finally:
        try:
            tmp.unlink()
        except OSError:
            pass
    return dest


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def end_headers(self):
        self.send_header("Cache-Control", getattr(self, "_cc", "no-store"))   # así no hace falta forzar la recarga
        super().end_headers()

    def log_message(self, fmt, *args):
        if not KEY and "/api/proxy" not in getattr(self, "path", ""):
            super().log_message(fmt, *args)

    def send_json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Range")
        self.end_headers()

    def do_HEAD(self):
        if KEY:
            return self.send_error(404)
        super().do_HEAD()

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if KEY:
            prefix = "/" + KEY + "/api/"
            if u.path == "/" + KEY:
                self.send_response(301)
                self.send_header("Location", "/" + KEY + "/")
                return self.end_headers()
            resto = u.path[len(KEY) + 1:]
            # La web se sirve con la clave; solo estos archivos (nunca .git, scripts ni server.py).
            if u.path.startswith("/" + KEY + "/") and re.match(r"^/(|index\.html|(css|js|data)/[\w-]+\.(css|js|json)|[\w-]+\.png)$", resto):
                self.path = resto
                return super().do_GET()
            if not u.path.startswith(prefix):
                return self.send_error(404)
            u = u._replace(path=u.path[len(KEY) + 1:])
        if not u.path.startswith("/api/"):
            return super().do_GET()
        try:
            self.api(u)
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            try:
                self.send_json({"error": str(e)}, 500)
            except Exception:
                pass

    def api(self, u):
        path, qs = u.path[5:], urllib.parse.parse_qs(u.query)
        if path == "ping":
            if not ytdlp_ok():
                return self.send_json({"error": "yt-dlp no instalado"}, 503)
            return self.send_json({"ok": True, "busy": STATS["active_heavy"] + STATS["active_light"]})
        if path == "stats":
            with _stats_lock:
                st = dict(STATS)
            n = st.pop("heavy_n") or 0
            secs = st.pop("heavy_secs")
            st["avg_stream_secs"] = round(secs / n, 1) if n else None
            st["uptime_min"] = int((time.time() - STARTED) / 60)
            st["cache_items"] = len(_cache)
            st["config"] = {"SLOTS_HEAVY": SLOTS_HEAVY, "SLOTS_LIGHT": SLOTS_LIGHT, "QUEUE_WAIT": QUEUE_WAIT, "MAX_HEIGHT": MAX_HEIGHT,
                            "PREMIUM_VIEWERS": PREMIUM_VIEWERS, "MAX_HEIGHT_PREMIUM": MAX_HEIGHT_PREMIUM, "REDUCED_KBPS": REDUCED_KBPS}
            st["viewers_activos"] = len(_viewers)
            return self.send_json(st)
        if path == "search":
            q = qs.get("q", [""])[0].strip()
            if not q:
                return self.send_json({"error": "búsqueda vacía"}, 400)
            try:
                n = max(20, min(100, int(qs.get("n", ["20"])[0])))
            except ValueError:
                n = 20
            return self.send_json(cached("s:%d:%s" % (n, q.lower()), 1800, lambda: search(q, n), stale=7200))
        if path == "channel":
            cid = qs.get("id", [""])[0].strip()
            tab = qs.get("tab", ["videos"])[0]
            if not CH_RE.match(cid) or tab not in TABS:
                return self.send_json({"error": "canal no válido"}, 400)
            try:
                n = max(12, min(90, int(qs.get("n", ["24"])[0])))
            except ValueError:
                n = 24
            return self.send_json(cached("c:%s:%s:%d" % (cid, tab, n), 1800, lambda: channel(cid, tab, n), stale=7200))
        if path == "channels":
            q = qs.get("q", [""])[0].strip()
            if not q:
                return self.send_json({"error": "búsqueda vacía"}, 400)
            return self.send_json(cached("cs:" + q.lower(), 3600, lambda: search_channels(q, 12), stale=7200))
        if path.startswith("streams/"):
            vid = path[8:]
            if not ID_RE.match(vid):
                return self.send_json({"error": "id no válido"}, 400)
            return self.send_json(streams_para(viewer_ip(self), cached("v:" + vid, streams_ttl, lambda: streams(vid))))
        if path == "proxy":
            return self.proxy(qs)
        if path == "swf":
            return self.swf(qs)
        if path == "img":
            return self.img(qs)
        if path.startswith("ruffle/"):
            return self.ruffle(path[7:])
        self.send_json({"error": "no existe"}, 404)

    def swf(self, qs):
        url = qs.get("u", [""])[0]
        if not _swf_sem.acquire(timeout=20):
            return self.send_json({"error": "servidor ocupado, intenta de nuevo"}, 429)
        try:
            f = swf_get(url)
        except ValueError as e:
            return self.send_json({"error": str(e)}, 403)
        except (urllib.error.URLError, OSError) as e:
            return self.send_json({"error": "no se pudo bajar el juego: %s" % e}, 424)
        finally:
            _swf_sem.release()
        self._cc = "public, max-age=86400"
        self.send_response(200)
        self.send_header("Content-Type", "application/x-shockwave-flash")
        self.send_header("Content-Length", str(f.stat().st_size))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        with open(f, "rb") as fh:
            shutil.copyfileobj(fh, self.wfile)

    def _servir(self, f, tipo):
        self._cc = "public, max-age=86400"
        self.send_response(200)
        self.send_header("Content-Type", tipo)
        self.send_header("Content-Length", str(f.stat().st_size))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        with open(f, "rb") as fh:
            shutil.copyfileobj(fh, self.wfile)

    def _asset(self, url, dest, limite, pred, primero, tipo):
        if not _asset_sem.acquire(timeout=20):
            return self.send_json({"error": "servidor ocupado, intenta de nuevo"}, 429)
        try:
            f = _bajar_asset(url, dest, limite, pred, primero)
        except ValueError as e:
            return self.send_json({"error": str(e)}, 403)
        except (urllib.error.URLError, OSError) as e:
            return self.send_json({"error": "no se pudo bajar: %s" % e}, 424)
        finally:
            _asset_sem.release()
        self._servir(f, tipo(f) if callable(tipo) else tipo)

    def img(self, qs):
        url = qs.get("u", [""])[0]
        if not _IMG_RE.match(url):
            return self.send_json({"error": "imagen no permitida"}, 403)

        def tipo(f):
            with open(f, "rb") as fh:
                h = fh.read(4)
            return next((t for m, t in _IMG_MAGIC if h.startswith(m)), "application/octet-stream")
        self._asset(url, ASSET_DIR / "img" / (hashlib.sha1(url.encode()).hexdigest() + ".bin"), 2 * 1024 * 1024, _archive_host,
                    lambda c: any(c.startswith(m) for m, _ in _IMG_MAGIC), tipo)

    def ruffle(self, nombre):
        if not _RUFFLE_RE.match(nombre):
            return self.send_json({"error": "archivo no permitido"}, 403)
        url = "https://unpkg.com/@ruffle-rs/ruffle@%s/%s" % (RUFFLE_VER, nombre)
        self._asset(url, ASSET_DIR / ("ruffle-" + RUFFLE_VER) / nombre, 60 * 1024 * 1024, lambda h: (h or "").lower() == "unpkg.com", None,
                    "application/wasm" if nombre.endswith(".wasm") else "text/javascript; charset=utf-8")

    def proxy(self, qs):
        bump("proxy_open")
        bump("proxy_total")
        try:
            return self._proxy(qs)
        finally:
            bump("proxy_open", -1)

    def _proxy(self, qs):
        url = qs.get("u", [""])[0]
        host = urllib.parse.urlparse(url).hostname or ""
        if not url.startswith("https://") or not (host == "googlevideo.com" or host.endswith(".googlevideo.com")):
            return self.send_json({"error": "host no permitido"}, 403)
        headers = {"User-Agent": qs.get("ua", [""])[0] or UA}
        if self.headers.get("Range"):
            headers["Range"] = self.headers["Range"]
        try:
            resp = urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=30)
        except urllib.error.HTTPError as e:
            bump("proxy_err")
            return self.send_json({"error": "YouTube respondió HTTP %d" % e.code}, e.code)
        except (urllib.error.URLError, OSError) as e:
            bump("proxy_err")
            return self.send_json({"error": "no se pudo conectar con YouTube: %s" % e}, 502)
        lento = REDUCED_KBPS > 0 and not viewer_premium(viewer_ip(self))
        try:
            self.send_response(resp.status)
            for h in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"):
                if resp.headers.get(h):
                    self.send_header(h, resp.headers[h])
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            t0, enviado = time.time(), 0
            while True:
                chunk = resp.read(256 * 1024)
                if not chunk:
                    break
                self.wfile.write(chunk)
                if lento:   # el resto de gente baja mas despacio para no ahogar a los primeros
                    enviado += len(chunk)
                    espera = enviado / (REDUCED_KBPS * 1024) - (time.time() - t0)
                    if espera > 0:
                        time.sleep(espera)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            resp.close()


class Server(ThreadingHTTPServer):
    request_queue_size = 128   # por defecto son 5: con varias personas y muchas conexiones cortas se perdían
    daemon_threads = True


if __name__ == "__main__":
    print("yt-dlp:", YTDLP, "(OK)" if ytdlp_ok() else "(NO ENCONTRADO)")
    print("Carriles yt-dlp: %d de video + %d de búsqueda/canales" % (SLOTS_HEAVY, SLOTS_LIGHT))
    print("JS runtime:", js_args() or "ninguno (YouTube puede fallar)")
    print("DeepPlayer en http://%s:%d   (Ctrl+C para detener)" % (HOST, PORT))
    Server((HOST, PORT), Handler).serve_forever()
