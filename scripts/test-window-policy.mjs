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

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const {
  createWindowPolicy,
  MAX_WINDOWS,
} = require('../electron/window-policy.js');

const appDir = path.join(repoRoot, 'electron');
const interfaceDir = path.join(repoRoot, 'app', 'frontend', 'dist');
const policy = createWindowPolicy({
  bundledRoots: [appDir, interfaceDir],
  landingPage: path.join(appDir, 'landing.html'),
});
const fileUrl = (...segments) => pathToFileURL(path.join(...segments)).href;
const landing = fileUrl(appDir, 'landing.html');
const bundledInterface = fileUrl(interfaceDir, 'index.html');
const server = 'https://chat.example.test/c/1';

test('only files shipped with the app count as its own pages', () => {
  assert.equal(policy.isBundledPage(landing), true);
  assert.equal(policy.isBundledPage(bundledInterface), true);
  assert.equal(policy.isBundledPage(fileUrl(repoRoot, 'package.json')), false);
  assert.equal(policy.isBundledPage('file:///etc/passwd'), false);
  assert.equal(
    policy.isBundledPage(`${fileUrl(appDir)}/../package.json`),
    false,
    'a path that climbs out of the app is not inside it'
  );
  assert.equal(
    policy.isBundledPage(fileUrl(`${appDir}-other`, 'landing.html')),
    false,
    'a sibling folder with the same prefix is not the app'
  );
  assert.equal(policy.isBundledPage(server), false);
  assert.equal(policy.isBundledPage('not a url'), false);
});

test('the landing page is one exact file', () => {
  assert.equal(policy.isLandingPage(landing), true);
  assert.equal(policy.isLandingPage(`${landing}?x=1#y`), true);
  assert.equal(policy.isLandingPage(bundledInterface), false);
  assert.equal(
    policy.isLandingPage('file:///tmp/elsewhere/landing.html'),
    false,
    'a file of the same name elsewhere must not steer the window'
  );
  assert.equal(
    policy.isLandingPage('https://chat.example.test/landing.html'),
    false
  );
});

test('page content may go to web addresses and nowhere else', () => {
  // A server's own pages and the sign-in provider on the way through.
  assert.equal(
    policy.mayNavigate(server, 'https://idp.example.test/authorize'),
    true
  );
  assert.equal(policy.mayNavigate(landing, 'http://localhost:3001/'), true);
  assert.equal(
    policy.mayNavigate(
      bundledInterface,
      'http://localhost:3001/api/auth/oauth/github'
    ),
    true
  );

  // A page from a server never reaches a local file, the app's own included.
  assert.equal(policy.mayNavigate(server, landing), false);
  assert.equal(policy.mayNavigate(server, bundledInterface), false);
  assert.equal(policy.mayNavigate(server, 'file:///etc/passwd'), false);
  assert.equal(policy.mayNavigate('http://localhost:3001/', landing), false);

  // A bundled page may move between bundled pages only.
  assert.equal(policy.mayNavigate(landing, bundledInterface), true);
  assert.equal(
    policy.mayNavigate(bundledInterface, 'file:///etc/passwd'),
    false
  );
  assert.equal(
    policy.mayNavigate(landing, 'file:///tmp/elsewhere/landing.html'),
    false
  );

  for (const target of [
    'javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'blob:https://chat.example.test/1',
    'chrome://settings',
    'smb://host/share',
    'not a url',
    '',
  ]) {
    assert.equal(policy.mayNavigate(server, target), false, target);
    assert.equal(policy.mayNavigate(landing, target), false, target);
  }
});

