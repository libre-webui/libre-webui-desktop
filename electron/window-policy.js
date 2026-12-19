/*
 * Libre WebUI - Electron window policy
 * Copyright (C) 2025 Kroonen AI, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at:
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 */

// Where the app window may go and what its pages may ask the system for.
// Nothing here touches Electron, so the rules can be tested on their own.

const path = require('path');
const { fileURLToPath } = require('url');

// What the interface itself uses: dictation and voice mode (microphone),
// copy buttons, desktop notifications, fullscreen media, and the optional
// sky theme that follows the local sun.
const PAGE_PERMISSIONS = new Set([
  'media',
  'clipboard-sanitized-write',
  'notifications',
  'fullscreen',
  'geolocation',
]);
// Frames inside the page (previews of generated content) get less.
const FRAME_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen']);

const parse = url => {
  try {
    return new URL(String(url));
  } catch {
    return null;
  }
};

function createWindowPolicy({ bundledRoots, landingPage }) {
  const roots = bundledRoots.map(root => path.resolve(root));
  const landing = path.resolve(landingPage);

  const bundledFilePath = url => {
    const target = parse(url);
    if (!target || target.protocol !== 'file:') return null;
    let filePath;
    try {
      filePath = path.resolve(fileURLToPath(target));
    } catch {
      return null;
    }
    return roots.some(
      root => filePath === root || filePath.startsWith(root + path.sep)
    )
      ? filePath
      : null;
  };

  /** Whether a URL is one of the pages shipped inside this app. */
  const isBundledPage = url => bundledFilePath(url) !== null;

  /** Whether a URL is the app's own landing page, and no other file. */
  const isLandingPage = url => bundledFilePath(url) === landing;

  /**
   * Whether page content may take the window from `currentUrl` to
   * `targetUrl`. Web addresses are allowed: a server's pages and the
   * sign-in providers they pass through. A local file is allowed only from
   * one bundled page to another; a page from a server can never reach the
   * app's own files, where the landing page's controls are honoured.
   */
  const mayNavigate = (currentUrl, targetUrl) => {
    const target = parse(targetUrl);
    if (!target) return false;
    if (target.protocol === 'http:' || target.protocol === 'https:') {
      return true;
    }
    if (target.protocol === 'file:') {
      return isBundledPage(targetUrl) && isBundledPage(currentUrl);
    }
    return false;
  };

  const sameSite = (pageUrl, requestingUrl) => {
    const page = parse(pageUrl);
    const asking = parse(requestingUrl);
    if (!page || !asking) return false;
    if (page.protocol === 'file:') {
      return isBundledPage(pageUrl) && asking.protocol === 'file:';
    }
    if (page.protocol !== 'http:' && page.protocol !== 'https:') return false;
    return asking.origin === page.origin;
  };

  /**
   * Whether a permission is granted. Everything not listed is refused, and
   * the listed ones only to the page the window is showing (or, for the
   * short frame list, to a frame inside it). The camera is never granted:
   * the interface records sound only.
   */
  const permissionGranted = ({
    permission,
    isMainFrame,
    pageUrl,
    requestingUrl,
    mediaTypes,
  }) => {
    if (isMainFrame === false) return FRAME_PERMISSIONS.has(permission);
    if (!PAGE_PERMISSIONS.has(permission)) return false;
    if (!sameSite(pageUrl, requestingUrl)) return false;
    if (permission === 'media' && Array.isArray(mediaTypes)) {
      return (
        mediaTypes.length > 0 && mediaTypes.every(type => type === 'audio')
      );
    }
    return true;
  };

  return { isBundledPage, isLandingPage, mayNavigate, permissionGranted };
}

module.exports = { createWindowPolicy };
