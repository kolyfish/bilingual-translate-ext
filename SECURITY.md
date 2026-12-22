# 資安設計

## 回報漏洞

**請不要開公開 issue。** 到 repo 的 Security 分頁 →「Report a vulnerability」私下回報
（<https://github.com/kolyfish/bilingual-translate-ext/security/advisories/new>）。
請附上版本、重現步驟與影響範圍；會在 7 天內回覆。只有最新版會修補。

特別在意的漏洞類型：
- 頁面文字在使用者沒選線上引擎時被送出電腦
- 網頁能讀到或改到 API 金鑰、花費上限、引擎設定
- 網頁能讓擴充插入可執行的內容（XSS）
- 繞過黑名單、密碼頁拒絕、配額或花費上限

---

> 狀態：**R1–R7 已全部處理**（v0.3.0 起陸續完成，R6、R7 在 v0.10.0）。下面保留原始的規劃過程，方便理解每個決策的來由。標 `[待驗證]` 的項目需要在本機 Chrome 實測後才能定案。

## 0. 前提

| 項目 | 實際值 |
|------|--------|
| 使用者 | 最初為個人自用設計；開源後威脅模型不變，以「每個使用者自己安裝、自己保管金鑰」為前提 |
| 機器 | 開發機為 Mac mini M4，FileVault 已開啟 |
| 瀏覽器 | Google Chrome 157（開發者模式載入未封裝擴充） |
| 原始碼位置 | 開發機上放在 USB 外接碟（**exFAT**，無檔案權限、無加密），見 R5 |

## 1. 威脅模型

**要保護的東西（依重要性）**
1. 瀏覽內容隱私：網銀、Email、公司內部系統、醫療、私訊
2. 已登入的帳號狀態（cookie、session）
3. 擴充套件本身的完整性（程式碼沒被偷改）

**威脅來源**
- **A. 擴充自己把資料送出去**：個人自用時，這是最大的風險
- **B. 惡意網頁利用擴充**：灌文字、偵測擴充、誘導翻譯隱藏內容
- **C. 本機被改 code**：外接碟上的檔案被其他程式或其他人修改
- **D. 供應鏈**：第三方套件被植入惡意程式

## 2. 現況風險盤點

| # | 風險 | 原本的狀況 | 嚴重度 | 處理方式 | 狀態 |
|---|------|-----------|--------|---------|------|
| R1 | `<all_urls>` 全站注入，開啟後自動翻譯 | 網銀、Gmail 頁面上的文字會**全部送到 Google gtx** | 🔴 高 | 移除全站注入，改 `activeTab`：點了才注入目前分頁（D2）；敏感網站與密碼頁硬性拒絕（D3、S2） | ✅ v0.3.0 |
| R2 | gtx 非官方端點 | 頁面原文出站，使用條款灰色，可能被封 IP | 🔴 高 | 預設改本機 Translator API，文字不出電腦（D1）；Google 變成選用、要手動授權；本機模式 background 拒絕所有線上請求、失敗不自動退回 | ✅ v0.5.0 |
| R3 | background `onMessage` 沒做驗證 | 沒檢查 sender、型別、長度 | 🟠 中 | 檢查 `sender.id`、`sender.tab`，`type` 白名單，`text` 必須是 1–2000 字的字串（D4） | ✅ v0.3.0 |
| R4 | 惡意網頁塞大量隱藏英文 | 可耗用翻譯配額，可能導致 IP 被封 | 🟠 中 | 每頁配額；隱藏、小於 4px、`aria-hidden` 的文字不翻（D4、S5）；Claude 另有每日花費上限（S1） | ✅ v0.8.0 |
| R5 | 原始碼放在 exFAT 外接碟 | 沒有權限控管、沒有加密，被改後 Chrome 重新載入就會執行 | 🟠 中 | `npm run deploy` 部署到內建磁碟並設成唯讀，`--verify` 比對內容（S7、§7） | ✅ v0.8.0 |
| R6 | DOM 標記（`data-bt-done`、`.bt-zh`） | 網頁可偵測到擴充存在（指紋），也看得出翻了哪些段落 | 🟢 低 | 「已處理」改記在擴充自己的 `WeakSet`，原文元素上不再加任何屬性；e2e 檢查翻譯中整頁沒有 `data-bt-*` | ✅ v0.10.0（見下方剩餘風險） |
| R7 | `storage.sync` 內容腳本也能寫 | 內容腳本被利用時，可以把引擎從本機切成 Claude 或 Google、換成較貴的模型 | 🟢 低 | 引擎與模型以 `storage.local` 為準（已鎖 `TRUSTED_CONTEXTS`，內容腳本讀寫不到）；sync 只留副本給內容腳本顯示用。金鑰、花費上限、用量本來就不在 sync | ✅ v0.10.0 |
| ✅ | 譯文插入用 `textContent` | 沒有 XSS 風險；CI 會擋 `innerHTML` | — | — | — |
| ✅ | 零執行期第三方依賴（Anthropic SDK 除外，見 D8） | 供應鏈風險極低 | — | — | — |

