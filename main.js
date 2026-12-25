// Karaoke Night - processo principale (finestra, file, server per i telefoni)
const { app, BrowserWindow, ipcMain, dialog, session, shell, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const https = require('https');
const { pathToFileURL } = require('url');

let win = null;
// modalità di prova (solo per lo sviluppo): microfono finto e dati separati
if (process.env.KN_TEST) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  if (process.env.KN_DATA) app.setPath('userData', process.env.KN_DATA);
}
// Una sola finestra alla volta: due copie aperte insieme si rovinerebbero a vicenda i salvataggi e i telefoni.
const isMain = (process.env.KN_TEST && !process.env.KN_LOCK) || app.requestSingleInstanceLock();
if (!isMain) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
const DATA = () => app.getPath('userData');
const SETTINGS_FILE = () => path.join(DATA(), 'impostazioni.json');
const SCORES_FILE = () => path.join(DATA(), 'record.json');
const PROFILES_FILE = () => path.join(DATA(), 'cantanti.json');
const LIBRARY_FILE = () => path.join(DATA(), 'libreria.json');

// ---------- utilità file ----------
// Se un file è illeggibile (spento il PC mentre salvava, disco pieno…) si usa la copia di riserva,
// e quello rovinato viene messo da parte invece di essere sovrascritto.
async function readJson(file, fallback) {
  let raw;
  try { raw = await fsp.readFile(file, 'utf8'); } catch { raw = null; }
  if (raw != null) {
    try { return JSON.parse(raw); } catch { try { await fsp.copyFile(file, file + '.rovinato'); } catch {} }
  }
  try { return JSON.parse(await fsp.readFile(file + '.riserva', 'utf8')); } catch { return fallback; }
}
// I salvataggi dello stesso file vanno in fila, uno alla volta: se ne arrivano tanti insieme conta l'ultimo.
const saving = new Map();     // file -> { next, run }
const backedUp = new Set();
const pause = ms => new Promise(r => setTimeout(r, ms));
function writeJson(file, data) {
  let q = saving.get(file);
  if (!q) saving.set(file, q = { next: null, run: null });
  q.next = JSON.stringify(data, null, 1);
  if (!q.run) q.run = (async () => {
    let failed = null;
    try {
      while (q.next != null) {
        const text = q.next; q.next = null;
        try { await saveText(file, text); failed = null; } catch (e) { failed = e; }
      }
    } finally { q.run = null; }
    if (failed) throw failed;
  })();
  return q.run;
}
async function saveText(file, text) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  if (!backedUp.has(file)) {      // una volta per ogni avvio: copia di riserva dell'ultimo file buono
    backedUp.add(file);
    try { JSON.parse(await fsp.readFile(file, 'utf8')); await fsp.copyFile(file, file + '.riserva'); } catch {}
  }
  const tmp = file + '.tmp';
  const h = await fsp.open(tmp, 'w');
  try { await h.writeFile(text); await h.sync(); } finally { await h.close(); }
  for (let k = 0; ; k++) {        // su Windows l'antivirus può tenere occupato il file per un attimo
    try { await fsp.rename(tmp, file); return; }
    catch (e) { if (k >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e; await pause(40 * (k + 1)); }
  }
}
// prima di chiudere aspetto che i salvataggi siano finiti
let flushed = false;
app.on('before-quit', e => {
  const runs = [...saving.values()].map(q => q.run).filter(Boolean);
  if (flushed || !runs.length) return;
  e.preventDefault();
  Promise.race([Promise.allSettled(runs), pause(3000)]).then(() => { flushed = true; app.quit(); });
});
function decode(buf) {
  const utf = buf.toString('utf8');
  if (!utf.includes('�')) return utf.replace(/^﻿/, '');
  return buf.toString('latin1');           // file vecchi in CP1252
}
function headers(text) {
  const h = {};
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.startsWith('#')) { if (raw.trim()) break; continue; }
    const i = raw.indexOf(':');
    if (i > 1) h[raw.slice(1, i).trim().toUpperCase()] = raw.slice(i + 1).trim();
  }
  return h;
}

