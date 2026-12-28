// 因材網 影片加速 — 電腦完整版（用書籤載入，不需要任何擴充）
// 由 https://adl-speed-gth8.freemilk.app/ 上的「完整版」書籤載入這裡。
//
// 功能：
//   −  +        倍速（0.5 → 100x，超過 16x 用跳段模擬）
//   中間數字      點一下回 1x
//   ⏯            播放 / 暫停（網站自己按的暫停會被擋掉，所以用這顆）
//   鎖            進度鎖：頁面讀到的播放位置改由腳本控制
//   »             小步快轉 10%（一次只走 0.4 秒，看起來像正常播放）
//   ⏭            自動小步快轉到結尾（每一步 0.4 秒，不會被判「跳過」）
//   畫            子母畫面（切到別的 App / 視窗時繼續播）
//   –            收合面板成一個小數字
//   進度條        拖到哪就「小步」走到哪（同樣是 0.4 秒一步）
//   時間          目前位置 / 總長，以及這個分頁累計省下的時間
//
// 其他：
//   記住倍速      下次開影片頁自動套用上次的倍速
//   自動靜音      4x 以上自動靜音（避免變調的怪聲），降回 4x 以下會還原
//   鍵盤快捷鍵    + / - 加減速、0 回 1x、p 播放暫停、l 進度鎖、j 快轉、
//                 a 自動跑完、i 子母畫面、h 收合面板
//
// 主控台介面：window.__spd.rate(3) / .lock(true) / .jump(0.5) / .auto() / .pauseBlock(false)

