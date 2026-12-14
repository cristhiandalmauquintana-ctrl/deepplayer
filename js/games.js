// Juegos Flash. Ruffle (emulador de Flash) corre en el navegador de cada persona;
// el servidor solo descarga el .swf del Internet Archive una vez y lo entrega desde su cache.
const Games = (() => {
  const $ = id => document.getElementById(id);
  const PAGE = 60;
  let all = [], shown = PAGE, ruffleP = null, player = null, loaded = false, baseCache = null;

  const NO_IMG = new Set(['flash_games']);   // item con varios juegos: su imagen no representa a ninguno
  function miniatura(g) {
    if (g.img !== undefined) return g.img;
    const m = /^https:\/\/archive\.org\/download\/([\w.\-]+)\//.exec(g.swf || '');
    return m && !NO_IMG.has(m[1]) ? 'https://archive.org/services/img/' + m[1] : '';
  }

  const status = t => { $('games-status').textContent = t || ''; };

  // Ruffle tambien sale del servidor propio (que lo baja una vez y lo guarda), no de un CDN.
  function loadRuffle(base) {
    if (window.RufflePlayer && window.RufflePlayer.newest) return Promise.resolve();
    if (!ruffleP) ruffleP = new Promise((ok, no) => {
      window.RufflePlayer = window.RufflePlayer || {};
      window.RufflePlayer.config = Object.assign({}, window.RufflePlayer.config, { publicPath: base + '/api/ruffle/' });
      const s = document.createElement('script');
      s.src = base + '/api/ruffle/ruffle.js';
      s.onload = () => ok();
      s.onerror = () => { ruffleP = null; s.remove(); no(new Error('No se pudo cargar el emulador (Ruffle). Revisa tu conexión.')); };
      document.head.append(s);
    });
    return ruffleP;
  }

  function filtered() {
    const q = $('games-q').value.trim().toLowerCase(), c = $('games-cat').value;
    return all.filter(g => (!c || g.categoria === c) && (!q || (g.nombre + ' ' + (g.categoria || '')).toLowerCase().includes(q)));
  }

  function render() {
    const list = filtered();
    $('games-grid').replaceChildren(...list.slice(0, shown).map(g => {
      const pic = el('div', { class: 'gimg' }, el('span', { class: 'gini', text: g.nombre.charAt(0).toUpperCase() }));
      const orig = miniatura(g), src = orig && baseCache ? baseCache + '/api/img?u=' + encodeURIComponent(orig) : '';
      if (src) { const im = el('img', { src, alt: '', loading: 'lazy' }); im.addEventListener('error', () => im.remove()); pic.append(im); }
      return el('button', { class: 'game-card', type: 'button', onclick: () => open(g) },
        pic,
        el('span', { class: 'gt', text: g.nombre }),
        el('span', { class: 'gc', text: g.categoria || 'Flash' }));
    }));
    $('games-more').hidden = list.length <= shown;
    status(list.length ? list.length + (list.length === 1 ? ' juego' : ' juegos') : (all.length ? 'Ningún juego coincide.' : 'Aún no hay juegos en el catálogo.'));
  }

  async function load() {
    if (loaded) return;
    loaded = true;
    try {
      const r = await fetch('data/juegos.json', { cache: 'no-store' });
      all = (await r.json()).filter(g => g && g.nombre && /^https:\/\//.test(g.swf || ''));
      all.sort((a, b) => a.nombre.localeCompare(b.nombre));
      const cats = [...new Set(all.map(g => g.categoria).filter(Boolean))].sort();
      $('games-cat').replaceChildren(el('option', { value: '', text: 'Todas las categorías' }), ...cats.map(c => el('option', { value: c, text: c })));
    } catch { loaded = false; status('No se pudo leer el catálogo de juegos.'); return; }
    render();
  }

  function stop() {
    if (player) { try { player.remove(); } catch { /* ya no está */ } player = null; }
    $('games-stage').replaceChildren();
    $('games-player').hidden = true;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }

  async function open(g) {
    status('Conectando con el servidor…');
    const base = await Api.base();
    if (!base) return status('No hay conexión con el servidor: los juegos se descargan por él.');
    status('Cargando el emulador…');
    try { await loadRuffle(base); } catch (e) { return status(e.message); }
    stop();
    status('');
    player = window.RufflePlayer.newest().createPlayer();
    player.style.cssText = 'width:100%;height:100%;display:block';
    $('games-stage').append(player);
    $('games-title').textContent = g.nombre;
    $('games-info').textContent = [g.fuente, g.licencia].filter(Boolean).join(' · ') + '  —  La primera vez puede tardar unos segundos mientras el servidor lo descarga.';
    $('games-player').hidden = false;
    $('games-player').scrollIntoView({ behavior: 'smooth', block: 'start' });
    const url = base + '/api/swf?u=' + encodeURIComponent(g.swf);
    try { await (typeof player.load === 'function' ? player : player.ruffle()).load({ url }); }
    catch (e) { status('No se pudo abrir el juego: ' + ((e && e.message) || e)); }
  }

  function init() {
    $('games-q').addEventListener('input', () => { shown = PAGE; render(); });
    $('games-cat').addEventListener('change', () => { shown = PAGE; render(); });
    $('games-more').addEventListener('click', () => { shown += PAGE; render(); });
    $('games-close').addEventListener('click', stop);
    $('games-full').addEventListener('click', () => { const s = $('games-stage'); if (s.requestFullscreen) s.requestFullscreen().catch(() => {}); });
    load();
    Api.base().then(b => { if (b) { baseCache = b; render(); } }).catch(() => {});
  }

  return { init, stop };
})();
