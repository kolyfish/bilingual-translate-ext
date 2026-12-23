# 參與開發

歡迎一起維護。這個擴充讀得到使用者正在看的網頁，所以**隱私與資安優先於功能**；送 PR 前請先看完這份。

## 先搞懂架構

- 互動導覽：用瀏覽器打開 [`docs/tutorial.html`](docs/tutorial.html)，可以一步一步看文字與參數怎麼流動
- 文字說明：[`README.md`](README.md) §3 架構
- 威脅模型與資安決策：[`SECURITY.md`](SECURITY.md)
- 為什麼這樣設計、踩過哪些坑：[`DEV_JOURNAL.md`](DEV_JOURNAL.md)

## 開發環境

需要 Node.js 20 以上、Google Chrome 138 以上。

```bash
git clone https://github.com/kolyfish/bilingual-translate-ext.git
cd bilingual-translate-ext
npm ci --ignore-scripts
npx playwright install chromium
```

載入擴充：`chrome://extensions` → 開「開發人員模式」→「載入未封裝項目」→ 選 repo 資料夾。
改完程式在擴充卡片按 ↻，再重新整理要測的網頁（舊頁面上的內容腳本已經失效）。

> macOS 上原始碼放外接碟時，建議用 `npm run deploy` 部署到內建磁碟再載入，理由見 `SECURITY.md` S7。

## 測試

```bash
npm test            # unit + e2e
npm run test:unit   # background 邏輯與語言判斷，不需要瀏覽器，幾秒跑完
npm run test:e2e    # Playwright 開 Chromium 載入擴充，跑完整流程
```

- e2e 的網站都是攔截的假網域（`article.test`、`www.youtube.com` 仿造頁…），線上引擎與本機 Translator 都換成假的，**不連外網、不花錢**
- 修 bug 請先寫一個在舊程式上會失敗的測試，再修
- PR 會在 GitHub Actions 自動跑 `npm test`

## 程式規範

- 原生 JavaScript，沒有建置步驟；Prettier 風格：單引號、2 空格、無分號
- 註解用繁體中文，只寫「為什麼」：決策、踩過的坑、資安理由
- 插入頁面的內容**只能用 `textContent`**，禁止 `innerHTML`（CI 會檢查）
- 不准 `catch` 後吞掉錯誤，至少 `console.error`；**log 不准印頁面原文或金鑰**
- 新設定：在 `settings.js` 的 `DEFAULTS` 與 `sanitize()` 各加一筆，其他地方不寫預設值
- 會決定「文字送不送出去、花多少錢」的設定，用 `Settings.saveTrusted()` / `loadTrusted()`（理由見 `SECURITY.md` R7）
- 不新增執行期第三方依賴；真的需要時，固定版本、vendor 成可檢查的單一檔，並在 README 記錄 SHA-256

## 需要特別討論的變更

以下變更請先開 issue 討論，再寫程式：

- 新增對外連線網域（要改 manifest CSP、`PRIVACY.md`）
- 新增權限，或把 `optional_host_permissions` 改成必要權限
- 放寬黑名單、密碼頁拒絕、配額或花費上限
- 在一般網頁靜態注入內容腳本（目前只有點擊時才注入）

## Commit 與 PR

Commit 格式：

```
<type>(<scope>): <subject>

<body：說明為什麼，不是做什麼>
```

type：`feat` `fix` `docs` `refactor` `perf` `test` `chore` `style` `revert` `micro`

PR 合併前請在 `DEV_JOURNAL.md` 的「變更紀錄」加一行。

## 回報漏洞

不要開公開 issue，請照 [`SECURITY.md`](SECURITY.md#回報漏洞) 私下回報。
