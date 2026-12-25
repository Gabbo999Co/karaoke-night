// Karaoke Night - interfaccia
'use strict';
{
const K = window.karaoke;
const $ = id => document.getElementById(id);
const COLORS = ['#ff2bd6', '#22e4ff', '#b6ff3b', '#ffb02e'];
const DEFAULTS = { folders: [], pcMic: 'default', latPc: 60, latPhone: 120, tol: 1, video: true, port: 5443, guide: 0, players: 1, scroll: true, latAudio: 60, sfx: true };

let settings = { ...DEFAULTS };
let library = { songs: [] };
let scores = {};
let phones = [];                       // telefoni collegati
const phoneData = new Map();           // id -> { p, r, at }
const phoneState = new Map();          // id -> 'ok' | 'dead' (microfono del telefono fermo)
const arrivals = new Map();            // id -> istanti di arrivo dei dati (per l'analisi)
let toastT = 0;

function toast(msg, ms = 4000) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, ms);
}
const saveSettings = () => K.setSettings(settings);
const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

/* ================= NAVIGAZIONE (tastiera, telecomando dal telefono) ================= */
let current = 'home';
function show(id) {
  if (id === 'board' && current !== 'board') boardFrom = current;
  if (id !== 'sing') cancelStart();
  if (id !== 'settings') stopMicTest();
  if (ddOpen) ddOpen.close();
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  current = id;
  document.body.classList.toggle('singing', id === 'sing');
  if (id === 'library') renderLibrary();
  if (id === 'settings') renderSettings();
  if (id === 'singers') renderSingers();
  if (id === 'party') renderParty(true);
  if (id === 'board') renderBoard();
  if (id === 'home') { $('homeBoard').hidden = !nightPerf().length; startPhones(); }
  if (id !== 'library') stopPreview();
  renderQueue();
  requestAnimationFrame(() => focusFirst());
}
function topLayer() {
  for (const id of ['edit', 'netHelp', 'calib', 'diag', 'results', 'pause', 'sheet']) if (!$(id).hidden) return $(id);
  return $(current);
}
function focusables() {
  return [...topLayer().querySelectorAll('.nav, .card, button, input, select')].filter(e => e.offsetParent !== null && !e.disabled);
}
function focusFirst() {
  const layer = topLayer();
  if (layer === $('party') && !party().on && party().players.length < 2) { $('partyName').focus(); return; }    // prima cosa da fare: scrivere i nomi
  const f = [...layer.querySelectorAll('.btn.hot')].find(e => e.offsetParent !== null) || focusables()[0];
  if (f) f.focus({ preventScroll: false });
}
function moveFocus(dir) {
  const list = focusables(); if (!list.length) return;
  const a = document.activeElement;
  if (!list.includes(a)) { list[0].focus(); return; }
  const r = a.getBoundingClientRect(), ax = r.left + r.width / 2, ay = r.top + r.height / 2;
  let best = null, bd = Infinity;
  for (const e of list) {
    if (e === a) continue;
    const q = e.getBoundingClientRect(), x = q.left + q.width / 2, y = q.top + q.height / 2;
    const dx = x - ax, dy = y - ay;
    const ok = dir === 'left' ? dx < -4 : dir === 'right' ? dx > 4 : dir === 'up' ? dy < -4 : dy > 4;
    if (!ok) continue;
    const main = dir === 'left' || dir === 'right' ? Math.abs(dx) : Math.abs(dy);
    const side = dir === 'left' || dir === 'right' ? Math.abs(dy) : Math.abs(dx);
    const d = main + side * 2.5;
    if (d < bd) { bd = d; best = e; }
  }
  if (best) { best.focus(); best.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
}
function back() {
  if (starting) { cancelStart(); return; }
  if (!$('edit').hidden) { closeEdit(); return; }
  if (!$('netHelp').hidden) { closeNetHelp(); return; }
  if (!$('calib').hidden) { closeCalib(); return; }
  if (!$('diag').hidden) { closeDiag(); return; }
  if (!$('results').hidden) { closeResults(); return; }
  if (!$('pause').hidden) { resume(); return; }
  if (!$('sheet').hidden) { closeSheet(); return; }
  if (current === 'sing') { pause(); return; }
  if (current === 'singer') { show('singers'); return; }
  if (current === 'singers') { show('settings'); return; }
  if (current === 'board') { show(boardFrom || 'home'); return; }
  if (current !== 'home') show('home');
}
function handleKey(key, e) {
  const a = document.activeElement;
  const typing = a && (a.tagName === 'INPUT' && a.type !== 'range' && a.type !== 'checkbox');
  if (e && e.repeat && !typing && (key === ' ' || key === 'Enter')) { e.preventDefault(); return; }   // tasto tenuto premuto: vale una volta sola
  if (ddOpen) {
    const k = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'ok', ' ': 'ok', Escape: 'back', Tab: 'back' }[key] || key;
    if (['up', 'down', 'left', 'right', 'ok', 'back'].includes(k)) { e && e.preventDefault(); ddOpen.key(k); return; }
  }
  if (a && a.classList.contains('dd-btn') && (key === 'Enter' || key === ' ' || key === 'ok')) { e && e.preventDefault(); a.click(); return; }
  if (key === 'Escape' || key === 'back') { e && e.preventDefault(); back(); return; }
  if (!$('calib').hidden && CAL.running && (key === ' ' || key === 'ok')) { e && e.preventDefault(); calibTap(); return; }
  if (current === 'sing' && $('pause').hidden && $('results').hidden && $('diag').hidden) {
    if (key === ' ' || key === 'ok') { e && e.preventDefault(); pause(); }
    const step = { ArrowLeft: -10, left: -10, ArrowRight: 10, right: 10 }[key];
    if (step) { e && e.preventDefault(); nudgeAudio(step); }
    return;
  }
  const map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', up: 'up', down: 'down', left: 'left', right: 'right' };
  if (map[key]) {
    if (typing && (key === 'ArrowLeft' || key === 'ArrowRight')) return;
    if (a && a.tagName === 'INPUT' && a.type === 'range' && (key === 'ArrowLeft' || key === 'ArrowRight')) return;
    if (a && a.tagName === 'SELECT' && e) return;
    e && e.preventDefault(); moveFocus(map[key]); return;
  }
  if (key === 'ok' && a) a.click();
}
document.addEventListener('keydown', e => {
  if (e.key === 'F11') { e.preventDefault(); K.fullscreen(); return; }
  handleKey(e.key, e);
});
K.on('phone-key', ({ key }) => handleKey(key));
document.addEventListener('click', e => {
  const go = e.target.closest('[data-go]');
  if (go) show(go.dataset.go);
});

// Durante il canto: ← e → spostano lo spartito rispetto alla musica che senti
function nudgeAudio(step) {
  settings.latAudio = Math.max(0, Math.min(500, settings.latAudio + step));
  saveSettings();
  toast(`Ritardo audio ${settings.latAudio} ms  ·  ← spartito prima   → spartito dopo`, 2500);
}

/* ================= TELEFONI ================= */
K.on('phones', list => {
  phones = list;
  renderPhones();
  if (!$('sheet').hidden) renderSlots();
  if (current === 'settings') renderTestSources();
});
K.on('phone-pitch', d => {
  const now = performance.now();
  if (d.p != null && !isFinite(d.p)) d.p = null;
  phoneData.set(d.id, { p: d.p, r: d.r, at: now });
  if (G && !G.master.paused && !G.ended) { const a = arrivals.get(d.id); if (a && a.length < 40000) a.push(now); }
});
K.on('phone-state', d => phoneState.set(d.id, d.s));
function renderPhones() {
  const box = $('phoneList'); box.textContent = '';
  if (!phones.length) { box.append(el('p', 'muted small', 'Nessun telefono collegato.')); return; }
  phones.forEach((ph, i) => {
    const row = el('div', 'phone');
    const dot = el('span', 'dot'); dot.style.color = ph.color || COLORS[i % 4];
    const live = el('span', 'live', '—'); live.dataset.phone = ph.id;
    row.append(dot, el('b', null, ph.name), live);
    box.append(row);
  });
}
function phonePitch(id) {
  const d = phoneData.get(id);
  if (!d || performance.now() - d.at > 250) return { p: null, r: 0 };
  return d;
}
let phoneInfo = null;
// all'avvio e ogni volta che torni al menu: se il PC ha cambiato rete, il codice QR si aggiorna
async function startPhones() {
  try {
    const info = await K.startPhones(settings.port);
    const same = phoneInfo && phoneInfo.url === info.url; phoneInfo = info;
    if (same) return;
    $('qr').src = info.qr; $('qrWait').hidden = true; $('phoneUrl').textContent = info.url.replace('https://', '');
  } catch (err) { $('qrWait').textContent = 'Non riesco ad avviare il collegamento: ' + err.message; }
}

/* ---- aiuto: il telefono non si collega ---- */
async function openNetHelp() {
  $('netHelp').hidden = false; requestAnimationFrame(() => $('nsClose').focus({ preventScroll: true }));
  const ul = $('nsAddrs'); ul.textContent = '';
  for (const a of (phoneInfo && phoneInfo.all) || []) { const li = el('li', null, a.url); li.append(el('span', null, a.name)); ul.append(li); }
  $('nsFwResult').textContent = '';
  const box = $('nsProfile'); box.className = 'nstep'; $('nsOpenNet').hidden = true;
  $('nsProfileText').textContent = 'Controllo il tipo di rete…';
  const list = await K.netProfiles();
  if (!list) { $('nsProfileText').textContent = 'Non riesco a leggere il tipo di rete. Controlla a mano: Impostazioni → Rete e Internet → la tua connessione → Tipo di profilo di rete: Privata.'; $('nsOpenNet').hidden = false; return; }
  if (!list.length) { $('nsProfileText').textContent = 'Controlla in Impostazioni → Rete e Internet che la rete di casa sia impostata come "Privata".'; return; }
  const pub = list.filter(x => x.category === 'Public');
  if (pub.length) {
    box.classList.add('bad');
    $('nsProfileText').textContent = `La rete "${pub.map(x => x.name).join('", "')}" è impostata come PUBBLICA: Windows blocca i telefoni. Aprila nelle impostazioni e scegli "Privata" come tipo di profilo di rete. In alternativa, al punto 3 sblocca anche le reti pubbliche.`;
    $('nsOpenNet').hidden = false;
  } else {
    box.classList.add('ok');
    $('nsProfileText').textContent = 'La rete è impostata come privata: va bene.';
  }
  G_netPublic = pub.length > 0;
}
let G_netPublic = false;
function closeNetHelp() { $('netHelp').hidden = true; requestAnimationFrame(() => $('netHelpBtn').focus()); }
$('netHelpBtn').addEventListener('click', openNetHelp);
$('nsClose').addEventListener('click', closeNetHelp);
$('nsOpenNet').addEventListener('click', () => K.netSettings());
$('nsFirewall').addEventListener('click', async () => {
  $('nsFwResult').textContent = 'Conferma nella finestra di Windows…';
  const r = await K.netFirewall(G_netPublic);
  $('nsFwResult').textContent = r === 'ok' ? 'Fatto: ora riprova dal telefono.' : r === 'annullato' ? 'Annullato.' : r === 'non-windows' ? 'Serve solo su Windows.' : 'Non ci sono riuscito: prova dalle impostazioni del firewall.';
});

