/* 極簡書籤版：找影片（含同源 iframe）→ 顯示 − / 速度 / + / × 面板 → 每秒把速度拉回。
   由 https://adl-speed-gth8.freemilk.app/ 的「極簡 − + 面板」按鈕複製成 javascript: 書籤使用。
   這個版本不含 100x 跳段、進度鎖、子母畫面；要那些請用 desktop.js。 */

var old = document.getElementById('_force_spd_');
if (old && old.parentNode) { old.parentNode.removeChild(old); }

function getV() {
  var i;
  var v = document.querySelector('video');
  if (v && (v.currentSrc || v.src || v.readyState > 0)) { return v; }

  var frames = document.querySelectorAll('iframe');
  for (i = 0; i < frames.length; i++) {
    try {
      var d = frames[i].contentDocument;
      if (!d) { continue; }
      var iv = d.querySelector('video');
      if (iv && (iv.currentSrc || iv.src || iv.readyState > 0)) { return iv; }
    } catch (err) { /* 跨網域 iframe，正常拿不到 */ }
  }
  return v || null;
}

var video = getV();
if (!video) {
  alert('找不到影片元素：先按一下播放，或這支影片在別的網域的 iframe 裡（那種書籤碰不到）');
  return;
}

var box = document.createElement('div');
box.id = '_force_spd_';
box.setAttribute('style', 'position:fixed;top:5%;left:50%;transform:translateX(-50%);z-index:2147483647;display:flex;align-items:center;gap:8px;padding:8px 12px;border-radius:10px;background:rgba(0,0,0,.82);color:#fff;font:700 16px -apple-system,"PingFang TC",sans-serif;box-shadow:0 3px 14px rgba(0,0,0,.4)');

var out = document.createElement('span');
out.textContent = '1x';
out.setAttribute('style', 'min-width:44px;text-align:center');

function setR(r) {
  var el = getV();
  if (!el) { return; }
  r = Math.max(0.25, Math.min(16, Math.round(r * 4) / 4));
  el.defaultPlaybackRate = r;
  el.playbackRate = r;
  out.textContent = r + 'x';
}

function makeBtn(text, action) {
  var b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.setAttribute('style', 'all:unset;cursor:pointer;min-width:32px;height:32px;border-radius:8px;background:rgba(255,255,255,.18);text-align:center;font:700 18px/32px -apple-system,sans-serif');
  b.addEventListener('click', function (e) {
    e.preventDefault();
    e.stopPropagation();
    action();
  });
  return b;
}

var down = makeBtn('−', function () {
  var el = getV();
  if (!el) { return; }
  setR((el.playbackRate || 1) - 0.25);
});

var up = makeBtn('+', function () {
  var el = getV();
  if (!el) { return; }
  setR((el.playbackRate || 1) + 0.25);
});

var close = makeBtn('×', function () {
  if (box && box.parentNode) { box.parentNode.removeChild(box); }
});

box.appendChild(down);
box.appendChild(out);
box.appendChild(up);
box.appendChild(close);
document.documentElement.appendChild(box);

setR(video.playbackRate || 1);

setInterval(function () {
  var el = getV();
  if (!el) { return; }
  var want = parseFloat(out.textContent) || 1;
  if (Math.abs(el.playbackRate - want) > 0.01) {
    el.playbackRate = want;
  }
}, 1000);
