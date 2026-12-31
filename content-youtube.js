// YouTube 即時雙語字幕模式
// 決策: 讀取播放器已渲染的英文字幕 DOM，不自行抓 timedtext
// 原因: 不需解析字幕檔，且與播放器時間軸自動同步
// 缺點: 依賴 YouTube DOM 結構（.caption-visual-line / .ytp-caption-segment），改版時需調整
//
// 決策: 隱藏原生字幕，改畫自己的雙語框（英文在上、中文固定貼底）
// 原因: 舊做法把中文塞進 YouTube 字幕框，自動字幕逐字更新時整框重排，中文會被下一行英文推走
//
// 決策: 自動字幕「逐字長出來」時不馬上翻，等停頓或換行才翻
// 原因: 每冒一個字就送一次翻譯，請求量暴增，實測會被 Google 限流（302 到 /sorry）
(() => {
  const BT = window.BT
  // 注意: manifest 靜態注入後，按 Alt+A 會再注入一次，已載入就不重複定義
  if (BT.youtube) return
  const { state, normalize, translate, isChinese, schedule } = BT

  // 注意: 測試頁與舊版 DOM 的 #movie_player 沒有 html5-video-player class，兩個都要列
  const PLAYERS_SELECTOR = '#movie_player, .html5-video-player'
  const LINE_SELECTOR = '.ytp-caption-window-container .caption-visual-line'
  const SEGMENT_SELECTOR = '.ytp-caption-window-container .ytp-caption-segment'
  const HIDE_NATIVE_CLASS = 'bt-yt-hide-native'
  // 英文要跟上語音，節流比網頁模式（500ms）短很多
  // 決策: 2027-01 依使用者回饋調快（150 / 700 / 2500 → 50 / 350 / 1200），中文落後太多看不下去；
  //       代價是自動字幕逐字長出來時送出次數變多（Claude 會多花一點，仍受每日上限保護）
  const SYNC_THROTTLE_MS = 50
  // 逐字增加時，停頓這麼久才翻
  const STABLE_MS = 350
  // 講者一直不停時，最多等這麼久就先翻一次，避免中文一直落後
  const MAX_WAIT_MS = 1200

  let box = null
  let enEl = null
  let zhEl = null
  let stableTimer = null

  // 原生字幕字級讀不到時，退回用播放器寬度估算
  const FALLBACK_BASE_RATIO = 0.026
  const MIN_BASE_PX = 12

  /**
   * 雙語框的基準字級
   *
   * 決策: 直接讀 YouTube 原生字幕的字級，而不是自己用播放器寬度算
   * 原因: 原生字幕的字級已經反映播放器大小，以及使用者在 YouTube 裡的字幕設定（設定 → 字幕 → 選項 → 字型大小、
   *       快捷鍵 + / -）。自己算的話，這些 YouTube 原本的調整方式全部失效
   * 注意: 原生字幕只是 opacity: 0，仍然有排版，所以讀得到字級
   */
  /**
   * 找出目前在播的播放器
   *
   * 決策: 以「有字幕、看得到」的播放器為準，不寫死 #movie_player
   * 原因: Shorts 用的是 #shorts-player；#movie_player 還留在頁面上但是 0×0，
   *       字幕框掛在它上面就完全看不到
   */
  function activePlayer() {
    const players = [...document.querySelectorAll(PLAYERS_SELECTOR)].filter((p) => p.clientWidth > 0)
    return players.find((p) => p.querySelector(SEGMENT_SELECTOR)) || players[0] || null
  }

  function baseFontPx(player, seg) {
    const native = seg ? parseFloat(getComputedStyle(seg).fontSize) : NaN
    if (Number.isFinite(native) && native >= MIN_BASE_PX) return native
    return Math.max(14, player.clientWidth * FALLBACK_BASE_RATIO)
  }

  function ensureBox(player, seg) {
    if (!box) {
      box = document.createElement('div')
      box.className = 'bt-yt-box'
      enEl = document.createElement('div')
      enEl.className = 'bt-yt-en'
      zhEl = document.createElement('div')
      zhEl.className = 'bt-yt-zh'
      box.append(enEl, zhEl)
    }
    // YouTube 換影片時可能重建播放器，Shorts 與一般影片也是不同播放器，每次都確認掛載位置
    if (box.parentElement !== player) {
      box.parentElement?.classList.remove(HIDE_NATIVE_CLASS)
      player.appendChild(box)
    }
    player.classList.add(HIDE_NATIVE_CLASS)
    // 注意: 值沒變就不要寫，寫入 style 會觸發我們自己的 MutationObserver，變成每次節流週期都空轉一次
    const base = `${Math.round(baseFontPx(player, seg) * 10) / 10}px`
    if (box.style.getPropertyValue('--bt-yt-base') !== base) box.style.setProperty('--bt-yt-base', base)
  }

  function readLines(player) {
    const lines = [...player.querySelectorAll(LINE_SELECTOR)]
      .map((l) => normalize(l.textContent))
      .filter(Boolean)
    if (lines.length > 0) return lines
    // 沒有 caption-visual-line 的舊版 DOM：整段當成一行
    const text = normalize([...player.querySelectorAll(SEGMENT_SELECTOR)].map((s) => s.textContent).join(' '))
    return text ? [text] : []
  }

  function stop() {
    clearTimeout(stableTimer)
    stableTimer = null
    box?.remove()
    box = null
    enEl = null
    zhEl = null
    document.querySelectorAll(`.${HIDE_NATIVE_CLASS}`).forEach((p) => p.classList.remove(HIDE_NATIVE_CLASS))
  }

  function start(session) {
    let lastSeen = ''
    let requestedText = ''
    let lastRequestAt = 0
    // 每次請求遞增的編號；shownSeq 是畫面上中文對應的請求
    let latestSeq = 0
    let shownSeq = 0
    // 決策: YouTube 同一時間只送一個翻譯請求，翻譯途中出現的新句子只保留最新一句（pending）
    // 原因: 字幕換句比翻譯快時，中間的句子翻了也來不及看，只會拖慢最新那句；用 Claude 時還白花錢。
    //       共用佇列做不到這點：Google 併發 4、Claude 併發 16，每句一出現就送出，根本不會排隊
    let inFlight = false
    let pending = null

    const pump = async () => {
      if (inFlight || !pending || session !== state.session) return
      const { seq, text } = pending
      pending = null
      inFlight = true
      try {
        const zh = await translate(text)
        // 決策: 只要比畫面上的中文新就顯示，不要求一定是最新一句
        // 踩坑: 原本只接受「最新一句」的譯文；翻譯比字幕換句慢時（Claude 要幾秒），
        //       每個譯文回來時字幕都換了，結果全部被丟掉，中文幾乎不更新
        if (session === state.session && zh && zhEl && seq > shownSeq) {
          shownSeq = seq
          zhEl.textContent = zh
        }
      } finally {
        // translate() 失敗會回傳 null 不會拋錯；finally 只是確保下一句一定會接著送
        inFlight = false
        pump()
      }
    }

    const request = (text) => {
      clearTimeout(stableTimer)
      stableTimer = null
      if (text === requestedText) return
      requestedText = text
      // 中文字幕：原文已經看得懂，清掉中文行；shownSeq 往前推，翻譯中的上一句回來也不會蓋上去
      if (isChinese(text)) {
        pending = null
        shownSeq = ++latestSeq
        if (zhEl) zhEl.textContent = ''
        return
      }
      lastRequestAt = Date.now()
      pending = { seq: ++latestSeq, text }
      pump()
    }

    const sync = () => {
      const player = activePlayer()
      const lines = player ? readLines(player) : []

      if (!player || lines.length === 0) {
        if (box) box.hidden = true
        if (zhEl) zhEl.textContent = ''
        lastSeen = ''
        requestedText = ''
        return
      }

      ensureBox(player, player.querySelector(SEGMENT_SELECTOR))
      box.hidden = false
      // 英文直接鏡像 YouTube 的行，不經翻譯，所以沒有延遲
      // 注意: 文字一樣就不要重設，重設 textContent 會觸發 childList 變動，同樣會造成空轉
      const enText = lines.join('\n')
      if (enEl.textContent !== enText) enEl.textContent = enText

      const text = lines.join(' ')
      if (text === lastSeen) return
      // 新文字以舊文字開頭 = 自動字幕逐字長出來；否則是換了一句（或捲掉一行）
      const growing = lastSeen !== '' && text.startsWith(lastSeen)
      lastSeen = text

      if (!growing || Date.now() - lastRequestAt >= MAX_WAIT_MS) {
        request(text)
        return
      }
      clearTimeout(stableTimer)
      stableTimer = setTimeout(() => request(lastSeen), STABLE_MS)
    }

    state.mo = new MutationObserver(() => schedule(sync, SYNC_THROTTLE_MS))
    // 注意: 也監看 style 屬性：YouTube 用 + / - 調字幕大小時，只改原生字幕的 inline style，不一定重建節點
    state.mo.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['style']
    })
    sync()
  }

  BT.youtube = { start, stop }
})()
