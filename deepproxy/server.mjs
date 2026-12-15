// DeepProxy: el navegador corre en el cliente; este server solo autentica y hace de túnel Wisp.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { join, extname, normalize } from 'node:path';
import { uvPath } from '@titaniumnetwork-dev/ultraviolet';
import { baremuxPath } from '@mercuryworkshop/bare-mux/node';
import { epoxyPath } from '@mercuryworkshop/epoxy-transport';
import { server as wisp } from '@mercuryworkshop/wisp-js/server';

const PASS = process.env.PROXY_PASS || '';
const MAX = 4, IDLE = 2 * 60_000;
if (PASS.length < 9) { console.error('Falta PROXY_PASS (9 letras) en ~/.deepproxy.env'); process.exit(1); }

// Nunca permitir que alguien llegue a tu red local a través del proxy.
Object.assign(wisp.options, { allow_private_ips: false, allow_loopback_ips: false, allow_udp_streams: false });

const sesiones = new Map();   // token -> {visto, sockets}
let fallos = 0, bloqueadoHasta = 0;
const limpiar = () => { for (const [t, s] of sesiones) if (!s.sockets && Date.now() - s.visto > IDLE) sesiones.delete(t); };
function sesion(req) {
  const t = /(?:^|;\s*)dp=([a-f0-9]+)/.exec(req.headers.cookie || '')?.[1];
  const s = t && sesiones.get(t);
  if (s) s.visto = Date.now();
  return s;
}
const TIPOS = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html; charset=utf-8', '.wasm': 'application/wasm', '.png': 'image/png' };
async function archivo(res, dir, nombre) {
  try {
    const data = await readFile(join(dir, normalize('/' + nombre)));
    res.writeHead(200, { 'Content-Type': TIPOS[extname(nombre)] || 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404); res.end('No encontrado'); }
}
const login = (res, aviso = '', code = 200) => {
  res.writeHead(code, { 'Content-Type': TIPOS['.html'] });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:0;min-height:100vh;display:grid;place-content:center;justify-items:center;gap:12px;color:#e8f6ff;font-family:system-ui;background:radial-gradient(circle at top,#0d3b6e,#030814);animation:a .8s}@keyframes a{from{opacity:0}}img{width:150px;filter:drop-shadow(0 0 18px #35d0ff)}input,button{padding:12px 16px;border-radius:14px;border:1px solid #35d0ff88;background:#7fd4ff1f;color:inherit;font:inherit}button{cursor:pointer}</style>
<img src="/holyopsec.png" alt="HolyOpSec"><h2>DeepProxy</h2><p>${aviso}</p><form method="post" action="/login"><input type="password" name="p" placeholder="Contraseña" required> <button>Entrar</button></form>`);
};

const srv = http.createServer((req, res) => {
  const ruta = req.url.split('?')[0];
  if (ruta === '/login' && req.method === 'POST') {
    let body = '';
    req.on('data', d => { body += d; if (body.length > 200) req.destroy(); });
    req.on('end', () => {
      if (Date.now() < bloqueadoHasta) return login(res, 'Demasiados intentos. Espera un minuto.', 429);
      const p = Buffer.from(new URLSearchParams(body).get('p') || ''), real = Buffer.from(PASS);
      if (p.length !== real.length || !timingSafeEqual(p, real)) {
        if (++fallos >= 5) { bloqueadoHasta = Date.now() + 60_000; fallos = 0; }
        return login(res, 'Contraseña incorrecta.', 401);
      }
      limpiar();
      if (sesiones.size >= MAX) return login(res, 'Ya hay 4 usuarios conectados. Intenta luego.', 429);
      const t = randomBytes(24).toString('hex');
      sesiones.set(t, { visto: Date.now(), sockets: 0 });
      fallos = 0;
      res.writeHead(303, { Location: '/', 'Set-Cookie': `dp=${t}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/` });
      res.end();
    });
    return;
  }
  if (ruta === '/holyopsec.png') return archivo(res, 'public', 'holyopsec.png');
  if (!sesion(req)) return login(res);
  if (ruta === '/salir') {
    for (const [t, s] of sesiones) if (s === sesion(req)) sesiones.delete(t);
    res.writeHead(303, { Location: '/', 'Set-Cookie': 'dp=; Max-Age=0; Secure; SameSite=None; Partitioned; Path=/' });
    return res.end();
  }
  if (ruta === '/ping') { res.writeHead(204); return res.end(); }
  if (ruta === '/') return archivo(res, 'public', 'index.html');
  if (ruta === '/uv/uv.config.js') return archivo(res, 'public', 'uv.config.js');
  for (const [pre, dir] of [['/uv/', uvPath], ['/baremux/', baremuxPath], ['/epoxy/', epoxyPath]])
    if (ruta.startsWith(pre)) return archivo(res, dir, ruta.slice(pre.length));
  res.writeHead(404); res.end('No encontrado');
});

srv.on('upgrade', (req, socket, head) => {
  const s = sesion(req);
  if (!s || !req.url.endsWith('/wisp/')) return socket.destroy();
  s.sockets++;
  socket.on('close', () => { s.sockets--; s.visto = Date.now(); });
  wisp.routeRequest(req, socket, head);
});
srv.listen(Number(process.env.PORT || 8090), '127.0.0.1', () => console.log('DeepProxy listo'));
