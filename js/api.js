// Cliente de YouTube sin anuncios.
// 1) Servidor propio (server.py + yt-dlp), si está disponible. 2) Piped e Invidious en paralelo como respaldo.
// Todo se normaliza a la forma de Piped.

const Api = (() => {
  const PIPED = ['https://api.piped.private.coffee', 'https://pipedapi.kavin.rocks'];
  const INV_FALLBACK = ['https://inv.nadeko.net', 'https://yewtu.be', 'https://invidious.nerdvpn.de'];
  let invFound = null;

  const thumb = id => 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg';
  const trim = u => u.replace(/\/+$/, '');
  const current = () => Store.get('instance', '');
  const setInstance = url => Store.set('instance', trim(url));

  // Corre las dos fuentes a la vez; devuelve la primera que funcione.
  const both = (piped, inv) => Promise.any([piped, inv]).catch(e => {
    const m = (e.errors || []).map(x => x.message);
    throw new Error('Piped: ' + (m[0] || '?') + ' · Invidious: ' + (m[1] || '?'));
  });

  // ---------- Servidor propio (server.py + yt-dlp) ----------
  const isRender = location.hostname.endsWith('.onrender.com');
  let remoteBase = '', remotePelis = '', remoteAt = 0;
  // En Render la dirección del servidor se lee de server.json (rama "url"), que el servidor mantiene al día solo.
  const loadRemote = () => {
    remoteAt = Date.now();
    return fetch('https://raw.githubusercontent.com/cristhiandalmauquintana-ctrl/deepplayer/url/server.json?t=' + Math.floor(Date.now() / 60000), { cache: 'no-store' })
      .then(r => r.json())
      .then(j => {
        const ok = u => /^https:\/\/[a-z0-9.-]+\/\w+$/i.test(u || '');
        if (ok(j && j.url)) remoteBase = j.url;
        remotePelis = ok(j && j.pelis) ? j.pelis : '';   // segundo tunel solo para peliculas y series
      })
      .catch(() => {});
  };
  // Si la web la sirve tu propio server (…/CLAVE/), la API está en esa misma dirección.
  const propia = /^\/\w+\//.test(location.pathname) ? location.origin + '/' + location.pathname.split('/')[1] : '';
  const remoteReady = isRender ? loadRemote() : propia ? loadRemote().then(() => { remoteBase = propia; }) : Promise.resolve();
  const localBase = () => remoteBase || trim(Store.get('local', ''));
  let aliveAt = 0, aliveVal = false, alivePromise = null;
  // Varias partes de la página preguntan a la vez: comparten la misma comprobación en curso.
  function localAlive() {
    if (alivePromise && Date.now() - aliveAt < 10000) return alivePromise;
    aliveAt = Date.now();
    alivePromise = (async () => {
      await remoteReady;
      const ping = () => fetch(localBase() + '/api/ping', { signal: AbortSignal.timeout(7000) }).then(r => r.ok).catch(() => false);
      aliveVal = await ping();
      if (!aliveVal && isRender && Date.now() - remoteAt > 60000) { await loadRemote(); aliveVal = await ping(); }
      return aliveVal;
    })();
    return alivePromise;
  }
  async function localGet(path) {
    const r = await fetch(localBase() + '/api' + path, { signal: AbortSignal.timeout(100000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || (j && j.error)) throw new Error((j && j.error) || 'HTTP ' + r.status);
    return j;
  }
  async function localSearch(q, n = 20) {
    const j = await localGet('/search?q=' + encodeURIComponent(q) + '&n=' + n);
    if (!j.items || !j.items.length) throw new Error('sin resultados');
    return j.items;
  }
  async function localStreams(id) {
    const s = await localGet('/streams/' + encodeURIComponent(id));
    const b = localBase();
    if (b) for (const x of [...s.videoStreams, ...s.audioStreams]) x.url = b + x.url;
    Object.defineProperty(s, '__base', { value: 'local' });
    return s;
  }

  const pst = { next: null, items: [], page: 1, more: false, key: '' };

  // ---------- Piped ----------
  async function pipedGet(path, skip = []) {
    const bases = [...new Set([current(), ...PIPED].filter(Boolean))].filter(b => !skip.includes(b));
    if (!bases.length) throw new Error('sin instancias');
    try {
      return await Promise.any(bases.map(async b => {
        const r = await fetch(b + path, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) throw new Error('HTTP ' + r.status + ' (' + new URL(b).hostname + ')');
        const j = await r.json();
        if (j && j.error) throw new Error(j.message || j.error);
        Store.set('instance_ok', b);
        Object.defineProperty(j, '__base', { value: b, enumerable: false });
        return j;
      }));
    } catch (e) { throw new Error((e.errors && e.errors[0] && e.errors[0].message) || e.message); }
  }

  async function pipedSearch(q, filter) {
    const j = await pipedGet('/search?q=' + encodeURIComponent(q) + '&filter=' + filter);
    pst.next = j.nextpage && j.__base ? { base: j.__base, token: j.nextpage, q, filter } : null;
    const items = (j.items || []).filter(i => i.url && i.url.startsWith('/watch'));
    if (!items.length) throw new Error('sin resultados');
    return items;
  }

  // ---------- Invidious ----------
  async function discoverInvidious() {
    if (invFound) return invFound;
    invFound = [];
    try {
      const r = await fetch('https://api.invidious.io/instances.json?sort_by=type,health', { signal: AbortSignal.timeout(6000) });
      const list = await r.json();
      invFound = list
        .filter(([, i]) => i && i.api === true && i.type === 'https' && i.cors !== false && i.uri)
        .map(([, i]) => trim(i.uri)).slice(0, 10);
    } catch { /* usamos solo las de respaldo */ }
    return invFound;
  }

  async function invGet(path, skip = []) {
    const list = [...new Set([...(await discoverInvidious()), ...INV_FALLBACK])].filter(b => !skip.includes(b)).slice(0, 10);
    if (!list.length) throw new Error('sin instancias');
    try {
      return await Promise.any(list.map(async b => {
        const r = await fetch(b + path, { signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const j = await r.json();
        if (j && j.error) throw new Error(j.error);
        Object.defineProperty(j, '__base', { value: b, enumerable: false });
        return j;
      }));
    } catch (e) { throw new Error('ninguna de ' + list.length + ' respondió (' + ((e.errors && e.errors[0] && e.errors[0].message) || e.message) + ')'); }
  }

  async function invSearch(q, page = 1) {
    const arr = await invGet('/api/v1/search?type=video&page=' + page + '&q=' + encodeURIComponent(q));
    const items = arr.filter(v => v.type === 'video' && v.videoId).map(v => ({
      type: 'stream', url: '/watch?v=' + v.videoId, title: v.title,
      thumbnail: thumb(v.videoId), uploaderName: v.author || '', duration: v.lengthSeconds || 0
    }));
    if (!items.length) throw new Error('sin resultados');
    return items;
  }

  async function invStreams(id, skip) {
    const j = await invGet('/api/v1/videos/' + encodeURIComponent(id) + '?local=true', skip);
    const base = j.__base;
    const abs = u => (u && !/^https?:/i.test(u)) ? base + u : u;
    const codec = t => { const m = /codecs="([^",]+)/.exec(t || ''); return m ? m[1] : ''; };
    const videoStreams = [];
    for (const f of j.formatStreams || []) {
      if (!f.url) continue;
      videoStreams.push({ url: abs(f.url), quality: f.qualityLabel || f.quality, mimeType: 'video/mp4', videoOnly: false, codec: codec(f.type) });
    }
    const audioStreams = [];
    for (const f of j.adaptiveFormats || []) {
      if (!f.url || !f.type) continue;
      if (f.type.startsWith('video/mp4')) videoStreams.push({ url: abs(f.url), quality: f.qualityLabel || f.resolution, mimeType: 'video/mp4', videoOnly: true, codec: codec(f.type) });
      else if (f.type.startsWith('audio/mp4')) audioStreams.push({ url: abs(f.url), mimeType: 'audio/mp4', bitrate: parseInt(f.bitrate, 10) || 0 });
    }
    const s = {
      title: j.title, uploader: j.author || '', description: j.description || '',
      thumbnailUrl: thumb(id), videoStreams, audioStreams,
      relatedStreams: (j.recommendedVideos || []).filter(v => v.videoId).map(v => ({
        type: 'stream', url: '/watch?v=' + v.videoId, title: v.title, thumbnail: thumb(v.videoId),
        uploaderName: v.author || '', duration: v.lengthSeconds || 0
      }))
    };
    Object.defineProperty(s, '__base', { value: base });
    return s;
  }

  // ---------- Canales ----------
  const chst = { key: '', items: [], cont: '', more: false };
  async function localChannel(id, tab, n) { return localGet('/channel?id=' + encodeURIComponent(id) + '&tab=' + tab + '&n=' + n); }
  async function localChannelSearch(q) { const j = await localGet('/channels?q=' + encodeURIComponent(q)); return j.items || []; }

  const absUrl = (base, u) => !u ? '' : u.startsWith('//') ? 'https:' + u : u.startsWith('/') ? base + u : u;
  const bestThumb = (base, arr) => { const a = (arr || []).filter(t => t && t.url); const t = a.sort((x, y) => (y.width || 0) - (x.width || 0))[0]; return t ? absUrl(base, t.url) : ''; };

  async function invUcid(id) {
    if (/^UC[\w-]{22}$/.test(id)) return id;
    const j = await invGet('/api/v1/resolveurl?url=' + encodeURIComponent('https://www.youtube.com/' + id));
    if (j && j.ucid) return j.ucid;
    throw new Error('canal no encontrado');
  }
  // Respaldo: Invidious (puede fallar o no tener la pestaña de shorts).
  async function invChannel(id, tab, more) {
    const ucid = await invUcid(id);
    const info = await invGet('/api/v1/channels/' + ucid);
    const b = info.__base;
    const q = more && chst.cont ? '?continuation=' + encodeURIComponent(chst.cont) : '';
    const j = await invGet('/api/v1/channels/' + ucid + '/' + tab + q);
    const vids = Array.isArray(j) ? j : (j.videos || []);
    const items = vids.filter(v => v.videoId).map(v => ({
      type: 'stream', url: '/watch?v=' + v.videoId, title: v.title, thumbnail: thumb(v.videoId),
      uploaderName: v.author || info.author || '', channelId: ucid, duration: v.lengthSeconds || 0, views: v.viewCount || 0, short: tab === 'shorts'
    }));
    chst.cont = Array.isArray(j) ? '' : (j.continuation || '');
    return {
      channel: { id: ucid, name: info.author || '', handle: '', avatar: bestThumb(b, info.authorThumbnails), banner: bestThumb(b, info.authorBanners), subs: info.subCount || 0, desc: info.description || '' },
      items, tab
    };
  }
  async function invChannelSearch(q) {
    const arr = await invGet('/api/v1/search?type=channel&q=' + encodeURIComponent(q));
    const b = arr.__base;
    return arr.filter(c => c.type === 'channel' && c.authorId).map(c => ({
      id: c.authorId, name: c.author || '', handle: '', avatar: bestThumb(b, c.authorThumbnails), subs: c.subCount || 0, desc: c.description || ''
    }));
  }

  // ---------- utilidades ----------
  function idFromUrl(u) {
    try { return new URL(u, 'https://x.invalid').searchParams.get('v'); } catch { return null; }
  }

  // Acepta un enlace de YouTube (watch?v=, youtu.be, shorts) y devuelve el id o null.
  function parseVideoLink(text) {
    text = text.trim();
    if (/^[\w-]{11}$/.test(text)) return text;
    try {
      const u = new URL(text);
      if (u.hostname === 'youtu.be') return u.pathname.slice(1, 12);
      if (/(^|\.)youtube\.com$/.test(u.hostname)) {
        if (u.searchParams.get('v')) return u.searchParams.get('v');
        const m = u.pathname.match(/^\/(shorts|embed)\/([\w-]{11})/);
        if (m) return m[2];
      }
    } catch { /* no es URL */ }
    return null;
  }

  return {
    idFromUrl, parseVideoLink, setInstance,
    hasLocal: localAlive,
    base: async () => ((await localAlive()) ? localBase() : null),
    basePelis: async () => ((await localAlive()) ? (remotePelis || localBase()) : null),
    setLocal: url => { Store.set('local', url ? trim(url) : ''); aliveAt = 0; alivePromise = null; },
    getLocal: () => Store.get('local', ''),
    current: () => current() || Store.get('instance_ok', '') || PIPED[0],
    search: async (q, filter, n = 20) => {
      if (await localAlive()) {
        try { const r = await localSearch(q, n); pst.more = r.length >= n && n < 100; return r; } catch (e) { console.warn('[DeepPlayer] servidor propio:', e.message); }
      }
      if (n <= 20 || pst.key !== q) {
        pst.key = q; pst.page = 1; pst.next = null;
        pst.items = await both(pipedSearch(q, filter), invSearch(q));
        pst.more = true;
        return pst.items;
      }
      pst.page++;
      const seen = new Set(pst.items.map(i => i.url));
      const extra = [];
      const tasks = [invSearch(q, pst.page).then(r => extra.push(...r)).catch(() => {})];
      if (pst.next) {
        const nx = pst.next; pst.next = null;
        tasks.push(fetch(nx.base + '/nextpage/search?nextpage=' + encodeURIComponent(nx.token) + '&q=' + encodeURIComponent(nx.q) + '&filter=' + nx.filter, { signal: AbortSignal.timeout(8000) })
          .then(r => r.json())
          .then(j => { pst.next = j.nextpage ? { ...nx, token: j.nextpage } : null; extra.push(...(j.items || []).filter(i => i.url && i.url.startsWith('/watch'))); })
          .catch(() => {}));
      }
      await Promise.all(tasks);
      const fresh = extra.filter(i => !seen.has(i.url) && seen.add(i.url));
      pst.items = pst.items.concat(fresh);
      pst.more = fresh.length > 0 && pst.page < 6;
      return pst.items;
    },
    hasMore: () => pst.more,
    // Canal de YouTube: info + videos | shorts | streams. n = cuantos pedir en total (servidor propio) o "mas" = pagina siguiente (respaldo).
    channel: async (id, tab = 'videos', n = 24) => {
      if (await localAlive()) {
        try { const r = await localChannel(id, tab, n); chst.more = r.items.length >= n && n < 90; chst.key = ''; return r; }
        catch (e) { console.warn('[DeepPlayer] servidor propio:', e.message); }
      }
      const key = id + '|' + tab, more = n > 24 && chst.key === key;
      if (!more) { chst.items = []; chst.cont = ''; }
      const r = await invChannel(id, tab, more);
      const seen = new Set(chst.items.map(i => i.url));
      chst.items = chst.items.concat(r.items.filter(i => !seen.has(i.url)));
      chst.key = key; chst.more = !!chst.cont;
      return { ...r, items: chst.items };
    },
    hasMoreChannel: () => chst.more,
    searchChannels: async q => {
      if (await localAlive()) {
        try { const r = await localChannelSearch(q); if (r.length) return r; } catch (e) { console.warn('[DeepPlayer] servidor propio:', e.message); }
      }
      return invChannelSearch(q);
    },
    streams: async (id, skip = []) => {
      if (!skip.includes('local') && await localAlive()) {
        try { return await localStreams(id); } catch (e) { console.warn('[DeepPlayer] servidor propio:', e.message); }
      }
      return both(pipedGet('/streams/' + encodeURIComponent(id), skip), invStreams(id, skip));
    }
  };
})();

// Enlace de invitación: .../#srv=https://servidor/clave
(() => {
  const m = location.hash.match(/^#srv=(https:\/\/[a-z0-9.-]+\.(trycloudflare\.com|ts\.net)\/\w+)$/i);
  if (!m) return;
  Api.setLocal(m[1]);
  history.replaceState(null, '', location.pathname);
})();

// Botón para compartir la invitación
document.addEventListener('DOMContentLoaded', () => {
  const save = document.getElementById('local-save');
  if (!save) return;
  const b = document.createElement('button');
  b.className = 'btn';
  b.textContent = 'Compartir invitación';
  b.onclick = async () => {
    const srv = Api.getLocal();
    if (!srv) return alert('Primero pega y guarda la URL del servidor.');
    const link = location.origin + location.pathname + '#srv=' + srv;
    try {
      if (navigator.share) return await navigator.share({ title: 'DeepPlayer', url: link });
      await navigator.clipboard.writeText(link);
      alert('Enlace copiado');
    } catch (e) {
      if (e.name !== 'AbortError') prompt('Copia este enlace:', link);
    }
  };
  save.after(b);
});
