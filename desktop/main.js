// Perps Tracker for Windows.
//
// The tracker's own server (../server.js) runs inside the app in local mode: no invite, listening
// only on this computer (127.0.0.1), with its data in %APPDATA%\Perps Tracker\data. The window shows
// the same dashboard as the browser version, with a title bar and the pages down the left
// (public/desktop.css). Closing the window keeps the app in the tray, so syncs and alerts go on;
// quit from the tray icon.
'use strict';

const { app, BrowserWindow, Tray, Menu, Notification, nativeImage, nativeTheme, ipcMain, shell, dialog, screen, utilityProcess } = require('electron');
const path = require('path');
const fs = require('fs');
const net = require('net');
const http = require('http');

const APP_ID = 'com.korgonxx.perpstracker'; // = build.appId, so Windows matches notifications to the Start menu shortcut
const PROTOCOL = 'perps-tracker'; // the "Send AURA to tracker" bookmark hands AURA over through perps-tracker://
const FIRST_PORT = 8797; // not 8787: the app and a tracker started with start.bat can run side by side
const TRACKER = app.isPackaged ? path.join(process.resourcesPath, 'tracker') : path.resolve(__dirname, '..');
const ASSETS = path.join(__dirname, 'assets');
const HIDDEN = process.argv.includes('--hidden'); // started with Windows: straight to the tray

app.setName('Perps Tracker');
const USER = app.getPath('userData');
const DATA = path.join(USER, 'data');
const LOGS = path.join(USER, 'logs');
const PREFS_FILE = path.join(USER, 'desktop.json');

// ---------- small helpers ----------
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(value, null, 1));
    fs.renameSync(`${file}.tmp`, file);
  } catch (e) {
    log(`could not save ${path.basename(file)}: ${e.message}`);
  }
}
let logStream = null;
function log(line) {
  try {
    if (!logStream) {
      fs.mkdirSync(LOGS, { recursive: true });
      const file = path.join(LOGS, 'tracker.log');
      if (fs.existsSync(file) && fs.statSync(file).size > 2e6) fs.renameSync(file, path.join(LOGS, 'tracker.old.log'));
      logStream = fs.createWriteStream(file, { flags: 'a' });
    }
    logStream.write(`${new Date().toISOString()} ${String(line).trimEnd()}\n`);
  } catch {}
}
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

// What the app remembers: window size, theme, port, your dashboard key (also kept by the page),
// whether it told you about the tray.
const prefs = Object.assign({ theme: null, port: 0, key: '', bounds: null, maximized: false, trayHint: false }, readJson(PREFS_FILE) || {});
let prefsTimer = null;
function savePrefs(now) {
  clearTimeout(prefsTimer);
  if (now) return writeJson(PREFS_FILE, prefs);
  prefsTimer = setTimeout(() => writeJson(PREFS_FILE, prefs), 400);
}

const isDark = () => (prefs.theme ? prefs.theme === 'dark' : nativeTheme.shouldUseDarkColors);
// The title bar and window colours of public/desktop.css, in both themes.
const colors = () => (isDark() ? { chrome: '#050608', symbol: '#a1a1aa', ground: '#000000', panel: '#0c0e13' } : { chrome: '#e1e0dd', symbol: '#44403c', ground: '#e8e7e5', panel: '#f2f1f0' });

let win = null;
let trayWin = null;
let tray = null;
let server = null;
let port = 0;
let quitting = false;
let serverStopped = false;
let loaded = false; // the dashboard (not the start screen) is in the window
let summary = { hasKey: false };
let pausedUntil = 0;
let trayHiddenAt = 0;
let pendingUrl = null;
const origin = () => `http://127.0.0.1:${port}`;

// ---------- one copy only ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const url = argv.find((a) => String(a).startsWith(`${PROTOCOL}:`));
    if (url) openUrl(url);
    showMain();
  });
  app.whenReady().then(start).catch((e) => {
    log(`start failed: ${e.stack || e.message}`);
    dialog.showErrorBox('Perps Tracker', `Perps Tracker couldn't start.\n\n${e.message}`);
    app.exit(1);
  });
}

if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
app.userAgentFallback = `${app.userAgentFallback} PerpsTrackerDesktop/${app.getVersion()}`; // index.html switches to the app layout on this
pendingUrl = process.argv.find((a) => String(a).startsWith(`${PROTOCOL}:`)) || null;