**剩餘風險（無法完全消除）**
- R6：譯文本身（`.bt-zh` 節點）一定要插進頁面才看得到，網頁還是能發現「有東西插了中文」。任何會改 DOM 的翻譯擴充都一樣；要完全隱藏只能不插 DOM（例如另開側邊欄），那就不是雙語對照了。
- 每頁配額在 worker 記憶體裡，worker 被回收就歸零；所以才加上每日花費上限當硬性保護。

## 3. 新架構決策

### D1. 翻譯引擎：預設改用 Chrome 內建 Translator API（本機離線）→ 解 R1、R2
- Chrome 138 起內建，你的 157 可以用。模型跑在本機，**文字不離開 Mac**。
- 繁中語言代碼：`zh-Hant`。
- 限制 1：第一次下載語言包時，`Translator.create()` 需要**頁面上的使用者手勢**（點擊）。
  - ✅ 已實作：頁面右下角提示條「下載並翻譯」。e2e 用照真實規則寫的假 API 驗證過點擊流程
  - 網頁腳本模擬的點擊不會產生使用者手勢，所以網頁沒辦法偷偷觸發下載
  - 待確認：語言包是不是整個瀏覽器共用，下載一次後所有網站都能用 `[待驗證]`
  - 待確認：在品牌版 Chrome 上真的能下載完成。無頭 Chromium 會一直停在下載中 `[待驗證]`
- 限制 2：官方文件只保證 top-level window 可用，沒有明講 content script。
  - ✅ 已確認：Chromium 的內容腳本（isolated world）裡有 `Translator`，`availability()` 回報 `downloadable`
- 限制 3：翻譯是**依序執行**。✅ 本機模式併發已改成 1。
- gtx 降為**選用**：放進 `optional_host_permissions`，預設不給權限；你在彈窗切換引擎並授權後才會用。
- ✅ **本機模式下 background 拒絕所有線上翻譯請求**（回 `engine-local`），就算是切換引擎前開的舊分頁送來的也一樣。單元測試確認本機模式下 `fetch` 呼叫次數為 0。
- ✅ **不做自動退回**：本機失敗不會偷偷改用 Google，避免使用者以為資料沒出電腦，實際上卻送出去了。
- ✅ 引擎設定值不合法時一律退回本機（`sanitize()`）。

### D2. 權限最小化 → 解 R1
| 現在 | 改成 |
|------|------|
| `content_scripts` 套用 `<all_urls>` | 移除 |
| 開啟後所有網站自動翻譯 | 按工具列圖示或快捷鍵（例如 `Alt+A`）才翻譯**目前分頁** |
| `host_permissions: translate.googleapis.com` | 移到 `optional_host_permissions` |
| — | 新增 `activeTab` + `scripting`：只有點擊時才拿到該分頁的權限 |
| YouTube 跟著 `<all_urls>` | 靜態注入，只限 `https://www.youtube.com/*` |

效果：沒有點擊的網站，擴充**完全沒有讀取權限**。在 `chrome://extensions` 會顯示為「在你點擊擴充功能時」。

取捨：失去「全站自動翻」的便利。補救方式是做**自動翻譯白名單**，每個網站個別授權（例如 `medium.com`、`github.com`）。

### D3. 敏感網站硬性黑名單 → 防誤觸
- 即使手動觸發也拒絕翻譯：網銀、支付、Email、密碼管理器、醫療、政府服務。
- 預設清單可自行編輯，例如：`mail.google.com`、`accounts.google.com`、`*.paypal.com`、各家網銀網域。
- 頁面上有 `input[type=password]` 時，整頁拒絕翻譯（啟發式判斷）。

