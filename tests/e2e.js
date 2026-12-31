// 端對端測試：用 Playwright 內建 Chromium 載入擴充副本，跑真實的注入、翻譯、還原流程
// 注意: 品牌版 Google Chrome 137+ 已移除 --load-extension，只能用 Chromium 測
// 用法: PLAYWRIGHT_PATH=<playwright 套件路徑> node tests/e2e.js（沒設就 require('playwright')）
const path = require('path')
const fs = require('fs')
const os = require('os')
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')

const ROOT = path.resolve(__dirname, '..')

/**
 * 複製一份擴充到暫存目錄，只改 manifest 權限
 *
 * 決策: 自動化無法產生真的工具列點擊（activeTab 手勢）與權限對話框，
 *       所以測試副本預先給權限，其餘程式碼與正式版完全相同
 */
function buildCopy(name, mutateManifest) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `bt-${name}-`))
  for (const f of fs.readdirSync(ROOT)) {
    if (!f.startsWith('._') && /\.(js|css|html|json)$/.test(f)) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f))
  }
  // manifest 引用了 icons/、background 載入 vendor/，少了會讓擴充載入失敗
  for (const sub of ['icons', 'vendor']) {
    fs.cpSync(path.join(ROOT, sub), path.join(dir, sub), {
      recursive: true,
      filter: (src) => !path.basename(src).startsWith('._')
    })
  }
  const manifestPath = path.join(dir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  mutateManifest(manifest)
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
  return dir
}

// A：只能讀網址（tabs），用來測拒絕路徑
// B：另外給 <all_urls> + gtx，模擬「已點擊 + 已允許 Google」
const EXT_A = buildCopy('a', (m) => m.permissions.push('tabs'))
const EXT_B = buildCopy('b', (m) => {
  m.permissions.push('tabs')
  m.host_permissions = ['<all_urls>', 'https://translate.googleapis.com/*']
})

// 假的 Chrome 內建 Translator API，注入到內容腳本的 isolated world
// 決策: Playwright 的 Chromium 沒有可用的本機語言包，只能模擬；
//       但「下載需要使用者手勢」這條規則照真的 API 實作，確保提示條的點擊流程正確
fs.writeFileSync(
  path.join(EXT_B, 'fake-translator.js'),
  `globalThis.__fake = globalThis.__fake || { ready: new Set(), calls: 0 }
globalThis.Translator = {
  availability: async (o) => (__fake.ready.has(o.sourceLanguage) ? 'available' : 'downloadable'),
  create: async (opts) => {
    if (!__fake.ready.has(opts.sourceLanguage)) {
      if (!navigator.userActivation.isActive) throw new DOMException('需要使用者手勢', 'NotAllowedError')
      const monitor = new EventTarget()
      opts.monitor?.(monitor)
      for (const loaded of [0.25, 0.6, 1]) monitor.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded }))
      __fake.ready.add(opts.sourceLanguage)
    }
    const tag = opts.sourceLanguage === 'en' ? '' : '[' + opts.sourceLanguage + ']'
    return { translate: async (t) => { __fake.calls += 1; return '本機譯文：' + tag + t } }
  }
}`
)

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? `  (${detail})` : ''}`)
}

const PAGES = {
  'article.test': `<!doctype html><html><head><style>.post div { font-size: 40px }</style></head><body>
    <h1 id="h1">Understanding Modern Browser Extensions Today</h1>
    <p id="p1">Browser extensions can read and modify the pages you visit every day.</p>
    <ul><li id="li1">Least privilege means asking only for what you actually need.</li></ul>
    <table><tr><td id="td1">Each table cell keeps its structure after the translation is inserted.</td></tr></table>
    <ul><li id="chip1"><b>Solo recordings work well.</b> Clean takes of a single piano convert reliably. <div style="display:inline-block"><span>Source +2</span></div></li></ul>
    <div id="mixed1">Reading a full mix is much harder for every transcription tool. <div style="display:inline-block">Pianolyze +1</div></div>
    <ul><li id="nest1"><p id="nestp">Nested paragraphs inside a list item are translated exactly once.</p></li></ul>
    <p id="hidden1" style="visibility:hidden">This hidden paragraph should never be translated by the tool.</p>
    <p id="aria1" aria-hidden="true">This aria hidden paragraph should also be skipped entirely here.</p>
    <p id="zero" style="font-size:0">This paragraph hides itself with a zero font size trick.</p>
    <p id="kanji1">Tokyo (東京) is the capital and most populous city of Japan today.</p>
    <div class="post"><p id="sized1">The page forces its own font size on every nested block element.</p></div>
    <p id="cn">這是一段中文內容，不應該被送去翻譯，因為它本來就是中文。</p>
    <pre id="code1">const value = getSomethingFromTheServer(now) and more code here</pre>
    <div style="height:4000px"></div>
    <p id="far">This paragraph is far below the fold and loads lazily when scrolled into view.</p>
  </body></html>`,
  // 只有一段可見文字：翻完之後頁面完全安靜，才能證明「只有屬性變化」也會觸發重掃
  'fold.test': `<!doctype html><html><body>
    <p id="first">The first visible paragraph is translated right away after starting.</p>
    <div id="fold1" aria-hidden="true"><p id="foldp">This folded summary paragraph appears only after expanding the panel.</p></div>
    <div id="fade1" style="opacity:0"><p id="fadep">This paragraph fades in later through an inline style change only.</p></div>
  </body></html>`,
  // 仿 Udemy 這類播放器的字幕：同一個容器裡字幕元素一直被換掉，或原地改寫文字
  'captions.test': `<!doctype html><html><body>
    <div id="cap" style="display:flex;gap:8px"><div id="c1">The first caption line is shown on the video player now.</div></div>
  </body></html>`,
  'ja.test': `<!doctype html><html><body>
    <p id="en1">This English paragraph is translated with the English language pack.</p>
    <p id="ja1">これは日本語の段落です。中国語に翻訳されるべきです。</p>
  </body></html>`,
  'login.test': `<!doctype html><html><body>
    <p>Please sign in to continue to your account dashboard and settings.</p>
    <input type="password">
  </body></html>`,
  'mybank.test': `<!doctype html><html><body><p>Your account balance and recent transactions are shown below.</p></body></html>`,
  'www.youtube.com': `<!doctype html><html><body>
    <div id="movie_player" style="position:relative;width:960px;height:540px;background:#000">
      <div class="ytp-caption-window-container"><div class="caption-window">
        <span class="captions-text"><span class="caption-visual-line"><span class="ytp-caption-segment" style="font-size: 20px">Hello everyone and welcome back to the channel</span></span></span>
      </div></div>
    </div>
  </body></html>`
}

async function launch(extDir) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-e2e-'))
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`]
  })
  // 只攔截測試網域，translate.googleapis.com 走真實網路
  await context.route(/^https:\/\/(article\.test|fold\.test|ja\.test|captions\.test|login\.test|mybank\.test|www\.youtube\.com)\//, (route) => {
    const host = new URL(route.request().url()).hostname
    route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGES[host] })
  })
  let [sw] = context.serviceWorkers()
  if (!sw) sw = await context.waitForEvent('serviceworker')
  return { context, sw }
}