async function start() {
  registerProtocol();
  Menu.setApplicationMenu(appMenu());
  nativeTheme.themeSource = prefs.theme || 'system';
  createTray();
  createWindow();
  try {
    await startServer();
  } catch (e) {
    return serverFailed(e);
  }
  await win.loadURL(`${origin()}/`);
  loaded = true;
  if (pendingUrl) openUrl(pendingUrl);
}

// ---------- the tracker's server ----------
function portFree(p) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(p, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}
// The same port every time when it can: the page keeps its settings per address.
async function pickPort() {
  const tries = [prefs.port, FIRST_PORT, ...Array.from({ length: 30 }, (_, i) => FIRST_PORT + 1 + i)].filter((p, i, a) => p && a.indexOf(p) === i);
  for (const p of tries) if (await portFree(p)) return p;
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function health() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 2000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body).ok === true);
        } catch {
          resolve(false);
        }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

let restarts = [];
async function startServer() {
  port = await pickPort();
  if (prefs.port !== port) {
    prefs.port = port;
    savePrefs(true);
  }
  fs.mkdirSync(DATA, { recursive: true });
  const entry = path.join(TRACKER, 'server.js');
  if (!fs.existsSync(entry)) throw new Error(`The tracker's files are missing (${entry}). Install Perps Tracker again.`);
  log(`starting the tracker on ${origin()} (data: ${DATA})`);
  serverStopped = false;
  server = utilityProcess.fork(entry, ['--local'], {
    cwd: TRACKER,
    stdio: 'pipe',
    serviceName: 'Perps Tracker server',
    env: { ...process.env, PERPS_OPEN: '1', PERPS_HOST: '127.0.0.1', PERPS_PORT: String(port), PERPS_DATA: DATA },
  });
  server.stdout && server.stdout.on('data', (d) => log(d));
  server.stderr && server.stderr.on('data', (d) => log(`[err] ${d}`));
  const child = server;
  child.on('exit', (code) => {
    log(`tracker stopped (code ${code})`);
    if (child !== server) return;
    server = null;
    if (quitting || serverStopped) return;
    // Crashed: start it again, unless it keeps crashing.
    const now = Date.now();
    restarts = restarts.filter((t) => now - t < 60e3).concat(now);
    if (restarts.length > 4) return serverFailed(new Error('The tracker stopped several times in a minute.'));
    setTimeout(() => startServer().catch(serverFailed), 1500);
  });
  const until = Date.now() + 30e3;
  while (Date.now() < until) {
    if (!server) throw new Error('The tracker stopped while starting.');
    if (await health()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("The tracker didn't answer within 30 seconds.");
}

function stopServer() {
  serverStopped = true;
  const child = server;
  if (!child) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(t);
      resolve();
    };
    const t = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      resolve();
    }, 4000);
    child.once('exit', done);
    try {
      child.postMessage('quit'); // saves and stops (server.js)
    } catch {
      done();
    }
  });
}

async function serverFailed(e) {
  log(`tracker failed: ${e && e.message}`);
  if (quitting) return;
  const r = await dialog.showMessageBox(win && win.isVisible() ? win : undefined, {
    type: 'error',
    title: 'Perps Tracker',
    message: "The tracker couldn't start",
    detail: `${(e && e.message) || e}\n\nThe log has the details.`,
    buttons: ['Try again', 'Open the log', 'Quit'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  });
  if (r.response === 1) {
    shell.openPath(path.join(LOGS, 'tracker.log'));
    return serverFailed(e);
  }
  if (r.response === 2) return quit();
  restarts = [];
  try {
    await startServer();
    await win.loadURL(`${origin()}/`);
    loaded = true;
  } catch (err) {
    serverFailed(err);
  }
}

// ---------- the window ----------
function onScreen(b) {
  if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return false;
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x + 120 > a.x && b.x + 120 < a.x + a.width && b.y + 20 > a.y && b.y + 20 < a.y + a.height;
  });
}

