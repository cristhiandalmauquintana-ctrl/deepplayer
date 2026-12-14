// HolyOpSec: verificación inicial, selector YouTube / Películas y series y lista de sitios legales (data/sitios.json).
(() => {
  const $ = id => document.getElementById(id);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const gate = $('hos');

  // ---------- pantalla de verificación ----------
  const salir = () => { gate.classList.add('out'); setTimeout(() => { gate.hidden = true; }, 320); };
  const elegir = vista => { salir(); App.show(vista); };

  async function verificar() {
    $('hos-ring').hidden = false; $('hos-elegir').hidden = true; $('hos-acc').hidden = true;
    $('hos-estado').textContent = 'HolyOpSec está verificando la conexión con el servidor…';
    const t0 = Date.now();
    const ok = await Promise.race([Api.base().then(b => b !== null).catch(() => false), sleep(5000).then(() => false)]);
    await sleep(Math.max(0, 1200 - (Date.now() - t0)));
    $('hos-ring').hidden = true;
    if (ok) { $('hos-estado').textContent = 'Conexión verificada.'; $('hos-elegir').hidden = false; }
    else { $('hos-estado').textContent = 'No se pudo verificar la conexión con el servidor.'; $('hos-acc').hidden = false; }
  }
  $('hos-yt').onclick = () => elegir('videos');
  $('hos-mv').onclick = () => elegir('movies');
  $('hos-retry').onclick = () => { Api.setLocal(Api.getLocal()); verificar(); };   // setLocal reinicia la comprobación en caché
  $('hos-skip').onclick = () => { $('hos-estado').textContent = 'Continuando sin verificar.'; $('hos-acc').hidden = true; $('hos-elegir').hidden = false; };
  // Los enlaces directos (#c/@usuario, #music…) entran sin pasar por la pantalla.
  if (location.hash.length > 1) gate.hidden = true; else verificar();

  // ---------- Películas y series ----------
  let sitios = [], cat = 'Todas', precio = 'todos', q = '';
  const chips = $('mv-chips'), lista = $('mv-lista');

  let abrirId = 0;
  const visorIf = () => $('mv-if');
  async function cargarEnVisor(url, nombre) {
    const id = ++abrirId, f = visorIf();
    if (nombre) $('mv-vt').textContent = nombre;
    $('mv-vx').href = url;
    $('mv-visor').hidden = false;
    f.removeAttribute('srcdoc'); f.src = 'about:blank';
    try {
      // La pagina la descarga y limpia el servidor; sin allow-same-origin para que su codigo no toque DeepPlayer.
      const base = await (Api.basePelis ? Api.basePelis() : Api.base());
      if (!base) throw new Error('sin servidor');
      const r = await fetch(base + '/api/page?u=' + encodeURIComponent(url), { signal: AbortSignal.timeout(40000) });
      if (!r.ok) { let m = ''; try { m = (await r.json()).error; } catch {} throw new Error(m || ('servidor ' + r.status)); }
      const html = await r.text();
      if (id !== abrirId) return;
      f.setAttribute('sandbox', 'allow-scripts allow-forms allow-presentation');
      f.srcdoc = html;
    } catch (e) {
      if (id !== abrirId) return;
      // Nunca se abre el sitio por fuera: si el servidor no puede, se avisa dentro del visor.
      const t = String(e && e.message || 'sin servidor').replace(/[<>&"]/g, '');
      f.setAttribute('sandbox', '');
      f.srcdoc = '<body style="margin:0;height:100vh;display:grid;place-items:center;background:#0f1115;color:#eef1f6;font:16px system-ui;text-align:center"><p>No se pudo cargar esta página.<br><small style="color:#8b93a5">' + t + '</small></p></body>';
    }
  }
  function abrir(s) {
    if (s.abrir === 'externa') { window.open(s.url, '_blank', 'noopener'); return; }
    cargarEnVisor(s.url, s.nombre);
  }
  // Enlaces y busquedas dentro de la pagina cargada: piden la pagina nueva por el servidor en vez de navegar solos.
  window.addEventListener('message', ev => {
    const f = visorIf();
    if (!f || ev.source !== f.contentWindow || !ev.data || typeof ev.data.deepplayerVisor !== 'string') return;
    let u; try { u = new URL(ev.data.deepplayerVisor); } catch { return; }
    if (u.protocol === 'http:' || u.protocol === 'https:') cargarEnVisor(u.href, u.hostname.replace(/^www\./, ''));
  });
  $('mv-vc').onclick = () => { abrirId++; $('mv-visor').hidden = true; const f = visorIf(); f.removeAttribute('srcdoc'); f.src = 'about:blank'; };

  function pintar() {
    chips.replaceChildren();
    const cats = ['Todas', ...new Set(sitios.map(s => s.categoria))];
    for (const c of cats) chips.append(el('button', { class: 'mv-chip' + (c === cat ? ' on' : ''), text: c, onclick: () => { cat = c; pintar(); } }));
    for (const [k, t] of [['todos', 'Gratis y de pago'], ['gratis', 'Solo gratis'], ['pago', 'Solo de pago']])
      chips.append(el('button', { class: 'mv-chip' + (precio === k ? ' on' : ''), text: t, onclick: () => { precio = k; pintar(); } }));

    lista.replaceChildren();
    const f = sitios.filter(s => (cat === 'Todas' || s.categoria === cat)
      && (precio === 'todos' || (precio === 'gratis') === !!s.gratis)
      && (!q || (s.nombre + ' ' + s.categoria).toLowerCase().includes(q)));
    f.sort((a, b) => (a.abrir === 'externa') - (b.abrir === 'externa') || a.nombre.localeCompare(b.nombre));   // las livianas primero
    if (!f.length) lista.append(el('p', { class: 'msg', text: 'No hay sitios con ese filtro.' }));
    for (const s of f) lista.append(el('div', { class: 'mv-card' },
      el('div', { class: 'mv-top' }, el('strong', { text: s.nombre }), el('span', { class: 'mv-tag ' + (s.gratis ? 'free' : 'paid'), text: s.gratis ? 'Gratis' : 'De pago' })),
      el('div', { class: 'muted', text: s.categoria }),
      s.nota ? el('div', { class: 'muted', text: s.nota }) : null,
      s.abrir === 'externa' ? el('div', { class: 'mv-ext', text: 'Requiere apertura externa: ábrelo por tu cuenta en su página original.' }) : null,
      el('button', { class: 'btn primary', text: s.abrir === 'externa' ? 'Ir al sitio' : 'Abrir aquí', onclick: () => abrir(s) })));
  }

  $('mv-q').addEventListener('input', e => { q = e.target.value.trim().toLowerCase(); pintar(); });
  fetch('data/sitios.json', { cache: 'no-cache' }).then(r => r.json()).then(j => {
    sitios = (j.sitios || []).filter(s => s && s.nombre && /^https:\/\//.test(s.url));
    pintar();
  }).catch(() => lista.append(el('p', { class: 'msg', text: 'No se pudo cargar la lista de sitios.' })));
})();
