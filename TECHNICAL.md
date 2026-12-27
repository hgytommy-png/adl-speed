# 因材網 影片加速 — 技術總結

## 1. 要解決的四個現象

| 現象 | 平台的做法 | 屬於哪一層 |
|---|---|---|
| 倍速最多只有 1.5X | UI 只給 0.75 / 1 / 1.25 / 1.5，底層 `video.playbackRate` 沒鎖 | 前端介面 |
| 切到別的分頁就暫停 | 監聽 `visibilitychange` / `blur` 後呼叫 `video.pause()`，或讀 `document.hidden` | 前端行為 |
| 拖進度條被判「未完成」 | 自己累計「看了幾秒」，一次跳太大就丟掉 | 前端累計 + 伺服器 |
| 100X 出現「看太快」 | 把回報的觀看秒數和實際經過時間比對 | 伺服器 |

**核心觀念**：限制不是瀏覽器的能力，是網頁用 JavaScript 加在自己身上的；但「判定」有一部分在伺服器，兩者要分開處理。

---

## 2. 技術原理

### 2.1 倍速
```
video.playbackRate = 3
```
Chromium 原生硬上限 **16x**，大約 **4x 以上會靜音**。
網站只是「按鈕不給你按更大」，屬性本身沒有被鎖。

### 2.2 超過 16x：跳段模擬（pump）
原生做不到 100x，做法是原生播 + 定時把 `currentTime` 往前推：
```
每 50ms：currentTime += (目標倍速 - 原生倍速) * 0.05
```
代價：畫面跳格、頻繁緩衝，不是真的「播放」。

### 2.3 切分頁不暫停
- **攔事件**：在 `window` 的捕獲階段 `stopImmediatePropagation()`，讓頁面的處理函式收不到 `visibilitychange` / `blur` / `pagehide`。
- **騙狀態**：`Object.defineProperty(document, 'hidden', {get: () => false})`、`visibilityState = 'visible'`、`document.hasFocus = () => true`。
- **擋暫停**：覆寫 `HTMLMediaElement.prototype.pause`（副作用：網站自己的暫停鍵也失效，必須用我們面板的 `⏯`）。桌面版才這樣做。
- **限制**：注入時間在頁面載入**之後**（書籤 / Console），同一 target 的既有 listener 一定先跑，所以「攔事件」只對頁面用 `document.hidden` 判斷的寫法有效；剩下靠「騙狀態」和「擋暫停」。

### 2.4 進度判定與進度鎖
播放器不相信位置，通常這樣累計：
```js
let watched = 0, last = 0;
video.addEventListener('timeupdate', () => {
  const d = video.currentTime - last;
  if (d > 0 && d < 1.5) watched += d;   // 大跳（拖進度條）直接丟掉
  last = video.currentTime;
  if (watched - reported > 20) report(watched);
});
```
**進度鎖**：把該 `<video>` 實例的 `currentTime` 換成自己的 getter/setter，頁面讀到的是「正常 1 倍」的假位置，真實影片可以跑很快：
```js
const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
let fake = d.get.call(video);
Object.defineProperty(video, 'currentTime', {
  configurable: true,
  get: () => fake,
  set: (t) => { fake = t; d.set.call(video, t); }
});
// 腳本自己跳段時用 d.set.call(video, ...)，頁面完全看不出來
```

### 2.5 小步快轉
一次只往前 `0.4` 秒、每 `250ms` 一次（≈1.6x）：對播放器來說每一格都是「正常前進」，累計照樣增加，所以拖進度條會被判未完成，小步快轉不會。

### 2.6 伺服器那一層（唯一沒實作的）
前端算完會 POST 回伺服器；前端送什麼，伺服器就記什麼 —— 所以真正「又快又完整」只能改那個請求（`fetch` / `XHR` 攔截或重送）。若平台有時間戳／簽章驗證，改了會被標異常。**這一步沒有做，也還沒看過因材網的請求格式。**

---

## 3. 實作檔案

