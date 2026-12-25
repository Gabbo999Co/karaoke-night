// Pagina del telefono: microfono (nota cantata → PC), telecomando, libreria e coda delle canzoni
'use strict';
{
const $ = id => document.getElementById(id);
const COLORS = ['#ff2bd6', '#22e4ff', '#b6ff3b', '#ffb02e'];
const NAMES = ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
let color = COLORS[0], myName = '', myId = null;
let ws = null, ctx = null, an = null, buf = null, wake = null, timer = 0, toastT = 0;
let songs = [], queue = [], libAsked = false;
let marks = [], asked = null, stream = null, closed = false;
// codice di questo telefono: se cade la linea, il PC lo riconosce e gli ridà lo stesso posto (anche a metà canzone)
let uid = '';
const newUid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
try { uid = localStorage.getItem('kn-uid') || ''; if (!uid) localStorage.setItem('kn-uid', uid = newUid()); } catch (e) { uid = newUid(); }
try { $('name').value = localStorage.getItem('kn-name') || ''; color = localStorage.getItem('kn-color') || color; } catch (e) {}

function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 2600); }
function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }

for (const c of COLORS) {
  const b = el('button'); b.style.setProperty('--k', c); b.setAttribute('aria-label', 'Colore');
  if (c === color) b.className = 'on';
  b.onclick = () => { color = c; for (const x of $('colors').children) x.classList.toggle('on', x === b); };
  $('colors').append(b);
}

// ---------- rilevamento della nota (come sul PC) ----------
function detect(buf, sr) {
  let r = 0; for (let i = 0; i < buf.length; i++) r += buf[i] * buf[i];
  r = Math.sqrt(r / buf.length); if (r < 0.01) return { p: null, r };
  const N = buf.length, th = 0.2; let a = 0, b = N - 1;
  for (let i = 0; i < N / 2; i++) if (Math.abs(buf[i]) < th) { a = i; break; }
  for (let i = 1; i < N / 2; i++) if (Math.abs(buf[N - i]) < th) { b = N - i; break; }
  const x = buf.subarray(a, b), n = x.length;
  const minLag = Math.floor(sr / 1100), maxLag = Math.min(n - 2, Math.floor(sr / 65));
  if (maxLag <= minLag) return { p: null, r };
  const c = new Float32Array(maxLag + 2);
  for (let lag = 0; lag <= maxLag + 1; lag++) { let s = 0; for (let i = 0; i < n - lag; i++) s += x[i] * x[i + lag]; c[lag] = s; }
  let d = 0; while (d < maxLag && c[d] > c[d + 1]) d++;
  let best = -1, bv = -Infinity;
  for (let i = Math.max(d, minLag); i <= maxLag; i++) if (c[i] > bv) { bv = c[i]; best = i; }
  if (best <= 0 || bv < c[0] * 0.3) return { p: null, r };
  const x1 = c[best - 1], x2 = c[best], x3 = c[best + 1], A = (x1 + x3 - 2 * x2) / 2, B = (x3 - x1) / 2;
  let T = A ? best - B / (2 * A) : best;
  if (!isFinite(T) || Math.abs(T - best) > 1) T = best;
  const p = 69 + 12 * Math.log2(sr / T / 440) - 60;
  return { p: isFinite(p) ? p : null, r };
}

// ---------- microfono che si ripara da solo ----------
// Dopo qualche minuto un telefono può: spegnere lo schermo, dare il microfono a un'altra app, sospendere l'audio,
// perdere il Wi-Fi senza accorgersene. Un controllo al secondo se ne accorge, rimedia e lo dice al PC.
let src = null, wantMic = false, paused = false, micBusy = false, micBad = '', tries = 0, nextTry = 0, lastClock = -1, clockAt = 0, soundAt = 0, zeroFix = 0;
const now = () => performance.now(), wait = ms => new Promise(r => setTimeout(r, ms));
let notes = [];                                   // cose successe, da scrivere nel registro del PC (anche se ora è scollegato)
function report(text) { notes.push(text); if (notes.length > 30) notes.shift(); flushNotes(); }
function flushNotes() { while (notes.length && ws && ws.readyState === 1 && myId) send({ t: 'log', text: notes.shift() }); }

