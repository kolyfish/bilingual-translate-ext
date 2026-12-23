# AGENTS.md — bilingual-translate-ext 開發與驗證規則

> 給所有 AI agent 與貢獻者共用；`CLAUDE.md` 用 `@AGENTS.md` 引入。
> 這是公開 repo：不寫個人路徑、私有 bot 名稱、token、內部主機名稱。上限 120 行。
> `f-*` 是 [F-Team](https://github.com/chemistrywow31/F-Team) 的指令，沒安裝的人可以略過，其他規則照樣適用。

## 1. 技術與指令
- **技術**：Chrome Extension Manifest V3、原生 JavaScript，沒有建置步驟，不新增執行期第三方依賴
- **先讀**：`docs/CODEMAP.md`（程式地圖）→ `CONTRIBUTING.md`（程式規範）→ 動到資安時加讀 `SECURITY.md`
- **安裝依賴**：`npm ci --ignore-scripts`，再跑 `npx playwright install chromium`
- **測試**：`npm test`（unit + e2e）；只改 background 或語言判斷時可以先跑 `npm run test:unit`
- **開 PR 前**：`npm test`、`f-check .`（這裡只檢查 shell 語法），再跑 CI 的 innerHTML 檢查：`! grep -n innerHTML background.js content-*.js settings.js popup.js`
- **新增或搬移模組後**：`f-codemap . --write`

## 2. 不能破壞的規則
完整規範在 `CONTRIBUTING.md`，以下是最容易出事的：
- 插入頁面的內容只能用 `textContent`，禁止 `innerHTML`（CI 會檢查）
- log 不准印頁面原文或金鑰；不准 `catch` 後吞掉錯誤
- 本機引擎失敗時，不准自動改用線上引擎：文字不能在使用者不知情時送出去
- 設定的預設值與驗證只寫在 `settings.js`；會決定「文字送不送出去、花多少錢」的設定用 `saveTrusted()` / `loadTrusted()`
  - 新增這類設定時，要同時加進 `TRUSTED_KEYS` 和 `loadTrusted()` 的覆寫，否則會被默默濾掉或讀到內容腳本改得到的值
  - 這兩個函式只能在 background 與彈窗呼叫；每日花費上限另外走 `loadDailyLimit()`
- 內容腳本的載入順序寫在 `manifest.json` 和 `background.js` 的 `SCRIPT_FILES`，要一起改
- 以下先開 issue 討論，不直接寫程式：
  - 新增連線網域、新增權限，或把 optional 權限改成必要
  - 放寬黑名單、密碼頁拒絕、配額或花費上限
  - 在一般網頁靜態注入內容腳本

## 3. 複雜度與審查
動手前先分級，符合任一較高條件就往上升：

| 等級 | 條件 | 測試 | 審查 |
|---|---|---|---|
| **C0** | 文件、文案、微調樣式；≤30 行且 ≤2 檔，不動邏輯 | CI 綠燈 | 免獨立審 |
| **C1** | 既有模組修 bug、小調整；≤200 行且 ≤5 檔 | `npm test`；修 bug 要補「舊程式會失敗」的測試 | 1 次輕量獨立審 |
| **C2** | 跨多檔功能、新頁面流程 | 加測失敗路徑；有 UI 就用真瀏覽器確認 0 console errors | 標準獨立審 |
| **C3** | 權限、CSP、金鑰、引擎分流、黑名單、密碼頁拒絕、配額、花費上限、注入方式、CI、部署或打包腳本 | 加測資安案例 | 獨立審 + 架構終審 |

- 裁決只有 `SHIP | NEEDS_WORK | BLOCKED`，只有 `HIGH` 缺陷、檢查失敗或外洩會擋合併
- 審查者不能是作者，模型等級不能低於實作者
- 沒跑的檢查標 `NOT_RUN`，不要說成通過

## 4. 分支與合併
1. 從最新的 `main` 開分支，不直接 push `main`
2. push 前在 `DEV_JOURNAL.md` 的「變更紀錄」加一行
3. 審查 `SHIP` 和 CI 綠燈必須是**同一個 head SHA**；之後又改了就重審
4. `gh pr merge <N> --squash --delete-branch`
5. `f-verify-merge . <merge_sha> --require-clean`，再跑 `f-gc . --pr <N>`

## 5. 任務與決策（有安裝 F-Team 時）
- 開工前看板：`tt-sync board bilingual-translate-ext`（只裝 F-Team 時用 `f-task-sync`）
- 同主題的追加需求用 `update <id> --append-note` 原地更新，不重開任務
- 問 Owner 前先查：`tt-mem match "<問題>" --project bilingual-translate-ext`（只裝 F-Team 時用 `f-decide match`）

## 6. 紅線（Owner 明確同意才能做）
- 讀取或記錄環境變數檔、金鑰、憑證
- force-push、直接 push `main`
- `git worktree prune`、`git gc --prune`、`git reflog expire`
- 上架商店、發佈 release
- 用環境變數繞過安全檢查