// ---------- basi senza voce riconosciute dal nome del file ----------
// Esempi: "Canzone (Instrumental).mp3", "instrumental.mp3", "Canzone [instr].mp3", "no_vocals.wav" (Demucs),
// "Canzone (Vocals).mp3", "vocals.wav". Così basta mettere nella cartella i file creati da UVR o Demucs.
const AUDIO_EXT = /\.(mp3|ogg|m4a|opus|wav|flac|aac)$/i;
const RX_INSTR = /instrumental|[\(\[\s_-]instr[\)\]\s_.-]|no[\s_-]?vocals?|karaoke|senza[\s_-]?voce/i;
const RX_VOCALS = /(^|[\s_\-\(\[])(vocals?)([\s_\-\)\].]|$)/i;
function guessStem(files, dir, kind, main) {
  const mainName = main ? path.basename(main).toLowerCase() : '';
  const list = files.filter(f => AUDIO_EXT.test(f) && f.toLowerCase() !== mainName);
  const hit = kind === 'instr'
    ? list.find(f => RX_INSTR.test(f))
    : list.find(f => RX_VOCALS.test(f) && !RX_INSTR.test(f));
  return hit ? path.join(dir, hit) : null;
}

const LIB_VERSION = 2;      // se cambia, all'avvio la libreria salvata viene riletta da sola
// ---------- scansione della cartella delle canzoni ----------
async function scanFolder(root, onProgress, maxDepth = 8) {
  const songs = [];
  let seen = 0;
  async function walk(dir, depth) {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    const files = entries.filter(e => e.isFile()).map(e => e.name);
    // "ultime aggiunte": conta quando è arrivata la cartella della canzone, non l'ultima modifica del testo
    let dirBorn = 0;
    if (depth > 0 && files.filter(f => /\.txt$/i.test(f)).length === 1) { try { dirBorn = (await fsp.stat(dir)).birthtimeMs || 0; } catch {} }
    const lower = new Map(files.map(f => [f.toLowerCase(), f]));
    const find = name => {
      if (!name) return null;
      const f = lower.get(name.toLowerCase().replace(/\\/g, '/').split('/').pop());
      return f ? path.join(dir, f) : null;
    };
    for (const f of files) {
      if (!/\.txt$/i.test(f)) continue;
      const full = path.join(dir, f);
      try {
        const stat = await fsp.stat(full);
        if (stat.size > 2_000_000) continue;
        const text = decode(await fsp.readFile(full));
        const h = headers(text);
        if (!h.BPM || !(h.TITLE || h.ARTIST)) continue;
        const firstAudio = files.find(x => AUDIO_EXT.test(x) && !RX_INSTR.test(x) && !RX_VOCALS.test(x)) || files.find(x => AUDIO_EXT.test(x));
        const audio = find(h.AUDIO) || find(h.MP3) || (firstAudio ? path.join(dir, firstAudio) : null) ||
          find(h.VIDEO);
        if (!audio) continue;
        const imgs = files.filter(x => /\.(jpe?g|png|webp)$/i.test(x));
        const noCover = 'COVER' in h && !h.COVER;         // "#COVER:" vuoto = copertina tolta apposta
        const cover = noCover ? null : find(h.COVER) || (imgs.find(x => /\[co\]|cover/i.test(x)) ? path.join(dir, imgs.find(x => /\[co\]|cover/i.test(x))) : null);
        const video = find(h.VIDEO) || (() => { const v = files.find(x => /\.(mp4|webm|m4v|mov|mkv)$/i.test(x)); return v ? path.join(dir, v) : null; })();
        songs.push({
          id: full,
          txt: full,
          title: h.TITLE || f.replace(/\.txt$/i, ''),
          artist: h.ARTIST || '',
          year: h.YEAR || '',
          language: h.LANGUAGE || '',
          genre: h.GENRE || '',
          duet: /^P\s*[12]/m.test(text),
          audio, cover,
          video: video && /\.(mp4|webm|mkv|m4v|mov|avi)$/i.test(video) ? video : null,
          instrumental: find(h.INSTRUMENTAL) || guessStem(files, dir, 'instr', audio),
          vocals: find(h.VOCALS) || guessStem(files, dir, 'vocals', audio),
          preview: parseFloat((h.PREVIEWSTART || '').replace(',', '.')) || null,
          added: dirBorn || stat.birthtimeMs || stat.mtimeMs
        });
        const s = songs[songs.length - 1];
        s.url = {};
        for (const k of ['audio', 'cover', 'video', 'instrumental', 'vocals']) s.url[k] = s[k] ? pathToFileURL(s[k]).href : null;
      } catch { /* file illeggibile: lo saltiamo */ }
      if (++seen % 50 === 0 && onProgress) onProgress(seen);
    }
    if (depth < maxDepth) for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.')) await walk(path.join(dir, e.name), depth + 1);
  }
  await walk(root, 0);
  return songs;
}

