// Visor de Shorts: pantalla vertical, siguiente/anterior con teclas, rueda o deslizando.

const Shorts = (() => {
  const $ = id => document.getElementById(id);
  let list = [], idx = 0, token = 0, muted = false, wired = false;

  const v = () => $('sv-video'), a = () => $('sv-audio');

  // ---------- buscar shorts (pestaña "Shorts") ----------
  async function search(q) {
    const st = $('shorts-status'), g = $('shorts-grid');
    st.textContent = ''; st.className = 'msg';
    skeleton(g, 10, true);
    try {
      const raw = await Api.search(q + ' #shorts', 'videos', 60);
      const items = raw.filter(it => it.url && it.url.startsWith('/watch') && (!it.duration || it.duration <= 75));
      g.replaceChildren();
      items.forEach((it, i) => g.append(el('div', { class: 'scard', onclick: () => open(items, i) },
        el('img', { src: it.thumbnail, alt: '', loading: 'lazy' }),
        el('div', { class: 'cap', text: it.title }))));
      if (!items.length) st.textContent = 'No encontré Shorts con esa búsqueda. Prueba desde la página de un canal.';
    } catch (e) { g.replaceChildren(); st.textContent = e.message; st.className = 'msg err'; }
  }

  // ---------- reproduccion ----------
  function pick(s) {
    const mp4 = (s.videoStreams || []).filter(x => x.url && x.mimeType && x.mimeType.startsWith('video/mp4'));
    const hv = x => parseInt(x.quality, 10) || 0;
    const combined = mp4.filter(x => !x.videoOnly).sort((p, q) => hv(q) - hv(p));
    if (combined.length) return { video: combined[0].url };
    const only = mp4.filter(x => x.videoOnly && /^avc1/.test(x.codec || '')).sort((p, q) => hv(q) - hv(p))[0] || mp4[0];
    const au = (s.audioStreams || []).filter(x => x.url).sort((p, q) => (q.bitrate || 0) - (p.bitrate || 0))[0];
    return only ? { video: only.url, audio: au && au.url } : null;
  }

  function bindAudio(on) {
    const vv = v(), aa = a();
    if (!on) { ['play', 'pause', 'seeking', 'waiting', 'playing', 'timeupdate'].forEach(n => vv['on' + n] = null); aa.pause(); aa.removeAttribute('src'); aa.load(); return; }
    const sync = () => { if (Math.abs(aa.currentTime - vv.currentTime) > 0.3) aa.currentTime = vv.currentTime; };
    vv.onplay = () => aa.play().catch(() => {});
    vv.onpause = () => aa.pause();
    vv.onwaiting = () => aa.pause();
    vv.onplaying = () => { sync(); aa.play().catch(() => {}); };
    vv.onseeking = () => { aa.currentTime = vv.currentTime; };
  }

  function paintFav() {
    const it = list[idx]; if (!it) return;
    $('sv-fav').classList.toggle('on', Profile.isFav('video', Api.idFromUrl(it.url)));
  }

  async function play(i) {
    if (i < 0 || i >= list.length) return;
    idx = i;
    const it = list[i], id = Api.idFromUrl(it.url), my = ++token, vv = v();
    $('sv-title').textContent = it.title || '';
    const ch = $('sv-chan'); ch.textContent = it.uploaderName || ''; ch.hidden = !it.uploaderName;
    ch.onclick = () => { const key = it.channelId || it.handle; if (key) Channels.open(key, 'shorts'); };
    $('sv-load').hidden = false; $('sv-load').textContent = 'Cargando…';
    $('sv-bar').style.width = '0';
    paintFav();
    bindAudio(false);
    vv.removeAttribute('src'); vv.load();
    try {
      const s = await Api.streams(id);
      if (my !== token) return;
      const p = pick(s);
      if (!p) throw new Error('este short no trae video reproducible');
      if (p.audio) { bindAudio(true); a().src = p.audio; }
      vv.muted = muted; a().muted = muted;
      vv.src = p.video;
      vv.play().catch(() => {});
      Profile.addHistory({ type: 'video', id, title: it.title, thumb: it.thumbnail || '', sub: it.uploaderName || '' });
      // precarga los datos del siguiente para que cambie rápido
      const nx = list[i + 1]; if (nx) Api.streams(Api.idFromUrl(nx.url)).catch(() => {});
    } catch (e) {
      if (my !== token) return;
      $('sv-load').textContent = 'No se pudo reproducir: ' + e.message + ' (pasa al siguiente)';
    }
  }

  const next = () => { if (idx < list.length - 1) play(idx + 1); };
  const prev = () => { if (idx > 0) play(idx - 1); };

  function open(items, i) {
    list = items; wire();
    $('shorts-viewer').hidden = false;
    document.body.style.overflow = 'hidden';
    if ((typeof Music !== 'undefined' && Music)) Music.pause();
    play(i);
  }
  function close() {
    const box = $('shorts-viewer'); if (!box || box.hidden) return;
    box.hidden = true; document.body.style.overflow = '';
    token++; bindAudio(false); v().pause(); v().removeAttribute('src'); v().load();
  }

  function wire() {
    if (wired) return; wired = true;
    const vv = v();
    $('sv-close').onclick = close;
    $('sv-next').onclick = next; $('sv-prev').onclick = prev;
    $('sv-fav').onclick = () => { const it = list[idx]; if (!it) return; const id = Api.idFromUrl(it.url); Profile.toggleFav({ type: 'video', id, title: it.title, thumb: it.thumbnail || '', sub: it.uploaderName || '' }); paintFav(); };
    $('sv-mute').onclick = () => { muted = !muted; vv.muted = muted; a().muted = muted; $('sv-mute').innerHTML = '<svg class="ic"><use href="#i-' + (muted ? 'mute' : 'vol') + '"/></svg>'; };
    vv.addEventListener('click', () => (vv.paused ? vv.play() : vv.pause()));
    vv.addEventListener('playing', () => { $('sv-load').hidden = true; });
    vv.addEventListener('waiting', () => { $('sv-load').hidden = false; $('sv-load').textContent = 'Cargando…'; });
    vv.addEventListener('timeupdate', () => { if (vv.duration) $('sv-bar').style.width = (vv.currentTime / vv.duration * 100) + '%'; });
    vv.addEventListener('ended', next);
    vv.addEventListener('error', () => { if (vv.getAttribute('src')) { $('sv-load').hidden = false; $('sv-load').textContent = 'No se pudo reproducir este short.'; setTimeout(next, 1500); } });
    document.addEventListener('keydown', e => {
      if ($('shorts-viewer').hidden) return;
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); next(); }
      else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); prev(); }
      else if (e.key === ' ') { e.preventDefault(); vv.paused ? vv.play() : vv.pause(); }
      else if (e.key === 'm') $('sv-mute').click();
    });
    let wheelAt = 0;
    $('shorts-viewer').addEventListener('wheel', e => { e.preventDefault(); if (Date.now() - wheelAt < 600) return; wheelAt = Date.now(); e.deltaY > 0 ? next() : prev(); }, { passive: false });
    let y0 = null;
    $('shorts-viewer').addEventListener('touchstart', e => { y0 = e.touches[0].clientY; }, { passive: true });
    $('shorts-viewer').addEventListener('touchend', e => { if (y0 == null) return; const dy = e.changedTouches[0].clientY - y0; y0 = null; if (Math.abs(dy) > 60) (dy < 0 ? next() : prev()); });
    document.addEventListener('favschange', paintFav);
  }

  function init() {
    $('shorts-form').addEventListener('submit', e => { e.preventDefault(); const q = $('shorts-q').value.trim(); if (q) search(q); });
  }

  return { init, open, close, search };
})();