function createWindow() {
  const c = colors();
  const b = prefs.bounds && onScreen(prefs.bounds) ? prefs.bounds : null;
  win = new BrowserWindow({
    width: (b && b.width) || 1360,
    height: (b && b.height) || 880,
    x: b ? b.x : undefined,
    y: b ? b.y : undefined,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'Perps Tracker',
    icon: path.join(ASSETS, 'icon.ico'),
    backgroundColor: c.ground,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: c.chrome, symbolColor: c.symbol, height: 40 },
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false, // keeps polling and alerts going while it's in the tray
    },
  });
  win.setMenuBarVisibility(false);
  if (prefs.maximized) win.maximize();
  win.loadFile(path.join(__dirname, 'loading.html'), { query: { t: isDark() ? 'dark' : 'light' } });
  win.once('ready-to-show', () => {
    if (!HIDDEN) win.show();
  });

  const remember = () => {
    if (!win || win.isMinimized() || win.isFullScreen()) return;
    prefs.maximized = win.isMaximized();
    if (!prefs.maximized) prefs.bounds = win.getBounds();
    savePrefs();
  };
  win.on('resize', remember);
  win.on('move', remember);
  win.on('maximize', remember);
  win.on('unmaximize', remember);

  // Closing keeps it running in the tray; quit from the tray icon.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!prefs.trayHint) {
      prefs.trayHint = true;
      savePrefs(true);
      toast('Perps Tracker is still running', 'It keeps syncing and alerting from the tray. Right-click the tray icon to quit.');
    }
  });

  // Links to other websites open in your browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(`${origin()}/`)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(`${origin()}/`) || url.startsWith('file:')) return;
    e.preventDefault();
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    log(`window process gone: ${d.reason}`);
    if (!quitting && loaded && d.reason !== 'clean-exit') setTimeout(() => win && win.loadURL(`${origin()}/`), 1000);
  });
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    if (!loaded || !String(url).startsWith(origin())) return;
    log(`page failed to load (${code} ${desc}), retrying`);
    setTimeout(() => win && win.loadURL(`${origin()}/`), 2000);
  });
}

function showMain(view) {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  if (view && loaded) command({ type: 'go', view });
}

function command(c) {
  if (win && loaded) win.webContents.send('command', c);
}

function applyTheme() {
  const c = colors();
  nativeTheme.themeSource = prefs.theme || 'system';
  if (win) {
    try {
      win.setTitleBarOverlay({ color: c.chrome, symbolColor: c.symbol, height: 40 });
    } catch {}
    win.setBackgroundColor(c.ground);
  }
  if (trayWin) trayWin.setBackgroundColor(c.panel);
}

// ---------- tray ----------
function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, process.platform === 'win32' ? 'icon.ico' : 'tray.png')));
  tray.setToolTip('Perps Tracker');
  tray.on('click', toggleTrayWindow);
  tray.on('double-click', () => showMain());
  refreshTrayMenu();
}

function loginOptions() {
  // A portable copy runs from a temporary folder: start the .exe you downloaded instead.
  if (app.isPackaged) return { path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--hidden'] };
  return { path: process.execPath, args: [path.resolve(__dirname), '--hidden'] };
}
const startsWithWindows = () => app.getLoginItemSettings(loginOptions()).openAtLogin;
function setStartsWithWindows(on) {
  app.setLoginItemSettings({ openAtLogin: Boolean(on), ...loginOptions() });
  refreshTrayMenu();
}

function setPaused(on) {
  pausedUntil = on ? Date.now() + 60 * 60e3 : 0;
  refreshTrayMenu();
  sendTray();
}
const paused = () => Date.now() < pausedUntil;
setInterval(() => {
  if (pausedUntil && !paused()) setPaused(false);
}, 30e3).unref();

function refreshTrayMenu() {
  if (!tray) return;
  const until = paused() ? new Date(pausedUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Perps Tracker', click: () => showMain() },
      { label: 'Sync now', enabled: Boolean(summary.hasKey), click: () => command({ type: 'sync' }) },
      { type: 'separator' },
      paused() ? { label: `Resume alerts (paused until ${until})`, click: () => setPaused(false) } : { label: 'Pause alerts for an hour', click: () => setPaused(true) },
      { label: 'Start with Windows', type: 'checkbox', checked: startsWithWindows(), click: (item) => setStartsWithWindows(item.checked) },
      { type: 'separator' },
      { label: 'Open the data folder', click: () => shell.openPath(DATA) },
      { label: 'Open the log', click: () => shell.openPath(path.join(LOGS, 'tracker.log')) },
      { type: 'separator' },
      { label: 'Quit Perps Tracker', click: quit },
    ])
  );
}

