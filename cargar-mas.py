import os
def patch(p, pairs):
    s=open(p).read()
    for a,b in pairs:
        assert s.count(a)==1,(p,a); s=s.replace(a,b)
    open(p,'w').write(s)

# ---------- Paso 1: cargar mas con el servidor propio (se salta si ya esta aplicado) ----------
if 'Cargar más' not in open('js/videos.js').read():
    patch('server.py',[
    ('def search(q):\n    j = run_json(["--flat-playlist", "ytsearch20:" + q], 45)','def search(q, n=20):\n    j = run_json(["--flat-playlist", "ytsearch%d:%s" % (n, q)], 60)'),
    ('            return self.send_json(cached("s:" + q.lower(), 600, lambda: search(q)))',
     '            try:\n                n = max(20, min(100, int(qs.get("n", ["20"])[0])))\n            except ValueError:\n                n = 20\n            return self.send_json(cached("s:%d:%s" % (n, q.lower()), 600, lambda: search(q, n)))'),
    ])
    patch('js/api.js',[
    ("async function localSearch(q) {\n    const j = await localGet('/search?q=' + encodeURIComponent(q));","async function localSearch(q, n = 20) {\n    const j = await localGet('/search?q=' + encodeURIComponent(q) + '&n=' + n);"),
    ("search: async (q, filter) => {\n      if (await localAlive()) {\n        try { return await localSearch(q); }","search: async (q, filter, n = 20) => {\n      if (await localAlive()) {\n        try { return await localSearch(q, n); }"),
    ])
    patch('js/videos.js',[
    ("""  async function search(q) {
        const id = Api.parseVideoLink(q);
        if (id) return open(id);
        setStatus('Buscando…');
        try {
          renderGrid(await Api.search(q, 'videos'));
          setStatus('');
        } catch (e) { setStatus(e.message, true); }
      }""","""  let lastQ = '', lastN = 20, moreBtn = null;
      async function search(q, n = 20) {
        const id = Api.parseVideoLink(q);
        if (id) return open(id);
        if (n === 20) { lastQ = q; }
        lastN = n;
        setStatus('Buscando…');
        try {
          const items = await Api.search(q, 'videos', n);
          renderGrid(items);
          setStatus('');
          if (!moreBtn) {
            moreBtn = el('button', { class: 'btn', type: 'button', text: 'Cargar más' });
            moreBtn.onclick = () => search(lastQ, lastN + 20);
            $('video-grid').after(moreBtn);
          }
          moreBtn.hidden = !(await Api.hasLocal()) || lastN >= 100 || items.length < lastN;
        } catch (e) { setStatus(e.message, true); }
      }"""),
    ])
    patch('js/music.js',[
    ("""  async function search(q) {
        setStatus('Buscando…');""","""  let lastQ = '', lastN = 20, moreBtn = null;
      function showMore(on) {
        if (!moreBtn) {
          moreBtn = el('button', { class: 'btn', type: 'button', text: 'Cargar más' });
          moreBtn.onclick = () => search(lastQ, lastN + 20);
          $('music-list').after(moreBtn);
        }
        moreBtn.hidden = !on;
      }

      async function search(q, n = 20) {
        if (n === 20) lastQ = q;
        lastN = n;
        setStatus('Buscando…');"""),
    ("(await Api.search(q + ' audio', 'videos'))","(await Api.search(q + ' audio', 'videos', n))"),
    ("if (r.length) { lastResults = r; renderResults(); setStatus('Fuente: ' + name); return; }","if (r.length) { lastResults = r; renderResults(); setStatus('Fuente: ' + name); showMore(name === 'YouTube' && (await Api.hasLocal()) && n < 100 && r.length >= n); return; }"),
    ("    lastResults = [];\n    renderResults();\n    setStatus('No se encontró","    lastResults = [];\n    renderResults();\n    showMore(false);\n    setStatus('No se encontró"),
    ])


# ---------- Paso 2: cargar mas tambien sin servidor (Invidious/Piped/Audius) ----------
if 'pst.more' in open('js/api.js').read():
    print('Ya estaba aplicado'); raise SystemExit
patch('js/api.js',[
("  // ---------- Piped ----------\n","  const pst = { next: null, items: [], page: 1, more: false, key: '' };\n\n  // ---------- Piped ----------\n"),
("    const j = await pipedGet('/search?q=' + encodeURIComponent(q) + '&filter=' + filter);\n",
 "    const j = await pipedGet('/search?q=' + encodeURIComponent(q) + '&filter=' + filter);\n    pst.next = j.nextpage && j.__base ? { base: j.__base, token: j.nextpage, q, filter } : null;\n"),
("  async function invSearch(q) {\n    const arr = await invGet('/api/v1/search?type=video&q=' + encodeURIComponent(q));",
 "  async function invSearch(q, page = 1) {\n    const arr = await invGet('/api/v1/search?type=video&page=' + page + '&q=' + encodeURIComponent(q));"),
("""        try { return await localSearch(q, n); } catch (e) { console.warn('[DeepPlayer] servidor propio:', e.message); }
      }
      return both(pipedSearch(q, filter), invSearch(q));
    },""","""        try { const r = await localSearch(q, n); pst.more = r.length >= n && n < 100; return r; } catch (e) { console.warn('[DeepPlayer] servidor propio:', e.message); }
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
    hasMore: () => pst.more,"""),
])
patch('js/videos.js',[
("moreBtn.hidden = !(await Api.hasLocal()) || lastN >= 100 || items.length < lastN;","moreBtn.hidden = !Api.hasMore();"),
])
patch('js/sources.js',[
("async function audiusSearch(q) {","async function audiusSearch(q, offset = 0) {"),
("search?limit=24&app_name=' + APP","search?limit=24&offset=' + offset + '&app_name=' + APP"),
])
patch('js/music.js',[
("let lastQ = '', lastN = 20, moreBtn = null;\n  function showMore","let lastQ = '', lastN = 20, lastSource = '', moreBtn = null;\n  function showMore"),
("const aud = ['Audius', () => Sources.audiusSearch(q)];","let audAdded = 0;\n    const aud = ['Audius', async () => { const old = lastSource === 'Audius' && n > 20 ? lastResults : []; const r = await Sources.audiusSearch(q, old.length); audAdded = r.length; return old.concat(r); }];"),
("showMore(name === 'YouTube' && (await Api.hasLocal()) && n < 100 && r.length >= n); return; }","lastSource = name; showMore(name === 'YouTube' ? Api.hasMore() : audAdded >= 20 && n < 100); return; }"),
])
print('Listo')