test('a permission is granted only to the page on show, and only what it uses', () => {
  const ask = (permission, overrides = {}) =>
    policy.permissionGranted({
      permission,
      isMainFrame: true,
      pageUrl: server,
      requestingUrl: 'https://chat.example.test/',
      ...overrides,
    });

  for (const permission of [
    'clipboard-sanitized-write',
    'notifications',
    'fullscreen',
    'geolocation',
  ]) {
    assert.equal(ask(permission), true, permission);
  }
  for (const permission of [
    'clipboard-read',
    'openExternal',
    'midi',
    'midiSysex',
    'pointerLock',
    'keyboardLock',
    'display-capture',
    'hid',
    'serial',
    'usb',
    'fileSystem',
    'idle-detection',
    'storage-access',
    'top-level-storage-access',
    'window-management',
    'speaker-selection',
    'something-new',
  ]) {
    assert.equal(ask(permission), false, permission);
  }

  // The microphone, never the camera.
  assert.equal(ask('media', { mediaTypes: ['audio'] }), true);
  assert.equal(ask('media', { mediaTypes: ['video'] }), false);
  assert.equal(ask('media', { mediaTypes: ['audio', 'video'] }), false);
  assert.equal(ask('media', { mediaTypes: [] }), false);

  // Another origin than the page on show gets nothing.
  assert.equal(
    ask('notifications', { requestingUrl: 'https://other.example.test/' }),
    false
  );
  assert.equal(
    ask('notifications', { requestingUrl: 'http://chat.example.test/' }),
    false
  );
  assert.equal(ask('notifications', { requestingUrl: 'not a url' }), false);
  assert.equal(ask('notifications', { requestingUrl: undefined }), false);
  assert.equal(ask('notifications', { pageUrl: '' }), false);
  assert.equal(
    ask('notifications', {
      pageUrl: 'about:blank',
      requestingUrl: 'about:blank',
    }),
    false
  );

  // The bundled interface asks from a file origin.
  assert.equal(
    ask('notifications', {
      pageUrl: bundledInterface,
      requestingUrl: 'file:///',
    }),
    true
  );
  assert.equal(
    ask('notifications', {
      pageUrl: bundledInterface,
      requestingUrl: 'https://chat.example.test/',
    }),
    false
  );
  assert.equal(
    ask('notifications', {
      pageUrl: 'file:///tmp/other.html',
      requestingUrl: 'file:///',
    }),
    false
  );

  // A frame inside the page gets the short list, whatever its origin.
  assert.equal(
    ask('fullscreen', { isMainFrame: false, requestingUrl: 'null' }),
    true
  );
  assert.equal(ask('clipboard-sanitized-write', { isMainFrame: false }), true);
  assert.equal(
    ask('media', { isMainFrame: false, mediaTypes: ['audio'] }),
    false
  );
  assert.equal(ask('geolocation', { isMainFrame: false }), false);
  assert.equal(ask('notifications', { isMainFrame: false }), false);
});

