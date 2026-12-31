# 開發者設計精華日誌

## 專案概覽
- 目的：個人自用的 Chrome 擴充套件，做「網頁雙語對照」與「YouTube 即時雙語字幕」
- 核心功能：
  1. 網頁：點擊或 `Alt+A` 才翻譯，英文上方或下方插入中文，底色與字級可調（預設深紅、95%）
  2. YouTube：讀英文 CC，畫自己的雙語框，中文固定貼底
- 技術棧：Chrome Extension Manifest V3、原生 JavaScript（無建置工具、零執行期依賴）；翻譯預設用 Chrome 內建 Translator API（本機），可選 Google gtx
- 完整使用與開發說明見 `README.md`，資安設計見 `SECURITY.md`

## 架構設計

### 目錄結構
```
├── manifest.json        # 權限、YouTube 靜態注入、快捷鍵
├── background.js        # 按需注入、黑名單、訊息驗證、翻譯代理、快取、徽章
├── settings.js          # 設定唯一來源：預設值、sanitize、自動文字色
├── content-shared.js    # window.BT：狀態、佇列、節流、translate()
├── content-page.js      # 網頁模式
├── content-youtube.js   # YouTube 模式
├── content-index.js     # 入口：toggle、啟停、外觀、設定監聽
├── style.css            # CSS 變數驅動的樣式
├── popup.html / .js     # 工具列彈窗
└── tests/               # 單元測試 + Playwright e2e
```

### 模組職責
| 模組 | 職責 | 不做的事 |
|------|------|----------|
| `background` | 能不能注入、本機模式擋線上請求、驗證訊息、gtx、快取、徽章 | 不碰頁面 DOM；不跑本機翻譯 |
| `settings` | 預設值、驗證、文字色、套 CSS 變數 | 不讀寫頁面內容 |
| `content-shared` | 狀態、佇列、節流、本機 Translator、依引擎分流 | 不知道頁面結構 |
| `content-page` | 文字塊掃描、懶翻譯、插入 | 不處理 YouTube |
| `content-youtube` | 讀字幕行、合併逐字更新、雙語框 | 不處理一般網頁 |
| `content-index` | toggle、啟停、密碼欄位檢查、設定監聽 | 不含掃描邏輯 |
| `popup` | 觸發、授權、設定 | 不碰頁面 DOM |

### 資料流向（簡版，完整版見 README §3.4）
```
點擊 / Alt+A → background（黑名單 → 權限 → 注入）→ BT.toggle()
  → content-page / content-youtube → 佇列 → sendMessage('translate')
  → background（驗證 → 快取 → gtx）→ textContent 插入
popup → storage.sync → onChanged → 外觀即時套用 / 位置重建 / YouTube 啟停
```

## 關鍵設計決策

### 架構
- **MV3 + 無框架**：功能範圍小，WXT/React 會增加建置成本與供應鏈風險，KISS。
- **拆成多個內容腳本**：網頁與 YouTube 可以各自修改，互不牽連。
- **用 `window.BT` / `window.BT_SETTINGS`，不用 ES module**：content script 不支援 `import`，只能靠載入順序。順序寫在 `manifest.json` 和 `background.js` 的 `SCRIPT_FILES` 兩個地方，要一起改。
- **`settings.js` 是設定的唯一來源**：原本預設值在 popup 與 content-index 各寫一份，加了外觀設定後抽出來（DRY）。
- **翻譯放 background**：避開頁面 CORS，集中快取、驗證與換引擎。
- **引擎登錄表 `PROVIDERS`**：每個引擎只需實作 `translate(text)`。目前只有一個引擎，所以不做引擎選單（YAGNI）。

### 資安（詳見 SECURITY.md）
- **activeTab 按需注入**：沒點擊的網站完全讀不到。代價是失去全站自動翻譯。
- **黑名單在注入前檢查**：被拒的網站連內容腳本都不會載入。
- **gtx 是 optional 權限**：預設不送任何資料出去。
- **CSS 變數只接受 `#rrggbb`**：storage 可能被其他裝置寫入，避免把任意字串注入頁面樣式（e2e 有測 `red;} body{display:none`）。

