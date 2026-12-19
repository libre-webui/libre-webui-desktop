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
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const {
  CLICK_WINDOW_MS,
  QUIET_MS,
  createExternalLinkGate,
  describeAddress,
  webAddress,
} = require('../electron/external-links.js');

const link = 'https://docs.example.test/guide?page=2#top';
const elsewhere = 'https://collector.example.test/?q=stolen';

test('a link the user has just activated opens by itself, once', () => {
  const gate = createExternalLinkGate();
  gate.linkClicked(link, 1_000);
  assert.equal(gate.takeClick(link, 1_050), true);
  assert.equal(
    gate.takeClick(link, 1_060),
    false,
    'one click vouches for one request'
  );
});

test('a window opened by script has no click to show', () => {
  const gate = createExternalLinkGate();
  assert.equal(gate.takeClick(elsewhere, 1_000), false);
});

test('a click on one link does not vouch for another address', () => {
  const gate = createExternalLinkGate();
  gate.linkClicked(link, 1_000);
  assert.equal(gate.takeClick(elsewhere, 1_010), false);
  assert.equal(
    gate.takeClick('https://docs.example.test/guide?page=3#top', 1_020),
    false
  );
  assert.equal(
    gate.takeClick(link, 1_030),
    true,
    'the clicked link itself still opens'
  );
});

test('a click stops vouching after a moment', () => {
  const gate = createExternalLinkGate();
  gate.linkClicked(link, 1_000);
  assert.equal(gate.takeClick(link, 1_000 + CLICK_WINDOW_MS + 1), false);
  assert.equal(gate.takeClick(link, 1_010), false, 'and stays spent');

  gate.linkClicked(link, 5_000);
  assert.equal(
    gate.takeClick(link, 4_000),
    false,
    'a clock that went backwards vouches for nothing'
  );
});

test('the same address written another way is the same link', () => {
  const gate = createExternalLinkGate();
  gate.linkClicked('HTTPS://Docs.Example.Test:443/guide', 1_000);
  assert.equal(gate.takeClick('https://docs.example.test/guide', 1_010), true);
});

test('only web addresses are ever opened or vouched for', () => {
  for (const address of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<p>hi</p>',
    'vscode://file/etc/passwd',
    'mailto:someone@example.test',
    'about:blank',
    'not an address',
    '',
    null,
    undefined,
  ]) {
    assert.equal(webAddress(address), null, String(address));
    assert.equal(describeAddress(address), null, String(address));
    const gate = createExternalLinkGate();
    gate.linkClicked(address, 1_000);
    assert.equal(gate.takeClick(address, 1_010), false, String(address));
  }
});

test('one question at a time, and a pause after each answer', () => {
  const gate = createExternalLinkGate();
  assert.equal(gate.beginAsking(1_000), true);
  assert.equal(gate.beginAsking(1_100), false, 'a question is already open');
  gate.doneAsking(2_000);
  assert.equal(gate.beginAsking(2_001), false, 'no question right after one');
  assert.equal(gate.beginAsking(2_000 + QUIET_MS - 1), false);
  assert.equal(gate.beginAsking(2_000 + QUIET_MS), true);
});

test('a clicked link opens even while questions are paused', () => {
  const gate = createExternalLinkGate();
  assert.equal(gate.beginAsking(1_000), true);
  gate.doneAsking(1_500);
  gate.linkClicked(link, 1_600);
  assert.equal(gate.takeClick(link, 1_650), true);
});

test('the question names the host the browser would really reach', () => {
  const disguised = describeAddress(
    'https://accounts.example.test@collector.example.test/sign-in'
  );
  assert.equal(disguised.host, 'collector.example.test');

  const lookalike = describeAddress('https://exаmple.test/');
  assert.match(
    lookalike.host,
    /^xn--/,
    'a look-alike letter is shown in its ASCII form'
  );

  const withPort = describeAddress('http://localhost:8080/x');
  assert.equal(withPort.host, 'localhost:8080');

  const long = describeAddress(`https://example.test/?q=${'a'.repeat(5000)}`);
  assert.ok(long.shown.length <= 301);
  assert.ok(long.shown.endsWith('…'));
  assert.equal(long.href.length > 5000, true, 'the address opened is whole');
});

test('the app wires the rule in: no page opens the browser directly', () => {
  const main = fs.readFileSync(
    path.join(repoRoot, 'electron', 'main.js'),
    'utf8'
  );
  const handler = main.slice(
    main.indexOf('setWindowOpenHandler'),
    main.indexOf('setWindowOpenHandler') + 200
  );
  assert.match(handler, /openFromPage\(window, url\)/);
  assert.match(handler, /action: 'deny'/);
  assert.doesNotMatch(handler, /shell\.openExternal/);
  // One handler, set where every interface window is made.
  assert.equal(main.match(/setWindowOpenHandler\(/g)?.length, 1);

  // The click report is honoured from an interface window's own page only,
  // and counts for that window. test-app-windows.mjs runs this for real.
  const report = main.slice(
    main.indexOf("ipcMain.on('link-activated'"),
    main.indexOf("ipcMain.on('open-window'")
  );
  assert.match(report, /appWindows\.get\(appWindowOf\(event\.sender\)\)/);
  assert.match(report, /event\.senderFrame\.parent === null/);

  // Frames must not get the preload, or they could report clicks.
  assert.doesNotMatch(main, /nodeIntegrationInSubFrames/);

  const preload = fs.readFileSync(
    path.join(repoRoot, 'electron', 'preload.js'),
    'utf8'
  );
  assert.match(preload, /if \(!event\.isTrusted\) return;/);
});
