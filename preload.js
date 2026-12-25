// Ponte sicuro tra la finestra e il processo principale
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('karaoke', {
  isTest: !!process.env.KN_TEST,
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: s => ipcRenderer.invoke('settings:set', s),
  getScores: () => ipcRenderer.invoke('scores:get'),
  setScores: s => ipcRenderer.invoke('scores:set', s),
  getProfiles: () => ipcRenderer.invoke('profiles:get'),
  setProfiles: s => ipcRenderer.invoke('profiles:set', s),
  cachedLibrary: () => ipcRenderer.invoke('library:cached'),
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  scan: folders => ipcRenderer.invoke('library:scan', folders),
  songText: file => ipcRenderer.invoke('song:text', file),
  readFile: file => ipcRenderer.invoke('file:read', file),
  fileUrl: file => ipcRenderer.invoke('file:url', file),
  startPhones: port => ipcRenderer.invoke('phone:start', port),
  listPhones: () => ipcRenderer.invoke('phone:list'),
  sendPhone: (id, msg) => ipcRenderer.invoke('phone:send', id, msg),
  phoneLibrary: (songs, covers) => ipcRenderer.invoke('phone:library', songs, covers),
  phoneQueue: items => ipcRenderer.invoke('phone:queue', items),
  fullscreen: () => ipcRenderer.invoke('win:fullscreen'),
  awake: on => ipcRenderer.invoke('win:awake', on),
  openUrl: url => ipcRenderer.invoke('open:url', url),
  quit: () => ipcRenderer.invoke('app:quit'),
  updateGet: () => ipcRenderer.invoke('update:get'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  pickImage: () => ipcRenderer.invoke('image:pick'),
  saveSong: (txt, fields, cover) => ipcRenderer.invoke('song:save', txt, fields, cover),
  pathForFile: file => { try { return webUtils.getPathForFile(file); } catch { return null; } },
  netProfiles: () => ipcRenderer.invoke('net:profiles'),
  netFirewall: publicToo => ipcRenderer.invoke('net:firewall', publicToo),
  netSettings: () => ipcRenderer.invoke('net:openSettings'),
  saveReport: text => ipcRenderer.invoke('report:save', text),
  logError: text => ipcRenderer.invoke('log:error', text),
  logPhone: text => ipcRenderer.invoke('log:phone', text),
  openLog: () => ipcRenderer.invoke('log:open'),
  on: (channel, fn) => {
    if (!['phones', 'phone-pitch', 'phone-key', 'phone-queue', 'phone-state', 'scan-progress', 'update'].includes(channel)) return;
    ipcRenderer.on(channel, (e, data) => fn(data));
  }
});
