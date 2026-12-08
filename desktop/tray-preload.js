// The tray window's bridge (window.trayApi): it shows the summary the dashboard window sends and
// asks the app to open, sync, pause alerts or quit.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('trayApi', {
  get: () => ipcRenderer.invoke('tray-get'),
  onSummary: (cb) => {
    ipcRenderer.removeAllListeners('summary');
    ipcRenderer.on('summary', (_e, s) => cb(s));
  },
  action: (a) => ipcRenderer.send('tray-action', String(a)),
  size: (h) => ipcRenderer.send('tray-size', Number(h)),
  theme: (t) => ipcRenderer.send('theme', t),
});
