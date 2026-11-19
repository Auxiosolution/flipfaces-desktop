const { app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage, dialog, session } = require('electron');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { autoUpdater } = require('electron-updater');
const { VirtualCamSharedMemory, WIDTH, HEIGHT, PAYLOAD_SIZE } = require('./shm-bridge');

// Production default is strictly https://flipfaces.com; override only via env in local dev
const APP_ORIGIN = (!app.isPackaged && process.env.FLIPFACES_URL)
  ? process.env.FLIPFACES_URL.replace(/\/+$/, '')
  : 'https://flipfaces.com';

const ALLOWED_ORIGIN = new URL(APP_ORIGIN).origin;
const PROTOCOL = 'flipfaces';

let mainWindow = null;
let tray = null;
let isQuitting = false;
let pendingVerifier = null;
const shm = new VirtualCamSharedMemory();

// ---------------------------------------------------------------------------
// 1. Single-Instance Lock & Deep-Link Protocol (flipfaces://signed-in?code=...)
// ---------------------------------------------------------------------------
if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
  }
} else {
  app.setAsDefaultProtocolClient(PROTOCOL);
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
  process.exit(0);
}

function extractProtocolUrl(argv) {
  return argv.find((arg) => typeof arg === 'string' && arg.startsWith(`${PROTOCOL}://`)) || null;
}

async function handleProtocolUrl(rawUrl) {
  if (!rawUrl || !mainWindow) return;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== `${PROTOCOL}:`) return;

    if (parsed.hostname === 'signed-in' || parsed.pathname === '/signed-in') {
      const code = parsed.searchParams.get('code');
      if (code && pendingVerifier) {
        const verifier = pendingVerifier;
        pendingVerifier = null;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        mainWindow.webContents.send('flipfaces:auth-callback', { code, verifier });
      }
    }
  } catch (err) {
    console.warn('[FlipFaces] Invalid protocol URL:', err.message);
  }
}

app.on('second-instance', (_event, commandLine) => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
  const url = extractProtocolUrl(commandLine);
  if (url) handleProtocolUrl(url);
});

// ---------------------------------------------------------------------------
// 2. Windows 11 Build Gate (Build >= 22000 required for MFCreateVirtualCamera)
// ---------------------------------------------------------------------------
function getWindowsBuild() {
  if (process.platform !== 'win32') return 22631;
  const parts = os.release().split('.');
  return parseInt(parts[2] || '0', 10);
}

function isWindows11OrNewer() {
  return process.platform !== 'win32' || getWindowsBuild() >= 22000;
}

