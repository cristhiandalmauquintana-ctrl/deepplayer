// Recomendaciones por nombre de usuario, dentro de Videos, Shorts y Música.
(() => {
  const nombre = () => Store.get('recs_user', '');
  const zonas = {};
  for (const [tipo, vista, titulo] of [['videos', 'video', 'Recomendados para ti'], ['shorts', 'shorts', 'Shorts para ti'], ['music', 'music', 'Música para ti']]) {
    const msg = el('p', { class: 'msg' });
    const caja = el('div', { class: tipo === 'music' ? 'list' : tipo === 'shorts' ? 'grid shorts-grid' : 'grid' });
    const bloque = el('div', {}, el('div', { class: 'toolbar' }, el('h2', { text: titulo }),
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
    for (const tipo of ['videos', 'shorts']) for (const v of recs[tipo])
      zonas[tipo].caja.append(el('div', { class: tipo === 'shorts' ? 'card short' : 'card', onclick: () => { App.show('videos'); Videos.open(v.id); } },
        el('img', { src: v.thumb, alt: '', loading: 'lazy' }),
        el('div', { class: 'meta' }, el('div', { class: 'title', text: v.title }), el('div', { class: 'sub', text: v.sub }))));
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
    const fondo = el('div', { style: 'position:fixed;inset:0;z-index:9999;display:grid;place-items:center;background:#0f1115;padding:20px' });
    fondo.append(el('form', { style: 'display:grid;gap:12px;width:min(360px,100%);text-align:center', onsubmit: e => {
      e.preventDefault(); Store.set('recs_user', campo.value.trim()); fondo.remove(); pedir(false); } },
      el('h2', { text: '¿Cuál es tu nombre de usuario?' }),
      el('p', { class: 'muted', text: 'Si ya habías puesto uno, escribe ese mismo.' }),
      campo, el('button', { class: 'btn primary', text: 'Entrar' }),
      el('button', { class: 'btn', type: 'button', text: 'Ahora no', onclick: () => fondo.remove() })));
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
