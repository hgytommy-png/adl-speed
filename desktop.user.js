// ==UserScript==
// @name         因材網 影片加速 — 電腦完整版（Tampermonkey）
// @namespace    local.helper
// @version      1.2
// @description  書籤被網頁的安全性設定（CSP）擋掉時用這條：以擴充注入，不受網頁 CSP 限制
// @match        https://adl.edu.tw/*
// @match        https://*.adl.edu.tw/*
// @run-at       document-start
// @noframes
// @grant        none
// @require      https://adl-speed-gth8.freemilk.app/desktop.js
// @updateURL    https://adl-speed-gth8.freemilk.app/desktop.meta.js
// @downloadURL  https://adl-speed-gth8.freemilk.app/desktop.user.js
// ==/UserScript==

// 這裡沒有程式：功能全部在 desktop.js（同一站上的檔案），用 @require 載入。
// 這樣只需要維護一份程式，書籤版和擴充版行為完全一樣。
//
// 安裝：Chrome / Edge 裝 Tampermonkey（免費）→ 打開
//   https://adl-speed-gth8.freemilk.app/desktop.user.js → 按「安裝」→
//   回因材網影片頁重新整理，右下角會出現 − 1x + ⏯ 鎖 » 畫。
//
// 學校若用管理原則封鎖擴充功能，這條也一樣不能用；那就只能用手機，或自己的電腦。
