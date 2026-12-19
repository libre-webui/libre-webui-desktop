/*
 * Libre WebUI - Electron Main Process
 * Copyright (C) 2025 Kroonen AI, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at:
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 */

const {
  app,
  BrowserWindow,
  shell,
  Menu,
  dialog,
  ipcMain,
  nativeTheme,
  nativeImage,
  session,
} = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const { createWindowPolicy } = require('./window-policy');
const { createExternalLinkGate, describeAddress } = require('./external-links');

// The app was renamed from "Libre WebUI Frontend" to "Libre WebUI Desktop",
// which moves the userData directory. Carry over the old directory once so
// existing sessions and the saved server URL survive the rename. Must run
// before anything touches userData (session storage is created lazily).
if (app.isPackaged) {
  try {
    const oldUserData = path.join(
      app.getPath('appData'),
      'Libre WebUI Frontend'
    );
    const newUserData = app.getPath('userData');
    if (fs.existsSync(oldUserData) && !fs.existsSync(newUserData)) {
      fs.renameSync(oldUserData, newUserData);
    }
  } catch (err) {
    console.error('Failed to migrate userData from old app name:', err);
  }
}

// Get icon path for Linux (icons are in extraResources for production)
const getIconPath = () => {
  const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
  if (isDev) {
    return path.join(__dirname, 'assets', 'icons', '256x256.png');
  }
  return path.join(process.resourcesPath, 'icons', '256x256.png');
};

// Set app icon for Linux About dialog
if (process.platform === 'linux') {
  app.whenReady().then(() => {
    const iconPath = getIconPath();
    app.setAboutPanelOptions({
      applicationName: 'Libre WebUI',
      applicationVersion: app.getVersion(),
      copyright: 'Copyright © 2025 Kroonen AI, Inc.',
      iconPath: iconPath,
    });
  });
}

// Prevent multiple instances (fixes fork bomb issue)
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

// Keep references to prevent garbage collection
let mainWindow = null;
let splashWindow = null;

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
const BACKEND_PORT = process.env.PORT || 3001;
const FRONTEND_PORT = 5173;

// Paths
const getResourcePath = (...segments) => {
  if (isDev) {
    return path.join(__dirname, '..', ...segments);
  }
  return path.join(process.resourcesPath, ...segments);
};

// Where the window may go and what its pages may ask for.
const windowPolicy = createWindowPolicy({
  bundledRoots: [__dirname, getResourcePath('frontend', 'dist')],
  landingPage: path.join(__dirname, 'landing.html'),
});

// Every permission a page asks for is decided here; what the rules do not
// name is refused. The window can show a server the user typed in, and that
// server's pages get no more than the app itself uses.
function registerPermissionPolicy() {
  const pageUrl = () => (mainWindow ? mainWindow.webContents.getURL() : '');
  const fromWindow = webContents =>
    Boolean(mainWindow) && webContents === mainWindow.webContents;
  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      callback(
        fromWindow(webContents) &&
          windowPolicy.permissionGranted({
            permission,
            isMainFrame: details.isMainFrame,
            pageUrl: pageUrl(),
            requestingUrl: details.requestingUrl,
            mediaTypes: details.mediaTypes || [],
          })
      );
    }
  );
  session.defaultSession.setPermissionCheckHandler(
    (webContents, permission, requestingOrigin, details) =>
      fromWindow(webContents) &&
      windowPolicy.permissionGranted({
        permission,
        isMainFrame: details ? details.isMainFrame : undefined,
        pageUrl: pageUrl(),
        requestingUrl: requestingOrigin,
        // A check carries one media type at a time, when it carries any.
        mediaTypes:
          details && details.mediaType && details.mediaType !== 'unknown'
            ? [details.mediaType]
            : undefined,
      })
  );
}

// No page may embed a <webview>: it would be a second window outside these
// rules.
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', event => event.preventDefault());
});

