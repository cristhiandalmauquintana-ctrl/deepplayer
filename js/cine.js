// Cine: películas marcadas como dominio público en Internet Archive, sin anuncios.
(() => {
  const $ = id => document.getElementById(id);
  const v = $('cine-v'), msg = $('cine-msg'), lista = $('cine-lista');
  let dev = '', timer = 0, pedido = 0;
  let seccion = 'collection:feature_films AND licenseurl:*publicdomain*';   // se reemplaza con data/sitios.json
  try { dev = localStorage.getItem('cine_dev') || ''; } catch {}
  if (!dev) {
    dev = Math.random().toString(36).slice(2) + Date.now().toString(36);
    try { localStorage.setItem('cine_dev', dev); } catch {}
  }
  const json = async url => {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  };
  // Todo pasa por el servidor propio: el navegador nunca se conecta a archive.org.
  const servidor = async () => {
    const base = await Api.basePelis();
    if (base === null) throw new Error('sin servidor');
    return base;
  };
  const via = (base, p) => base + '/api/cine/a?d=' + dev + '&p=' + encodeURIComponent(p);
  const turno = async fin => {
    const base = await servidor();
    return json(base + '/api/cine/turno?d=' + dev + (fin ? '&fin=1' : ''));
  };
  function cerrar() {
    pedido++;
    clearInterval(timer);
    v.pause(); v.removeAttribute('src'); v.load();
    $('cine-player').hidden = true;
    turno(true).catch(() => {});
  }
  async function ver(id, titulo) {
    cerrar();
    const n = pedido;
    msg.textContent = 'Cargando…';
    try {
      const meta = await json(via(await servidor(), '/metadata/' + encodeURIComponent(id)));
      const f = (meta.files || []).filter(f => /\.mp4$/i.test(f.name)).sort((a, b) => a.size - b.size)[0];
      if (!f) throw new Error('no tiene video MP4');
      const t = await turno();
      if (n !== pedido) return;
      if (!t.ok) { msg.textContent = 'Cupo lleno: ya hay ' + t.max + ' móviles viendo. Intenta en un rato.'; return; }
      v.src = via(await servidor(), '/download/' + encodeURIComponent(id) + '/' + f.name.split('/').map(encodeURIComponent).join('/'));
      $('cine-player').hidden = false;
      msg.textContent = titulo;
      v.scrollIntoView({ behavior: 'smooth' });
      v.play().catch(() => {});
      timer = setInterval(() => turno().then(t => { if (!t.ok) { cerrar(); msg.textContent = 'Cupo lleno.'; } }).catch(() => {}), 30000);
    } catch (e) { msg.textContent = 'No se pudo abrir: ' + e.message; }
  }
  async function buscar(q) {
    msg.textContent = 'Buscando…'; lista.replaceChildren();
    const limpio = q.replace(/[^\p{L}\p{N} ]/gu, ' ').trim();
    const consulta = '(' + seccion + ') AND mediatype:movies' + (limpio ? ' AND title:(' + limpio + ')' : '');
    try {
      const base = await servidor();
      const j = await json(via(base, '/advancedsearch.php?q=' + encodeURIComponent(consulta) + '&fl[]=identifier&fl[]=title&sort[]=downloads+desc&rows=30&output=json'));
      const docs = j.response.docs;
      msg.textContent = docs.length ? '' : 'Sin resultados.';
      for (const d of docs) lista.append(el('button', { class: 'btn', onclick: () => ver(d.identifier, d.title) },
        el('img', { src: via(base, '/services/img/' + encodeURIComponent(d.identifier)), alt: '', loading: 'lazy', style: 'width:100%' }),
        el('div', { text: d.title })));
    } catch (e) { msg.textContent = 'No se pudo buscar: ' + e.message; }
  }
  $('cine-form').onsubmit = e => { e.preventDefault(); buscar($('cine-q').value); };
  $('cine-x').onclick = () => { cerrar(); msg.textContent = ''; };
  new MutationObserver(() => { if (timer && !$('view-movies').classList.contains('active')) cerrar(); }).observe($('view-movies'), { attributes: true, attributeFilter: ['class'] });
  // Botones de sección: se editan en data/sitios.json.
  fetch('data/sitios.json', { cache: 'no-cache' }).then(r => r.json()).then(j => {
    const secs = (j.secciones || []).filter(x => x && x.nombre && x.consulta);
    const boton = (text, on, onclick) => el('button', { class: on ? 'btn primary' : 'btn', type: 'button', text, onclick });
    const cat = x => x.categoria || 'Otras';
    const pintar = (actual, elegida) => {
      $('cine-cats').replaceChildren(...[...new Set(secs.map(cat))].map(c => boton(c, c === actual, () => {
        const primera = secs.find(x => cat(x) === c);
        seccion = primera.consulta; pintar(c, primera); buscar($('cine-q').value);
      })));
      $('cine-secs').replaceChildren(...secs.filter(x => cat(x) === actual).map(x => boton(x.nombre, x === elegida, () => {
        seccion = x.consulta; pintar(actual, x); buscar($('cine-q').value);
      })));
    };
    if (secs.length) { seccion = secs[0].consulta; pintar(cat(secs[0]), secs[0]); }
  }).catch(() => {}).finally(() => buscar(''));
})();