function trayTooltip() {
  if (!tray) return;
  const bits = ['Perps Tracker'];
  if (summary.sync && summary.sync.text) bits.push(summary.sync.text);
  if (Array.isArray(summary.positions) && summary.positions.length) bits.push(`${summary.positions.length} open`);
  if (paused()) bits.push('alerts paused');
  tray.setToolTip(bits.join(' · ').slice(0, 127));
}

function createTrayWindow() {
  trayWin = new BrowserWindow({
    width: 360,
    height: 500,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: colors().panel,
    roundedCorners: true,
    webPreferences: { preload: path.join(__dirname, 'tray-preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  trayWin.loadURL(`${origin()}/tray.html`);
  trayWin.on('blur', () => {
    if (!trayWin.webContents.isDevToolsOpened()) {
      trayWin.hide();
      trayHiddenAt = Date.now();
    }
  });
  trayWin.on('closed', () => (trayWin = null));
  trayWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(`${origin()}/`)) shell.openExternal(url);
    return { action: 'deny' };
  });
  trayWin.webContents.on('will-navigate', (e) => e.preventDefault());
}

function placeTrayWindow() {
  const [w, h] = trayWin.getSize();
  const tb = tray.getBounds();
  const known = tb.width > 0 && tb.height > 0;
  const d = known ? screen.getDisplayNearestPoint({ x: tb.x + tb.width / 2, y: tb.y + tb.height / 2 }) : screen.getPrimaryDisplay();
  const wa = d.workArea;
  const full = d.bounds;
  let x = known ? Math.round(tb.x + tb.width / 2 - w / 2) : wa.x + wa.width - w - 12;
  let y = wa.y + wa.height - h - 12; // taskbar at the bottom, the usual place
  if (wa.y > full.y) y = wa.y + 12; // at the top
  if (wa.x > full.x) x = wa.x + 12; // on the left
  else if (wa.width < full.width && wa.x === full.x && wa.height === full.height) x = wa.x + wa.width - w - 12; // on the right
  trayWin.setPosition(clamp(x, wa.x + 8, wa.x + wa.width - w - 8), clamp(y, wa.y + 8, wa.y + wa.height - h - 8));
}

function toggleTrayWindow() {
  if (!port || !loaded) return showMain();
  if (!trayWin) createTrayWindow();
  if (trayWin.isVisible()) return trayWin.hide();
  if (Date.now() - trayHiddenAt < 250) return; // this click is what just closed it
  placeTrayWindow();
  sendTray();
  trayWin.show();
  trayWin.focus();
}

function sendTray() {
  trayTooltip();
  if (trayWin && !trayWin.isDestroyed()) trayWin.webContents.send('summary', trayState());
}
const trayState = () => ({ summary, pausedUntil: paused() ? pausedUntil : 0, version: app.getVersion(), theme: isDark() ? 'dark' : 'light' });

// ---------- Windows notifications ----------
const live = new Set(); // keep them referenced until closed, or a click on them is lost
function toast(title, body, level) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: String(title).slice(0, 120), body: String(body || '').slice(0, 300), icon: path.join(ASSETS, 'icon.png'), timeoutType: level === 'danger' ? 'never' : 'default' });
  live.add(n);
  n.on('click', () => showMain());
  n.on('close', () => live.delete(n));
  n.on('failed', (_e, err) => {
    live.delete(n);
    log(`notification failed: ${err}`);
  });
  n.show();
  setTimeout(() => live.delete(n), 30 * 60e3).unref();
}

