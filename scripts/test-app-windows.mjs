/*
 * Libre WebUI Desktop
 * Copyright (C) 2025 Kroonen AI, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at:
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 */

// Runs the real main process against a stand-in for Electron, to see what it
// does with a second window: who may ask for one, where it opens, and that
// it carries every rule the first window carries.

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import Module, { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { MAX_WINDOWS } = require('../electron/window-policy.js');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'libre-desktop-test-'));
// The app looks for a local server at startup. Give it one of our own that
// is not a Libre WebUI server, so the run does not depend on this machine.
const notLibre = http.createServer((_request, response) => {
  response.statusCode = 404;
  response.end();
});
await new Promise(resolve => notLibre.listen(0, '127.0.0.1', resolve));
process.env.PORT = String(notLibre.address().port);
process.env.NODE_ENV = 'development';

const windows = [];
const ipc = new Map();
const opened = [];
const questions = [];
const permission = {};
let focused = null;
let menu = null;
// The error number the next load fails with, when it is to fail.
let failNextLoad = null;
let started;
const ready = new Promise(resolve => {
  started = resolve;
});

class FakeWebContents extends EventEmitter {
  url = '';
  getURL() {
    return this.url;
  }
  setWindowOpenHandler(handler) {
    this.openHandler = handler;
  }
  executeJavaScript() {
    return Promise.resolve();
  }
  openDevTools() {
    started();
  }
}

class FakeWindow extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.webContents = new FakeWebContents();
    this.destroyed = false;
    this.shown = Boolean(options.show);
    windows.push(this);
  }
  static getFocusedWindow() {
    return focused;
  }
  static getAllWindows() {
    return windows.filter(window => !window.destroyed);
  }
  loadURL(url) {
    if (failNextLoad !== null) {
      const error = Object.assign(new Error('load failed'), {
        errno: failNextLoad,
      });
      failNextLoad = null;
      return Promise.reject(error);
    }
    this.webContents.url = url;
    return Promise.resolve();
  }
  loadFile(file) {
    this.webContents.url = pathToFileURL(file).href;
    return Promise.resolve();
  }
  getNormalBounds() {
    return {
      x: this.options.x ?? 100,
      y: this.options.y ?? 80,
      width: this.options.width,
      height: this.options.height,
    };
  }
  isDestroyed() {
    return this.destroyed;
  }
  isMinimized() {
    return false;
  }
  show() {
    this.shown = true;
  }
  focus() {
    focused = this;
  }
  center() {}
  close() {
    if (this.destroyed) return;
    this.destroyed = true;
    if (focused === this) focused = null;
    this.emit('closed');
  }
  destroy() {
    this.close();
  }
}

const aboutPanels = [];
const app = new EventEmitter();
Object.assign(app, {
  isPackaged: false,
  name: 'Libre WebUI',
  getPath: () => userData,
  getVersion: () => '0.0.0-test',
  setAboutPanelOptions: options => aboutPanels.push(options),
  requestSingleInstanceLock: () => true,
  whenReady: () => Promise.resolve(),
  quit() {},
});

const electron = {
  app,
  BrowserWindow: FakeWindow,
  shell: { openExternal: url => opened.push(url) },
  Menu: {
    buildFromTemplate: template => template,
    setApplicationMenu(template) {
      menu = template;
    },
  },
  dialog: {
    showMessageBox: (window, options) => {
      questions.push({ window, message: options.message });
      return Promise.resolve({ response: 0 });
    },
    showErrorBox() {},
  },
  ipcMain: {
    on: (channel, listener) => ipc.set(channel, listener),
    handle: (channel, listener) => ipc.set(channel, listener),
  },
  nativeTheme: { shouldUseDarkColors: false },
  nativeImage: { createFromPath: () => ({}) },
  session: {
    defaultSession: {
      setPermissionRequestHandler(handler) {
        permission.request = handler;
      },
      setPermissionCheckHandler(handler) {
        permission.check = handler;
      },
    },
  },
};

const loadModule = Module._load;
Module._load = function load(request, ...rest) {
  return request === 'electron'
    ? electron
    : loadModule.call(this, request, ...rest);
};
require('../electron/main.js');
await ready;
notLibre.close();
test.after(() => fs.rmSync(userData, { recursive: true, force: true }));

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const appWindows = () =>
  windows.filter(
    window => !window.destroyed && window.options.webPreferences.preload
  );
