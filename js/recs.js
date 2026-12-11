// "Para ti": recomendaciones guardadas en el servidor por nombre de usuario.
(() => {
  const nav = document.getElementById('nav');
  const boton = el('button', { 'data-view': 'recs' }, el('span', { text: '✨ Para ti' }));
  boton.dataset.view = 'recs';
  nav.insertBefore(boton, nav.querySelector('[data-view="profile"]'));
  const nombre = el('input', { placeholder: 'Tu nombre de usuario', maxlength: '30' });
  const msg = el('p', { class: 'msg' });
  const cajas = { videos: el('div', { class: 'grid' }), shorts: el('div', { class: 'grid' }), music: el('div', {}) };
  const vista = el('section', { id: 'view-recs', class: 'view' },
    el('p', { class: 'msg', text: 'Si ya habías puesto un nombre de usuario, escribe ese mismo. Quien sepa tu nombre puede ver tus recomendaciones.' }),
    el('div', {}, nombre,
      el('button', { class: 'btn primary', text: 'Entrar', onclick: () => pedir(false) }),
      el('button', { class: 'btn', text: 'Actualizar recomendaciones', onclick: () => pedir(true) })),
    msg, el('h2', { text: 'Videos' }), cajas.videos, el('h2', { text: 'Shorts' }), cajas.shorts, el('h2', { text: 'Música' }), cajas.music);
  document.getElementById('view-profile').before(vista);

  async function enviar(datos) {
    const base = await Api.base();
    if (base === null) throw new Error('El servidor no está disponible ahora.');
    const r = await fetch(base + '/api/user', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(datos) });
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return j;
  }
  function pintar(recs) {
    cajas.videos.replaceChildren(); cajas.shorts.replaceChildren(); cajas.music.replaceChildren();
    for (const tipo of ['videos', 'shorts']) for (const v of recs[tipo])
      cajas[tipo].append(el('div', { class: 'card', onclick: () => { App.show('videos'); Videos.open(v.id); } },
        el('img', { src: v.thumb, alt: '', loading: 'lazy' }),
        el('div', { class: 'meta' }, el('div', { class: 'title', text: v.title }), el('div', { class: 'sub', text: v.sub }))));
    recs.music.forEach((m, i) => cajas.music.append(el('div', { class: 'row', onclick: () => Music.playList(recs.music, i) },
      el('img', { src: m.thumb, alt: '' }),
      el('div', { class: 'info' }, el('div', { text: m.title }), el('div', { class: 'muted', text: m.sub })))));
  }
  let ocupado = false;
  async function pedir(actualizar) {
    const user = nombre.value.trim();
    if (!user || ocupado) return;
    ocupado = true;
    msg.textContent = 'Buscando… puede tardar un minuto.';
    const omitir = Store.get('recs_omitir', []);
    try {
      const j = await enviar({ user, actualizar, historial: Profile.history().filter(h => !omitir.includes(h.id)) });
      Store.set('recs_user', user);
      pintar(j.recs);
      const hay = Object.values(j.recs).some(x => x.length);
      msg.textContent = hay ? '' : 'Escucha o mira algo primero y pulsa Actualizar.';
    } catch (e) { msg.textContent = e.message; }
    ocupado = false;
  }
  nombre.value = Store.get('recs_user', '');
  boton.addEventListener('click', () => { App.show('recs'); pedir(false); });

  document.getElementById('view-profile').append(el('button', { class: 'btn', text: 'Borrar recomendaciones', onclick: async () => {
    const user = Store.get('recs_user', '') || prompt('¿Tu nombre de usuario?');
    if (!user || !confirm('¿Borrar las recomendaciones de ' + user + '?')) return;
    try {
      await enviar({ user, borrar: true });
      Store.set('recs_omitir', Profile.history().map(h => h.id));
      pintar({ videos: [], shorts: [], music: [] });
      alert('Recomendaciones borradas.');
    } catch (e) { alert(e.message); }
  } }));
})();
