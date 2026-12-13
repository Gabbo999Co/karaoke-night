// Karaoke Night - processo principale (finestra, file, server per i telefoni)
const { app, BrowserWindow, ipcMain, dialog, session, shell } = require('electron');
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
const DATA = () => app.getPath('userData');
const SETTINGS_FILE = () => path.join(DATA(), 'impostazioni.json');
const SCORES_FILE = () => path.join(DATA(), 'record.json');
const PROFILES_FILE = () => path.join(DATA(), 'cantanti.json');
const LIBRARY_FILE = () => path.join(DATA(), 'libreria.json');

// ---------- utilità file ----------
async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}
async function writeJson(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(data, null, 1));
  await fsp.rename(tmp, file);
}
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

// ---------- scansione della cartella delle canzoni ----------
async function scanFolder(root, onProgress, maxDepth = 8) {
  const songs = [];
  let seen = 0;
  async function walk(dir, depth) {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    const files = entries.filter(e => e.isFile()).map(e => e.name);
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
        const cover = find(h.COVER) || (imgs.find(x => /\[co\]|cover/i.test(x)) ? path.join(dir, imgs.find(x => /\[co\]|cover/i.test(x))) : null);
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
          added: stat.mtimeMs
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
let phoneServer = null, phoneInfo = null;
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

async function startPhoneServer(port) {
  if (phoneServer) return phoneInfo;
  const { WebSocketServer } = require('ws');
  const QR = require('qrcode');
  const pems = await certificate();
  const server = https.createServer({ key: pems.private, cert: pems.cert }, async (req, res) => {
    let p = decodeURIComponent((req.url || '/').split('?')[0]);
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
    if (!file.startsWith(base)) { res.writeHead(403); return res.end(); }
    try {
      const data = await fsp.readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(data);
    } catch { res.writeHead(404); res.end('Non trovato'); }
  });
  const wss = new WebSocketServer({ server });
  let nextId = 1;
  wss.on('connection', ws => {
    const id = 'tel' + nextId++;
    ws.on('message', raw => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      if (m.t === 'hello') {
        phones.set(id, { ws, name: String(m.name || 'Telefono').slice(0, 24), color: m.color });
        sendPhones();
        ws.send(JSON.stringify({ t: 'welcome', id }));
        ws.send(JSON.stringify({ t: 'queue', items: phoneQueue }));
      } else if (m.t === 'p' && win) {
        win.webContents.send('phone-pitch', { id, p: m.p, r: m.r });
      } else if (m.t === 'key' && win) {
        win.webContents.send('phone-key', { id, key: String(m.key).slice(0, 12) });
      } else if (m.t === 'lib?') {
        ws.send(JSON.stringify({ t: 'lib', songs: phoneLib.songs }));
      } else if ((m.t === 'enqueue' || m.t === 'unqueue') && win && phones.has(id)) {
        win.webContents.send('phone-queue', { id, name: phones.get(id).name, action: m.t, song: Number(m.song), entry: String(m.entry || '').slice(0, 40) });
      }
    });
    ws.on('close', () => { phones.delete(id); sendPhones(); });
    ws.on('error', () => {});
  });
  for (let tryPort = port; tryPort < port + 20; tryPort++) {
    const ok = await new Promise(resolve => {
      server.once('error', () => resolve(false));
      server.listen(tryPort, '0.0.0.0', () => resolve(true));
    });
    if (ok) {
      const url = `https://${lanAddress()}:${tryPort}`;
      phoneServer = server;
      phoneInfo = { url, port: tryPort, qr: await QR.toDataURL(url, { margin: 1, width: 360, color: { dark: '#12002b', light: '#ffffff' } }),
        all: lanAddresses().map(a => ({ url: `https://${a.address}:${tryPort}`, name: a.name })) };
      return phoneInfo;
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
  if (!process.env.KN_TEST) migrateOldData();
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(perm === 'media' || perm === 'fullscreen'));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => perm === 'media' || perm === 'fullscreen');

  ipcMain.handle('settings:get', () => readJson(SETTINGS_FILE(), {}));
  ipcMain.handle('settings:set', (e, s) => writeJson(SETTINGS_FILE(), s));
  ipcMain.handle('scores:get', () => readJson(SCORES_FILE(), {}));
  ipcMain.handle('scores:set', (e, s) => writeJson(SCORES_FILE(), s));
  ipcMain.handle('profiles:get', () => readJson(PROFILES_FILE(), { list: [], history: [] }));
  ipcMain.handle('profiles:set', (e, s) => writeJson(PROFILES_FILE(), s));
  ipcMain.handle('library:cached', () => readJson(LIBRARY_FILE(), null));
  ipcMain.handle('folder:pick', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Scegli la cartella delle canzoni', properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('library:scan', async (e, folders) => {
    const all = [];
    for (const f of folders) all.push(...await scanFolder(f, n => win && win.webContents.send('scan-progress', n)));
    const lib = { scanned: Date.now(), folders, songs: all };
    await writeJson(LIBRARY_FILE(), lib);
    return lib;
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
    const exe = process.execPath.replace(/'/g, "''");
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
    if (cover === '') set('COVER', '');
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
function initUpdater() {
  if (!app.isPackaged || process.env.KN_TEST) return;
  if (!fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return;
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
  updState.state = 'idle';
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
