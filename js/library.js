// Biblioteca: historial de reproducción y listas propias.

const Library = (() => {
  const $ = id => document.getElementById(id);

  function row(item, onclick, onremove) {
    return el('div', { class: 'row', onclick },
      el('img', { src: item.thumb || '', alt: '', loading: 'lazy' }),
      el('div', { class: 'info' },
        el('div', { text: item.title }),
        el('div', { class: 'muted', text: (item.type === 'video' ? 'Video' : 'Música') + (item.sub ? ' · ' + item.sub : '') })),
      onremove ? el('button', { class: 'fav', text: '✕', title: 'Quitar', onclick: e => { e.stopPropagation(); onremove(); } }) : null);
  }

  // Abre un elemento: los videos en el reproductor, la música en la cola (solo las canciones de esa lista).
  function play(item, list) {
    if (item.type === 'video') { App.show('videos'); Videos.open(item.id); return; }
    const songs = list.filter(x => x.type === 'music');
    Music.playList(songs, songs.findIndex(x => x.id === item.id));
  }

  function render() {
    const h = $('hist-list');
    h.replaceChildren();
    const hist = Profile.history();
    if (!hist.length) h.append(el('p', { class: 'msg', text: 'Aún no has reproducido nada.' }));
    hist.forEach(it => h.append(row(it, () => play(it, hist))));

    const box = $('lists');
    box.replaceChildren();
    const lists = Profile.lists();
    const names = Object.keys(lists);
    if (!names.length) box.append(el('p', { class: 'msg', text: 'Aún no tienes listas. Crea una arriba o usa el botón "+ Lista" en un video o una canción.' }));
    names.forEach(n => {
      const items = lists[n];
      box.append(el('div', { class: 'panel' },
        el('div', { class: 'toolbar' },
          el('h2', { text: n + ' (' + items.length + ')' }),
          el('button', { class: 'btn', text: 'Eliminar lista', onclick: () => { if (confirm('¿Eliminar la lista "' + n + '"?')) Profile.deleteList(n); } })),
        el('div', { class: 'list' }, items.map(it => row(it, () => play(it, items), () => Profile.removeFromList(n, it))))));
    });
  }

  // Añade un elemento a una lista (existente o nueva).
  function addTo(item) {
    if (!item) return;
    const names = Object.keys(Profile.lists());
    let name;
    if (!names.length) {
      name = prompt('No tienes listas todavía. Nombre de la lista nueva:');
    } else {
      const menu = names.map((n, i) => (i + 1) + ') ' + n).join('\n');
      const a = prompt('Añadir a:\n' + menu + '\n0) Lista nueva\n\nEscribe el número:');
      if (a === null) return;
      const k = parseInt(a, 10);
      if (k >= 1 && k <= names.length) name = names[k - 1];
      else if (k === 0) name = prompt('Nombre de la lista nueva:');
      else return;
    }
    name = Profile.createList(name);
    if (name) Profile.addToList(name, item);
  }

  function init() {
    $('hist-clear').addEventListener('click', () => { if (confirm('¿Borrar todo el historial?')) Profile.clearHistory(); });
    $('list-add').addEventListener('click', () => {
      if (Profile.createList($('list-new').value)) $('list-new').value = '';
    });
    $('video-addlist').addEventListener('click', () => addTo(Videos.item()));
    $('pb-addlist').addEventListener('click', () => addTo(Music.item()));
    document.addEventListener('libchange', render);
    document.addEventListener('favschange', render);
    render();
  }

  return { init, addTo };
})();