async function startMic() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Questo browser non può usare il microfono. Prova con Chrome o Safari aggiornati.');
  await connectMic(true);
  wantMic = true; tries = 0; zeroFix = 0;
  micState('');
  keepAwake();
  $('micOn').hidden = false; $('micOff').hidden = true;
}
async function connectMic(fresh) {
  if (stream) stream.getTracks().forEach(t => { t.onended = null; t.stop(); });
  if (src) { try { src.disconnect(); } catch (e) {} src = null; }
  if (fresh && ctx) { ctx.close().catch(() => {}); ctx = null; an = null; }
  stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
  if (!ctx || ctx.state === 'closed') { ctx = new (window.AudioContext || window.webkitAudioContext)(); an = null; }
  if (ctx.state !== 'running') await Promise.race([ctx.resume().catch(() => {}), wait(800)]);
  if (!an) { an = ctx.createAnalyser(); an.fftSize = 2048; buf = new Float32Array(an.fftSize); }
  src = ctx.createMediaStreamSource(stream);      // tenuto in una variabile: alcuni browser altrimenti lo buttano via dopo un po'
  src.connect(an);
  stream.getTracks()[0].onended = () => { report('microfono chiuso dal telefono (chiamata o altra app?)'); nextTry = 0; };
  lastClock = -1; clockAt = soundAt = now();
}
function micState(why) {
  if (why === micBad) return;
  micBad = why; send({ t: 'mic', s: why ? 'dead' : 'ok' });
  $('ring').classList.toggle('bad', !!why);
  if (why) { report('microfono fermo: ' + why); toast('Il microfono si è fermato: lo riavvio…'); } else if (myId) report('microfono attivo');
}
function watchMic(t) {
  if (!wantMic || micBusy) return;
  keepAwake();
  const track = stream && stream.getAudioTracks()[0];
  if (ctx && ctx.state !== 'running' && ctx.state !== 'closed') { if (!paused) report('audio sospeso dal telefono (' + ctx.state + '): lo riattivo'); paused = true; ctx.resume().catch(() => {}); }
  else paused = false;
  const why = !track || track.readyState === 'ended' ? 'chiuso dal telefono'
    : t - clockAt > 2500 ? 'audio sospeso (' + (ctx ? ctx.state : '-') + ')'
    : t - soundAt > (track.muted ? 2500 : 8000) ? 'silenzio totale' + (track.muted ? ' (tolto dal sistema)' : '') : '';
  if (!why) { micState(''); tries = 0; if (t - soundAt < 1500) zeroFix = 0; return; }
  micState(why);
  if (document.visibilityState !== 'visible' || t < nextTry) return;
  // silenzio totale con il microfono aperto: può essere un telefono che azzera i rumori, quindi insisto poco
  if (why === 'silenzio totale' && ++zeroFix > 2) { nextTry = t + 30000; zeroFix = 1; }
  else nextTry = t + Math.min(12000, 2500 * (tries + 1));
  micBusy = true;
  connectMic(++tries >= 2).then(() => report('microfono riavviato (tentativo ' + tries + ')'), e => report('riavvio non riuscito: ' + (e && (e.name || e.message)))).finally(() => { micBusy = false; });
}
// schermo sempre acceso: alcuni telefoni tolgono il permesso (batteria bassa, risparmio energetico), quindi lo richiedo
let awakeAsk = false, awakeNext = 0, awakeSaid = null;
function awakeText(on) {
  if (on === awakeSaid) return; awakeSaid = on;
  $('awake').textContent = on ? 'Lo schermo resta acceso da solo: non bloccare il telefono.' : 'Questo telefono può spegnere lo schermo da solo: nelle impostazioni dello schermo allunga lo spegnimento automatico, e togli il risparmio energetico.';
  $('awake').classList.toggle('bad', !on); report(on ? 'schermo tenuto acceso' : 'il telefono non lascia tenere acceso lo schermo');
}
function keepAwake() {
  const t = now();
  if (awakeAsk || (wake && !wake.released) || t < awakeNext || document.visibilityState !== 'visible') return;
  if (!navigator.wakeLock) { awakeText(false); awakeNext = Infinity; return; }
  awakeAsk = true; awakeNext = t + 5000;
  navigator.wakeLock.request('screen').then(w => { wake = w; awakeText(true); }, () => awakeText(false)).finally(() => { awakeAsk = false; });
}
function tick() {
  if (!an || !wantMic) return;
  an.getFloatTimeDomainData(buf);
  const t = now(), d = detect(buf, ctx.sampleRate);
  if (ctx.currentTime !== lastClock) { lastClock = ctx.currentTime; clockAt = t; if (d.r > 1e-6) soundAt = t; }
  else if (t - clockAt > 300) { d.p = null; d.r = 0; }         // audio fermo: non ripeto l'ultima nota all'infinito
  if (!ws || ws.bufferedAmount < 20000) send({ t: 'p', p: d.p == null ? null : Math.round(d.p * 100) / 100, r: Math.round(d.r * 1000) / 1000 });
  $('note').textContent = d.p != null ? NAMES[((Math.round(d.p) % 12) + 12) % 12] : '—';
  $('ring').style.transform = 'scale(' + (1 + Math.min(0.12, d.r * 0.8)) + ')';
}
// Il ritmo lo dà un "worker": i timer normali rallentano a uno al secondo se lo schermo si spegne, lui no.
let beatAt = 0, watchAt = 0, clockOn = false;
function beat() {
  const t = now(); if (t - beatAt < 12) return; beatAt = t;
  tick();
  if (t - watchAt > 1000) { watchAt = t; watchMic(t); watchLine(t); }
}
function startClock() {
  if (clockOn) return; clockOn = true;
  try { new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 20)'], { type: 'text/javascript' }))).onmessage = beat; } catch (e) {}
  setInterval(() => { if (now() - beatAt > 100) beat(); }, 20);          // riserva, se il worker non parte
}