async function reportNeedsWindows11(build) {
  try {
    await fetch(`${APP_ORIGIN}/desktop/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': `FlipFacesDesktop/${app.getVersion()}`,
      },
      body: JSON.stringify({
        event: 'needs_windows_11',
        windows_build: build,
        app_version: app.getVersion(),
      }),
    });
  } catch {
    // Non-blocking telemetry
  }
}

// ---------------------------------------------------------------------------
// 3. Navigation & Popup Security Classification
// ---------------------------------------------------------------------------
function isInternalAppUrl(targetUrl) {
  try {
    const u = new URL(targetUrl);
    if (u.origin !== ALLOWED_ORIGIN) return false;
    // Open desktop OAuth bridge in the user's real browser, never inside Electron
    if (u.pathname.startsWith('/desktop/sign-in')) return false;
    return true;
  } catch {
    return false;
  }
}

function isAllowedPaymentPopup(targetUrl, openerUrl) {
  try {
    const target = new URL(targetUrl);
    const opener = new URL(openerUrl || APP_ORIGIN);
    const onWalletOrPaystack =
      opener.origin === ALLOWED_ORIGIN && opener.pathname.startsWith('/wallet') ||
      opener.hostname.endsWith('paystack.com') ||
      opener.hostname.endsWith('paystack.co');

    if (!onWalletOrPaystack) return false;
    return (
      target.hostname.endsWith('paystack.com') ||
      target.hostname.endsWith('paystack.co') ||
      (target.origin === ALLOWED_ORIGIN && target.pathname.startsWith('/wallet'))
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 4. Performance Flags for Ultra-Low-Latency WebRTC & Canvas Frame Capture
// ---------------------------------------------------------------------------
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('webrtc-max-cpu-consumption-percentage', '100');

// ---------------------------------------------------------------------------
// 5. Window Creation & Hardening
// ---------------------------------------------------------------------------
function createMainWindow() {
  const winBuild = getWindowsBuild();
  const supportedOs = isWindows11OrNewer();
  const appIcon = nativeImage.createFromPath(path.join(__dirname, '../../build/icon.svg'));

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'FlipFaces',
    backgroundColor: '#0f172a',
    show: false,
    autoHideMenuBar: true,
    icon: appIcon,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });

  // Append FlipFacesDesktop/<version> to User-Agent so Laravel Device::inDesktopApp() activates
  const baseUA = mainWindow.webContents.getUserAgent();
  mainWindow.webContents.setUserAgent(`${baseUA} FlipFacesDesktop/${app.getVersion()}`);

  // Grant webcam/mic permissions strictly to FlipFaces origin
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL();
    const isOwn = url.startsWith(ALLOWED_ORIGIN);
    if (isOwn && (permission === 'media' || permission === 'clipboard-sanitized-write')) {
      return callback(true);
    }
    return callback(false);
  });

  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (requestingOrigin === ALLOWED_ORIGIN && permission === 'media') {
      return true;
    }
    return false;
  });

  // Guard top-level navigation
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isInternalAppUrl(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  // Guard iframe navigation (e.g., Brevo chat links open externally)
  mainWindow.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && event.url && !event.url.startsWith('about:')) {
      try {
        const u = new URL(event.url);
        if (u.origin !== ALLOWED_ORIGIN && !u.hostname.endsWith('.brevo.com')) {
          event.preventDefault();
          shell.openExternal(event.url);
        }
      } catch {
        event.preventDefault();
      }
    }
  });

  // Guard popups (allow Paystack checkout popup; open everything else in system browser)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const openerUrl = mainWindow.webContents.getURL();
    if (isAllowedPaymentPopup(url, openerUrl)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 720,
          autoHideMenuBar: true,
          parent: mainWindow,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (url && url !== 'about:blank') {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    const startupUrl = extractProtocolUrl(process.argv);
    if (startupUrl) handleProtocolUrl(startupUrl);
  });

  // Minimize to tray while live or keep quick-access in tray
  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  if (!supportedOs) {
    reportNeedsWindows11(winBuild);
    mainWindow.loadFile(path.join(__dirname, '../renderer/unsupported-os.html'), {
      query: { build: String(winBuild) },
    });
    return;
  }

  shm.init();
  mainWindow.loadURL(`${APP_ORIGIN}/studio`);
}

// ---------------------------------------------------------------------------
// 6. System Tray & Application Menu
// ---------------------------------------------------------------------------
function setupTrayAndMenu() {
  const iconPath = path.join(__dirname, '../../build/icon.svg');
  const trayIcon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(trayIcon);
  tray.setToolTip('FlipFaces — Virtual Camera Ready');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open FlipFaces Studio',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Check for Updates',
      click: () => checkForUpdatesManual(),
    },
    { type: 'separator' },
    {
      label: 'Quit FlipFaces',
      click: () => {
        isQuitting = true;
        shm.dispose();
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  const appMenu = Menu.buildFromTemplate([
    {
      label: 'FlipFaces',
      submenu: [
        { label: 'Studio', click: () => mainWindow?.loadURL(`${APP_ORIGIN}/studio`) },
        { label: 'Dashboard', click: () => mainWindow?.loadURL(`${APP_ORIGIN}/dashboard`) },
        { label: 'Wallet & Credits', click: () => mainWindow?.loadURL(`${APP_ORIGIN}/wallet`) },
        { type: 'separator' },
        {
          label: 'Quit',
          accelerator: 'CmdOrCtrl+Q',
          click: () => {
            isQuitting = true;
            shm.dispose();
            app.quit();
          },
        },
      ],
    },
    {
      label: 'About',
      submenu: [
        { label: 'Check for updates', click: () => checkForUpdatesManual() },
        {
          label: `Version ${app.getVersion()}`,
          enabled: false,
        },
      ],
    },
  ]);
  Menu.setApplicationMenu(appMenu);
}

// ---------------------------------------------------------------------------
// 7. Auto-Updater (reads https://flipfaces.com/downloads/latest.yml)
// ---------------------------------------------------------------------------
autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = true;

function checkForUpdatesManual() {
  if (!app.isPackaged) {
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'FlipFaces Updates',
      message: `Running development build (${app.getVersion()}). Updates run automatically in packaged releases.`,
    });
    return;
  }
  autoUpdater.checkForUpdatesAndNotify().catch((err) => {
    dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Update Check',
      message: 'Could not reach FlipFaces update server right now.',
      detail: err.message,
    });
  });
}

autoUpdater.on('update-downloaded', (info) => {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Update Ready',
    message: `FlipFaces ${info.version} has been downloaded.`,
    detail: 'Restart now to apply the update?',
    buttons: ['Restart Now', 'Later'],
    defaultId: 0,
  }).then(({ response }) => {
    if (response === 0) {
      isQuitting = true;
      shm.dispose();
      autoUpdater.quitAndInstall();
    }
  });
});

// ---------------------------------------------------------------------------
// 8. IPC Handlers (Origin-Verified)
// ---------------------------------------------------------------------------
function assertOwnSender(event) {
  const senderUrl = event.senderFrame?.url || '';
  if (!senderUrl.startsWith(ALLOWED_ORIGIN)) {
    throw new Error('Unauthorized IPC origin');
  }
}

// PKCE External Google Sign-In
ipcMain.handle('flipfaces:start-browser-signin', async (event) => {
  assertOwnSender(event);
  // 48 random bytes -> 64-char base64url verifier kept strictly in main process RAM
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  pendingVerifier = verifier;

  const signInUrl = `${APP_ORIGIN}/desktop/sign-in?challenge=${encodeURIComponent(challenge)}`;
  await shell.openExternal(signInUrl);
  return { started: true };
});

// Virtual Camera Frame Push (raw BGRA 1280x720 buffer)
ipcMain.on('flipfaces:push-frame', (event, rawBuffer) => {
  if (!event.senderFrame?.url?.startsWith(ALLOWED_ORIGIN)) return;
  const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer);
  if (buf.byteLength === PAYLOAD_SIZE) {
    shm.pushFrame(buf);
  }
});

// Virtual Camera Idle / Stop
ipcMain.on('flipfaces:set-idle', (event) => {
  if (!event.senderFrame?.url?.startsWith(ALLOWED_ORIGIN)) return;
  shm.setIdle();
});

// App Metadata
ipcMain.handle('flipfaces:info', (event) => {
  assertOwnSender(event);
  return {
    name: 'FlipFaces',
    version: app.getVersion(),
    cameraName: 'FlipFaces Camera',
    width: WIDTH,
    height: HEIGHT,
    fps: 30,
  };
});

// ---------------------------------------------------------------------------
// 9. App Lifecycle
// ---------------------------------------------------------------------------
app.whenReady().then(() => {
  setupTrayAndMenu();
  createMainWindow();
  if (app.isPackaged) {
    setTimeout(() => autoUpdater.checkForUpdatesAndNotify().catch(() => {}), 5000);
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  shm.dispose();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    shm.dispose();
    app.quit();
  }
});const { app, BrowserWindow, ipcMain, shell, Tray, Menu, nativeImage, dialog, session } = require('electron');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { autoUpdater } = require('electron-updater');
const { VirtualCamSharedMemory, WIDTH, HEIGHT, PAYLOAD_SIZE } = require('./shm-bridge');

// Production default is strictly https://flipfaces.com; override only via env in local dev
const APP_ORIGIN = (!app.isPackaged && process.env.FLIPFACES_URL)
  ? process.env.FLIPFACES_URL.replace(/\/+$/, '')
  : 'https://flipfaces.com';

const ALLOWED_ORIGIN = new URL(APP_ORIGIN).origin;
const PROTOCOL = 'flipfaces';

let mainWindow = null;
let tray = null;
let isQuitting = false;
let pendingVerifier = null;
const shm = new VirtualCamSharedMemory();

// ---------------------------------------------------------------------------
// 1. Single-Instance Lock & Deep-Link Protocol (flipfaces://signed-in?code=...)
// ---------------------------------------------------------------------------
if (process.defaultApp) {
  if (process.argv.length >= 2) {
    app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [path.resolve(process.argv[1])]);
  }
} else {
  app.setAsDefaultProtocolClient(PROTOCOL);
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
  process.exit(0);
}

function extractProtocolUrl(argv) {
  return argv.find((arg) => typeof arg === 'string' && arg.startsWith(`${PROTOCOL}://`)) || null;
}

async function handleProtocolUrl(rawUrl) {
  if (!rawUrl || !mainWindow) return;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== `${PROTOCOL}:`) return;

    if (parsed.hostname === 'signed-in' || parsed.pathname === '/signed-in') {
      const code = parsed.searchParams.get('code');
      if (code && pendingVerifier) {
        const verifier = pendingVerifier;
        pendingVerifier = null;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        mainWindow.webContents.send('flipfaces:auth-callback', { code, verifier });
      }
    }
  } catch (err) {
    console.warn('[FlipFaces] Invalid protocol URL:', err.message);
  }
}

