// ==UserScript==
// @name         YouTube in Klisha
// @namespace    com.jckpt.klisha
// @version      1.0
// @description  A click on a YouTube video opens it in Klisha. With Alt, Cmd, Ctrl or Shift held it opens as usual.
// @match        https://www.youtube.com/*
// @match        https://m.youtube.com/*
// @run-at       document-start
// @noframes
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  // The video an address is of, or nothing.
  const videoIn = (href) => {
    let url;
    try { url = new URL(href, location.href); } catch { return null; }
    const id = url.hostname === 'youtu.be' ? url.pathname.slice(1)
      : !/(^|\.)youtube\.com$/.test(url.hostname) ? null
      : url.pathname === '/watch' ? url.searchParams.get('v')
      : url.pathname.match(/^\/(?:shorts|live)\/([^/]+)/)?.[1];
    return /^[\w-]{11}$/.test(id ?? '') ? id : null;
  };

  // On the window and before the page hears of it, for YouTube opens videos by itself.
  window.addEventListener('click', (e) => {
    if (e.button !== 0 || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const path = e.composedPath();
    const at = path.findIndex((x) => x instanceof HTMLAnchorElement && x.href);
    // A button on a video, such as "Watch later", stays what it is.
    if (at < 0 || path.slice(0, at).some((x) => x instanceof HTMLButtonElement)) return;
    const id = videoIn(path[at].href);
    // Times and chapters of the video that plays here only move it.
    if (!id || id === videoIn(location.href)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    document.querySelectorAll('video').forEach((v) => v.pause());
    location.href = `klisha://open?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`;
  }, true);
})();