(function () {
  'use strict';

  // 用自己的旗標，不要跟別人（例如朋友那支）共用 __spdFullLoaded：
  // 同一頁先跑過他那支，旗標就被設成 true，我們的會被誤判成「已載入」而直接結束。
  if (window.__adlSpeedLoaded) { return; }
  window.__adlSpeedLoaded = true;

  var NATIVE_MAX = 16;   // Chromium 原生 playbackRate 上限
  var PUMP_MAX = 4;      // 用跳段模擬時的原生播放速率
  var TICK_MS = 50;      // 跳段間隔
  var JUMP_STEP = 0.4;   // 小步快轉一次幾秒
  var JUMP_EVERY = 250;  // 小步快轉間隔
  var POS_KEY = '__spd_panel_pos__';
  var RATE_KEY = '__spd_rate__';
  var SILENT_ABOVE = 4;  // 超過這個倍速自動靜音
  var AUTO_STEP = 0.4;   // 自動快轉每步幾秒（要小於播放器「跳太大就丟掉」的門檻）

  var desired = 1;
  var locked = false;
  var pumpId = null;
  var autoId = null;     // 自動跑到結尾
  var panel = null;
  var label = null;
  var lockBtn = null;
  var autoBtn = null;
  var collapseBtn = null;
  var bodyEl = null;
  var seekRow = null;
  var seekEl = null;
  var timeEl = null;
  var seeking = false;   // 使用者正在拖進度條
  var collapsed = false;
  var mutedByUs = false;
  var savedMuted = false;
  var savedMs = 0;       // 這個分頁累計省下的毫秒
  var pendingRate = null; // 影片還沒出現時先記著倍速
  var seekTimer = null;  // 進度條小步前進的計時器
  var stealth = false;   // 隱形倍速：頁面讀到的 playbackRate 固定回報 1
  var stealthVideo = null;
  var STEALTH_REPORT = 1;
  var stealthBtn = null;
  var nativePR = (function () {
    var d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'playbackRate');
    return d && d.get && d.set ? d : null;
  })();

  var LADDER = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 6, 8, 12, 16, 30, 50, 100];

  /* ================= 1. 找出影片（含同源 iframe） ================= */

  function documents() {
    var out = [document];
    var frames = document.querySelectorAll('iframe, frame');
    for (var i = 0; i < frames.length; i++) {
      try {
        var d = frames[i].contentDocument;
        if (d && d.documentElement && out.indexOf(d) < 0) { out.push(d); }
      } catch (err) { /* 跨網域的 iframe 拿不到，正常 */ }
    }
    return out;
  }

  function allVideos() {
    var docs = documents();
    var out = [];
    for (var i = 0; i < docs.length; i++) {
      var list = docs[i].querySelectorAll('video');
      for (var k = 0; k < list.length; k++) { out.push(list[k]); }
    }
    return out;
  }

  function pickVideo() {
    var list = allVideos();
    var best = null;
    var bestArea = -1;
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      var r = null;
      try { r = v.getBoundingClientRect(); } catch (err) { r = null; }
      var area = r ? Math.max(r.width, 0) * Math.max(r.height, 0) : 0;
      if (area > bestArea) {
        bestArea = area;
        best = v;
      }
    }
    return best;
  }

  /* ================= 2. 切分頁繼續播 ================= */

  function blockDoc(d) {
    if (!d || d.__spdBlocked) { return; }
    d.__spdBlocked = true;

    var w = d.defaultView;
    if (w) {
      ['visibilitychange', 'webkitvisibilitychange', 'blur', 'pagehide', 'freeze'].forEach(function (type) {
        w.addEventListener(type, function (e) { e.stopImmediatePropagation(); }, true);
      });
    }

    try { Object.defineProperty(d, 'hidden', { configurable: true, get: function () { return false; } }); } catch (err) { /* ignore */ }
    try { Object.defineProperty(d, 'visibilityState', { configurable: true, get: function () { return 'visible'; } }); } catch (err) { /* ignore */ }
    try { Object.defineProperty(d, 'webkitHidden', { configurable: true, get: function () { return false; } }); } catch (err) { /* ignore */ }
    try { Object.defineProperty(d, 'webkitVisibilityState', { configurable: true, get: function () { return 'visible'; } }); } catch (err) { /* ignore */ }
    try { d.hasFocus = function () { return true; }; } catch (err) { /* ignore */ }
  }

  function blockAll() {
    var docs = documents();
    for (var i = 0; i < docs.length; i++) { blockDoc(docs[i]); }
  }

  // 有的播放器是無條件呼叫 video.pause()，那就把 pause 改成沒作用。
  // 你要暫停時用面板的 ⏯（或主控台 __spd.pauseBlock(false) 再按網站的暫停）。
  var pauseBlock = true;
  var nativePause = HTMLMediaElement.prototype.pause;
  try {
    HTMLMediaElement.prototype.pause = function () {
      if (pauseBlock) { return; }
      return nativePause.call(this);
    };
  } catch (err) { /* ignore */ }

  /* ================= 3. 進度鎖 ================= */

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

  // 隱形倍速：實際用原生 setter 改速度，但頁面讀 v.playbackRate 永遠是 1
  function setRate(v, r) {
    if (v && stealthVideo === v && nativePR) {
      nativePR.set.call(v, r);
    } else if (v) {
      v.playbackRate = r;
    }
  }

  function removeStealth() {
    if (stealthVideo) {
      try { delete stealthVideo.playbackRate; } catch (err) { /* ignore */ }
      stealthVideo = null;
    }
  }

  function installStealth(v) {
    if (!nativePR || !v) { return; }
    if (stealthVideo === v) { return; }
    removeStealth();
    try {
      Object.defineProperty(v, 'playbackRate', {
        configurable: true,
        enumerable: true,
        get: function () { return STEALTH_REPORT; },
        set: function (r) { nativePR.set.call(v, r); }
      });
      stealthVideo = v;
    } catch (err) {
      console.warn('[speed] 無法安裝隱形倍速', err);
      stealthVideo = null;
    }
  }

  function toggleStealth() {
    stealth = !stealth;
    if (stealth) {
      var v = pickVideo();
      if (v) { installStealth(v); }
    } else {
      removeStealth();
    }
    render();
  }

  // 網站在監聽 ratechange 時，也會看到我們改速度；隱形模式把事件擋掉
  try {
    window.addEventListener('ratechange', function (e) {
      if (stealth && e.target && e.target.tagName === 'VIDEO') {
        e.stopImmediatePropagation();
      }
    }, true);
  } catch (err) { /* ignore */ }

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
    clock.on = !!on;
    if (clock.on) {
      var v = pickVideo();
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

  /* ================= 4. 倍速 ================= */

  function stopPump() {
    if (pumpId !== null) {
      clearInterval(pumpId);
      pumpId = null;
    }
  }

  function saveRate(rate) {
    try { localStorage.setItem(RATE_KEY, String(rate)); } catch (err) { /* ignore */ }
  }

  function loadRate() {
    try {
      var r = parseFloat(localStorage.getItem(RATE_KEY));
      if (isFinite(r) && r >= 0.5 && r <= 100) { return r; }
    } catch (err) { /* ignore */ }
    return 1;
  }

  function apply(rate) {
    var v = pickVideo();
    desired = rate;
    pendingRate = null;
    saveRate(rate);

    if (!v) {
      pendingRate = rate;   // 影片出現後再套用
      console.warn('[speed] 找不到 <video>，等影片出現再套用');
      render();
      return;
    }

    stopPump();

    if (rate <= NATIVE_MAX) {
      v.defaultPlaybackRate = rate;
      setRate(v, rate);
    } else {
      var native = Math.min(rate, PUMP_MAX);
      v.defaultPlaybackRate = native;
      setRate(v, native);
      // 還差幾倍，用「實際經過時間」算，而不是固定每格加多少：
      // 背景分頁的 timer 會被 Chrome 節流到 1 秒一次，固定加量會直接縮水，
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

    updateMute();
    render();
  }

  // 4x 以上自動靜音（聲音會變怪），降回 4x 以下還原
  function updateMute() {
    var v = pickVideo();
    if (!v) { return; }
    if (desired > SILENT_ABOVE) {
      if (!mutedByUs) { savedMuted = v.muted; mutedByUs = true; }
      v.muted = true;
    } else if (mutedByUs) {
      v.muted = savedMuted;
      mutedByUs = false;
    }
  }

  function step(dir) {
    var idx = 0;
    for (var k = 0; k < LADDER.length; k++) {
      if (LADDER[k] <= desired + 0.001) { idx = k; }
    }
    idx = Math.min(LADDER.length - 1, Math.max(0, idx + dir));
    apply(LADDER[idx]);
  }

  /* ================= 5. 每秒把倍速拉回來 ================= */

  setInterval(function () {
    blockAll();
    if (pendingRate !== null && pickVideo()) { apply(pendingRate); }
    var list = allVideos();
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      var want = desired > NATIVE_MAX ? Math.min(desired, PUMP_MAX) : desired;
      if (stealthVideo === v && nativePR) {
        if (Math.abs(nativePR.get.call(v) - want) > 0.01) { nativePR.set.call(v, want); }
      } else if (Math.abs(v.playbackRate - want) > 0.01) {
        v.playbackRate = want;
      }
    }
    if (stealth) {
      var sv = pickVideo();
      if (sv && stealthVideo !== sv) { installStealth(sv); setRate(sv, desired > NATIVE_MAX ? Math.min(desired, PUMP_MAX) : desired); }
    }
    if (clock.on) {
      var main = pickVideo();
      if (main && clock.video !== main) { installClock(main); }
    }
    if (panel && !panel.isConnected && document.body) {
      document.body.appendChild(panel);
    }
  }, 1000);

  /* ================= 6. 小步快轉 ================= */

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

  // 進度條：往前拖用小步走（每 250ms 0.4 秒），往回拖直接跳（倒退不算跳過）
  function seekTo(fraction) {
    var v = pickVideo();
    if (!v) { return; }
    var dur = v.duration;
    if (!isFinite(dur) || dur <= 0) { return; }
    var target = Math.max(0, Math.min(dur - 0.2, dur * fraction));
    if (seekTimer !== null) { clearInterval(seekTimer); seekTimer = null; }

    var cur = realTime(v);
    if (target <= cur) {
      setRealTime(v, target);
      if (clock.on) { clock.value = target; }
      return;
    }
    seekTimer = setInterval(function () {
      var el = pickVideo();
      if (!el) { clearInterval(seekTimer); seekTimer = null; return; }
      var now = realTime(el);
      if (now >= target - 0.05) { clearInterval(seekTimer); seekTimer = null; return; }
      var next = Math.min(target, now + JUMP_STEP);
      setRealTime(el, next);
      if (clock.on) { clock.value = next; }
    }, JUMP_EVERY);
  }

  // 自動跑到結尾：每 250ms 前進 0.4 秒；播放中會再疊加原本的倍速
  function stopAuto() {
    if (autoId !== null) { clearInterval(autoId); autoId = null; }
    render();
  }

  function toggleAuto() {
    if (autoId !== null) { stopAuto(); return; }
    var v = pickVideo();
    if (!v) { return; }
    if (v.paused) { togglePlay(); }
    autoId = setInterval(function () {
      var el = pickVideo();
      if (!el) { return; }
      var dur = el.duration;
      if (!isFinite(dur) || dur <= 0) { return; }
      var cur = realTime(el);
      if (cur >= dur - 0.3) { stopAuto(); return; }
      if (el.paused) { return; }
      var next = Math.min(dur - 0.2, cur + AUTO_STEP);
      setRealTime(el, next);
      if (clock.on) { clock.value = next; }
    }, JUMP_EVERY);
    render();
  }

  function toggleCollapse() {
    collapsed = !collapsed;
    bodyEl.style.display = collapsed ? 'none' : 'flex';
    seekRow.style.display = collapsed ? 'none' : 'flex';
    collapseBtn.textContent = collapsed ? '▶' : '◀';
  }

  /* ================= 7. 播放 / 暫停 與 子母畫面 ================= */

  function togglePlay() {
    var v = pickVideo();
    if (!v) { return; }
    if (v.paused) {
      var p = v.play();
      if (p && p.catch) { p.catch(function () { /* ignore */ }); }
    } else {
      nativePause.call(v);
    }
  }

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

  /* ================= 8. 面板 ================= */

  function makeButton(text, onClick, wide) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.style.cssText = [
      'all:unset', 'box-sizing:border-box', 'cursor:pointer',
      'min-width:' + (wide ? '40px' : '30px') + 'px', 'height:34px',
      'padding:0 5px', 'border-radius:8px',
      'background:rgba(255,255,255,.18)',
      'font:600 14px/34px -apple-system,"PingFang TC",sans-serif',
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
      lockBtn.style.background = clock.on ? 'rgba(34,197,94,.9)' : 'rgba(255,255,255,.18)';
    }
    if (autoBtn) {
      autoBtn.style.background = autoId !== null ? 'rgba(59,130,246,.9)' : 'rgba(255,255,255,.18)';
    }
    if (stealthBtn) {
      stealthBtn.style.background = stealth ? 'rgba(168,85,247,.9)' : 'rgba(255,255,255,.18)';
    }
  }

  function fmt(sec) {
    if (!isFinite(sec) || sec < 0) { sec = 0; }
    var s = Math.floor(sec % 60);
    var m = Math.floor(sec / 60) % 60;
    var h = Math.floor(sec / 3600);
    var mm = h > 0 ? (m < 10 ? '0' + m : '' + m) : '' + m;
    return (h > 0 ? h + ':' : '') + mm + ':' + (s < 10 ? '0' + s : s);
  }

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
      if (e.target && (e.target.tagName === 'BUTTON' || e.target.tagName === 'INPUT')) { return; }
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
      'position:fixed', 'right:8px', 'top:150px', 'z-index:2147483647',
      'display:flex', 'flex-direction:column', 'gap:5px', 'touch-action:none',
      'padding:6px 8px', 'border-radius:12px',
      'background:rgba(17,24,39,.92)', 'color:#fff',
      'font:600 14px/1.2 -apple-system,"PingFang TC",sans-serif',
      'user-select:none', '-webkit-user-select:none',
      'box-shadow:0 3px 14px rgba(0,0,0,.35)'
    ].join(';');

    ['click', 'mousedown', 'touchstart', 'pointerdown'].forEach(function (t) {
      panel.addEventListener(t, function (e) { e.stopPropagation(); });
    });

    var topRow = document.createElement('div');
    topRow.style.cssText = 'display:flex;align-items:center;gap:4px';

    bodyEl = document.createElement('div');
    bodyEl.style.cssText = 'display:flex;align-items:center;gap:4px';

    var dec = makeButton('−', function () { step(-1); });
    var inc = makeButton('+', function () { step(1); });

    label = document.createElement('span');
    label.style.cssText = 'min-width:38px;text-align:center;cursor:pointer;height:34px;line-height:34px';
    label.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      apply(1);
    });

    var playBtn = makeButton('⏯', togglePlay);
    lockBtn = makeButton('鎖', function () { setClock(!clock.on); });
    stealthBtn = makeButton('隱', toggleStealth);
    var jumpBtn = makeButton('»', jumpForward);
    autoBtn = makeButton('⏭', toggleAuto);
    var pipBtn = makeButton('畫', pip, true);
    collapseBtn = makeButton('◀', toggleCollapse);

    bodyEl.appendChild(dec);
    bodyEl.appendChild(inc);
    bodyEl.appendChild(playBtn);
    bodyEl.appendChild(lockBtn);
    bodyEl.appendChild(stealthBtn);
    bodyEl.appendChild(jumpBtn);
    bodyEl.appendChild(autoBtn);
    bodyEl.appendChild(pipBtn);

    topRow.appendChild(collapseBtn);
    topRow.appendChild(label);
    topRow.appendChild(bodyEl);

    seekRow = document.createElement('div');
    seekRow.style.cssText = 'display:flex;align-items:center;gap:6px';

    seekEl = document.createElement('input');
    seekEl.type = 'range';
    seekEl.min = '0';
    seekEl.max = '1000';
    seekEl.step = '1';
    seekEl.value = '0';
    seekEl.style.cssText = 'flex:1;min-width:120px;height:16px;margin:0;cursor:pointer;accent-color:#3b82f6';
    seekEl.addEventListener('pointerdown', function () { seeking = true; });
    seekEl.addEventListener('input', function () {
      var v = pickVideo();
      if (!v) { return; }
      seekEl.title = fmt((v.duration || 0) * (parseInt(seekEl.value, 10) / 1000));
    });
    seekEl.addEventListener('change', function () {
      seekTo(parseInt(seekEl.value, 10) / 1000);
      seeking = false;
    });
    seekEl.addEventListener('pointerup', function () { seeking = false; });

    timeEl = document.createElement('span');
    timeEl.style.cssText = 'min-width:96px;text-align:right;font-size:12px;opacity:.85;cursor:default';
    timeEl.textContent = '0:00 / 0:00';

    seekRow.appendChild(seekEl);
    seekRow.appendChild(timeEl);

    panel.appendChild(topRow);
    panel.appendChild(seekRow);
    document.body.appendChild(panel);

    // 每 500ms 更新進度條與時間，順便累計「省下的時間」
    var last = performance.now();
    setInterval(function () {
      var v = pickVideo();
      if (!v) { return; }
      var now = performance.now();
      var dt = (now - last) / 1000;
      last = now;
      if (!v.paused && desired > 1) { savedMs += dt * (desired - 1) * 1000; }

      var dur = v.duration;
      var pos = (clock.on && clock.video === v) ? clock.value : realTime(v);
      if (!seeking && isFinite(dur) && dur > 0) {
        seekEl.value = String(Math.round((pos / dur) * 1000));
      }
      timeEl.textContent = fmt(pos) + ' / ' + fmt(dur) + '  −' + fmt(savedMs / 1000);
    }, 500);

    enableDrag();
    render();
    console.log('[speed] 完整版已載入：' + LADDER.join(' / '));
  }

  /* ================= 9. 啟動 ================= */

  window.__spd = {
    rate: apply,
    lock: setClock,
    jump: jumpTo,
    pip: pip,
    auto: toggleAuto,
    seek: seekTo,
    collapse: toggleCollapse,
    playPause: togglePlay,
    stealth: toggleStealth,
    pauseBlock: function (on) {
      pauseBlock = !!on;
      console.log('[speed] 擋網站暫停 ' + (pauseBlock ? '開' : '關'));
    },
    video: pickVideo
  };

  // 鍵盤快捷鍵
  window.addEventListener('keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) { return; }
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) { return; }
    var k = e.key;
    if (k === '+' || k === '=') { step(1); }
    else if (k === '-' || k === '_') { step(-1); }
    else if (k === '0') { apply(1); }
    else if (k === 'p' || k === 'P') { togglePlay(); }
    else if (k === 'l' || k === 'L') { setClock(!clock.on); }
    else if (k === 's' || k === 'S') { toggleStealth(); }
    else if (k === 'j' || k === 'J') { jumpForward(); }
    else if (k === 'a' || k === 'A') { toggleAuto(); }
    else if (k === 'i' || k === 'I') { pip(); }
    else if (k === 'h' || k === 'H') { toggleCollapse(); }
    else { return; }
    e.preventDefault();
  }, true);

  blockAll();

  // 套用上次的倍速（影片可能還沒出現，先記著）
  var savedRate = loadRate();
  if (savedRate !== 1) {
    desired = savedRate;
    pendingRate = savedRate;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildPanel);
  } else {
    buildPanel();
  }
  window.addEventListener('load', buildPanel);
  setTimeout(buildPanel, 2000);
})();
