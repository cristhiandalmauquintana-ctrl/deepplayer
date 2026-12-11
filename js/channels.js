// Canales de YouTube: buscar un youtuber, ver su página (videos, shorts, directos) sin seguirlo ni iniciar sesión.

const Channels = (() => {
  const $ = id => document.getElementById(id);
  let cur = { id: '', tab: 'videos', n: 24, info: null, items: [], busy: false };
  let tok = 0;

  const initial = n => (n || '?').trim()[0].toUpperCase();
  const handleOf = c => c.handle || '';

  function avatar(c, size) {
    const a = el('span', { class: 'avatar' });
    if (size) a.style.cssText = 'width:' + size + 'px;height:' + size + 'px;font-size:' + Math.round(size * .4) + 'px';
    if (c.avatar) { const im = el('img', { src: c.avatar, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }); im.onerror = () => { im.remove(); a.textContent = initial(c.name); }; a.append(im); }
    else a.textContent = initial(c.name);
    return a;
  }

  function chanCard(c) {
    const meta = [handleOf(c), c.subs ? fmtCount(c.subs) + ' suscriptores' : ''].filter(Boolean).join(' · ');
    return el('div', { class: 'ccard', onclick: () => open(c.id || c.handle, 'videos', c) },
      avatar(c),
      el('div', { class: 'ci' }, el('div', { class: 'cn', text: c.name }), el('div', { class: 'cs', text: meta })));
  }

  // ---------- recientes (solo visitados; no es "seguir") ----------
  const recents = () => Store.get('recent_channels', []);
  function pushRecent(c) {
    if (!c || !c.id) return;
    const list = [{ id: c.id, name: c.name, handle: c.handle || '', avatar: c.avatar || '', subs: c.subs || 0 }, ...recents().filter(x => x.id !== c.id)].slice(0, 12);
    Store.set('recent_channels', list);
  }
  function renderRecent() {
    const box = $('channel-recent'), list = recents();
    box.replaceChildren(...list.map(chanCard));
    $('recent-title').hidden = !list.length;
  }

  // ---------- busqueda de canales ----------
  async function search(q) {
    const st = $('channel-status'), box = $('channel-results');
    st.textContent = ''; st.className = 'msg';
    q = q.trim();
    if (!q) return;
    if (/^@[\w.\-]+$/.test(q) || /^UC[\w-]{22}$/.test(q)) return open(q);   // @usuario o id: directo
    skeleton(box, 6);
    try {
      const items = await Api.searchChannels(q);
      box.replaceChildren(...items.map(chanCard));
      if (!items.length) st.textContent = 'No encontré canales con ese nombre.';
    } catch (e) { box.replaceChildren(); st.textContent = e.message; st.className = 'msg err'; }
  }

  // Canales sugeridos arriba de los resultados de videos.
  async function suggest(q) {
    const box = $('video-channels');
    box.hidden = true; box.replaceChildren();
    if (!q || Api.parseVideoLink(q)) return;
    try {
      const items = (await Api.searchChannels(q)).slice(0, 4);
      if (!items.length) return;
      box.replaceChildren(...items.map(chanCard));
      box.hidden = false;
    } catch { /* no es importante */ }
  }

  // ---------- pagina de un canal ----------
  function head(info) {
    const box = $('ch-head');
    box.replaceChildren();
    const banner = el('div', { class: 'ch-banner' });
    if (info.banner) banner.style.backgroundImage = 'url("' + info.banner.replace(/"/g, '%22') + '")';
    const meta = [info.handle, info.subs ? fmtCount(info.subs) + ' suscriptores' : ''].filter(Boolean).join(' · ');
    box.append(banner,
      el('div', { class: 'ch-info' }, avatar(info, 92), el('div', {}, el('h1', { text: info.name || 'Canal' }), el('div', { class: 'ch-meta', text: meta }))),
      info.desc ? el('div', { class: 'ch-desc', text: info.desc }) : null);
  }

  function grid() {
    const g = $('ch-grid'), shorts = cur.tab === 'shorts';
    g.classList.toggle('shorts-grid', shorts);
    g.replaceChildren();
    const playable = cur.items.filter(it => it.url && it.url.startsWith('/watch'));
    playable.forEach((it, i) => {
      if (!shorts) return g.append(Videos.card(it));
      const id = Api.idFromUrl(it.url);
      g.append(el('div', { class: 'scard', onclick: () => Shorts.open(playable, i) },
        el('img', { src: it.thumbnail, alt: '', loading: 'lazy' }),
        it.views ? el('span', { class: 'views', text: fmtCount(it.views) + ' vistas' }) : null,
        el('div', { class: 'cap', text: it.title })));
    });
    $('ch-more').hidden = !(playable.length && Api.hasMoreChannel());
    if (!playable.length) $('ch-status').textContent = shorts ? 'Este canal no tiene Shorts.' : cur.tab === 'streams' ? 'No hay directos para mostrar.' : 'Sin videos para mostrar.';
  }

  async function load(more) {
    const my = ++tok, st = $('ch-status');
    st.className = 'msg'; st.textContent = '';
    if (!more) { cur.n = 24; cur.items = []; skeleton($('ch-grid'), cur.tab === 'shorts' ? 10 : 8, cur.tab === 'shorts'); $('ch-more').hidden = true; }
    else cur.n += 24;
    try {
      const r = await Api.channel(cur.id, cur.tab, cur.n);
      if (my !== tok) return;
      cur.items = r.items;
      if (!cur.info || !more) { cur.info = r.channel; head(r.channel); pushRecent(r.channel); }
      grid();
    } catch (e) {
      if (my !== tok) return;
      $('ch-grid').replaceChildren(); st.className = 'msg err';
      st.textContent = 'No se pudo abrir el canal: ' + e.message;
    }
  }

  function open(id, tab = 'videos', preview) {
    if (!id) return;
    if ((typeof Shorts !== 'undefined' && Shorts)) Shorts.close();
    cur = { id, tab, n: 24, info: null, items: [] };
    document.querySelectorAll('#ch-tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    $('ch-head').replaceChildren();
    if (preview && preview.name) head(preview);
    App.show('channel');
    history.replaceState(null, '', '#c/' + encodeURIComponent(id));
    window.scrollTo({ top: 0 });
    load(false);
  }

  function init() {
    $('channel-form').addEventListener('submit', e => { e.preventDefault(); search($('channel-q').value); });
    $('ch-back').addEventListener('click', () => { App.show('channels'); renderRecent(); });
    $('ch-more').addEventListener('click', () => load(true));
    $('ch-tabs').addEventListener('click', e => {
      const b = e.target.closest('button[data-tab]');
      if (!b || b.dataset.tab === cur.tab) return;
      cur.tab = b.dataset.tab;
      document.querySelectorAll('#ch-tabs button').forEach(x => x.classList.toggle('active', x === b));
      load(false);
    });
    renderRecent();
  }

  return { init, open, search, suggest, renderRecent };
})();