// Create splash screen while loading
// Links that leave the app: see external-links.js for the rule.
const externalLinks = createExternalLinkGate();
// A click report and the window request it belongs to travel separately, so
// the report may arrive a moment after the request.
const CLICK_REPORT_GRACE_MS = 150;

function openFromPage(url) {
  const address = describeAddress(url);
  // Malformed addresses and schemes other than the web's are refused.
  if (!address) return;
  if (externalLinks.takeClick(address.href, Date.now())) {
    shell.openExternal(address.href);
    return;
  }
  setTimeout(() => {
    if (externalLinks.takeClick(address.href, Date.now())) {
      shell.openExternal(address.href);
      return;
    }
    if (!mainWindow || !externalLinks.beginAsking(Date.now())) return;
    dialog
      .showMessageBox(mainWindow, {
        type: 'question',
        buttons: ['Cancel', 'Open'],
        defaultId: 0,
        cancelId: 0,
        message: `Open ${address.host} in your browser?`,
        detail: `${address.shown}\n\nThis request came from the page, not from a link you clicked.`,
      })
      .then(
        ({ response }) => response === 1,
        () => false
      )
      .then(agreed => {
        externalLinks.doneAsking(Date.now());
        if (agreed) shell.openExternal(address.href);
      });
  }, CLICK_REPORT_GRACE_MS);
}

function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 400,
    height: 300,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  splashWindow.loadFile(path.join(__dirname, 'splash.html'));
  splashWindow.center();
}

// Create the main application window
function createMainWindow() {
  // Get icon for Linux
  let windowIcon;
  if (process.platform === 'linux') {
    const iconPath = getIconPath();
    windowIcon = nativeImage.createFromPath(iconPath);
  }

  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 800,
    minHeight: 600,
    show: false,
    icon: windowIcon,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 12 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1a1a1a' : '#ffffff',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // The renderer runs in the Chromium sandbox: a flaw in page content
      // does not reach the operating system through the renderer process.
      sandbox: true,
      webSecurity: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  // The window shows web servers (the local backend, a chosen server, a
  // sign-in provider on the way through) and this app's own bundled pages.
  // Page content must not be able to take it anywhere else: another local
  // file would run with this window's preload API.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!windowPolicy.mayNavigate(mainWindow.webContents.getURL(), url)) {
      event.preventDefault();
    }
  });

  // No page gets a second window. A web address goes to the browser, once
  // the user has clicked that link or agreed to it.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openFromPage(url);
    return { action: 'deny' };
  });

  // Show window when ready
  mainWindow.once('ready-to-show', () => {
    if (splashWindow) {
      splashWindow.close();
      splashWindow = null;
    }
    mainWindow.show();
    mainWindow.focus();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  return mainWindow;
}

// Where the last landing choice is remembered: {mode: 'local'} or
// {mode: 'remote', url}. Absent means the landing page decides.
const getLandingChoicePath = () =>
  path.join(app.getPath('userData'), 'landing.json');

function readLandingChoice() {
  try {
    const choice = JSON.parse(fs.readFileSync(getLandingChoicePath(), 'utf8'));
    if (choice && choice.mode === 'local') return choice;
    if (
      choice &&
      choice.mode === 'remote' &&
      typeof choice.url === 'string' &&
      /^https?:\/\//.test(choice.url)
    ) {
      return choice;
    }
  } catch {
    // No saved choice, or an unreadable one: the landing page decides.
  }
  return null;
}

function saveLandingChoice(choice) {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(getLandingChoicePath(), JSON.stringify(choice));
  } catch (error) {
    console.error('Could not remember the landing choice:', error);
  }
}

// A server qualifies when its health endpoint answers. Both the Docker image
// and a bare `npm run dev:backend` expose /health at the root.
function probeServer(baseUrl) {
  return new Promise(resolve => {
    let target;
    try {
      target = new URL('/health', baseUrl);
    } catch {
      resolve(false);
      return;
    }
    const client = target.protocol === 'https:' ? https : http;
    const request = client.get(target.toString(), response => {
      response.resume();
      resolve(response.statusCode === 200);
    });
    request.on('error', () => resolve(false));
    request.setTimeout(5000, () => {
      request.destroy();
      resolve(false);
    });
  });
}