async function openPage(context, url) {
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  await page.goto(url)
  await page.waitForLoadState('load')
  return page
}

// 決策: 自動化無法產生真的工具列點擊，直接在 service worker 呼叫 toggleTab（與點擊後走同一條路徑）
const toggle = (sw, url) =>
  sw.evaluate(async (u) => {
    const tabs = await chrome.tabs.query({})
    const tab = tabs.find((t) => t.url === u)
    return toggleTab(tab)
  }, url)

const badge = (sw, url) =>
  sw.evaluate(async (u) => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === u)
    return chrome.action.getBadgeText({ tabId: tab.id })
  }, url)

async function suiteA() {
  console.log('\n— 副本 A：未授權 Google、只能讀網址 —')
  const { context, sw } = await launch(EXT_A)
  try {
    const url = 'https://article.test/'
    const page = await openPage(context, url)
    await sw.evaluate(() => BT_SETTINGS.saveTrusted({ engine: 'gtx' }))
    check('Google 模式未授權 → no-permission', (await toggle(sw, url)) === 'no-permission')
    check('徽章顯示 !', (await badge(sw, url)) === '!')
    check('未授權時不注入（頁面沒有譯文）', (await page.locator('.bt-zh').count()) === 0)

    const bankUrl = 'https://mybank.test/'
    await openPage(context, bankUrl)
    check('網域含 bank → denied', (await toggle(sw, bankUrl)) === 'denied')
    check('徽章顯示 ✕', (await badge(sw, bankUrl)) === '✕')
  } finally {
    await context.close()
  }
}

