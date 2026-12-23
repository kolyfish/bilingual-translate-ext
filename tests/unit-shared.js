// 用假的 window 載入 content-shared.js，測語言判斷
// 用法: node tests/unit-shared.js（不需要任何套件）
const fs = require('fs')
const vm = require('vm')
const assert = require('assert')
const path = require('path')

const window = {}
vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '..', 'content-shared.js'), 'utf8'), { window, console })
const { detectSource, needsTranslation } = window.BT

const cases = [
  // [文字, 來源語言, 網頁模式要不要翻]
  ['Tokyo (東京, Tōkyō) is the capital and most populous city of Japan.', 'en', true],
  ['The word カラオケ comes from the Japanese for empty orchestra.', 'en', true],
  ['Kimchi (김치) is a traditional Korean side dish of fermented vegetables.', 'en', true],
  ['Browser extensions can read and modify the pages you visit.', 'en', true],
  ['GitHub Actionsを使って自動でデプロイする方法を紹介します。', 'ja', true],
  ['新しい iPhone 17 Pro の機能を紹介します', 'ja', true],
  ['오늘은 GitHub Actions 사용법을 소개합니다', 'ko', true],
  ['使用 Claude Code 開發 Chrome 擴充套件的心得', 'zh', false],
  ['這是一段中文內容，不應該被送去翻譯。', 'zh', false],
  ['API 設定', 'zh', false]
]
for (const [text, lang, translate] of cases) {
  assert.equal(detectSource(text), lang, `來源語言應為 ${lang}：${text}`)
  assert.equal(needsTranslation(text), translate, `${translate ? '應該' : '不應該'}翻譯：${text}`)
}

console.log('ALL TESTS PASSED')
