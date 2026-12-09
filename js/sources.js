// Fuente alternativa de música que no depende de YouTube: Audius.

const Sources = (() => {
  const APP = 'DeepPlayer';

  async function audiusSearch(q, offset = 0) {
    const r = await fetch('https://api.audius.co/v1/tracks/search?limit=24&offset=' + offset + '&app_name=' + APP + '&query=' + encodeURIComponent(q), { signal: AbortSignal.timeout(12000) });
    if (!r.ok) throw new Error('HTTP ' + r.status + ' en api.audius.co');
    const j = await r.json();
    return (j.data || []).filter(t => t.is_streamable !== false).map(t => ({
      id: 'au:' + t.id, title: t.title,
      thumb: (t.artwork && (t.artwork['150x150'] || t.artwork['480x480'])) || '',
      sub: (t.user && t.user.name) || ''
    }));
  }
  const audiusUrl = id => 'https://api.audius.co/v1/tracks/' + encodeURIComponent(id.slice(3)) + '/stream?app_name=' + APP;

  return { audiusSearch, audiusUrl };
})();