// ---------- server per i telefoni-microfono ----------
let phoneServer = null, phoneInfo = null, phoneStarting = null;
const phones = new Map();   // id -> { ws, name, color }
let phoneLib = { songs: [], covers: [] };   // libreria per i telefoni (solo titoli, artisti e copertine)
let phoneQueue = [];                         // coda delle canzoni, decisa dalla finestra principale
const sendAll = msg => { const s = JSON.stringify(msg); for (const p of phones.values()) try { p.ws.send(s); } catch {} };

// Indirizzi del PC nella rete di casa, dal più probabile al meno probabile.
// Le schede virtuali (Hyper-V, WSL, VPN, VirtualBox…) finiscono in fondo: il telefono non le raggiunge.
function lanAddresses() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal || /^169\.254\./.test(a.address)) continue;
      let score = 0;
      if (/^192\.168\./.test(a.address)) score += 3;
      if (/^10\./.test(a.address)) score += 2;
      if (/^172\.(1[6-9]|2\d|3[01])\./.test(a.address)) score += 1;
      if (/wi-?fi|wlan|wireless|ethernet|lan/i.test(name)) score += 1;
      if (/vmware|virtual|vbox|hyper-v|vethernet|wsl|docker|loopback|tailscale|zerotier|vpn|tap|tun|bluetooth|npcap|hamachi|radmin/i.test(name)) score -= 6;
      list.push({ address: a.address, name, score });
    }
  }
  list.sort((x, y) => y.score - x.score);
  return list.length ? list : [{ address: '127.0.0.1', name: 'locale', score: -9 }];
}
const lanAddress = () => lanAddresses()[0].address;

async function certificate() {
  const file = path.join(DATA(), 'certificato.json');
  const saved = await readJson(file, null);
  if (saved && saved.cert && saved.private) return saved;
  const selfsigned = require('selfsigned');
  const pems = await Promise.resolve(selfsigned.generate([{ name: 'commonName', value: 'Karaoke Night' }], { days: 3650, keySize: 2048 }));
  const out = { cert: pems.cert, private: pems.private };
  await writeJson(file, out);
  return out;
}

const PHONE_DIR = path.join(__dirname, 'phone');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.ttf': 'font/ttf', '.png': 'image/png', '.json': 'application/json' };