// ---------- collegamento ----------
async function join(withMic) {
  $('err').hidden = true;
  myName = $('name').value.trim() || 'Cantante';
  try { localStorage.setItem('kn-name', myName); localStorage.setItem('kn-color', color); } catch (e) {}
  if (withMic) {
    try { await startMic(); }
    catch (e) { $('err').textContent = e.message && e.message.includes('browser') ? e.message : 'Serve il permesso per il microfono. Controlla le impostazioni del browser, oppure entra "solo per scegliere le canzoni".'; $('err').hidden = false; return; }
  } else { $('micOn').hidden = true; $('micOff').hidden = false; }
  document.body.style.setProperty('--c', color);
  $('join').hidden = true; $('app').hidden = false; $('who').textContent = myName;
  startClock();
  open();
}
let openT = 0, openedAt = 0, heardAt = 0, pingAt = 0;
// Se il Wi-Fi cade di colpo il telefono può credersi collegato anche per minuti: chiedo al PC "ci sei?" e, se tace, rifaccio il collegamento.
function watchLine(t) {
  if (closed || !ws) return;
  if (ws.readyState === 1) {
    if (t - heardAt > 5000) { $('state').textContent = 'riconnessione…'; open(); report('il PC non rispondeva da 5 secondi (Wi-Fi caduto?): mi sono ricollegato'); return; }
    if (t - pingAt > 1400) { pingAt = t; send({ t: 'ping' }); }
  } else if (ws.readyState === 0 && t - openedAt > 5000) open();
}
function open() {
  clearTimeout(openT); openedAt = heardAt = now();
  if (ws) { ws.onclose = ws.onmessage = null; try { ws.close(); } catch (e) {} }
  ws = new WebSocket('wss://' + location.host);
  ws.onopen = () => { send({ t: 'hello', name: myName, color, uid }); heardAt = now(); $('state').textContent = 'collegato'; if (libAsked) send({ t: 'lib?' }); };
  ws.onclose = ev => {
    if (ev.code === 4001) { closed = true; $('state').textContent = 'aperto in un\'altra scheda'; return; }
    $('state').textContent = 'riconnessione…'; openT = setTimeout(open, 1000);
  };
  ws.onerror = () => {};
  ws.onmessage = ev => {
    heardAt = now();
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.t === 'welcome') { myId = m.id; if (wantMic) send({ t: 'mic', s: micBad ? 'dead' : 'ok' }); flushNotes(); }
    else if (m.t === 'lib') { songs = m.songs || []; renderSongs(); }
    else if (m.t === 'queue') { queue = m.items || []; renderQueue(); markSongs(); }
    else if (m.t === 'note') { asked = null; toast(m.text); }
  };
}
$('go').onclick = () => join(true);
$('goNoMic').onclick = () => join(false);
$('micStart').onclick = async () => { try { await startMic(); } catch (e) { toast('Serve il permesso per il microfono.'); } };
for (const b of document.querySelectorAll('[data-k]')) b.onclick = () => { send({ t: 'key', key: b.dataset.k }); if (navigator.vibrate) navigator.vibrate(10); };