async function suiteB() {
  console.log('\n— 副本 B：模擬已點擊 + 已允許 Google —')
  const { context, sw } = await launch(EXT_B)
  // 決策: 換成假翻譯引擎。真 gtx 已經因為測試次數太多被 Google 限流，而且測試不該依賴外部服務
  await sw.evaluate(() => {
    self.__calls = []
    REMOTE_ENGINES.gtx.translate = async (t) => {
      self.__calls.push(t)
      return `測試譯文：${t}`
    }
    return BT_SETTINGS.saveTrusted({ engine: 'gtx' })
  })
  const callCount = () => sw.evaluate(() => self.__calls.length)
  try {
    const url = 'https://article.test/'
    const page = await openPage(context, url)

    check('第一次觸發 → started', (await toggle(sw, url)) === 'started')
    check('徽章顯示 ON', (await badge(sw, url)) === 'ON')

    await page.waitForSelector('#p1 + .bt-zh')
    await page.waitForSelector('#li1 > .bt-zh')
    await page.waitForSelector('#td1 > .bt-zh')
    await page.waitForSelector('#h1 + .bt-zh')
    const p1zh = await page.locator('#p1 + .bt-zh').textContent()
    check('段落譯文插在英文下方', Boolean(p1zh) && /[一-鿿]/.test(p1zh), p1zh)
    check('列表譯文放在 li 內部', (await page.locator('#li1 > .bt-zh').count()) === 1)
    check('表格譯文放在 td 內部（不破壞 tr）', (await page.locator('tr > .bt-zh').count()) === 0)

    // 迴歸: Google AI 摘要那種「正文 + 行內 div chip」混排，舊版判成非葉節點整段漏翻
    await page.waitForSelector('#chip1 > .bt-zh')
    await page.waitForSelector('#mixed1 + .bt-zh')
    const sent = await sw.evaluate(() => self.__calls)
    const chipSent = sent.find((t) => t.startsWith('Solo recordings'))
    check('正文旁有行內 div chip 的 li 也會翻', Boolean(chipSent))
    check('chip 文字不混進送出的原文', Boolean(chipSent) && !/Source/.test(chipSent), chipSent)
    check('正文旁有行內 div 的 div 也會翻', sent.some((t) => t.startsWith('Reading a full mix') && !/Pianolyze/.test(t)))
    check('chip 本身太短不另外翻', !sent.some((t) => /^(Source|Pianolyze)/.test(t)))
    await page.waitForSelector('#nestp + .bt-zh')
    const sentAfter = await sw.evaluate(() => self.__calls)
    const nestCalls = sentAfter.filter((t) => t.startsWith('Nested paragraphs')).length
    // 注意: p 的譯文插在 p 後面，本來就是 li 的子節點，所以檢查 li 內「總共」只有一個譯文塊
    const nestZh = await page.locator('#nest1 .bt-zh').count()
    check('li > p 只翻一次（父元素不重複翻）', nestCalls === 1 && nestZh === 1, `calls=${nestCalls} zh=${nestZh}`)

    const style = (sel) =>
      page.locator(sel).evaluate((el) => {
        const cs = getComputedStyle(el)
        return { bg: cs.backgroundColor, fg: cs.color, size: parseFloat(cs.fontSize) }
      })
    const before = await style('#p1 + .bt-zh')
    check('預設底色為深紅 #8b1a1a', before.bg === 'rgb(139, 26, 26)', before.bg)
    check('深紅底配淺色字', before.fg === 'rgb(255, 245, 245)', before.fg)

    await sw.evaluate(() => chrome.storage.sync.set({ bgColor: '#f0e68c', fontScale: 150 }))
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#p1 + .bt-zh')).backgroundColor === 'rgb(240, 230, 140)')
    const after = await style('#p1 + .bt-zh')
    check('改底色後不用重新翻譯即時生效', true, after.bg)
    check('淺色底自動改成深色字', after.fg === 'rgb(26, 26, 26)', after.fg)
    await page.waitForSelector('#sized1 + .bt-zh')
    const sized = await style('#sized1 + .bt-zh')
    check('網頁自己的 div 字級規則蓋不掉譯文字級', sized.size === after.size, `${sized.size}px / ${after.size}px`)
    check('字級 150% 大於 95%', after.size > before.size, `${before.size}px → ${after.size}px`)

    await sw.evaluate(() => chrome.storage.sync.set({ bgColor: 'red;} body{display:none', fontScale: 9999 }))
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#p1 + .bt-zh')).backgroundColor === 'rgb(139, 26, 26)')
    const bad = await style('#p1 + .bt-zh')
    check('非法顏色字串被擋下，回到預設深紅', true, bad.bg)
    check('字級超出範圍被夾到上限 160%', Math.abs(bad.size / before.size - 160 / 95) < 0.02, `${bad.size}px`)
    check('頁面 body 沒被注入的 CSS 影響', (await page.evaluate(() => getComputedStyle(document.body).display)) === 'block')
    await sw.evaluate(() => chrome.storage.sync.remove(['bgColor', 'fontScale']))

    check('visibility:hidden 段落不翻', (await page.locator('#hidden1 + .bt-zh').count()) === 0)
    check('aria-hidden 段落不翻', (await page.locator('#aria1 + .bt-zh').count()) === 0)
    check('font-size:0 的隱藏段落不翻', (await page.locator('#zero + .bt-zh').count()) === 0)
    check('英文段落夾漢字仍然會翻', (await page.locator('#kanji1 + .bt-zh').count()) === 1)
    check('中文段落不翻', (await page.locator('#cn + .bt-zh').count()) === 0)
    check('pre/code 不翻', (await page.locator('#code1 + .bt-zh').count()) === 0)
    check('視窗外段落尚未翻譯（懶載入）', (await page.locator('#far + .bt-zh').count()) === 0)

    await page.locator('#far').scrollIntoViewIfNeeded()
    await page.waitForSelector('#far + .bt-zh')
    check('捲動到段落後才翻譯', true)
    check('翻譯中頁面元素上沒有 data-bt-* 標記（R6）', await page.evaluate(() =>
      ![...document.querySelectorAll('*')].some((n) => [...n.attributes].some((a) => a.name.startsWith('data-bt')))))

    check('再觸發一次 → stopped', (await toggle(sw, url)) === 'stopped')
    check('還原後譯文全部移除', (await page.locator('.bt-zh').count()) === 0)
    check('還原後徽章清空', (await badge(sw, url)) === '')
    check('還原後 <html> 上的外觀變數清除', (await page.evaluate(() => document.documentElement.getAttribute('style'))) in { null: 1, '': 1 })

    // 迴歸: Google AI 摘要按「顯示更多」只拿掉 aria-hidden（屬性變化），舊版只聽 childList 不會重掃
    const foldUrl = 'https://fold.test/'
    const fold = await openPage(context, foldUrl)
    // 在頁面主世界記錄最後一次 DOM 變化的時間，用來等「安靜超過一個節流週期」，排除其他譯文插入順便觸發重掃
    await fold.evaluate(() => {
      window.__lastMut = Date.now()
      new MutationObserver(() => (window.__lastMut = Date.now())).observe(document.body, { childList: true, subtree: true, attributes: true })
    })
    const waitQuiet = () => fold.waitForFunction(() => Date.now() - window.__lastMut > 1200, null, { polling: 100 })
    await toggle(sw, foldUrl)
    await fold.waitForSelector('#first + .bt-zh')
    await waitQuiet()
    check('aria-hidden 折疊區先不翻', (await fold.locator('#foldp + .bt-zh').count()) === 0)
    check('opacity:0 的段落先不翻', (await fold.locator('#fadep + .bt-zh').count()) === 0)
    await fold.evaluate(() => document.getElementById('fold1').removeAttribute('aria-hidden'))
    await fold.waitForSelector('#foldp + .bt-zh', { timeout: 5000 }).catch(() => null)
    check('拿掉 aria-hidden 後（只有屬性變化）會補翻', (await fold.locator('#foldp + .bt-zh').count()) === 1)
    await waitQuiet()
    await fold.evaluate(() => (document.getElementById('fade1').style.opacity = '1'))
    await fold.waitForSelector('#fadep + .bt-zh', { timeout: 5000 }).catch(() => null)
    check('淡入（只改 style）後會補翻', (await fold.locator('#fadep + .bt-zh').count()) === 1)
    await fold.close()

    // 迴歸: Udemy 字幕一直換句，譯文是插在旁邊的獨立節點，舊版不會清，畫面上堆滿舊句子
    const capUrl = 'https://captions.test/'
    const cap = await openPage(context, capUrl)
    await toggle(sw, capUrl)
    await cap.waitForSelector('#c1 + .bt-zh')
    const capZh = () => cap.locator('#cap .bt-zh').allTextContents()
    await cap.evaluate(() => {
      document.getElementById('c1').remove()
      const c2 = Object.assign(document.createElement('div'), { id: 'c2', textContent: 'The second caption line replaces the first one right away.' })
      document.getElementById('cap').appendChild(c2)
    })
    await cap.waitForSelector('#c2 + .bt-zh', { timeout: 5000 }).catch(() => null)
    const afterReplace = await capZh()
    check('字幕元素被換掉後舊譯文清掉、只剩新句譯文', afterReplace.length === 1 && /second caption/.test(afterReplace[0]), JSON.stringify(afterReplace))
    await cap.evaluate(() => (document.getElementById('c2').firstChild.data = 'The third caption line rewrites the same element in place.'))
    await cap.waitForFunction(() => /測試譯文：The third/.test(document.querySelector('#cap').textContent), null, { timeout: 5000 }).catch(() => null)
    const afterRewrite = await capZh()
    check('原地改寫字幕文字後譯文跟著換、不重複', afterRewrite.length === 1 && /third caption/.test(afterRewrite[0]), JSON.stringify(afterRewrite))
    await cap.close()

    console.log('\n— 彈窗 —')
    const extId = new URL(sw.url()).host
    const popup = await openPage(context, `chrome-extension://${extId}/popup.html`)
    check('彈窗底色預設值為深紅', (await popup.locator('#bg-color').inputValue()) === '#8b1a1a')
    check('彈窗字級預設 95%', (await popup.locator('#font-scale-value').textContent()) === '95%')
    await popup.locator('#font-scale').fill('120')
    check('拖動字級時預覽數字更新', (await popup.locator('#font-scale-value').textContent()) === '120%')
    const pv = await popup.locator('#preview').evaluate((el) => getComputedStyle(el).backgroundColor)
    check('預覽框套用深紅底', pv === 'rgb(139, 26, 26)', pv)
    await popup.close()

    // 前一步捲到頁底了，#p1 不在視窗內不會被懶翻譯，先捲回頂端
    await page.evaluate(() => window.scrollTo(0, 0))
    await sw.evaluate(() => chrome.storage.sync.set({ position: 'above' }))
    check('改成上方後重新觸發 → started', (await toggle(sw, url)) === 'started')
    await page.waitForSelector('.bt-zh + #p1')
    check('位置設定為上方時，譯文在英文上方', true)
    await toggle(sw, url)
    await sw.evaluate(() => chrome.storage.sync.set({ position: 'below' }))

    // 單頁應用：翻譯開始後頁面才出現密碼欄位（例如切到登入頁、跳出登入視窗）
    const spaUrl = 'https://article.test/?spa'
    const spa = await openPage(context, spaUrl)
    check('單頁應用：一開始沒有密碼欄位 → started', (await toggle(sw, spaUrl)) === 'started')
    await spa.waitForSelector('#p1 + .bt-zh')
    await spa.evaluate(() => {
      const form = document.createElement('form')
      form.innerHTML = '<p>Sign in again to continue reading this premium article.</p><input type="password">'
      document.body.prepend(form)
    })
    await spa.waitForFunction(() => document.querySelectorAll('.bt-zh').length === 0)
    check('出現密碼欄位後自動停止並移除譯文', true)
    check('自動停止後徽章顯示 ✕', (await badge(sw, spaUrl)) === '✕')

    // 「顯示密碼」反過來的情況：欄位從 text 改成 password
    const spa2Url = 'https://article.test/?spa2'
    const spa2 = await openPage(context, spa2Url)
    await spa2.evaluate(() => {
      const input = document.createElement('input')
      input.type = 'text'
      input.id = 'pw'
      document.body.prepend(input)
    })
    check('一般文字欄位不影響 → started', (await toggle(sw, spa2Url)) === 'started')
    await spa2.waitForSelector('#p1 + .bt-zh')
    await spa2.evaluate(() => (document.getElementById('pw').type = 'password'))
    await spa2.waitForFunction(() => document.querySelectorAll('.bt-zh').length === 0)
    check('欄位 type 改成 password 也會自動停止', true)

    // CSP：background 只能連到 Anthropic 與 Google 翻譯，其他網址一律被擋
    const csp = await sw.evaluate(async () => {
      const probe = async (url) => {
        try {
          const res = await fetch(url, { method: 'GET' })
          return `reached ${res.status}`
        } catch (err) {
          return `blocked ${err.name}`
        }
      }
      return { other: await probe('https://example.com/'), anthropic: await probe('https://api.anthropic.com/v1/models') }
    })
    check('CSP 擋下連到其他網站', csp.other.startsWith('blocked'), csp.other)
    check('CSP 允許連到 api.anthropic.com', csp.anthropic.startsWith('reached'), csp.anthropic)

    const loginUrl = 'https://login.test/'
    const login = await openPage(context, loginUrl)
    check('有密碼欄位 → blocked', (await toggle(sw, loginUrl)) === 'blocked')
    check('blocked 頁面沒有譯文', (await login.locator('.bt-zh').count()) === 0)

    console.log('\n— YouTube 字幕 —')
    await sw.evaluate(() => chrome.storage.sync.set({ youtubeAuto: true }))
    const ytUrl = 'https://www.youtube.com/watch?v=test'
    const yt = await openPage(context, ytUrl)
    await yt.waitForFunction(() => /測試譯文/.test(document.querySelector('#movie_player > .bt-yt-box .bt-yt-zh')?.textContent || ''))
    check('自動模式顯示自己的雙語框，掛在播放器上', true, await yt.locator('.bt-yt-zh').textContent())
    check('英文鏡像原生字幕', (await yt.locator('.bt-yt-en').textContent()) === 'Hello everyone and welcome back to the channel')
    const nativeOpacity = await yt.locator('.ytp-caption-window-container').evaluate((el) => getComputedStyle(el).opacity)
    check('原生字幕被隱藏（但還在 DOM 可讀）', nativeOpacity === '0', `opacity=${nativeOpacity}`)

    // 字幕大小：以原生字幕字級為準，再乘上彈窗的「YouTube 字幕」倍率
    const boxPx = () => yt.locator('.bt-yt-box').evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    const waitBoxPx = (px) => yt.waitForFunction((v) => Math.abs(parseFloat(getComputedStyle(document.querySelector('.bt-yt-box')).fontSize) - v) < 0.5, px)
    check('字幕框大小跟原生字幕一致（100%）', Math.abs((await boxPx()) - 20) < 0.5, `${await boxPx()}px`)
    await sw.evaluate(() => chrome.storage.sync.set({ ytScale: 150 }))
    await waitBoxPx(30)
    check('「YouTube 字幕」調到 150%，字幕框即時變大', true, `${await boxPx()}px`)
    // 模擬在 YouTube 按 + 放大字幕：YouTube 只改原生字幕的 inline style
    await yt.evaluate(() => (document.querySelector('.ytp-caption-segment').style.fontSize = '28px'))
    await waitBoxPx(42)
    check('YouTube 自己放大字幕（+ 鍵）時，字幕框跟著變大', true, `${await boxPx()}px`)
    // 網頁譯文字級調到最大，同時把 YouTube 倍率改回 100%：結果必須剛好是原生的 28px，代表兩個設定互不影響
    await sw.evaluate(() => chrome.storage.sync.set({ fontScale: 160, ytScale: 100 }))
    await waitBoxPx(28)
    check('網頁譯文的字級設定不影響 YouTube 字幕', true, `${await boxPx()}px`)
    await sw.evaluate(() => chrome.storage.sync.remove(['fontScale', 'ytScale']))
    await yt.evaluate(() => (document.querySelector('.ytp-caption-segment').style.fontSize = '20px'))
    await waitBoxPx(20)

    // 字幕沒有變化時不該空轉：觀察 1.2 秒，我們的框不應該有任何 DOM 變動
    const idleMutations = await yt.evaluate(async () => {
      let count = 0
      const mo = new MutationObserver((ms) => (count += ms.length))
      mo.observe(document.querySelector('.bt-yt-box'), { childList: true, subtree: true, characterData: true, attributes: true })
      await new Promise((r) => setTimeout(r, 1200))
      mo.disconnect()
      return count
    })
    check('字幕不動時不會空轉重繪', idleMutations === 0, `${idleMutations} 次變動`)

    // 翻譯比字幕換句還慢（每句 700ms、字幕每 250ms 換一句）：中文要持續更新，不能全部被丟掉
    await sw.evaluate(() => {
      self.__slowCalls = []
      self.__origGtx = REMOTE_ENGINES.gtx.translate
      REMOTE_ENGINES.gtx.translate = async (t) => {
        self.__slowCalls.push(t)
        await new Promise((r) => setTimeout(r, 700))
        return `慢譯：${t}`
      }
    })
    const shownDuring = await yt.evaluate(async () => {
      const seg = document.querySelector('.ytp-caption-segment')
      const shown = new Set()
      for (let i = 0; i < 12; i++) {
        seg.textContent = `Sentence number ${i} is being spoken right now`
        await new Promise((r) => setTimeout(r, 250))
        const zh = document.querySelector('.bt-yt-zh')?.textContent || ''
        if (zh.startsWith('慢譯')) shown.add(zh)
      }
      return shown.size
    })
    check('翻譯比字幕慢時，換句期間中文仍持續更新', shownDuring >= 2, `換 12 句期間顯示過 ${shownDuring} 種譯文`)
    await yt.waitForFunction(() => /Sentence number 11/.test(document.querySelector('.bt-yt-zh')?.textContent || ''))
    check('講完之後最後一句一定會翻出來', true)
    const slowCalls = await sw.evaluate(() => self.__slowCalls.length)
    check('過期的句子直接跳過，不送出翻譯', slowCalls < 12, `12 句只送出 ${slowCalls} 次`)
    await sw.evaluate(() => {
      REMOTE_ENGINES.gtx.translate = self.__origGtx
    })
    // 迴歸: 中文字幕不送翻（原本 Google／Claude 會把中文改寫成怪句子）
    const zhCallsBefore = await callCount()
    await yt.evaluate(() => (document.querySelector('.ytp-caption-segment').textContent = '大家好，歡迎回到我的頻道，今天要聊瀏覽器安全'))
    await yt.waitForFunction(() =>
      document.querySelector('.bt-yt-en')?.textContent.startsWith('大家好') && document.querySelector('.bt-yt-zh')?.textContent === '')
    check('中文字幕只顯示原文，中文行清空', true)
    check('中文字幕不送出任何翻譯', (await callCount()) === zhCallsBefore, `多送了 ${(await callCount()) - zhCallsBefore} 次`)
    await yt.evaluate(() => (document.querySelector('.ytp-caption-segment').textContent = '大家好 everyone，今天來聊 Chrome extension'))
    await yt.waitForFunction(() => document.querySelector('.bt-yt-en')?.textContent.includes('Chrome extension'))
    check('中英夾雜的中文字幕也不送翻', (await callCount()) === zhCallsBefore)

    await yt.evaluate(() => (document.querySelector('.ytp-caption-segment').textContent = 'Hello everyone and welcome back to the channel'))
    await yt.waitForFunction(() => /Hello everyone/.test(document.querySelector('.bt-yt-zh')?.textContent || ''))

    // 模擬自動字幕：換一句後逐字長出來，每 120ms 多一個字，最後換到第二行
    const zhRect = () => yt.locator('.bt-yt-zh').evaluate((el) => el.getBoundingClientRect().bottom)
    const enHeight = () => yt.locator('.bt-yt-en').evaluate((el) => el.getBoundingClientRect().height)
    const zhBottomBefore = await zhRect()
    const enHeightBefore = await enHeight()
    const callsBefore = await callCount()
    await yt.evaluate(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
      const seg = document.querySelector('.ytp-caption-segment')
      const words = ['so', 'today', 'we', 'are', 'going', 'to', 'talk', 'about']
      seg.textContent = 'and'
      for (const w of words) {
        await sleep(120)
        seg.textContent += ` ${w}`
      }
      await sleep(120)
      const line2 = document.createElement('span')
      line2.className = 'caption-visual-line'
      line2.innerHTML = '<span class="ytp-caption-segment">browser security and privacy</span>'
      document.querySelector('.captions-text').append(line2)
    })
    const growthCalls = (await callCount()) - callsBefore
    check('逐字增加 9 次，翻譯請求被合併到 3 次以內', growthCalls <= 3, `實際 ${growthCalls} 次`)

    await yt.waitForFunction(() => /privacy/.test(document.querySelector('.bt-yt-zh')?.textContent || ''))
    check('停頓後翻譯完整的兩行', true, await yt.locator('.bt-yt-zh').textContent())
    const zhBottomAfter = await zhRect()
    const enHeightAfter = await enHeight()
    check('英文長成兩行（框往上長）', enHeightAfter > enHeightBefore, `${enHeightBefore}px → ${enHeightAfter}px`)
    check('中文位置固定，沒被英文推走', Math.abs(zhBottomAfter - zhBottomBefore) < 1, `bottom ${zhBottomBefore} → ${zhBottomAfter}`)

    await yt.evaluate(() => document.querySelector('.captions-text').replaceChildren())
    await yt.waitForFunction(() => document.querySelector('.bt-yt-box')?.hidden === true)
    check('字幕消失時雙語框隱藏', true)

    // 迴歸: Shorts 用 #shorts-player，#movie_player 還在但是 0×0；舊版把框掛在 #movie_player，完全看不到
    await yt.evaluate(() => {
      document.getElementById('movie_player').style.display = 'none'
      const p = document.createElement('div')
      p.id = 'shorts-player'
      p.className = 'html5-video-player'
      p.style.cssText = 'position:relative;width:405px;height:720px;background:#000'
      p.innerHTML =
        '<div class="ytp-caption-window-container"><div class="caption-window"><span class="captions-text"><span class="caption-visual-line"><span class="ytp-caption-segment" style="font-size: 18px">いいえ、いりません。あと33番のタバコをください。</span></span></span></div></div>'
      document.body.appendChild(p)
    })
    await yt.waitForFunction(() => /測試譯文：いいえ/.test(document.querySelector('#shorts-player > .bt-yt-box .bt-yt-zh')?.textContent || ''), null, { timeout: 5000 }).catch(() => null)
    check('Shorts：雙語框掛在 #shorts-player 上', (await yt.locator('#shorts-player > .bt-yt-box').count()) === 1)
    check('日文字幕也送去翻譯（來源語言自動）', /測試譯文：いいえ/.test((await yt.locator('#shorts-player .bt-yt-zh').textContent()) || ''))
    check('Shorts 的原生字幕被隱藏', await yt.locator('#shorts-player').evaluate((el) => el.classList.contains('bt-yt-hide-native')))

    await sw.evaluate(() => chrome.storage.sync.set({ youtubeAuto: false }))
    await yt.waitForFunction(() => !document.querySelector('.bt-yt-box'))
    check('關閉後 Shorts 也恢復原生字幕', !(await yt.locator('#shorts-player').evaluate((el) => el.classList.contains('bt-yt-hide-native'))))
    const nativeRestored = await yt.locator('#movie_player').evaluate((el) => !el.classList.contains('bt-yt-hide-native'))
    check('關閉後移除雙語框並恢復原生字幕', nativeRestored)

    console.log('\n— 本機引擎（Translator API）—')
    await sw.evaluate(() => BT_SETTINGS.saveTrusted({ engine: 'local' }))

    // 沒裝假 API 時，看 Playwright 的 Chromium 是否自帶 Translator
    const plainUrl = 'https://article.test/?plain'
    await openPage(context, plainUrl)
    const plainStatus = await toggle(sw, plainUrl)
    check('沒有假 API 時不會出錯', plainStatus !== 'error', `Chromium 回報 ${plainStatus}`)

    const localUrl = 'https://article.test/?local'
    const lp = await openPage(context, localUrl)
    const injectFake = (u) =>
      sw.evaluate(async (target) => {
        const tab = (await chrome.tabs.query({})).find((t) => t.url === target)
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['fake-translator.js'] })
      }, u)
    await injectFake(localUrl)
    const remoteBefore = await callCount()

    check('語言包未下載 → needs-download', (await toggle(sw, localUrl)) === 'needs-download')
    check('徽章顯示 ↓', (await badge(sw, localUrl)) === '↓')
    await lp.waitForSelector('.bt-banner')
    check('頁面右下角出現下載提示條', true)
    check('下載前沒有任何譯文', (await lp.locator('.bt-zh').count()) === 0)

    await lp.getByRole('button', { name: '下載並翻譯' }).click()
    await lp.waitForSelector('#p1 + .bt-zh')
    const localZh = await lp.locator('#p1 + .bt-zh').textContent()
    check('點擊下載後用本機引擎翻譯', localZh.startsWith('本機譯文：'), localZh)
    check('下載完成後提示條消失', (await lp.locator('.bt-banner').count()) === 0)
    check('下載完成後徽章變 ON', (await badge(sw, localUrl)) === 'ON')
    check('本機模式完全沒有呼叫線上引擎', (await callCount()) === remoteBefore, `線上呼叫 ${(await callCount()) - remoteBefore} 次`)

    const forced = await sw.evaluate(async (target) => {
      const tab = (await chrome.tabs.query({})).find((t) => t.url === target)
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => new Promise((resolve) => chrome.runtime.sendMessage({ type: 'translate', text: 'hello world test' }, resolve))
      })
      return result
    }, localUrl)
    check('本機模式下硬送線上請求 → background 拒絕 engine-local', forced?.error === 'engine-local', JSON.stringify(forced))

    check('再觸發 → stopped', (await toggle(sw, localUrl)) === 'stopped')
    check('還原後譯文移除', (await lp.locator('.bt-zh').count()) === 0)
    check('語言包已下載 → 直接 started，不再出現提示條', (await toggle(sw, localUrl)) === 'started')
    check('第二次沒有提示條', (await lp.locator('.bt-banner').count()) === 0)
    await toggle(sw, localUrl)

    // R7: 內容腳本寫得到 storage.sync；就算把 sync 的引擎改成 Google，background 仍以 local 為準
    const tampered = await sw.evaluate(async (target) => {
      const tab = (await chrome.tabs.query({})).find((t) => t.url === target)
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: async () => {
          await chrome.storage.sync.set({ engine: 'gtx' })
          return new Promise((resolve) => chrome.runtime.sendMessage({ type: 'translate', text: 'hello world test' }, resolve))
        }
      })
      return result
    }, localUrl)
    check('內容腳本竄改 sync 引擎 → background 仍拒絕 engine-local（R7）', tampered?.error === 'engine-local', JSON.stringify(tampered))
    check('竄改後彈窗與 background 讀到的仍是本機', (await sw.evaluate(() => BT_SETTINGS.loadTrusted())).engine === 'local')
    await sw.evaluate(() => BT_SETTINGS.saveTrusted({ engine: 'local' }))

    const cancelUrl = 'https://article.test/?cancel'
    const cp = await openPage(context, cancelUrl)
    await injectFake(cancelUrl)
    check('另一頁未下載 → needs-download', (await toggle(sw, cancelUrl)) === 'needs-download')
    await cp.getByRole('button', { name: '取消' }).click()
    await cp.waitForFunction(() => !document.querySelector('.bt-banner'))
    check('按取消後提示條消失、沒有譯文', (await cp.locator('.bt-zh').count()) === 0)
    await cp.waitForFunction(() => true)
    check('按取消後徽章清空', (await badge(sw, cancelUrl)) === '')

    // 本機引擎 + 日文：英文語言包先下載，遇到日文段落再跳「日文」語言包的提示條
    const jaUrl = 'https://ja.test/'
    const jp = await openPage(context, jaUrl)
    await injectFake(jaUrl)
    check('日文頁：英文語言包未下載 → needs-download', (await toggle(sw, jaUrl)) === 'needs-download')
    await jp.getByRole('button', { name: '下載並翻譯' }).click()
    await jp.waitForSelector('#en1 + .bt-zh')
    await jp.waitForSelector('.bt-banner', { timeout: 5000 }).catch(() => null)
    const jaTitle = await jp.locator('.bt-banner-title').textContent().catch(() => '')
    check('遇到日文段落 → 跳出「日文」語言包提示條', /日文/.test(jaTitle), jaTitle)
    await jp.getByRole('button', { name: '下載並翻譯' }).click()
    await jp.waitForSelector('#ja1 + .bt-zh', { timeout: 5000 }).catch(() => null)
    const jaZh = await jp.locator('#ja1 + .bt-zh').textContent().catch(() => '')
    check('日文段落用日文→中文的本機語言包翻譯', jaZh.startsWith('本機譯文：[ja]'), jaZh)
    check('下載日文語言包不會重新啟動（英文譯文還在、只有一份）', (await jp.locator('#en1 + .bt-zh').count()) === 1)
    await toggle(sw, jaUrl)
    await jp.close()

    console.log('\n— Claude 引擎 —')
    // 決策: 換掉 SDK client，不打真的 API；但請求參數、合併、金鑰讀取都走正式程式碼
    await sw.evaluate(() => {
      self.__claudeReqs = []
      claude.clientKey = null
      claude.createClient = (apiKey) => ({
        beta: {
          messages: {
            create: async (params) => {
              self.__claudeReqs.push({ params, apiKey })
              const { segments } = JSON.parse(params.messages[0].content)
              return {
                stop_reason: 'end_turn',
                usage: { input_tokens: 800, output_tokens: 400 },
                content: [{ type: 'text', text: JSON.stringify({ translations: segments.map((s) => ({ id: s.id, text: `Claude譯：${s.text}` })) }) }]
              }
            }
          }
        },
        models: { retrieve: async () => ({ id: 'claude-opus-5-5' }) }
      })
      return BT_SETTINGS.saveTrusted({ engine: 'claude' })
    })
    const claudeCount = () => sw.evaluate(() => self.__claudeReqs.length)

    const cUrl = 'https://article.test/?claude'
    const cpage = await openPage(context, cUrl)
    check('Claude 模式沒有金鑰 → no-key', (await toggle(sw, cUrl)) === 'no-key')
    check('沒有金鑰時徽章顯示 !', (await badge(sw, cUrl)) === '!')

    await sw.evaluate(() => chrome.storage.session.set({ claudeApiKey: 'sk-ant-e2e-test-key-000000000000wxyz' }))
    const remoteBeforeClaude = await callCount()
    check('有金鑰 → started', (await toggle(sw, cUrl)) === 'started')
    await cpage.waitForSelector('#p1 + .bt-zh')
    await cpage.waitForSelector('#td1 > .bt-zh')
    const cZh = await cpage.locator('#p1 + .bt-zh').textContent()
    check('譯文來自 Claude', cZh.startsWith('Claude譯：'), cZh)
    const translatedCount = await cpage.locator('.bt-zh').count()
    const reqs = await claudeCount()
    check('多個段落合併成較少的請求', reqs < translatedCount, `${translatedCount} 段 → ${reqs} 次請求`)
    const firstReq = await sw.evaluate(() => self.__claudeReqs[0])
    check('請求用 Opus 5.5 + 拒答備援 + low effort', firstReq.params.model === 'claude-opus-5-5' && firstReq.params.fallbacks === 'default' && firstReq.params.output_config.effort === 'low')
    check('金鑰從 storage.session 讀取', firstReq.apiKey === 'sk-ant-e2e-test-key-000000000000wxyz')
    check('Claude 模式沒有呼叫 Google', (await callCount()) === remoteBeforeClaude)

    const contentRead = await sw.evaluate(async (target) => {
      const tab = (await chrome.tabs.query({})).find((t) => t.url === target)
      await chrome.storage.local.set({ claudeApiKey: 'sk-ant-should-not-leak-0000000000000' })
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: async () => {
          try {
            const got = await chrome.storage.local.get('claudeApiKey')
            return got.claudeApiKey ? 'leaked' : 'empty'
          } catch (err) {
            return 'blocked'
          }
        }
      })
      await chrome.storage.local.remove('claudeApiKey')
      return result
    }, cUrl)
    check('內容腳本讀不到 storage.local 裡的金鑰', contentRead === 'blocked', contentRead)

    const usage = await sw.evaluate(() => chrome.storage.local.get('claudeUsage'))
    check('有記錄當天用量', usage.claudeUsage?.requests === reqs, JSON.stringify(usage.claudeUsage))

    // 翻譯中途把金鑰移除，再按一次要能停止，不能被「沒有金鑰」擋住
    await sw.evaluate(() => chrome.storage.session.remove('claudeApiKey'))
    check('移除金鑰後仍然可以停止翻譯', (await toggle(sw, cUrl)) === 'stopped')
    check('停止後譯文移除', (await cpage.locator('.bt-zh').count()) === 0)
    await sw.evaluate(() => chrome.storage.session.set({ claudeApiKey: 'sk-ant-e2e-test-key-000000000000wxyz' }))

    // 每日花費上限
    await sw.evaluate(() => chrome.storage.local.set({ claudeUsage: { date: new Date().toLocaleDateString('sv-SE'), requests: 99, costUsd: 5 } }))
    const limitStatus = await toggle(sw, cUrl)
    check('超過每日上限 → claude-daily-limit', limitStatus === 'claude-daily-limit', limitStatus)
    check('超過上限時徽章顯示 $', (await badge(sw, cUrl)) === '$')
    await sw.evaluate((original) => chrome.storage.local.set({ claudeUsage: original }), usage.claudeUsage)

    const cp2 = await openPage(context, `chrome-extension://${new URL(sw.url()).host}/popup.html`)
    await cp2.waitForFunction(() => !document.getElementById('claude-key-saved').hidden)
    check('彈窗顯示 Claude 設定區', await cp2.locator('#claude-section').isVisible())
    const mask = await cp2.locator('#claude-key-mask').textContent()
    check('彈窗只顯示金鑰末 4 碼', mask === 'sk-ant-…wxyz', mask)
    check('彈窗頁面裡沒有完整金鑰', !(await cp2.content()).includes('sk-ant-e2e-test-key'))
    await cp2.getByRole('button', { name: '測試金鑰' }).click()
    await cp2.waitForFunction(() => /可以使用/.test(document.getElementById('claude-state').textContent))
    check('測試金鑰按鈕可用', true)
    check('彈窗顯示今天用量', /今天 \d+ 次請求/.test(await cp2.locator('#claude-usage').textContent()))
    await cp2.getByRole('button', { name: '移除金鑰' }).click()
    await cp2.waitForFunction(() => !document.getElementById('claude-key-empty').hidden)
    const left = await sw.evaluate(async () => ({
      ...(await chrome.storage.session.get('claudeApiKey')),
      ...(await chrome.storage.local.get('claudeApiKey'))
    }))
    check('移除金鑰後兩個儲存區都清空', !left.claudeApiKey)
    await cp2.close()
    await sw.evaluate(() => BT_SETTINGS.saveTrusted({ engine: 'local' }))
  } finally {
    await context.close()
  }
}

;(async () => {
  try {
    await suiteA()
    await suiteB()
  } catch (err) {
    check(`測試中斷：${err.name}`, false, err.message.split('\n')[0])
  }
  const failed = results.filter((r) => !r.ok).length
  console.log(`\n合計 ${results.length} 項，失敗 ${failed} 項`)
  process.exit(failed > 0 ? 1 : 0)
})()