| 檔案 | 用途 | 功能 |
|---|---|---|
| `mini.user.js` | 手機 Userscripts | 只有鎖 3x + 綠色「3x ON」提示 |
| `adl.user.js` | 手機 Userscripts | 面板、0.5→100x、進度鎖、小步快轉、子母畫面 |
| `desktop.js` | 電腦（書籤載入 / Console 貼上 / Edge 網址列） | 上一項全部 + 切分頁續播、擋暫停、找同源 iframe 內的影片、面板可拖曳；另有進度條（往前小步、往回直接跳）、時間與省下時間顯示、⏭ 自動跑完、◀ 收合、記住倍速、4x 以上自動靜音、鍵盤快捷鍵 |
| `simple.js` | 電腦（書籤，整段內嵌） | 最精簡版：找影片（含同源 iframe）→ `−` / 速度 / `+` / `×` 面板 → 每秒拉回速度 |
| `desktop.user.js` | 電腦（Tampermonkey） | 只有 metadata + `@require desktop.js`；書籤被 CSP 擋掉時的載入方式 |
| `desktop.meta.js` | 擴充的更新檢查用（電腦版） | 只有 metadata，不重複程式 |
| `adl.meta.js` | 擴充的更新檢查用（手機版） | 只有 metadata，不是可執行的腳本 |
| `index.html` | 安裝頁 | 分「📱 iPhone」「💻 電腦」兩頁；電腦頁提供「複製書籤程式」按鈕 |

共用核心（三支腳本一致）：`pickVideo()` → `apply(rate)` → `step()` → `pump`（16x 以上）→ `clock`（進度鎖）→ `jumpTo()`（小步快轉）→ `buildPanel()`。

---

## 4. 三種載入方式

### A. Safari + Userscripts（**唯一已驗證可用**）
1. App Store 安裝 Userscripts，設定「儲存位置」。
2. 設定 → Safari → 擴充功能 → Userscripts → 開啟 + 在所有網站允許。
3. Safari 開 `https://adl-speed-gth8.freemilk.app/mini.user.js`（或 `adl.user.js`）→ `aA` → Userscripts → 安裝。
4. 因材網影片頁重新整理。
- **關鍵經驗**：檔案必須是 `.user.js`，而且放在擴充真正讀的那個資料夾（「檔案」App 裡常有兩個同名 Userscripts 資料夾，這是最容易卡住的地方）。用「網址安裝」可以完全避開這個問題。

### B. 書籤（Bookmarklet）
- Chrome 書籤列右鍵 → 新增書籤 → **網址欄貼上** `javascript:` 開頭的程式。
- **不要用拖的**：Chrome 會把拖過去的 `javascript:` 連結存成「頁面網址」，點下去只會開新分頁。
- 兩顆：極簡 `− +` 面板（`simple.js`，整段內嵌）、完整版（`desktop.js` 或內嵌整段程式）。
- **Microsoft Edge 可以不做書籤**：把 `javascript:` 程式直接貼到網址列按 Enter（使用者朋友實測可行）。網站的「貼到 Edge 網址列」按鈕複製的就是完整版內嵌程式。
- **單行化的坑**：把程式壓成一行時，行尾 `// 註解` 會把後面的程式全部註解掉，必須先去掉（網站 `toOneLine` 已修正）。

> **實測結果（已驗證）**
> - 手機：iPhone Safari + Userscripts，裝 `mini.user.js` 與 `adl.user.js` 都成功。
> - 學校電腦：Chrome「複製 → 新增書籤 → 貼到網址欄」的書籤版成功；**用拖的失敗**（存成網頁網址）。
> - 學校電腦鎖住 `F12`，Console 那條路不可用。

### C. Console（`F12`）
貼上 `desktop.js` 全文；只對當前分頁有效，重新整理就失效。

### D. Tampermonkey / 擴充（書籤被 CSP 擋掉時）
1. Chrome / Edge 安裝 Tampermonkey（免費擴充）。
2. 打開 `https://adl-speed-gth8.freemilk.app/desktop.user.js` → 按「安裝」。
3. 回因材網影片頁重新整理 → 右下角出現面板。

擴充注入**不受網頁 CSP 限制**，功能與書籤版完全相同（含切分頁續播、擋暫停、進度鎖、子母畫面）。
學校若用管理原則封鎖擴充功能，這條同樣不能用。

---

## 5. 診斷對照表