// ---------- schede ----------
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => {
  for (const x of document.querySelectorAll('[data-tab]')) x.classList.toggle('on', x === b);
  for (const id of ['pMic', 'pSongs', 'pQueue']) $(id).hidden = id !== b.dataset.tab;
  if (b.dataset.tab === 'pSongs' && !libAsked) { libAsked = true; send({ t: 'lib?' }); $('songsHint').textContent = 'Carico le canzoni…'; }
  window.scrollTo(0, 0);
};

// ---------- canzoni ----------
const initials = t => (t || '?').split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase();
const plain = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[’‘`´]/g, "'").toLowerCase();
const inQueue = s => queue.some(q => q.phone && q.phone === myId && q.title === s.t && q.artist === s.a);
// la spunta segue la coda vera: torna "+" quando la canzone è stata cantata o tolta
function markSongs() {
  for (const [s, b] of marks) { const on = inQueue(s); b.className = 'add' + (on ? ' done' : ''); b.textContent = on ? '✓' : '+'; }
  if (asked && inQueue(asked)) { toast('In coda: ' + asked.t); asked = null; }
}
function renderSongs() {
  const q = plain($('q').value).split(/\s+/).filter(Boolean);
  const list = q.length ? songs.filter(s => { const h = plain(s.t + ' ' + s.a); return q.every(w => h.includes(w)); }) : songs;
  const ul = $('songs'); ul.textContent = ''; marks = [];
  const shown = list.slice(0, 150);
  for (const s of shown) {
    const li = el('li', 'song');
    const art = el('div', 'art');
    if (s.c) { const img = el('img'); img.loading = 'lazy'; img.alt = ''; img.src = '/cover/' + s.i; img.onerror = () => { img.remove(); art.textContent = initials(s.t); }; art.append(img); }
    else art.textContent = initials(s.t);
    const mid = el('div'); mid.append(el('b', null, s.t), el('span', null, s.a));
    const chips = el('div', 'chips');
    if (s.d) chips.append(el('i', null, 'Duetto'));
    if (chips.children.length) mid.append(chips);
    const add = el('button', 'add', '+'); marks.push([s, add]);
    add.setAttribute('aria-label', 'Metti in coda ' + s.t);
    add.onclick = () => {
      if (inQueue(s)) { toast('È già in coda.'); return; }
      if (!ws || ws.readyState !== 1) { toast('Non sono collegato al PC: riprovo tra un attimo.'); return; }
      asked = s; send({ t: 'enqueue', song: s.i }); if (navigator.vibrate) navigator.vibrate(15);
    };
    li.append(art, mid, add);
    ul.append(li);
  }
  $('songsHint').textContent = !songs.length ? 'Nessuna canzone: sul PC scegli la cartella delle canzoni.'
    : !list.length ? 'Nessuna canzone trovata.'
    : list.length > shown.length ? `Ne vedi ${shown.length} su ${list.length}: scrivi qualcosa per cercare.` : '';
  markSongs();
}
$('q').addEventListener('input', renderSongs);

// ---------- coda ----------
function renderQueue() {
  const ul = $('queue'); ul.textContent = '';
  queue.forEach((it, k) => {
    const mine = it.phone && it.phone === myId;
    const li = el('li', 'qitem' + (mine ? ' mine' : ''));
    const mid = el('div'); mid.append(el('b', null, it.title), el('span', null, (it.artist ? it.artist + ' · ' : '') + 'da ' + it.by));
    li.append(el('span', 'n', String(k + 1)), mid);
    if (mine) { const rm = el('button', 'rm', 'Togli'); rm.onclick = () => send({ t: 'unqueue', entry: it.entry }); li.append(rm); } else li.append(el('span'));
    ul.append(li);
  });
  $('queueHint').hidden = queue.length > 0;
  $('qBadge').hidden = !queue.length; $('qBadge').textContent = queue.length;
}

// torno sulla pagina dopo aver bloccato il telefono: riaccendo microfono e collegamento senza aspettare
document.addEventListener('visibilitychange', () => {
  if ($('app').hidden) return;
  if (document.visibilityState !== 'visible') { report('schermo spento o pagina in secondo piano'); return; }
  report('pagina di nuovo visibile');
  if (closed || !ws || ws.readyState > 1) { closed = false; open(); }
  awakeNext = nextTry = 0; watchAt = 0;
});
window.addEventListener('online', () => { if (!$('app').hidden && !closed) open(); });
}