// indirizzo e codice QR: se il PC cambia rete (o si accende prima del Wi-Fi) vanno rifatti
async function refreshPhoneInfo(port) {
  const QR = require('qrcode');
  const list = lanAddresses(), url = `https://${list[0].address}:${port}`;
  if (!phoneInfo || phoneInfo.url !== url) phoneInfo = { url, port, qr: await QR.toDataURL(url, { margin: 1, width: 360, color: { dark: '#12002b', light: '#ffffff' } }) };
  phoneInfo.all = list.map(a => ({ url: `https://${a.address}:${port}`, name: a.name }));
  return phoneInfo;
}
function startPhoneServer(port) {
  if (phoneServer) return refreshPhoneInfo(phoneInfo.port);
  if (!phoneStarting) phoneStarting = openPhoneServer(port).finally(() => { phoneStarting = null; });
  return phoneStarting;
}
// registro dei telefoni: se la voce sparisce, qui c'è scritto quando e perché
let phoneLogRun = Promise.resolve();
function logPhone(text) {
  const file = path.join(DATA(), 'telefoni.txt'), line = `[${new Date().toLocaleString('it-IT')}] ${text}\n`;
  phoneLogRun = phoneLogRun.then(async () => {
    try { if ((await fsp.stat(file)).size > 300000) { const old = await fsp.readFile(file, 'utf8'); await fsp.writeFile(file, old.slice(-150000)); } } catch {}
    await fsp.appendFile(file, line);
  }).catch(() => {});
  return phoneLogRun;
}
const phoneIds = new Map();    // codice del telefono -> id: se cade la linea e si ricollega resta lo stesso
let nextPhone = 1;
async function openPhoneServer(port) {
  const { WebSocketServer } = require('ws');
  const pems = await certificate();
  const server = https.createServer({ key: pems.private, cert: pems.cert }, async (req, res) => {
    let p;
    try { p = decodeURIComponent((req.url || '/').split('?')[0]); } catch { res.writeHead(400); return res.end(); }
    const cm = p.match(/^\/cover\/(\d+)$/);
    if (cm) {
      const file = phoneLib.covers[+cm[1]];
      if (!file) { res.writeHead(404); return res.end(); }
      try {
        const data = await fsp.readFile(file);
        const ext = path.extname(file).toLowerCase();
        res.writeHead(200, { 'Content-Type': ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg', 'Cache-Control': 'max-age=3600' });
        return res.end(data);
      } catch { res.writeHead(404); return res.end(); }
    }
    if (p === '/') p = '/phone.html';
    const base = p.startsWith('/fonts/') ? path.join(__dirname, 'renderer') : PHONE_DIR;
    const file = path.normalize(path.join(base, p));
    if (!file.startsWith(base + path.sep)) { res.writeHead(403); return res.end(); }
    try {
      const data = await fsp.readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(data);
    } catch { res.writeHead(404); res.end('Non trovato'); }
  });
  const wss = new WebSocketServer({ server, maxPayload: 64 * 1024 });
  wss.on('error', () => {});          // la porta occupata è gestita qui sotto: si prova la successiva
  wss.on('connection', (ws, req) => {
    let id = null;
    ws.alive = true;
    const say = m => { try { ws.send(JSON.stringify(m)); } catch {} };
    ws.on('pong', () => { ws.alive = true; });
    ws.on('message', raw => {
      ws.alive = true;
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.t === 'hello') {
        const uid = /^[\w-]{8,40}$/.test(String(m.uid || '')) ? m.uid : null;
        id = id || (uid && phoneIds.get(uid)) || 'tel' + nextPhone++;
        if (uid) phoneIds.set(uid, id);
        const old = phones.get(id);
        if (old && old.ws !== ws) { try { old.ws.close(4001, 'sostituito'); } catch {} }
        const color = /^#[0-9a-f]{6}$/i.test(String(m.color)) ? m.color : null;
        phones.set(id, { ws, name: String(m.name || 'Telefono').trim().slice(0, 18) || 'Telefono', color });
        logPhone(`${phones.get(id).name}: collegato (${String(req.headers['user-agent'] || '').slice(0, 160)})`);
        sendPhones();
        say({ t: 'welcome', id });
        say({ t: 'queue', items: phoneQueue });
        return;
      }
      if (m.t === 'ping') { say({ t: 'pong' }); return; }
      if (m.t === 'lib?') { say({ t: 'lib', songs: phoneLib.songs }); return; }
      const me = id && phones.get(id);
      if (!me || me.ws !== ws || !win) return;
      if (m.t === 'p') win.webContents.send('phone-pitch', { id, p: Number.isFinite(m.p) ? m.p : null, r: Number.isFinite(m.r) ? m.r : 0 });
      else if (m.t === 'mic') win.webContents.send('phone-state', { id, s: m.s === 'dead' ? 'dead' : 'ok' });
      else if (m.t === 'log') logPhone(`${me.name}: ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 200)}`);
      else if (m.t === 'key') win.webContents.send('phone-key', { id, key: String(m.key).slice(0, 12) });
      else if (m.t === 'enqueue' || m.t === 'unqueue') win.webContents.send('phone-queue', { id, name: me.name, action: m.t, song: Number(m.song), entry: String(m.entry || '').slice(0, 40) });
    });
    ws.on('close', code => { if (id && phones.get(id) && phones.get(id).ws === ws) { logPhone(`${phones.get(id).name}: scollegato (codice ${code})`); phones.delete(id); sendPhones(); } });
    ws.on('error', () => {});
  });
  // i telefoni spenti o usciti dal Wi-Fi non avvisano: chi non risponde per 10 secondi viene tolto dalla lista
  setInterval(() => {
    for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch {} }
  }, 5000).unref();
  for (let tryPort = port; tryPort < port + 20; tryPort++) {
    const ok = await new Promise(resolve => {
      const fail = () => resolve(false);
      server.once('error', fail);
      server.listen(tryPort, '0.0.0.0', () => { server.off('error', fail); resolve(true); });
    });
    if (ok) {
      server.on('error', () => {});
      const info = await refreshPhoneInfo(tryPort);
      phoneServer = server;
      return info;
    }
  }
  throw new Error('Nessuna porta libera per i telefoni');
}
function sendPhones() {
  if (!win) return;
  win.webContents.send('phones', [...phones.entries()].map(([id, p]) => ({ id, name: p.name, color: p.color })));
}

