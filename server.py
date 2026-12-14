#!/usr/bin/env python3
"""DeepPlayer local: sirve la web y hace de puente hacia YouTube con yt-dlp (usa la IP de tu equipo).

Uso:  python3 server.py   ->   http://localhost:8000
"""
import json, os, re, shutil, subprocess, threading, time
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


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")   # así no hace falta forzar la recarga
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
        self.send_json({"error": "no existe"}, 404)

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


# ---------- DeepNode: un telefono carga las paginas ----------
import queue as _q, secrets as _s
_NODOKEY = Path.home() / "deepnode-key"
_PAIRFILE = Path(__file__).resolve().parent / ".deepnode-pair"   # codigo de emparejamiento: lo crea "python3 server.py codigo"
_pairfail = {"n": 0, "hasta": 0.0}
_nodo = {"visto": 0.0, "cola": _q.Queue(maxsize=20), "esperando": {}}


def nodo_key():
    if not _NODOKEY.exists():
        _NODOKEY.write_text(_s.token_urlsafe(24))
        _NODOKEY.chmod(0o600)
    return _NODOKEY.read_text().strip()


def _pre():
    return "/" + KEY if KEY else ""


# ---------- Paginas de peliculas y series: las descarga y limpia el propio servidor (sin telefono) ----------
import http.client, ipaddress, socket, ssl, zlib

PAGINAS_LOCAL = int(os.environ.get("PAGINAS_LOCAL", "4"))   # paginas que se descargan a la vez
_pag_sem = threading.BoundedSemaphore(PAGINAS_LOCAL)
_BLOQ = tuple("""doubleclick.net googlesyndication.com googleadservices.com adservice.google.com 2mdn.net adnxs.com taboola.com outbrain.com popads.net propellerads.com adsterra.com exoclick.com juicyads.com trafficjunky.net popcash.net clickadu.com hilltopads.net mgid.com revcontent.com criteo.com criteo.net pubmatic.com rubiconproject.com openx.net amazon-adsystem.com adform.net adcash.com onclickads.net adskeeper.com yllix.com ad-maven.com admaven.com richpush.co pushwoosh.com bidvertiser.com zedo.com smartadserver.com casalemedia.com moatads.com scorecardresearch.com""".split())
_UA_PAG = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
_RE_ETIQ = re.compile(r"""<(script|iframe|img|link)\b[^>]*?(?:src|href)\s*=\s*["']?(?:https?:)?//([^/"'\s>?#]+)[^>]*>(?:\s*</\1>)?""", re.I)
_RE_CSP = re.compile(r"""<meta[^>]+http-equiv\s*=\s*["']?(?:content-security-policy|x-frame-options)[^>]*>""", re.I)
_RE_HEAD = re.compile(r"<head[^>]*>", re.I)
_LIM_PAG = 5 * 1024 * 1024
_SCRIPT_NAV = "<script>" + "(function () {\n  function ir(u) { try { parent.postMessage({ deepplayerVisor: u }, '*'); } catch (e) {} }\n  document.addEventListener('click', function (e) {\n    if (e.button) return;\n    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;\n    if (!a) return;\n    var raw = a.getAttribute('href') || '';\n    if (!raw || raw.charAt(0) === '#' || /^(javascript|mailto|tel|data|blob):/i.test(raw)) return;\n    if (!/^https?:/i.test(a.href)) return;\n    e.preventDefault(); e.stopImmediatePropagation(); ir(a.href);\n  }, true);\n  document.addEventListener('submit', function (e) {\n    var f = e.target;\n    if (!f || f.tagName !== 'FORM') return;\n    e.preventDefault(); e.stopImmediatePropagation();\n    var u = new URL(f.getAttribute('action') || '', document.baseURI);\n    if ((f.method || 'get').toLowerCase() === 'get') {\n      new FormData(f).forEach(function (v, k) { if (typeof v === 'string') u.searchParams.set(k, v); });\n    }\n    ir(u.href);\n  }, true);\n})();" + "</script>"   # enlaces y busquedas de la pagina piden la nueva al servidor


def _host_bloqueado(host):
    h = host.lower().split(":")[0]
    return any(h == b or h.endswith("." + b) for b in _BLOQ)


def _destino_publico(host, port):
    """Resuelve el nombre y rechaza todo lo que no sea una IP publica (localhost, red local, 169.254.x, etc.)."""
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    if not infos:
        raise OSError("sin direccion")
    for _f, _t, _p, _c, sa in infos:
        ip = ipaddress.ip_address(sa[0].split("%")[0])
        if not ip.is_global or ip.is_multicast:
            raise OSError("Destino no permitido")
    return infos[0][4]


