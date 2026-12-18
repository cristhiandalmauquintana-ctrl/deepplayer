// DeepPlayer · interfaz nueva: mini reproductor (al buscar o cambiar de pantalla) y ajustes de comodidad.
(() => {
  const $ = id => document.getElementById(id);
  const box = () => $('video-player'), vid = () => $('video');
  let miniOn = false;

  const hayVideo = () => box() && !box().hidden && (vid().getAttribute('src') || vid().currentSrc);

  // Deja el mini reproductor por encima de la barra de música y de la barra inferior del móvil.
  function ajustar() {
    const bar = $('player-bar');
    const barra = bar && !bar.hidden ? bar.offsetHeight : 0;
    const movil = matchMedia('(max-width: 860px)').matches ? 62 : 0;
    document.documentElement.style.setProperty('--mini-bottom', (movil + barra + 14) + 'px');
  }

  function mini() {
    if (miniOn || !hayVideo()) return;
    miniOn = true; ajustar();
    box().classList.add('mini');
  }
  function expandir() {
    if (!miniOn) return;
    miniOn = false;
    box().classList.remove('mini');
  }
  function cerrar() {
    miniOn = false;
    box().classList.remove('mini');
    try { vid().pause(); const a = $('video-audio'); if (a) a.pause(); } catch {}
    box().hidden = true;
  }

  function init() {
    if (!box() || !vid()) return;
    // botones del mini reproductor
    const ctl = document.createElement('div');
    ctl.className = 'mini-ctl';
    ctl.innerHTML = '<button type="button" class="mx" title="Abrir" aria-label="Abrir"><svg class="ic"><use href="#i-up"/></svg></button>' +
                    '<button type="button" class="mc" title="Cerrar" aria-label="Cerrar"><svg class="ic"><use href="#i-close"/></svg></button>';
    box().append(ctl);
    ctl.querySelector('.mx').onclick = () => { if (typeof App !== 'undefined') App.show('videos'); expandir(); box().scrollIntoView({ block: 'start', behavior: 'smooth' }); };
    ctl.querySelector('.mc').onclick = cerrar;

    // al buscar un video: el que suena baja a la esquina
    const form = $('video-form');
    if (form) form.addEventListener('submit', () => mini(), true);
    // al tocar un resultado: vuelve a ser el reproductor grande
    document.addEventListener('click', e => { if (miniOn && e.target.closest('.card')) expandir(); }, true);
    // al cambiar de pantalla: queda en la esquina; al volver a Videos: se abre
    const view = $('view-videos');
    if (view) new MutationObserver(() => { view.classList.contains('active') ? expandir() : mini(); }).observe(view, { attributes: true, attributeFilter: ['class'] });
    // seguir la barra de música
    const bar = $('player-bar');
    if (bar) new MutationObserver(ajustar).observe(bar, { attributes: true, attributeFilter: ['hidden'] });
    addEventListener('resize', ajustar);
    ajustar();
  }

  window.UI2 = { mini, expandir, cerrar };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
