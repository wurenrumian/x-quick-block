/*
 * Refined X — 多栏瀑布流 + 右侧弹出详情预览 + 悬浮搜索布局模块
 *
 * 两个完全正交的能力，可自由组合：
 *   1. 时间线列数（columns: 1 | 2 | 3）
 *      - 1：单栏原版时间线
 *      - 2 / 3：双列 / 三列瀑布流（窄屏自动平滑降列 3→2→1，帖子详情页自动单栏）；
 *               把滚动补偿挂在 ul.xqb-masonry-list 的 scroll-driven translate 动画上（2 列 0.5x /
 *               3 列 0.667x）：滚动时 WAAPI play() 让合成器线程跟随滚动，停止后 pause() 恢复
 *               Windows ClearType（CSS 默认 paused）；不动 X 虚拟列表 transform，配合视口
 *               双向锚点与同帧同步重排，零抖动零重叠。
 *   2. 右侧弹出详情预览（preview: true | false, previewWidth: px）
 *      - 按需弹出：未点帖子时零占位（单栏保留 X 原侧栏，多栏满屏看流）；
 *      - 点击任意帖子从右侧滑出同源 iframe 详情/评论抽屉（不丢左侧滚动位置，Ctrl/⌘ 点击走原方式）；
 *      - 左边缘可拖拽自由调整宽度（记忆到 chrome.storage.local，双击恢复默认），Esc / × 关闭。
 *   3. 悬浮搜索（Spotlight）
 *      - 多列模式或右侧预览展开时，按 `/`（含右侧 iframe 内转发）或点击搜索入口，
 *        直接将 X 原生 SearchBox_Search_Input 提升为顶部居中悬浮栏（保留完整原生联想下拉）。
 */
