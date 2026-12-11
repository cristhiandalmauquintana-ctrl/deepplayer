// Utilidades: almacenamiento local, perfiles (favoritos, historial, listas) y helper para crear DOM.

const Store = {
  get(k, d) {
    try { const v = localStorage.getItem('zp_' + k); return v === null ? d : JSON.parse(v); }
    catch { return d; }
  },
  set(k, v) {
    try { localStorage.setItem('zp_' + k, JSON.stringify(v)); } catch { /* almacenamiento lleno o bloqueado */ }
  }
};

// Crea elementos sin usar innerHTML (los títulos externos nunca se interpretan como HTML).
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c);
  return n;
}

// "1,2 M", "340 mil", "980"
function fmtCount(n) {
  n = +n || 0;
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace('.', ',') + ' M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace('.', ',') + ' mil';
  return String(n);
}

// Placeholders animados mientras carga una lista.
function skeleton(box, n = 8, tall = false) {
  box.replaceChildren();
  for (let i = 0; i < n; i++) box.append(el('div', { class: 'skel' + (tall ? ' tall' : '') }));
}

function fmtDur(s) {
  if (!s || s < 0) return '';
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60);
  const mm = h ? String(m).padStart(2, '0') : m;
  return (h ? h + ':' : '') + mm + ':' + String(x).padStart(2, '0');
}

// Perfiles locales. item = { type: 'video'|'music', id, title, thumb, sub }
const Profile = {
  all() { return Store.get('profiles', { Invitado: { favs: [] } }); },
  current() { return Store.get('current', 'Invitado'); },
  data() {
    const all = this.all(), c = this.current();
    const d = all[c] || {};
    if (!d.favs) d.favs = [];
    if (!d.history) d.history = [];
    if (!d.lists) d.lists = {};
    return d;
  },
  save(d) { const all = this.all(); all[this.current()] = d; Store.set('profiles', all); },
  create(name) {
    name = name.trim().slice(0, 30);
    if (!name) return false;
    const all = this.all();
    if (!all[name]) all[name] = { favs: [], history: [], lists: {} };
    Store.set('profiles', all);
    Store.set('current', name);
    return true;
  },
  switchTo(name) { if (this.all()[name]) Store.set('current', name); },
  same(a, b) { return a.type === b.type && a.id === b.id; },

  // Favoritos
  favs(type) { const f = this.data().favs; return type ? f.filter(x => x.type === type) : f; },
  isFav(type, id) { return this.data().favs.some(f => f.type === type && f.id === id); },
  toggleFav(item) {
    const d = this.data();
    const i = d.favs.findIndex(f => this.same(f, item));
    if (i >= 0) d.favs.splice(i, 1); else d.favs.push(item);
    this.save(d);
    document.dispatchEvent(new Event('favschange'));
    return i < 0;
  },

  // Historial (lo más reciente primero, máx. 60)
  history() { return this.data().history; },
  addHistory(item) {
    if (!item || !item.id) return;
    const d = this.data();
    d.history = [item, ...d.history.filter(x => !this.same(x, item))].slice(0, 60);
    this.save(d);
    document.dispatchEvent(new Event('libchange'));
  },
  clearHistory() { const d = this.data(); d.history = []; this.save(d); document.dispatchEvent(new Event('libchange')); },

  // Listas
  lists() { return this.data().lists; },
  createList(name) {
    name = (name || '').trim().slice(0, 40);
    if (!name) return null;
    const d = this.data();
    if (!d.lists[name]) d.lists[name] = [];
    this.save(d);
    document.dispatchEvent(new Event('libchange'));
    return name;
  },
  addToList(name, item) {
    const d = this.data();
    const l = d.lists[name];
    if (!l) return false;
    if (!l.some(x => this.same(x, item))) l.push(item);
    this.save(d);
    document.dispatchEvent(new Event('libchange'));
    return true;
  },
  removeFromList(name, item) {
    const d = this.data();
    if (d.lists[name]) d.lists[name] = d.lists[name].filter(x => !this.same(x, item));
    this.save(d);
    document.dispatchEvent(new Event('libchange'));
  },
  deleteList(name) {
    const d = this.data();
    delete d.lists[name];
    this.save(d);
    document.dispatchEvent(new Event('libchange'));
  },

  // Exportar / importar (favoritos y listas)
  exportJSON() { const d = this.data(); return JSON.stringify({ profile: this.current(), favs: d.favs, lists: d.lists }, null, 2); },
  importJSON(text) {
    const j = JSON.parse(text);
    if (!j || !Array.isArray(j.favs)) throw new Error('Archivo no válido');
    const d = this.data();
    const ok = f => f && f.type && f.id;
    for (const f of j.favs) if (ok(f) && !d.favs.some(x => this.same(x, f))) d.favs.push(f);
    for (const [name, items] of Object.entries(j.lists || {})) {
      if (!Array.isArray(items)) continue;
      d.lists[name] = d.lists[name] || [];
      for (const f of items) if (ok(f) && !d.lists[name].some(x => this.same(x, f))) d.lists[name].push(f);
    }
    this.save(d);
    document.dispatchEvent(new Event('favschange'));
    document.dispatchEvent(new Event('libchange'));
  }
};