app.on('second-instance', (_event, commandLine) => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
  const url = extractProtocolUrl(commandLine);
  if (url) handleProtocolUrl(url);
});

// ---------------------------------------------------------------------------
// 2. Windows 11 Build Gate (Build >= 22000 required for MFCreateVirtualCamera)
// ---------------------------------------------------------------------------
function getWindowsBuild() {
  if (process.platform !== 'win32') return 22631;
  const parts = os.release().split('.');
  return parseInt(parts[2] || '0', 10);
}

function isWindows11OrNewer() {
  return process.platform !== 'win32' || getWindowsBuild() >= 22000;
}

async function reportNeedsWindows11(build) {
  try {
    await fetch(`${APP_ORIGIN}/desktop/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': `FlipFacesDesktop/${app.getVersion()}`,
      },
      body: JSON.stringify({
        event: 'needs_windows_11',
        windows_build: build,
        app_version: app.getVersion(),
      }),
    });
  } catch {
    // Non-blocking telemetry
  }
}

// ---------------------------------------------------------------------------
// 3. Navigation & Popup Security Classification
// ---------------------------------------------------------------------------
function isInternalAppUrl(targetUrl) {
  try {
    const u = new URL(targetUrl);
    if (u.origin !== ALLOWED_ORIGIN) return false;
    // Open desktop OAuth bridge in the user's real browser, never inside Electron
    if (u.pathname.startsWith('/desktop/sign-in')) return false;
    return true;
  } catch {
    return false;
  }
}

function isAllowedPaymentPopup(targetUrl, openerUrl) {
  try {
    const target = new URL(targetUrl);
    const opener = new URL(openerUrl || APP_ORIGIN);
    const onWalletOrPaystack =
      opener.origin === ALLOWED_ORIGIN && opener.pathname.startsWith('/wallet') ||
      opener.hostname.endsWith('paystack.com') ||
      opener.hostname.endsWith('paystack.co');

    if (!onWalletOrPaystack) return false;
    return (
      target.hostname.endsWith('paystack.com') ||
      target.hostname.endsWith('paystack.co') ||
      (target.origin === ALLOWED_ORIGIN && target.pathname.startsWith('/wallet'))
    );
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 4. Performance Flags for Ultra-Low-Latency WebRTC & Canvas Frame Capture
// ---------------------------------------------------------------------------
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('webrtc-max-cpu-consumption-percentage', '100');

// ---------------------------------------------------------------------------
// 5. Window Creation & Hardening
// ---------------------------------------------------------------------------
function createMainWindow() {
  const winBuild = getWindowsBuild();
  const supportedOs = isWindows11OrNewer();
  const appIcon = nativeImage.createFromPath(path.join(__dirname, '../../build/icon.svg'));

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    title: 'FlipFaces',
    backgroundColor: '#0f172a',
    show: false,
    autoHideMenuBar: true,
    icon: appIcon,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });

  // Append FlipFacesDesktop/<version> to User-Agent so Laravel Device::inDesktopApp() activates
  const baseUA = mainWindow.webContents.getUserAgent();
  mainWindow.webContents.setUserAgent(`${baseUA} FlipFacesDesktop/${app.getVersion()}`);

  // Grant webcam/mic permissions strictly to FlipFaces origin
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL();
    const isOwn = url.startsWith(ALLOWED_ORIGIN);
    if (isOwn && (permission === 'media' || permission === 'clipboard-sanitized-write')) {
      return callback(true);
    }
    return callback(false);
  });

  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (requestingOrigin === ALLOWED_ORIGIN && permission === 'media') {
      return true;
    }
    return false;
  });

  // Guard top-level navigation
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isInternalAppUrl(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  // Guard iframe navigation (e.g., Brevo chat links open externally)
  mainWindow.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && event.url && !event.url.startsWith('about:')) {
      try {
        const u = new URL(event.url);
        if (u.origin !== ALLOWED_ORIGIN && !u.hostname.endsWith('.brevo.com')) {
          event.preventDefault();
          shell.openExternal(event.url);
        }
      } catch {
        event.preventDefault();
      }
    }
  });

  // Guard popups (allow Paystack checkout popup; open everything else in system browser)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const openerUrl = mainWindow.webContents.getURL();
    if (isAllowedPaymentPopup(url, openerUrl)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 720,
          autoHideMenuBar: true,
          parent: mainWindow,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (url && url !== 'about:blank') {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    const startupUrl = extractProtocolUrl(process.argv);
    if (startupUrl) handleProtocolUrl(startupUrl);
  });

  // Minimize to tray while live or keep quick-access in tray
  mainWindow.on('close', (event) => {
    if (!isQuitting && tray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  if (!supportedOs) {
    reportNeedsWindows11(winBuild);
    mainWindow.loadFile(path.join(__dirname, '../renderer/unsupported-os.html'), {
      query: { build: String(winBuild) },
    });
    return;
  }

  shm.init();
  mainWindow.loadURL(`${APP_ORIGIN}/studio`);
}

// ---------------------------------------------------------------------------
// 6. System Tray & Application Menu
// ---------------------------------------------------------------------------
function setupTrayAndMenu() {
  const iconPath = path.join(__dirname, '../../build/icon.svg');
  const trayIcon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(trayIcon);
  tray.setToolTip('FlipFaces — Virtual Camera Ready');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open FlipFaces Studio',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Check for Updates',
      click: () => checkForUpdatesManual(),
    },
    { type: 'separator' },
    {
      label: 'Quit FlipFaces',
      click: () => {
        isQuitting = true;
        shm.dispose();
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  const appMenu = Menu.buildFromTemplate([
    {
      label: 'FlipFaces',
      submenu: [
        { label: 'Studio', click: () => mainWindow?.loadURL(`${APP_ORIGIN}/studio`) },
        { label: 'Dashboard', click: () => mainWindow?.loadURL(`${APP_ORIGIN}/dashboard`) },
        { label: 'Wallet & Credits', click: () => mainWindow?.loadURL(`${APP_ORIGIN}/wallet`) },
        { type: 'separator' },
        {
          label: 'Quit',
          accelerator: 'CmdOrCtrl+Q',
          click: () => {
            isQuitting = true;
            shm.dispose();
            app.quit();
          },
        },
      ],
    },
    {
      label: 'About',
      submenu: [
        { label: 'Check for updates', click: () => checkForUpdatesManual() },
        {
          label: `Version ${app.getVersion()}`,
          enabled: false,
        },
      ],
    },
  ]);
  Menu.setApplicationMenu(appMenu);
}

// ---------------------------------------------------------------------------
// 7. Auto-Updater (reads https://flipfaces.com/downloads/latest.yml)
// ---------------------------------------------------------------------------
autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = true;

function checkForUpdatesManual() {
  if (!app.isPackaged) {
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'FlipFaces Updates',
      message: `Running development build (${app.getVersion()}). Updates run automatically in packaged releases.`,
    });
    return;
  }
  autoUpdater.checkForUpdatesAndNotify().catch((err) => {
    dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Update Check',
      message: 'Could not reach FlipFaces update server right now.',
      detail: err.message,
    });
  });
}

autoUpdater.on('update-downloaded', (info) => {
  dialog.showMessageBox(mainWindow, {
    type: 'info',
    title: 'Update Ready',
    message: `FlipFaces ${info.version} has been downloaded.`,
    detail: 'Restart now to apply the update?',
    buttons: ['Restart Now', 'Later'],
    defaultId: 0,
  }).then(({ response }) => {
    if (response === 0) {
      isQuitting = true;
      shm.dispose();
      autoUpdater.quitAndInstall();
    }
  });
});

// ---------------------------------------------------------------------------
// 8. IPC Handlers (Origin-Verified)
// ---------------------------------------------------------------------------
function assertOwnSender(event) {
  const senderUrl = event.senderFrame?.url || '';
  if (!senderUrl.startsWith(ALLOWED_ORIGIN)) {
    throw new Error('Unauthorized IPC origin');
  }
}

// PKCE External Google Sign-In
ipcMain.handle('flipfaces:start-browser-signin', async (event) => {
  assertOwnSender(event);
  // 48 random bytes -> 64-char base64url verifier kept strictly in main process RAM
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  pendingVerifier = verifier;

  const signInUrl = `${APP_ORIGIN}/desktop/sign-in?challenge=${encodeURIComponent(challenge)}`;
  await shell.openExternal(signInUrl);
  return { started: true };
});

// Virtual Camera Frame Push (raw BGRA 1280x720 buffer)
ipcMain.on('flipfaces:push-frame', (event, rawBuffer) => {
  if (!event.senderFrame?.url?.startsWith(ALLOWED_ORIGIN)) return;
  const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer);
  if (buf.byteLength === PAYLOAD_SIZE) {
    shm.pushFrame(buf);
  }
});

// Virtual Camera Idle / Stop
ipcMain.on('flipfaces:set-idle', (event) => {
  if (!event.senderFrame?.url?.startsWith(ALLOWED_ORIGIN)) return;
  shm.setIdle();
});

// App Metadata
ipcMain.handle('flipfaces:info', (event) => {
  assertOwnSender(event);
  return {
    name: 'FlipFaces',
    version: app.getVersion(),
    cameraName: 'FlipFaces Camera',
    width: WIDTH,
    height: HEIGHT,
    fps: 30,
  };
});

// ---------------------------------------------------------------------------
// 9. App Lifecycle
// ---------------------------------------------------------------------------
app.whenReady().then(() => {
  setupTrayAndMenu();
  createMainWindow();
  if (app.isPackaged) {
    setTimeout(() => autoUpdater.checkForUpdatesAndNotify().catch(() => {}), 5000);
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  shm.dispose();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    shm.dispose();
    app.quit();
  }
});
