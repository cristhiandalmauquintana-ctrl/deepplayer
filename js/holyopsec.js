// HolyOpSec: verificación inicial, selector YouTube / Películas y series y lista de cine libre (js/cine.js).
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

})();
