// 網頁雙語對照模式
// 決策: 每個區塊只翻「自己的文字」（不含區塊子孫），li > p 這類父子元素不會重複翻譯
// 注意: 不在 youtube.com 啟用，由 content-index.js 分流
(() => {
  const BT = window.BT
  // 注意: 每次點擊都會重新注入，已載入就不重複定義
  if (BT.page) return
  const { DONE_ATTR, MAX_TEXT_CHARS, THROTTLE_MS, state, normalize, looksEnglish, enqueue, translate, schedule } = BT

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
   *       chip 自己的文字通常不到 3 個字，會被 looksEnglish 擋掉，不會冒出一個獨立譯文塊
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
      return text.length <= MAX_TEXT_CHARS && looksEnglish(text)
    })
  }

  // 決策: above/below 只影響插入位置；INSIDE_TAGS 不論哪種都放在元素內部
  function renderBlock(el, zh) {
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
  }

  function scanPage(session) {
    if (session !== state.session || !state.io) return
    for (const el of collectBlocks(document.body)) {
      el.setAttribute(DONE_ATTR, '1')
      state.io.observe(el)
    }
  }

  function start(session) {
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
            if (zh) {
              renderBlock(el, zh)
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
      attributes: true,
      attributeFilter: ['aria-hidden', 'hidden', 'inert', 'style', 'class']
    })
  }

  BT.page = { start }
})()