// ---------- finestra ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 760, minWidth: 900, minHeight: 560,
    backgroundColor: '#07020f', title: 'Karaoke Night', autoHideMenuBar: true, icon: path.join(__dirname, 'renderer', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, backgroundThrottling: false }
  });
  win.setMenuBarVisibility(false);
  if (!process.env.KN_TEST) win.setFullScreen(true);     // parte subito a schermo intero (F11 per uscire)
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('closed', () => { win = null; });
  win.webContents.on('render-process-gone', (e, d) => {
    if (d.reason === 'clean-exit' || !win) return;
    fsp.appendFile(path.join(DATA(), 'errori.txt'), `[${new Date().toLocaleString('it-IT')}] v${app.getVersion()} finestra chiusa di colpo: ${d.reason}\n\n`).catch(() => {});
    win.reload();
  });
  if (process.env.KN_TEST) win.webContents.once('did-finish-load', () => runTest().catch(e => { console.error(e); app.exit(1); }));
}

// Il programma prima si chiamava "Karaoke Neon": porto impostazioni, record e libreria nella nuova cartella.
function migrateOldData() {
  try {
    const oldDir = path.join(app.getPath('appData'), 'Karaoke Neon'), newDir = DATA();
    if (path.resolve(oldDir) === path.resolve(newDir) || !fs.existsSync(oldDir)) return;
    fs.mkdirSync(newDir, { recursive: true });
    for (const f of ['impostazioni.json', 'record.json', 'libreria.json', 'certificato.json', 'errori.txt']) {
      const from = path.join(oldDir, f), to = path.join(newDir, f);
      if (fs.existsSync(from) && !fs.existsSync(to)) fs.copyFileSync(from, to);
    }
  } catch { /* se non riesce si riparte da zero, senza bloccare l'avvio */ }
}

