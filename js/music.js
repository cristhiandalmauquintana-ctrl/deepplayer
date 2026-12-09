// Reproductor de música: busca en YouTube (si hay servidor propio, primero) y Audius; mantiene una cola.

const Music = (() => {
  const $ = id => document.getElementById(id);
  const audio = () => $('audio');
  let queue = [];   // [{ id, title, thumb, sub }]
  let idx = -1;
  let token = 0;    // evita que una carga lenta pise a una más reciente
  let lastResults = [];

  const setStatus = (t, err) => { const s = $('music-status'); s.textContent = t || ''; s.className = 'msg' + (err ? ' err' : ''); };
  const favItem = t => ({ type: 'music', id: t.id, title: t.title, thumb: t.thumb || '', sub: t.sub || '' });

  function row(t, i, list) {
    const fav = el('button', {
      class: 'fav', title: 'Favorito', text: Profile.isFav('music', t.id) ? '★' : '☆',
      onclick: e => { e.stopPropagation(); Profile.toggleFav(favItem(t)); }
    });
    return el('div', { class: 'row' + (queue[idx] && queue[idx].id === t.id ? ' playing' : ''), onclick: () => playList(list, i) },
      el('img', { src: t.thumb || '', alt: '', loading: 'lazy' }),
      el('div', { class: 'info' }, el('div', { text: t.title }), el('div', { class: 'muted', text: t.sub })),
      fav);
  }

  function renderResults() {
    const box = $('music-list');
    box.replaceChildren();
    lastResults.forEach((t, i) => box.append(row(t, i, lastResults)));
  }

  let lastQ = '', lastN = 20, lastSource = '', moreBtn = null;
  function showMore(on) {
    if (!moreBtn) {
      moreBtn = el('button', { class: 'btn', type: 'button', text: 'Cargar más' });
      moreBtn.onclick = () => search(lastQ, lastN + 20);
      $('music-list').after(moreBtn);
    }
    moreBtn.hidden = !on;
  }

  async function search(q, n = 20) {
    if (n === 20) lastQ = q;
    lastN = n;
    setStatus('Buscando…');
    const errors = [];
    let audAdded = 0;
    const aud = ['Audius', async () => { const old = lastSource === 'Audius' && n > 20 ? lastResults : []; const r = await Sources.audiusSearch(q, old.length); audAdded = r.length; return old.concat(r); }];
    const yt = ['YouTube', async () => (await Api.search(q + ' audio', 'videos', n))
      .map(it => ({ id: Api.idFromUrl(it.url), title: it.title, thumb: it.thumbnail, sub: it.uploaderName || '' }))];
    const attempts = (await Api.hasLocal()) ? [yt, aud] : [aud, yt];
    for (const [name, fn] of attempts) {
      try {
        const r = await fn();
        if (r.length) { lastResults = r; renderResults(); setStatus('Fuente: ' + name); lastSource = name; showMore(name === 'YouTube' ? Api.hasMore() : audAdded >= 20 && n < 100); return; }
        errors.push(name + ': sin resultados');
      } catch (e) { errors.push(name + ': ' + e.message); }
    }
    lastResults = [];
    renderResults();
    showMore(false);
    setStatus('No se encontró música. ' + errors.join(' · '), true);
  }

  // Devuelve una lista de URLs de audio para probar en orden.
  async function resolveUrls(t) {
    if (t.id.startsWith('au:')) return [Sources.audiusUrl(t.id)];
    const s = await Api.streams(t.id);
    const isMp4 = x => (x.mimeType || '').startsWith('audio/mp4');
    const audios = (s.audioStreams || []).filter(x => x.url)
      .sort((x, y) => (isMp4(y) - isMp4(x)) || ((y.bitrate || 0) - (x.bitrate || 0)));
    // Último recurso: video con audio incluido (<audio> reproduce solo su sonido).
    const muxed = (s.videoStreams || []).filter(x => !x.videoOnly && x.url);
    const urls = [...audios, ...muxed].map(x => x.url);
    if (!urls.length) throw new Error('Sin audio disponible');
    return urls;
  }

  function updateBar() {
    const t = queue[idx];
    $('player-bar').hidden = !t;
    if (!t) return;
    $('pb-thumb').src = t.thumb || '';
    $('pb-title').textContent = t.title;
    $('pb-artist').textContent = t.sub;
    $('pb-fav').textContent = Profile.isFav('music', t.id) ? '★' : '☆';
    $('pb-play').textContent = audio().paused ? '▶' : '⏸';
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.sub, artwork: t.thumb ? [{ src: t.thumb }] : [] });
    }
  }

  async function playList(list, i) {
    queue = list.slice();
    idx = i;
    await playCurrent();
  }

  async function playCurrent() {
    const my = ++token;
    const t = queue[idx];
    if (!t) return;
    updateBar();
    renderResults();
    let lastErr = null;
    try {
      const urls = await resolveUrls(t);
      for (const url of urls.slice(0, 5)) {
        if (my !== token) return;
        try {
          audio().src = url;
          await audio().play();
          setStatus('');
          Profile.addHistory(favItem(t));
          updateBar();
          return;
        } catch (e) { lastErr = e; }
      }
      throw lastErr || new Error('ninguna fuente funcionó');
    } catch (e) {
      if (my !== token) return;
      setStatus('No se pudo reproducir "' + t.title + '": ' + e.message, true);
      if (queue.length > 1 && idx < queue.length - 1) next();
    }
    updateBar();
  }

  function next() { if (idx < queue.length - 1) { idx++; playCurrent(); } }
  function prev() {
    if (audio().currentTime > 4 || idx === 0) { audio().currentTime = 0; return; }
    idx--; playCurrent();
  }
  function toggle() { const a = audio(); if (a.paused) a.play().catch(() => {}); else a.pause(); }
  function pause() { if (!audio().paused) audio().pause(); }

  function init() {
    const a = audio();
    $('music-form').addEventListener('submit', e => { e.preventDefault(); const q = $('music-q').value.trim(); if (q) search(q); });
    $('pb-play').addEventListener('click', toggle);
    $('pb-next').addEventListener('click', next);
    $('pb-prev').addEventListener('click', prev);
    $('pb-fav').addEventListener('click', () => { if (queue[idx]) Profile.toggleFav(favItem(queue[idx])); });
    $('pb-seek').addEventListener('input', e => { if (a.duration) a.currentTime = a.duration * e.target.value / 100; });
    a.addEventListener('timeupdate', () => { if (a.duration) $('pb-seek').value = a.currentTime / a.duration * 100; });
    a.addEventListener('play', updateBar);
    a.addEventListener('pause', updateBar);
    a.addEventListener('ended', next);
    document.addEventListener('favschange', () => { updateBar(); renderResults(); });
    if ('mediaSession' in navigator) {
      navigator.mediaSession.setActionHandler('nexttrack', next);
      navigator.mediaSession.setActionHandler('previoustrack', prev);
    }
  }

  return { init, playList, pause, item: () => (queue[idx] ? favItem(queue[idx]) : null) };
})();