(() => {
  'use strict';

  const XBLK = (globalThis.XBLK = globalThis.XBLK || {});

  const PANE_FRAME_NAME = '__xqb_split_pane__';
  const PANE_MSG_TAG = '__xqb_pane_nav';
  const PANE_SEARCH_TAG = '__xqb_pane_search';
  const PANE_CLOSE_TAG = '__xqb_pane_close';

  const STATUS_PATH_RE = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)(?:\/)?$/;
  /* 个人主页（/handle 及其选项卡）：多列 CSS 会把 main 撑到 1100px+，主页头部会变得超宽，
     所以只关多列，保留右侧预览。排除保留根路径（/home、/notifications 等）避免误伤。 */
  const PROFILE_PATH_RE = /^\/([A-Za-z0-9_]{1,15})(?:\/(with_replies|highlights|media|likes|articles))?\/?$/i;
  const RESERVED_ROOT = new Set([
    'home', 'explore', 'notifications', 'bookmarks', 'messages', 'jobs', 'premium',
    'communities', 'search', 'lists', 'compose', 'settings', 'login', 'signup',
    'logout', 'i', 'intent', 'intents', 'share', 'oauth', 'account', 'sessions',
    'tos', 'privacy', 'rules', 'download', 'about', 'grok', 'spaces', 'chat',
    'connect_people', 'who_to_follow', 'accessibility', 'tips', 'verified', 'xai'
  ]);
  const NON_DETAIL_SUBPATH_RE = /^\/[A-Za-z0-9_]{1,15}\/status\/\d+\/(photo|video|analytics|quotes|retweets|likes|hidden)\b/i;
  const EXCLUDED_PATH_RE = /^\/(messages|settings|compose|login|signup|i\/(grok|flow|chat|keyboard_shortcuts))(\/|$)/i;
  const STATUS_PAGE_RE = /^\/[A-Za-z0-9_]{1,15}\/status\/\d+(\/|$)/i;
  const QUOTE_FRAME = '[data-slot="embedded-tweet-frame"]';
  const CARD_GAP = 12;
  const MIN_PREVIEW_W = 360;
  const MAX_PREVIEW_W = 1400;

  let previewMinWidth = 760;
  let cols2MinWidth = 1040;
  let cols3MinWidth = 1360;

  let config = { columns: 1, preview: false, previewWidth: 0, hideSidebar: false };
  let activeColumns = 1;
  let previewActive = false;
  let previewOpen = false;
  let currentSplitUrl = '';
  let currentSplitHandle = '';

  /* ---------------- 规范化（向下兼容 1.6.0 的 mode 字段） ---------------- */

  function clampPreviewWidth(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.round(Math.max(MIN_PREVIEW_W, Math.min(MAX_PREVIEW_W, n)));
  }

  function normalize(raw) {
    if (typeof raw === 'string') {
      if (raw === 'split') return { columns: 1, preview: true, previewWidth: 0, hideSidebar: false };
      if (raw === 'masonry') return { columns: 2, preview: false, previewWidth: 0, hideSidebar: false };
      return { columns: 1, preview: false, previewWidth: 0, hideSidebar: false };
    }
    if (!raw || typeof raw !== 'object') {
      return { columns: 1, preview: false, previewWidth: 0, hideSidebar: false };
    }

    const hasNewFields = 'columns' in raw || 'preview' in raw;
    if (!hasNewFields && typeof raw.mode === 'string') {
      const legacy = normalize(raw.mode);
      return {
        ...legacy,
        previewWidth: clampPreviewWidth(raw.previewWidth),
        hideSidebar: Boolean(raw.hideSidebar)
      };
    }

    const rawCols = Number(raw.columns);
    const columns = rawCols === 3 ? 3 : rawCols === 2 ? 2 : 1;
    const preview = Boolean(raw.preview);
    const previewWidth = clampPreviewWidth(raw.previewWidth);
    const hideSidebar = Boolean(raw.hideSidebar);
    return { columns, preview, previewWidth, hideSidebar };
  }

  function isEditableTarget(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (el.isContentEditable) return true;
    return Boolean(el.closest && el.closest('[contenteditable="true"], [role="textbox"]'));
  }

  /* ---------------- iframe 详情栏自身环境 ---------------- */

  function isPaneFrame() {
    try {
      return window.self !== window.top && window.name === PANE_FRAME_NAME;
    } catch (_) {
      return false;
    }
  }

  function initPaneFrame() {
    document.documentElement.dataset.xqbPane = '1';
    let lastSent = '';
    const notifyParent = () => {
      const url = location.href;
      if (url === lastSent) return;
      lastSent = url;
      try {
        window.parent.postMessage(
          { [PANE_MSG_TAG]: true, url, title: document.title || '' },
          location.origin
        );
      } catch (_) {
        /* ignore */
      }
    };
    notifyParent();
    window.addEventListener('popstate', notifyParent);
    setInterval(notifyParent, 500);
    document.addEventListener(
      'keydown',
      (ev) => {
        if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
        if (isEditableTarget(ev.target)) return;
        if (ev.key === '/') {
          ev.preventDefault();
          ev.stopPropagation();
          try {
            window.parent.postMessage({ [PANE_SEARCH_TAG]: true }, location.origin);
          } catch (_) {
            /* ignore */
          }
          return;
        }
        if (ev.key === 'Escape') {
          try {
            window.parent.postMessage({ [PANE_CLOSE_TAG]: true }, location.origin);
          } catch (_) {
            /* ignore */
          }
        }
      },
      true
    );
  }

  const IN_PANE = isPaneFrame();
  if (IN_PANE) {
    initPaneFrame();
  }

  /* ---------------- 路径与视口判断 ---------------- */

  function effectiveViewportWidth() {
    return window.innerWidth || document.documentElement.clientWidth || 0;
  }

  function sidebarHideActive() {
    if (IN_PANE || !config.hideSidebar) return false;
    const path = location.pathname || '/';
    return !EXCLUDED_PATH_RE.test(path);
  }

  function isProfilePath(path) {
    const m = PROFILE_PATH_RE.exec(path);
    if (!m) return false;
    if (!m[2] && RESERVED_ROOT.has(m[1].toLowerCase())) return false;
    return true;
  }

  function resolveLayoutState(cfg) {
    if (IN_PANE) return { columns: 1, preview: false };
    const path = location.pathname || '/';
    if (EXCLUDED_PATH_RE.test(path) || STATUS_PAGE_RE.test(path)) {
      return { columns: 1, preview: false };
    }
    const vw = effectiveViewportWidth();
    let cols = 1;
    if (!isProfilePath(path)) {
      if (cfg.columns === 3) {
        cols = vw >= cols3MinWidth ? 3 : vw >= cols2MinWidth ? 2 : 1;
      } else if (cfg.columns === 2) {
        cols = vw >= cols2MinWidth ? 2 : 1;
      }
    }
    const preview = Boolean(cfg.preview && vw >= previewMinWidth);
    return { columns: cols, preview };
  }

  function persistPreviewWidth(w) {
    config.previewWidth = clampPreviewWidth(w);
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
      chrome.storage.local.get(['xqb.settings']).then((bag) => {
        const cur = bag && bag['xqb.settings'] && typeof bag['xqb.settings'] === 'object'
          ? bag['xqb.settings']
          : {};
        const nextLayout = { ...normalize(cur.layout), previewWidth: config.previewWidth };
        chrome.storage.local.set({ 'xqb.settings': { ...cur, layout: nextLayout } });
      });
    } catch (_) {
      /* ignore */
    }
  }

  /* ---------------- 右侧弹出详情预览（Overlay Drawer + 可拖拽调宽） ---------------- */

  function normalizePaneUrl(raw) {
    if (!raw) return '';
    try {
      return new URL(String(raw), location.origin).href;
    } catch (_) {
      return '';
    }
  }

  function panePageKey(url) {
    try {
      const u = new URL(url, location.origin);
      return u.origin + u.pathname.replace(/\/+$/, '');
    } catch (_) {
      return String(url || '');
    }
  }

  function samePanePage(a, b) {
    return Boolean(a && b) && panePageKey(a) === panePageKey(b);
  }

  let splitPane = null;
  let previewBackdrop = null;
  let splitFrame = null;
  let splitTitleEl = null;
  let splitOpenLink = null;
  let splitLoadingEl = null;
  let splitBackBtn = null;
  let splitFwdBtn = null;
  let splitSelectedCard = null;
  let previewListenersBound = false;
  let isResizing = false;
  let suppressClickUntil = 0;
  /* 抽屉内部导航栈：不依赖 iframe 的 history（它与顶层标签页共享 joint session history，
     直接 history.back() 会把整个标签页退到上一页）。返回栈空时由返回按钮直接关闭抽屉。 */
  let paneHistory = [];
  let paneHistoryIndex = -1;
  let pendingPaneUrl = '';
  let pendingPaneReplace = false;

  const ICON_BACK_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M19 12H5"/><path d="m11 18-6-6 6-6"/></svg>';

  const ICON_FWD_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg>';

  const SEARCH_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>';

  const ICON_OPEN_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M7 17 17 7"/><path d="M9 7h8v8"/></svg>';

  const ICON_CLOSE_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6 6l12 12"/><path d="M18 6 6 18"/></svg>';

  function computePreviewWidth() {
    const vw = effectiveViewportWidth();
    const maxW = Math.max(MIN_PREVIEW_W, Math.round(vw * 0.84));
    if (config.previewWidth > 0) {
      return Math.max(MIN_PREVIEW_W, Math.min(config.previewWidth, maxW));
    }
    /* 自动宽度：单栏右侧留白够宽（>=500px）时齐平 main 右边，否则统一优雅抽屉宽度 */
    if (activeColumns === 1) {
      const main = document.querySelector('main');
      if (main) {
        const rightSpace = Math.round(vw - main.getBoundingClientRect().right);
        if (rightSpace >= 500 && rightSpace <= maxW) {
          return rightSpace;
        }
      }
      return Math.max(MIN_PREVIEW_W, Math.min(640, Math.round(vw * 0.52), maxW));
    }
    return Math.max(480, Math.min(660, Math.round(vw * 0.46), maxW));
  }

  function syncSplitGeometry() {
    if (!previewOpen || !splitPane || !splitPane.isConnected) return;
    if (!isResizing) {
      splitPane.style.width = computePreviewWidth() + 'px';
    }
    /* 精确对齐左侧时间线顶栏高度，单栏展开时左右底边成一条直线 */
    const main = document.querySelector('main');
    const mainHdr = main && main.querySelector('header.x-page-header-surface, header');
    if (mainHdr) {
      const hdrH = mainHdr.getBoundingClientRect().height;
      if (hdrH >= 36 && hdrH <= 96) {
        splitPane.style.setProperty('--xqb-split-bar-h', hdrH.toFixed(2) + 'px');
      }
    }
  }

  function attachResizer(resizer, pane) {
    let pointerId = null;

    resizer.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      isResizing = true;
      pointerId = ev.pointerId;
      pane.classList.add('xqb-split-pane--resizing');
      document.documentElement.classList.add('xqb-resizing');
      if (typeof resizer.setPointerCapture === 'function') {
        try {
          resizer.setPointerCapture(pointerId);
        } catch (_) {}
      }
    });

    resizer.addEventListener('pointermove', (ev) => {
      if (!isResizing) return;
      const vw = effectiveViewportWidth();
      const maxW = Math.max(MIN_PREVIEW_W, Math.round(vw * 0.84));
      const nextW = Math.round(Math.max(MIN_PREVIEW_W, Math.min(maxW, vw - ev.clientX)));
      pane.style.width = nextW + 'px';
      config.previewWidth = nextW;
    });

    const finishDrag = (ev) => {
      if (!isResizing) return;
      isResizing = false;
      suppressClickUntil = Date.now() + 60;
      pane.classList.remove('xqb-split-pane--resizing');
      document.documentElement.classList.remove('xqb-resizing');
      if (pointerId !== null && typeof resizer.releasePointerCapture === 'function') {
        try {
          resizer.releasePointerCapture(pointerId);
        } catch (_) {}
      }
      pointerId = null;
      const finalW = Math.round(pane.getBoundingClientRect().width);
      if (finalW >= MIN_PREVIEW_W) {
        persistPreviewWidth(finalW);
      }
    };

    resizer.addEventListener('pointerup', finishDrag);
    resizer.addEventListener('pointercancel', finishDrag);

    resizer.addEventListener('dblclick', (ev) => {
      ev.preventDefault();
      persistPreviewWidth(0);
      syncSplitGeometry();
    });
  }

  function ensureSplitPane() {
    const host = document.body || document.documentElement;
    if (!previewBackdrop || !previewBackdrop.isConnected) {
      previewBackdrop = document.createElement('div');
      previewBackdrop.className = 'xqb-preview-backdrop';
      previewBackdrop.setAttribute('aria-hidden', 'true');
      previewBackdrop.addEventListener('click', (ev) => {
        if (isResizing || Date.now() < suppressClickUntil) return;
        ev.preventDefault();
        ev.stopPropagation();
        closePreview();
      });
      host.appendChild(previewBackdrop);
    }

    if (splitPane && splitPane.isConnected) return splitPane;
    const pane = document.createElement('aside');
    pane.className = 'xqb-split-pane';
    pane.setAttribute('aria-label', 'Refined X 帖子详情预览');

    const resizer = document.createElement('div');
    resizer.className = 'xqb-split-resizer';
    resizer.setAttribute('role', 'separator');
    resizer.setAttribute('aria-orientation', 'vertical');
    resizer.setAttribute('aria-label', '拖动调整详情预览宽度');
    resizer.title = '拖动调整宽度（双击恢复默认）';
    attachResizer(resizer, pane);

    const bar = document.createElement('div');
    bar.className = 'xqb-split-bar';

    const navGroup = document.createElement('div');
    navGroup.className = 'xqb-split-nav';

    const backBtn = document.createElement('button');
    backBtn.type = 'button';
    backBtn.className = 'xqb-split-icon-btn';
    backBtn.title = '关闭预览';
    backBtn.setAttribute('aria-label', '关闭预览');
    backBtn.innerHTML = ICON_BACK_SVG;
    backBtn.addEventListener('click', () => {
      if (paneHistoryIndex > 0) {
        paneHistoryIndex -= 1;
        loadPaneUrl(paneHistory[paneHistoryIndex]);
        updatePaneNavButtons();
        return;
      }
      closePreview();
    });

    const fwdBtn = document.createElement('button');
    fwdBtn.type = 'button';
    fwdBtn.className = 'xqb-split-icon-btn';
    fwdBtn.title = '没有下一页';
    fwdBtn.setAttribute('aria-label', '没有下一页');
    fwdBtn.disabled = true;
    fwdBtn.innerHTML = ICON_FWD_SVG;
    fwdBtn.addEventListener('click', () => {
      if (paneHistoryIndex >= 0 && paneHistoryIndex < paneHistory.length - 1) {
        paneHistoryIndex += 1;
        loadPaneUrl(paneHistory[paneHistoryIndex]);
        updatePaneNavButtons();
      }
    });

    navGroup.appendChild(backBtn);
    navGroup.appendChild(fwdBtn);

    const title = document.createElement('div');
    title.className = 'xqb-split-title';
    title.textContent = '帖子详情';

    const actions = document.createElement('div');
    actions.className = 'xqb-split-actions';

    const searchBtn = document.createElement('button');
    searchBtn.type = 'button';
    searchBtn.className = 'xqb-split-icon-btn xqb-split-search-btn';
    searchBtn.title = '搜索 (/)';
    searchBtn.setAttribute('aria-label', '搜索');
    searchBtn.innerHTML = SEARCH_SVG;
    searchBtn.addEventListener('click', () => openSearch(false));

    const openLink = document.createElement('a');
    openLink.className = 'xqb-split-icon-btn xqb-split-open';
    openLink.target = '_blank';
    openLink.rel = 'noopener noreferrer';
    openLink.title = '在新标签页打开';
    openLink.setAttribute('aria-label', '在新标签页打开');
    openLink.innerHTML = ICON_OPEN_SVG;
    openLink.hidden = true;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'xqb-split-icon-btn';
    closeBtn.title = '关闭预览 (Esc)';
    closeBtn.setAttribute('aria-label', '关闭预览');
    closeBtn.innerHTML = ICON_CLOSE_SVG;
    closeBtn.addEventListener('click', () => closePreview());

    actions.appendChild(searchBtn);
    actions.appendChild(openLink);
    actions.appendChild(closeBtn);

    bar.appendChild(navGroup);
    bar.appendChild(title);
    bar.appendChild(actions);

    const loading = document.createElement('div');
    loading.className = 'xqb-split-loading';
    loading.hidden = true;

    const body = document.createElement('div');
    body.className = 'xqb-split-body';

    pane.appendChild(resizer);
    pane.appendChild(bar);
    pane.appendChild(loading);
    pane.appendChild(body);

    host.appendChild(pane);

    splitPane = pane;
    splitTitleEl = title;
    splitOpenLink = openLink;
    splitLoadingEl = loading;
    splitBackBtn = backBtn;
    splitFwdBtn = fwdBtn;
    updatePaneNavButtons();
    return pane;
  }

  function updatePaneNavButtons() {
    if (splitFwdBtn) {
      const canFwd = paneHistoryIndex >= 0 && paneHistoryIndex < paneHistory.length - 1;
      splitFwdBtn.disabled = !canFwd;
      splitFwdBtn.title = canFwd ? '前进' : '没有下一页';
      splitFwdBtn.setAttribute('aria-label', splitFwdBtn.title);
    }
    if (splitBackBtn) {
      const canBack = paneHistoryIndex > 0;
      splitBackBtn.title = canBack ? '返回上一页' : '关闭预览';
      splitBackBtn.setAttribute('aria-label', splitBackBtn.title);
    }
  }

  function recordPaneVisit(rawUrl) {
    const url = normalizePaneUrl(rawUrl);
    if (!url) return;
    const cur = paneHistoryIndex >= 0 ? paneHistory[paneHistoryIndex] : '';
    if (!cur || !samePanePage(cur, url)) {
      paneHistory = paneHistory.slice(0, paneHistoryIndex + 1);
      paneHistory.push(url);
      paneHistoryIndex = paneHistory.length - 1;
    } else if (cur !== url) {
      paneHistory[paneHistoryIndex] = url;
    }
    updatePaneNavButtons();
  }

  function applyPaneUrlMeta(url, title) {
    currentSplitUrl = url;
    if (splitOpenLink) {
      splitOpenLink.href = url;
      splitOpenLink.hidden = false;
    }
    try {
      const parsed = new URL(url, location.origin);
      const m = STATUS_PATH_RE.exec(parsed.pathname);
      currentSplitHandle = m ? m[1] : '';
      if (splitTitleEl) {
        splitTitleEl.textContent = m
          ? '@' + m[1] + ' 的帖子'
          : (title || (m ? '' : '帖子详情')).replace(/\s*\/\s*X$/, '');
      }
    } catch (_) {
      if (splitTitleEl && title) splitTitleEl.textContent = title;
    }
  }

  /* 返回 / 前进统一用 location.replace 载入栈里的 URL，避免触碰 iframe 的联合历史 */
  function loadPaneUrl(rawUrl) {
    const url = normalizePaneUrl(rawUrl);
    if (!url || !splitFrame) return;
    pendingPaneUrl = url;
    pendingPaneReplace = false;
    applyPaneUrlMeta(url, '');
    if (splitLoadingEl) splitLoadingEl.hidden = false;
    try {
      splitFrame.contentWindow.location.replace(url);
    } catch (_) {
      splitFrame.src = url;
    }
  }

  function closePreview() {
    previewOpen = false;
    currentSplitUrl = '';
    currentSplitHandle = '';
    paneHistory = [];
    paneHistoryIndex = -1;
    pendingPaneUrl = '';
    pendingPaneReplace = false;
    document.documentElement.removeAttribute('data-xqb-preview-open');
    document.documentElement.style.removeProperty('--xqb-page-sbw');
    document.documentElement.classList.remove('xqb-resizing');
    isResizing = false;

    if (splitSelectedCard && splitSelectedCard.isConnected) {
      splitSelectedCard.classList.remove('xqb-split-selected');
    }
    splitSelectedCard = null;

    if (splitFrame) {
      splitFrame.remove();
      splitFrame = null;
    }
    if (splitPane) {
      splitPane.remove();
      splitPane = null;
    }
    if (previewBackdrop) {
      previewBackdrop.remove();
      previewBackdrop = null;
    }
    splitTitleEl = null;
    splitOpenLink = null;
    splitLoadingEl = null;
    splitBackBtn = null;
    splitFwdBtn = null;

    syncSearchUi();
  }

  function openInSplit(url, card) {
    if (!previewActive || !url) return;
    const targetUrl = normalizePaneUrl(url) || String(url);
    const wasOpen = previewOpen;
    ensureSplitPane();
    if (!wasOpen) {
      const sbw = Math.max(0, Math.round(window.innerWidth - document.documentElement.clientWidth));
      document.documentElement.style.setProperty('--xqb-page-sbw', sbw + 'px');
    }
    previewOpen = true;
    document.documentElement.dataset.xqbPreviewOpen = '1';
    syncSplitGeometry();

    if (splitSelectedCard && splitSelectedCard !== card) {
      splitSelectedCard.classList.remove('xqb-split-selected');
    }
    if (card && card.isConnected) {
      card.classList.add('xqb-split-selected');
      splitSelectedCard = card;
    }

    if (!wasOpen || paneHistoryIndex < 0) {
      paneHistory = [];
      paneHistoryIndex = -1;
    }
    recordPaneVisit(targetUrl);

    currentSplitUrl = targetUrl;
    try {
      const parsed = new URL(targetUrl, location.origin);
      const m = STATUS_PATH_RE.exec(parsed.pathname);
      currentSplitHandle = m ? m[1] : '';
    } catch (_) {
      currentSplitHandle = '';
    }

    if (splitTitleEl) {
      splitTitleEl.textContent = currentSplitHandle ? '@' + currentSplitHandle + ' 的帖子' : '帖子详情';
    }
    if (splitOpenLink) {
      splitOpenLink.href = targetUrl;
      splitOpenLink.hidden = false;
    }
    if (splitLoadingEl) splitLoadingEl.hidden = false;

    const body = splitPane.querySelector('.xqb-split-body');
    if (!splitFrame || !splitFrame.isConnected) {
      splitFrame = document.createElement('iframe');
      splitFrame.className = 'xqb-split-frame';
      splitFrame.name = PANE_FRAME_NAME;
      splitFrame.setAttribute('title', 'Refined X 帖子详情');
      splitFrame.addEventListener('load', () => {
        if (splitLoadingEl) splitLoadingEl.hidden = true;
        if (pendingPaneUrl) {
          pendingPaneUrl = '';
          pendingPaneReplace = true;
        }
      });
      body.appendChild(splitFrame);
    }

    if (splitFrame.src !== targetUrl) {
      pendingPaneUrl = targetUrl;
      pendingPaneReplace = false;
      splitFrame.src = targetUrl;
    } else if (splitLoadingEl) {
      splitLoadingEl.hidden = true;
    }

    syncSearchUi();
  }

  function toSameOriginStatusUrl(rawHref) {
    if (!rawHref) return '';
    if (NON_DETAIL_SUBPATH_RE.test(rawHref)) return '';
    try {
      const u = new URL(rawHref, location.origin);
      if (u.origin !== location.origin) return '';
      if (!STATUS_PATH_RE.test(u.pathname)) return '';
      return location.origin + u.pathname;
    } catch (_) {
      return '';
    }
  }

  function resolveCardStatusUrl(card, clickTarget) {
    if (!card) return '';
    /* X 2026 引用推文外层是 <div role="link" data-slot="embedded-tweet-frame" data-href="/user/status/id">，
       里面包着一个没有 <a href> 的内层 <article>。必须优先认 data-href，不能被内层正文里的其他链接抢走。 */
    const quoted = clickTarget && clickTarget.closest ? clickTarget.closest(QUOTE_FRAME) : null;
    if (quoted) {
      const directQuote = toSameOriginStatusUrl(quoted.getAttribute('data-href') || '');
      if (directQuote) return directQuote;
      const quoteAnchor = quoted.closest('a[href]');
      if (quoteAnchor) {
        const anchorUrl = toSameOriginStatusUrl(quoteAnchor.getAttribute('href') || '');
        if (anchorUrl) return anchorUrl;
      }
      for (const node of quoted.querySelectorAll('[data-href], a[href]')) {
        const u = toSameOriginStatusUrl(node.getAttribute('data-href') || node.getAttribute('href') || '');
        if (u) return u;
      }
      return '';
    }

    let fallback = '';
    for (const a of card.querySelectorAll('a[href]')) {
      if (a.closest && a.closest(QUOTE_FRAME)) continue;
      if (a.closest('article') !== card) continue;
      const abs = toSameOriginStatusUrl(a.getAttribute('href') || '');
      if (!abs) continue;
      if (a.querySelector('time')) return abs;
      if (!fallback) fallback = abs;
    }
    if (fallback) return fallback;

    const hostLink = card.closest && card.closest('[role="link"][data-href]');
    if (hostLink) {
      const hostUrl = toSameOriginStatusUrl(hostLink.getAttribute('data-href') || '');
      if (hostUrl) return hostUrl;
    }
    return '';
  }

  function isInteractiveTarget(el, card) {
    if (!el || !el.closest) return false;
    if (el.closest('.xqb-actions, .xqb-gif-btn, .xqb-split-pane, .xqb-search-fab, .xqb-search-fallback')) return true;
    if (el.closest('button, [role="button"], input, textarea, select, video, audio, [contenteditable="true"]')) {
      return true;
    }
    const photoLink = el.closest('a[href]');
    if (photoLink && card && card.contains(photoLink)) {
      const href = photoLink.getAttribute('href') || '';
      if (NON_DETAIL_SUBPATH_RE.test(href)) return true;
      try {
        const u = new URL(href, location.origin);
        if (u.origin !== location.origin) return true;
        if (!STATUS_PATH_RE.test(u.pathname)) return true;
      } catch (_) {
        return true;
      }
    }
    if (el.tagName === 'IMG' && el.closest('[data-testid="tweetPhoto"], [data-testid="card.wrapper"]')) {
      return true;
    }
    return false;
  }

  function onSplitClick(ev) {
    if (!previewActive && !previewOpen) return;
    if (ev.button !== 0) return;
    const target = ev.target;
    if (!target || !target.closest) return;
    if (isResizing || Date.now() < suppressClickUntil) return;
    if (target.closest('.xqb-split-pane, .xqb-search-backdrop, .xqb-search-fallback, .xqb-search-fab, .xqb-toasts, form[role="search"], [role="listbox"]')) {
      return;
    }

    const sel = window.getSelection ? window.getSelection() : null;
    if (sel && String(sel).trim().length > 0) return;

    /* 优先判断是不是点中了左侧另一条可预览的帖子正文（含引用推文）：若是则直接打开/切换预览 */
    if (previewActive && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey && !ev.altKey && target.closest('main')) {
      const quoted = target.closest(QUOTE_FRAME);
      const card = target.closest('article') || (quoted && quoted.closest('article'));
      if (card && !isInteractiveTarget(target, card)) {
        const url = resolveCardStatusUrl(card, target);
        if (url) {
          ev.preventDefault();
          ev.stopPropagation();
          if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
          /* 点中引用推文时高亮外层时间线卡片，避免把引用框本身套一层边框 */
          const highlightCard = (quoted && quoted.parentElement && quoted.parentElement.closest('article')) || card;
          openInSplit(url, highlightCard);
          return;
        }
      }
    }

    /* 抽屉已打开时，点击抽屉以外的任意其他区域（空白、顶栏、导航、卡片间隙等）即关闭右侧预览 */
    if (previewOpen) {
      closePreview();
    }
  }

  function onPaneMessage(ev) {
    if (ev.origin !== location.origin || !ev.data) return;
    if (!splitFrame || ev.source !== splitFrame.contentWindow) return;
    if (ev.data[PANE_SEARCH_TAG]) {
      openSearch(false);
      return;
    }
    if (ev.data[PANE_CLOSE_TAG]) {
      closePreview();
      return;
    }
    if (!ev.data[PANE_MSG_TAG]) return;
    const url = normalizePaneUrl(String(ev.data.url || ''));
    if (!url) return;
    if (pendingPaneUrl) {
      if (!samePanePage(url, pendingPaneUrl)) return;
      pendingPaneUrl = '';
    }
    if (pendingPaneReplace && paneHistoryIndex >= 0) {
      paneHistory[paneHistoryIndex] = url;
      pendingPaneReplace = false;
      updatePaneNavButtons();
    } else {
      recordPaneVisit(url);
    }
    applyPaneUrlMeta(url, String(ev.data.title || ''));
  }

  function bindPreviewListeners() {
    if (IN_PANE || previewListenersBound) return;
    previewListenersBound = true;
    window.addEventListener('click', onSplitClick, true);
    window.addEventListener('message', onPaneMessage);
  }

  /* ---------------- 悬浮搜索（Spotlight / `/` 快捷键） ---------------- */

  let searchOpen = false;
  let searchOpenedHref = '';
  let searchFab = null;
  let searchBackdrop = null;
  let searchFallbackForm = null;
  let searchFallbackInput = null;
  let searchListenersBound = false;

  function isFloatingSearchEligible() {
    if (IN_PANE) return false;
    /* 多列、隐藏 X 原生右侧栏或单栏打开右侧预览挡住原侧栏时，接管悬浮搜索 */
    return activeColumns >= 2 || previewOpen || sidebarHideActive();
  }

  function findNativeSearchInput() {
    const main = document.querySelector('main');
    const aside = main && main.nextElementSibling && main.nextElementSibling.tagName === 'ASIDE'
      ? main.nextElementSibling
      : document.querySelector('aside');
    if (!aside) return null;
    return aside.querySelector('form[role="search"] input[data-testid="SearchBox_Search_Input"], form[role="search"] input');
  }

  function ensureSearchUi() {
    const host = document.body || document.documentElement;
    if (!searchBackdrop || !searchBackdrop.isConnected) {
      searchBackdrop = document.createElement('div');
      searchBackdrop.className = 'xqb-search-backdrop';
      searchBackdrop.hidden = true;
      searchBackdrop.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        closeSearch();
      });
      host.appendChild(searchBackdrop);
    }

    if (!searchFallbackForm || !searchFallbackForm.isConnected) {
      const form = document.createElement('form');
      form.className = 'xqb-search-fallback';
      form.setAttribute('role', 'search');
      form.hidden = true;
      form.innerHTML = SEARCH_SVG;

      const input = document.createElement('input');
      input.type = 'search';
      input.className = 'xqb-search-fallback-input';
      input.placeholder = '搜索 X（按 Enter 搜索，Esc 关闭）';
      input.setAttribute('aria-label', '搜索 X');
      input.autocomplete = 'off';

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'xqb-search-fallback-close';
      closeBtn.setAttribute('aria-label', '关闭搜索');
      closeBtn.innerHTML = ICON_CLOSE_SVG;
      closeBtn.addEventListener('click', () => closeSearch());

      form.appendChild(input);
      form.appendChild(closeBtn);
      form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        const q = (input.value || '').trim();
        closeSearch();
        if (q) {
          location.assign('/search?q=' + encodeURIComponent(q) + '&src=typed_query');
        }
      });

      host.appendChild(form);
      searchFallbackForm = form;
      searchFallbackInput = input;
    }

    if (!searchFab || !searchFab.isConnected) {
      const fab = document.createElement('button');
      fab.type = 'button';
      fab.className = 'xqb-search-fab';
      fab.title = '打开悬浮搜索 (快捷键 /)';
      fab.setAttribute('aria-label', '打开悬浮搜索');
      fab.innerHTML = SEARCH_SVG + '<span>搜索</span><kbd class="xqb-search-kbd">/</kbd>';
      fab.hidden = true;
      fab.addEventListener('click', () => openSearch(false));
      host.appendChild(fab);
      searchFab = fab;
    }
  }

  function syncSearchUi() {
    if (!isFloatingSearchEligible()) {
      closeSearch();
      if (searchFab) searchFab.hidden = true;
      return;
    }
    ensureSearchUi();
    /* 多列 / 隐藏右侧栏且未展开右侧预览时显示右上角悬浮入口；右侧预览展开时顶栏里已有搜索按钮，避免重叠 */
    if (searchFab) {
      searchFab.hidden = !((activeColumns >= 2 || sidebarHideActive()) && !previewOpen);
    }
    if (searchOpen && searchOpenedHref && location.href !== searchOpenedHref) {
      closeSearch();
    }
  }

  function openSearch(fromNativeFocus) {
    if (!isFloatingSearchEligible()) return false;
    ensureSearchUi();
    searchOpen = true;
    searchOpenedHref = location.href;
    document.documentElement.dataset.xqbSearchOpen = '1';
    if (searchBackdrop) searchBackdrop.hidden = false;

    const nativeInput = findNativeSearchInput();
    if (nativeInput) {
      if (searchFallbackForm) searchFallbackForm.hidden = true;
      if (!fromNativeFocus) {
        try {
          nativeInput.focus({ preventScroll: true });
          if (typeof nativeInput.select === 'function' && nativeInput.value) nativeInput.select();
        } catch (_) {
          /* ignore */
        }
      }
      return true;
    }

    if (searchFallbackForm && searchFallbackInput) {
      searchFallbackForm.hidden = false;
      searchFallbackInput.focus({ preventScroll: true });
      if (searchFallbackInput.value) searchFallbackInput.select();
    }
    return true;
  }

  function closeSearch() {
    if (!searchOpen && !document.documentElement.hasAttribute('data-xqb-search-open')) return;
    searchOpen = false;
    searchOpenedHref = '';
    document.documentElement.removeAttribute('data-xqb-search-open');
    if (searchBackdrop) searchBackdrop.hidden = true;
    if (searchFallbackForm) searchFallbackForm.hidden = true;
    const active = document.activeElement;
    if (
      active &&
      typeof active.blur === 'function' &&
      (active === searchFallbackInput ||
        (active.closest && active.closest('form[role="search"]')))
    ) {
      active.blur();
    }
  }

  function bindGlobalKeyListeners() {
    if (IN_PANE || searchListenersBound) return;
    searchListenersBound = true;

    document.addEventListener(
      'keydown',
      (ev) => {
        if (ev.key === 'Escape') {
          if (searchOpen) {
            closeSearch();
            return;
          }
          if (previewOpen && !isEditableTarget(ev.target)) {
            closePreview();
            return;
          }
          return;
        }
        if (ev.key === '/' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
          if (!isFloatingSearchEligible()) return;
          if (isEditableTarget(ev.target)) return;
          ev.preventDefault();
          ev.stopPropagation();
          if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
          openSearch(false);
        }
      },
      true
    );

    document.addEventListener(
      'focusin',
      (ev) => {
        if (!isFloatingSearchEligible() || searchOpen) return;
        const target = ev.target;
        if (!target || !target.closest) return;
        const form = target.closest('form[role="search"]');
        if (form && form.closest('aside')) {
          openSearch(true);
        }
      },
      true
    );

    document.addEventListener(
      'submit',
      (ev) => {
        if (!searchOpen) return;
        const form = ev.target;
        if (form && form.matches && form.matches('form[role="search"]')) {
          setTimeout(closeSearch, 80);
        }
      },
      true
    );

    document.addEventListener(
      'click',
      (ev) => {
        if (!searchOpen) return;
        const target = ev.target;
        if (!target || !target.closest) return;
        if (target.closest('[role="listbox"] a, [role="option"]')) {
          setTimeout(closeSearch, 120);
        }
      },
      true
    );
  }

  /* ---------------- 多列瀑布流（2 列 / 3 列 Masonry Engine） ---------------- */

  const masonryStates = new WeakMap();
  const activeMasonryLists = new Set();
  const MASONRY_ANIM_NAMES = new Set(['xqb-scroll-col-2', 'xqb-scroll-col-3']);
  const MASONRY_SCROLL_END_MS = 120;
  const MASONRY_SCROLL_SAFETY_MS = 'onscrollend' in window ? 1400 : 200;
  const MASONRY_SCROLL_ARM_MS = 180;
  const MASONRY_SYNC_MS = 80;
  let masonryScrolling = false;
  let masonryScrollTimer = 0;
  let masonryWheelGuardOn = false;
  let masonryPointerHeld = false;
  let masonryScrollRo = null;
  let lastMasonryScrollH = 0;
  let lastMasonryClientH = 0;

  function masonryAnimations(ul) {
    if (typeof ul.getAnimations !== 'function') return [];
    return ul.getAnimations().filter((anim) => MASONRY_ANIM_NAMES.has(anim.animationName));
  }

  function recordMasonryScrollMetrics() {
    const se = document.scrollingElement;
    if (!se) return false;
    const sh = se.scrollHeight;
    const ch = se.clientHeight;
    const changed = sh !== lastMasonryScrollH || ch !== lastMasonryClientH;
    lastMasonryScrollH = sh;
    lastMasonryClientH = ch;
    return changed;
  }

  /* ScrollTimeline 在 paused 状态下把 currentTime 存成百分比 (scrollY / maxScroll)。
     一旦 X 在视口下方加载新帖或图片撑高导致 scrollHeight / ul.height 变化，
     paused 动画会按旧百分比重算偏移，导致整屏卡片下移（肉眼像向上瞬移一下）。
     在 MutationObserver / ResizeObserver（绘制前）侦测到高度变化时短暂 play()
     让 ScrollTimeline 按真实 scrollY 重算，80ms 后再 pause() 恢复 ClearType。
     始终不卸载 animation-name，避免恢复首帧出现 currentTime === null 的滞后。 */
  function syncMasonryScrollHeight(force) {
    if (activeColumns < 2 || !hasMasonryLists()) return;
    const changed = recordMasonryScrollMetrics();
    if ((!changed && !force) || masonryScrolling) return;
    if ((window.scrollY || 0) <= 0) return;
    armMasonryScroll(MASONRY_SYNC_MS);
  }

  function ensureMasonryScrollRo() {
    if (IN_PANE || masonryScrollRo || typeof ResizeObserver !== 'function') return;
    const body = document.body;
    if (!body) return;
    masonryScrollRo = new ResizeObserver(() => {
      syncMasonryScrollHeight(false);
    });
    masonryScrollRo.observe(body);
  }

  function disconnectMasonryScrollRo() {
    if (!masonryScrollRo) return;
    masonryScrollRo.disconnect();
    masonryScrollRo = null;
  }

  function setMasonryListPlaying(ul, playing) {
    ul.style.animationPlayState = playing ? 'running' : 'paused';
    for (const anim of masonryAnimations(ul)) {
      if (playing) anim.play();
      else anim.pause();
    }
  }

  function hasMasonryLists() {
    if (activeColumns < 2) return false;
    for (const ul of activeMasonryLists) {
      if (ul.isConnected && ul.classList.contains('xqb-masonry-list')) return true;
    }
    return false;
  }

  /* 只在静止/暂停时监听非 passive wheel：滚轮事件必须等主线程先 play() 再滚动，
     否则合成器会先滚一帧、下一帧再被动画补偿，出现反向抽动。
     滚动期间移除监听，避免影响合成器滚动性能；静止后由 setMasonryPlaying(false) 加回。 */
  function updateMasonryWheelGuard() {
    if (IN_PANE) return;
    const need = !masonryScrolling && hasMasonryLists();
    if (need === masonryWheelGuardOn) return;
    masonryWheelGuardOn = need;
    if (need) window.addEventListener('wheel', onMasonryWheel, { passive: false, capture: true });
    else window.removeEventListener('wheel', onMasonryWheel, { capture: true });
  }

  function setMasonryPlaying(playing) {
    if (masonryScrolling !== playing) {
      masonryScrolling = playing;
      for (const ul of activeMasonryLists) {
        if (ul.isConnected && ul.classList.contains('xqb-masonry-list')) {
          setMasonryListPlaying(ul, playing);
          if (!playing) {
            const st = masonryStates.get(ul);
            if (st) st.lastUlHeight = ul.style.height || '';
          }
        }
      }
      if (!playing) recordMasonryScrollMetrics();
    }
    updateMasonryWheelGuard();
  }

  function scheduleMasonryPause(delay) {
    clearTimeout(masonryScrollTimer);
    masonryScrollTimer = setTimeout(() => {
      masonryScrollTimer = 0;
      if (masonryPointerHeld) return;
      setMasonryPlaying(false);
    }, delay);
  }

  function armMasonryScroll(delay) {
    if (!hasMasonryLists()) {
      updateMasonryWheelGuard();
      return;
    }
    setMasonryPlaying(true);
    scheduleMasonryPause(delay || MASONRY_SCROLL_END_MS);
  }

  function stopMasonryScroll() {
    clearTimeout(masonryScrollTimer);
    masonryScrollTimer = 0;
    masonryPointerHeld = false;
    setMasonryPlaying(false);
  }

  function onMasonryScroll() {
    if (!hasMasonryLists()) return;
    armMasonryScroll(MASONRY_SCROLL_SAFETY_MS);
  }

  function onMasonryScrollEnd() {
    if (!hasMasonryLists() || !masonryScrolling || masonryPointerHeld) return;
    scheduleMasonryPause(MASONRY_SCROLL_END_MS);
  }

  function onMasonryWheel() {
    if (!hasMasonryLists()) return;
    armMasonryScroll(MASONRY_SCROLL_ARM_MS);
  }

  function onMasonryTouchStart() {
    if (!hasMasonryLists()) return;
    armMasonryScroll(MASONRY_SCROLL_ARM_MS);
  }

  function onMasonryScrollKey(ev) {
    if (!hasMasonryLists() || ev.defaultPrevented) return;
    if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
    if (isEditableTarget(ev.target)) return;
    const key = ev.key;
    if (
      key !== ' ' &&
      key !== 'PageDown' &&
      key !== 'PageUp' &&
      key !== 'Home' &&
      key !== 'End' &&
      key !== 'ArrowDown' &&
      key !== 'ArrowUp'
    ) {
      return;
    }
    armMasonryScroll(MASONRY_SCROLL_ARM_MS);
  }

  function onMasonryPointerDown(ev) {
    if (!hasMasonryLists() || ev.button !== 0) return;
    const root = document.documentElement;
    const sbw = Math.max(0, window.innerWidth - root.clientWidth);
    if (sbw > 0 && ev.clientX >= root.clientWidth) {
      masonryPointerHeld = true;
      armMasonryScroll(MASONRY_SCROLL_SAFETY_MS);
      return;
    }
    /* 点击「显示新帖」等按钮可能触发程序化平滑滚动；提前进入 running */
    if (ev.target && ev.target.closest && ev.target.closest('main')) {
      armMasonryScroll(MASONRY_SCROLL_ARM_MS);
    }
  }

  function onMasonryPointerUp() {
    if (!masonryPointerHeld) return;
    masonryPointerHeld = false;
    if (masonryScrolling) scheduleMasonryPause(MASONRY_SCROLL_ARM_MS);
  }

  function onMasonryWindowBlur() {
    if (!masonryPointerHeld) return;
    masonryPointerHeld = false;
    if (masonryScrolling) scheduleMasonryPause(MASONRY_SCROLL_ARM_MS);
  }

  function isVirtualFeedList(ul) {
    if (!ul || ul.tagName !== 'UL' || !ul.isConnected) return false;
    if (!ul.closest('main')) return false;
    const pos = ul.style.position || getComputedStyle(ul).position;
    if (pos !== 'relative') return false;
    const first = ul.firstElementChild;
    if (!first || first.tagName !== 'LI') return false;
    if (!/position\s*:\s*absolute/.test(first.getAttribute('style') || '')) {
      if (getComputedStyle(first).position !== 'absolute') return false;
    }
    return Boolean(ul.querySelector('article') || ul.classList.contains('xqb-masonry-list'));
  }

  function readBaseY(li) {
    const inline = li.style.transform || '';
    if (inline) {
      let m = /translateY\(\s*(-?[\d.]+)px/.exec(inline);
      if (!m) m = /translate3d\(\s*[^,]+,\s*(-?[\d.]+)px/.exec(inline);
      if (m) return parseFloat(m[1]);
    }
    const computed = getComputedStyle(li).transform;
    if (!computed || computed === 'none') return 0;
    try {
      return new DOMMatrixReadOnly(computed).m42;
    } catch (_) {
      return 0;
    }
  }

  function isHiddenRow(li) {
    if (li.clientHeight > 0) return false;
    return Boolean(li.querySelector('.xqb-hidden, .xqb-lang-hidden'));
  }

  function pickMinCol(arr) {
    let best = 0;
    for (let c = 1; c < arr.length; c += 1) {
      if (arr[c] < arr[best]) best = c;
    }
    return best;
  }

  function pickMaxCol(arr) {
    let best = 0;
    for (let c = 1; c < arr.length; c += 1) {
      if (arr[c] > arr[best]) best = c;
    }
    return best;
  }

  function flushMasonryList(ul) {
    if (activeColumns < 2 || !ul || !ul.isConnected) return;
    layoutMasonryList(ul);
  }

  function ensureMasonryState(ul) {
    let st = masonryStates.get(ul);
    if (st) return st;
    const ro =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver((entries) => {
            if (activeColumns < 2 || st.layingOut) return;
            let changed = false;
            for (const entry of entries) {
              const target = entry.target;
              if (target === ul) {
                const w = Math.round(ul.getBoundingClientRect().width);
                if (st.lastSizes.get(ul) !== w) {
                  st.lastSizes.set(ul, w);
                  changed = true;
                }
                syncMasonryScrollHeight(false);
              } else {
                const h = Math.ceil(target.getBoundingClientRect().height);
                if (st.lastSizes.get(target) !== h) {
                  st.lastSizes.set(target, h);
                  changed = true;
                }
              }
            }
            if (changed) flushMasonryList(ul);
          })
        : null;
    const mo =
      typeof MutationObserver === 'function'
        ? new MutationObserver((records) => {
            if (activeColumns < 2 || st.layingOut) return;
            let dirty = false;
            for (const rec of records) {
              if (rec.type === 'childList') {
                dirty = true;
                break;
              }
              if (rec.type === 'attributes' && rec.target === ul) {
                const uh = ul.style.height || '';
                if (st.lastUlHeight !== uh) {
                  st.lastUlHeight = uh;
                  syncMasonryScrollHeight(true);
                }
                continue;
              }
              if (rec.type === 'attributes' && rec.target.parentElement === ul) {
                const attr = rec.attributeName;
                if (attr === 'hidden' || attr === 'data-index' || attr === 'data-key') {
                  dirty = true;
                  break;
                }
                if (attr === 'style') {
                  const tf = rec.target.style.transform || '';
                  if (st.lastTransform.get(rec.target) !== tf) {
                    st.lastTransform.set(rec.target, tf);
                    dirty = true;
                    break;
                  }
                }
              }
            }
            if (dirty) flushMasonryList(ul);
          })
        : null;
    st = {
      colMap: new Map(), // key -> 0 .. cols-1
      placed: new Map(), // key -> { col, y2, h, full }
      ro,
      mo,
      observed: new WeakSet(),
      moObserved: new WeakSet(),
      lastTransform: new WeakMap(),
      lastSizes: new WeakMap(),
      lastUlW: 0,
      lastUlHeight: ul.style.height || '',
      lastCols: 0,
      layingOut: false
    };
    masonryStates.set(ul, st);
    if (ro) {
      ro.observe(ul);
      st.observed.add(ul);
    }
    if (mo) {
      mo.observe(ul, { childList: true, attributes: true, attributeFilter: ['style'] });
    }
    return st;
  }

  function layoutMasonryList(ul) {
    const cols = activeColumns;
    if (cols < 2) return;
    const st = ensureMasonryState(ul);
    if (st.layingOut) return;
    st.layingOut = true;
    try {
      if (!ul.classList.contains('xqb-masonry-list')) {
        ul.classList.add('xqb-masonry-list');
        activeMasonryLists.add(ul);
        ensureMasonryScrollRo();
        recordMasonryScrollMetrics();
        st.lastUlHeight = ul.style.height || '';
        if (masonryScrolling) setMasonryListPlaying(ul, true);
        else if ((window.scrollY || 0) > 0) armMasonryScroll(MASONRY_SCROLL_ARM_MS);
      }

      const ulRect = ul.getBoundingClientRect();
      const ulW = Math.round(ulRect.width);
      if (ulW < 640) return;
      st.lastSizes.set(ul, ulW);

      /* 列数切换或容器宽度变化时重新分列，避免旧列索引越界或高度失配 */
      if (st.lastCols && st.lastCols !== cols) {
        st.colMap.clear();
        st.placed.clear();
      } else if (st.lastUlW && Math.abs(ulW - st.lastUlW) >= 2) {
        st.placed.clear();
      }
      st.lastUlW = ulW;
      st.lastCols = cols;

      const colW = (ulW - CARD_GAP * (cols - 1)) / cols;

      const rows = [];
      let fallbackIdx = 0;
      for (const li of ul.children) {
        if (li.tagName !== 'LI') continue;
        if (st.mo && !st.moObserved.has(li)) {
          st.mo.observe(li, {
            attributes: true,
            attributeFilter: ['hidden', 'data-index', 'data-key', 'style']
          });
          st.moObserved.add(li);
        }
        st.lastTransform.set(li, li.style.transform || '');
        if (li.hasAttribute('hidden')) continue;
        if (st.ro && !st.observed.has(li)) {
          st.ro.observe(li);
          st.observed.add(li);
        }
        const idxAttr = li.getAttribute('data-index');
        const idx = idxAttr !== null && idxAttr !== '' && !Number.isNaN(Number(idxAttr))
          ? Number(idxAttr)
          : fallbackIdx;
        fallbackIdx += 1;

        const key = li.getAttribute('data-key') || 'idx-' + idx;
        const y1 = readBaseY(li);
        const h = Math.ceil(li.getBoundingClientRect().height);
        st.lastSizes.set(li, h);
        const hasArticle = Boolean(li.querySelector('article'));
        const hidden = isHiddenRow(li) || (!hasArticle && h <= 0);

        rows.push({ li, idx, key, y1, h, hidden, hasArticle, full: !hasArticle });
      }
      if (!rows.length) return;

      rows.sort((a, b) => a.idx - b.idx || a.y1 - b.y1);

      const scrollY = window.scrollY || 0;
      let anchorIdx = -1;
      if (scrollY > 80) {
        for (let i = 0; i < rows.length; i += 1) {
          const r = rows[i];
          if (r.hidden) continue;
          const prev = st.placed.get(r.key);
          if (!prev || prev.full !== r.full || prev.col >= cols) continue;
          const screenBottom = ulRect.top + prev.y2 + prev.h;
          if (screenBottom >= 0) {
            anchorIdx = i;
            break;
          }
        }
        if (anchorIdx === -1) {
          for (let i = 0; i < rows.length; i += 1) {
            const r = rows[i];
            if (r.hidden) continue;
            const prev = st.placed.get(r.key);
            if (prev && prev.full === r.full && prev.col < cols) {
              anchorIdx = i;
              break;
            }
          }
        }
      }

      const computed = new Array(rows.length);

      if (anchorIdx >= 0) {
        const anchorRow = rows[anchorIdx];
        const anchorPrev = st.placed.get(anchorRow.key);
        const downColY = new Array(cols).fill(anchorPrev.y2);

        if (!anchorRow.full) {
          const aCol = anchorPrev.col;
          downColY[aCol] = anchorPrev.y2;

          for (let c = 0; c < cols; c += 1) {
            if (c === aCol) continue;
            let colStart = null;
            for (let j = anchorIdx + 1; j < rows.length; j += 1) {
              const r = rows[j];
              if (r.hidden) continue;
              if (r.full) break;
              const p = st.placed.get(r.key);
              if (p && !p.full && p.col === c) {
                colStart = p.y2;
                break;
              }
            }
            if (colStart === null) {
              for (let j = anchorIdx - 1; j >= 0; j -= 1) {
                const r = rows[j];
                if (r.hidden) continue;
                if (r.full) break;
                const p = st.placed.get(r.key);
                if (p && !p.full && p.col === c) {
                  colStart = p.y2 + p.h + CARD_GAP;
                  break;
                }
              }
            }
            downColY[c] = colStart !== null ? colStart : anchorPrev.y2;
          }
        }

        const upColY = downColY.slice();

        /* 向下排版：anchorIdx .. end */
        for (let i = anchorIdx; i < rows.length; i += 1) {
          const row = rows[i];
          if (row.hidden) {
            computed[i] = { kind: 'hidden', dx: '', y2: 0, col: 0 };
            continue;
          }
          if (row.full) {
            const y2 = Math.max(...downColY);
            const nextY = y2 + row.h + CARD_GAP;
            downColY.fill(nextY);
            computed[i] = { kind: 'full', dx: '0px', y2, col: 0 };
            continue;
          }
          let col = st.colMap.get(row.key);
          if (typeof col !== 'number' || col < 0 || col >= cols) {
            col = pickMinCol(downColY);
            st.colMap.set(row.key, col);
          }
          const y2 = downColY[col];
          downColY[col] = y2 + row.h + CARD_GAP;
          computed[i] = { kind: 'card', dx: Math.round(col * (colW + CARD_GAP)) + 'px', y2, col };
        }

        /* 向上排版：anchorIdx - 1 .. 0 */
        for (let i = anchorIdx - 1; i >= 0; i -= 1) {
          const row = rows[i];
          if (row.hidden) {
            computed[i] = { kind: 'hidden', dx: '', y2: 0, col: 0 };
            continue;
          }
          if (row.full) {
            const y2 = Math.min(...upColY) - CARD_GAP - row.h;
            upColY.fill(y2);
            computed[i] = { kind: 'full', dx: '0px', y2, col: 0 };
            continue;
          }
          let col = st.colMap.get(row.key);
          if (typeof col !== 'number' || col < 0 || col >= cols) {
            col = pickMaxCol(upColY);
            st.colMap.set(row.key, col);
          }
          const y2 = upColY[col] - CARD_GAP - row.h;
          upColY[col] = y2;
          computed[i] = { kind: 'card', dx: Math.round(col * (colW + CARD_GAP)) + 'px', y2, col };
        }

        if (rows[0].idx === 0) {
          let minY2 = Infinity;
          for (let i = 0; i < computed.length; i += 1) {
            if (computed[i].kind !== 'hidden' && computed[i].y2 < minY2) minY2 = computed[i].y2;
          }
          if (minY2 < 0 && ulRect.top + minY2 > -200) {
            const shift = -minY2;
            for (let i = 0; i < computed.length; i += 1) {
              if (computed[i].kind !== 'hidden') computed[i].y2 += shift;
            }
          }
        }
      } else {
        const firstIdx = rows[0].idx;
        const startY = firstIdx === 0 ? 0 : Math.round(rows[0].y1 / cols);
        const colY = new Array(cols).fill(startY);
        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i];
          if (row.hidden) {
            computed[i] = { kind: 'hidden', dx: '', y2: 0, col: 0 };
            continue;
          }
          if (row.full) {
            const y2 = Math.max(...colY);
            const nextY = y2 + row.h + CARD_GAP;
            colY.fill(nextY);
            computed[i] = { kind: 'full', dx: '0px', y2, col: 0 };
            continue;
          }
          let col = st.colMap.get(row.key);
          if (typeof col !== 'number' || col < 0 || col >= cols) {
            col = pickMinCol(colY);
            st.colMap.set(row.key, col);
          }
          const y2 = colY[col];
          colY[col] = y2 + row.h + CARD_GAP;
          computed[i] = { kind: 'card', dx: Math.round(col * (colW + CARD_GAP)) + 'px', y2, col };
        }
      }

      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        const c = computed[i];
        if (c.kind === 'hidden') {
          st.placed.delete(row.key);
        } else {
          st.placed.set(row.key, { col: c.col, y2: c.y2, h: row.h, full: c.kind === 'full' });
        }

        const li = row.li;
        if (li.dataset.xqbM !== c.kind) li.dataset.xqbM = c.kind;
        if (li.style.translate) li.style.translate = '';
        if (li.classList.contains('xqb-shifted')) li.classList.remove('xqb-shifted');
        if (c.kind === 'hidden') {
          if (li.style.getPropertyValue('--xqb-dx')) li.style.removeProperty('--xqb-dx');
          if (li.style.getPropertyValue('--xqb-dy')) li.style.removeProperty('--xqb-dy');
        } else {
          const dyStr = Math.round(c.y2 - row.y1) + 'px';
          if (li.style.getPropertyValue('--xqb-dx') !== c.dx) li.style.setProperty('--xqb-dx', c.dx);
          if (li.style.getPropertyValue('--xqb-dy') !== dyStr) li.style.setProperty('--xqb-dy', dyStr);
        }
      }
    } finally {
      st.layingOut = false;
    }
  }

  function updateMasonry() {
    if (activeColumns < 2) return;
    for (const ul of document.querySelectorAll('ul')) {
      if (isVirtualFeedList(ul)) layoutMasonryList(ul);
    }
    for (const ul of Array.from(activeMasonryLists)) {
      if (!ul.isConnected) {
        const st = masonryStates.get(ul);
        if (st && st.ro) st.ro.disconnect();
        if (st && st.mo) st.mo.disconnect();
        activeMasonryLists.delete(ul);
      }
    }
  }

  function clearMasonry() {
    disconnectMasonryScrollRo();
    lastMasonryScrollH = 0;
    lastMasonryClientH = 0;
    stopMasonryScroll();
    for (const ul of Array.from(activeMasonryLists)) {
      const st = masonryStates.get(ul);
      if (st && st.ro) st.ro.disconnect();
      if (st && st.mo) st.mo.disconnect();
      masonryStates.delete(ul);
      if (ul.isConnected) {
        ul.classList.remove('xqb-masonry-list');
        ul.style.removeProperty('animation-play-state');
        ul.style.removeProperty('translate');
        for (const li of ul.children) {
          if (li.tagName !== 'LI') continue;
          delete li.dataset.xqbM;
          li.style.removeProperty('--xqb-dx');
          li.style.removeProperty('--xqb-dy');
        }
      }
    }
    activeMasonryLists.clear();
  }

  /* ---------------- 统一调度与状态同步 ---------------- */

  let updateScheduled = false;
  let updateTimer = 0;

  function applyActiveMode() {
    const next = resolveLayoutState(config);
    const prevCols = activeColumns;
    const prevPreview = previewActive;

    activeColumns = next.columns;
    previewActive = next.preview;

    document.documentElement.dataset.xqbCols = String(activeColumns);
    document.documentElement.dataset.xqbPreview = previewActive ? '1' : '0';
    document.documentElement.dataset.xqbHideSidebar = sidebarHideActive() ? '1' : '0';
    /* 兼容旧属性名 */
    const legacyMode = config.columns >= 2 ? 'masonry' : config.preview ? 'split' : 'single';
    const legacyActive = activeColumns >= 2 ? 'masonry' : previewActive ? 'split' : 'single';
    document.documentElement.dataset.xqbLayout = legacyMode;
    document.documentElement.dataset.xqbLayoutActive = legacyActive;

    if (prevCols >= 2 && activeColumns < 2) {
      clearMasonry();
    }
    if (prevPreview && !previewActive) {
      closePreview();
    }

    if (activeColumns >= 2) {
      updateMasonry();
      ensureMasonryScrollRo();
      if (prevCols !== activeColumns && (window.scrollY || 0) > 0) armMasonryScroll(MASONRY_SCROLL_ARM_MS);
    }
    if (previewActive) {
      bindPreviewListeners();
      if (previewOpen) syncSplitGeometry();
    }

    bindGlobalKeyListeners();
    syncSearchUi();
    updateMasonryWheelGuard();
  }

  function scheduleUpdate() {
    if (IN_PANE) return;
    if (updateScheduled) return;
    updateScheduled = true;
    const run = () => {
      if (!updateScheduled) return;
      updateScheduled = false;
      if (updateTimer) {
        clearTimeout(updateTimer);
        updateTimer = 0;
      }
      applyActiveMode();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    updateTimer = setTimeout(run, 60);
  }

  function configure(raw) {
    config = normalize(raw);
    if (IN_PANE) return;
    applyActiveMode();
  }

  function managesList(ul) {
    return activeColumns >= 2 && Boolean(ul && ul.classList && ul.classList.contains('xqb-masonry-list'));
  }

  function summary() {
    return {
      columns: config.columns,
      activeColumns,
      preview: config.preview,
      previewActive,
      previewOpen,
      previewWidth: config.previewWidth,
      hideSidebar: config.hideSidebar,
      /* 向下兼容字段 */
      mode: config.columns >= 2 ? 'masonry' : config.preview ? 'split' : 'single',
      active: activeColumns >= 2 ? 'masonry' : previewActive ? 'split' : 'single',
      inPane: IN_PANE,
      splitUrl: currentSplitUrl || null,
      previewUrl: currentSplitUrl || null,
      viewportWidth: effectiveViewportWidth()
    };
  }

  if (!IN_PANE) {
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.addEventListener('popstate', scheduleUpdate);
    window.addEventListener('scroll', onMasonryScroll, { passive: true });
    window.addEventListener('scrollend', onMasonryScrollEnd, { passive: true });
    window.addEventListener('touchstart', onMasonryTouchStart, { passive: true });
    window.addEventListener('keydown', onMasonryScrollKey);
    window.addEventListener('pointerdown', onMasonryPointerDown, { capture: true, passive: true });
    window.addEventListener('pointerup', onMasonryPointerUp, { capture: true, passive: true });
    window.addEventListener('pointercancel', onMasonryPointerUp, { capture: true, passive: true });
    window.addEventListener('blur', onMasonryWindowBlur);
  }

  XBLK.layout = {
    MODES: ['single', 'split', 'masonry'],
    COLUMNS: [1, 2, 3],
    PANE_FRAME_NAME,
    normalize,
    configure,
    refresh: applyActiveMode,
    scheduleUpdate,
    managesList,
    openInSplit,
    openPreview: openInSplit,
    closePreview,
    clearSplitSelection: closePreview,
    openSearch,
    closeSearch,
    isPaneFrame: () => IN_PANE,
    summary,
    /* 供离线测试覆盖视口阈值 */
    _setThresholds: (previewW, cols2W, cols3W) => {
      if (typeof previewW === 'number') previewMinWidth = previewW;
      if (typeof cols2W === 'number') cols2MinWidth = cols2W;
      if (typeof cols3W === 'number') cols3MinWidth = cols3W;
    }
  };
})();