### 網頁模式
- **只翻「最內層文字塊」**：`isLeafBlock()` 避免 `li > p` 父子重複翻譯。
- **IntersectionObserver 懶翻譯**：只翻視窗附近 300px 的段落。
- **可見性在 intersect 時才檢查**：`checkVisibility()` 要算樣式，整頁掃描時做太貴。
- **表格與列表把譯文塞進元素內部**：直接 `afterend` 會破壞 `tr` / `ul` 結構。
- **外觀變數掛在 `<html>`**：改底色或字級時所有譯文即時生效，不用重新翻譯。
- **文字色依底色自動挑**：用 WCAG 對比度選黑或白，選淺色底也看得清楚。

### YouTube 模式
- **讀 CC 的 DOM，不抓 timedtext**：不用解析字幕檔，自動跟播放器同步。代價是依賴 YouTube 的 DOM 結構。
- **隱藏原生字幕，自己畫雙語框**：中文塞在原生字幕框裡時，自動字幕逐字更新會整框重排，中文被下一行英文推走。改成以 bottom 定位、往上長的自訂框後，中文固定貼底。
- **逐字增加時合併請求**：「新文字以舊文字開頭」代表逐字長出來，等停頓 0.7 秒再翻，最多等 2.5 秒；換句時立刻翻。e2e 實測 9 次逐字更新只送 1 次。
- **只接受最新一次請求的結果**：避免舊句子的譯文晚回來蓋掉新的。
- **英文直接鏡像、不經翻譯**：英文沒有延遲，只有中文會稍微落後。

### 踩坑紀錄
- **被 Google 限流**：測試和 YouTube 逐字翻譯讓請求暴增，gtx 回 302 轉到 `google.com/sorry`。處理方式：e2e 改用假引擎、YouTube 合併請求；長期解法是 Phase 2 本機翻譯。
- **`permissions.request` 要在點擊處理函式裡直接呼叫**：前面先 `await` 其他東西會失去使用者手勢。
- **`storage.sync` 每分鐘最多寫 120 次**：滑桿和色盤拖動時只更新預覽（`input` 事件），放開才寫入（`change` 事件）。
- **節流要用 throttle，不能用 debounce**：YouTube 頁面一直在變動，debounce 會永遠不執行。
- **品牌版 Chrome 137+ 不能用 `--load-extension`**：自動化測試只能用 Chromium。
- **exFAT 外接碟會產生 `._*` 檔**：已加進 `.gitignore`。
- **e2e 捲到頁底後，頂端段落不會被懶翻譯**：測試要先捲回頂端。

## 如果重新設計

**軟體架構師視角**：
- 翻譯引擎改成批次 `translate(texts[]) → string[]`，減少請求數。
- YouTube 字幕來源抽成 Adapter，未來可以換成 timedtext 或「分頁音訊 + Whisper」，渲染層不用改。
- 長期維護就改用 WXT + TypeScript，用型別保護載入順序與 `window.BT` 的介面。

**目前技術債**：
- 載入順序寫在兩個地方（manifest 與 `SCRIPT_FILES`），容易漏改。
- YouTube 依賴 `.caption-visual-line` 等 DOM 選擇器，YouTube 改版就會壞。
- 引擎與模型在 sync、local 各存一份（R7），寫入一律走 `Settings.saveTrusted()`，直接寫 sync 會造成兩邊不一致。
- 沒有 icon 檔。
- 每頁配額存在 service worker 記憶體裡，worker 被回收就歸零，是軟性上限。

