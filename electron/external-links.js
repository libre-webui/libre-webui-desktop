/*
 * Libre WebUI - links that leave the app
 * Copyright (C) 2025 Kroonen AI, Inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at:
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 */

// When a page may send the user to their browser.
//
// A browser refuses a window that script opens without a click. Here there is
// no such rule, and the request does not say which frame made it: a preview
// of generated content would be able to open the system browser at an address
// of its choice, carrying whatever it knows, with nobody clicking anything.
//
// So the app opens a link by itself only when the user has just activated
// that very link in the page the window shows. The page's own preload script
// reports those; frames have no preload and cannot report anything. Every
// other request is put to the user first. Nothing here touches Electron, so
// the rules can be tested on their own.

// How long a reported click vouches for its link.
const CLICK_WINDOW_MS = 2000;
// After a question is answered, how long further questions are dropped, so a
// page cannot keep the user answering.
const QUIET_MS = 5000;
// The longest address shown in a question.
const SHOWN_LENGTH = 300;

/** The address in canonical form, or null when it is not a web address. */
const webAddress = url => {
  let target;
  try {
    target = new URL(String(url));
  } catch {
    return null;
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return null;
  return target;
};

function createExternalLinkGate({
  clickWindowMs = CLICK_WINDOW_MS,
  quietMs = QUIET_MS,
} = {}) {
  let clicked = null;
  let asking = false;
  let quietUntil = 0;

  return {
    /** The user activated this link in the window's own page. */
    linkClicked(url, now) {
      const target = webAddress(url);
      clicked = target ? { href: target.href, at: now } : null;
    },

    /**
     * Whether the user has just activated this very link. A click vouches for
     * one request and is then spent.
     */
    takeClick(url, now) {
      const target = webAddress(url);
      if (!target || !clicked) return false;
      const fresh = now >= clicked.at && now - clicked.at <= clickWindowMs;
      if (!fresh) {
        clicked = null;
        return false;
      }
      if (clicked.href !== target.href) return false;
      clicked = null;
      return true;
    },

    /**
     * Whether the user may be asked now. One question at a time, and none
     * for a while after an answer.
     */
    beginAsking(now) {
      if (asking || now < quietUntil) return false;
      asking = true;
      return true;
    },

    /** The question was answered, either way. */
    doneAsking(now) {
      asking = false;
      quietUntil = now + quietMs;
    },
  };
}

/** What the question shows: the host on its own, then the address. */
const describeAddress = url => {
  const target = webAddress(url);
  if (!target) return null;
  const href = target.href;
  return {
    href,
    // The host the browser would really go to: a user name written in front
    // of it to look like another site is left out, and the parsed host is in
    // its ASCII form, so look-alike letters show as what they are.
    host: target.host,
    shown:
      href.length > SHOWN_LENGTH ? `${href.slice(0, SHOWN_LENGTH)}…` : href,
  };
};

module.exports = {
  CLICK_WINDOW_MS,
  QUIET_MS,
  createExternalLinkGate,
  describeAddress,
  webAddress,
};