/* ================= MICROFONI DEL PC ================= */
const pcMics = new Map();   // deviceId -> { ctx, an, buf, stream, last }
async function openMic(deviceId) {
  if (pcMics.has(deviceId)) return pcMics.get(deviceId);
  const stream = await navigator.mediaDevices.getUserMedia({ audio: {
    deviceId: deviceId && deviceId !== 'default' ? { exact: deviceId } : undefined,
    echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
  const ctx = new AudioContext();
  const an = ctx.createAnalyser(); an.fftSize = 2048;
  const src = ctx.createMediaStreamSource(stream); src.connect(an);
  ctx.onstatechange = () => { if (ctx.state === 'suspended') ctx.resume().catch(() => {}); };
  stream.getTracks()[0].onended = () => toast('Il microfono del PC si è scollegato.', 7000);
  const m = { ctx, src, an, buf: new Float32Array(an.fftSize), stream, frame: -1, last: { p: null, r: 0 } };
  pcMics.set(deviceId, m);
  return m;
}
function closeMics() {
  for (const m of pcMics.values()) { m.ctx.onstatechange = null; m.stream.getTracks().forEach(t => t.stop()); m.ctx.close(); }
  pcMics.clear();
}
let frameNo = 0;
function micPitch(m) {
  if (m.frame !== frameNo) {
    m.an.getFloatTimeDomainData(m.buf);
    m.last = Engine.detect(m.buf, m.ctx.sampleRate);
    m.frame = frameNo;
  }
  return m.last;
}
async function micDevices() {
  try { return (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput'); }
  catch { return []; }
}

/* ================= LIBRERIA ================= */
/* ================= MENU A TENDINA (al posto di quello di Windows) ================= */
let ddOpen = null;
function makeDropdown(root, label) {
  const btn = el('button', 'dd-btn nav'); btn.type = 'button'; btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-label', label);
  const txt = el('span', 'dd-txt'); btn.append(txt);
  const menu = el('ul', 'dd-menu'); menu.hidden = true; menu.setAttribute('role', 'listbox');
  root.append(btn, menu);
  let opts = [], value = null, hl = 0;
  const paint = () => {
    const o = opts.find(x => x.value === value) || opts[0];
    txt.textContent = o ? (root.dataset.prefix || '') + (o.short || o.label) : '';
    menu.textContent = '';
    opts.forEach((o, i) => {
      const li = el('li', (o.value === value ? 'sel' : '') + (i === hl ? ' hl' : ''));
      li.setAttribute('role', 'option'); li.dataset.i = i;
      li.append(el('span', null, o.label));
      if (o.count != null) li.append(el('small', null, String(o.count)));
      menu.append(li);
    });
  };
  const choose = i => {
    const o = opts[i]; close();
    if (o && o.value !== value) { value = o.value; paint(); root.dispatchEvent(new Event('change')); }
  };
  const open = () => {
    if (ddOpen && ddOpen !== root) ddOpen.close();
    hl = Math.max(0, opts.findIndex(x => x.value === value)); paint();
    document.body.append(menu);   // fuori da pannelli che scorrono o sfocano lo sfondo
    menu.hidden = false; root.classList.add('open'); ddOpen = root;
    // il menu sta sopra a tutto (anche fuori dalle finestre che scorrono), sotto il pulsante o sopra se non c'è spazio
    const r = btn.getBoundingClientRect(), vh = window.innerHeight, vw = window.innerWidth;
    Object.assign(menu.style, { position: 'fixed', minWidth: r.width + 'px', maxHeight: '', top: '', bottom: '', left: '', right: '' });
    const below = vh - r.bottom - 16, above = r.top - 16;
    if (below >= Math.min(menu.scrollHeight, 260) || below >= above) { menu.style.top = (r.bottom + 8) + 'px'; menu.style.maxHeight = below + 'px'; }
    else { menu.style.bottom = (vh - r.top + 8) + 'px'; menu.style.maxHeight = above + 'px'; }
    const mw = Math.max(menu.offsetWidth, r.width);
    if (r.left + mw > vw - 12) menu.style.right = (vw - r.right) + 'px'; else menu.style.left = r.left + 'px';
    const cur = menu.children[hl]; if (cur) cur.scrollIntoView({ block: 'nearest' });
  };
  const close = () => { menu.hidden = true; root.append(menu); root.classList.remove('open'); if (ddOpen === root) ddOpen = null; if (btn.isConnected) btn.focus(); };
  root.owns = t => root.contains(t) || menu.contains(t);
  root.close = close;
  root.key = key => {
    if (key === 'up' || key === 'down') { hl = (hl + (key === 'down' ? 1 : -1) + opts.length) % opts.length; paint(); const c = menu.children[hl]; if (c) c.scrollIntoView({ block: 'nearest' }); return; }
    if (key === 'ok') { choose(hl); return; }
    close();
  };
  btn.addEventListener('click', () => (menu.hidden ? open() : close()));
  menu.addEventListener('mousedown', e => e.preventDefault());
  menu.addEventListener('click', e => { const li = e.target.closest('li'); if (li) choose(+li.dataset.i); });
  menu.addEventListener('mousemove', e => { const li = e.target.closest('li'); if (li && +li.dataset.i !== hl) { hl = +li.dataset.i; paint(); } });
  root.setOptions = list => { opts = list; if (!opts.some(o => o.value === value)) value = opts.length ? opts[0].value : null; paint(); };
  Object.defineProperty(root, 'value', { get: () => value, set: v => { value = v; paint(); } });
}
document.addEventListener('mousedown', e => { if (ddOpen && !ddOpen.owns(e.target)) ddOpen.close(); });
window.addEventListener('resize', () => { if (ddOpen) ddOpen.close(); });
document.addEventListener('scroll', e => { if (ddOpen && !ddOpen.owns(e.target)) ddOpen.close(); }, true);

let query = '', shown = [];
let scanAgain = false, scanBusy = false;
async function scanLibrary(opts) {
  const quiet = !!(opts && opts.quiet === true);       // in silenzio: la libreria resta visibile mentre rileggo
  if (scanBusy) { scanAgain = true; return; }
  scanBusy = true;
  if (!quiet) { $('scanning').hidden = false; $('grid').hidden = true; $('libEmpty').hidden = true; $('scanN').textContent = ''; }
  let msg = '';
  try {
    const lib = await K.scan(settings.folders);
    library = lib; moveOldScores();
    msg = lib.missing && lib.missing.length
      ? `Non trovo ${lib.missing.length === 1 ? 'la cartella' : 'le cartelle'} ${lib.missing.join(', ')}: è collegato il disco? Tengo le canzoni che conoscevo già.`
      : library.songs.length === 1 ? '1 canzone trovata' : library.songs.length + ' canzoni trovate';
  } catch (err) { msg = 'Errore nella lettura delle cartelle: ' + err.message; }
  $('scanning').hidden = true; scanBusy = false;
  if (current === 'library' || !quiet) renderLibrary();
  publishLibrary();
  if (scanAgain) { scanAgain = false; return scanLibrary(opts); }
  if (!quiet) toast(msg, library.missing && library.missing.length ? 8000 : 4000);
}
// I record sono legati al percorso della canzone. Se sposti la cartella "songs" (altro disco, altra lettera)
// li riporto sulla stessa canzone nella posizione nuova, invece di perderli.
function moveOldScores() {
  const ids = new Set(library.songs.map(s => s.id));
  const tail = p => p.toLowerCase().split(/[\\/]/).slice(-2).join('/');
  const old = new Set([...Object.keys(scores), ...prof.history.map(x => x.s)].filter(k => k && !ids.has(k)));
  if (!old.size) return;
  const byTail = new Map();
  for (const s of library.songs) byTail.set(tail(s.id), byTail.has(tail(s.id)) ? null : s.id);   // doppioni: non si sa quale, lascio stare
  const moved = new Map();
  for (const k of old) { const to = byTail.get(tail(k)); if (to) moved.set(k, to); }
  if (!moved.size) return;
  for (const [from, to] of moved) if (scores[from]) {
    scores[to] = [...(scores[to] || []), ...scores[from]].sort((a, b) => b.score - a.score).slice(0, 10);
    delete scores[from];
  }
  for (const x of prof.history) if (moved.has(x.s)) x.s = moved.get(x.s);
  K.setScores(scores); saveProfiles();
}
K.on('scan-progress', n => { $('scanN').textContent = n + ' file controllati'; });

// ricerca senza badare ad accenti, apostrofi e ordine delle parole ("perche ti amo" trova "Perché ti amo")
const plain = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘`´]/g, "'").toLowerCase();
function filtered() {
  const q = plain(query).split(/\s+/).filter(Boolean);
  const lang = $('lang').value || 'all';
  const gen = $('genre').value || 'all';
  const dec = $('decade').value || 'all';
  let list = library.songs.filter(s => {
    if (lang !== 'all') { const l = songLangs(s); if (lang === '-' ? l.length : !l.includes(lang)) return false; }
    if (gen !== 'all') { const g = songGenre(s); if (gen === '-' ? g : g !== gen) return false; }
    if (dec !== 'all') { const d = songDecade(s); if (dec === '-' ? d != null : d !== +dec) return false; }
    if (!q.length) return true;
    const hay = plain(s.title + ' ' + s.artist);
    return q.every(w => hay.includes(w));
  });
  const sort = $('sort').value;
  const coll = new Intl.Collator('it', { sensitivity: 'base' });
  if (sort === 'artist') list.sort((a, b) => coll.compare(a.artist, b.artist) || coll.compare(a.title, b.title));
  else if (sort === 'new') list.sort((a, b) => b.added - a.added);
  else list.sort((a, b) => coll.compare(a.title, b.title) || coll.compare(a.artist, b.artist));
  return list;
}
function renderLibrary() {
  renderPartyBar();
  const has = library.songs.length > 0;
  $('libEmpty').hidden = has || !$('scanning').hidden;
  $('grid').hidden = !has;
  if (!has) return;
  refreshLangOptions(); refreshGenreOptions(); refreshDecadeOptions();
  shown = filtered();
  $('libCount').textContent = shown.length === library.songs.length ? `(${shown.length})` : `(${shown.length} di ${library.songs.length})`;
  const grid = $('grid'); grid.textContent = '';
  const frag = document.createDocumentFragment();
  shown.forEach((s, i) => {
    const b = el('button', 'card'); b.dataset.i = i;
    const art = el('span', 'art');
    if (s.url.cover) { const img = el('img'); img.loading = 'lazy'; img.alt = ''; img.src = s.url.cover; img.onerror = () => { img.remove(); art.append(el('span', 'ini', initials(s))); }; art.append(img); }
    else art.append(el('span', 'ini', initials(s)));
    const tags = el('span', 'tags');
    if (s.duet) tags.append(el('span', 'chip', 'Duetto'));
    b.append(art, tags, el('span', 't', s.title), el('span', 'a', s.artist));
    frag.append(b);
  });
  grid.append(frag);
  if (!shown.length) grid.append(el('p', 'muted', 'Nessuna canzone corrisponde alla ricerca.'));
}
const initials = s => (s.title || '?').split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase();
$('grid').addEventListener('click', e => { const c = e.target.closest('.card'); if (c) openSheet(shown[+c.dataset.i]); });
// rotellina del mouse (o tasto E sulla canzone selezionata): modifica titolo, artista, copertina…
$('grid').addEventListener('mousedown', e => { if (e.button === 1 && e.target.closest('.card')) e.preventDefault(); });
$('grid').addEventListener('auxclick', e => {
  const c = e.target.closest('.card');
  if (c && e.button === 1) { e.preventDefault(); stopPreview(); openEdit(shown[+c.dataset.i]); }
});
$('grid').addEventListener('keydown', e => {
  const c = e.target.closest('.card');
  if (c && (e.key === 'e' || e.key === 'E') && !e.ctrlKey && !e.altKey) { e.preventDefault(); stopPreview(); openEdit(shown[+c.dataset.i]); }
});
$('grid').addEventListener('focusin', e => { const c = e.target.closest('.card'); if (c) schedulePreview(shown[+c.dataset.i]); });
$('grid').addEventListener('mouseover', e => { const c = e.target.closest('.card'); if (c) schedulePreview(shown[+c.dataset.i]); });
$('search').addEventListener('input', e => { query = e.target.value; renderLibrary(); });
$('sort').addEventListener('change', renderLibrary);
/* ---- lingue ---- */
// nomi delle lingue come li vuoi vedere (femminile: "lingua italiana"), con i modi in cui possono essere scritti nei file
const LANG_NAMES = [
  ['Italiana', 'italian', 'italiano'], ['Inglese', 'english'], ['Spagnola', 'spanish', 'spagnolo', 'español', 'espanol', 'castellano'],
  ['Francese', 'french', 'français', 'francais'], ['Tedesca', 'german', 'tedesco', 'deutsch'], ['Portoghese', 'portuguese', 'português', 'portugues'],
  ['Napoletana', 'neapolitan', 'napoletano', 'napulitano'], ['Siciliana', 'sicilian', 'siciliano'], ['Sarda', 'sardinian', 'sardo'],
  ['Latina', 'latin', 'latino'], ['Giapponese', 'japanese'], ['Coreana', 'korean', 'coreano'], ['Cinese', 'chinese'], ['Russa', 'russian', 'russo'],
  ['Polacca', 'polish', 'polacco'], ['Olandese', 'dutch'], ['Svedese', 'swedish'], ['Norvegese', 'norwegian'], ['Danese', 'danish'], ['Finlandese', 'finnish'],
  ['Greca', 'greek', 'greco'], ['Turca', 'turkish', 'turco'], ['Rumena', 'romanian', 'rumeno'], ['Ungherese', 'hungarian'], ['Ceca', 'czech', 'ceco'],
  ['Croata', 'croatian', 'croato'], ['Albanese', 'albanian'], ['Araba', 'arabic', 'arabo'], ['Hindi'], ['Catalana', 'catalan', 'catalano'],
  ['Ebraica', 'hebrew', 'ebraico'], ['Strumentale', 'instrumental'],
];
const LANG_IT = {};
for (const [name, ...alts] of LANG_NAMES) for (const k of [name, ...alts]) LANG_IT[k.toLowerCase()] = name;
for (const [name] of LANG_NAMES) { const o = el('option'); o.value = name; $('langs').append(o); }     // suggerimenti nell'editor
// "English, Italian" o "English/Italian" valgono per entrambe le lingue
function songLangs(s) {
  const raw = String(s.language || '').split(/[,/;&+]| e | and /i).map(x => x.trim()).filter(Boolean);
  return raw.map(x => LANG_IT[x.toLowerCase()] || x.charAt(0).toUpperCase() + x.slice(1).toLowerCase());
}
function refreshLangOptions() {
  if (!$('lang').setOptions) return;
  const count = new Map(); let none = 0;
  for (const s of library.songs) { const l = songLangs(s); if (!l.length) none++; for (const x of new Set(l)) count.set(x, (count.get(x) || 0) + 1); }
  const coll = new Intl.Collator('it', { sensitivity: 'base' });
  const list = [{ value: 'all', label: 'Tutte le lingue', short: 'Lingua' }];
  [...count.entries()].sort((x, y) => y[1] - x[1] || coll.compare(x[0], y[0])).forEach(([l, n]) => list.push({ value: l, label: l, count: n }));
  if (none && count.size) list.push({ value: '-', label: 'Lingua non indicata', count: none });
  $('lang').setOptions(list);
  $('lang').hidden = count.size === 0;
}
makeDropdown($('sort'), 'Ordina');
$('sort').setOptions([{ value: 'title', label: 'Per titolo' }, { value: 'artist', label: 'Per artista' }, { value: 'new', label: 'Ultime aggiunte' }]);
makeDropdown($('lang'), 'Lingua');
$('lang').addEventListener('change', renderLibrary);
/* ---- generi ---- */
// un genere per canzone; nel menu appaiono solo quelli presenti nella libreria
const songGenre = s => { const g = String(s.genre || '').trim(); return g ? g.charAt(0).toUpperCase() + g.slice(1) : ''; };
function refreshGenreOptions() {
  if (!$('genre').setOptions) return;
  const count = new Map(); let none = 0;
  for (const s of library.songs) { const g = songGenre(s); if (!g) none++; else count.set(g, (count.get(g) || 0) + 1); }
  const coll = new Intl.Collator('it', { sensitivity: 'base' });
  const list = [{ value: 'all', label: 'Tutti i generi', short: 'Genere' }];
  [...count.entries()].sort((x, y) => coll.compare(x[0], y[0])).forEach(([g, n]) => list.push({ value: g, label: g, count: n }));
  if (none && count.size) list.push({ value: '-', label: 'Genere non indicato', count: none });
  $('genre').setOptions(list);
  $('genre').hidden = count.size === 0;
  const dl = $('genreList');
  if (dl) { dl.textContent = ''; for (const g of [...count.keys()].sort(coll.compare)) { const o = document.createElement('option'); o.value = g; dl.append(o); } }
}
makeDropdown($('genre'), 'Genere');
$('genre').addEventListener('change', renderLibrary);
/* ---- decenni ---- */
function songDecade(s) {
  const y = parseInt(String(s.year || '').trim(), 10);
  return y >= 1900 && y <= 2099 ? Math.floor(y / 10) * 10 : null;
}
const decadeName = d => 'Anni ' + (d < 2000 ? String(d).slice(2) : d);
function refreshDecadeOptions() {
  if (!$('decade').setOptions) return;
  const count = new Map(); let none = 0;
  for (const s of library.songs) { const d = songDecade(s); if (d == null) none++; else count.set(d, (count.get(d) || 0) + 1); }
  const list = [{ value: 'all', label: 'Tutti gli anni', short: 'Decennio' }];
  [...count.entries()].sort((a, b) => a[0] - b[0]).forEach(([d, n]) => list.push({ value: String(d), label: decadeName(d), count: n }));
  if (none && count.size) list.push({ value: '-', label: 'Anno non indicato', count: none });
  $('decade').setOptions(list);
  $('decade').hidden = count.size === 0;
}
makeDropdown($('decade'), 'Decennio');
$('decade').addEventListener('change', renderLibrary);

$('randomBtn').addEventListener('click', () => { if (shown.length) openSheet(shown[Math.floor(Math.random() * shown.length)]); });
async function addFolder() {
  const f = await K.pickFolder(); if (!f) return;
  if (!settings.folders.includes(f)) settings.folders.push(f);
  await saveSettings(); renderSettings(); await scanLibrary();
}
$('pickFirst').addEventListener('click', addFolder);

// anteprima audio quando ti fermi su una copertina
const preview = new Audio(); preview.volume = 0;
let previewT = 0, previewFor = null, fadeT = 0;
function schedulePreview(s) {
  clearTimeout(previewT);
  if (previewFor === s) return;
  previewT = setTimeout(() => startPreview(s), 650);
}
let previewToken = 0;
function startPreview(s) {
  if (current === 'sing') return;
  previewFor = s;
  clearInterval(fadeT);
  const token = ++previewToken;
  preview.src = s.url.instrumental || s.url.audio;
  preview.onloadedmetadata = () => {
    if (token !== previewToken || current === 'sing') return;
    preview.currentTime = s.preview != null ? s.preview : (preview.duration || 120) * 0.3;
    preview.volume = 0; preview.play().catch(() => {});
    fadeT = setInterval(() => { preview.volume = Math.min(0.7, preview.volume + 0.05); if (preview.volume >= 0.7) clearInterval(fadeT); }, 60);
  };
}
function stopPreview() { clearTimeout(previewT); clearInterval(fadeT); previewToken++; preview.pause(); preview.onloadedmetadata = null; previewFor = null; }

/* ================= SCHEDA CANZONE E SCELTA GIOCATORI ================= */
let sheetSong = null, slots = [];
let devices = [];
async function openSheet(s, opts = {}) {
  if (starting || G) return;
  sheetSong = s;
  $('shCover').src = s.url.cover || ''; $('shCover').style.visibility = s.url.cover ? 'visible' : 'hidden';
  $('shTitle').textContent = s.title;
  const ar = $('shArtist'); ar.textContent = s.artist || '';
  if (s.year) ar.append(el('span', 'year', (s.artist ? '·  ' : '') + s.year));
  const rec = $('shRecords'); rec.textContent = '';
  const list = scores[s.id] || [];
  if (!list.length) rec.append(el('li', 'muted', 'Ancora nessuno. Il primo record è tuo!'));
  for (const r of list.slice(0, 8)) { const li = el('li', null, r.name + ' '); li.append(el('span', null, r.score.toLocaleString('it-IT'))); rec.append(li); }
  $('shGuideRow').hidden = !s.instrumental;
  $('shQueue').hidden = !!s.isTest;
  $('shGuide').value = settings.guide; $('shGuideV').textContent = settings.guide + '%';
  devices = await micDevices();
  buildSlots();
  // chi tocca (festa a turni) o chi l'ha messa in coda dal telefono è il primo cantante, con il SUO telefono se è collegato
  const turn = partyTurn();
  if (opts.phoneId) firstSinger(opts.name, opts.phoneId);
  else if (turn) firstSinger(turn, (phones.find(p => sameName(p.name, turn)) || {}).id);
  $('sheet').hidden = false;
  requestAnimationFrame(() => $('shGo').focus());
  if (previewFor !== s) startPreview(s);
}
function firstSinger(name, phoneId) {
  const src = phoneId && phones.some(p => p.id === phoneId) ? 'tel:' + phoneId : null;
  if (src) {
    const other = slots.find((s, i) => i && s.src === src);      // quel telefono era di un altro posto: li scambio
    if (other) { other.src = slots[0].src; other.name = slots[0].name; }
    slots[0].src = src;
  }
  if (name) slots[0].name = name;
  slots.forEach((s, i) => { if (i && sameName(s.name, slots[0].name)) s.name = 'Giocatore ' + (i + 1); });
  renderSlots();
}
function closeSheet() { stopPreview(); $('sheet').hidden = true; const c = document.querySelector(`.card[data-i="${shown.indexOf(sheetSong)}"]`); if (c) c.focus(); }
$('shClose').addEventListener('click', closeSheet);
$('shGuide').addEventListener('input', e => { $('shGuideV').textContent = e.target.value + '%'; });

function sources() {
  const out = phones.map(p => ({ key: 'tel:' + p.id, label: '📱 ' + p.name, name: p.name, kind: 'phone', id: p.id }));
  const mics = devices.length ? [...devices] : [{ deviceId: 'default', label: '' }];
  const fav = mics.findIndex(d => d.deviceId === settings.pcMic);
  if (fav > 0) mics.unshift(...mics.splice(fav, 1));             // prima quello scelto nelle impostazioni
  mics.forEach((d, i) => out.push({ key: 'pc:' + d.deviceId, label: 'Microfono PC' + (d.label ? ' – ' + d.label.replace(/\s*\(.*?\)\s*$/, '') : (i ? ' ' + (i + 1) : '')), kind: 'pc', id: d.deviceId, group: d.groupId || d.deviceId }));
  return out;
}
// posto i: prima i telefoni, poi il microfono scelto, poi gli altri microfoni davvero diversi
// (Windows elenca lo stesso microfono anche come "Predefinito" e "Comunicazioni")
function autoSource(i, srcs) {
  if (i < phones.length) return srcs[i];
  const pcs = [];
  for (const s of srcs) if (s.kind === 'pc' && !pcs.some(q => q.group === s.group)) pcs.push(s);
  return pcs[Math.min(i - phones.length, pcs.length - 1)] || srcs[srcs.length - 1];
}
function buildSlots() {
  const srcs = sources();
  const n = Math.max(1, Math.min(4, settings.players || 1));
  slots = [];
  for (let i = 0; i < n; i++) {
    const src = autoSource(i, srcs);
    const last = (settings.lastSingers || [])[i];
    let name = src.kind === 'phone' ? src.name : last && findProfile(last) ? findProfile(last).name : 'Giocatore ' + (i + 1);
    if (slots.some(s => sameName(s.name, name))) name = 'Giocatore ' + (i + 1);      // due telefoni con lo stesso nome
    slots.push({ src: src.key, name, part: i % 2 });
  }
  renderSlots();
}
let slotDraw = 0;
function renderSlots() {
  const srcs = sources();
  // se sta scrivendo un nome o ha un menu aperto e intanto si collega un telefono, non perdo quello che ha scritto
  if (ddOpen && $('sheet').contains(ddOpen)) ddOpen.close();
  for (const sl of slots) if (sl.typing && sl.input) { sl.draft = sl.input.value; sl.input.onblur = null; }
  slotDraw++;
  const cnt = $('shCount'); cnt.textContent = '';
  for (let n = 1; n <= 4; n++) {
    const c = el('button', 'chip nav' + (n === slots.length ? ' on' : ''), n === 1 ? '1 giocatore' : n + ' giocatori');
    c.addEventListener('click', () => { settings.players = n; saveSettings(); const old = slots; buildSlots(); old.forEach((o, i) => { if (slots[i]) Object.assign(slots[i], o); }); renderSlots(); });
    cnt.append(c);
  }
  const box = $('shSlots'); box.textContent = '';
  slots.forEach((sl, i) => {
    const row = el('div', 'slot' + (sheetSong && sheetSong.duet ? ' duo' : '')); row.style.color = COLORS[i];
    const guest = 'Giocatore ' + (i + 1);
    let name;
    if (sl.typing) {
      name = el('input'); name.type = 'text'; name.className = 'nav'; name.maxLength = 18; name.placeholder = 'Nome del cantante'; name.setAttribute('aria-label', 'Nome nuovo cantante');
      name.value = sl.draft || ''; sl.input = name;
      const done = keep => { sl.typing = false; sl.input = null; sl.draft = ''; const v = name.value.trim(); if (keep && v) sl.name = v; };
      name.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); done(true); renderSlots(); }
        if (e.key === 'Escape') { e.stopPropagation(); done(false); renderSlots(); }
      });
      // clic altrove: il nome vale subito, ma ridisegno poco dopo per non far sparire il pulsante che stai premendo
      name.onblur = () => { done(true); const k = slotDraw; setTimeout(() => { if (k === slotDraw && !$('sheet').hidden) renderSlots(); }, 250); };
      requestAnimationFrame(() => name.isConnected && name.focus());
    } else {
      name = el('div', 'dd'); makeDropdown(name, 'Cantante ' + (i + 1));
      const opts = [{ value: guest, label: 'Ospite' }];
      for (const p of recentFirst()) opts.push({ value: p.name, label: p.name });
      if (!isGuestName(sl.name) && !findProfile(sl.name)) opts.splice(1, 0, { value: sl.name, label: sl.name + ' · nuovo' });
      opts.push({ value: '__new', label: '+ Nuovo cantante…' });
      name.setOptions(opts);
      name.value = isGuestName(sl.name) ? guest : (findProfile(sl.name) || { name: sl.name }).name;
      name.addEventListener('change', () => {
        if (name.value === '__new') { sl.typing = true; renderSlots(); return; }
        sl.name = name.value;
      });
    }
    const sel = el('div', 'dd'); makeDropdown(sel, 'Microfono giocatore ' + (i + 1));
    sel.setOptions(srcs.map(s => ({ value: s.key, label: s.label })));
    // telefono caduto: uso un altro microfono, e quando si ricollega torna il suo
    if (sl.lost && srcs.some(s => s.key === sl.lost)) { sl.src = sl.lost; sl.lost = null; }
    if (!srcs.some(s => s.key === sl.src)) { if (sl.src.startsWith('tel:')) sl.lost = sl.src; sl.src = (srcs.find(s => s.kind === 'pc') || srcs[srcs.length - 1]).key; }
    sel.value = sl.src;
    sel.addEventListener('change', () => { sl.src = sel.value; sl.lost = null; const s = srcs.find(x => x.key === sel.value); if (s && s.kind === 'phone') { sl.name = s.name; renderSlots(); } });
    row.append(el('span', 'dot'), name, sel);
    if (sheetSong && sheetSong.duet) {
      const part = el('div', 'dd'); makeDropdown(part, 'Parte del duetto');
      part.setOptions([{ value: 0, label: 'Parte 1' }, { value: 1, label: 'Parte 2' }]);
      part.value = sl.part; part.addEventListener('change', () => { sl.part = +part.value; });
      row.append(part);
    } else row.append(el('span'));
    box.append(row);
  });
}
$('shGo').addEventListener('click', () => {
  const twice = slots.find((s, i) => !isGuestName(s.name) && slots.some((o, k) => k < i && sameName(o.name, s.name)));
  if (twice) { toast(`${twice.name} è scelto due volte: cambia uno dei due cantanti.`); return; }
  startSong(sheetSong, slots.map(({ src, name, part }) => ({ src, name, part })), +$('shGuide').value);
});

/* ================= MODIFICA DEI DATI DELLA CANZONE ================= */
let editCover = null;   // null = invariata, '' = togli, percorso = nuova immagine
let editSong = null;
function openEdit(s) {
  if (!s || s.isTest) return;
  editSong = s;
  $('eTitle').value = s.title || ''; $('eArtist').value = s.artist || '';
  $('eYear').value = s.year || ''; $('eLang').value = s.language || ''; $('eGenre').value = s.genre || '';
  editCover = null; showEditCover(s.url.cover);
  $('edit').hidden = false; requestAnimationFrame(() => $('eTitle').focus());
}
function showEditCover(url) {
  const img = $('eCover');
  if (url) { img.src = url; img.hidden = false; $('eDropText').hidden = true; }
  else { img.removeAttribute('src'); img.hidden = true; $('eDropText').hidden = false; }
}
const fileUrl = p => 'file:///' + p.replace(/\\/g, '/').replace(/^\/+/, '').split('/').map((seg, i) => i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)).join('/');
function setEditCover(p) {
  if (!p || !/\.(jpe?g|png|webp)$/i.test(p)) { toast('Serve un\'immagine JPG, PNG o WEBP.'); return; }
  editCover = p; showEditCover(fileUrl(p));
}
function focusCard(id) {
  const i = shown.findIndex(x => x.id === id);
  const c = i >= 0 && $('grid').querySelector(`.card[data-i="${i}"]`);
  if (c) c.focus({ preventScroll: false });
}
function closeEdit() { $('edit').hidden = true; const id = editSong && editSong.id; requestAnimationFrame(() => focusCard(id)); }
$('eCancel').addEventListener('click', closeEdit);
$('ePick').addEventListener('click', async () => { const p = await K.pickImage(); if (p) setEditCover(p); });
$('eNoCover').addEventListener('click', () => { editCover = ''; showEditCover(null); });
$('eSearch').addEventListener('click', () => {
  const q = `${$('eArtist').value} ${$('eTitle').value} cover`.trim();
  K.openUrl('https://www.google.com/search?tbm=isch&q=' + encodeURIComponent(q));
  toast('Salva l\'immagine che ti piace, poi trascinala qui o usa "Scegli immagine…".', 7000);
});
const drop = $('eDrop');
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', e => {
  e.preventDefault(); e.stopPropagation(); drop.classList.remove('over');
  const f = e.dataTransfer.files[0];
  const p = f && K.pathForFile(f);
  if (p) setEditCover(p); else toast('Trascina un file immagine salvato sul PC.');
});
$('eYear').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, ''); });
$('eSave').addEventListener('click', async () => {
  const s = editSong;
  const fields = { title: $('eTitle').value.trim(), artist: $('eArtist').value.trim(), year: $('eYear').value.trim(), language: $('eLang').value.trim(), genre: $('eGenre').value.trim() };
  if (!fields.title) { toast('Il titolo non può essere vuoto.'); $('eTitle').focus(); return; }
  try {
    const upd = await K.saveSong(s.txt, fields, editCover);
    if (!upd) { toast('Salvato, ma non riesco a rileggere la canzone: premi "Aggiorna libreria".'); closeEdit(); return; }
    // la copertina può avere lo stesso nome di prima: forzo il ricaricamento dell'immagine
    if (upd.url.cover) upd.url.cover += '?v=' + Date.now();
    const k = library.songs.findIndex(x => x.id === s.id);
    if (k >= 0) library.songs[k] = upd;
    $('edit').hidden = true;
    editSong = upd;
    renderLibrary(); publishLibrary();
    requestAnimationFrame(() => focusCard(upd.id));
    toast('Salvato.');
  } catch (err) { toast('Non sono riuscito a salvare: ' + (err && err.message || err), 7000); }
});

/* ================= CODA DELLE CANZONI (anche dai telefoni) ================= */
var queue = [];            // { entry, id, title, artist, by, phoneId }
var entrySeq = 1;
function publishLibrary() {
  const songs = library.songs.map((s, i) => ({ i, t: s.title, a: s.artist, d: s.duet ? 1 : 0, v: s.instrumental ? 1 : 0, c: s.cover ? 1 : 0 }));
  const coll = new Intl.Collator('it', { sensitivity: 'base' });
  songs.sort((x, y) => coll.compare(x.t, y.t) || coll.compare(x.a, y.a));
  K.phoneLibrary(songs, library.songs.map(s => s.cover || null));
}
function publishQueue() {
  K.phoneQueue(queue.map(q => ({ entry: q.entry, title: q.title, artist: q.artist, by: q.by, phone: q.phoneId })));
  renderQueue();
}
function enqueue(song, by, phoneId) {
  if (!song) return false;
  if (phoneId && queue.filter(q => q.phoneId === phoneId).length >= 5) return false;
  queue.push({ entry: 'q' + entrySeq++, id: song.id, title: song.title, artist: song.artist, by, phoneId });
  publishQueue();
  return true;
}
K.on('phone-queue', d => {
  if (d.action === 'enqueue') {
    const song = library.songs[d.song];
    if (!song) return;
    if (enqueue(song, d.name, d.id)) toast(`${d.name} ha messo in coda «${song.title}»`);
    else K.sendPhone(d.id, { t: 'note', text: 'Hai già 5 canzoni in coda: aspetta il tuo turno!' });
  } else if (d.action === 'unqueue') {
    const k = queue.findIndex(q => q.entry === d.entry && q.phoneId === d.id);
    if (k >= 0) { queue.splice(k, 1); publishQueue(); }
  }
});
function renderQueue() {
  if (!Array.isArray(queue)) return;
  const box = $('queueBox');
  box.hidden = !queue.length || !(current === 'home' || current === 'library');
  box.classList.toggle('onhome', current === 'home');
  const maxShow = current === 'home' ? 3 : 5;
  $('qCount').textContent = queue.length;
  const ol = $('qList'); ol.textContent = '';
  queue.slice(0, maxShow).forEach(q => {
    const li = el('li'); li.append(el('b', null, q.title));
    li.append(el('span', null, (q.artist ? q.artist + ' · ' : '') + 'da ' + q.by));
    ol.append(li);
  });
  if (queue.length > maxShow) ol.append(el('li', 'more', `e altre ${queue.length - maxShow}…`));
  const nx = $('rNext');
  if (nx) { nx.hidden = !queue.length; if (queue.length) nx.textContent = `Prossima: ${queue[0].title}`; }
}
function playNext() {
  const q = queue.shift(); publishQueue();
  if (!q) return;
  const song = library.songs.find(s => s.id === q.id);
  if (G) quitSong();
  if (!song) { toast(`«${q.title}» non è più nella libreria.`); return; }
  if (current !== 'library') show('library');
  openSheet(song, { phoneId: q.phoneId, name: q.by });
}
$('qNext').addEventListener('click', playNext);
$('qClear').addEventListener('click', () => { queue = []; publishQueue(); });
$('rNext').addEventListener('click', playNext);
$('shQueue').addEventListener('click', () => { if (enqueue(sheetSong, 'PC')) { toast(`«${sheetSong.title}» in coda`); closeSheet(); } });

/* ================= AGGIORNAMENTI ================= */
let upd = { state: 'off' }, updToasted = false;
function renderUpdate() {
  $('appVer').textContent = upd.current ? 'versione ' + upd.current : '';
  const T = {
    off: 'Gli aggiornamenti automatici non sono attivi in questa copia del programma.',
    idle: 'Gli aggiornamenti si controllano da soli all\'avvio.',
    checking: 'Sto controllando se c\'è una versione nuova…',
    latest: 'Hai già l\'ultima versione.',
    downloading: `Scarico la versione ${upd.version || 'nuova'}… ${upd.percent || 0}%`,
    ready: `La versione ${upd.version} è pronta: si installa da sola quando chiudi il programma, oppure subito con "Riavvia e aggiorna".`,
    other: `Questa è una seconda copia del programma. Quella installata, che riceve gli aggiornamenti, è in ${upd.where}: apri quella. Se vuoi tenere solo questa, rifai il setup e scegli la cartella di questa copia.`,
    error: 'Non riesco a controllare gli aggiornamenti adesso (forse manca internet). Riprovo più tardi.',
  };
  $('updText').textContent = T[upd.state] || '';
  $('updCheck').hidden = ['off', 'ready', 'other'].includes(upd.state);
  $('updInstall').hidden = upd.state !== 'ready';
}
K.updateGet().then(u => { upd = u; renderUpdate(); });
K.on('update', u => {
  upd = { ...upd, ...u }; renderUpdate();
  if (u.state === 'other' && !updToasted) { updToasted = true; toast(`Attenzione: stai usando una copia che non si aggiorna. Quella installata è in ${u.where}.`, 10000); }
  if (u.state === 'ready' && !updToasted) { updToasted = true; toast(`Nuova versione ${u.version} pronta: si installa quando chiudi il programma.`); }
});
$('updCheck').addEventListener('click', () => K.updateCheck());
$('updInstall').addEventListener('click', () => { if (!G) K.updateInstall(); });

/* ================= PROFILI CANTANTE ================= */
// Un profilo nasce da solo la prima volta che qualcuno finisce una canzone con il suo nome
// ("Giocatore 1", "Giocatore 2"… sono ospiti e non lo creano). Si può anche creare a mano.
let prof = { list: [], history: [] };
const PCOLORS = ['#ff2bd6', '#22e4ff', '#b6ff3b', '#ffb02e', '#a26bff', '#ff6b6b', '#3bffc4', '#ffe14d'];
const isGuestName = n => !n || !String(n).trim() || /^giocatore \d+$/i.test(String(n).trim()) || /^ospite$/i.test(String(n).trim());
const sameName = (a, b) => String(a || '').trim().toLocaleLowerCase('it') === String(b || '').trim().toLocaleLowerCase('it');
let profSave = Promise.resolve();
function saveProfiles() { profSave = profSave.then(() => K.setProfiles(prof)).catch(() => {}); return profSave; }
function findProfile(name) { return prof.list.find(p => sameName(p.name, name)); }
function profileById(id) { return prof.list.find(p => p.id === id); }
function ensureProfile(name) {
  if (isGuestName(name)) return null;
  let p = findProfile(name);
  if (!p) {
    p = { id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: String(name).trim().slice(0, 18), color: PCOLORS[prof.list.length % PCOLORS.length], created: Date.now() };
    prof.list.push(p);
  }
  return p;
}

// ---- livelli: ogni canzone vale fino a 100 punti esperienza (punteggio / 100) ----
const LEVEL_TITLES = [[1, 'Esordiente'], [3, 'Promessa'], [5, 'Voce da palco'], [8, 'Star'], [12, 'Superstar'], [16, 'Leggenda']];
const xpFor = L => 25 * L * (L - 1);            // esperienza che serve per arrivare al livello L
function levelOf(xp) {
  let L = 1; while (xpFor(L + 1) <= xp) L++;
  const title = LEVEL_TITLES.filter(([n]) => L >= n).pop()[1];
  return { L, title, from: xpFor(L), to: xpFor(L + 1), xp };
}

// ---- medaglie ----
const nightOf = d => { const x = new Date(d - 6 * 3600e3); return x.getFullYear() + '-' + x.getMonth() + '-' + x.getDate(); };
const MEDALS = [
  { id: 'first', g: '1', name: 'Prima volta', desc: 'Canta la tua prima canzone', test: S => S.n >= 1 },
  { id: 'ten', g: '10', name: 'Habitué', desc: 'Canta 10 canzoni', test: S => S.n >= 10 },
  { id: 'fifty', g: '50', name: 'Instancabile', desc: 'Canta 50 canzoni', test: S => S.n >= 50 },
  { id: 'hundred', g: '100', name: 'Centenario', desc: 'Canta 100 canzoni', test: S => S.n >= 100 },
  { id: 'good', g: '♪', name: 'Intonato', desc: 'Fai almeno 7.000 punti', test: S => S.best >= 7000 },
  { id: 'star', g: '★', name: 'Superstar', desc: 'Fai almeno 9.000 punti', test: S => S.best >= 9000 },
  { id: 'perfect', g: '✓', name: 'Perfezionista', desc: '10 frasi perfette nella stessa canzone', test: S => S.maxPerfect >= 10 },
  { id: 'fire', g: '×10', name: 'In fiamme', desc: 'Combo ×10', test: S => S.maxCombo >= 10 },
  { id: 'gold', g: '◆', name: 'Re Mida', desc: '5 note d\'oro nella stessa canzone', test: S => S.maxGold >= 5 },
  { id: 'duet', g: '♫', name: 'In coppia', desc: 'Canta un duetto con qualcuno', test: S => S.duets >= 1 },
  { id: 'win', g: '♛', name: 'Vincitore', desc: 'Vinci una sfida con altri cantanti', test: S => S.wins >= 1 },
  { id: 'poly', g: '3', name: 'Poliglotta', desc: 'Canta in 3 lingue diverse', test: S => S.langs.size >= 3 },
  { id: 'night', g: '☾', name: 'Maratoneta', desc: '5 canzoni nella stessa serata', test: S => S.maxNight >= 5 },
  { id: 'record', g: '#1', name: 'Numero uno', desc: 'Primo posto nei record di una canzone', test: S => S.records >= 1 },
];
function profileStats(p) {
  const h = prof.history.filter(x => x.p === p.id);
  const S = { h, n: h.length, sum: 0, best: 0, bestSong: null, maxPerfect: 0, maxCombo: 0, maxGold: 0, duets: 0, wins: 0, langs: new Set(), maxNight: 0, records: 0, perfectTot: 0, goldTot: 0, secs: 0 };
  const nights = new Map();
  for (const x of h) {
    S.sum += x.sc; S.perfectTot += x.pf || 0; S.goldTot += x.gd || 0; S.secs += x.len || 0;
    if (x.sc > S.best) { S.best = x.sc; S.bestSong = x; }
    S.maxPerfect = Math.max(S.maxPerfect, x.pf || 0); S.maxCombo = Math.max(S.maxCombo, x.cb || 0); S.maxGold = Math.max(S.maxGold, x.gd || 0);
    if (x.duet && x.np >= 2) S.duets++;
    if (x.win ?? (x.np >= 2 && x.rk === 1)) S.wins++;
    for (const l of x.l || []) S.langs.add(l);
    const k = nightOf(x.d); nights.set(k, (nights.get(k) || 0) + 1);
  }
  for (const v of nights.values()) S.maxNight = Math.max(S.maxNight, v);
  for (const list of Object.values(scores)) if (list[0] && sameName(list[0].name, p.name)) S.records++;
  S.avg = S.n ? Math.round(S.sum / S.n) : 0;
  S.level = levelOf(Math.round(S.sum / 100));
  S.medals = new Set(MEDALS.filter(m => m.test(S)).map(m => m.id));
  return S;
}

// chiamata a fine canzone: salva l'esibizione e restituisce cosa è cambiato (livello, medaglie nuove)
// prima = statistiche di ogni cantante prima di questa canzone
function recordPerformances(song, res, lenSec, prima) {
  const out = new Map();
  const np = res.filter(r => r.score > 0).length;
  res.forEach((r, i) => {
    if (r.score <= 0) return;
    const S0 = prima.get(r.name) || null;
    const p = ensureProfile(r.name);
    if (!p) return;
    prof.history.push({ p: p.id, s: song.id, t: song.title, a: song.artist, l: songLangs(song), sc: r.score, pf: r.perfect, cb: r.combo, gd: r.golds,
      rk: i + 1, np, win: np >= 2 && i === 0 && res.slice(1).every(o => r.score > o.score), duet: !!song.duet, len: Math.round(lenSec || 0), d: Date.now() });
    const S1 = profileStats(p);
    out.set(r.name, {
      profile: p, level: S1.level,
      levelUp: S0 && S1.level.L > S0.level.L,
      medals: MEDALS.filter(m => S1.medals.has(m.id) && !(S0 && S0.medals.has(m.id))),
    });
  });
  saveProfiles();
  return out;
}

// ---- disegno ----
function avatar(p, size) {
  const a = el('span', 'avatar'); a.style.setProperty('--pc', p.color); if (size) a.style.setProperty('--sz', size + 'px');
  a.textContent = (p.name.trim()[0] || '?').toUpperCase();
  return a;
}
function levelBar(lv) {
  const wrap = el('div', 'lvbar');
  const fill = el('span'); fill.style.width = Math.max(3, Math.min(100, (lv.xp - lv.from) / (lv.to - lv.from) * 100)) + '%';
  wrap.append(fill);
  return wrap;
}
const fmtN = n => Math.round(n).toLocaleString('it-IT');
function recentFirst() {
  const last = new Map();
  for (const x of prof.history) last.set(x.p, Math.max(last.get(x.p) || 0, x.d));
  return [...prof.list].sort((a, b) => (last.get(b.id) || b.created) - (last.get(a.id) || a.created));
}
function renderSingers() {
  const grid = $('singerGrid'); grid.textContent = '';
  const list = recentFirst();
  $('singersEmpty').hidden = list.length > 0;
  for (const p of list) {
    const S = profileStats(p);
    const b = el('button', 'scard nav'); b.dataset.id = p.id; b.style.setProperty('--pc', p.color);
    const info = el('div', 'sinfo');
    info.append(el('b', null, p.name), el('span', 'lv', `Livello ${S.level.L} · ${S.level.title}`), levelBar(S.level),
      el('span', 'muted small', S.n ? `${S.n} ${S.n === 1 ? 'canzone' : 'canzoni'} · media ${fmtN(S.avg)} · ${S.medals.size} ${S.medals.size === 1 ? 'medaglia' : 'medaglie'}` : 'Non ha ancora cantato'));
    b.append(avatar(p, 74), info);
    grid.append(b);
  }
}
$('singerGrid').addEventListener('click', e => { const c = e.target.closest('.scard'); if (c) openSinger(c.dataset.id); });
$('newSinger').addEventListener('click', () => {
  let n = 1; while (findProfile('Cantante ' + n)) n++;
  const p = ensureProfile('Cantante ' + n); saveProfiles();
  openSinger(p.id, true);
});

let singerId = null, delArmed = 0;
function openSinger(id, rename) {
  singerId = id; delArmed = 0;
  show('singer');
  renderSinger();
  if (rename) requestAnimationFrame(() => { $('spName').focus(); $('spName').select(); });
}
function renderSinger() {
  const p = profileById(singerId); if (!p) { show('singers'); return; }
  const S = profileStats(p);
  const av = $('spAvatar'); av.replaceWith(Object.assign(avatar(p, 150), { id: 'spAvatar' }));
  $('spName').value = p.name;
  $('spLevel').textContent = `Livello ${S.level.L} · ${S.level.title}`;
  $('spBar').replaceWith(Object.assign(levelBar(S.level), { id: 'spBar' }));
  $('spXp').textContent = `${fmtN(S.level.xp - S.level.from)} / ${fmtN(S.level.to - S.level.from)} punti esperienza per il livello ${S.level.L + 1}`;
  const cols = $('spColors'); cols.textContent = '';
  for (const c of PCOLORS) {
    const b = el('button', 'swatch nav' + (c === p.color ? ' on' : '')); b.style.setProperty('--k', c); b.setAttribute('aria-label', 'Colore');
    b.addEventListener('click', () => { p.color = c; saveProfiles(); renderSinger(); });
    cols.append(b);
  }
  $('spDelete').textContent = 'Elimina cantante';
  // numeri
  const tiles = $('spTiles'); tiles.textContent = '';
  const mins = Math.round(S.secs / 60);
  for (const [v, t] of [[fmtN(S.n), S.n === 1 ? 'canzone cantata' : 'canzoni cantate'], [fmtN(S.avg), 'punteggio medio'], [fmtN(S.best), 'punteggio migliore'],
    [fmtN(S.records), S.records === 1 ? 'record' : 'record'], [fmtN(S.perfectTot), 'frasi perfette'], [mins >= 60 ? (mins / 60).toFixed(1).replace('.', ',') + ' h' : mins + ' min', 'tempo sul palco']]) {
    const d = el('div', 'tile'); d.append(el('b', null, v), el('span', null, t)); tiles.append(d);
  }
  // medaglie
  const mg = $('spMedals'); mg.textContent = '';
  $('spMedalCount').textContent = `${S.medals.size} di ${MEDALS.length}`;
  for (const m of MEDALS) {
    const on = S.medals.has(m.id);
    const d = el('div', 'medal' + (on ? ' on' : '')); d.title = m.desc;
    d.append(el('span', 'mg', m.g)); const tx = el('div'); tx.append(el('b', null, m.name), el('span', null, m.desc)); d.append(tx);
    mg.append(d);
  }
  // canzoni migliori
  const bestBy = new Map();
  for (const x of S.h) { const k = x.s; if (!bestBy.has(k) || bestBy.get(k).sc < x.sc) bestBy.set(k, x); }
  const top = [...bestBy.values()].sort((a, b) => b.sc - a.sc).slice(0, 6);
  const tl = $('spTop'); tl.textContent = '';
  if (!top.length) tl.append(el('li', 'muted', 'Ancora nessuna canzone.'));
  for (const x of top) { const li = el('li'); const t = el('div'); t.append(el('b', null, x.t), el('span', null, x.a)); li.append(t, el('span', 'sc', fmtN(x.sc))); tl.append(li); }
  // ultime esibizioni
  const rl = $('spRecent'); rl.textContent = '';
  const recent = S.h.slice(-8).reverse();
  if (!recent.length) rl.append(el('li', 'muted', 'Qui compariranno le ultime canzoni cantate.'));
  for (const x of recent) {
    const li = el('li'); const t = el('div');
    t.append(el('b', null, x.t), el('span', null, new Date(x.d).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }) + (x.np >= 2 ? ` · ${x.rk}° su ${x.np}` : '')));
    li.append(t, el('span', 'sc', fmtN(x.sc))); rl.append(li);
  }
  drawProgress(S.h.slice(-30));
}
// grafico dei progressi: ultime 30 canzoni, una sola serie
let progPts = [];
function drawProgress(h) {
  const cv = $('spChart'), box = cv.parentElement;
  const W = box.clientWidth, H = 200, dpr = window.devicePixelRatio || 1;
  cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  $('spChartEmpty').hidden = h.length >= 2;
  progPts = [];
  const L = 46, R = 14, T = 12, B = 26, pw = W - L - R, ph = H - T - B;
  g.font = '13px Outfit, sans-serif'; g.textBaseline = 'middle';
  for (const v of [0, 2500, 5000, 7500, 10000]) {
    const y = T + ph - v / 10000 * ph;
    g.strokeStyle = 'rgba(190,150,255,.14)'; g.lineWidth = 1; g.beginPath(); g.moveTo(L, Math.round(y) + .5); g.lineTo(W - R, Math.round(y) + .5); g.stroke();
    g.fillStyle = 'rgba(185,172,223,.8)'; g.textAlign = 'right'; g.fillText(v ? (v / 1000) + 'k' : '0', L - 8, y);
  }
  if (h.length < 2) return;
  const x = i => L + (h.length === 1 ? pw / 2 : i / (h.length - 1) * pw);
  const y = v => T + ph - Math.max(0, Math.min(10000, v)) / 10000 * ph;
  // area sotto la linea, leggerissima
  const grad = g.createLinearGradient(0, T, 0, T + ph); grad.addColorStop(0, 'rgba(34,228,255,.22)'); grad.addColorStop(1, 'rgba(34,228,255,0)');
  g.beginPath(); h.forEach((p, i) => i ? g.lineTo(x(i), y(p.sc)) : g.moveTo(x(i), y(p.sc))); g.lineTo(x(h.length - 1), T + ph); g.lineTo(x(0), T + ph); g.closePath(); g.fillStyle = grad; g.fill();
  g.beginPath(); h.forEach((p, i) => i ? g.lineTo(x(i), y(p.sc)) : g.moveTo(x(i), y(p.sc)));
  g.strokeStyle = '#22e4ff'; g.lineWidth = 2; g.lineJoin = 'round'; g.shadowColor = '#22e4ff'; g.shadowBlur = 10; g.stroke(); g.shadowBlur = 0;
  h.forEach((p, i) => {
    const px = x(i), py = y(p.sc);
    progPts.push({ x: px, y: py, p });
    g.beginPath(); g.arc(px, py, 4, 0, Math.PI * 2); g.fillStyle = '#22e4ff'; g.fill(); g.lineWidth = 2; g.strokeStyle = '#12052a'; g.stroke();
  });
  g.fillStyle = 'rgba(185,172,223,.8)'; g.textAlign = 'left'; g.fillText('meno recenti', L, H - 9); g.textAlign = 'right'; g.fillText('ultima', W - R, H - 9);
}
$('spChart').addEventListener('mousemove', e => {
  const r = e.target.getBoundingClientRect(), mx = e.clientX - r.left;
  let best = null, bd = 40;
  for (const q of progPts) { const d = Math.abs(q.x - mx); if (d < bd) { bd = d; best = q; } }
  const tip = $('spTip');
  if (!best) { tip.hidden = true; return; }
  tip.hidden = false; tip.textContent = '';
  tip.append(el('b', null, fmtN(best.p.sc)), el('span', null, best.p.t), el('span', 'muted', new Date(best.p.d).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' })));
  tip.style.left = Math.min(r.width - 180, Math.max(0, best.x - 80)) + 'px'; tip.style.top = Math.max(0, best.y - 78) + 'px';
});
window.addEventListener('resize', () => { if (current === 'singer' && profileById(singerId)) drawProgress(profileStats(profileById(singerId)).h.slice(-30)); });
$('spChart').addEventListener('mouseleave', () => { $('spTip').hidden = true; });

function renameSinger() {
  const p = profileById(singerId); if (!p) return;
  const v = $('spName').value.trim().slice(0, 18);
  if (!v || v === p.name) { $('spName').value = p.name; return; }
  if (isGuestName(v)) { toast('"Giocatore 1", "Giocatore 2"… e "Ospite" sono nomi per gli ospiti: scegline un altro.'); $('spName').value = p.name; return; }
  const other = findProfile(v);
  if (other && other !== p) { toast(`Esiste già un cantante che si chiama ${other.name}.`); $('spName').value = p.name; return; }
  // i record delle canzoni sono salvati per nome: li porto sul nome nuovo
  for (const list of Object.values(scores)) for (const r of list) if (sameName(r.name, p.name)) r.name = v;
  K.setScores(scores);
  // anche festa a turni, classifica della serata, ultimi cantanti e coda usano il nome
  const old = p.name, P = party(), swap = n => (sameName(n, old) ? v : n);
  P.players = P.players.map(swap);
  if (P.sung && P.sung[old] != null) { const c = P.sung[old]; delete P.sung[old]; P.sung[v] = c; }
  if (settings.night && Array.isArray(settings.night.perf)) for (const x of settings.night.perf) x.n = swap(x.n);
  settings.lastSingers = (settings.lastSingers || []).map(n => n && swap(n));
  saveSettings();
  p.name = v; saveProfiles(); renderSinger(); toast('Nome cambiato.');
}
$('spName').addEventListener('change', renameSinger);
$('spName').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } });
$('spDelete').addEventListener('click', () => {
  const p = profileById(singerId); if (!p) return;
  if (Date.now() - delArmed > 4000) { delArmed = Date.now(); $('spDelete').textContent = 'Premi di nuovo per eliminare'; setTimeout(() => { if ($('spDelete')) $('spDelete').textContent = 'Elimina cantante'; }, 4000); return; }
  prof.list = prof.list.filter(x => x !== p);
  prof.history = prof.history.filter(x => x.p !== p.id);
  saveProfiles(); toast(`${p.name} eliminato. I suoi record nelle canzoni restano.`);
  show('singers');
});

/* ================= CANTO ================= */
/* ================= FESTA A TURNI ================= */
// I nomi si scrivono una volta sola; l'app chiama a turno chi deve cantare, sempre nello stesso giro.
// Il turno passa al prossimo solo quando chi era di turno ha finito una canzone (o se lo si salta).
let boardFrom = 'home', boardResetT = 0, partyStopT = 0;
const party = () => {
  if (!settings.party || !Array.isArray(settings.party.players)) settings.party = { on: false, players: [], turn: 0, sung: {} };
  return settings.party;
};
function partyTurn() {
  const P = party();
  if (!P.on || !P.players.length) return null;
  return P.players[((P.turn % P.players.length) + P.players.length) % P.players.length];
}
function partyNext() {
  const P = party();
  if (P.players.length < 2) return null;
  return P.players[(P.turn + 1) % P.players.length];
}
// colore: quello del profilo; per chi non ha un profilo, uno diverso per ogni posizione della lista
const nameColor = (n, i = 0) => { const p = findProfile(n); return p ? p.color : PCOLORS[i % PCOLORS.length]; };
const personAvatar = (n, size, i) => avatar({ name: String(n), color: nameColor(n, i) }, size);

function partyAfterSong(res) {
  const P = party();
  if (!P.on) return;
  for (const r of res) if (r.score > 0) { const k = P.players.find(x => sameName(x, r.name)) || r.name; P.sung[k] = (P.sung[k] || 0) + 1; }
  const now = partyTurn();
  if (now && res.some(r => r.score > 0 && sameName(r.name, now))) P.turn = (P.turn + 1) % P.players.length;
  saveSettings();
}
function partyAdd(name) {
  name = String(name || '').trim().slice(0, 18);
  if (!name) return;
  const P = party();
  if (P.players.some(x => sameName(x, name))) { toast(name + ' c\'è già.'); return; }
  const pp = findProfile(name);
  P.players.push(pp ? pp.name : name);
  saveSettings(); renderParty();
}
function partyRemove(i) {
  const P = party();
  P.players.splice(i, 1);
  if (i < P.turn) P.turn--;
  if (P.turn >= P.players.length) P.turn = 0;
  if (P.on && P.players.length < 2) { P.on = false; toast('La festa a turni si ferma: è rimasta una persona sola.'); }
  saveSettings(); renderParty();
}
function renderPartyBar() {
  const now = partyTurn();
  $('partyBar').hidden = !now;
  if (!now) return;
  $('pbName').textContent = now;
  const nx = partyNext(); $('pbNext').textContent = nx ? '· poi ' + nx : '';
}
function renderParty(announce) {
  const P = party();
  const now = partyTurn();
  $('turnBox').hidden = !now;
  if (now) {
    const tn = $('turnName'); tn.textContent = now; tn.style.setProperty('--pc', nameColor(now, P.players.indexOf(now)));
    if (announce) { tn.classList.remove('pop'); void tn.offsetWidth; tn.classList.add('pop'); if (settings.sfx) sfx.chime(); }
    const nx = partyNext(); $('turnNext').textContent = nx ? 'Poi tocca a ' + nx : '';
  }
  $('partyHelp').hidden = P.on;
  const ol = $('partyList'); ol.textContent = '';
  P.players.forEach((n, i) => {
    const li = el('li', P.on && i === P.turn % P.players.length ? 'now' : null);
    li.append(el('span', 'pos', String(i + 1)), personAvatar(n, 36, i));
    const d = el('div'); d.append(el('b', null, n));
    const c = (P.sung || {})[n] || 0;
    if (P.on) d.append(el('span', null, c ? c + (c === 1 ? ' canzone' : ' canzoni') : 'non ha ancora cantato'));
    li.append(d);
    const x = el('button', 'btn icon small nav', '×'); x.setAttribute('aria-label', 'Togli ' + n);
    x.addEventListener('click', () => partyRemove(i));
    li.append(x);
    ol.append(li);
  });
  if (!P.players.length) ol.append(el('li', 'muted', 'Ancora nessuno: aggiungi almeno due persone.'));
  // nomi suggeriti: i cantanti che hanno già un profilo
  const dl = $('partyNames'); dl.textContent = '';
  const quick = $('partyQuick'); quick.textContent = '';
  for (const p of recentFirst()) {
    if (P.players.some(x => sameName(x, p.name))) continue;
    const o = el('option'); o.value = p.name; dl.append(o);
    if (quick.children.length < 10) {
      const b = el('button', 'chip nav', '+ ' + p.name); b.style.setProperty('--pc', p.color);
      b.addEventListener('click', () => partyAdd(p.name));
      quick.append(b);
    }
  }
  $('partyStart').hidden = P.on;
  $('partyShuffle').hidden = P.players.length < 2;
  $('partyStop').hidden = !P.on;
  $('partyStop').textContent = 'Finisci la festa';
}
$('partyAdd').addEventListener('click', () => { partyAdd($('partyName').value); $('partyName').value = ''; $('partyName').focus(); });
$('partyName').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('partyAdd').click(); } });
$('partyShuffle').addEventListener('click', () => {
  const P = party(), now = partyTurn(), a = P.players;
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  P.turn = P.on ? Math.max(0, a.indexOf(now)) : 0;
  saveSettings(); renderParty();
});
$('partyStart').addEventListener('click', () => {
  const P = party();
  if (P.players.length < 2) { toast('Aggiungi almeno due persone.'); $('partyName').focus(); return; }
  P.on = true; P.turn = 0; P.sung = {};
  saveSettings(); renderParty(true);
  requestAnimationFrame(() => $('turnPick').focus());
});
$('partyStop').addEventListener('click', () => {
  if (!partyStopT) { partyStopT = setTimeout(() => { partyStopT = 0; $('partyStop').textContent = 'Finisci la festa'; }, 3000); $('partyStop').textContent = 'Premi ancora per finire'; return; }
  clearTimeout(partyStopT); partyStopT = 0;
  party().on = false; saveSettings();
  if (nightPerf().length) show('board'); else renderParty();
});
$('turnPick').addEventListener('click', () => show('library'));
$('turnRandom').addEventListener('click', () => {
  const list = library.songs; if (!list.length) { show('library'); return; }
  show('library'); openSheet(list[Math.floor(Math.random() * list.length)]);
});
$('turnSkip').addEventListener('click', () => { const P = party(); P.turn = (P.turn + 1) % P.players.length; saveSettings(); renderParty(true); });

/* ================= CLASSIFICA DELLA SERATA ================= */
// Ogni canzone finita entra nel registro della serata (anche gli ospiti). La serata cambia alle 6 del mattino.
function nightPerf() { const N = settings.night; return N && N.key === nightOf(Date.now()) && Array.isArray(N.perf) ? N.perf : []; }
function logNight(song, res) {
  if (song.isTest) return;
  const key = nightOf(Date.now());
  if (!settings.night || settings.night.key !== key) settings.night = { key, perf: [] };
  for (const r of res) if (r.score > 0) settings.night.perf.push({ n: String(r.name).trim(), sc: r.score, pf: r.perfect || 0, cb: r.combo || 0, gd: r.golds || 0, t: song.title, a: song.artist, d: Date.now() });
  saveSettings();
}
function boardRows() {
  const m = new Map();
  for (const x of nightPerf()) {
    const k = x.n.toLocaleLowerCase('it');
    if (!m.has(k)) m.set(k, { name: x.n, list: [] });
    m.get(k).list.push(x);
  }
  const rows = [...m.values()].map(r => {
    const tot = r.list.reduce((a, x) => a + x.sc, 0);
    const best = r.list.reduce((a, x) => (x.sc > a.sc ? x : a), r.list[0]);
    return { ...r, n: r.list.length, tot, avg: Math.round(tot / r.list.length), best, golds: r.list.reduce((a, x) => a + x.gd, 0) };
  });
  rows.sort((a, b) => b.avg - a.avg || b.tot - a.tot);
  rows.forEach((r, i) => { r.color = nameColor(r.name, i); });
  return rows;
}
function boardAwards(rows) {
  const perf = nightPerf(), out = [];
  if (!perf.length) return out;
  const top = perf.reduce((a, x) => (x.sc > a.sc ? x : a));
  out.push({ g: '♛', name: 'Voce d\'oro', who: top.n, what: `${fmtN(top.sc)} punti con «${top.t}»` });
  const most = [...rows].sort((a, b) => b.n - a.n);
  if (most[0].n >= 2 && (!most[1] || most[0].n > most[1].n)) out.push({ g: '∞', name: 'Instancabile', who: most[0].name, what: `${most[0].n} canzoni stasera` });
  const gold = [...rows].sort((a, b) => b.golds - a.golds)[0];
  if (gold.golds > 0) out.push({ g: '◆', name: 'Re Mida', who: gold.name, what: `${gold.golds} ${gold.golds === 1 ? 'nota' : 'note'} d'oro in tutto` });
  const cb = perf.reduce((a, x) => (x.cb > a.cb ? x : a));
  if (cb.cb >= 5) out.push({ g: '×', name: 'Combo d\'acciaio', who: cb.n, what: `combo ×${cb.cb} in «${cb.t}»` });
  const pf = perf.reduce((a, x) => (x.pf > a.pf ? x : a));
  if (pf.pf > 0) out.push({ g: '✓', name: 'Precisione svizzera', who: pf.n, what: `${pf.pf} ${pf.pf === 1 ? 'frase perfetta' : 'frasi perfette'} in «${pf.t}»` });
  if (rows.length >= 2 && perf.length >= 3) {
    const low = perf.reduce((a, x) => (x.sc < a.sc ? x : a));
    if (!sameName(low.n, top.n)) out.push({ g: '♪', name: 'Il più stonato', who: low.n, what: `${fmtN(low.sc)} punti con «${low.t}», ma con tanto cuore` });
  }
  return out;
}
function renderBoard() {
  const rows = boardRows();
  $('boardEmpty').hidden = rows.length > 0;
  $('boardFull').hidden = !rows.length;
  $('boardReset').hidden = !rows.length;
  $('boardReset').textContent = 'Azzera la serata';
  if (!rows.length) return;
  const pod = $('podium'); pod.textContent = '';
  const order = [1, 0, 2].filter(i => rows[i]);
  for (const i of order) {
    const r = rows[i];
    const col = el('div', 'pcol p' + (i + 1)); col.style.setProperty('--pc', r.color); col.style.animationDelay = (i === 0 ? 0.6 : i === 1 ? 0.3 : 0) + 's';
    col.append(avatar({ name: r.name, color: r.color }, i === 0 ? 88 : 68), el('b', 'pn', r.name), el('span', 'pavg', fmtN(r.avg)), el('span', 'pinfo', `${r.n} ${r.n === 1 ? 'canzone' : 'canzoni'} · totale ${fmtN(r.tot)}`));
    const step = el('div', 'pstep'); step.append(el('span', null, String(i + 1)));
    col.append(step);
    pod.append(col);
  }
  const ol = $('boardList'); ol.textContent = '';
  for (const r of rows) {
    const li = el('li'); li.append(avatar({ name: r.name, color: r.color }, 34));
    const d = el('div'); d.append(el('b', null, r.name), el('span', null, `${r.n} ${r.n === 1 ? 'canzone' : 'canzoni'} · migliore ${fmtN(r.best.sc)} con «${r.best.t}»`));
    li.append(d, el('span', 'sc', fmtN(r.avg)));
    ol.append(li);
  }
  const aw = $('awards'); aw.textContent = '';
  for (const a of boardAwards(rows)) {
    const c = el('div', 'award'); c.style.setProperty('--pc', (rows.find(r => sameName(r.name, a.who)) || {}).color || PCOLORS[0]);
    const t = el('div'); t.append(el('span', 'an', a.name), el('b', null, a.who), el('span', 'aw', a.what));
    c.append(el('i', null, a.g), t);
    aw.append(c);
  }
  confetti(5, () => current === 'board');
}
$('boardBack').addEventListener('click', back);
$('boardReset').addEventListener('click', () => {
  const b = $('boardReset');
  if (!boardResetT) { boardResetT = setTimeout(() => { boardResetT = 0; b.textContent = 'Azzera la serata'; }, 3000); b.textContent = 'Premi ancora per azzerare'; return; }
  clearTimeout(boardResetT); boardResetT = 0;
  settings.night = null; saveSettings(); renderBoard();
});

/* ================= MOTORE AUDIO =================
   Base, voce guida e canzone originale vengono caricate in memoria e suonate insieme con un unico
   orologio: restano allineate al campione anche dopo pause, riprese e cambi di volume. */
let AC = null;
const audioCtx = () => AC || (AC = new AudioContext({ latencyHint: 'interactive' }));
const bufCache = new Map();    // percorso -> AudioBuffer (le ultime canzoni, per ricantarle subito)
async function loadBuffer(src) {
  if (src instanceof AudioBuffer) return src;
  if (bufCache.has(src)) return bufCache.get(src);
  const bytes = src.startsWith('blob:') ? await (await fetch(src)).arrayBuffer() : await K.readFile(src);
  const ab = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const buf = await audioCtx().decodeAudioData(ab);
  bufCache.set(src, buf);
  while (bufCache.size > 4) bufCache.delete(bufCache.keys().next().value);
  return buf;
}
class StemPlayer {
  constructor() {
    this.ctx = audioCtx(); this.buffers = {}; this.gains = {}; this.srcs = [];
    this._paused = true; this.offset = 0; this.startCtx = 0; this.duration = 0; this.onended = null;
    this.out = this.ctx.createGain(); this.out.connect(this.ctx.destination);
  }
  add(name, buffer, volume = 1) {
    this.buffers[name] = buffer;
    const g = this.ctx.createGain(); g.gain.value = volume; g.connect(this.out);
    this.gains[name] = g; this.duration = Math.max(this.duration, buffer.duration);
  }
  setVolume(name, v) { const g = this.gains[name]; if (g) g.gain.setTargetAtTime(v, this.ctx.currentTime, 0.03); }
  // tempo del campione che sta uscendo adesso dalla scheda audio (non quello appena calcolato)
  now() {
    const ts = this.ctx.getOutputTimestamp ? this.ctx.getOutputTimestamp() : null;
    if (ts && ts.contextTime > 0 && ts.performanceTime > 0) return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
    return this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
  }
  get paused() { return this._paused; }
  get currentTime() { return this._paused ? this.offset : Math.max(0, Math.min(this.duration, this.now() - this.startCtx)); }
  set currentTime(t) { const was = !this._paused; if (was) this._stop(); this.offset = Math.max(0, Math.min(t, this.duration)); if (was) this._start(); }
  async play() {
    if (this.ctx.state === 'suspended') await this.ctx.resume();
    if (!this._paused) return;
    if (this.offset >= this.duration - 0.05) this.offset = 0;
    this._start();
  }
  pause() { if (this._paused) return; this.offset = this.currentTime; this._stop(); }
  _start() {
    const when = this.ctx.currentTime + 0.06;              // tutte le tracce partono nello stesso istante
    this.startCtx = when - this.offset;
    let longest = null;
    this.srcs = Object.entries(this.buffers).map(([n, b]) => {
      const sc = this.ctx.createBufferSource(); sc.buffer = b; sc.connect(this.gains[n]);
      if (this.offset < b.duration) sc.start(when, this.offset);
      if (!longest || b.duration > longest.buffer.duration) longest = sc;
      return sc;
    });
    this._paused = false;
    if (longest) longest.onended = () => { if (!this._paused && this.srcs.includes(longest)) { this._stop(); this.offset = this.duration; this.onended && this.onended(); } };
  }
  _stop() {
    this._paused = true;
    for (const sc of this.srcs) { sc.onended = null; try { sc.stop(); } catch {} sc.disconnect(); }
    this.srcs = [];
  }
  dispose() { this._stop(); this.out.disconnect(); this.buffers = {}; }
}

let G = null;   // partita in corso
const canvas = $('lanes'), cx = canvas.getContext('2d');

// Una partenza alla volta: con due clic veloci su "Canta!" partivano due musiche insieme.
let starting = null;
function cancelStart() { if (!starting) return; starting.cancelled = true; starting = null; $('toast').hidden = true; }
async function startSong(song, slotList, guide) {
  if (starting || G) return;
  const job = starting = { cancelled: false };
  try { await loadAndStart(job, song, slotList, guide); }
  finally { if (starting === job) starting = null; }
}
async function loadAndStart(job, song, slotList, guide) {
  stopPreview();
  let S, warn = '';
  try { S = Engine.parse(song.text || await K.songText(song.txt)); }
  catch (err) { toast('Questa canzone non si apre: ' + err.message); return; }
  $('sheet').hidden = true;
  const players = [];
  for (const [i, sl] of slotList.entries()) {
    const kind = sl.src.startsWith('tel:') ? 'phone' : 'pc', id = sl.src.slice(sl.src.indexOf(':') + 1);
    let mic = null;
    if (kind === 'pc') {
      try { mic = await openMic(id); }
      catch { warn = `Non riesco ad aprire il microfono di ${sl.name || 'Giocatore ' + (i + 1)}: controlla che sia collegato.`; }
    }
    const track = S.tracks[Math.min(sl.part || 0, S.tracks.length - 1)];
    players.push({ i, name: sl.name || 'Giocatore ' + (i + 1), color: COLORS[i], kind, id, mic, track,
      scorer: new Engine.Scorer(track, settings.tol), particles: [], lastPitch: null, diag: [], stab: new Engine.Stabilizer(), lastSeen: 0,
      lineIdx: 0, combo: 0, best: 0, flash: 0, flashColor: COLORS[i], perfect: 0, golds: 0 });
    if (kind === 'phone') arrivals.set(id, []);
  }
  if (job.cancelled) { closeMics(); return; }

  // audio: base senza voce + voce guida, se ci sono, tutte sullo stesso orologio
  const g = guide / 100;
  const player = new StemPlayer();
  let mode = 'orig';
  const loading = setTimeout(() => toast('Carico la canzone… (Esc per annullare)', 20000), 300);
  try {
    if (song.buffer) player.add('base', song.buffer);
    else if (song.instrumental && song.vocals) {
      player.add('base', await loadBuffer(song.instrumental)); player.add('voice', await loadBuffer(song.vocals), 0); mode = 'stems';
    } else if (song.instrumental) {
      player.add('base', await loadBuffer(song.instrumental)); player.add('orig', await loadBuffer(song.audio), 0); mode = 'mix';
    } else player.add('base', await loadBuffer(song.audio));
  } catch (err) {
    clearTimeout(loading); player.dispose(); closeMics();
    if (!job.cancelled) toast('Non riesco a leggere l\'audio di questa canzone (' + (err && err.message || err) + ').', 7000);
    return;
  }
  clearTimeout(loading);
  if (job.cancelled) { player.dispose(); closeMics(); return; }
  $('toast').hidden = true;
  const master = player;
  G = { song, S, players, master, mode, guide: g, ended: false, startAt: S.start || 0, shownLines: {} };
  if (!song.isTest) { settings.lastSingers = slotList.map(s => isGuestName(s.name) ? null : s.name); saveSettings(); }
  applyGuide();
  player.onended = finishSong;

  // grafica
  $('sTitle').textContent = S.title; $('sArtist').textContent = S.artist;
  $('sCover').src = song.url.cover || ''; $('sCover').hidden = !song.url.cover;
  $('singBg').style.backgroundImage = song.url.cover ? `url("${song.url.cover}")` : 'none';
  const vid = $('vid');
  const useVideo = !!(settings.video && song.url.video);
  const noVideo = () => { vid.hidden = true; $('singBg').hidden = false; $('sing').classList.remove('has-video'); G && (G.hasVideo = false); };
  if (useVideo) { vid.onerror = noVideo; vid.src = song.url.video; vid.load(); vid.hidden = false; }
  else { vid.removeAttribute('src'); vid.hidden = true; }
  // con il video, la copertina sfocata non deve coprirlo
  $('singBg').hidden = useVideo;
  $('sing').classList.toggle('has-video', useVideo);
  G.hasVideo = useVideo;
  buildLaneLabels();
  starting = null;
  show('sing');
  K.awake(true);
  $('lyrics').textContent = ''; delete $('lyrics').dataset.key; $('countdown').textContent = '';
  try {
    if (G.startAt) master.currentTime = G.startAt;
    await master.play();
  } catch { warn = 'Non riesco a far partire l\'audio di questa canzone.'; }
  if (warn) toast(warn, 7000);
}
function applyGuide() {
  if (!G) return;
  if (G.mode === 'stems') { G.master.setVolume('base', 1); G.master.setVolume('voice', G.guide); }
  else if (G.mode === 'mix') { G.master.setVolume('base', 1 - G.guide); G.master.setVolume('orig', G.guide); }
}
// tempo della canzone in millisecondi: lo dà il motore audio, preciso al campione
function songTime() { return G.master.currentTime * 1000; }

function pause() {
  if (!G || G.ended) return;
  G.master.pause(); $('vid').pause();
  $('pGuideRow').hidden = G.mode === 'orig';
  $('pGuide').value = Math.round(G.guide * 100); $('pGuideV').textContent = Math.round(G.guide * 100) + '%';
  $('pause').hidden = false; requestAnimationFrame(() => $('pResume').focus());
}
function resume() {
  $('pause').hidden = true;
  if (!G) return;
  G.master.play().catch(() => {});
}
function restart() {
  if (!G) return;
  $('pause').hidden = true; $('results').hidden = true; $('diag').hidden = true;
  G.ended = false;
  G.master.currentTime = G.startAt;
  for (const p of G.players) { p.scorer = new Engine.Scorer(p.track, settings.tol); p.particles = []; p.diag = []; p.view = null; p.stab.reset(); p.lineIdx = 0; p.combo = 0; p.best = 0; p.perfect = 0; p.golds = 0; p.heard = false; p.lowFor = 0; p.warnAt = null; if (p.kind === 'phone') arrivals.set(p.id, []); }
  G.logged = false;
  G.shownLines = {}; delete $('lyrics').dataset.key;
  G.master.play().catch(() => {});
}
function quitSong() {
  $('pause').hidden = true; $('results').hidden = true; $('diag').hidden = true;
  logVoice();
  const wasTest = G && G.song.isTest, songId = G && G.song.id;
  if (G) {
    G.master.onended = null; G.master.dispose();
  }
  const v = $('vid'); v.pause(); v.removeAttribute('src'); v.load(); v.hidden = true;
  $('lyrics').textContent = ''; delete $('lyrics').dataset.key;
  G = null; closeMics(); K.awake(false);
  show(wasTest ? 'settings' : 'library');
  // torno sulla canzone appena cantata, non in cima alla libreria
  if (!wasTest) requestAnimationFrame(() => { if (topLayer() !== $('library')) return; previewFor = shown.find(x => x.id === songId) || null; focusCard(songId); });   // senza far ripartire subito la sua anteprima
}
$('pResume').addEventListener('click', resume);
$('pRestart').addEventListener('click', restart);
$('pQuit').addEventListener('click', quitSong);
$('pGuide').addEventListener('input', e => { G.guide = +e.target.value / 100; $('pGuideV').textContent = e.target.value + '%'; applyGuide(); });

// ----- disposizione delle corsie -----
function laneRects() {
  const W = canvas.clientWidth, H = canvas.clientHeight, n = G.players.length;
  const gap = 12;
  if (n <= 2) return G.players.map((p, i) => ({ x: 0, y: i * (H + gap) / n, w: W, h: (H + gap) / n - gap }));
  return G.players.map((p, i) => ({ x: (i % 2) * (W + gap) / 2, y: Math.floor(i / 2) * (H + gap) / 2, w: (W + gap) / 2 - gap, h: (H + gap) / 2 - gap }));
}
function buildLaneLabels() {
  const box = $('laneLabels'); box.textContent = '';
  for (const p of G.players) {
    const l = el('div', 'lane-label'); l.style.color = p.color;
    l.append(el('span', 'dot'), el('span', 'nm', p.name));
    const s = el('div', 'lane-score', '0'); s.style.color = p.color;
    const c = el('div', 'lane-combo'); c.style.color = p.color;
    const w = el('div', 'lane-warn'); w.hidden = true;
    box.append(l, s, c, w);
    p.ui = { label: l, score: s, combo: c, warn: w };
  }
}
function placeLabels(rects) {
  G.players.forEach((p, i) => {
    const r = rects[i];
    Object.assign(p.ui.label.style, { left: r.x + 14 + 'px', top: r.y + 10 + 'px' });
    Object.assign(p.ui.score.style, { right: (canvas.clientWidth - r.x - r.w + 16) + 'px', top: r.y + 6 + 'px' });
    Object.assign(p.ui.combo.style, { right: (canvas.clientWidth - r.x - r.w + 18) + 'px', top: r.y + 6 + parseFloat(getComputedStyle(p.ui.score).fontSize) * 1.25 + 'px' });
    Object.assign(p.ui.warn.style, { left: r.x + r.w / 2 + 'px', top: r.y + 12 + 'px', maxWidth: r.w * 0.62 + 'px' });
  });
}
// Se la voce non arriva lo scrivo sulla corsia, invece di lasciar cantare a vuoto.
function voiceWarning(p, d, note, dt) {
  if (p.kind === 'phone') {
    const last = phoneData.get(p.id);
    if (!last || performance.now() - last.at > 1200) return 'Non arriva la voce dal telefono: controlla che lo schermo sia acceso';
    if (phoneState.get(p.id) === 'dead') return 'Il microfono del telefono si è fermato: lo sto riavviando';
  }
  if (d.r >= 0.01) { p.heard = true; p.lowFor = 0; }
  else if (note && p.heard) p.lowFor = (p.lowFor || 0) + dt;       // conta solo mentre ci sarebbe da cantare
  return p.lowFor > 8000 ? 'Ti sento pianissimo: avvicina ' + (p.kind === 'phone' ? 'il telefono' : 'il microfono') : '';
}
// riassunto per il registro: ogni mezzo minuto quanti dati sono arrivati, quanta voce e a che volume
function logVoice() {
  if (!G || G.logged || G.song.isTest) return;
  G.logged = true;
  for (const p of G.players) {
    if (!p.diag.length || p.kind !== 'phone') continue;
    const bl = new Map();
    for (const [t, pi, r] of p.diag) { const k = Math.floor(t / 30000); const b = bl.get(k) || { n: 0, d: 0, v: 0, r: 0 }; b.n++; if (r > 0) { b.d++; b.r += r; } if (pi != null) b.v++; bl.set(k, b); }
    const txt = [...bl].map(([k, b]) => `${Math.floor(k / 2)}:${k % 2 ? '30' : '00'} dati ${Math.round(b.d / b.n * 100)}% voce ${Math.round(b.v / b.n * 100)}% vol ${(b.d ? b.r / b.d : 0).toFixed(3)}`).join(' | ');
    K.logPhone(`${p.name}: "${G.S.title}" – ${txt}`);
  }
}

// ----- disegno -----
function rr(x, y, w, h, r) { r = Math.min(r, w / 2, h / 2); cx.beginPath(); cx.roundRect(x, y, w, h, r); }
// La strofa resta fino a poco dopo la sua fine, ma se la prossima è attaccata cambia un attimo PRIMA che inizi.
function lineFor(track, t) {
  const L = track.lines;
  for (let i = 0; i < L.length; i++) {
    const nx = L[i + 1];
    const until = nx ? Math.min(L[i].t1 + 350, Math.max(nx.t0 - 200, Math.min(L[i].t1, nx.t0))) : L[i].t1 + 350;
    if (t < until) return L[i];
  }
  return null;
}
function drawLane(p, r, now) {
  const t = now;
  const L = lineFor(p.track, t);
  // fondo della corsia
  rr(r.x, r.y, r.w, r.h, 18);
  cx.fillStyle = G.hasVideo ? 'rgba(10, 3, 24, 0.38)' : 'rgba(10, 3, 24, 0.55)'; cx.fill();
  cx.strokeStyle = 'rgba(190,150,255,0.16)'; cx.lineWidth = 1; cx.stroke();
  if (!L) return;
  const top = r.y + Math.max(44, r.h * 0.16), bot = r.y + r.h - 14, padX = 20;
  const span = L.b1 - L.b0, pad = Math.max(2, span * 0.04);
  const x0 = L.b0 - pad, x1 = L.b1 + pad;
  const X = b => r.x + padX + (b - x0) / (x1 - x0) * (r.w - 2 * padX);
  let lo = L.lo, hi = L.hi;
  if (hi - lo < 10) { const m = (hi + lo) / 2; lo = Math.floor(m - 5); hi = Math.ceil(m + 5); }
  lo -= 1; hi += 1;
  const Y = q => top + (hi - q) / (hi - lo) * (bot - top);
  const lane = (bot - top) / (hi - lo);
  cx.lineWidth = 1;
  for (let q = Math.ceil(lo); q <= hi; q++) {
    cx.strokeStyle = (((q % 12) + 12) % 12) === 0 ? 'rgba(255,255,255,0.09)' : 'rgba(255,255,255,0.035)';
    const y = Math.round(Y(q)) + .5; cx.beginPath(); cx.moveTo(r.x + 8, y); cx.lineTo(r.x + r.w - 8, y); cx.stroke();
  }
  const bh = Math.max(8, Math.min(30, lane * 0.85));
  const te = (t - latencyOf(p) - G.S.gap) / G.S.bm;
  for (const n of L.notes) {
    const xa = X(n.b0), xb = X(n.b1) - 3, y = Y(n.pitch) - bh / 2, w = Math.max(bh, xb - xa);
    const gold = n.w === 2, free = n.type === 'F';
    const col = gold ? '#ffd84a' : p.color;
    rr(xa, y, w, bh, bh / 2);
    if (G.hasVideo) { cx.fillStyle = 'rgba(8, 3, 18, 0.62)'; cx.fill(); }
    cx.fillStyle = free ? 'rgba(255,255,255,0.06)' : hexA(col, 0.16); cx.fill();
    cx.lineWidth = 2.5; cx.strokeStyle = free ? 'rgba(255,255,255,0.35)' : hexA(col, 0.85); cx.stroke();
    const ratio = p.scorer.ratio(n);
    if (p.scorer.tot.get(n)) {
      const we = Math.min(w, Math.min(xb, X(te)) - xa);
      if (we > 2) {
        cx.save();
        cx.shadowColor = col; cx.shadowBlur = 8 + 22 * ratio;
        rr(xa, y, Math.max(bh, we), bh, bh / 2);
        cx.fillStyle = hexA(col, 0.25 + 0.75 * ratio); cx.fill();
        cx.restore();
      }
    }
  }
  // traccia della voce
  const tr = p.scorer.trail;
  drawVoice(p, tm => X((tm - G.S.gap) / G.S.bm), Y, lo, hi, L.t0 - 300, X(x1), r.x);
  // indicatore della tua voce in questo momento
  const nb = (t - G.S.gap) / G.S.bm, xh = X(nb);
  if (xh > r.x && xh < r.x + r.w) {
    const grd = cx.createLinearGradient(0, top, 0, bot);
    grd.addColorStop(0, 'rgba(255,255,255,0)'); grd.addColorStop(.5, 'rgba(255,255,255,.55)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
    cx.fillStyle = grd; cx.fillRect(xh - 1, top, 2, bot - top);
  }
  if (p.lastPitch != null && tr.length) {
    const last = tr[tr.length - 1];
    if (t - latencyOf(p) - last.t < 120) {
      const b = (last.t - G.S.gap) / G.S.bm, x = X(b), y = Y(Math.max(lo, Math.min(hi, last.p)));
      voiceHead(p, x, y);
    }
  }
  // scintille
  for (const s of p.particles) {
    cx.globalAlpha = Math.max(0, s.life); cx.fillStyle = s.c;
    cx.beginPath(); cx.arc(s.x, s.y, s.s, 0, 7); cx.fill();
  }
  cx.globalAlpha = 1;
}
// Spartito scorrevole: le note arrivano da destra e si cantano quando toccano la linea luminosa
const SPAN = 7000, PLAY = 0.24;
function drawLaneScroll(p, r, now) {
  rr(r.x, r.y, r.w, r.h, 18);
  cx.fillStyle = G.hasVideo ? 'rgba(10, 3, 24, 0.38)' : 'rgba(10, 3, 24, 0.55)'; cx.fill();
  cx.strokeStyle = 'rgba(190,150,255,0.16)'; cx.lineWidth = 1; cx.stroke();
  if (p.flash > 0.02) {   // lampo del bordo dopo una frase riuscita
    cx.save(); cx.shadowColor = p.flashColor; cx.shadowBlur = 24 * p.flash;
    cx.strokeStyle = hexA(p.flashColor, p.flash); cx.lineWidth = 2 + 3 * p.flash; cx.stroke(); cx.restore();
    p.flash *= 0.93;
  }
  const top = r.y + Math.max(44, r.h * 0.16), bot = r.y + r.h - 14;
  const left = r.x + 10, width = r.w - 20;
  const px = width / SPAN, playX = left + width * PLAY;
  const tA = now - SPAN * PLAY, tB = now + SPAN * (1 - PLAY);
  const X = tm => playX + (tm - now) * px;
  const vis = [];
  for (const n of p.track.notes) { if (n.t1 < tA) continue; if (n.t0 > tB) break; vis.push(n); }
  // altezza fissa: la corsia contiene tutte le note della canzone, dalla più bassa alla più alta
  let vlo = p.track.lo, vhi = p.track.hi;
  if (vhi - vlo < 10) { const m = (vhi + vlo) / 2; vlo = m - 5; vhi = m + 5; }
  vlo -= 1.2; vhi += 1.2;
  const Y = q => top + (vhi - q) / (vhi - vlo) * (bot - top);
  const lane = (bot - top) / (vhi - vlo);
  cx.save(); rr(r.x, r.y, r.w, r.h, 18); cx.clip();
  cx.lineWidth = 1;
  for (let q = Math.ceil(vlo); q <= vhi; q++) {
    cx.strokeStyle = (((q % 12) + 12) % 12) === 0 ? 'rgba(255,255,255,0.09)' : 'rgba(255,255,255,0.035)';
    const y = Math.round(Y(q)) + .5; cx.beginPath(); cx.moveTo(r.x + 8, y); cx.lineTo(r.x + r.w - 8, y); cx.stroke();
  }
  // inizio di ogni frase: un segno sottile
  for (const L of p.track.lines) {
    if (L.t0 < tA || L.t0 > tB) continue;
    const x = Math.round(X(L.t0) - 10) + .5;
    cx.strokeStyle = 'rgba(255,255,255,0.08)'; cx.setLineDash([4, 6]);
    cx.beginPath(); cx.moveTo(x, top); cx.lineTo(x, bot); cx.stroke(); cx.setLineDash([]);
  }
  const bh = Math.max(8, Math.min(30, lane * 0.85));
  const te = now - latencyOf(p);
  for (const n of vis) {
    const xa = X(n.t0), xb = X(n.t1) - 3, y = Y(n.pitch) - bh / 2, w = Math.max(bh, xb - xa);
    const gold = n.w === 2, free = n.type === 'F';
    const col = gold ? '#ffd84a' : p.color;
    rr(xa, y, w, bh, bh / 2);
    if (G.hasVideo) { cx.fillStyle = 'rgba(8, 3, 18, 0.62)'; cx.fill(); }   // fondo scuro: la nota si legge anche sopra il video
    cx.fillStyle = free ? 'rgba(255,255,255,0.06)' : hexA(col, 0.16); cx.fill();
    cx.lineWidth = 2.5; cx.strokeStyle = free ? 'rgba(255,255,255,0.35)' : hexA(col, 0.85); cx.stroke();
    if (G.song.isTest && w > 34) {     // nel test scrivo il nome della nota dentro la barra
      cx.font = `700 ${Math.round(Math.min(18, bh * 0.75))}px Outfit`; cx.textAlign = 'center'; cx.textBaseline = 'middle';
      cx.fillStyle = free ? 'rgba(255,255,255,0.7)' : '#fff'; cx.fillText(Engine.noteName(n.pitch), xa + w / 2, y + bh / 2 + 1);
      cx.textAlign = 'start'; cx.textBaseline = 'alphabetic';
    }
    if (p.scorer.tot.get(n)) {
      const ratio = p.scorer.ratio(n);
      const we = Math.min(w, X(Math.min(n.t1, te)) - xa);
      if (we > 2) {
        cx.save(); cx.shadowColor = col; cx.shadowBlur = 8 + 22 * ratio;
        rr(xa, y, Math.max(bh, we), bh, bh / 2);
        cx.fillStyle = hexA(col, 0.25 + 0.75 * ratio); cx.fill(); cx.restore();
      }
    }
  }
  // la tua voce: una scia luminosa
  const tr = p.scorer.trail;
  drawVoice(p, X, Y, vlo, vhi, tA, playX, left);
  // linea di canto
  const beat = (((now - G.S.gap) / (G.S.bm * 4)) % 1 + 1) % 1, pulse = Math.pow(1 - beat, 3);   // batte a tempo
  const grd = cx.createLinearGradient(0, top, 0, bot);
  grd.addColorStop(0, hexA(p.color, 0)); grd.addColorStop(.5, hexA(p.color, 0.65 + 0.35 * pulse)); grd.addColorStop(1, hexA(p.color, 0));
  cx.save(); cx.shadowColor = p.color; cx.shadowBlur = 12 + 14 * pulse; cx.fillStyle = grd; cx.fillRect(playX - 1.5 - pulse, top - 6, 3 + 2 * pulse, bot - top + 12); cx.restore();
  if (p.lastPitch != null && tr.length && te - tr[tr.length - 1].t < 120) {
    const last = tr[tr.length - 1], x = X(last.t), y = Y(Math.max(vlo, Math.min(vhi, last.p)));
    voiceHead(p, x, y);
  }
  for (const sp of p.particles) { cx.globalAlpha = Math.max(0, sp.life); cx.fillStyle = sp.c; cx.beginPath(); cx.arc(sp.x, sp.y, sp.s, 0, 7); cx.fill(); }
  cx.globalAlpha = 1;
  cx.restore();
}
// ----- la voce come scia luminosa -----
// I punti vengono ammorbiditi e uniti con curve; la scia si spezza dove smetti di cantare.
const MINSEG = 2;
function drawVoice(p, X, Y, lo, hi, tFrom, headX, fadeX) {
  const tr = p.scorer.trail;
  if (!tr.length) { p.headY = null; return; }
  let k = tr.length - 1;
  while (k > 0 && tr[k - 1].t >= tFrom) k--;
  const segs = [];
  let cur = null, prev = null, sm = null;
  for (let i = k; i < tr.length; i++) {
    const pt = tr[i];
    // la scia si spezza solo dove smetti di cantare (o su salti enormi): i vocalizzi restano una linea unica
    const gap = prev && (pt.t - prev.t > 90 || Math.abs(pt.p - prev.p) > 7);
    if (!cur || gap) { cur = []; segs.push(cur); sm = pt.p; }
    if (Math.abs(pt.p - sm) > 1.2) sm = pt.p;        // cambio di nota: lo seguo subito
    else sm += (pt.p - sm) * 0.5;                    // piccole oscillazioni: le ammorbidisco
    cur.push({ x: X(pt.t), y: Y(Math.max(lo, Math.min(hi, sm))), hit: pt.hit });
    prev = pt;
  }
  p.headY = cur && cur.length >= MINSEG ? cur[cur.length - 1].y : null;   // la punta segue la curva ammorbidita
  const path = pts => {
    cx.beginPath(); cx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length - 1; i++) { const mx = (pts[i].x + pts[i + 1].x) / 2, my = (pts[i].y + pts[i + 1].y) / 2; cx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my); }
    const l = pts[pts.length - 1]; cx.lineTo(l.x, l.y);
  };
  // la scia sfuma verso il passato
  const fade = (a0, a1, col) => { const g = cx.createLinearGradient(fadeX, 0, headX, 0); g.addColorStop(0, hexA(col, a0)); g.addColorStop(1, hexA(col, a1)); return g; };
  cx.save();
  cx.lineCap = 'round'; cx.lineJoin = 'round';
  // alone colorato
  cx.shadowColor = p.color; cx.shadowBlur = 14;
  cx.strokeStyle = fade(0, 0.55, p.color); cx.lineWidth = 9;
  for (const sg of segs) if (sg.length >= MINSEG) { path(sg); cx.stroke(); }
  cx.shadowBlur = 0;
  // filo centrale: bianco dove sei sulla nota giusta, colorato dove no
  cx.lineWidth = 3;
  for (const sg of segs) {
    if (sg.length < MINSEG) continue;
    let i = 0;
    while (i < sg.length - 1) {
      const hit = sg[i].hit; let j = i + 1;
      while (j < sg.length - 1 && sg[j].hit === hit) j++;
      cx.strokeStyle = hit ? fade(0.1, 1, '#ffffff') : fade(0.05, 0.9, p.color);
      path(sg.slice(i, j + 1)); cx.stroke();
      i = j;
    }
  }
  cx.restore();
}
// la punta della scia: una piccola cometa che pulsa quando prendi la nota
function voiceHead(p, x, y) {
  if (p.headY == null) return;
  y = p.headY;
  if (!isFinite(x) || !isFinite(y)) return;
  p.headX = x; p.headYc = y;
  const r = p.hitting ? 9 : 6;
  const g = cx.createRadialGradient(x, y, 0, x, y, r * 3);
  g.addColorStop(0, p.hitting ? 'rgba(255,255,255,0.95)' : hexA(p.color, 0.9));
  g.addColorStop(0.35, hexA(p.color, 0.55)); g.addColorStop(1, hexA(p.color, 0));
  cx.fillStyle = g; cx.beginPath(); cx.arc(x, y, r * 3, 0, 7); cx.fill();
  cx.fillStyle = '#fff'; cx.beginPath(); cx.arc(x, y, p.hitting ? 3.5 : 2.5, 0, 7); cx.fill();
  if (p.hitting && Math.random() < 0.45) spawn(p, x, y, p.hitGold ? '#ffd84a' : p.color, p.hitGold ? 3 : 1);
}
// ----- giudizio a fine frase, combo, note d'oro -----
const JUDGE = [[0.9, 'Perfetto!', '#ffd84a'], [0.7, 'Ottimo!', null], [0.45, 'Bene', '#ffffff']];
function judgeLines(p, rect, te) {
  const lines = p.track.lines;
  const last = te === Infinity;              // fine canzone: conto anche l'ultima strofa, senza scritte
  while (p.lineIdx < lines.length && te > lines[p.lineIdx].t1 + 150) {
    const L = lines[p.lineIdx++];
    let tot = 0, got = 0, sung = 0, gold = 0;
    for (const n of L.notes) {
      if (!n.w) continue;
      const w = n.w * n.len; tot += w;
      const r = p.scorer.ratio(n); got += w * r;
      if (p.scorer.tot.get(n) && p.scorer.hit.get(n)) sung++;
      if (n.w === 2 && r >= 0.6) gold++;
    }
    if (!tot || !sung) { p.combo = 0; continue; }          // frase non cantata: niente giudizio
    const ratio = got / tot;
    const j = JUDGE.find(x => ratio >= x[0]);
    p.combo = ratio >= 0.7 ? p.combo + 1 : 0;
    p.best = Math.max(p.best, p.combo);
    if (ratio >= 0.9) p.perfect++;
    if (gold) p.golds += gold;
    if (last || (!j && !gold)) continue;
    const color = j ? (j[2] || p.color) : '#ffd84a';
    const sub = [p.combo >= 2 ? `Combo ×${p.combo}` : '', gold ? `★ ${gold > 1 ? gold + ' note d\'oro' : 'Nota d\'oro'}` : ''].filter(Boolean).join('  ·  ');
    popup(rect, j ? j[1] : 'Oro!', sub, color);
    if (ratio >= 0.7 || gold) { p.flash = 1; p.flashColor = gold ? '#ffd84a' : color; }
    if (p.headX != null) spawn(p, p.headX, p.headYc, gold ? '#ffd84a' : color, ratio >= 0.9 || gold ? 28 : 12);
    if (ratio >= 0.9 || gold) sfx.chime(gold ? 1.5 : 1);
  }
}
function popup(rect, text, sub, color) {
  const d = el('div', 'judge', text); d.style.color = color;
  if (sub) d.append(el('small', null, sub));
  Object.assign(d.style, { left: rect.x + rect.w * 0.55 + 'px', top: rect.y + rect.h * 0.12 + 'px' });
  d.addEventListener('animationend', () => d.remove());
  $('laneLabels').append(d);
}

// ----- suoni: campanella per le frasi perfette, applausi alla fine -----
const sfx = {
  chime(k = 1) {
    if (!settings.sfx) return;
    const c = audioCtx(), t = c.currentTime + 0.01, out = c.createGain(); out.gain.value = 0.07; out.connect(c.destination);
    for (const [f, d] of [[1046.5 * k, 0.5], [1568 * k, 0.35], [2093 * k, 0.25]]) {
      const o = c.createOscillator(), g = c.createGain(); o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(1, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
      o.connect(g); g.connect(out); o.start(t); o.stop(t + d + 0.05);
    }
  },
  applause(strength = 1, seconds = 4) {
    if (!settings.sfx || strength <= 0) return;
    const c = audioCtx(), sr = c.sampleRate, n = Math.floor(sr * seconds), buf = c.createBuffer(2, n, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch), claps = Math.floor(seconds * 30 * strength);
      for (let k = 0; k < claps; k++) {
        const start = Math.floor(Math.pow(Math.random(), 0.7) * (n - sr * 0.05)), len = Math.floor(sr * (0.012 + Math.random() * 0.02)), amp = 0.25 + Math.random() * 0.5;
        const fade = 1 - start / n;                                   // gli applausi si spengono piano
        for (let i = 0; i < len; i++) d[start + i] += (Math.random() * 2 - 1) * amp * fade * Math.exp(-i / (sr * 0.004));
      }
    }
    const s = c.createBufferSource(); s.buffer = buf;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1600; bp.Q.value = 0.6;
    const g = c.createGain(); g.gain.value = 0.22 * Math.min(1, strength);
    s.connect(bp); bp.connect(g); g.connect(c.destination); s.start();
  }
};

// ----- coriandoli nei risultati -----
let confettiRun = 0;
function confetti(seconds = 4, alive = () => !$('results').hidden) {
  const run = ++confettiRun;                 // se ne partono altri, questi si fermano (usano lo stesso foglio)
  const cv = $('confetti'), g = cv.getContext('2d'), dpr = window.devicePixelRatio || 1;
  cv.hidden = false; cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const cols = ['#ff2bd6', '#22e4ff', '#b6ff3b', '#ffb02e', '#ffd84a', '#ffffff'];
  const bits = Array.from({ length: 180 }, () => ({ x: Math.random() * innerWidth, y: -20 - Math.random() * innerHeight * 0.6, vx: (Math.random() - 0.5) * 2, vy: 2 + Math.random() * 3,
    r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, w: 6 + Math.random() * 6, h: 8 + Math.random() * 8, c: cols[Math.floor(Math.random() * cols.length)] }));
  const t0 = performance.now();
  const step = () => {
    if (run !== confettiRun) return;
    const el2 = performance.now() - t0;
    g.clearRect(0, 0, innerWidth, innerHeight);
    for (const b of bits) {
      b.x += b.vx + Math.sin((el2 / 400) + b.r) * 0.6; b.y += b.vy; b.r += b.vr;
      g.save(); g.translate(b.x, b.y); g.rotate(b.r); g.fillStyle = b.c; g.globalAlpha = Math.max(0, 1 - Math.max(0, el2 - seconds * 1000 + 800) / 800); g.fillRect(-b.w / 2, -b.h / 2, b.w, b.h * Math.abs(Math.cos(b.r))); g.restore();
    }
    if (el2 < seconds * 1000 && alive()) requestAnimationFrame(step); else { g.clearRect(0, 0, innerWidth, innerHeight); cv.hidden = true; }
  };
  requestAnimationFrame(step);
}
function spawn(p, x, y, c, n) {
  for (let k = 0; k < n; k++) p.particles.push({ x, y, vx: (Math.random() - 0.7) * 3, vy: (Math.random() - 0.5) * 3, life: 1, s: 1.5 + Math.random() * 2.5, c });
  if (p.particles.length > 160) p.particles.splice(0, p.particles.length - 160);
}
function stepParticles(p) {
  for (const s of p.particles) { s.x += s.vx; s.y += s.vy; s.vy += 0.04; s.life -= 0.025; }
  p.particles = p.particles.filter(s => s.life > 0);
}
function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
}
const latencyOf = p => p.kind === 'phone' ? settings.latPhone : settings.latPc;

// ----- testo -----
function renderLyrics(now) {
  const box = $('lyrics');
  const tracks = [...new Set(G.players.map(p => p.track))];
  const key = tracks.map(tr => { const L = lineFor(tr, now); return L ? tr.lines.indexOf(L) : -1; }).join(',');
  if (box.dataset.key !== key) {
    box.dataset.key = key; box.textContent = '';
    tracks.forEach((tr, ti) => {
      const L = lineFor(tr, now);
      const owner = G.players.find(p => p.track === tr);
      const row = el('div', 'lyr'); row.style.setProperty('--c', owner.color);
      if (tracks.length > 1) { const w = el('span', 'who', G.players.filter(p => p.track === tr).map(p => p.name).join(' + ')); row.append(w); }
      row.spans = [];
      if (L) for (const n of L.notes) { const s = el('span', n.w === 2 ? 'g' : n.type === 'F' ? 'f' : null, n.display); row.append(s); row.spans.push([s, n]); }
      box.append(row);
      if (tracks.length === 1) {
        const nx = L ? tr.lines[tr.lines.indexOf(L) + 1] : null;
        const nr = el('div', 'lyr next'); if (nx) for (const n of nx.notes) nr.append(el('span', null, n.display));
        box.append(nr);
      }
    });
  }
  for (const row of box.children) if (row.spans) for (const [s, n] of row.spans) {
    const pr = Math.max(0, Math.min(1, (now - n.t0) / Math.max(1, n.t1 - n.t0)));
    const v = (pr * 100).toFixed(1) + '%';
    if (s.style.getPropertyValue('--p') !== v) s.style.setProperty('--p', v);
  }
  // conto alla rovescia prima di una strofa
  let cd = '';
  if (!G.master.paused) for (const tr of tracks) {
    const L = lineFor(tr, now); if (!L || now >= L.t0) continue;
    const prev = tr.lines[tr.lines.indexOf(L) - 1];
    if (!prev || L.t0 - prev.t1 > 4500) { const sec = Math.ceil((L.t0 - now) / 1000); if (sec <= 3) cd = String(sec); }
  }
  if ($('countdown').textContent !== cd) $('countdown').textContent = cd;
}

// ----- ciclo principale -----
let lastErr = '';
function reportError(where, err) {
  const msg = `${where}: ${err && err.message || err}`;
  if (msg === lastErr) return;
  lastErr = msg;
  console.error(msg, err && err.stack);
  K.logError(msg + '\n' + (err && err.stack || '') + (G ? `\nCanzone: ${G.S.artist} - ${G.S.title}` : ''));
  toast('Si è verificato un errore (' + (err && err.message || err) + '). L\'ho salvato nel file errori.txt.', 6000);
}
window.addEventListener('error', e => reportError('pagina', e.error || e.message));
window.addEventListener('unhandledrejection', e => reportError('promessa', e.reason));
function loop() {
  try { frame(); } catch (err) { reportError('disegno', err); }
  requestAnimationFrame(loop);
}
function frame() {
  frameNo++;
  if (G && current === 'sing') {
    const raw = songTime();                    // posizione che l'app sta mandando alle casse
    const now = raw - settings.latAudio;       // posizione che stai sentendo adesso
    const playing = !G.master.paused && !G.ended;
    // voce di ogni giocatore
    for (const p of G.players) {
      const raw0 = p.kind === 'phone' ? phonePitch(p.id) : p.mic ? micPitch(p.mic) : { p: null, r: 0 };
      const stamp = p.kind === 'phone' ? (phoneData.get(p.id) || {}).at : frameNo;
      if (stamp !== p.lastSeen) { p.lastSeen = stamp; p.stable = p.stab.push(raw0.p); }
      const d = { p: raw0.p == null ? null : p.stable, r: raw0.r };
      p.lastPitch = d.p;
      p.hitting = false;
      if (playing) {
        if (p.diag.length < 60000) p.diag.push([raw, d.p, d.r]);
        const res = p.scorer.update(now - latencyOf(p), d.p, d.r);
        const warn = voiceWarning(p, d, res.note, Math.min(100, raw - (p.warnAt == null ? raw : p.warnAt))); p.warnAt = raw;
        if (p.ui.warn.textContent !== warn) { p.ui.warn.textContent = warn; p.ui.warn.hidden = !warn; }
        p.hitting = res.good; p.hitGold = res.good && res.note && res.note.w === 2;
      }
      stepParticles(p);
    }
    // disegno
    const dpr = window.devicePixelRatio || 1, W = canvas.clientWidth, H = canvas.clientHeight;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
    cx.setTransform(dpr, 0, 0, dpr, 0, 0); cx.clearRect(0, 0, W, H);
    const rects = laneRects();
    G.players.forEach((p, i) => (settings.scroll ? drawLaneScroll : drawLane)(p, rects[i], now));
    if (playing) G.players.forEach((p, i) => judgeLines(p, rects[i], now - latencyOf(p)));
    placeLabels(rects);
    for (const p of G.players) {
      const sc = p.scorer.score().toLocaleString('it-IT');
      if (p.ui.score.textContent !== sc) p.ui.score.textContent = sc;
      const st = p.scorer.streak;
      const cb = p.combo;
      p.ui.combo.textContent = cb >= 5 ? `In fiamme! ×${cb}` : cb >= 2 ? `Combo ×${cb}` : '';
      p.ui.combo.style.opacity = cb >= 2 ? 1 : 0;
    }
    renderLyrics(now);
    // avanzamento e sincronia di base, voce e video
    const dur = G.S.end || G.master.duration || 1;
    $('sProg').style.width = Math.min(100, G.master.currentTime / dur * 100) + '%';
    $('sTime').textContent = fmt(G.master.currentTime) + ' / ' + fmt(dur);
    const vid = $('vid');
    if (!vid.hidden && vid.getAttribute('src')) {
      const target = now / 1000 + G.S.videoGap;       // come UltraStar Deluxe: positivo = il video parte già avanti
      const over = vid.duration && target >= vid.duration - 0.1;      // video più corto della canzone: resta sull'ultima immagine
      if (over) { if (!vid.paused) vid.pause(); }
      else if (playing && target >= 0) { if (vid.paused) vid.play().catch(() => {}); if (Math.abs(vid.currentTime - target) > 0.25) vid.currentTime = target; }
      else if (!playing && !vid.paused) vid.pause();
    }
    if (G.S.end && G.master.currentTime >= G.S.end && playing) finishSong();
  } else if (current === 'home' || current === 'settings') {
    for (const e of document.querySelectorAll('[data-phone]')) { const d = phonePitch(e.dataset.phone); e.textContent = d.p != null ? Engine.noteName(d.p) : '—'; }
    if (micTest) { const d = micPitch(micTest); $('micLevel').style.width = Math.min(100, d.r * 400) + '%'; $('micNote').textContent = d.p != null ? Engine.noteName(d.p) : '—'; }
  }
}

/* ================= RISULTATI ================= */
async function finishSong() {
  if (!G || G.ended) return;
  G.ended = true;
  G.master.pause();
  if (G.song.isTest) { openDiag(); return; }
  logVoice();
  for (const p of G.players) { judgeLines(p, null, Infinity); p.ui.warn.hidden = true; }
  const prima = new Map(G.players.map(p => [p.name, findProfile(p.name)]).filter(x => x[1]).map(([n, pr]) => [n, profileStats(pr)]));
  const res = G.players.map(p => ({ name: p.name, color: p.color, score: p.scorer.score(), perfect: p.perfect, combo: p.best, golds: p.golds }));
  res.sort((a, b) => b.score - a.score);
  const list = scores[G.song.id] || [];
  const best = list.length ? list[0].score : 0;
  for (const r of res) if (r.score > 0) list.push({ name: r.name, score: r.score, date: Date.now() });
  list.sort((a, b) => b.score - a.score);
  scores[G.song.id] = list.slice(0, 10);
  K.setScores(scores);
  const lastNote = G.S.tracks.reduce((m, t) => Math.max(m, t.notes.length ? t.notes[t.notes.length - 1].t1 : 0), 0);
  const prog = recordPerformances(G.song, res, (lastNote / 1000 - (G.startAt || 0)), prima);
  logNight(G.song, res);
  partyAfterSong(res);
  $('rSong').textContent = G.S.artist + ' – ' + G.S.title;
  const box = $('rList'); box.textContent = '';
  res.forEach((r, i) => {
    const row = el('div', 'res' + (i === 0 && res.length > 1 ? ' first' : '')); row.style.color = r.color;
    const mid = el('div');
    const nm = el('div', 'nm', r.name);
    if (r.score > best && i === 0 && r.score > 0) nm.append(el('span', 'new', 'Nuovo record'));
    const stars = Math.round(r.score / 2000);
    mid.append(nm, el('div', 'rt', Engine.rating(r.score)), el('div', 'stars', '★'.repeat(stars) + '☆'.repeat(5 - stars)),
      el('div', 'rstats', `Frasi perfette ${r.perfect}  ·  Combo migliore ×${r.combo}  ·  Note d'oro ${r.golds}`));
    const pg = prog.get(r.name);
    if (pg) {
      const pr = el('div', 'rprof');
      pr.append(el('span', 'rlv' + (pg.levelUp ? ' up' : ''), pg.levelUp ? `Sale al livello ${pg.level.L} · ${pg.level.title}!` : `Livello ${pg.level.L} · ${pg.level.title}`));
      for (const m of pg.medals) { const c = el('span', 'rmedal'); c.append(el('i', null, m.g), document.createTextNode('Nuova medaglia: ' + m.name)); pr.append(c); }
      mid.append(pr);
    }
    const sc = el('div', 'sc', '0');
    row.append(el('div', 'pos', String(i + 1)), mid, sc);
    box.append(row);
    const t0 = performance.now();
    const tick = () => { const k = Math.min(1, (performance.now() - t0) / 1600); sc.textContent = Math.round(r.score * (1 - Math.pow(1 - k, 3))).toLocaleString('it-IT'); if (k < 1) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const nextTurn = partyTurn();
  $('rTurn').hidden = !nextTurn; if (nextTurn) $('rTurn').textContent = 'Tocca a ' + nextTurn;
  $('results').hidden = false; renderQueue(); requestAnimationFrame(() => (nextTurn ? $('rTurn') : queue.length ? $('rNext') : $('rAgain')).focus());
  const top = res[0] ? res[0].score : 0;
  sfx.applause(top >= 8000 ? 1.4 : top >= 6000 ? 1 : top >= 3500 ? 0.6 : top > 0 ? 0.3 : 0, top >= 6000 ? 6 : 4);
  if (top >= 6000 || (top > best && top > 0)) confetti(top >= 8000 ? 6 : 4);
}
function closeResults() { quitSong(); }
$('rAgain').addEventListener('click', restart);
$('rTurn').addEventListener('click', () => { quitSong(); show('party'); });
$('rDiag').addEventListener('click', openDiag);
$('rOther').addEventListener('click', quitSong);

/* ================= TEST E ANALISI TECNICA ================= */
// Esercizio "ascolta e ripeti": l'app suona una nota, poi tu la ricanti nella pausa che segue.
// Mentre suona la nota stai zitto: così capisco anche se il microfono sente le casse.
function exerciseText() {
  const out = ['#TITLE:Test del microfono', '#ARTIST:Karaoke Night', '#BPM:120', '#GAP:2500'];
  const NAMES = ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
  const seq = [[0, 6], [2, 6], [4, 6], [5, 6], [7, 6], [5, 6], [4, 6], [2, 6], [0, 6], [7, 10], [0, 10]];
  let b = 0;
  seq.forEach(([p, len], i) => {
    if (i) out.push(`- ${b}`);
    out.push(`F ${b} ${len} ${p} Ascolta il ${NAMES[((p % 12) + 12) % 12]}`);
    b += len + 2;
    out.push(`: ${b} ${len} ${p}  → canta: la`);
    b += len + 4;
  });
  out.push('E');
  return out.join('\n');
}
async function exerciseAudio(S) {
  const sr = 44100, end = S.tracks[0].notes[S.tracks[0].notes.length - 1].t1 / 1000 + 1.5;
  const oc = new OfflineAudioContext(1, Math.ceil(sr * end), sr);
  const out = oc.createGain(); out.gain.value = 0.7; out.connect(oc.destination);
  const hz = m => 440 * Math.pow(2, (m - 69) / 12);
  const noise = oc.createBuffer(1, sr * 0.05, sr);
  { const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sr * 0.008)); }
  const click = (t, loud) => { const s = oc.createBufferSource(); s.buffer = noise; const g = oc.createGain(); g.gain.value = loud ? 0.9 : 0.45; s.connect(g); g.connect(out); s.start(t); };
  for (const n of S.tracks[0].notes) {
    if (n.type !== 'F') continue;    // nella parte "canta" nessuna melodia: solo il metronomo
    const o = oc.createOscillator(), g = oc.createGain(); o.type = 'triangle'; o.frequency.value = hz(60 + n.pitch);
    const t = n.t0 / 1000, d = (n.t1 - n.t0) / 1000;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.35, t + 0.03); g.gain.setTargetAtTime(0, t + d * 0.9, 0.04);
    o.connect(g); g.connect(out); o.start(t); o.stop(t + d + 0.3);
  }
  const first = S.tracks[0].notes[0].t0 / 1000;
  for (let k = 0, t = first - 2; t < end - 1.2; k++, t += 0.5) click(t, k % 4 === 0);
  return oc.startRendering();
}
async function startTest() {
  const key = $('testSrc').value;
  if (!key) { toast('Collega un telefono o un microfono per fare il test.'); return; }
  toast('Preparo il test…', 1500);
  const text = exerciseText();
  const S = Engine.parse(text);
  const buffer = await exerciseAudio(S);
  const src = sources().find(x => x.key === key);
  stopMicTest();
  await startSong({ id: '__test__', isTest: true, text, buffer, title: 'Test del microfono', artist: 'Karaoke Night', url: {} },
    [{ src: key, name: src && src.kind === 'phone' ? src.name : 'Tu', part: 0 }], 0);
  toast('L\'app suona una nota e tu stai zitto, poi la ripeti cantando "la". Va bene qualsiasi ottava.', 8000);
}

let diagIdx = 0;
function openDiag() {
  if (!G) return;
  diagIdx = 0;
  G.reports = G.players.map(p => Engine.analyze(p.diag, p.track, {
    currentLatency: settings.latAudio + latencyOf(p), tolerance: settings.tol, exercise: !!G.song.isTest, arrivals: p.kind === 'phone' ? arrivals.get(p.id) : null }));
  $('results').hidden = true;
  $('diag').hidden = false;
  renderDiag();
  requestAnimationFrame(() => $('dClose').focus());
}
function closeDiag() {
  $('diag').hidden = true;
  if (G && G.song.isTest) quitSong();
  else if (G && G.ended) { $('results').hidden = false; requestAnimationFrame(() => $('rAgain').focus()); }
}
const pct = x => Math.round(x * 100) + '%';
function verdicts(p, R) {
  const v = [];   // [stato: ok|warn|bad, titolo, testo]
  const unit = p.kind === 'phone' ? 'telefoni' : 'microfono PC';
  if (!R.enough) {
    v.push(['bad', 'Troppo pochi dati', R.voice && R.voice.presence < 0.2
      ? 'Durante le note non ti ho quasi sentito. Controlla che il microfono giusto sia scelto e che non sia disattivato.'
      : 'Ho sentito troppe poche note cantate per un giudizio. Canta "la" sopra tutte le note, anche piano.']);
    return v;
  }
  const L = R.latency, V = R.voice, P = R.pitch;
  // ritardo
  if (!L.reliable) v.push(['warn', 'Ritardo: non chiaro', 'La tua voce non combacia bene con le note a nessun ritardo. Prima sistemiamo volume e intonazione, poi rifai il test.']);
  else {
    const diff = L.best - L.current, micNew = Math.max(0, L.best - settings.latAudio);
    if (Math.abs(diff) <= 40) v.push(['ok', `Ritardo: giusto (${L.current} ms in tutto)`, `Audio ${settings.latAudio} ms + ${unit} ${L.current - settings.latAudio} ms: la tua voce arriva quando deve.`]);
    else v.push(['warn', `Ritardo: meglio ${L.best} ms in tutto`, `Ora è impostato ${L.current} ms in tutto (audio ${settings.latAudio} + ${unit} ${L.current - settings.latAudio}). Con ${L.best} ms avresti preso il ${pct(L.peak)} del tempo sulle note invece del ${pct(L.atCurrent)}. Consiglio: ${unit} a ${micNew} ms.${L.best < settings.latAudio ? ' Il ritardo audio sembra troppo alto: rifai la calibrazione del ritmo.' : ''}`]);
  }
  // volume
  if (V.presence < 0.35) v.push(['bad', 'Volume: ti sento poco', `Durante le note ti ho sentito solo il ${pct(V.presence)} del tempo. Avvicina il microfono alla bocca${p.kind === 'pc' ? ' o alza il volume del microfono nelle impostazioni audio di Windows' : ''}.`]);
  else if (V.peak > 0.75) v.push(['warn', 'Volume: troppo forte', 'In alcuni punti il segnale satura e distorce. Allontana un po\' il microfono o abbassane il volume.']);
  else v.push(['ok', 'Volume: buono', `Ti sento bene durante le note (${pct(V.presence)} del tempo).`]);
  // riconoscimento delle note
  if (V.detection < 0.55) v.push(['bad', 'Riconoscimento: difficile', `Quando canti capisco la nota solo il ${pct(V.detection)} delle volte. Di solito è colpa di rumore, eco o voce soffiata: prova con vocali piene ("la", "o") e con le cuffie.`]);
  else if (V.detection < 0.8) v.push(['warn', 'Riconoscimento: discreto', `Capisco la nota il ${pct(V.detection)} delle volte. Va bene, ma con meno rumore intorno andrebbe meglio.`]);
  else v.push(['ok', 'Riconoscimento: ottimo', `Capisco la nota che canti il ${pct(V.detection)} delle volte.`]);
  // intonazione
  const share = P.notesSung ? P.notesOk / P.notesSung : 0;
  const bias = Math.abs(P.bias) >= 25 ? ` Tendi a cantare un po' ${P.bias > 0 ? 'crescente (più alto)' : 'calante (più basso)'}: in media ${Math.abs(P.bias)} cent.` : '';
  const oct = P.octave ? ` Canti ${Math.abs(P.octave) === 1 ? 'un\'ottava' : Math.abs(P.octave) + ' ottave'} ${P.octave < 0 ? 'sotto' : 'sopra'} lo spartito: va benissimo, il gioco lo accetta.` : '';
  v.push([share >= 0.7 ? 'ok' : share >= 0.4 ? 'warn' : 'bad', `Intonazione: ${P.notesOk} note su ${P.notesSung}`,
    `Hai preso giuste ${P.notesOk} delle ${P.notesSung} note cantate (errore medio ${P.error} cent; 100 cent = un semitono).${bias}${oct}`]);
  // casse nel microfono
  if (R.bleed != null) {
    if (R.bleed > 0.2) v.push(['bad', 'Il microfono sente le casse', `Mentre dovevi stare in silenzio, il microfono ha sentito la musica il ${pct(R.bleed)} del tempo: ti darebbe punti anche senza cantare. Usa le cuffie o abbassa il volume.`]);
    else v.push(['ok', 'Casse: nessun problema', 'Durante l\'ascolto il microfono non ha sentito la musica.']);
  } else if (V.gapPitched > 0.35) {
    v.push(['warn', 'Note nelle pause', `Nelle pause tra le strofe ho sentito note il ${pct(V.gapPitched)} del tempo: o canti anche lì (cori?), o il microfono sente le casse. Con le cuffie il punteggio è più giusto.`]);
  }
  // rete
  if (R.network) {
    const N = R.network;
    if (N.longPauses > 3 || N.interval > 60) v.push(['warn', 'Wi-Fi: a scatti', `I dati dal telefono arrivano ogni ${N.interval} ms, con ${N.longPauses} interruzioni lunghe. Avvicinati al router o tieni il telefono sbloccato con lo schermo acceso.`]);
    else v.push(['ok', 'Wi-Fi: stabile', `I dati dal telefono arrivano regolari (ogni ${N.interval} ms).`]);
  }
  return v;
}
function renderDiag() {
  const p = G.players[diagIdx], R = G.reports[diagIdx];
  $('dSub').textContent = (G.song.isTest ? 'Test del microfono' : G.S.artist + ' – ' + G.S.title) + ' · ' + p.name + ' · ' + (p.kind === 'phone' ? 'telefono' : 'microfono del PC');
  const tabs = $('dTabs'); tabs.textContent = '';
  if (G.players.length > 1) G.players.forEach((q, i) => {
    const c = el('button', 'chip nav' + (i === diagIdx ? ' on' : ''), q.name);
    c.addEventListener('click', () => { diagIdx = i; renderDiag(); });
    tabs.append(c);
  });
  const box = $('dCards'); box.textContent = '';
  for (const [st, title, text] of verdicts(p, R)) {
    const c = el('div', 'dcard ' + st);
    c.append(el('b', null, title), el('p', null, text));
    box.append(c);
  }
  const L = R.latency;
  const canApply = R.enough && L && L.reliable && Math.abs(L.best - L.current) > 40;
  $('dApply').hidden = !canApply;
  if (canApply) $('dApply').textContent = `Usa ${Math.max(0, L.best - settings.latAudio)} ms per ${p.kind === 'phone' ? 'i telefoni' : 'il microfono PC'}`;
  drawCurve(R, p.color);
}
function drawCurve(R, color) {
  const c = $('dCurve'), g = c.getContext('2d'), L = R.latency;
  c.hidden = !L; if (!L) return;             // prima lo mostro, poi lo misuro
  const dpr = window.devicePixelRatio || 1, W = c.clientWidth, H = c.clientHeight;
  c.width = W * dpr; c.height = H * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
  const pl = 44, pr = 14, pt = 12, pb = 28;
  const X = d => pl + (d + 150) / 850 * (W - pl - pr), Y = v => pt + (1 - v / Math.max(0.2, L.peak * 1.15)) * (H - pt - pb);
  g.font = '13px Outfit'; g.fillStyle = 'rgba(255,255,255,.55)'; g.strokeStyle = 'rgba(255,255,255,.1)';
  for (const d of [0, 200, 400, 600]) { g.beginPath(); g.moveTo(X(d), pt); g.lineTo(X(d), H - pb); g.stroke(); g.fillText(d + ' ms', X(d) - 16, H - 8); }
  g.fillText('note prese', 0, pt + 10);
  g.beginPath(); L.curve.forEach(([d, v], i) => (i ? g.lineTo : g.moveTo).call(g, X(d), Y(v)));
  g.strokeStyle = color; g.lineWidth = 2.5; g.shadowColor = color; g.shadowBlur = 10; g.stroke(); g.shadowBlur = 0;
  const mark = (d, col, label) => { g.strokeStyle = col; g.setLineDash([5, 5]); g.beginPath(); g.moveTo(X(d), pt); g.lineTo(X(d), H - pb); g.stroke(); g.setLineDash([]); g.fillStyle = col; g.fillText(label, Math.min(W - 90, X(d) + 6), pt + 12); };
  mark(L.current, 'rgba(255,255,255,.8)', 'adesso');
  if (L.reliable) mark(L.best, '#ffd84a', 'migliore');
}
function reportText() {
  const lines = ['RAPPORTO KARAOKE NIGHT', (G.song.isTest ? 'Test del microfono' : G.S.artist + ' - ' + G.S.title), new Date().toLocaleString('it-IT'), ''];
  G.players.forEach((p, i) => {
    const R = G.reports[i];
    lines.push(`== ${p.name} (${p.kind === 'phone' ? 'telefono' : 'microfono PC'}) ==`);
    for (const [st, t, x] of verdicts(p, R)) lines.push(`[${st === 'ok' ? 'OK' : st === 'warn' ? 'ATTENZIONE' : 'PROBLEMA'}] ${t}: ${x}`);
    if (R.latency) lines.push(`Dati: ritardo attuale ${R.latency.current} ms, migliore ${R.latency.best} ms (affidabile: ${R.latency.reliable ? 'sì' : 'no'}), corrispondenza ${pct(R.latency.atCurrent)} -> ${pct(R.latency.peak)}`);
    if (R.voice) lines.push(`Voce: presenza ${pct(R.voice.presence)}, riconoscimento ${pct(R.voice.detection)}, livello ${R.voice.level.toFixed(3)}, picco ${R.voice.peak.toFixed(3)}, rumore ${R.voice.noise.toFixed(3)}, note nelle pause ${pct(R.voice.gapPitched)}`);
    if (R.pitch) lines.push(`Note: ${R.pitch.notesOk}/${R.pitch.notesSung} giuste su ${R.pitch.notesTotal}, errore medio ${R.pitch.error} cent, tendenza ${R.pitch.bias} cent, ottava ${R.pitch.octave}`);
    if (R.bleed != null) lines.push(`Casse nel microfono: ${pct(R.bleed)}`);
    if (R.network) lines.push(`Rete: intervallo ${R.network.interval} ms, peggiore ${R.network.worst} ms, pause lunghe ${R.network.longPauses}`);
    lines.push(`Impostazioni: difficoltà ${settings.tol}, spartito ${settings.scroll ? 'scorrevole' : 'a pagine'}, frame registrati ${R.frames}`);
    lines.push('');
  });
  return lines.join('\n');
}
$('dClose').addEventListener('click', closeDiag);
$('dApply').addEventListener('click', () => {
  const p = G.players[diagIdx], L = G.reports[diagIdx].latency;
  const mic = Math.max(0, L.best - settings.latAudio);
  if (p.kind === 'phone') settings.latPhone = mic; else settings.latPc = mic;
  saveSettings();
  G.reports.forEach((R, i) => { if (R.latency && G.players[i].kind === p.kind) R.latency.current = settings.latAudio + mic; });
  toast('Fatto: ritardo ' + (p.kind === 'phone' ? 'telefoni' : 'microfono PC') + ' a ' + mic + ' ms');
  renderDiag();
});
$('dCopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(reportText()); toast('Rapporto copiato: incollalo nella chat con Claude.'); }
  catch { toast('Non riesco a copiare: usa "Salva rapporto".'); }
});
$('dSave').addEventListener('click', async () => {
  const f = await K.saveReport(reportText());
  if (f) toast('Rapporto salvato in ' + f, 6000);
});

/* ================= IMPOSTAZIONI ================= */
let micTest = null, setDraw = 0;
function renderTestSources() {
  const ts = $('testSrc'), prev = ts.value; ts.textContent = '';
  for (const src of sources()) { const o = el('option', null, src.label); o.value = src.key; ts.append(o); }
  if ([...ts.options].some(o => o.value === prev)) ts.value = prev;
}
async function renderSettings() {
  const draw = ++setDraw;
  const ul = $('folderList'); ul.textContent = '';
  if (!settings.folders.length) ul.append(el('li', 'muted', 'Nessuna cartella. Aggiungi la cartella songs.'));
  settings.folders.forEach((f, i) => {
    const li = el('li'); li.append(el('span', null, f));
    const rm = el('button', 'btn small nav', 'Togli');
    rm.addEventListener('click', async () => { settings.folders.splice(i, 1); await saveSettings(); renderSettings(); scanLibrary(); });
    li.append(rm); ul.append(li);
  });
  for (const [id, key, unit] of [['latAudio', 'latAudio', ' ms'], ['latPc', 'latPc', ' ms'], ['latPhone', 'latPhone', ' ms'], ['guide', 'guide', '%']]) { $(id).value = settings[key]; $(id + 'V').textContent = settings[key] + unit; }
  $('tol').value = String(settings.tol); $('showVideo').checked = !!settings.video; $('sfx').checked = !!settings.sfx;
  $('scrollMode').value = settings.scroll ? 'scroll' : 'page';
  const devs = await micDevices();
  if (draw !== setDraw) return;              // nel frattempo è ripartito: ci pensa l'altro (niente voci doppie)
  const sel = $('pcMic'); sel.textContent = '';
  if (!devs.length) { const o = el('option', null, 'Microfono predefinito'); o.value = 'default'; sel.append(o); }
  devs.forEach((d, i) => { const o = el('option', null, d.label || 'Microfono ' + (i + 1)); o.value = d.deviceId; sel.append(o); });
  sel.value = settings.pcMic; if (!sel.value && sel.options.length) sel.selectedIndex = 0;
  devices = devs;
  renderTestSources();
}
$('addFolder').addEventListener('click', addFolder);
$('rescan').addEventListener('click', () => scanLibrary());
$('pcMic').addEventListener('change', e => { settings.pcMic = e.target.value; saveSettings(); stopMicTest(); });
for (const [id, unit] of [['latAudio', ' ms'], ['latPc', ' ms'], ['latPhone', ' ms'], ['guide', '%']])
  $(id).addEventListener('input', e => { settings[id] = +e.target.value; $(id + 'V').textContent = e.target.value + unit; saveSettings(); });
$('tol').addEventListener('change', e => { settings.tol = +e.target.value; saveSettings(); });
$('showVideo').addEventListener('change', e => { settings.video = e.target.checked; saveSettings(); });
$('sfx').addEventListener('change', e => { settings.sfx = e.target.checked; saveSettings(); if (settings.sfx) sfx.chime(); });
$('scrollMode').addEventListener('change', e => { settings.scroll = e.target.value === 'scroll'; saveSettings(); });
$('testGo').addEventListener('click', startTest);
$('openLog').addEventListener('click', async () => { const r = await K.openLog(); if (r) toast('Nessun errore registrato finora.'); });
$('micTest').addEventListener('click', async () => {
  if (micTest) { stopMicTest(); return; }
  try {
    const m = await openMic(settings.pcMic);
    if (current !== 'settings') { closeMics(); return; }
    micTest = m; $('micTest').textContent = 'Ferma'; renderSettings(); }
  catch { toast('Non riesco ad aprire il microfono.'); }
});
function stopMicTest() { if (micTest) { closeMics(); micTest = null; } $('micTest').textContent = 'Prova'; $('micLevel').style.width = '0'; $('micNote').textContent = '—'; }

/* ================= CALIBRAZIONE DEL RITARDO AUDIO ================= */
// Suono 4 colpi di avvio e 16 colpi: tu batti a tempo. La differenza tra quando l'app manda il colpo
// e quando lo batti è il tempo che il suono impiega ad arrivarti.
const CAL = { running: false, audio: null, clock: null, first: 0, step: 600, n: 16, taps: [] };
async function calibAudio() {
  const sr = 44100, lead = 1, total = lead + (4 + CAL.n) * CAL.step / 1000 + 1.2;
  const oc = new OfflineAudioContext(1, Math.ceil(sr * total), sr);
  for (let k = 0; k < 4 + CAL.n; k++) {
    const t = lead + k * CAL.step / 1000;
    const o = oc.createOscillator(), g = oc.createGain();
    o.frequency.value = k < 4 ? 1320 : 880; o.type = 'square';
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.5, t + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
    o.connect(g); g.connect(oc.destination); o.start(t); o.stop(t + 0.08);
  }
  CAL.first = (lead + 4 * CAL.step / 1000) * 1000;
  return oc.startRendering();
}
function openCalib() {
  stopMicTest();
  $('cResult').textContent = ''; $('cStart').textContent = 'Inizia'; drawCalibProg();
  $('calib').hidden = false; requestAnimationFrame(() => $('cStart').focus());
}
function closeCalib() {
  CAL.running = false; if (CAL.audio) { CAL.audio.onended = null; CAL.audio.dispose(); CAL.audio = null; }
  $('calib').hidden = true; renderSettings(); requestAnimationFrame(() => $('calibGo').focus());
}
function drawCalibProg() {
  const box = $('cProg'); box.textContent = '';
  for (let k = 0; k < CAL.n; k++) { const i = el('i'); const tp = CAL.taps.find(x => x.k === k); if (tp) i.className = 'ok'; box.append(i); }
}
async function startCalib() {
  CAL.taps = []; drawCalibProg(); $('cResult').textContent = 'Ascolta i primi 4 colpi…';
  if (CAL.audio) CAL.audio.dispose();
  CAL.audio = new StemPlayer(); CAL.audio.add('click', await calibAudio());
  CAL.audio.onended = finishCalib;
  CAL.running = true;
  try { await CAL.audio.play(); } catch { $('cResult').textContent = 'Non riesco a far partire il suono.'; CAL.running = false; return; }
  $('cTap').focus();
}
function calibTap() {
  if (!CAL.running || !CAL.audio) return;
  const b = $('cTap'); b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 90);
  const t = CAL.audio.currentTime * 1000;
  const k = Math.round((t - CAL.first) / CAL.step);
  if (k < 0 || k >= CAL.n || CAL.taps.some(x => x.k === k)) return;
  const off = t - (CAL.first + k * CAL.step);
  if (Math.abs(off) > CAL.step * 0.45) return;
  CAL.taps.push({ k, off }); drawCalibProg();
  if (CAL.taps.length === 1) $('cResult').textContent = 'Così! Continua a tempo…';
}
function finishCalib() {
  CAL.running = false;
  const offs = CAL.taps.map(x => x.off).sort((a, b) => a - b);
  if (offs.length < 8) { $('cResult').textContent = `Ho contato solo ${offs.length} battiti su ${CAL.n}: riprova.`; $('cStart').textContent = 'Riprova'; return; }
  const med = offs[Math.floor(offs.length / 2)];
  const spread = offs.map(o => Math.abs(o - med)).sort((a, b) => a - b)[Math.floor(offs.length / 2)];
  const val = Math.max(0, Math.min(500, Math.round(med / 10) * 10));
  settings.latAudio = val; saveSettings();
  $('cResult').textContent = `Il suono ti arriva circa ${val} ms dopo. Ritardo audio impostato a ${val} ms.` +
    (spread > 45 ? ' I battiti erano un po\' irregolari: se vuoi, rifallo.' : '');
  $('cStart').textContent = 'Rifai';
}
$('calibGo').addEventListener('click', openCalib);
$('cStart').addEventListener('click', startCalib);
$('cClose').addEventListener('click', closeCalib);
$('cTap').addEventListener('pointerdown', e => { e.preventDefault(); calibTap(); });