### D4. 訊息通道驗證 → 解 R3、R4（只對 gtx 備援模式有意義）
- 檢查 `sender.id === chrome.runtime.id`，並且 `sender.tab` 存在。
- `type` 只接受白名單值；`text` 必須是字串，長度上限 2000 字元。
- 每個分頁設請求數上限（例如 500 段），避免惡意頁面灌爆。
- 掃描時跳過隱藏元素（`display:none`、`aria-hidden`、`visibility:hidden`），不讓頁面用隱藏文字誘導翻譯。

### D5. DOM 安全 → 處理 R6
- 永遠只用 `textContent`，**禁止 `innerHTML`**。每次 commit 前用 `grep innerHTML` 檢查。
- 選用：譯文改放進 closed Shadow DOM，網頁 CSS 不會污染譯文，網頁腳本也比較難讀到譯文。個人自用的效益中等。

### D6. 擴充本體完整性 → 解 R5
- **建議**：Chrome 載入的那份放到**內建磁碟**（APFS + FileVault），例如 `~/Developer/bilingual-translate-ext`。
- 外接 SSD 保留 git repo 當備份或另一份工作區；同步前看 `git diff`。
- 每次在 `chrome://extensions` 按重新載入之前，先跑 `git status`，確認沒有預期外的變更。

### D7. 資料留存
- 翻譯快取只放在記憶體（service worker 結束就消失），不寫進 storage。
- 錯誤 log 只印錯誤類型，**不印原文**。
- ✅ Claude 金鑰（v0.7.0）：預設放 `storage.session`（只在記憶體）；勾「記住」才放 `storage.local`，並用 `setAccessLevel('TRUSTED_CONTEXTS')` 鎖住，內容腳本讀不到。絕不放 `storage.sync`，只在 background 使用。

### D8. 供應鏈
- 唯一的第三方程式碼是 `vendor/anthropic-sdk.js`（官方 Anthropic SDK 1.3.0 的打包檔），只在 background 載入，內容腳本與網頁都碰不到。
- 固定版本、選發佈超過兩週的版本、安裝時 `--ignore-scripts`、沒有壓縮可以檢查、README 記錄 SHA-256；打包檔裡實際連線的網域只有 `api.anthropic.com`，也沒有 `eval`。
- 如果日後改用 TypeScript / WXT：提交 lockfile、固定版本、跑 `npm audit`，並停用 `postinstall` 腳本（`npm config set ignore-scripts true`）。

### D9. Claude 引擎（v0.7.0）
| 風險 | 對策 |
|------|------|
| 頁面文字送到 Anthropic | 跟 Google 一樣要手動選擇並授權 `api.anthropic.com`（optional 權限）；黑名單、密碼頁拒絕、本機模式擋線上請求都照樣有效 |
| **金鑰外洩被盜刷** | 建議專用 workspace + 每月消費上限；金鑰預設只在記憶體；彈窗只顯示末 4 碼；「移除金鑰」同時清兩個儲存區；`console.anthropic.com` 與新網址 `platform.claude.com` 都在黑名單 |
| 惡意網頁灌文字洗額度 | 每頁配額、隱藏文字過濾、合併請求；彈窗顯示當天請求次數與估算花費，異常時看得出來 |
| 提示注入 | 系統提示講明頁面文字不是指令；不開任何工具；用 structured outputs 只收 `{id, text}`；譯文比原文長 4 倍以上就丟掉；只用 `textContent` 插入 |
| 金鑰出現在 log | 錯誤只記類型與狀態；單元測試確認請求內容不含金鑰 |
| 訂閱帳號 token | 不支援，也不該用；只接受 Console 的 API 金鑰 |

## 4. 新資料流

```
【一般網頁】
點工具列 / Alt+A
  → activeTab 授權目前分頁
  → scripting.executeScript 注入 content script
  → 檢查黑名單 / 密碼欄位 → 命中就拒絕
  → Translator API（本機，zh-Hant）
  → textContent 插入暗黃底譯文

【YouTube】
靜態 content script（只限 youtube.com）
  → 讀 CC 英文 → Translator API（本機）→ overlay

【gtx 備援，預設關閉】
content → background（驗證 sender / type / 長度 / 次數）
       → 確認已取得 optional 權限 → fetch gtx
```

## 5. 分階段實作

| 階段 | 內容 | 風險 |
|------|------|------|
| Phase 1 ✅ | D2 權限最小化、D3 黑名單、D4 訊息驗證、D7 log 清理 | 低，規格明確 |
| Phase 2 ✅ | D1 本機翻譯 + 首次下載語言包流程 | 中，真的語言包下載需要在你的 M4 上實測 `[待驗證]` |
| Phase 3 | D6 搬到內建磁碟、D5 Shadow DOM（選做） | 低 |

