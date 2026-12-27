// ==UserScript==
// @name         因材網 — iPhone/iPad 影片加速 + 進度鎖
// @namespace    local.helper
// @version      1.2-ios
// @description  手機版：解鎖倍速上限（1.5x → 自訂，超過 16x 用跳段模擬）、小步快轉、進度鎖、子母畫面
// @match        https://adl.edu.tw/*
// @match        https://*.adl.edu.tw/*
// @run-at       document-start
// @grant        none
// @updateURL    https://adl-speed-gth8.freemilk.app/adl.meta.js
// @downloadURL  https://adl-speed-gth8.freemilk.app/adl.user.js
// ==/UserScript==

// 給 iOS 的 Userscripts（Safari 擴充）用。
//
// 手機上按鈕就是一切：右下角會出現一條面板
//   −   減速
//   2x  目前倍速（點一下回 1x）
//   +   加速
//   鎖  進度鎖開關（綠色 = 開）
//   »   小步快轉 +10%
//   畫  子母畫面（切到其他 App 時繼續播，這是 iPhone 上唯一真正能背景播放的方法）

(function () {
  'use strict';

  var NATIVE_MAX = 16;
  var PUMP_MAX = 4;
  var TICK_MS = 50;
  var JUMP_STEP = 0.4;
  var JUMP_EVERY = 250;

  var desired = 1;
  var locked = false;
  var pumpId = null;
  var currentVideo = null;

  var LADDER = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 6, 8, 12, 16, 30, 50, 100];

  /* ============ 1. 別讓頁面因為「看不到」就暫停（配合子母畫面用） ============ */

  ['visibilitychange', 'webkitvisibilitychange'].forEach(function (type) {
    window.addEventListener(type, function (e) {
      e.stopImmediatePropagation();
    }, true);
  });

  function forceGetter(target, prop, value) {
    try {
      Object.defineProperty(target, prop, { configurable: true, get: function () { return value; } });
    } catch (err) { /* ignore */ }
  }

  forceGetter(Document.prototype, 'hidden', false);
  forceGetter(Document.prototype, 'visibilityState', 'visible');
  forceGetter(Document.prototype, 'webkitHidden', false);
  forceGetter(Document.prototype, 'webkitVisibilityState', 'visible');

  /* ============ 2. 找 <video> ============ */

  function findVideo() {
    var list = document.querySelectorAll('video');
    var best = null;
    var bestArea = -1;
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      var r = v.getBoundingClientRect();
      var area = Math.max(r.width, 0) * Math.max(r.height, 0);
      if (area > bestArea) {
        bestArea = area;
        best = v;
      }
    }
    return best;
  }

  function pickVideo() {
    if (!currentVideo || currentVideo.isConnected === false) {
      currentVideo = findVideo();
    }
    return currentVideo;
  }

  /* ============ 3. 真實位置 vs 頁面讀到的位置 ============ */

  var nativeCT = (function () {
    var d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    return d && d.get && d.set ? d : null;
  })();

  function realTime(v) {
    if (!nativeCT) { return v.currentTime; }
    return nativeCT.get.call(v);
  }

  function setRealTime(v, t) {
    if (!nativeCT) { v.currentTime = t; return; }
    nativeCT.set.call(v, t);
  }

  var clock = { on: false, video: null, value: 0, last: 0, claim: 1 };

  function installClock(v) {
    if (!nativeCT) {
      console.warn('[speed] 這個瀏覽器不支援 currentTime 覆寫');
      return false;
    }
    if (clock.video === v) { return true; }
    if (clock.video) {
      try { delete clock.video.currentTime; } catch (err) { /* ignore */ }
    }
    clock.video = v;
    clock.value = realTime(v);
    clock.last = performance.now();
    try {
      Object.defineProperty(v, 'currentTime', {
        configurable: true,
        enumerable: true,
        get: function () { return clock.value; },
        set: function (t) {
          clock.value = t;
          clock.last = performance.now();
          setRealTime(v, t);
        }
      });
      return true;
    } catch (err) {
      console.warn('[speed] 無法安裝進度鎖', err);
      clock.video = null;
      return false;
    }
  }

  function setClock(on) {
    var v = pickVideo();
    clock.on = !!on;
    if (clock.on) {
      if (!v || !installClock(v)) {
        clock.on = false;
        console.warn('[speed] 找不到可以鎖的 <video>');
      }
    } else if (clock.video) {
      try { delete clock.video.currentTime; } catch (err) { /* ignore */ }
      clock.video = null;
    }
    render();
  }

  setInterval(function () {
    if (!clock.on || !clock.video) { return; }
    var v = clock.video;
    var now = performance.now();
    var dt = (now - clock.last) / 1000;
    clock.last = now;
    if (v.paused) { return; }
    var dur = v.duration;
    if (v.ended) {
      if (isFinite(dur) && dur > 0) { clock.value = dur; }
      return;
    }
    clock.value = clock.value + dt * clock.claim;
    if (isFinite(dur) && dur > 0 && clock.value > dur) { clock.value = dur; }
  }, 100);

  /* ============ 4. 倍速 ============ */

  function stopPump() {
    if (pumpId !== null) {
      clearInterval(pumpId);
      pumpId = null;
    }
  }

  function apply(rate) {
    var v = pickVideo();
    desired = rate;
    locked = true;

    if (!v) {
      console.warn('[speed] 找不到 <video>，等影片出現再點一次');
      render();
      return;
    }

    stopPump();

    if (rate <= NATIVE_MAX) {
      v.defaultPlaybackRate = rate;
      v.playbackRate = rate;
    } else {
      var native = Math.min(rate, PUMP_MAX);
      v.defaultPlaybackRate = native;
      v.playbackRate = native;
      // 還差幾倍，用「實際經過時間」算，而不是固定每格加多少：
      // 背景分頁的 timer 會被節流到 1 秒一次，固定加量會直接縮水，
      // 按實際時間算才會一直是你要的倍速。
      var extraRate = rate - native;
      var lastJump = performance.now();
      pumpId = setInterval(function () {
        var el = pickVideo();
        var now = performance.now();
        if (!el || el.paused) { lastJump = now; return; }
        var dt = (now - lastJump) / 1000;
        if (dt <= 0) { return; }
        lastJump = now;
        var cur = realTime(el);
        var next = cur + extraRate * dt;
        if (isFinite(el.duration) && el.duration > 0) {
          next = Math.min(next, el.duration - 0.1);
        }
        if (next > cur) { setRealTime(el, next); }
      }, TICK_MS);
    }

    render();
  }

  function step(dir) {
    var idx = 0;
    for (var k = 0; k < LADDER.length; k++) {
      if (LADDER[k] <= desired + 0.001) { idx = k; }
    }
    idx = Math.min(LADDER.length - 1, Math.max(0, idx + dir));
    apply(LADDER[idx]);
  }

  setInterval(function () {
    if (!locked) { return; }
    var v = pickVideo();
    if (!v) { return; }
    var want = desired > NATIVE_MAX ? Math.min(desired, PUMP_MAX) : desired;
    if (Math.abs(v.playbackRate - want) > 0.01) {
      v.playbackRate = want;
    }
    if (clock.on && clock.video !== v) { installClock(v); }
    if (panel && !panel.isConnected && document.body) {
      document.body.appendChild(panel);
    }
  }, 1000);

  /* ============ 5. 小步快轉 ============ */

  function jumpTo(fraction) {
    var v = pickVideo();
    if (!v) { return; }
    var dur = v.duration;
    if (!isFinite(dur) || dur <= 0) { return; }

    var target = Math.max(0, Math.min(dur - 0.2, dur * fraction));
    var guard = 0;
    var timer = setInterval(function () {
      var el = pickVideo();
      if (!el) { clearInterval(timer); return; }
      var cur = realTime(el);
      if (cur >= target - 0.05 || guard++ > 4000) {
        clearInterval(timer);
        return;
      }
      var delta = Math.min(JUMP_STEP, target - cur);
      setRealTime(el, cur + delta);
      if (clock.on) { clock.value = Math.min(clock.value + delta, dur); }
    }, JUMP_EVERY);
  }

  function jumpForward() {
    var v = pickVideo();
    if (!v) { return; }
    var dur = v.duration;
    if (!isFinite(dur) || dur <= 0) { return; }
    jumpTo(Math.min(1, realTime(v) / dur + 0.1));
  }

  /* ============ 6. 子母畫面 ============ */

  function pip() {
    var v = pickVideo();
    if (!v) { return; }
    try {
      if (typeof v.webkitSetPresentationMode === 'function') {
        v.webkitSetPresentationMode('picture-in-picture');
      } else if (typeof v.requestPictureInPicture === 'function') {
        var p = v.requestPictureInPicture();
        if (p && p.catch) { p.catch(function (err) { console.warn('[speed] 子母畫面失敗', err); }); }
      } else {
        console.warn('[speed] 這個瀏覽器不支援子母畫面');
      }
    } catch (err) {
      console.warn('[speed] 子母畫面失敗', err);
    }
  }

  /* ============ 7. 面板 ============ */

  var panel = null;
  var label = null;
  var lockBtn = null;

  function makeButton(text, onClick, wide) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.style.cssText = [
      'all:unset', 'box-sizing:border-box', 'cursor:pointer',
      'min-width:' + (wide ? '46px' : '34px') + 'px', 'height:38px',
      'padding:0 6px', 'border-radius:9px',
      'background:rgba(255,255,255,.18)',
      'font:600 15px/38px -apple-system,"PingFang TC",sans-serif',
      'text-align:center', 'touch-action:manipulation'
    ].join(';');
    b.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  function render() {
    if (label) {
      label.textContent = (desired % 1 === 0 ? desired.toFixed(0) : String(desired)) + 'x';
    }
    if (lockBtn) {
      lockBtn.textContent = '鎖';
      lockBtn.style.background = clock.on ? 'rgba(34,197,94,.9)' : 'rgba(255,255,255,.18)';
    }
  }

  /* 面板可以拖到任何位置，位置會記住（避開播放器控制列） */
  var POS_KEY = '__spd_panel_pos__';

  function loadPos() {
    try {
      var raw = localStorage.getItem(POS_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (err) { return null; }
  }

  function savePos(pos) {
    try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch (err) { /* ignore */ }
  }

  function enableDrag() {
    var saved = loadPos();
    if (saved && typeof saved.left === 'number' && typeof saved.top === 'number') {
      panel.style.left = saved.left + 'px';
      panel.style.top = saved.top + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    }

    var start = null;

    panel.addEventListener('pointerdown', function (e) {
      if (e.target && e.target.tagName === 'BUTTON') { return; }
      var rect = panel.getBoundingClientRect();
      start = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top };
      panel.style.left = rect.left + 'px';
      panel.style.top = rect.top + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
      e.preventDefault();
    });

    window.addEventListener('pointermove', function (e) {
      if (!start) { return; }
      var left = Math.max(0, Math.min(window.innerWidth - panel.offsetWidth, start.left + (e.clientX - start.x)));
      var top = Math.max(0, Math.min(window.innerHeight - panel.offsetHeight, start.top + (e.clientY - start.y)));
      panel.style.left = left + 'px';
      panel.style.top = top + 'px';
    }, { passive: true });

    window.addEventListener('pointerup', function () {
      if (!start) { return; }
      start = null;
      savePos({ left: Math.round(panel.offsetLeft), top: Math.round(panel.offsetTop) });
    });

    window.addEventListener('pointercancel', function () { start = null; });
  }

  function buildPanel() {
    if (panel || !document.body) { return; }

    panel = document.createElement('div');
    panel.id = '__speed_panel__';
    panel.style.cssText = [
      'position:fixed', 'right:8px', 'top:150px', 'z-index:2147483647', 'touch-action:none',
      'display:flex', 'align-items:center', 'gap:5px',
      'padding:6px 8px', 'border-radius:13px',
      'background:rgba(17,24,39,.88)', 'color:#fff',
      'font:600 15px/1.2 -apple-system,"PingFang TC",sans-serif',
      'user-select:none', '-webkit-user-select:none',
      'box-shadow:0 3px 14px rgba(0,0,0,.35)'
    ].join(';');

    ['click', 'mousedown', 'touchstart', 'pointerdown'].forEach(function (t) {
      panel.addEventListener(t, function (e) { e.stopPropagation(); });
    });

    var dec = makeButton('−', function () { step(-1); });
    var inc = makeButton('+', function () { step(1); });

    label = document.createElement('span');
    label.style.cssText = 'min-width:42px;text-align:center;cursor:pointer;height:38px;line-height:38px';
    label.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      apply(1);
    });

    lockBtn = makeButton('鎖', function () { setClock(!clock.on); });
    var jump = makeButton('»', jumpForward);
    var pipBtn = makeButton('畫', pip, true);

    panel.appendChild(dec);
    panel.appendChild(label);
    panel.appendChild(inc);
    panel.appendChild(lockBtn);
    panel.appendChild(jump);
    panel.appendChild(pipBtn);
    document.body.appendChild(panel);
    enableDrag();
    render();
  }

  /* ============ 8. 啟動 ============ */

  window.__speed = apply;
  window.__pp = {
    lock: setClock,
    jump: jumpTo,
    pip: pip,
    real: function () {
      var v = pickVideo();
      return v ? realTime(v) : null;
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildPanel);
  } else {
    buildPanel();
  }
  window.addEventListener('load', buildPanel);
  setTimeout(buildPanel, 2000);
})();
