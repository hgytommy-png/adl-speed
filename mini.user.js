// ==UserScript==
// @name         adl-speed
// @namespace    local
// @version      1
// @description  force 3x playback
// @match        https://adl.edu.tw/*
// @run-at       document-end
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  function badge() {
    if (!document.body || document.getElementById('__spd3__')) { return; }
    var d = document.createElement('div');
    d.id = '__spd3__';
    d.textContent = '3x ON';
    d.style.cssText = 'position:fixed;top:8px;right:8px;z-index:2147483647;background:#0f9d58;color:#fff;padding:4px 8px;border-radius:8px;font:700 13px -apple-system,sans-serif';
    document.body.appendChild(d);
  }

  setInterval(function () {
    var list = document.querySelectorAll('video');
    for (var i = 0; i < list.length; i++) {
      if (list[i].playbackRate !== 3) { list[i].playbackRate = 3; }
    }
    badge();
  }, 1000);

  badge();
})();