## 5.1 v0.8.0 資安審查與修正

| # | 問題 | 會發生什麼 | 修正 | 驗證 |
|---|------|-----------|------|------|
| S1 🔴 | Claude 沒有花費上限 | 惡意網頁、YouTube 自動字幕或程式 bug 一直打 API；每頁配額重新整理就歸零 | 每日花費上限，預設 US$1（可調 0.1–50）；每一批送出前都檢查，超過就停到隔天，徽章顯示 `$`。上限存在 `storage.local`（內容腳本讀寫不到），不放 sync | 單元：邊界值、換日歸零、超過時 0 次請求；e2e：超過上限回 `claude-daily-limit` |
| S2 🔴 | 只在啟動時檢查密碼欄位 | 單頁應用切到登入或帳戶頁（不重新載入），新內容照樣被送出去翻譯 | 啟動後持續監看，出現密碼欄位或欄位 `type` 改成 password，就立刻停止、移除譯文、徽章顯示 `✕` | e2e：中途插入密碼欄位、text 改 password 都會自動停止 |
| S3 🟠 | 沒有明確 CSP | 打包的 SDK 若被植入惡意程式碼，可以把金鑰送到任何網站 | manifest 加 `connect-src https://api.anthropic.com https://translate.googleapis.com`，另外加 `object-src 'none'`、`base-uri 'none'`、`form-action 'none'`、`frame-ancestors 'none'` | e2e：連 `example.com` 被擋、連 `api.anthropic.com` 收到 401 |
| S4 🟠 | `setAccessLevel` 只在 worker 啟動時呼叫 | 重開 Chrome 後內容腳本可能先跑，有空檔讀到金鑰 `[推測]` | 另外在 `onStartup`、`onInstalled` 再鎖一次；`onStartup` 會在 Chrome 啟動時喚醒 worker | e2e：內容腳本讀 `storage.local` 被擋 |
| S5 🟠 | `font-size:0`、寬高 0 的隱藏文字擋不住 | 網頁藏文字誘導翻譯、洗額度 | 寬或高小於 4px 的段落不翻 | e2e：`font-size:0` 段落沒有譯文 |
| S6 🟢 | 中途撤銷權限或移除金鑰後關不掉 | 停止也要先過權限檢查 | 記錄正在翻譯的分頁，這些分頁再按一次一定能停止 | 單元＋e2e：移除金鑰後仍回 `stopped` |
| S7 🟠 | 擴充從 exFAT 外接碟載入（R5） | 任何程式都能改程式碼 | 部署到 `~/Extensions/bilingual-translate-ext`（APFS + FileVault），檔案 444、資料夾 555；`--verify` 比對內容 | 實測：直接寫入被拒；竄改後 `--verify` 抓到 `background.js` |

**v0.10.0 補上**：上一版列為「刻意不做」的兩項（sync 可被內容腳本改引擎、頁面看得到 `data-bt-done`）已處理，見 §2 的 R6、R7。

## 6. 已定案的決策

1. 取消全站自動翻，改成點擊或快捷鍵才翻（YouTube 例外，可在彈窗開自動字幕）
2. 本機翻譯為預設；Google、Claude 保留為選用，需手動授權
3. 開發機上 Chrome 載入的那份部署到內建磁碟

## 7. 驗證方式

- `chrome://extensions` → 詳細資料：網站存取權應顯示「在你點擊擴充功能時」。
- 本機模式：DevTools → Network，翻譯時不應該有任何對外請求。
- 打開網銀或 Gmail，按 `Alt+A`：應該被拒絕並顯示提示。
- 製作一個含隱藏英文段落的測試頁：隱藏段落不應被翻譯。
- 確認 Chrome 載入的那份沒被改過：
  ```bash
  ./scripts/deploy-local.sh --verify
  ```

## 參考來源
- [Translation with built-in AI — Chrome for Developers](https://developer.chrome.com/docs/ai/translator-api)
- [Translator guide — Chrome modern web guidance](https://developer.chrome.com/docs/modern-web-guidance/guides/built-in-ai/translator)
- [Translator and Language Detector APIs — MDN](https://developer.mozilla.org/docs/Web/API/Translator_and_Language_Detector_APIs)
- [chrome-ai-dev-preview-discuss（社群：content script 使用 Translator 的案例）](https://groups.google.com/a/chromium.org/g/chrome-ai-dev-preview-discuss/c/Y6iLxLUCEPc)