/* ================= AVVIO ================= */
if (K.isTest) window.__kn = { get G() { return G; } };   // solo per le prove automatiche
$('quitBtn').addEventListener('click', () => K.quit());
(async () => {
  const saved = await K.getSettings();
  settings = { ...DEFAULTS, ...saved };
  if (saved && saved.latAudio == null && (saved.latPc != null || saved.latPhone != null)) {
    // versioni 0.1-0.2.1: un solo ritardo per audio + microfono. Lo divido senza cambiare il totale.
    settings.latPc = Math.max(0, (saved.latPc ?? 120) - settings.latAudio);
    settings.latPhone = Math.max(0, (saved.latPhone ?? 180) - settings.latAudio);
    saveSettings();
  }
  scores = await K.getScores();
  { const pr = await K.getProfiles(); prof = { list: Array.isArray(pr && pr.list) ? pr.list : [], history: Array.isArray(pr && pr.history) ? pr.history : [] }; }
  const cached = await K.cachedLibrary();
  const good = !!(cached && cached.songs && JSON.stringify(cached.folders) === JSON.stringify(settings.folders));
  if (good) { library = cached; moveOldScores(); }
  renderPhones();
  startPhones().then(() => { K.listPhones(); publishLibrary(); publishQueue(); });
  show('home');
  requestAnimationFrame(loop);
  if (!settings.engine2) {
    // dalla 0.5 il motore audio compensa da solo il ritardo della scheda audio: la vecchia calibrazione è troppo alta
    const hadCalib = saved && saved.latAudio != null;
    settings.engine2 = true; saveSettings();
    if (hadCalib) setTimeout(() => toast('Nuovo motore audio: rifai la calibrazione (Impostazioni → Audio) e poi il test del microfono.', 9000), 1200);
  }
  if (settings.folders.length && (!good || cached.old)) scanLibrary({ quiet: good });
})();
}
