// The dashboard window's bridge to the app (window.perpsDesktop). The page stays an ordinary web
// page: it only gets these few calls, and main.js checks that they come from the tracker's address.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const onTracker = location.protocol === 'http:' && location.hostname === '127.0.0.1';

if (onTracker) {
  // The dashboard key lives in the page (localStorage, per address). The app keeps a copy, so a
  // different port after a restart doesn't lose your dashboard.
  try {
    const saved = ipcRenderer.sendSync('saved-key');
    if (saved && !localStorage.getItem('perps.key')) localStorage.setItem('perps.key', saved);
  } catch {}

  contextBridge.exposeInMainWorld('perpsDesktop', {
    version: (navigator.userAgent.match(/PerpsTrackerDesktop\/([\w.-]+)/) || [])[1] || '',
    summary: (s) => ipcRenderer.send('summary', s),
    notify: (n) => ipcRenderer.send('notify', n),
    saveKey: (k) => ipcRenderer.send('key', String(k || '')),
    pickV2: () => ipcRenderer.invoke('pick-v2'),
    loginItem: () => ipcRenderer.invoke('login-item'),
    setLoginItem: (on) => ipcRenderer.invoke('set-login-item', Boolean(on)),
    onCommand: (cb) => {
      ipcRenderer.removeAllListeners('command');
      ipcRenderer.on('command', (_e, c) => cb(c));
    },
  });

  // Title bar colours follow the page's light or dark theme.
  const sendTheme = () => {
    const t = document.documentElement.getAttribute('data-theme');
    if (t === 'light' || t === 'dark') ipcRenderer.send('theme', t);
  };
  window.addEventListener('DOMContentLoaded', () => {
    sendTheme();
    new MutationObserver(sendTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  });
}
