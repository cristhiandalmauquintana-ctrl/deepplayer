// Navegación entre secciones, favoritos, perfil y apertura en página completa.

(() => {
  const $ = id => document.getElementById(id);

  function show(view) {
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
    document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    if (view !== 'channel' && location.hash !== '#' + view) history.replaceState(null, '', '#' + view);
    if (view !== 'channel' && (typeof Shorts !== 'undefined' && Shorts)) Shorts.close();
    if (view !== 'games' && typeof Games !== 'undefined') Games.stop();
    if (view === 'channels' && (typeof Channels !== 'undefined' && Channels)) Channels.renderRecent();
    window.scrollTo({ top: 0 });
  }
  window.App = { show };

  function renderFavs() {
    const videos = $('fav-videos'), music = $('fav-music');
    videos.replaceChildren();
    music.replaceChildren();
    const v = Profile.favs('video'), m = Profile.favs('music');

    v.forEach(f => videos.append(el('div', { class: 'card', onclick: () => { show('videos'); Videos.open(f.id); } },
      el('img', { src: f.thumb || '', alt: '', loading: 'lazy' }),
      el('button', { class: 'fav', text: '★', title: 'Quitar', onclick: e => { e.stopPropagation(); Profile.toggleFav(f); } }),
      el('div', { class: 'meta' }, el('div', { class: 'title', text: f.title }), el('div', { class: 'sub', text: f.sub || '' })))));

    m.forEach((f, i) => music.append(el('div', { class: 'row', onclick: () => Music.playList(m, i) },
      el('img', { src: f.thumb || '', alt: '' }),
      el('div', { class: 'info' }, el('div', { text: f.title }), el('div', { class: 'muted', text: f.sub || '' })),
      el('button', { class: 'fav', text: '★', onclick: e => { e.stopPropagation(); Profile.toggleFav(f); } }))));

    if (!v.length) videos.append(el('p', { class: 'msg', text: 'Aún no tienes videos favoritos.' }));
    if (!m.length) music.append(el('p', { class: 'msg', text: 'Aún no tienes música favorita.' }));
  }

  function renderProfile() {
    const sel = $('profile-select');
    sel.replaceChildren();
    Object.keys(Profile.all()).forEach(n => sel.append(el('option', { value: n, text: n })));
    sel.value = Profile.current();
    $('instance-current').textContent = 'Usando: ' + Api.current();
    $('local-input').value = Api.getLocal();
    Api.hasLocal().then(ok => {
      $('local-status').textContent = ok
        ? 'Servidor propio conectado ✓'
        : 'Sin servidor propio: se usan Piped/Invidious (pueden fallar).';
    });
  }

  // Abre DeepPlayer en una pestaña about:blank a pantalla completa (iframe con la URL pública del sitio).
  // Solo funciona en la versión publicada: nunca apunta a localhost ni a una IP.
  function openFull() {
    const h = location.hostname;
    const privateHost = !h || h === 'localhost' || h.endsWith('.local') || h.includes(':') || /^\d{1,3}(\.\d{1,3}){3}$/.test(h);
    if (privateHost) {
      alert('Esta función solo está disponible en la versión publicada (no en localhost ni en una IP).');
      return;
    }
    const w = window.open('about:blank', '_blank');
    if (!w) { alert('Permite las ventanas emergentes para este sitio y vuelve a intentarlo.'); return; }
    const d = w.document;
    d.title = 'DeepPlayer';
    d.body.style.cssText = 'margin:0;background:#0f1115';
    const f = d.createElement('iframe');
    f.src = location.origin + location.pathname;
    f.allow = 'fullscreen; autoplay; picture-in-picture';
    f.allowFullscreen = true;
    f.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;border:0';
    d.body.append(f);
  }

  function refreshAll() { renderFavs(); renderProfile(); }

  function init() {
    document.querySelectorAll('#nav button').forEach(b => b.addEventListener('click', () => show(b.dataset.view)));
    $('open-full').addEventListener('click', openFull);

    $('profile-select').addEventListener('change', e => {
      Profile.switchTo(e.target.value);
      refreshAll();
      document.dispatchEvent(new Event('favschange'));
    });
    $('profile-add').addEventListener('click', () => {
      if (Profile.create($('profile-new').value)) {
        $('profile-new').value = '';
        refreshAll();
        document.dispatchEvent(new Event('favschange'));
      }
    });
    $('profile-export').addEventListener('click', () => {
      const url = URL.createObjectURL(new Blob([Profile.exportJSON()], { type: 'application/json' }));
      const a = el('a', { href: url, download: 'deepplayer-' + Profile.current() + '.json' });
      document.body.append(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    });
    $('profile-import').addEventListener('change', async e => {
      const f = e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try { Profile.importJSON(await f.text()); } catch (err) { alert('No se pudo importar: ' + err.message); }
    });
    $('local-save').addEventListener('click', () => {
      const v = $('local-input').value.trim();
      if (v && !/^https:\/\//.test(v)) { alert('Escribe una URL que empiece con https:// (o déjalo vacío).'); return; }
      Api.setLocal(v);
      renderProfile();
    });
    $('instance-save').addEventListener('click', () => {
      const v = $('instance-input').value.trim();
      if (/^https:\/\//.test(v)) { Api.setInstance(v); renderProfile(); }
      else alert('Escribe una URL que empiece con https://');
    });

    document.addEventListener('favschange', renderFavs);

    Videos.init();
    Music.init();
    Library.init();
    refreshAll();

    Channels.init();
    Shorts.init();
    Games.init();

    const start = location.hash.slice(1);
    if (start.startsWith('c/')) Channels.open(decodeURIComponent(start.slice(2)));   // enlace directo a un canal: #c/@usuario
    else if (document.getElementById('view-' + start)) show(start);
  }

  init();
})();