## 變更紀錄
- 2026-11-13：建立 MV3 骨架；實作網頁雙語對照（暗黃底）、YouTube 即時雙語字幕、彈窗開關。
- 2026-11-13：架構調整。`content.js` 拆成 shared / page / youtube / index；設定改用 `storage.sync`，新增譯文上下位置；翻譯加 8 秒逾時與引擎登錄表。
- 2026-11-13：專案搬到外接 SSD，建立 git repo。
- 2026-11-13：新增 `SECURITY.md` 資安重新規劃。
- 2026-11-13：完成資安 Phase 1（v0.3.0）。拿掉 `<all_urls>`，改用 activeTab 按需注入；gtx 改為 optional 權限；加入黑名單、密碼欄位拒絕、訊息驗證、每頁配額、隱藏文字過濾；log 不印原文；拿掉全站自動翻譯。
- 2026-11-13：v0.4.0。
  - 底色、字級可調，預設改成深紅 `#8b1a1a`、95%；文字色依底色自動挑；改設定即時生效。新增 `settings.js` 統一預設值與驗證。
  - YouTube 改成自己畫雙語框，中文固定貼底，修正中文被下一行英文推走的問題；逐字更新合併成一次請求。
  - 測試搬進 `tests/`（單元 + 46 項 e2e，翻譯引擎用假的）；新增開發說明書 `README.md`。
- 2026-11-13：repo 改為公開。公開前掃過整個歷史，沒有密鑰、私人信箱或本機帳號名稱。
- 2026-11-13：v0.5.0，資安 Phase 2 本機翻譯。
  - 新增引擎設定，預設本機（Chrome 內建 Translator API，`en → zh-Hant`），Google 改為選用。
  - 本機翻譯在內容腳本執行，不經 background；併發改成 1，因為 API 本來就依序處理。
  - 第一次使用要在頁面上點「下載並翻譯」，因為 `Translator.create()` 需要該頁面的使用者手勢，工具列和快捷鍵都不算。
  - background 在本機模式拒絕所有線上請求（`engine-local`）。不做本機失敗自動改用 Google，避免資料在使用者不知情時送出去。
  - `settings.js` 改用 `globalThis`，background 也用 `importScripts` 共用同一份預設值與驗證。
  - 新增徽章 `↓`（需下載），內容腳本可以回報狀態更新徽章；CSS 插入改成按分頁記錄，避免重複堆疊。
  - e2e 增加到 63 項，本機引擎用照真實規則寫的假 API（下載必須有使用者手勢）。
  - 踩坑：Chromium 的內容腳本有 `Translator`，也會回報 `downloadable`，但無頭模式的真實下載一直不會完成，拿掉 `--disable-component-update` 也一樣，只能在品牌版 Chrome 上驗證。
- 2026-11-13：v0.6.0，介面重新設計。
  - 視覺取材自中文閱讀：冷灰紙、藍黑墨、朱砂印。朱砂只用在印章與主要按鈕。刻意避開米色紙配陶土色、黑底螢光色這類常見樣板。
  - 只用系統字型：宋體當標題，蘋方當內文。不載入外部字型，因為這個擴充主打資料不出電腦。
  - 彈窗：印章標頭、引擎狀態徽章、分段按鈕取代單選和下拉、5 個預設色票加自訂、真正的英中對照預覽、YouTube 開關、黑名單收合、支援深色模式。樣式拆到 `popup.css`。
  - 下載提示條：印章、宋體標題、進度條，深色模式；動畫只有出現時一次，並且尊重「減少動態效果」設定。
  - 網頁譯文固定用蘋方，不繼承頁面字型，因為英文網站的字型沒有中文字形，會退回很醜的預設字。
  - 新增朱砂印工具列圖示（用 Chromium 渲染宋體「譯」）。
  - 踩坑：`all: unset` 的重設規則 `.bt-banner-actions button` 權重 (0,1,1) 比 `.bt-banner-go` 高，把按鈕底色洗掉了，改成 `.bt-banner .bt-banner-go`。
  - 踩坑：`.note { display: block }` 會蓋掉 `hidden` 屬性，彈窗加上 `[hidden] { display: none !important }`。
  - 彈窗收合時約 600px，剛好在 Chrome 彈窗的高度上限附近；之後再加設定要注意會出現捲軸。