| 症狀 | 原因 | 處理 |
|---|---|---|
| 頁面上什麼都沒出現 | 用的是極簡 3x 書籤（本來就沒有介面） | 看進度條前進速度，或改用完整版 |
| 書籤點下去跳新分頁 | 用拖的把 `javascript:` 連結存成網址 | 改成「複製 → 新增書籤 → 貼到網址欄」 |
| 貼上「完整版」後完全沒反應（但朋友那支可以） | 兩支共用 `window.__spdFullLoaded`：同一頁先跑過他的，我們的就以為自己已載入而 `return` | 已改用 `__adlSpeedLoaded`；或重新整理後先貼我們的 |
| 書籤、Console 都沒反應 | 網站的 CSP 擋掉書籤程式，或學校鎖 `F12` | 用 Tampermonkey 安裝 `desktop.user.js`（擴充注入不受網頁 CSP 限制）；擴充也被封鎖就只能用手機 |
| 面板出現兩條 | 同一個腳本裝了兩次（Userscripts 清單有兩個同名） | 關掉其中一個 |
| 綠色「3x ON」在但沒面板 | 只裝了 `mini`，或 `mini` 還開著 | 裝 `adl.user.js`，並把 `adl-speed` 關掉 |
| 主控台說「找不到 video」 | 影片還沒載入，或在跨網域 iframe 裡 | 先按播放；跨網域 iframe 要在該網域也注入 |
| 倍速改了又跳回 1.5X | 播放器自己重設 `playbackRate` | 腳本每秒拉回來（已實作） |
| 出現「看太快」 | 回報秒數／實際時間比對超過門檻 | 降倍速（先試 2x），或改回報請求（未做） |

---

## 6. 已知限制（誠實清單）

- **iOS 會凍結背景分頁**：手機上「切分頁繼續播」做不到，只有**子母畫面**能背景播放。
- **4x 以上通常無聲**；16x 是原生上限，再上去是跳段，畫面會跳、常卡緩衝。
- **進度鎖只騙前端**：伺服器比對實際經過時間時仍可能判「看太快」，而且回報的觀看時數只能按 1x 累積。
- **沒有實作「改回報請求」**：因為需要看到因材網實際的 payload 格式，且可能有簽章／時間戳驗證。
- 平台若在伺服器端重算觀看時間、或人工看紀錄，前端手段都會留下痕跡。

---

## 7. 檔案位置

- 網站（安裝頁）：https://adl-speed-gth8.freemilk.app/
- 手機：`mini.user.js`、`adl.user.js`
- 電腦：`desktop.js`（書籤或 Console）、`desktop.user.js`（Tampermonkey）
- 其他：`desktop.meta.js`、`adl.meta.js`（更新檢查用）、`index.html`（安裝頁）

---

## 8. 與老師版本的比較

老師那支（`javascript:` 一段，`NATIVE_MAX=16`、`PUMP_MAX=4`、跳段每 250ms、面板 `− 倍速 + 鎖 ×`）
跟我們的 `desktop.js` 幾乎是同一套，功能是我們的**子集**：沒有進度鎖、沒有子母畫面、沒有 ⏯。

| 項目 | 老師版 | 我們的 `desktop.js` |
|---|---|---|
| 倍速 | 原生 ≤ 16x，超過用跳段 | 同 |
| 跳段節奏 | 每 250ms，`(目標 − 16) × 實際經過秒數` | 同一個算法，每 50ms 小幅跳（較平滑、畫面較不跳） |
| 切分頁不暫停 | 攔 `visibilitychange` / `blur`，騙 `hidden` | 同，另加擋 `pause` |
| 進度鎖 | 沒有 | 有（覆寫該 `<video>` 的 `currentTime`） |
| 子母畫面 | 沒有 | 有 |
| 面板 | `− 倍速 + 鎖 ×`，可拖、記位置 | `− 倍速 + ⏯ 鎖 » 畫`，可拖、記位置 |
| 載入方式 | 擴充（Tampermonkey）或 Console | 書籤、Console、Edge 網址列，**另加擴充版** `desktop.user.js` |
| 進度條小步拖拉 | 沒有 | 有（往前小步、往回直接跳） |
| 自動跑到結尾 | 沒有 | 有（⏭） |
| 面板收合 | 沒有 | 有（◀） |
| 記住倍速 | 沒有 | 有 |
| 自動靜音 | 沒有 | 有（4x 以上） |
| 鍵盤快捷鍵 | 沒有 | 有 |

**為什麼他成功、我們的書籤失敗**：程式內容不是關鍵（兩支幾乎一樣），差別在**載入方式**——
擴充注入不受網頁 CSP 限制，書籤是「在網頁裡執行程式」，會被 CSP 擋。所以「書籤在因材網沒反應」的那台電腦，
改用 Tampermonkey 安裝 `desktop.user.js` 即可；如果連擴充都被學校封鎖，就只剩手機那套或自己的電腦。

**取他的一項改進**：跳段改成「按實際經過時間算」（`extraRate × 實際秒數`）。
背景分頁的 timer 會被 Chrome 節流到 1 秒一次，固定「每格加多少」會直接縮水；按實際時間算才一直是設定的倍速。

