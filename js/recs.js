// Recomendaciones por nombre de usuario, dentro de Videos, Shorts y Música.
(() => {
  const nombre = () => Store.get('recs_user', '');
  document.head.append(el('style', { text: `
.rec-top{display:flex;align-items:center;justify-content:space-between;margin:8px 4px 14px}
.rec-top h2{margin:0;font-size:20px}.rec-top h2::before{content:"";display:inline-block;width:4px;height:18px;margin-right:10px;vertical-align:-3px;border-radius:4px;background:var(--grad)}
.rec-top .btn{background:transparent;border-radius:999px;padding:6px 14px;font-size:13px;color:var(--muted)}
.rec-fondo{position:fixed;inset:0;z-index:9999;display:grid;place-items:center;padding:20px;background:radial-gradient(600px circle at 50% 20%,rgba(34,211,238,.16),transparent 70%),#0b0d11}
.rec-caja{display:grid;gap:14px;width:min(380px,100%);padding:34px 30px;text-align:center;background:var(--panel);border:1px solid var(--line);border-radius:24px;box-shadow:0 30px 80px #000a;animation:rec-in .45s cubic-bezier(.2,.8,.2,1)}
.rec-caja img{width:84px;height:84px;object-fit:contain;margin:auto}.rec-caja h2,.rec-caja p{margin:0}
.rec-caja input{text-align:center;padding:13px;border-radius:999px}.rec-caja .btn{justify-content:center;border-radius:999px;padding:12px}
.rec-caja .btn.ghost{border:0;color:var(--muted);padding:4px;font-size:13px}
.rec-top+.msg:empty{display:none}
@keyframes rec-in{from{opacity:0;transform:translateY(18px) scale(.96)}}` }));
  const zonas = {};
  for (const [tipo, vista, titulo] of [['videos', 'video', 'Recomendados para ti'], ['shorts', 'shorts', 'Shorts para ti'], ['music', 'music', 'Música para ti']]) {
    const msg = el('p', { class: 'msg' });
    const caja = el('div', { class: tipo === 'music' ? 'list' : tipo === 'shorts' ? 'grid shorts-grid' : 'grid' });
    const bloque = el('div', {}, el('div', { class: 'rec-top' }, el('h2', { text: titulo }),
      el('button', { class: 'btn', text: 'Actualizar', onclick: () => pedir(true) })), msg, caja);
    bloque.hidden = true;
    const form = document.getElementById(vista + '-form'), q = document.getElementById(vista + '-q');
    form.after(bloque);
    form.addEventListener('submit', () => { if (q.value.trim()) bloque.hidden = true; });
    q.addEventListener('input', () => { if (!q.value && nombre()) bloque.hidden = false; });
    zonas[tipo] = { bloque, caja, msg };
  }
  const texto = t => Object.values(zonas).forEach(z => { z.msg.textContent = t; });

  async function enviar(datos) {
    const base = await Api.base();
    if (base === null) throw new Error('El servidor no está disponible ahora.');
    const r = await fetch(base + '/api/user', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(datos) });
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return j;
  }
  function pintar(recs) {
    Object.values(zonas).forEach(z => z.caja.replaceChildren());
    const cortos = recs.shorts.map(v => ({ url: '/watch?v=' + v.id, title: v.title, uploaderName: v.sub, thumbnail: 'https://i.ytimg.com/vi/' + v.id + '/hqdefault.jpg' }));
    cortos.forEach((c, i) => zonas.shorts.caja.append(el('div', { class: 'scard', onclick: () => Shorts.open(cortos, i) },
      el('img', { src: c.thumbnail, alt: '', loading: 'lazy' }), el('div', { class: 'cap', text: c.title }))));
    for (const v of recs.videos)
      zonas.videos.caja.append(Videos.card({ url: '/watch?v=' + v.id, title: v.title, thumbnail: v.thumb, uploaderName: v.sub }));
    recs.music.forEach((m, i) => zonas.music.caja.append(el('div', { class: 'row', onclick: () => Music.playList(recs.music, i) },
      el('img', { src: m.thumb, alt: '' }),
      el('div', { class: 'info' }, el('div', { text: m.title }), el('div', { class: 'muted', text: m.sub })))));
  }
  let ocupado = false;
  async function pedir(actualizar) {
    if (!nombre() || ocupado) return;
    ocupado = true;
    Object.values(zonas).forEach(z => { z.bloque.hidden = false; });
    texto('Buscando… puede tardar un minuto.');
    const omitir = Store.get('recs_omitir', []);
    try {
      const j = await enviar({ user: nombre(), actualizar, historial: Profile.history().filter(h => !omitir.includes(h.id)) });
      pintar(j.recs);
      texto(Object.values(j.recs).some(x => x.length) ? '' : 'Mira o escucha algo y pulsa Actualizar.');
    } catch (e) { texto(e.message); }
    ocupado = false;
  }

  function preguntar() {
    const campo = el('input', { placeholder: 'Nombre de usuario', maxlength: '30', required: '', pattern: '[A-Za-z0-9_.\\-]{3,30}', title: '3 a 30 letras, números, punto o guion' });
    const fondo = el('div', { class: 'rec-fondo' });
    fondo.append(el('form', { class: 'rec-caja', onsubmit: e => {
      e.preventDefault(); Store.set('recs_user', campo.value.trim()); fondo.remove(); pedir(false); } },
      el('img', { src: 'icon-dip.png', alt: '', onerror: e => e.target.remove() }),
      el('h2', { text: 'Bienvenido a DeepPlayer' }),
      el('p', { class: 'muted', text: 'Pon tu nombre de usuario. Si ya tenías uno, usa el mismo.' }),
      campo, el('button', { class: 'btn primary', text: 'Entrar' }),
      el('button', { class: 'btn ghost', type: 'button', text: 'Ahora no', onclick: () => fondo.remove() })));
    document.body.append(fondo);
    campo.focus();
  }

  document.getElementById('view-profile').append(el('button', { class: 'btn', text: 'Borrar recomendaciones', onclick: async () => {
    if (!nombre()) return preguntar();
    if (!confirm('¿Borrar las recomendaciones de ' + nombre() + '?')) return;
    try {
      await enviar({ user: nombre(), borrar: true });
      Store.set('recs_omitir', Profile.history().map(h => h.id));
      pintar({ videos: [], shorts: [], music: [] });
      texto('Recomendaciones borradas.');
    } catch (e) { alert(e.message); }
  } }));

  if (nombre()) pedir(false); else preguntar();
})();