- 2026-11-13：v0.7.0，Claude 引擎。
  - 使用者用自己的 Anthropic API 金鑰；Opus 5.5（預設）或 Haiku 5.5，由使用者選。不能用 Claude 訂閱的登入 token。
  - 用官方 SDK，不手刻 HTTP。SDK 用 esbuild 打包成 IIFE 放在 `vendor/`，讓 classic service worker 用 `importScripts` 載入；固定 1.3.0（發佈超過兩週）、`--ignore-scripts`、記錄 SHA-256。取捨：放棄「零依賴」，換來官方的錯誤類別、重試與請求格式。
  - 同一頁 150ms 內的段落合併成一次請求（最多 16 段或 8,000 字），用 structured outputs 取回 `{id, text}` 陣列。內容腳本的 Claude 併發開到 16，一批才裝得滿。
  - `effort: low`；Opus 開 `fallbacks: "default"`（拒答時由伺服器改用備援模型），Haiku 5.5 沒有伺服器端備援，所以不帶。
  - 金鑰：預設 `storage.session`（只在記憶體），勾「記住」才放 `storage.local`；`storage.local` 用 `setAccessLevel('TRUSTED_CONTEXTS')` 鎖住，內容腳本讀不到（e2e 實測回 blocked）。彈窗只顯示末 4 碼。
  - 提示注入：系統提示講明頁面文字不是指令；譯文比原文長 4 倍以上就丟掉；`console.anthropic.com` 加進黑名單。
  - 每次請求記下當天次數與估算花費，顯示在彈窗；「測試金鑰」用 `models.retrieve`，不花錢。
  - 快取鍵加上引擎與模型，切換後不會拿到別的引擎的結果。
  - 踩坑：SDK 1.x 的 `apiKeyAuth` 把金鑰放在 `Authorization: Bearer`，不是舊版的 `x-api-key`。用真的 SDK 加攔截 `fetch` 確認過，這是官方設計。
  - 測試：單元測試加 Claude 情境；e2e 79 項（假 SDK client），另外用真的 SDK 加假 `fetch` 驗證請求格式。真的 API 呼叫還沒用真金鑰跑過。
- 2026-11-16：v0.8.0，資安審查與修正（細節見 `SECURITY.md` §5.1）。
  - S1：Claude 每日花費上限（預設 US$1），每批送出前檢查。上限存 `storage.local` 不存 sync，因為 sync 內容腳本也能寫。
  - S2：開始翻譯後持續監看，出現密碼欄位（含 type 改成 password）就自動停止。原因：單頁應用切到登入頁不會重新載入，啟動時的檢查會漏掉。
  - S3：manifest 加 CSP，`connect-src` 只允許 Anthropic 與 Google 翻譯；就算打包的 SDK 被植入惡意程式碼，也送不出金鑰。
  - S4：`setAccessLevel` 也在 `onStartup`、`onInstalled` 呼叫。
  - S5：寬或高小於 4px 的段落不翻，擋 `font-size:0` 的隱藏文字。
  - S6：記錄正在翻譯的分頁，這些分頁一定能停止，不受權限、金鑰、上限檢查影響。
  - S7：`scripts/deploy-local.sh` 部署到 `~/Extensions`（APFS + FileVault），檔案設成唯讀；`--verify` 只比對內容。
  - 踩坑：`--verify` 一開始用 `rsync -a`，會比對權限位元，部署時刻意改成唯讀，結果每個檔案都被誤報；改用 `rsync -r --checksum` 只比內容。
  - 踩坑：每日上限一開始放 `storage.sync`，審查時發現內容腳本可以寫 sync，改放 `storage.local`。
  - 測試：e2e 91 項全過，包含 CSP 實測（`example.com` 被擋、`api.anthropic.com` 收到 401）；實際竄改部署檔，`--verify` 有抓到。
