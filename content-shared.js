// 內容腳本共用層：工具函式、狀態、翻譯引擎
// 決策: 用全域命名空間 window.BT，因為 content script 不支援 ES module import
// 注意: 載入順序由 manifest.json 與 background.js 的 SCRIPT_FILES 保證：settings → shared → page / youtube → index
(() => {
  if (window.BT) return

  const MIN_CHARS = 15
  // 注意: 必須與 background.js 的 MAX_TEXT_CHARS 一致，超過的段落不送出
  const MAX_TEXT_CHARS = 2000
  // 決策: Google 併發 4 避免被限流；本機引擎本來就依序處理，併發 1 避免佇列堆在模型裡
  // 決策: Claude 由 background 把同一頁的段落合併成一次請求，併發要夠大，一批才裝得滿
  const CONCURRENCY = { gtx: 4, local: 1, claude: 16 }
  const THROTTLE_MS = 500
  const TARGET_LANGUAGE = 'zh-Hant'
  // 同一種錯誤只提示一次，避免每段都洗 console
  const warned = new Set()

  // 所有模式共用的可變狀態，stop() 會統一清理這裡的資源
  const state = {
    enabled: false,
    session: 0, // 每次 start/stop 遞增；舊的非同步任務比對不上就丟棄
    // 資安: 已處理的段落記在擴充自己的 WeakSet，不在頁面元素上加 data-* 屬性（R6）
    //       屬性網頁讀得到，可以拿來偵測擴充、甚至看出你翻了哪些段落
    done: new WeakSet(),
    engine: 'local',
    sourceLang: 'auto', // 來源語言設定，'auto' 用 detectSource 判斷
    position: 'below', // 網頁譯文位置：'below' | 'above'
    io: null,
    mo: null,
    guard: null, // 監看密碼欄位出現的 MutationObserver（網頁模式）
    timer: null,
    queue: [],
    active: 0
  }

  const normalize = (s) => s.replace(/\s+/g, ' ').trim()

  const warnOnce = (reason) => {
    if (warned.has(reason)) return
    warned.add(reason)
    console.warn('[bilingual] 翻譯被拒或失敗：', reason)
  }

  // 決策: 用 textContent 判斷而非 innerText，innerText 會強制重排，整頁掃描會卡
  function looksEnglish(text) {
    if (text.length < MIN_CHARS) return false
    const letters = (text.match(/[A-Za-z]/g) || []).length
    const nonSpace = text.replace(/\s/g, '').length
    return letters / nonSpace > 0.6 && text.split(' ').length >= 3
  }

  function pump() {
    const limit = CONCURRENCY[state.engine]
    while (state.active < limit && state.queue.length > 0) {
      const job = state.queue.shift()
      state.active += 1
      job().finally(() => {
        state.active -= 1
        pump()
      })
    }
  }

  function enqueue(job) {
    state.queue.push(job)
    pump()
  }

  /* ---------- 本機引擎：Chrome 內建 Translator API ---------- */

  // 整頁共用一個 translator；建立失敗就清掉，下次重試

  /**
   * 查詢本機語言包狀態
   *
   * Returns:
   *   Promise<string>: 'unsupported'（瀏覽器沒有這個 API）| 'unavailable' | 'downloadable' | 'downloading' | 'available'
   */
  // 只看出現哪種文字，不管佔多少
  function scriptOf(text) {
    if (/[\u3040-\u30ff]/.test(text)) return 'ja'
    if (/[\uac00-\ud7af]/.test(text)) return 'ko'
    if (/[\u4e00-\u9fff]/.test(text)) return 'zh'
    return 'en'
  }

  // 只收小寫：標題裡的「The Eras Tour」是專有名詞，不代表整句是英文
  const ENGLISH_FUNCTION_WORD = /(?:^|\s)(?:is|are|was|were|the|of|and|in|on|for|has|have|means|this|that|from|to|with|a|an)(?=\s|$)/

  /**
   * 用字元判斷來源語言
   *
   * 決策: 不用 LanguageDetector API：它也要下載模型、建立時一樣要使用者手勢；
   *       這裡只需要分出日文、韓文、中文、其他（當英文），看字元集就夠準
   * 決策: 英文段落夾原文（例如「Tokyo (東京) is the capital…」）要判成英文，
   *       條件是拉丁單字比中日韓字元多，而且有英文功能詞
   * 原因: 只比數量的話，「Next.js + React + TypeScript で Web アプリ」這類堆滿產品名的標題會誤判成英文
   * 注意: 網址會被拆成很多「單字」，計數前要先去掉
   * 注意: 只有漢字沒有假名的日文短句（例如「東京駅」）會被當成中文而不翻
   */
  function detectSource(text) {
    const prose = text.replace(/https?:\/\/\S+/g, ' ')
    const latinWords = (prose.match(/[A-Za-z\u00c0-\u024f'’]+/g) || []).length
    const cjkChars = (prose.match(/[\u3040-\u30ff\uac00-\ud7af\u4e00-\u9fff]/g) || []).length
    if (latinWords > cjkChars && ENGLISH_FUNCTION_WORD.test(prose)) return 'en'
    return scriptOf(text)
  }

  const pairFor = (sourceLanguage) => ({ sourceLanguage, targetLanguage: TARGET_LANGUAGE })
  // 每種來源語言各一個 translator（Promise），Translator API 一個實例只處理一組語言
  const localTranslators = new Map()

  async function localAvailability(lang = 'en') {
    if (!('Translator' in globalThis)) return 'unsupported'
    return Translator.availability(pairFor(lang))
  }

  /**
   * 下載語言包並建立 translator
   *
   * 注意: 語言包還沒下載時，Translator.create() 必須在使用者點擊後呼叫（transient user activation）
   *       所以只能從頁面上的按鈕觸發，從工具列或快捷鍵觸發都不算頁面上的手勢
   */
  function downloadLocal(onProgress, lang = 'en') {
    const created = Translator.create({
      ...pairFor(lang),
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => onProgress(e.loaded))
      }
    })
    localTranslators.set(lang, created)
    created.catch(() => localTranslators.delete(lang))
    return created
  }

  const sourceOf = (text) => (state.sourceLang === 'auto' ? detectSource(text) : state.sourceLang)

  // 日韓文沒有空白分詞，looksEnglish 的「至少 3 個字」不適用；改用字數，太短的（按鈕、標籤）不翻
  const MIN_CJK_CHARS = 6

  /**
   * 網頁模式判斷這段要不要翻
   *
   * 注意: 指定來源語言時，跟設定不符的段落（例如設成日文時的英文段落）不翻
   */
  function needsTranslation(text) {
    const lang = sourceOf(text)
    if (lang === 'en') return looksEnglish(text)
    if (lang === 'zh') return false
    return text.length >= MIN_CJK_CHARS && scriptOf(text) === lang
  }

  async function translateLocal(text) {
    const lang = sourceOf(text)
    // 已經是中文就不翻
    if (lang === 'zh') return null
    try {
      let created = localTranslators.get(lang)
      if (!created) {
        const availability = await localAvailability(lang)
        if (availability !== 'available') {
          // 決策: 這組語言還沒下載時交給 content-index 顯示下載提示條（下載需要頁面上的點擊）
          if (availability === 'downloadable' || availability === 'downloading') BT.onNeedsDownload?.(lang)
          else warnOnce(`local:unsupported-${lang}`)
          return null
        }
        created = Translator.create(pairFor(lang))
        localTranslators.set(lang, created)
      }
      return await (await created).translate(text)
    } catch (err) {
      localTranslators.delete(lang)
      warnOnce(`local:${err.name}`)
      return null
    }
  }

  /* ---------- 線上引擎：交給 background ---------- */

  function translateRemote(text) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'translate', text }, (res) => {
        if (chrome.runtime.lastError) {
          console.error('[bilingual] 無法連線背景服務', chrome.runtime.lastError.message)
          resolve(null)
          return
        }
        if (res && res.ok) {
          resolve(res.text)
          return
        }
        warnOnce(res ? res.error : 'no-response')
        resolve(null)
      })
    })
  }

  // 決策: 失敗回傳 null 而非拋錯，由呼叫端決定是否復原狀態
  // 決策: 原文已經是中文就不送任何引擎，不管來源語言設成什麼
  // 踩坑: YouTube 中文字幕原本照樣送翻；Google、Claude 會把中文「翻成中文」，改寫成怪句子，
  //       指定來源語言（例如日文）時還會被當成日文硬翻
  const isChinese = (text) => detectSource(text) === 'zh'
  const translate = (text) =>
    isChinese(text) ? Promise.resolve(null) : state.engine === 'local' ? translateLocal(text) : translateRemote(text)

  // 節流：固定視窗內最多執行一次。debounce 在 YouTube 持續變動時會永遠不執行
  function schedule(fn, ms) {
    if (state.timer) return
    state.timer = setTimeout(() => {
      state.timer = null
      fn()
    }, ms)
  }

  window.BT = {
    MAX_TEXT_CHARS,
    THROTTLE_MS,
    state,
    normalize,
    looksEnglish,
    detectSource,
    needsTranslation,
    enqueue,
    translate,
    isChinese,
    schedule,
    localAvailability,
    downloadLocal
  }
})()
