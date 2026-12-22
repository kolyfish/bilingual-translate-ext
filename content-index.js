// 內容腳本入口：提供 toggle 給 background 呼叫、依網站分流、統一啟停
// 決策: 一般網頁不再自動翻譯，只有 background 經使用者點擊注入後呼叫 BT.toggle()
// 決策: 位置或引擎改變時一律 stop 再 start；底色、字級只重套 CSS 變數
(() => {
  // 注意: 每次點擊都會重新注入，避免重複綁定監聽
  if (window.__btLoaded) return
  window.__btLoaded = true

  const BT = window.BT
  const Settings = window.BT_SETTINGS
  const { DONE_ATTR, state } = BT
  const isYouTube = location.hostname === 'www.youtube.com'
  // 決策: 外觀變數掛在 <html> 上，改顏色或字級時所有譯文即時生效，不用重建
  const root = document.documentElement

  function start(settings) {
    if (state.enabled) return
    state.enabled = true
    state.engine = settings.engine
    state.sourceLang = settings.sourceLang
    state.position = settings.position
    Settings.applyTo(root, settings)
    state.session += 1
    const session = state.session

    if (isYouTube) {
      BT.youtube.start(session)
    } else {
      BT.page.start(session)
      // 資安: 開始之後才出現密碼欄位也要立刻停止。單頁應用換到登入頁或帳戶頁時網址常常不重新載入，
      //       內容腳本還在，只在啟動時檢查會漏掉。也監看 type 屬性，抓「顯示密碼」這類把 text 改成 password 的切換
      state.guard = new MutationObserver(() => {
        if (state.enabled && hasPasswordField()) {
          stop()
          reportStatus('blocked')
        }
      })
      state.guard.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['type'] })
    }
  }

  function stop() {
    state.enabled = false
    // 讓所有尚未完成的非同步任務失效
    state.session += 1
    state.io?.disconnect()
    state.io = null
    state.mo?.disconnect()
    state.mo = null
    state.guard?.disconnect()
    state.guard = null
    clearTimeout(state.timer)
    state.timer = null
    state.queue.length = 0
    if (isYouTube) BT.youtube.stop()
    removeBanner()
    document.querySelectorAll('.bt-zh').forEach((n) => n.remove())
    document.querySelectorAll(`[${DONE_ATTR}]`).forEach((n) => n.removeAttribute(DONE_ATTR))
    Settings.clearFrom(root)
  }

  // 讓 background 更新工具列徽章（例如在頁面上按完下載之後）
  const reportStatus = (status) => chrome.runtime.sendMessage({ type: 'report-status', status })

  /* ---------- 本機模型下載提示條 ---------- */

  const removeBanner = () => document.querySelector('.bt-banner')?.remove()

  /**
   * 在頁面右下角顯示「下載本機翻譯模型」提示條
   *
   * 決策: 下載只能由頁面上的點擊觸發，因為 Translator.create() 需要該頁面的使用者手勢，
   *       工具列與快捷鍵都不算。語言包下載一次後整個瀏覽器共用 [待驗證]
   * 注意: 一律用 createElement + textContent 建 DOM，不拼 HTML 字串
   */
  // 翻譯途中按過「取消」的語言，這一頁不再跳提示條
  const declinedLangs = new Set()

  function showDownloadBanner(settings, lang = 'en') {
    if (document.querySelector('.bt-banner')) return
    const langName = Settings.SOURCE_LANGS[lang] || lang
    const el = (tag, className, text) => {
      const node = document.createElement(tag)
      if (className) node.className = className
      if (text) node.textContent = text
      return node
    }
    const banner = el('div', 'bt-banner')
    banner.setAttribute('role', 'dialog')
    banner.setAttribute('aria-label', `下載本機${langName}翻譯語言包`)
    const head = el('div', 'bt-banner-head')
    head.append(el('span', 'bt-banner-seal', '譯'), el('strong', 'bt-banner-title', `下載本機${langName}翻譯語言包`))
    const message = el('p', 'bt-banner-text', '下載一次就好。之後翻譯都在這台電腦上完成，文字不會送出去。')
    const bar = el('div', 'bt-banner-bar')
    const fill = el('div', 'bt-banner-fill')
    bar.append(fill)
    bar.hidden = true
    const status = el('div', 'bt-banner-status')
    status.setAttribute('aria-live', 'polite')
    const actions = el('div', 'bt-banner-actions')
    const download = el('button', 'bt-banner-go', '下載並翻譯')
    const cancel = el('button', 'bt-banner-cancel', '取消')
    actions.append(download, cancel)
    banner.append(head, message, bar, status, actions)
    document.body.appendChild(banner)

    cancel.addEventListener('click', () => {
      removeBanner()
      // 已經在翻（翻到一半遇到新語言）就只是不翻這種語言；還沒開始才是取消啟動
      if (state.enabled) {
        declinedLangs.add(lang)
      } else {
        reportStatus('stopped')
      }
    })

    download.addEventListener('click', () => {
      download.disabled = true
      bar.hidden = false
      status.textContent = '下載中 0%'
      // 注意: 這裡必須同步呼叫，不能先 await 其他東西，否則可能失去使用者手勢
      BT.downloadLocal((loaded) => {
        const pct = Math.round(loaded * 100)
        fill.style.width = `${pct}%`
        status.textContent = `下載中 ${pct}%`
      }, lang)
        .then(() => {
          removeBanner()
          if (state.enabled) return
          start(settings)
          reportStatus('started')
        })
        .catch((err) => {
          console.error('[bilingual] 本機模型下載失敗', err.name, err.message)
          status.textContent = `下載失敗（${err.name}）。可以再試一次，或在擴充設定改用 Google。`
          bar.hidden = true
          download.disabled = false
        })
    })
  }

  // 翻譯途中遇到還沒下載的語言（例如英文頁面切到日文影片）：由 content-shared 呼叫
  BT.onNeedsDownload = (lang) => {
    if (!state.enabled || declinedLangs.has(lang)) return
    Settings.load().then((settings) => showDownloadBanner(settings, lang))
  }

  /* ---------- 啟動前檢查 ---------- */

  /**
   * 依引擎決定能不能直接開始
   *
   * Returns:
   *   Promise<string|null>: null = 可以開始；否則是要回報的狀態
   *   'local-unavailable'：瀏覽器不支援或這組語言不支援
   *   'needs-download'：已在頁面顯示下載提示條
   */
  async function checkEngine(settings) {
    if (settings.engine !== 'local') return null
    // 決策: 指定來源語言就先檢查那組語言；自動偵測時先檢查英文，其他語言遇到再跳提示條
    const lang = settings.sourceLang === 'auto' ? 'en' : settings.sourceLang
    const availability = await BT.localAvailability(lang)
    if (availability === 'available') return null
    if (availability === 'downloadable' || availability === 'downloading') {
      showDownloadBanner(settings, lang)
      return 'needs-download'
    }
    return 'local-unavailable'
  }

  async function tryStart(settings) {
    const blocker = await checkEngine(settings)
    if (blocker) return blocker
    start(settings)
    return 'started'
  }

  // 資安: 頁面有密碼欄位通常是登入頁或帳戶頁，整頁拒絕翻譯
  const hasPasswordField = () => document.querySelector('input[type="password"]') !== null

  /**
   * 切換本頁翻譯狀態
   *
   * Returns:
   *   Promise<string>: 'started' | 'stopped' | 'blocked' | 'needs-download' | 'local-unavailable'（不拋例外）
   */
  async function toggle() {
    if (state.enabled) {
      stop()
      return 'stopped'
    }
    // 提示條還在時再按一次，視為取消
    if (document.querySelector('.bt-banner')) {
      removeBanner()
      return 'stopped'
    }
    if (hasPasswordField()) return 'blocked'
    return tryStart(await Settings.load())
  }

  BT.toggle = toggle

  if (isYouTube) {
    Settings.load().then((settings) => {
      if (settings.youtubeAuto) tryStart(settings).then(reportStatus)
    })
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return
    Settings.load().then((settings) => {
      if (state.enabled && (changes.bgColor || changes.fontScale || changes.ytScale)) {
        Settings.applyTo(root, settings)
      }
      if (isYouTube && changes.youtubeAuto) {
        if (settings.youtubeAuto) {
          tryStart(settings).then(reportStatus)
        } else {
          stop()
          reportStatus('stopped')
        }
        return
      }
      if ((changes.position || changes.engine || changes.sourceLang) && state.enabled) {
        stop()
        tryStart(settings).then(reportStatus)
      }
    })
  })
})()
