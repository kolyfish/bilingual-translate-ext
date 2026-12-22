// 網頁雙語對照模式
// 決策: 每個區塊只翻「自己的文字」（不含區塊子孫），li > p 這類父子元素不會重複翻譯
// 注意: 不在 youtube.com 啟用，由 content-index.js 分流
(() => {
  const BT = window.BT
  // 注意: 每次點擊都會重新注入，已載入就不重複定義
  if (BT.page) return
  const { DONE_ATTR, MAX_TEXT_CHARS, THROTTLE_MS, state, normalize, needsTranslation, enqueue, translate, schedule } = BT

  const BLOCK_SELECTOR = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, figcaption, td, th'
  // 這些子孫是獨立區塊，文字由它們自己翻，不算進父元素
  const CONTAINER_SELECTOR = `${BLOCK_SELECTOR}, ul, ol, div, table`
  // 資安: 跳過隱藏元素，避免頁面用看不到的文字誘導翻譯或灌爆配額
  const SKIP_SELECTOR =
    'nav, pre, code, script, style, textarea, select, button, [contenteditable="true"], [hidden], [aria-hidden="true"], .bt-zh'
  const VISIBILITY_OPTIONS = { checkOpacity: true, checkVisibilityCSS: true }
  // 寬或高小於這個值的段落視為看不見
  const MIN_VISIBLE_PX = 4
  // 決策: 表格與列表項目一律把譯文放在元素內部，直接在 tr/ul 下插 div 會破壞結構
  const INSIDE_TAGS = new Set(['LI', 'TD', 'TH'])

  // 不算正文的子孫：看不見或是本擴充自己插的譯文
  const OWN_TEXT_EXCLUDE = 'script, style, noscript, template, [hidden], [aria-hidden="true"], .bt-zh'

  /**
   * 取元素「自己的」文字：跳過區塊子孫，行內元素照算
   *
   * 決策: 取代舊的「底下有任何 div 就整個交給子節點」
   * 原因: 現代網頁常把 div 當行內小元件（Google AI 摘要的引用 chip、tooltip、icon 外框），
   *       舊邏輯讓「正文 + 行內 div」混排的段落被判成非葉節點，而 chip 本身又太短不翻，正文變成沒人翻
   * 注意: chip 文字（例如「Source +2」）因為在 div 裡被排除，不會混進譯文；
   *       chip 自己的文字通常不到 3 個字，會被 needsTranslation 擋掉，不會冒出一個獨立譯文塊
   */
  function ownText(el) {
    let text = ''
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        text += node.data
      } else if (node.nodeType === Node.ELEMENT_NODE && !node.matches(CONTAINER_SELECTOR) && !node.matches(OWN_TEXT_EXCLUDE)) {
        text += ownText(node)
      }
    }
    return text
  }

  function collectBlocks(root) {
    return [...root.querySelectorAll(`${BLOCK_SELECTOR}, div`)].filter((el) => {
      if (el.hasAttribute(DONE_ATTR) || el.closest(SKIP_SELECTOR)) return false
      const text = normalize(ownText(el))
      return text.length <= MAX_TEXT_CHARS && needsTranslation(text)
    })
  }

  /**
   * 譯文塊與原文元素的對應：原文元素 → { div: 譯文塊, text: 翻譯當時的原文 }
   *
   * 決策: 譯文跟著原文的生命週期走，原文元素消失或文字變了，就把譯文清掉（文字變了再重翻）
   * 原因: Udemy 這類播放器的字幕、即時更新的區塊會一直換掉或改寫原文元素；
   *       譯文是插在旁邊的獨立節點，頁面不會幫我們移除，舊譯文就一路堆在畫面上
   */
  const rendered = new Map()

  function pruneStale() {
    for (const [el, rec] of rendered) {
      if (el.isConnected && rec.div.isConnected && normalize(ownText(el)) === rec.text) continue
      rec.div.remove()
      rendered.delete(el)
      // 還在頁面上的代表文字變了（或譯文被頁面移除），清掉標記讓這次掃描重新翻
      if (el.isConnected) el.removeAttribute(DONE_ATTR)
    }
  }

  // 決策: above/below 只影響插入位置；INSIDE_TAGS 不論哪種都放在元素內部
  function renderBlock(el, zh, text) {
    const div = document.createElement('div')
    div.className = 'bt-zh'
    div.textContent = zh
    const above = state.position === 'above'
    if (INSIDE_TAGS.has(el.tagName)) {
      if (above) {
        el.insertBefore(div, el.firstChild)
      } else {
        el.appendChild(div)
      }
    } else {
      el.insertAdjacentElement(above ? 'beforebegin' : 'afterend', div)
    }
    rendered.set(el, { div, text })
  }

  function scanPage(session) {
    if (session !== state.session || !state.io) return
    pruneStale()
    for (const el of collectBlocks(document.body)) {
      el.setAttribute(DONE_ATTR, '1')
      state.io.observe(el)
    }
  }

  function start(session) {
    // 上一輪 stop() 已經把譯文節點全部移除，這裡只要清掉對應表
    rendered.clear()
    // 決策: 只翻進入視窗附近（上下 300px）的段落，長頁面不會一次全部打 API
    state.io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          const el = entry.target
          state.io.unobserve(el)
          // 決策: 可見性在進入視窗時才檢查，checkVisibility 會計算樣式，整頁掃描時做太貴
          // 注意: display:none 本來就不會觸發 intersect，這裡擋的是 visibility:hidden / opacity:0
          // 資安: checkVisibility 抓不到 font-size:0、height:0 這類「看起來不存在」的文字，另外用實際尺寸擋
          const box = entry.boundingClientRect
          if (box.width < MIN_VISIBLE_PX || box.height < MIN_VISIBLE_PX || !el.checkVisibility(VISIBILITY_OPTIONS)) {
            el.removeAttribute(DONE_ATTR)
            continue
          }
          const text = normalize(ownText(el))
          enqueue(async () => {
            const zh = await translate(text)
            if (session !== state.session || !el.isConnected) return
            // 翻譯期間原文被改寫（字幕換句）：丟掉這份舊譯文，清標記讓下一次掃描用新文字重翻
            if (normalize(ownText(el)) !== text) {
              el.removeAttribute(DONE_ATTR)
              schedule(() => scanPage(session), THROTTLE_MS)
              return
            }
            if (zh) {
              renderBlock(el, zh, text)
            } else {
              // 失敗時清掉標記，讓之後的掃描有機會重新觀察
              el.removeAttribute(DONE_ATTR)
            }
          })
        }
      },
      { rootMargin: '300px' }
    )

    scanPage(session)

    // 注意: SPA 或無限捲動會動態加入段落，需要持續掃描
    state.mo = new MutationObserver(() => schedule(() => scanPage(session), THROTTLE_MS))
    // 注意: 也要聽屬性。Google「全部」模式的 AI 摘要折疊時包在 aria-hidden 裡，按「顯示更多」
    //       只是拿掉 aria-hidden、改 style/class 做展開動畫，幾乎沒有 childList 變化，只聽 childList 會永遠不重掃
    // 注意: style/class 是為了動畫中 opacity 還是 0、可見性檢查失敗的段落，動畫結束後還能再檢查一次；
    //       schedule 是節流，持續動畫的頁面最多每 THROTTLE_MS 掃一次
    state.mo.observe(document.body, {
      childList: true,
      subtree: true,
      // 注意: 有些播放器直接改字幕文字節點的內容（不換元素），要聽 characterData 才知道原文變了
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-hidden', 'hidden', 'inert', 'style', 'class']
    })
  }

  BT.page = { start }
})()