// Only the bundled landing page may steer the window; content loaded from a
// server must not be able to invoke these channels.
const isLandingSender = event => {
  try {
    // The page itself, never a frame inside it, and this app's own file:
    // another file that happens to be named landing.html is not it.
    return (
      event.senderFrame.parent === null &&
      windowPolicy.isLandingPage(event.senderFrame.url)
    );
  } catch {
    return false;
  }
};

// Whether the local backend serves the interface itself.
function localBackendServesInterface() {
  return new Promise(resolve => {
    const request = http.get(`http://localhost:${BACKEND_PORT}/`, response => {
      const type = String(response.headers['content-type'] || '');
      response.resume();
      // The mark is how a server says it keeps browser sessions in a cookie
      // for pages it serves itself. One without it keeps the bundled copy.
      resolve(
        response.statusCode === 200 &&
          type.includes('text/html') &&
          response.headers['x-libre-auth'] === '1'
      );
    });
    request.on('error', () => resolve(false));
    request.setTimeout(2000, () => {
      request.destroy();
      resolve(false);
    });
  });
}

async function loadLocalApp(window) {
  if (isDev) {
    window.loadURL(`http://localhost:${FRONTEND_PORT}`);
    return;
  }
  // Prefer the interface the backend serves: page and API then share one
  // origin, so the session lives in an HttpOnly cookie that page script
  // cannot read, and the backend accepts its WebSocket. The bundled copy is
  // the fallback for a backend that serves no interface; it runs from
  // file://, which can hold no cookie and keeps a token in page storage.
  if (await localBackendServesInterface()) {
    window.loadURL(`http://localhost:${BACKEND_PORT}`);
    return;
  }
  const frontendPath = getResourcePath('frontend', 'dist', 'index.html');
  window.loadFile(frontendPath).catch(err => {
    console.error('Failed to load frontend:', err);
    dialog.showErrorBox('Load Error', `Could not load app: ${err.message}`);
  });
}

function showLanding(window) {
  window.loadFile(path.join(__dirname, 'landing.html'));
}

// A tolerant version lookup for the setup screen; the system-info endpoint is
// public and answers before any login.
function fetchLocalVersion() {
  return new Promise(resolve => {
    const request = http.get(
      `http://localhost:${BACKEND_PORT}/api/auth/system-info`,
      response => {
        let body = '';
        response.on('data', chunk => {
          body += chunk;
        });
        response.on('end', () => {
          try {
            resolve(JSON.parse(body).data.version || null);
          } catch {
            resolve(null);
          }
        });
      }
    );
    request.on('error', () => resolve(null));
    request.setTimeout(2000, () => {
      request.destroy();
      resolve(null);
    });
  });
}

function registerLandingHandlers() {
  ipcMain.on('landing-launch-local', event => {
    if (!isLandingSender(event) || !mainWindow) return;
    saveLandingChoice({ mode: 'local' });
    void loadLocalApp(mainWindow);
  });

  ipcMain.handle('landing-probe-local', async event => {
    if (!isLandingSender(event)) return { healthy: false, version: null };
    const healthy = await probeServer(`http://localhost:${BACKEND_PORT}`);
    const version = healthy ? await fetchLocalVersion() : null;
    return { healthy, version };
  });

  // The preload has always exposed getVersion; answer it.
  ipcMain.handle('get-version', () => app.getVersion());

  // The landing page's guidance links only; arbitrary pages stay out.
  const LANDING_LINKS = new Set([
    'https://docs.librewebui.org/DOCKER/',
    'https://docs.docker.com/get-docker/',
    'https://ollama.com/download',
    'https://librewebui.org',
    'https://docs.librewebui.org',
    'https://kroonen.ai',
  ]);
  ipcMain.on('landing-open-external', (event, url) => {
    if (!isLandingSender(event)) return;
    if (LANDING_LINKS.has(url)) shell.openExternal(url);
  });

  ipcMain.handle('landing-connect', async (event, rawUrl) => {
    if (!isLandingSender(event) || !mainWindow) {
      return { ok: false, error: 'Not available right now.' };
    }
    let url;
    try {
      url = new URL(String(rawUrl));
    } catch {
      return { ok: false, error: 'That is not a valid address.' };
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { ok: false, error: 'The address must start with http or https.' };
    }
    const base = url.toString().replace(/\/+$/, '');
    if (!(await probeServer(base))) {
      return {
        ok: false,
        error: 'No Libre WebUI server answered at that address.',
      };
    }
    saveLandingChoice({ mode: 'remote', url: base });
    mainWindow.loadURL(base);
    return { ok: true };
  });
}

