# bilingual-translate-ext — Architecture & Helper Map (CODEMAP)

> **Purpose**: Read this map before editing to locate modules and reusable helpers in one pass.
> **Refresh**: `f-codemap . --write` (run only when adding/moving modules or helpers; strict <=160 lines).

## 1. Manual Architecture Notes
<!-- MANUAL_NOTES_START -->
`f-codemap` 抓不到原生 JS 內容腳本的函式，所以主要對照表寫在這裡。

| 檔案 | 負責 | 先找這些 |
|---|---|---|
| `background.js` | 注入、黑名單、線上翻譯、快取、徽章 | `toggleTab`、`isDenied`、`handleTranslate`、`translateRemote`、`REMOTE_ENGINES`、`translateGtx`、`translateClaude`、`SCRIPT_FILES` |
| `settings.js` | 預設值、驗證、文字色 | `sanitize`、`loadTrusted`、`saveTrusted`、`textColorFor`、`applyTo` |
| `content-shared.js` | 狀態、佇列、語言判斷、引擎分流 | `translate`、`translateLocal`、`needsTranslation`、`detectSource`、`enqueue`、`schedule` |
| `content-page.js` | 網頁模式 | `scanPage`、`collectBlocks`、`ownText`、`renderBlock`、`pruneStale` |
| `content-youtube.js` | YouTube 與 Shorts 字幕 | `activePlayer`、`readLines`、`ensureBox` |
| `content-index.js` | 啟停、下載提示條、密碼頁拒絕 | `toggle`、`tryStart`、`checkEngine`、`showDownloadBanner` |
| `popup.js` | 設定彈窗與授權 | `refreshLocal`、`refreshClaude`、`refreshGtx`、`renderAppearance` |
| `tests/` | `unit-background.js` 不需瀏覽器；`e2e.js` 用 Chromium 載入擴充副本 | `buildCopy` |

- **訊息**：內容腳本與彈窗送 `translate`、`toggle-tab`、`report-status`、`claude-test`，都由 `background.js` 接收
- **資料流**：點擊或 `Alt+A` → `background` 檢查並注入 → `BT.toggle` → 網頁或 YouTube 模式 → `translate`：本機引擎在內容腳本執行，線上引擎交給 `background`
- **載入順序**：`settings` → `content-shared` → `content-page` 或 `content-youtube` → `content-index`
<!-- MANUAL_NOTES_END -->

## 4. Module Index (Directory -> Representative Files & Symbols)
| Area | Files | Key Files & Symbols |
|---|---:|---|
| `(root)` | 7 | `background.js`; `content-index.js`; `content-page.js`; `content-shared.js` |
| `scripts` | 3 | `package.sh` (normalize_perms, to_crlf); `build-vendor.sh`; `deploy-local.sh` |
