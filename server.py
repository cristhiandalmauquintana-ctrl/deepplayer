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
KEY = os.environ.get("KEY", "")                      # clave secreta; con clave solo se expone la API
MAX_HEIGHT = int(os.environ.get("MAX_HEIGHT", "480"))  # menos calidad = menos subida de internet
_ytdlp_slots = threading.BoundedSemaphore(2)          # máximo 2 yt-dlp a la vez

_cache = {}
_lock = threading.Lock()


def cached(key, ttl, fn):
    with _lock:
        hit = _cache.get(key)
        if hit and time.time() - hit[0] < ttl:
            return hit[1]
    val = fn()
    with _lock:
        _cache[key] = (time.time(), val)
        if len(_cache) > 300:
            for k in sorted(_cache, key=lambda k: _cache[k][0])[:100]:
                _cache.pop(k, None)
    return val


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


def run_json(args, timeout):
    if not ytdlp_ok():
        raise RuntimeError("yt-dlp no está instalado en " + YTDLP)
    if not _ytdlp_slots.acquire(timeout=60):
        raise RuntimeError("servidor ocupado, intenta otra vez")
    try:
        p = subprocess.run([YTDLP, "--no-warnings", "-J", *args], capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise RuntimeError("yt-dlp tardó demasiado")
    finally:
        _ytdlp_slots.release()
    if p.returncode != 0:
        lines = [l for l in p.stderr.strip().splitlines() if l.strip()]
        raise RuntimeError(lines[-1] if lines else "yt-dlp falló")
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
            "duration": int(e.get("duration") or 0),
        })
    return {"items": items}


def proxied(f):
    ua = (f.get("http_headers") or {}).get("User-Agent", "")
    u = "/api/proxy?u=" + urllib.parse.quote(f["url"], safe="")
    return u + ("&ua=" + urllib.parse.quote(ua, safe="") if ua else "")


def streams(vid):
    j = run_json(["--no-playlist", *js_args(), "https://www.youtube.com/watch?v=" + vid], 90)
    video, audio = [], []
    for f in j.get("formats") or []:
        if not f.get("url") or f.get("protocol") not in ("https", "http"):
            continue
        vc, ac = f.get("vcodec") or "none", f.get("acodec") or "none"
        if vc != "none" and f.get("ext") == "mp4" and (f.get("height") or 0) <= MAX_HEIGHT:
            h = f.get("height")
            video.append({"url": proxied(f), "quality": ("%sp" % h) if h else (f.get("format_note") or "?"),
                          "mimeType": "video/mp4", "videoOnly": ac == "none", "codec": vc})
        elif vc == "none" and ac != "none" and f.get("ext") in ("m4a", "mp4", "webm"):
            audio.append({"url": proxied(f), "mimeType": "audio/webm" if f.get("ext") == "webm" else "audio/mp4",
                          "bitrate": int((f.get("abr") or 0) * 1000)})
    return {"title": j.get("title") or vid, "uploader": j.get("uploader") or j.get("channel") or "",
            "description": j.get("description") or "", "thumbnailUrl": j.get("thumbnail") or "",
            "videoStreams": video, "audioStreams": audio, "relatedStreams": []}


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
            return self.send_json({"ok": True})
        if path == "search":
            q = qs.get("q", [""])[0].strip()
            if not q:
                return self.send_json({"error": "búsqueda vacía"}, 400)
            try:
                n = max(20, min(100, int(qs.get("n", ["20"])[0])))
            except ValueError:
                n = 20
            return self.send_json(cached("s:%d:%s" % (n, q.lower()), 600, lambda: search(q, n)))
        if path.startswith("streams/"):
            vid = path[8:]
            if not ID_RE.match(vid):
                return self.send_json({"error": "id no válido"}, 400)
            return self.send_json(cached("v:" + vid, 1200, lambda: streams(vid)))
        if path == "proxy":
            return self.proxy(qs)
        self.send_json({"error": "no existe"}, 404)

    def proxy(self, qs):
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
            return self.send_json({"error": "YouTube respondió HTTP %d" % e.code}, e.code)
        try:
            self.send_response(resp.status)
            for h in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"):
                if resp.headers.get(h):
                    self.send_header(h, resp.headers[h])
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            while True:
                chunk = resp.read(64 * 1024)
                if not chunk:
                    break
                self.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            resp.close()


if __name__ == "__main__":
    print("yt-dlp:", YTDLP, "(OK)" if ytdlp_ok() else "(NO ENCONTRADO)")
    print("JS runtime:", js_args() or "ninguno (YouTube puede fallar)")
    print("DeepPlayer en http://%s:%d   (Ctrl+C para detener)" % (HOST, PORT))
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