- 2026-11-16：v0.8.1，YouTube 字幕大小可以調整。
  - 問題：使用者反映 YouTube 字幕大小無法調整。原因：我們隱藏原生字幕、改畫自己的框，字級用「播放器寬度 × 2.6%」自己算，結果 YouTube 自己的字幕大小設定和 `+` / `-` 快捷鍵全部失效；彈窗的字級滑桿雖然有影響，但它是網頁譯文的設定（70–160%），放在「譯文外觀」底下，很難聯想到 YouTube。
  - 先排除一個假設：懷疑 YouTube 會洗掉 `<html>` 上的 CSS 變數，用真的 YouTube 觀察 8 秒，變數都還在，不是這個原因。
  - 修正：基準字級改讀原生字幕的 `getComputedStyle().fontSize`（原生字幕只是 opacity 0，還有排版），YouTube 的字幕設定與 `+` / `-` 恢復作用；新增獨立的「YouTube 字幕」滑桿（50–250%，`ytScale`），跟網頁字級分開。
  - 監看範圍加上 `style` 屬性：YouTube 按 `+` / `-` 時只改原生字幕的 inline style。
  - 順便修正原本就有的效能 bug：每次同步都重設英文的 `textContent`，會觸發自己的 MutationObserver，字幕在畫面上時每 150ms 空轉一次。改成值有變才寫入；e2e 量 1.2 秒內 0 次變動。
  - 測試：e2e 96 項，包含滑桿即時生效、模擬 `+` 鍵、網頁字級不影響 YouTube、閒置不空轉。
- 2026-11-16：v0.8.2，黑名單加入 `platform.claude.com`。原因：Anthropic Console 改到新網址，舊的黑名單只擋 `console.anthropic.com`；新建金鑰時完整金鑰只顯示一次，就在這個頁面上，不能被送去翻譯。
- 2026-11-16：v0.8.3，YouTube 中文幾乎不更新。
  - 原因：譯文回來時「只接受最新一句」。翻譯一句比字幕換句還慢時（Claude 要幾秒），每個譯文回來時字幕都換了，結果全部被丟掉，只有講者停下來時最後一句才翻得出來。另外過期的句子照樣送出，白花時間和額度。
  - 修正：譯文只要比畫面上的中文新就顯示；YouTube 同一時間只送一個請求，翻譯途中的新句子只保留最新一句（pending），中間的略過。不能用共用佇列做，因為 Google 併發 4、Claude 併發 16，每句一出現就送出，根本不會排隊。
  - 驗證：e2e 模擬每句翻 700ms、字幕每 250ms 換一句。修改前換句期間中文顯示 0 次、12 句送 12 次；修改後顯示 4 次、只送 5 次。
- 2026-11-16：打包給朋友安裝。
  - 結論：真正的一鍵安裝只能透過 Chrome 線上應用程式商店。商店外的 `.crx` 會被封鎖，`--load-extension` 在 Chrome 137 移除。
  - `scripts/package.sh` 產生兩個 zip：給朋友的安裝包（`extension/` + Mac `.command` + Windows `.bat` + `INSTALL.txt`），以及上架用的 zip（manifest 在根目錄）。
  - 安裝程式能自動的都自動：放到 `~/Extensions`、設唯讀、打開 `chrome://extensions`、把路徑放進剪貼簿；「載入未封裝項目」要使用者自己點。
  - 新增 `PRIVACY.md`（上架必填）。
  - 踩坑：`deploy-local.sh` 原本沒有排除新的 `packaging/`、`dist/`，會被一起部署進 Chrome 載入的資料夾；兩支腳本現在用同一套排除規則。
  - 踩坑：Windows 批次檔要 CRLF，打包時用 perl 轉換；`.command` 要保留執行權限，否則 Mac 點兩下打不開。
  - 驗證：在隔離的假家目錄跑 Mac 安裝程式（`open`、`pbcopy` 換成假的），兩次安裝（含覆蓋唯讀舊版）都成功；用 Chromium 載入裝出來的資料夾，SDK、設定、彈窗都正常。Windows 安裝程式沒有在 Windows 上實測。