const main = appWindows()[0];
const SERVER = 'https://chat.example.test';

/** What the page a window shows sends when its script calls openWindow. */
const ask = (window, target, { frame = false, page } = {}) =>
  ipc.get('open-window')(
    {
      sender: window.webContents,
      senderFrame: {
        parent: frame ? {} : null,
        url: page ?? window.webContents.url,
      },
    },
    target
  );

const microphone = (window, requestingUrl) =>
  new Promise(resolve => {
    permission.request(window.webContents, 'media', resolve, {
      isMainFrame: true,
      requestingUrl,
      mediaTypes: ['audio'],
    });
  });

test('only Linux configures the About panel with the app version and icon', () => {
  if (process.platform !== 'linux') {
    assert.equal(aboutPanels.length, 0);
    return;
  }
  assert.equal(aboutPanels.length, 1);
  const [panel] = aboutPanels;
  assert.equal(panel.applicationName, app.name);
  assert.equal(panel.applicationVersion, app.getVersion());
  assert.equal(
    panel.iconPath,
    path.join(__dirname, '../electron/assets/icons/256x256.png')
  );
  assert.ok(fs.existsSync(panel.iconPath));
});

test('the app starts with one window, on the landing page', () => {
  assert.equal(appWindows().length, 1);
  assert.match(main.webContents.url, /landing\.html$/);
  assert.equal(main.options.show, false, 'it waits behind the splash screen');
});

test('the landing page gets no second window', () => {
  ask(main, '#/c/2');
  ask(main, main.webContents.url);
  assert.equal(appWindows().length, 1);
});

test('the interface gets a second window onto its own server', () => {
  main.webContents.url = `${SERVER}/c/1`;
  ask(main, '/c/2');

  assert.equal(appWindows().length, 2);
  const second = appWindows()[1];
  assert.equal(second.webContents.url, `${SERVER}/c/2`);
  assert.equal(second.shown, true);
  // Beside the window that asked, at its size.
  assert.deepEqual(
    [second.options.x, second.options.y],
    [main.getNormalBounds().x + 28, main.getNormalBounds().y + 28]
  );
  assert.equal(second.options.width, main.options.width);

  // The same isolation as the first window, with the same preload.
  assert.deepEqual(second.options.webPreferences, main.options.webPreferences);
  assert.equal(second.options.webPreferences.sandbox, true);
  assert.equal(second.options.webPreferences.contextIsolation, true);
  assert.equal(second.options.webPreferences.nodeIntegration, false);
  second.close();
});

test('nobody else gets one, and it opens nowhere else', () => {
  main.webContents.url = `${SERVER}/c/1`;
  const before = windows.length;

  // A frame inside the page, such as a preview of generated content.
  ask(main, '/c/2', { frame: true });
  // A window that does not show the interface.
  const splash = new FakeWindow({ webPreferences: {} });
  ask(splash, '/c/2', { page: `${SERVER}/c/1` });
  windows.pop();
  // Another site, another scheme, a local file, something that is no address.
  for (const target of [
    'https://elsewhere.example.test/c/2',
    '//elsewhere.example.test/c/2',
    'http://chat.example.test/c/2',
    'https://user:secret@chat.example.test/c/2',
    'file:///etc/hosts',
    'javascript:alert(1)',
    `blob:${SERVER}/5b3f`,
    'data:text/html,<p>x</p>',
    '',
    null,
    undefined,
    { href: '/c/2' },
    ['/c/2'],
  ]) {
    ask(main, target);
  }
  // An empty request is the page asking for itself, which it may have.
  assert.equal(windows.length, before + 1);
  assert.equal(windows.at(-1).webContents.url, `${SERVER}/c/1`);
  windows.at(-1).close();

  // A sender whose frame is already gone.
  assert.doesNotThrow(() =>
    ipc.get('open-window')({ sender: main.webContents }, '/c/2')
  );
  assert.equal(windows.length, before + 1);
});