registerLandingHandlers();

// The page reports the link the user has just activated. Only the page the
// main window shows is heard, never a frame inside it or another window.
ipcMain.on('link-activated', (event, url) => {
  try {
    if (
      mainWindow &&
      event.sender === mainWindow.webContents &&
      event.senderFrame.parent === null
    ) {
      externalLinks.linkClicked(url, Date.now());
    }
  } catch {
    // A frame that is gone has nothing to report.
  }
});

// Check if backend is running
async function checkBackend() {
  return new Promise(resolve => {
    const req = http.get(`http://localhost:${BACKEND_PORT}/api/health`, res => {
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

// Create application menu
function createMenu() {
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        {
          label: 'Preferences...',
          accelerator: 'CmdOrCtrl+,',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.executeJavaScript(
                'window.dispatchEvent(new CustomEvent("open-settings"))'
              );
            }
          },
        },
        {
          label: 'Switch Server…',
          click: () => {
            fs.rmSync(getLandingChoicePath(), { force: true });
            if (mainWindow) showLanding(mainWindow);
          },
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
        { type: 'separator' },
        { role: 'window' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Documentation',
          click: () => shell.openExternal('https://librewebui.org'),
        },
        {
          label: 'GitHub',
          click: () =>
            shell.openExternal('https://github.com/libre-webui/libre-webui'),
        },
        { type: 'separator' },
        {
          label: 'Report Issue',
          click: () =>
            shell.openExternal(
              'https://github.com/libre-webui/libre-webui/issues'
            ),
        },
      ],
    },
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

// Main application startup
async function main() {
  registerPermissionPolicy();
  createSplashWindow();
  createMenu();

  try {
    // Check if backend is available
    const backendAvailable = await checkBackend();
    if (backendAvailable) {
      console.log('Backend server detected on port', BACKEND_PORT);
    } else {
      console.log(
        'Backend not detected - please start it manually with: npm run dev:backend'
      );
    }

    // Create main window
    const window = createMainWindow();

    // The landing page decides on first launch; afterwards the remembered
    // choice routes straight in. A remembered server that stops answering
    // returns to the landing page rather than a blank window.
    const choice = readLandingChoice();
    if (!choice) {
      showLanding(window);
    } else if (choice.mode === 'remote') {
      if (await probeServer(choice.url)) {
        window.loadURL(choice.url);
      } else {
        showLanding(window);
      }
    } else {
      await loadLocalApp(window);
    }

    // Open DevTools in dev mode
    if (isDev) {
      window.webContents.openDevTools();
    }
  } catch (error) {
    console.error('Failed to start application:', error);
    dialog.showErrorBox(
      'Startup Error',
      `Failed to start Libre WebUI: ${error.message}\n\nPlease check the logs and try again.`
    );
    app.quit();
  }
}

// App lifecycle events
app.whenReady().then(main);

// Focus existing window if second instance tries to launch
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    main();
  }
});

// Handle certificate errors for localhost
app.on(
  'certificate-error',
  (event, _webContents, url, _error, _certificate, callback) => {
    if (url.startsWith('https://localhost')) {
      event.preventDefault();
      callback(true);
    } else {
      callback(false);
    }
  }
);