- 2026-11-17：v0.8.4，Google AI 摘要等頁面的段落正文沒翻。
  - 原因：`isLeafBlock` 只要元素底下有任何 `div` 就判成「不是最內層」，交給子節點翻；但 Google AI 摘要的引用 chip（「Songscription +2」）是包在 `div` 裡的行內小元件，chip 太短不翻，正文就變成沒人翻。標題沒有 chip 所以正常。
  - 改法：拿掉 `isLeafBlock`，改用 `ownText()` 取元素「自己的」文字（跳過區塊子孫與隱藏節點，行內元素照算）。有足夠英文就翻，送出的原文也用這份，chip 文字不會混進譯文；li > p 這種結構父元素自己沒文字，不會重複翻。
  - 測試：e2e 加上 chip 混排的 li、混排的 div、li > p 只翻一次，共 104 項全過。
  - 踩坑：測試一開始寫成檢查 `#nest1 > .bt-zh` 為 0，但 p 的譯文插在 p 後面本來就是 li 的子節點，要改成數 li 內總共的譯文塊。
  - 同版再修：Google「全部」模式的 AI 摘要，按「顯示更多」後展開的段落不翻。實際在 Google 頁面量到：折疊區包在 `aria-hidden="true"` 裡（被 SKIP_SELECTOR 擋掉是對的），展開時 Google 只改屬性（aria-hidden 18 次、style 16 次、class 22 次），childList 只有 7 次，而且比屬性變化早結束；我們的 MutationObserver 只聽 childList，展開後不會重掃。改成也聽 `aria-hidden / hidden / inert / style / class`，仍走 500ms 節流。
  - 測試：獨立的 `fold.test` 頁面，翻完第一段後等 DOM 安靜超過一個節流週期，再只改屬性。先用舊的監聽方式跑過，確認這 2 項會失敗，再換回新版通過（108 項全過）。
  - 踩坑：第一次把這個測試放在 article.test，舊程式碼也會通過；同頁其他段落插入譯文的 childList 變化剛好順便觸發重掃，測試抓不到 bug。
- 2026-12-04：v0.8.5，Udemy 影片字幕的譯文一直堆疊，舊句子不會消失。
  - 原因：網頁模式假設文字是靜態的。譯文是插在原文旁邊的獨立節點，播放器換句時把舊字幕元素移除（或原地改寫文字），我們的譯文節點沒人清，在 flex 容器裡一路排下去；原地改寫的元素又因為 DONE 標記不會重翻，中文還停在舊句。
  - 改法：`rendered` 對應表記住「原文元素 → 譯文塊 + 翻譯當時的原文」，每次掃描先 `pruneStale()`：原文元素不在了就刪譯文；文字變了就刪譯文、清標記重翻。翻譯途中原文被改寫的結果直接丟掉。MutationObserver 加聽 `characterData`，抓原地改文字節點的情況。
  - 測試：`captions.test` 模擬換掉字幕元素、原地改寫文字兩種情況；舊程式碼兩項都失敗（畫面殘留舊句譯文），新版 110 項全過。
  - 沒驗證：真的 Udemy 播放器 DOM（需要登入課程），是照截圖的症狀推斷。
- 2026-12-22：v0.9.0，來源語言改成可設定，支援日文、韓文；修 YouTube Shorts 看不到雙語字幕。
  - 起因：用 Shorts 日文影片實測，兩個問題。（1）三個引擎都寫死英文來源：Google `sl=en`、Claude 提示寫 from English、本機 Translator 固定 en→zh-Hant，日文送進去原樣吐回來。（2）Shorts 的播放器是 `#shorts-player`，`#movie_player` 還在頁面上但是 0×0，字幕框掛在它身上完全看不到。
  - 改法（語言）：新增設定 `sourceLang`（auto / en / ja / ko，預設 auto），彈窗可選。擴充沒有環境變數，可調整的值都放 storage.sync，三個引擎讀同一份：Google 直接帶 `sl`（sanitize 過才放進網址）；Claude 依設定產生 system prompt，批次也依來源語言分開；本機引擎依字元判斷語言（假名→ja、諺文→ko、只有漢字→視為中文不翻），每種語言各一個 translator，還沒下載的語言在翻譯途中跳對應的下載提示條。網頁模式的 `looksEnglish` 換成 `needsTranslation`，日韓文用字數判斷。快取鍵加上來源語言。
  - 改法（Shorts）：`activePlayer()` 找「看得到、有字幕」的播放器，讀字幕也限定在那個播放器裡；換播放器時把隱藏原生字幕的 class 搬過去。
  - 決策：不用 LanguageDetector API，它也要下載模型、建立時一樣要使用者手勢；只要分英日韓中，看字元集就夠。
  - 測試：unit 補 Claude 提示、快取、Google `sl` 與不合法值；e2e 補 Shorts 播放器、日文字幕、本機日文語言包提示條，118 項全過；舊的 content-youtube.js 跑 Shorts 測試會失敗。
  - 沒驗證：真的 Shorts 頁面上的新版（要先在 chrome://extensions 重新載入）、真的 Translator API 日文語言包下載。
