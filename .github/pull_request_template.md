## 改了什麼、為什麼

<!-- 連到相關 issue：Fixes #123 -->

## 檢查

- [ ] `npm test` 全過（unit + e2e）
- [ ] 有新行為就補了測試；修 bug 的測試在舊程式上會失敗
- [ ] 插入頁面的內容只用 `textContent`，沒有 `innerHTML`
- [ ] 新增設定有走 `settings.js` 的 `DEFAULTS` 與 `sanitize()`
- [ ] 沒有新增對外連線；如果有，已更新 manifest CSP、`SECURITY.md`、`PRIVACY.md`
- [ ] `DEV_JOURNAL.md` 變更紀錄已更新