app.whenReady().then(() => {
  if (!isMain) return;
  if (!process.env.KN_TEST) migrateOldData();
  const ALLOWED = ['media', 'fullscreen', 'clipboard-sanitized-write'];     // microfono, schermo intero, "Copia rapporto"
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(ALLOWED.includes(perm)));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => ALLOWED.includes(perm));

  ipcMain.handle('settings:get', () => readJson(SETTINGS_FILE(), {}));
  ipcMain.handle('settings:set', (e, s) => writeJson(SETTINGS_FILE(), s));
  ipcMain.handle('scores:get', () => readJson(SCORES_FILE(), {}));
  ipcMain.handle('scores:set', (e, s) => writeJson(SCORES_FILE(), s));
  ipcMain.handle('profiles:get', () => readJson(PROFILES_FILE(), { list: [], history: [] }));
  ipcMain.handle('profiles:set', (e, s) => writeJson(PROFILES_FILE(), s));
  ipcMain.handle('library:cached', async () => { const l = await readJson(LIBRARY_FILE(), null); return l && { ...l, old: l.v !== LIB_VERSION }; });
  ipcMain.handle('folder:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Scegli la cartella delle canzoni', properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('library:scan', async (e, folders) => {
    const prev = await readJson(LIBRARY_FILE(), null);
    const byId = new Map(), missing = [];
    for (const f of folders) {
      let list;
      // disco scollegato o cartella spostata: tengo le canzoni che conoscevo invece di svuotare la libreria
      try { await fsp.readdir(f); list = await scanFolder(f, n => win && win.webContents.send('scan-progress', n)); }
      catch { missing.push(f); list = ((prev && prev.songs) || []).filter(s => s.id.startsWith(f.replace(/[\\/]+$/, '') + path.sep)); }
      for (const s of list) if (!byId.has(s.id)) byId.set(s.id, s);      // cartelle una dentro l'altra: niente doppioni
    }
    const lib = { v: LIB_VERSION, scanned: Date.now(), folders, songs: [...byId.values()] };
    await writeJson(LIBRARY_FILE(), lib);
    return { ...lib, missing };
  });
  ipcMain.handle('song:text', async (e, file) => decode(await fsp.readFile(file)));
  ipcMain.handle('file:read', async (e, file) => { const b = await fsp.readFile(file); return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); });
  ipcMain.handle('file:url', (e, file) => file ? pathToFileURL(file).href : null);
  ipcMain.handle('phone:start', (e, port) => startPhoneServer(port || 5443));
  ipcMain.handle('phone:library', (e, songs, covers) => { phoneLib = { songs: songs || [], covers: covers || [] }; sendAll({ t: 'lib', songs: phoneLib.songs }); });
  ipcMain.handle('phone:queue', (e, items) => { phoneQueue = items || []; sendAll({ t: 'queue', items: phoneQueue }); });
  ipcMain.handle('phone:list', () => { sendPhones(); return true; });
  ipcMain.handle('phone:send', (e, id, msg) => { const p = phones.get(id); if (p) p.ws.send(JSON.stringify(msg)); });
  ipcMain.handle('win:fullscreen', () => { if (win) win.setFullScreen(!win.isFullScreen()); return win && win.isFullScreen(); });
  ipcMain.handle('open:url', (e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
  ipcMain.handle('report:save', async (e, text) => {
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const r = await dialog.showSaveDialog(win, { title: 'Salva il rapporto', defaultPath: path.join(app.getPath('documents'), `Rapporto karaoke ${stamp}.txt`), filters: [{ name: 'Testo', extensions: ['txt'] }] });
    if (r.canceled || !r.filePath) return null;
    await fsp.writeFile(r.filePath, '\ufeff' + String(text), 'utf8');
    return r.filePath;
  });
  ipcMain.handle('log:error', async (e, text) => {
    const line = `[${new Date().toLocaleString('it-IT')}] v${app.getVersion()} ${String(text).slice(0, 4000)}\n\n`;
    try { await fsp.appendFile(path.join(DATA(), 'errori.txt'), line); } catch {}
  });
  ipcMain.handle('log:phone', (e, text) => logPhone(String(text).slice(0, 4000)));
  ipcMain.handle('log:open', () => shell.openPath(path.join(DATA(), 'errori.txt')));
  // ---- aiuto per il collegamento dei telefoni (Windows) ----
  ipcMain.handle('net:profiles', async () => {
    if (process.platform !== 'win32') return [];
    const { execFile } = require('child_process');
    return new Promise(resolve => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Get-NetConnectionProfile | Select-Object InterfaceAlias,NetworkCategory | ConvertTo-Json -Compress'],
        { timeout: 8000, windowsHide: true }, (err, out) => {
          if (err) return resolve(null);
          try { let j = JSON.parse(out || '[]'); if (!Array.isArray(j)) j = [j];
            resolve(j.map(x => ({ name: x.InterfaceAlias, category: ({ 0: 'Public', 1: 'Private', 2: 'DomainAuthenticated' })[x.NetworkCategory] ?? String(x.NetworkCategory) })));
          } catch { resolve(null); }
        });
    });
  });
  // Aggiunge una regola al firewall per questa app (Windows chiede la conferma dell'amministratore).
  ipcMain.handle('net:firewall', async (e, publicToo) => {
    if (process.platform !== 'win32') return 'non-windows';
    const { execFile } = require('child_process');
    const exe = process.execPath;             // gli apostrofi vengono raddoppiati una volta sola, qui sotto
    const profile = publicToo ? 'any' : 'private,domain';
    const port = phoneInfo ? phoneInfo.port : 5443;
    const cmd = `netsh advfirewall firewall delete rule name="Karaoke Night - telefoni" >nul 2>&1 & ` +
      `netsh advfirewall firewall add rule name="Karaoke Night - telefoni" dir=in action=allow protocol=TCP localport=${port} profile=${profile} program="${exe}"`;
    const ps = `$p = Start-Process -FilePath cmd.exe -ArgumentList '/c ${cmd.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode`;
    return new Promise(resolve => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 120000, windowsHide: true },
        err => resolve(err ? (/cancel|annull|1223/i.test(String(err.message)) ? 'annullato' : 'errore') : 'ok'));
    });
  });
  ipcMain.handle('net:openSettings', () => { if (process.platform === 'win32') shell.openExternal('ms-settings:network-status'); });
  // ---- modifica dei dati di una canzone (scritti nel suo .txt) ----
  ipcMain.handle('image:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Scegli la copertina', properties: ['openFile'], filters: [{ name: 'Immagini', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('song:save', async (e, txt, fields, cover) => {
    const raw = await fsp.readFile(txt);
    const text = decode(raw);
    const nl = text.includes('\r\n') ? '\r\n' : '\n';
    const lines = text.split(/\r?\n/);
    let headEnd = lines.findIndex(l => l.trim() && !l.startsWith('#'));
    if (headEnd < 0) headEnd = lines.length;
    const set = (key, value) => {
      const i = lines.findIndex((l, k) => k < headEnd && new RegExp('^#' + key + '\\s*:', 'i').test(l));
      const v = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
      if (i >= 0) { if (v) lines[i] = `#${key}:${v}`; else { lines.splice(i, 1); headEnd--; } }
      else if (v) {
        const after = lines.findIndex((l, k) => k < headEnd && /^#ARTIST\s*:/i.test(l));
        lines.splice(after >= 0 ? after + 1 : 0, 0, `#${key}:${v}`); headEnd++;
      }
    };
    const dir = path.dirname(txt);
    // copertina: la copio nella cartella della canzone con un nome chiaro
    if (cover === '') {
      // riga vuota e non cancellata: altrimenti l'immagine "[CO]" nella cartella verrebbe ripresa da sola
      set('COVER', 'x'); lines[lines.findIndex(l => /^#COVER\s*:/i.test(l))] = '#COVER:';
    }
    else if (cover) {
      const clean = s => String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim() || 'copertina';
      const dest = path.join(dir, `${clean(fields.artist)} - ${clean(fields.title)} [CO]${path.extname(cover).toLowerCase() || '.jpg'}`);
      if (path.resolve(cover) !== path.resolve(dest)) await fsp.copyFile(cover, dest);
      set('COVER', path.basename(dest));
    }
    set('TITLE', fields.title); set('ARTIST', fields.artist);
    set('YEAR', fields.year); set('LANGUAGE', fields.language); set('GENRE', fields.genre);
    set('ENCODING', '');                                  // il file viene salvato in UTF-8
    const bak = txt + '.bak';
    if (!fs.existsSync(bak)) await fsp.writeFile(bak, raw);
    await fsp.writeFile(txt, '﻿' + lines.join(nl), 'utf8');
    // rileggo la cartella per avere i dati aggiornati e aggiorno la libreria salvata
    const found = (await scanFolder(dir, null, 0)).find(s => path.resolve(s.txt) === path.resolve(txt));
    const lib = await readJson(LIBRARY_FILE(), null);
    if (lib && lib.songs && found) { const k = lib.songs.findIndex(s => s.id === found.id); if (k >= 0) lib.songs[k] = found; await writeJson(LIBRARY_FILE(), lib); }
    return found || null;
  });
  // mentre si canta (e per 10 minuti dopo) lo schermo non deve spegnersi: nessuno tocca il mouse
  let awake = null, awakeT = 0;
  ipcMain.handle('win:awake', (e, on) => {
    clearTimeout(awakeT);
    if (on) { if (awake == null) awake = powerSaveBlocker.start('prevent-display-sleep'); }
    else awakeT = setTimeout(() => { if (awake != null) { powerSaveBlocker.stop(awake); awake = null; } }, 10 * 60 * 1000);
    return awake != null;
  });
  ipcMain.handle('app:quit', () => app.quit());
  ipcMain.handle('update:get', () => ({ ...updState, current: app.getVersion() }));
  ipcMain.handle('update:check', () => { if (updater) updater.checkForUpdates().catch(() => {}); return !!updater; });
  ipcMain.handle('update:install', () => { if (updater && updState.state === 'ready') updater.quitAndInstall(false, true); });
  createWindow();
  initUpdater();
});
app.on('window-all-closed', () => app.quit());

// ---------- aggiornamenti automatici ----------
// Funzionano solo nella versione installata, e solo se l'installer è stato creato con un indirizzo
// da cui scaricare le nuove versioni (in quel caso accanto al programma c'è il file app-update.yml).
let updState = { state: 'off', version: null, percent: 0 };
let updater = null;
function sendUpd(patch) { Object.assign(updState, patch); if (win) win.webContents.send('update', updState); }
// Windows si ricorda UNA cartella di installazione, ed è lì che vanno gli aggiornamenti. Se questa è una copia
// messa altrove, aggiornarla da qui non servirebbe a niente (resterebbe sempre vecchia): meglio dirlo.
const INSTALL_KEY = 'HKCU\\Software\\acb78f21-d35a-5388-aed6-e31255f69480';      // ricavato da appId (electron-builder)
function installedElsewhere() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise(resolve => {
    require('child_process').execFile('reg.exe', ['query', INSTALL_KEY, '/v', 'InstallLocation'], { timeout: 5000, windowsHide: true }, (err, out) => {
      const m = !err && /InstallLocation\s+REG_SZ\s+(.+)/.exec(out || '');
      const dir = m && m[1].trim(), here = path.dirname(process.execPath);
      if (!dir || !fs.existsSync(path.join(dir, path.basename(process.execPath)))) return resolve(null);
      const norm = d => { try { d = fs.realpathSync.native(d); } catch {} return path.resolve(d).toLowerCase(); };
      resolve(norm(dir) === norm(here) ? null : dir);
    });
  });
}
async function initUpdater() {
  if (!app.isPackaged || process.env.KN_TEST) return;
  if (!fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return;
  const other = await installedElsewhere();
  if (other) { sendUpd({ state: 'other', where: other }); return; }
  try { updater = require('electron-updater').autoUpdater; } catch { return; }
  // l'installer scaricato serve solo per installare: all'avvio successivo non serve più
  try { fs.rmSync(path.join(process.env.LOCALAPPDATA || app.getPath('temp'), 'karaoke-night-updater', 'pending'), { recursive: true, force: true }); } catch {}
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.logger = null;
  updater.on('checking-for-update', () => sendUpd({ state: 'checking' }));
  updater.on('update-not-available', () => sendUpd({ state: 'latest' }));
  updater.on('update-available', i => sendUpd({ state: 'downloading', version: i.version, percent: 0 }));
  updater.on('download-progress', p => sendUpd({ state: 'downloading', percent: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', i => sendUpd({ state: 'ready', version: i.version }));
  updater.on('error', e => { sendUpd({ state: 'error' }); fsp.appendFile(path.join(app.getPath('userData'), 'errori.txt'), `[${new Date().toISOString()}] aggiornamento: ${e && e.message}\n`).catch(() => {}); });
  sendUpd({ state: 'idle' });
  setTimeout(() => updater.checkForUpdates().catch(() => {}), 8000);
  setInterval(() => { if (updState.state !== 'ready') updater.checkForUpdates().catch(() => {}); }, 4 * 3600 * 1000);
}

// ---------- prova automatica (KN_TEST=percorso del copione) ----------
async function runTest() {
  const steps = JSON.parse(await fsp.readFile(process.env.KN_TEST, 'utf8'));
  const wait = ms => new Promise(r => setTimeout(r, ms));
  win.webContents.on('console-message', (e, level, msg) => { if (level >= 2) console.log('[pagina]', msg); });
  for (const st of steps) {
    if (st.wait) await wait(st.wait);
    if (st.js) { try { const r = await win.webContents.executeJavaScript(st.js); if (r !== undefined) console.log('js:', JSON.stringify(r).slice(0, 400)); } catch (e) { console.log('ERRORE js:', e.message); } }
    if (st.key) win.webContents.sendInputEvent({ type: 'keyDown', keyCode: st.key });
    if (st.touch) await fsp.writeFile(st.touch, '');
    if (st.phoneShot) {
      if (!global.pw) {
        app.on('certificate-error', (e, wc, url, err, cert, cb) => { e.preventDefault(); cb(true); });
        global.pw = new BrowserWindow({ width: 390, height: 800, webPreferences: { backgroundThrottling: false } });
        await global.pw.loadURL(phoneInfo.url.replace(/\/\/[^:]+:/, '//127.0.0.1:'));
        await wait(800);
      }
      if (st.phoneJs) { const r = await Promise.race([global.pw.webContents.executeJavaScript(st.phoneJs), wait(3000).then(() => 'timeout')]); console.log('tel js:', r); }
      await wait(st.phoneWait || 500);
      const img = await Promise.race([global.pw.webContents.capturePage(), wait(5000).then(() => null)]);
      if (img) { await fsp.writeFile(st.phoneShot, img.toPNG()); console.log('foto', st.phoneShot); } else console.log('foto telefono non riuscita');
    }
    if (st.shot) { const img = await win.webContents.capturePage(); await fsp.writeFile(st.shot, img.toPNG()); console.log('foto', st.shot); }
  }
  app.exit(0);
}