class _ConnSegura(http.client.HTTPConnection):
    def connect(self):   # se conecta a la IP ya validada, no vuelve a resolver el nombre
        sa = _destino_publico(self.host, self.port)
        self.sock = socket.create_connection((sa[0], sa[1]), self.timeout)


class _ConnSeguraTLS(http.client.HTTPSConnection):
    def connect(self):
        sa = _destino_publico(self.host, self.port)
        raw = socket.create_connection((sa[0], sa[1]), self.timeout)
        self.sock = ssl.create_default_context().wrap_socket(raw, server_hostname=self.host)


def cargar_local(url):
    """Descarga la pagina, le quita anuncios y bloqueos de incrustacion. Devuelve (codigo, html o mensaje)."""
    t0, actual = time.time(), url
    try:
        for _ in range(6):   # redirecciones a mano: cada salto se valida
            u = urllib.parse.urlsplit(actual)
            if u.scheme not in ("http", "https") or not u.hostname or _host_bloqueado(u.hostname):
                return 400, "Direccion no valida o bloqueada"
            conn = (_ConnSeguraTLS if u.scheme == "https" else _ConnSegura)(u.hostname, u.port or (443 if u.scheme == "https" else 80), timeout=10)
            try:
                conn.request("GET", (u.path or "/") + ("?" + u.query if u.query else ""),
                             headers={"User-Agent": _UA_PAG, "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
                                      "Accept-Language": "es,en;q=0.8", "Accept-Encoding": "identity"})
                r = conn.getresponse()
                if r.status in (301, 302, 303, 307, 308) and r.getheader("Location"):
                    actual = urllib.parse.urljoin(actual, r.getheader("Location"))
                    continue
                ct = r.getheader("Content-Type", "")
                if "html" not in ct.lower():
                    return 415, "Solo se sirven paginas HTML"
                buf = bytearray()
                while True:
                    if time.time() - t0 > 25:
                        return 424, "La pagina tardo demasiado"
                    trozo = r.read(16384)
                    if not trozo:
                        break
                    buf += trozo
                    if len(buf) > _LIM_PAG:
                        return 400, "Pagina demasiado grande"
                datos = bytes(buf)
                if (r.getheader("Content-Encoding") or "").lower() in ("gzip", "x-gzip"):
                    datos = zlib.decompressobj(31).decompress(datos, _LIM_PAG)
                m = re.search(r"charset=([\w-]+)", ct, re.I)
                try:
                    html = datos.decode(m.group(1) if m else "utf-8", errors="replace")
                except LookupError:
                    html = datos.decode("utf-8", errors="replace")
                break
            finally:
                conn.close()
        else:
            return 400, "Demasiadas redirecciones"
    except Exception as e:
        return 424, "No se pudo cargar: " + (str(e) or e.__class__.__name__)[:150]
    html = _RE_CSP.sub("", html)
    html = _RE_ETIQ.sub(lambda m: "" if _host_bloqueado(m.group(2)) else m.group(0), html)
    base = '<base href="' + actual.replace('"', "%22") + '">' + _SCRIPT_NAV
    m = _RE_HEAD.search(html)
    html = html[:m.end()] + base + html[m.end():] if m else base + html
    return 200, html


def _pagina_local(self, u):
    if not _pag_sem.acquire(timeout=15):
        return self.send_json({"error": "Hay demasiadas paginas cargandose, intenta otra vez"}, 429)
    try:
        cod, cuerpo = cargar_local(u)
    finally:
        _pag_sem.release()
    print("pagina local:", cod, u[:80], len(cuerpo) if cod == 200 else cuerpo, flush=True)
    if cod != 200:
        return self.send_json({"error": str(cuerpo)[:200]}, cod)
    data = cuerpo.encode("utf-8")
    self.send_response(200)
    self.send_header("Content-Type", "text/html; charset=utf-8")
    self.send_header("Content-Length", str(len(data)))
    self.send_header("Access-Control-Allow-Origin", "*")
    self.end_headers()
    self.wfile.write(data)


def _nodo_get(self):
    p = urllib.parse.urlsplit(self.path)
    if p.path != _pre() + "/api/page":
        return False
    u = urllib.parse.parse_qs(p.query).get("u", [""])[0]
    if not re.match(r"^https?://", u) or len(u) > 2000:
        self.send_json({"error": "direccion no valida"}, 400)
    elif time.time() - _nodo["visto"] > 40:
        _pagina_local(self, u)   # sin telefono: la descarga el propio servidor
    else:
        ident, slot = _s.token_urlsafe(9), {"ev": threading.Event()}
        _nodo["esperando"][ident] = slot
        try:
            _nodo["cola"].put_nowait({"id": ident, "url": u})
            if not slot["ev"].wait(35):
                print("nodo: sin respuesta del telefono en 35 s:", u[:90], flush=True)
                self.send_json({"error": "El telefono tardo demasiado"}, 504)
            elif slot["r"]["status"] != 200:
                self.send_json({"error": str(slot["r"]["body"])[:200]}, 502)
            else:
                data = slot["r"]["body"].encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(data)
        except _q.Full:
            self.send_json({"error": "Hay demasiadas peticiones"}, 429)
        finally:
            _nodo["esperando"].pop(ident, None)
    return True