// ---------- the perps-tracker:// link (the "Send AURA to tracker" bookmark) ----------
function registerProtocol() {
  try {
    if (!app.isPackaged) app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(__dirname)]);
    else if (process.env.PORTABLE_EXECUTABLE_FILE) app.setAsDefaultProtocolClient(PROTOCOL, process.env.PORTABLE_EXECUTABLE_FILE, []);
    else app.setAsDefaultProtocolClient(PROTOCOL);
  } catch (e) {
    log(`could not register ${PROTOCOL}://: ${e.message}`);
  }
}
function openUrl(raw) {
  pendingUrl = null;
  let u;
  try {
    u = new URL(String(raw).slice(0, 4e6));
  } catch {
    return;
  }
  // perps-tracker://open/?bulk-import=<json> (or #bulk-import=): the page asks before importing.
  const data = u.searchParams.get('bulk-import') || (/^#bulk-import=/.test(u.hash) ? decodeURIComponent(u.hash.slice('#bulk-import='.length)) : null);
  if (!data) return showMain();
  if (!loaded) {
    pendingUrl = raw;
    return;
  }
  showMain();
  command({ type: 'import', hash: `#bulk-import=${encodeURIComponent(data)}` });
}

// ---------- messages from the pages ----------
const fromMain = (e) => Boolean(win && e.sender === win.webContents && e.senderFrame && String(e.senderFrame.url).startsWith(`${origin()}/`));
const fromTray = (e) => Boolean(trayWin && e.sender === trayWin.webContents);

ipcMain.on('theme', (e, t) => {
  if ((!fromMain(e) && !fromTray(e)) || (t !== 'light' && t !== 'dark') || prefs.theme === t) return;
  prefs.theme = t;
  savePrefs();
  applyTheme();
  sendTray();
});
ipcMain.on('summary', (e, s) => {
  if (!fromMain(e) || !s || typeof s !== 'object') return;
  const had = Boolean(summary.hasKey);
  summary = s;
  if (had !== Boolean(s.hasKey)) refreshTrayMenu();
  sendTray();
});
ipcMain.on('notify', (e, n) => {
  if (!fromMain(e) || !n || typeof n.title !== 'string' || paused()) return;
  toast(n.title, n.body, n.level);
});
ipcMain.on('key', (e, k) => {
  if (!fromMain(e)) return;
  prefs.key = typeof k === 'string' && k.length < 300 ? k : '';
  savePrefs(true);
});
ipcMain.on('saved-key', (e) => {
  e.returnValue = fromMain(e) ? prefs.key || '' : '';
});
ipcMain.handle('login-item', (e) => (fromMain(e) ? startsWithWindows() : false));
ipcMain.handle('set-login-item', (e, on) => {
  if (fromMain(e)) setStartsWithWindows(on);
  return startsWithWindows();
});
// First start: the 2.x folder to bring over (server.js reads data/v2-source when the dashboard is made).
ipcMain.handle('pick-v2', async (e) => {
  if (!fromMain(e)) return null;
  const r = await dialog.showOpenDialog(win, { title: 'Pick your Perps Tracker 2.x folder', buttonLabel: 'Bring it over', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const dir = r.filePaths[0];
  if (!fs.existsSync(path.join(dir, 'config.json'))) return { error: 'That folder has no config.json. Pick the folder you started 2.x from (the one with start.bat in it).' };
  let wallets = 0;
  try {
    wallets = fs.readdirSync(path.join(dir, 'data')).filter((n) => /^(bulk|arcus|entropy)_[A-Za-z0-9]+\.json$/.test(n)).length;
  } catch {}
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, 'v2-source'), dir);
  return { folder: path.basename(dir), wallets };
});

ipcMain.handle('tray-get', (e) => (fromTray(e) ? trayState() : null));
ipcMain.on('tray-size', (e, h) => {
  if (!fromTray(e) || !Number.isFinite(h)) return;
  const [w, cur] = trayWin.getSize();
  const next = clamp(Math.round(h), 240, 640);
  if (Math.abs(next - cur) < 2) return;
  trayWin.setSize(w, next);
  if (trayWin.isVisible()) placeTrayWindow();
});
ipcMain.on('tray-action', (e, a) => {
  if (!fromTray(e) || typeof a !== 'string') return;
  if (a !== 'pause') trayWin.hide();
  if (a === 'open') showMain();
  else if (a === 'sync') command({ type: 'sync' });
  else if (a === 'pause') setPaused(!paused());
  else if (a === 'quit') quit();
  else if (/^go:[a-z]+$/.test(a)) showMain(a.slice(3));
});

// ---------- menu (hidden; for its keyboard shortcuts) ----------
function appMenu() {
  return Menu.buildFromTemplate([
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomIn', accelerator: 'CommandOrControl+=', visible: false }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }],
    },
  ]);
}

// ---------- quitting ----------
function quit() {
  quitting = true;
  app.quit();
}
app.on('before-quit', (e) => {
  quitting = true;
  if (server && !serverStopped) {
    e.preventDefault();
    savePrefs(true);
    stopServer().then(() => app.quit());
  }
});
app.on('window-all-closed', () => {
  // stays in the tray
});
