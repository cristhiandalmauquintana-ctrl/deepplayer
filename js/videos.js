// Buscador y reproductor de videos usando streams directos de Piped (sin el reproductor de YouTube, sin anuncios).
// Si un stream no arranca, prueba otras calidades/códecs y luego otra instancia, y muestra el motivo en pantalla.

const Videos = (() => {
  const $ = id => document.getElementById(id);
  const video = () => $('video');
  const audio = () => $('video-audio');

  let current = null;       // { id, title, thumb, sub }
  let streams = null;
  let qualities = [];       // [{ label, h, url, needsAudio, avc, codec }]
  let tried = new Set();    // índices de calidad ya probados con este juego de streams
  let qi = -1;              // calidad en uso
  let usedBases = [];       // instancias cuyos streams ya fallaron
  let retries = 0;
  let stall = null;

  const setStatus = (t, err) => { const s = $('video-status'); s.textContent = t || ''; s.className = 'msg' + (err ? ' err' : ''); };
  const labelOf = i => qualities[i] ? qualities[i].label + (qualities[i].needsAudio ? ' HD' : '') + (qualities[i].avc ? '' : ' ' + (qualities[i].codec || '?').slice(0, 4)) : '?';

  function favItem(v) { return { type: 'video', id: v.id, title: v.title, thumb: v.thumb || '', sub: v.sub || '' }; }

  function card(it) {
    const id = Api.idFromUrl(it.url);
    const v = { id, title: it.title, thumb: it.thumbnail, sub: it.uploaderName || '', channelId: it.channelId || '' };
    const fav = el('button', {
      class: 'fav', title: 'Favorito', text: Profile.isFav('video', id) ? '★' : '☆',
      onclick: e => { e.stopPropagation(); Profile.toggleFav(favItem(v)); }
    });
    const chanKey = it.channelId || it.handle || '';
    const sub = el('div', { class: 'sub' });
    if (it.uploaderName && chanKey) sub.append(el('button', { class: 'chan', text: it.uploaderName, title: 'Ver canal', onclick: e => { e.stopPropagation(); Channels.open(chanKey); } }));
    else sub.append(it.uploaderName || '');
    if (it.views) sub.append(' · ' + fmtCount(it.views) + ' vistas');
    return el('div', { class: 'card', onclick: () => open(id, v) },
      el('div', { class: 'thumb' },
        el('img', { src: it.thumbnail, alt: '', loading: 'lazy' }),
        it.duration > 0 ? el('span', { class: 'dur', text: fmtDur(it.duration) }) : null,
        it.duration > 0 && it.duration <= 61 ? el('span', { class: 'badge', text: 'SHORT' }) : null),
      fav,
      el('div', { class: 'meta' }, el('div', { class: 'title', text: it.title }), sub));
  }

  function renderGrid(items) {
    const g = $('video-grid');
    g.replaceChildren();
    items.forEach(it => { if (it.url && it.url.startsWith('/watch')) g.append(card(it)); });
  }

  let lastQ = '', lastN = 20, moreBtn = null;
  async function search(q, n = 20) {
    const id = Api.parseVideoLink(q);
    if (id) return open(id);
    if (n === 20) { lastQ = q; }
    lastN = n;
    setStatus('');
    if (n === 20) { skeleton($('video-grid'), 8); Channels.suggest(q); }
    try {
      const items = await Api.search(q, 'videos', n);
      renderGrid(items);
      setStatus('');
      if (!moreBtn) {
        moreBtn = el('button', { class: 'btn', type: 'button', text: 'Cargar más' });
        moreBtn.onclick = () => search(lastQ, lastN + 20);
        $('video-grid').after(moreBtn);
      }
      moreBtn.hidden = !Api.hasMore();
    } catch (e) { setStatus(e.message, true); }
  }

  // Mantiene el audio separado sincronizado con el video (las calidades altas vienen sin audio).
  function bindAudio(on) {
    const v = video(), a = audio();
    const sync = () => { if (Math.abs(a.currentTime - v.currentTime) > 0.3) a.currentTime = v.currentTime; };
    if (!on) {
      ['play', 'pause', 'seeking', 'waiting', 'playing', 'ratechange', 'volumechange', 'timeupdate'].forEach(n => v['on' + n] = null);
      a.pause(); a.removeAttribute('src'); a.load();
      return;
    }
    v.onplay = () => a.play().catch(() => {});
    v.onpause = () => a.pause();
    v.onwaiting = () => a.pause();
    v.onplaying = () => { sync(); a.play().catch(() => {}); };
    v.onseeking = () => { a.currentTime = v.currentTime; };
    v.onratechange = () => { a.playbackRate = v.playbackRate; };
    v.onvolumechange = () => { a.volume = v.volume; a.muted = v.muted; };
    v.ontimeupdate = sync;
  }

  // Orden de preferencia: con audio incluido > códec H.264 (lo decodifica cualquier Chromebook) > hasta 1080p > más resolución.
  function buildQualities(s) {
    const heightOf = x => parseInt(x.quality, 10) || 0;
    const seen = new Set();
    const list = [];
    for (const x of s.videoStreams || []) {
      if (!x.url || !x.mimeType || !x.mimeType.startsWith('video/mp4')) continue;
      const q = { label: x.quality || '?', h: heightOf(x), url: x.url, needsAudio: !!x.videoOnly, codec: x.codec || '', avc: (x.codec || '').startsWith('avc1') };
      const key = q.label + '|' + q.needsAudio + '|' + q.avc;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(q);
    }
    const score = q => (q.needsAudio ? 0 : 1e6) + (q.avc ? 1e5 : 0) + (q.h <= 1080 ? 1e4 : 0) + q.h;
    return list.sort((a, b) => score(b) - score(a));
  }

  function pickAudio(s) {
    const a = (s.audioStreams || []).filter(x => x.url && x.mimeType && x.mimeType.startsWith('audio/mp4'));
    const pool = a.length ? a : (s.audioStreams || []).filter(x => x.url);
    return pool.sort((x, y) => (y.bitrate || 0) - (x.bitrate || 0))[0];
  }

  function tryQuality(i, keepTime) {
    const q = qualities[i];
    if (!q) return;
    qi = i;
    tried.add(i);
    const v = video(), a = audio();
    const t = keepTime ? v.currentTime : 0;
    const wasPlaying = keepTime ? !v.paused : true;
    bindAudio(false);
    if (q.needsAudio) {
      const au = pickAudio(streams);
      if (au) { bindAudio(true); a.src = au.url; a.volume = v.volume; }
    }
    clearTimeout(stall);
    v.src = q.url;
    v.onloadedmetadata = () => {
      if (t) v.currentTime = t;
      if (wasPlaying) v.play().catch(() => {});
      v.onloadedmetadata = null;
    };
    v.load();
    // Si en 12 s no hay datos, se considera fallo y se pasa a la siguiente opción.
    stall = setTimeout(() => { if (video().readyState < 2) onFail('sin respuesta (tiempo agotado)'); }, 12000);
  }

  function onFail(reason) {
    clearTimeout(stall);
    console.warn('[DeepPlayer] falla de reproducción', reason, qualities[qi], streams && streams.__base);
    const next = qualities.findIndex((q, i) => !tried.has(i));
    if (next >= 0) {
      setStatus('Falló ' + labelOf(qi) + ' (' + reason + '). Probando ' + labelOf(next) + '…');
      $('video-quality').value = next;
      tryQuality(next, true);
    } else {
      retryOtherInstance(reason);
    }
  }

  async function retryOtherInstance(reason) {
    if (!current || retries >= 3) {
      setStatus('No se pudo reproducir este video con ninguna instancia (' + reason + '). Prueba otro video o fija otra instancia en Perfil.', true);
      return;
    }
    retries++;
    if (streams && streams.__base) usedBases.push(streams.__base);
    setStatus('Los streams de esa instancia no funcionan; probando otra…');
    try {
      applyStreams(await Api.streams(current.id, usedBases));
    } catch (e) {
      setStatus('No se pudo reproducir: ' + e.message, true);
    }
  }

  function applyStreams(s) {
    streams = s;
    current = { id: current.id, title: s.title, thumb: s.thumbnailUrl || current.thumb || '', sub: s.uploader || '' };
    $('video-title').textContent = s.title;
    const chanKey = s.channelId || s.handle || '';
    const box = $('video-channel');
    box.replaceChildren();
    if (s.uploader) box.append(chanKey
      ? el('button', { class: 'chan-link', title: 'Ver canal', onclick: () => Channels.open(chanKey) }, el('span', { class: 'avatar', style: 'width:34px;height:34px;font-size:15px', text: s.uploader[0].toUpperCase() }), s.uploader)
      : el('span', { text: s.uploader }));
    if (s.__base) box.append(el('span', { class: 'muted', text: '· ' + s.__base.replace('https://', '') }));
    $('video-desc').textContent = new DOMParser().parseFromString(s.description || '', 'text/html').body.textContent;
    refreshFav();
    Profile.addHistory(favItem(current));

    qualities = buildQualities(s);
    tried = new Set();
    const sel = $('video-quality');
    sel.replaceChildren();
    console.log('[DeepPlayer] streams', s.__base, qualities.map(labelOf));
    if (!qualities.length) { onFail('el video no trae streams MP4 reproducibles'); return; }
    qualities.forEach((q, i) => sel.append(el('option', { value: i, text: labelOf(i) })));
    sel.value = 0;
    setStatus('');
    tryQuality(0, false);
    renderGrid(s.relatedStreams || []);
  }

  async function open(id, meta) {
    current = { id, title: (meta && meta.title) || '', thumb: (meta && meta.thumb) || '', sub: '' };
    usedBases = [];
    retries = 0;
    $('video-player').hidden = false;
    $('video-title').textContent = current.title || 'Cargando…';
    $('video-channel').replaceChildren();
    $('video-desc').textContent = '';
    setStatus('Cargando video…');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    Music.pause();
    try {
      applyStreams(await Api.streams(id));
    } catch (e) { setStatus(e.message, true); }
  }

  function refreshFav() {
    $('video-fav').textContent = current && Profile.isFav('video', current.id) ? '★ Quitar favorito' : '☆ Favorito';
  }

  function init() {
    const v = video(), a = audio();
    $('video-form').addEventListener('submit', e => { e.preventDefault(); const q = $('video-q').value.trim(); if (q) search(q); });
    $('video-quality').addEventListener('change', e => tryQuality(+e.target.value, true));
    $('video-fav').addEventListener('click', () => { if (current) Profile.toggleFav(favItem(current)); });
    document.addEventListener('favschange', refreshFav);
    v.addEventListener('play', () => Music.pause());
    v.addEventListener('loadeddata', () => { clearTimeout(stall); setStatus(''); });
    v.addEventListener('error', () => {
      if (!v.getAttribute('src')) return;
      const names = { 1: 'cancelado', 2: 'error de red', 3: 'error al decodificar', 4: 'formato o URL no válidos' };
      onFail(names[v.error && v.error.code] || 'error desconocido');
    });
    a.addEventListener('error', () => { if (a.getAttribute('src')) onFail('falló el audio'); });
  }

  return { init, open: (id, meta) => open(id, meta), card, item: () => (current ? favItem(current) : null) };
})();