def _nodo_pair(self, cuerpo):
    """El telefono cambia el codigo de la PC (de un solo uso, 10 min) por la clave del nodo."""
    import hmac
    ahora = time.time()
    if ahora < _pairfail["hasta"]:
        return self.send_json({"error": "demasiados intentos, espera unos minutos"}, 429)
    try:
        dado = str(json.loads(cuerpo).get("code", "")).upper().replace("-", "").replace(" ", "")
        guardado, vence = _PAIRFILE.read_text().split()
        ok = bool(dado) and float(vence) > ahora and hmac.compare_digest(dado.encode(), guardado.encode())
    except Exception:
        ok = False
    if ok:
        try:
            _PAIRFILE.unlink()
        except OSError:
            pass
        _pairfail.update(n=0, hasta=0.0)
        return self.send_json({"nk": nodo_key()})
    _pairfail["n"] += 1
    if _pairfail["n"] >= 5:
        _pairfail.update(n=0, hasta=ahora + 600)
    self.send_json({"error": "codigo incorrecto o vencido"}, 403)


def _nodo_post(self):
    ruta = urllib.parse.urlsplit(self.path).path
    if ruta not in (_pre() + "/node/poll", _pre() + "/node/result", _pre() + "/node/pair"):
        return False
    import hmac
    n = int(self.headers.get("Content-Length", 0))
    cuerpo = self.rfile.read(n) if 0 < n <= 16_000_000 else b""
    if ruta.endswith("/pair"):
        _nodo_pair(self, cuerpo)
    elif not hmac.compare_digest(self.headers.get("X-Node-Key", ""), nodo_key()):
        self.send_json({"error": "no autorizado"}, 403)
    elif ruta.endswith("/poll"):
        _nodo["visto"] = time.time()
        try:
            while True:   # se saltan los pedidos de gente que ya se fue
                job = _nodo["cola"].get(timeout=25)
                if job["id"] in _nodo["esperando"]:
                    break
            print("nodo: pedido enviado al telefono:", job["url"][:90], flush=True)
            self.send_json(job)
        except _q.Empty:
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.end_headers()
        _nodo["visto"] = time.time()
    else:
        try:
            r = json.loads(cuerpo)
            slot = _nodo["esperando"].get(r["id"])
            print("nodo: resultado del telefono:", r["status"], len(str(r["body"])), "bytes", "(nadie esperaba)" if not slot else "", flush=True)
            if slot:
                slot["r"] = {"status": int(r["status"]), "body": str(r["body"])}
                slot["ev"].set()
            self.send_json({"ok": True})
        except Exception:
            self.send_json({"error": "resultado no valido"}, 400)
    return True


_get_original, _post_original = Handler.do_GET, getattr(Handler, "do_POST", None)


def _do_get(self):
    if not _nodo_get(self):
        _get_original(self)


def _do_post(self):
    if _nodo_post(self):
        return
    if _post_original:
        return _post_original(self)
    self.send_error(404)


Handler.do_GET, Handler.do_POST = _do_get, _do_post


if __name__ == "__main__":
    import sys
    if sys.argv[1:2] == ["codigo"]:
        c = "".join(_s.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(8))
        _PAIRFILE.write_text(c + " " + str(time.time() + 600))
        _PAIRFILE.chmod(0o600)
        try:
            st = _PAIRFILE.parent.stat()
            os.chown(_PAIRFILE, st.st_uid, st.st_gid)   # si lo corres como root, que el servicio pueda leerlo
        except OSError:
            pass
        print("Codigo de emparejamiento (vale 10 minutos, un solo uso): %s-%s" % (c[:4], c[4:]))
        raise SystemExit
    print("yt-dlp:", YTDLP, "(OK)" if ytdlp_ok() else "(NO ENCONTRADO)")
    print("Carriles yt-dlp: %d de video + %d de búsqueda/canales" % (SLOTS_HEAVY, SLOTS_LIGHT))
    print("JS runtime:", js_args() or "ninguno (YouTube puede fallar)")
    print("DeepPlayer en http://%s:%d   (Ctrl+C para detener)" % (HOST, PORT))
    Server((HOST, PORT), Handler).serve_forever()
