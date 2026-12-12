// Pagina del telefono: microfono (nota cantata → PC), telecomando, libreria e coda delle canzoni
'use strict';
{
const $ = id => document.getElementById(id);
const COLORS = ['#ff2bd6', '#22e4ff', '#b6ff3b', '#ffb02e'];
const NAMES = ['Do', 'Do♯', 'Re', 'Re♯', 'Mi', 'Fa', 'Fa♯', 'Sol', 'Sol♯', 'La', 'La♯', 'Si'];
let color = COLORS[0], myName = '', myId = null;
let ws = null, ctx = null, an = null, buf = null, wake = null, timer = 0, toastT = 0;
let songs = [], queue = [], libAsked = false;
const added = new Set();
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

async function startMic() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Questo browser non può usare il microfono. Prova con Chrome o Safari aggiornati.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === 'suspended') await ctx.resume();
  an = ctx.createAnalyser(); an.fftSize = 2048; buf = new Float32Array(an.fftSize);
  ctx.createMediaStreamSource(stream).connect(an);
  clearInterval(timer); timer = setInterval(tick, 20);
  try { wake = await navigator.wakeLock.request('screen'); } catch (e) {}
  $('micOn').hidden = false; $('micOff').hidden = true;
}
function tick() {
  if (!an) return;
  an.getFloatTimeDomainData(buf);
  const d = detect(buf, ctx.sampleRate);
  send({ t: 'p', p: d.p == null ? null : Math.round(d.p * 100) / 100, r: Math.round(d.r * 1000) / 1000 });
  $('note').textContent = d.p != null ? NAMES[((Math.round(d.p) % 12) + 12) % 12] : '—';
  $('ring').style.transform = 'scale(' + (1 + Math.min(0.12, d.r * 0.8)) + ')';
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
  open();
}
function open() {
  ws = new WebSocket('wss://' + location.host);
  ws.onopen = () => { send({ t: 'hello', name: myName, color }); $('state').textContent = 'collegato'; if (libAsked) send({ t: 'lib?' }); };
  ws.onclose = () => { $('state').textContent = 'riconnessione…'; setTimeout(open, 1500); };
  ws.onerror = () => {};
  ws.onmessage = ev => {
    let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (m.t === 'welcome') myId = m.id;
    else if (m.t === 'lib') { songs = m.songs || []; renderSongs(); }
    else if (m.t === 'queue') { queue = m.items || []; renderQueue(); }
    else if (m.t === 'note') toast(m.text);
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
function renderSongs() {
  const q = $('q').value.trim().toLowerCase();
  const list = q ? songs.filter(s => (s.t + ' ' + s.a).toLowerCase().includes(q)) : songs;
  const ul = $('songs'); ul.textContent = '';
  const shown = list.slice(0, 150);
  for (const s of shown) {
    const li = el('li', 'song');
    const art = el('div', 'art');
    if (s.c) { const img = el('img'); img.loading = 'lazy'; img.alt = ''; img.src = '/cover/' + s.i; img.onerror = () => { img.remove(); art.textContent = initials(s.t); }; art.append(img); }
    else art.textContent = initials(s.t);
    const mid = el('div'); mid.append(el('b', null, s.t), el('span', null, s.a));
    const chips = el('div', 'chips');
    if (s.d) chips.append(el('i', null, 'Duetto'));
    if (s.v) chips.append(el('i', null, 'Senza voce'));
    if (chips.children.length) mid.append(chips);
    const add = el('button', 'add' + (added.has(s.i) ? ' done' : ''), added.has(s.i) ? '✓' : '+');
    add.setAttribute('aria-label', 'Metti in coda ' + s.t);
    add.onclick = () => { send({ t: 'enqueue', song: s.i }); added.add(s.i); add.className = 'add done'; add.textContent = '✓'; toast('In coda: ' + s.t); if (navigator.vibrate) navigator.vibrate(15); };
    li.append(art, mid, add);
    ul.append(li);
  }
  $('songsHint').textContent = !songs.length ? 'Nessuna canzone: sul PC scegli la cartella delle canzoni.'
    : !list.length ? 'Nessuna canzone trovata.'
    : list.length > shown.length ? `Ne vedi ${shown.length} su ${list.length}: scrivi qualcosa per cercare.` : '';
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

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'visible' && an) { try { wake = await navigator.wakeLock.request('screen'); } catch (e) {} if (ctx && ctx.state === 'suspended') ctx.resume(); }
});
}