test('a second window is held to the rules of the first', async () => {
  main.webContents.url = `${SERVER}/c/1`;
  ask(main, '/c/2');
  const second = appWindows().at(-1);

  // It cannot be steered to a local file.
  const leave = {
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
  second.webContents.emit('will-navigate', leave, 'file:///etc/hosts');
  assert.equal(leave.prevented, true);
  const stay = {
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
  second.webContents.emit('will-navigate', stay, `${SERVER}/c/3`);
  assert.equal(stay.prevented, false);

  // Its pages open no window by themselves.
  assert.deepEqual(second.webContents.openHandler({ url: `${SERVER}/c/3` }), {
    action: 'deny',
  });
  assert.deepEqual(
    second.webContents.openHandler({ url: 'file:///etc/hosts' }),
    { action: 'deny' }
  );
  await sleep(250);
  assert.equal(appWindows().length, 2);
  assert.deepEqual(opened, []);
  assert.equal(questions.length, 1, 'the web address is put to the user');
  assert.equal(questions[0].window, second, 'in the window that asked');

  // Permissions go by the page each window shows itself.
  second.webContents.url = 'https://other.example.test/c/2';
  assert.equal(
    await microphone(second, 'https://other.example.test/c/2'),
    true
  );
  assert.equal(await microphone(second, `${SERVER}/c/1`), false);
  assert.equal(await microphone(main, `${SERVER}/c/1`), true);
  assert.equal(
    permission.check(second.webContents, 'media', SERVER, {
      isMainFrame: true,
      mediaType: 'video',
    }),
    false,
    'the camera stays refused'
  );
  second.close();
  assert.equal(
    await microphone(second, 'https://other.example.test/c/2'),
    false,
    'a closed window is answered no'
  );
});

test('a click in one window does not vouch for another', async () => {
  main.webContents.url = `${SERVER}/c/1`;
  ask(main, '/c/2');
  const second = appWindows().at(-1);
  const link = 'https://docs.example.test/page';
  const report = (window, frame) =>
    ipc.get('link-activated')(
      {
        sender: window.webContents,
        senderFrame: { parent: frame ? {} : null, url: window.webContents.url },
      },
      link
    );
  opened.length = 0;
  questions.length = 0;

  report(second, false);
  main.webContents.openHandler({ url: link });
  await sleep(250);
  assert.deepEqual(opened, [], 'the first window saw no click');
  assert.equal(questions.at(-1).window, main);

  second.webContents.openHandler({ url: link });
  assert.deepEqual(opened, [link], 'the window that saw the click opens it');

  // A frame's report counts in no window.
  report(second, true);
  second.webContents.openHandler({ url: link });
  await sleep(250);
  assert.deepEqual(opened, [link]);
  second.close();
});

test('a second window that loads nothing does not stay empty', async () => {
  main.webContents.url = `${SERVER}/c/1`;

  // The server did not answer.
  failNextLoad = -102;
  ask(main, '/c/2');
  assert.equal(appWindows().length, 2);
  await sleep(10);
  assert.equal(appWindows().length, 1, 'the empty window is gone');

  // Another navigation took the place of the first load: nothing failed.
  failNextLoad = -3;
  ask(main, '/c/2');
  await sleep(10);
  assert.equal(appWindows().length, 2);
  appWindows()[1].close();
});

test('there is a limit to the windows', () => {
  main.webContents.url = `${SERVER}/c/1`;
  for (let index = 0; index < MAX_WINDOWS + 4; index += 1) {
    ask(main, `/c/${index}`);
  }
  assert.equal(appWindows().length, MAX_WINDOWS);
  for (const window of appWindows().slice(1)) window.close();
  assert.equal(appWindows().length, 1);
  ask(main, '/c/again');
  assert.equal(appWindows().length, 2, 'closing windows makes room again');
  appWindows()[1].close();
});

test('switching server keeps the window in front and closes the rest', () => {
  main.webContents.url = `${SERVER}/c/1`;
  ask(main, '/c/2');
  ask(main, '/c/3');
  const [, second, third] = appWindows();
  third.focus();

  const switchServer = menu[0].submenu.find(
    item => item.label === 'Switch Server…'
  );
  switchServer.click();
  assert.deepEqual(appWindows(), [third]);
  assert.match(third.webContents.url, /landing\.html$/);
  assert.equal(main.destroyed, true);
  assert.equal(second.destroyed, true);

  // The window that is left answers the landing page's controls.
  ipc.get('landing-launch-local')({
    sender: third.webContents,
    senderFrame: { parent: null, url: third.webContents.url },
  });
  assert.equal(third.webContents.url, 'http://localhost:5173');
  // And a page that is not the landing page does not.
  third.webContents.url = `${SERVER}/c/1`;
  const before = third.webContents.url;
  ipc.get('landing-launch-local')({
    sender: third.webContents,
    senderFrame: { parent: null, url: third.webContents.url },
  });
  assert.equal(third.webContents.url, before);
});