- 2026-12-22：v0.10.0 開源（MIT）。加 `LICENSE`、`package.json`（Playwright 改成 devDependency，`npm test` 一鍵跑）、GitHub Actions、`CONTRIBUTING.md`、issue／PR 範本、`SECURITY.md` 私下回報管道。
- 2026-12-22：資安 R6 —「已處理段落」從頁面屬性 `data-bt-done` 改記在 `WeakSet`，網頁看不到也讀不到；e2e 檢查翻譯中整頁沒有 `data-bt-*`。
- 2026-12-22：資安 R7 — 引擎與模型改以 `storage.local`（鎖 `TRUSTED_CONTEXTS`）為準，sync 只當內容腳本讀的副本；內容腳本竄改 sync 也切不了 background 的引擎。升級時 `onInstalled` 把舊的 sync 值搬到 local。unit／e2e 各補竄改測試，e2e 120 項全過。
- 2026-12-23：接入 F-Team 開發流程。新增 `AGENTS.md`（`CLAUDE.md` 引入同一份）與 `docs/CODEMAP.md`，讓各家 AI agent 共用同一套規則；之後改走分支 → PR → 同一個 SHA 審查與 CI 都過才合併。
  - 決策：規則檔只留最容易出事的幾條，細節連到 `CONTRIBUTING.md` 與 `SECURITY.md`，避免同一規則維護兩份。
  - 踩坑：`f-codemap` 抓不到原生 JS 內容腳本的函式，對照表改寫在它會保留的手動區塊；新增或搬移函式時要手動更新。
  - 獨立審查後補上：需先討論的資安變更、`TRUSTED_KEYS` 的限制、YouTube 自動啟動不經過 background 的例外。
- 2026-12-23：修三個 bug（尚未升版號）。
  - 英文段落夾一個漢字、假名或諺文就不翻或判錯語言：`detectSource` 看到一個字就下結論。改成拉丁單字比中日韓字元多、而且有英文功能詞（is、the、of…）才當英文。新增 `tests/unit-shared.js`。
  - 踩坑：第一版只比數量，獨立審查發現堆滿產品名或含網址的日韓中標題會誤判成英文，所以加上功能詞條件並先去掉網址。使用者指定日文或韓文時，只看有沒有該語言的文字。
  - Claude 多批同時完成時每日用量少算：讀出、加總、寫回互相覆蓋，每日上限擋不準。改成排隊寫入。
  - 網頁有 `.post div { font-size }` 這類規則時，譯文字級被蓋掉，彈窗滑桿無效。`.bt-zh` 的字級加上 `!important`。
  - 測試：三項都先確認在舊程式上會失敗；unit 與 e2e 122 項全過。
  - 踩坑：用量測試一開始走訊息流程，假 storage 沒有延遲、各批計時器又錯開，舊程式也會通過；改成直接並行呼叫才測得到。
- 2027-01-01：v0.10.1 中文原文不再送翻。YouTube 中文字幕原本照樣送引擎，Google／Claude 會把中文改寫成怪句子，指定來源語言時還被當日文硬翻；改成 `translate()` 入口一律擋下中文（不分引擎），YouTube 遇到中文字幕直接清空中文行。e2e 補中文、中英夾雜字幕不送翻，125 項全過。
- 2027-01-01：v0.10.2 YouTube 字幕加速。鏡像節流 150→50ms、逐字字幕停頓 700→350ms、最長等待 2500→1200ms；Claude 引擎在 YouTube 不等 150ms 合併直接送（字幕一次只送一句，合併湊不到第二句）。代價是自動字幕送出次數變多。