test('a page gets a second window onto itself and nothing else', () => {
  const open = (pageUrl, target, openWindows = 1) =>
    policy.secondWindowAddress({ pageUrl, target, openWindows });

  // A server's page: any address of that server.
  assert.equal(open(server, '/c/2'), 'https://chat.example.test/c/2');
  assert.equal(
    open(server, 'https://chat.example.test/work/7?tab=files#top'),
    'https://chat.example.test/work/7?tab=files#top'
  );
  assert.equal(
    open('http://localhost:3001/chat', '/c/2'),
    'http://localhost:3001/c/2'
  );
  for (const target of [
    'https://elsewhere.example.test/c/2',
    '//elsewhere.example.test/c/2',
    'http://chat.example.test/c/2',
    'https://chat.example.test:8443/c/2',
    'https://user:secret@chat.example.test/c/2',
    'https://chat.example.test.elsewhere.test/c/2',
    'javascript:alert(1)',
    'data:text/html,<p>x</p>',
    'blob:https://chat.example.test/5b3f',
    'file:///etc/passwd',
    landing,
    bundledInterface,
    'https://[bad',
  ]) {
    assert.equal(open(server, target), null, target);
  }

  // The bundled interface: the same file at another route.
  assert.equal(open(bundledInterface, '#/c/2'), `${bundledInterface}#/c/2`);
  assert.equal(
    open(
      `${bundledInterface}#/c/1`,
      `${new URL(bundledInterface).pathname}#/work/7`
    ),
    `${bundledInterface}#/work/7`
  );
  for (const target of [
    landing,
    fileUrl(interfaceDir, 'assets', 'index.js'),
    fileUrl(repoRoot, 'package.json'),
    'file:///etc/passwd',
    `${bundledInterface}/../../../../package.json`,
    'https://chat.example.test/c/2',
    'javascript:alert(1)',
  ]) {
    assert.equal(open(bundledInterface, target), null, target);
  }

  // The landing page steers the app; it gets no second window.
  assert.equal(open(landing, '#x'), null);
  assert.equal(open(landing, bundledInterface), null);
  // Neither does a local file that is not the app's, or a page that is none.
  assert.equal(open('file:///tmp/elsewhere/index.html', '#/c/2'), null);
  assert.equal(open('about:blank', '/c/2'), null);
  assert.equal(open('not a url', '/c/2'), null);

  // Only a written address is read.
  for (const target of [null, undefined, 7, {}, ['/c/2']]) {
    assert.equal(open(server, target), null);
  }

  // There is a limit, and an uncounted request is refused.
  assert.equal(MAX_WINDOWS, 8);
  assert.equal(
    open(server, '/c/2', MAX_WINDOWS - 1),
    'https://chat.example.test/c/2'
  );
  assert.equal(open(server, '/c/2', MAX_WINDOWS), null);
  assert.equal(open(server, '/c/2', MAX_WINDOWS + 50), null);
  for (const openWindows of [undefined, null, NaN, '1', 1.5]) {
    assert.equal(
      policy.secondWindowAddress({
        pageUrl: server,
        target: '/c/2',
        openWindows,
      }),
      null
    );
  }
});

test('the main process applies the rules to every window', () => {
  const main = fs.readFileSync(path.join(appDir, 'main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(appDir, 'preload.js'), 'utf8');

  // Both windows run sandboxed, isolated and without Node.
  assert.equal(main.match(/sandbox: true/g)?.length, 2);
  assert.equal(main.match(/contextIsolation: true/g)?.length, 2);
  assert.equal(main.match(/nodeIntegration: false/g)?.length, 2);
  assert.doesNotMatch(
    main,
    /sandbox: false|webSecurity: false|nodeIntegration: true|contextIsolation: false|allowRunningInsecureContent: true/
  );
  // The app starts no other program: it shows pages and nothing else.
  assert.doesNotMatch(
    main,
    /child_process|osascript|\bspawn\(|\bexec(?:File)?\(/
  );
  // A sandboxed preload can require only Electron's own renderer modules.
  assert.deepEqual(
    [...preload.matchAll(/require\('([^']+)'\)/g)].map(match => match[1]),
    ['electron']
  );

  assert.match(
    main,
    /on\('will-navigate'[\s\S]{0,200}windowPolicy\.mayNavigate\([\s\S]{0,120}event\.preventDefault\(\)/
  );
  assert.match(main, /setPermissionRequestHandler\(/);
  assert.match(main, /setPermissionCheckHandler\(/);
  assert.match(main, /registerPermissionPolicy\(\);\s+createSplashWindow\(\);/);
  assert.match(
    main,
    /on\('will-attach-webview', event => event\.preventDefault\(\)\)/
  );
  assert.match(main, /windowPolicy\.isLandingPage\(event\.senderFrame\.url\)/);
  assert.match(main, /event\.senderFrame\.parent === null/);

  // Local mode prefers the server's own origin and says why it may not.
  assert.match(main, /response\.headers\['x-libre-auth'\] === '1'/);
  assert.match(
    main,
    /if \(await localBackendServesInterface\(\)\) \{\s+window\.loadURL\(`http:\/\/localhost:\$\{BACKEND_PORT\}`\);/
  );
});
