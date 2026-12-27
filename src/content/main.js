/*
 * 主流程：找到每一条帖子 / 评论 / 用户卡片 → 在用户名旁边插一个「屏蔽」按钮 → 点击调 API。
 *
 * X 在 2026 年换成了 Tailwind 新布局，去掉了 data-testid：
 *   - 帖子 / 评论：<article>（引用推文是嵌在 [data-slot="embedded-tweet-frame"] 里的 article）
 *   - 用户卡片：div[role="link"][data-href="/handle"]，里面同样有作者名和 @handle
 * 旧布局的 article[data-testid="tweet"] / [data-testid="UserCell"] 仍然兼容。
 */
(() => {
  'use strict';

  const XBLK = (globalThis.XBLK = globalThis.XBLK || {});
  const { creds, api, ui, lang, gif, layout } = XBLK;

  const SEL_TWEET = 'article';
  const SEL_CELL_OLD = '[data-testid="UserCell"]';
  const SEL_CELL_NEW = 'div[role="link"][data-href]';
  const SEL_CELL = SEL_CELL_OLD + ',' + SEL_CELL_NEW;
  const SEL_CARD = SEL_TWEET + ',' + SEL_CELL;
  const SEL_NAME_OLD = '[data-testid="User-Name"]';
  const QUOTE_FRAME = '[data-slot="embedded-tweet-frame"]';

  const HANDLE_RE = /^\/([A-Za-z0-9_]{1,15})(?:\/|$)/;
  const CELL_HREF_RE = /^\/[A-Za-z0-9_]{1,15}\/?$/;

  /* /home /explore 这类路径不是用户名 */
  const RESERVED = new Set([
    'home', 'explore', 'notifications', 'messages', 'i', 'settings', 'search', 'compose',
    'login', 'logout', 'signup', 'tos', 'privacy', 'help', 'about', 'intent', 'share',
    'hashtag', 'followers', 'following', 'verified', 'account', 'jobs', 'download',
    'premium', 'rules', 'trending', 'topics', 'lists', 'bookmarks', 'moments',
    'connect_people', 'account_access', 'personalization', 'display', 'safety',
    'your_twitter_data', 'add_your_phone', 'change_password', 'tos_previous', 'suspended',
    'search-advanced', 'who_to_follow', 'oauth', 'communitynotes', 'communities',
    'highlights', 'articles', 'more', 'place', 'profile', 'marketing', 'business',
    'creators', 'partners', 'developers', 'status', 'photo', 'video', 'subscriptions',
    'upgrade', 'signup-flow', 'flow'
  ]);

  const settings = {
    enabled: true,
    confirm: false,
    langFilter: { enabled: false, langs: [] },
    gifDownload: { enabled: true, format: 'gif' },
    layout: { columns: 1, preview: false, previewWidth: 0, hideSidebar: false }
  };
  const blocked = new Set(); // 小写 handle
  const muted = new Set(); // 小写 handle
  const pendingRoots = new Set();
  let needsFullScan = false;
  let scanScheduled = false;

  /* ---------------- 从 DOM 里认人 ---------------- */

  /* 旧布局：从 User-Name 里认人 */
  function pickHandle(scope) {
    const links = scope.querySelectorAll('a[href]');
    let fallback = '';
    for (const link of links) {
      const m = HANDLE_RE.exec(link.getAttribute('href') || '');
      if (!m) continue;
      const handle = m[1];
      if (RESERVED.has(handle.toLowerCase())) continue;
      if (!fallback) fallback = handle;
      const text = (link.textContent || '').trim();
      if (text.charAt(0) === '@') return handle; // 显示为 @handle 的链接最可信
    }
    return fallback;
  }

  function inQuote(el) {
    return Boolean(el && el.closest && el.closest(QUOTE_FRAME));
  }

  /* 旧布局的引用推文没有嵌套 article，只包在 role="link" 里 */
  function inQuotedLink(el, card) {
    let node = el && el.parentElement;
    while (node && node !== card) {
      if (node.getAttribute && node.getAttribute('role') === 'link') return true;
      node = node.parentElement;
    }
    return false;
  }

  /* 作者自己的正文（不含引用推文 / 转发内容里的正文）。
     新布局的正文是 div[dir="auto"][lang]；被翻译过的正文没有 lang，但一定有 whitespace-pre-wrap */
  function hasOwnText(card) {
    const bodies = card.querySelectorAll(
      '[data-testid="tweetText"], div[dir="auto"][lang], div[dir="auto"][class*="whitespace-pre-wrap"]'
    );
    for (const el of bodies) {
      if (el.closest('article') === card) return true;
    }
    return false;
  }

  /* 导出给 agent 用：这条帖子自己的正文，跳过引用推文 / 转帖内层 / 按钮文案 */
  function ownText(card) {
    const bodies = card.querySelectorAll(
      '[data-testid="tweetText"], div[dir="auto"][lang], div[dir="auto"][class*="whitespace-pre-wrap"]'
    );
    for (const el of bodies) {
      if (el.closest('article') !== card) continue;
      if (inQuote(el) || inQuotedLink(el, card)) continue;
      if (el.closest('button, [role="button"]')) continue;
      const text = (el.innerText || el.textContent || '').replace(/\u00a0/g, ' ').trim();
      if (!text) continue;
      /* 回复页顶部的「Replying to @xx」不是正文 */
      if (text.length < 120 && /^(Replying to|回复|返信先|En réponse à|Antwort an)/i.test(text)) continue;
      return text;
    }
    return '';
  }

  /* 这条帖子自己的 status id（引用推文里的链接不算）。
     优先取包着 <time> 的永久链接，避免回复卡里的上下文链接抢到根帖 id。 */
  function statusIdOf(card) {
    let fallback = '';
    for (const link of card.querySelectorAll('a[href]')) {
      if (inQuote(link) || inQuotedLink(link, card)) continue;
      if (link.closest('article') !== card) continue;
      const m = /\/status\/(\d+)/.exec(link.getAttribute('href') || '');
      if (!m) continue;
      if (link.querySelector('time')) return m[1];
      if (!fallback) fallback = m[1];
    }
    return fallback;
  }

  /* 转帖外壳：article 里包了「某某 已转帖」标签和真正的帖子 article，自己不挂按钮。
     引用块里的 article 不算，所以「只引用、没正文」的帖子仍按外层处理 */
  function isRepostShell(card) {
    if (hasOwnText(card)) return false;
    for (const inner of card.querySelectorAll('article')) {
      if (!inQuote(inner)) return true;
    }
    return false;
  }

  /* 新布局的用户卡片：role="link" 且 data-href 是纯用户名，排除帖子、趋势等链接 */
  function isCell(card) {
    if (card.matches(SEL_CELL_OLD)) return true;
    if (!card.matches(SEL_CELL_NEW)) return false;
    return CELL_HREF_RE.test(card.getAttribute('data-href') || '');
  }

  function commonAncestor(a, b) {
    let node = a;
    while (node && node !== document.documentElement && !node.contains(b)) node = node.parentElement;
    return node && node !== document.documentElement ? node : null;
  }

  /**
   * 认作者并找到「名字 + @handle」那一块，按钮插进去。
   * 新布局里名字和 handle 是两个链接，取它们的最近公共祖先；
   * 帖子正文里的 @提及 在时间线里排在作者后面，不会抢到。
   */
  function findAuthor(card) {
    let handleLink = null;
    let handle = '';
    for (const link of card.querySelectorAll('a[href]')) {
      if (inQuote(link)) continue;
      const m = HANDLE_RE.exec(link.getAttribute('href') || '');
      if (!m || RESERVED.has(m[1].toLowerCase())) continue;
      if ((link.textContent || '').trim().charAt(0) !== '@') continue;
      handleLink = link;
      handle = m[1];
      break;
    }

    if (!handleLink) {
      /* 旧布局兜底 */
      const oldName = card.querySelector(SEL_NAME_OLD);
      const oldHandle = oldName ? pickHandle(oldName) : '';
      return oldHandle
        ? {
            handle: oldHandle,
            nameText: oldName ? (oldName.textContent || '').replace(/\s+/g, ' ').trim() : '',
            nameEl: oldName,
            anchorEl: oldName
          }
        : null;
    }

    let nameLink = null;
    const exact = '/' + handle;
    for (const link of card.querySelectorAll('a[href]')) {
      if (inQuote(link)) continue;
      if (link.getAttribute('href') !== exact) continue;
      const text = (link.textContent || '').trim();
      if (!text || text.charAt(0) === '@') continue;
      nameLink = link;
      break;
    }

    let nameEl = nameLink ? commonAncestor(nameLink, handleLink) : null;
    if (!nameEl || nameEl === card) {
      nameEl = (handleLink.parentElement && handleLink.parentElement.parentElement) || handleLink.parentElement;
    }

    /* 插入点按作者块的排布选：
       - 作者块是 column（帖子详情页：名字 / handle 各一行）→ 插进 handle 那一行，
         按钮跟在 @handle 右侧，而不是作为 column 的子项各占一行；
       - 作者块是 row（时间线）→ 插在整行末尾。塞进 handle 那一小段里的话，
         行宽不够时按钮会被挤到下一行（截图里的情况）。 */
    let anchorEl = null;
    if (nameEl && nameEl !== card) {
      const dir = getComputedStyle(nameEl).flexDirection;
      anchorEl = dir === 'column' ? handleLink.parentElement : nameEl;
    }
    if (!anchorEl || anchorEl === card) anchorEl = handleLink.parentElement || nameEl;

    return { handle, nameText: nameLink ? (nameLink.textContent || '').trim() : '', nameEl, anchorEl };
  }

  /* 三个按钮包在一个 inline-flex 容器里：作者行是横向、纵向还是普通块级，
     都排成一行，不会像截图里那样各占一行 */
  function ensureActions(nameEl) {
    let actions = nameEl.querySelector(':scope > .xqb-actions');
    if (!actions) {
      actions = document.createElement('span');
      actions.className = 'xqb-actions';
      nameEl.appendChild(actions);
    }
    return actions;
  }

  function mountCard(card) {
    if (!card || !card.isConnected) return;

    const isArticle = card.tagName === 'ARTICLE';

    /* 引用推文和转帖外壳里的 article 跟着外层帖子走，不单独挂按钮 / 过滤 */
    if (isArticle && inQuote(card)) return;
    if (isArticle && isRepostShell(card)) return;
    if (!isArticle && !isCell(card)) return;

    /* 语言过滤不依赖用户名，先套上：认不出作者也能把内容收起来 */
    const langCode = isArticle ? lang.detect(card) : '';
    /* 只在「马上要被藏起来」的这一刻量一次高度：整条 li 变 0 高后就量不到了 */
    if (
      isArticle &&
      !card.classList.contains(lang.HIDDEN) &&
      lang.shouldHide(settings.langFilter, langCode)
    ) {
      const hostLi = card.closest('li');
      if (hostLi) rememberHeight(hostLi);
    }
    if (isArticle) lang.apply(card, langCode, settings.langFilter);

    const author = findAuthor(card);
    if (author && author.nameEl) {
      const anchorEl = author.anchorEl || author.nameEl;
      const actions = ensureActions(anchorEl);
      let btn = actions.querySelector('.xqb-btn');
      if (!btn) {
        btn = ui.createButton();
        btn.addEventListener('click', onButtonClick);
        actions.appendChild(btn);
      }

      let muteBtn = actions.querySelector('.xqb-mute');
      if (!muteBtn) {
        muteBtn = ui.createMuteButton();
        muteBtn.addEventListener('click', onMuteClick);
        actions.appendChild(muteBtn);
      }

      const key = author.handle.toLowerCase();
      if (btn.dataset.handle !== key) {
        btn.dataset.handle = key;
        const isBlocked = blocked.has(key);
        ui.setButtonState(btn, isBlocked ? 'done' : 'idle', isBlocked ? '已屏蔽' : '屏蔽');
      }
      if (muteBtn.dataset.handle !== key) {
        muteBtn.dataset.handle = key;
        ui.setMuteButtonState(muteBtn, muted.has(key) ? 'done' : 'idle');
      }
      card.dataset.xqbCard = key;
      if (!isArticle) card.dataset.xqbKind = 'cell';
      /* 已经屏蔽/静音过的作者，新挂载的卡片也直接收起来 */
      if (blocked.has(key) || muted.has(key)) {
        const li = card.closest('li');
        if (li) rememberHeight(li);
        card.classList.add('xqb-hidden');
      }

      /* X 重渲染作者行时可能把旧按钮留在卡片别处，清掉，避免出现两个按钮 */
      for (const stale of card.querySelectorAll('.xqb-actions')) {
        if (stale !== actions) stale.remove();
      }
      for (const stale of card.querySelectorAll('.xqb-btn, .xqb-mute, .xqb-lang')) {
        if (!actions.contains(stale)) stale.remove();
      }
    }

    mountLangButton(author && (author.anchorEl || author.nameEl), langCode);
  }

  /* ---------------- 语言过滤 ---------------- */

  /* 回复、帖子在 DOM 里都是 article，用户卡片没有正文就不显示语言按钮 */
  function mountLangButton(nameEl, code) {
    if (!nameEl) return;
    let actions = nameEl.querySelector(':scope > .xqb-actions');
    let btn = actions ? actions.querySelector('.xqb-lang') : null;
    if (!code) {
      if (btn) btn.remove();
      return;
    }
    if (!actions) actions = ensureActions(nameEl);
    if (!btn) {
      btn = ui.createLangButton();
      btn.dataset.lang = code;
      /* 纯展示：不触发外层卡片的跳转 / 预览，也不改设置 */
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      });
      actions.appendChild(btn);
    }

    /* 纯展示：点时间线上的语言标记不会改设置，隐藏语言只能去弹窗里改 */
    const labelEl = btn.querySelector('.xqb-lang-label');
    if (btn.dataset.lang !== code || !labelEl.textContent) {
      btn.dataset.lang = code;
      ui.setLangButtonLabel(btn, lang.name(code));
    }
  }

  /* ---------------- 扫描（含虚拟列表里被复用的节点） ---------------- */

  function scanRoot(root) {
    if (!root || root.nodeType !== 1) return;
    if (root.matches(SEL_CARD)) mountCard(root);
    const inner = root.querySelectorAll(SEL_CARD);
    for (const card of inner) mountCard(card);
    if (gif) gif.scan(root);
  }

  function scanAll() {
    for (const card of document.querySelectorAll(SEL_CARD)) mountCard(card);
    if (gif) gif.scan(document);
    scheduleSqueeze();
    if (layout) layout.scheduleUpdate();
  }

  function scheduleScan(root) {
    if (root) {
      if (pendingRoots.size > 400) {
        pendingRoots.clear();
        needsFullScan = true;
      } else {
        pendingRoots.add(root);
      }
    }
    if (scanScheduled) return;
    scanScheduled = true;
    setTimeout(flushScan, 120);
  }

  function flushScan() {
    scanScheduled = false;
    if (needsFullScan) {
      needsFullScan = false;
      pendingRoots.clear();
      scanAll();
      return;
    }
    const roots = Array.from(pendingRoots);
    pendingRoots.clear();
    for (const root of roots) scanRoot(root);
    scheduleSqueeze();
    if (layout) layout.scheduleUpdate();
  }

  /* ---------------- 新布局的虚拟列表 ----------------
   * X 的 ul 是 position:relative，每条 li 是 position:absolute + translateY(...)，
   * 高度和后面的位移都算在行内样式里。藏掉一条只会让这条变 0 高，后面的位移还是
   * X 按旧高度写的，所以要把被藏条目的高度从后面的条目里扣掉。
   *
   * transform 归 X 所有，我们一个字都不改：X 滚动时会重写 translateY，改它就会
   * 和 X 打架（一帧空白、一帧跳回）。这里改用独立的 CSS 属性 translate 叠加偏移
   * （它和 transform 是两个属性，会一起生效），X 怎么重写 transform 都不会覆盖它。
   *
   * 每个条目的最终位置 = X 给的位置 - 它上方所有「整条被藏掉」的高度，
   * 再用上一条的底边兜底，保证任何情况下都不会叠压。
   */

  const visibleHeights = new WeakMap(); // li -> 上一次可见时的高度
  /* ul -> { base, adjusted }：X 给的完整占位高度，以及我们扣掉空白后写回去的高度 */
  const listHeights = new WeakMap();
  let squeezeScheduled = false;
  let squeezeTimer = 0;

  function rememberHeight(li) {
    const h = Math.round(li.getBoundingClientRect().height);
    if (h > 0) visibleHeights.set(li, h);
  }

  /* X 给的位置（只读 transform；translate 是我们自己叠加的，不算在内） */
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

  function isVirtualList(ul) {
    const li = ul.firstElementChild;
    if (!li || li.tagName !== 'LI') return false;
    if (!/position\s*:\s*absolute/.test(li.getAttribute('style') || '')) {
      if (getComputedStyle(li).position !== 'absolute') return false;
    }
    const pos = ul.style.position || getComputedStyle(ul).position;
    return pos === 'relative';
  }

  function hiddenCardIn(li) {
    return li.querySelector('.xqb-hidden, .xqb-lang-hidden');
  }

  function squeezeLists() {
    /* 没有藏起来的条目、也没有还没清掉的偏移 → 正常滚动完全不碰 DOM */
    if (!document.querySelector('.xqb-hidden, .xqb-lang-hidden, .xqb-shifted, .xqb-squeezed')) return;

    for (const ul of document.querySelectorAll('ul')) {
      if (!ul.isConnected || !isVirtualList(ul)) continue;
      if (layout && layout.managesList(ul)) continue;
      if (!ul.querySelector('.xqb-hidden, .xqb-lang-hidden, .xqb-shifted, .xqb-squeezed')) continue;

      /* 先读：base / 高度 / 该扣多少，全部读完再写，避免读写交替触发同步布局 */
      const rows = [];
      for (const li of ul.children) {
        if (li.tagName !== 'LI') continue;
        const rect = li.getBoundingClientRect();
        const height = Math.round(rect.height);
        /* X 偶尔把整条 li 设成 0 高但里面还有可见内容（回复页），用 scrollHeight 兜底 */
        const effective = height > 0 ? height : li.scrollHeight;
        if (effective > 0) visibleHeights.set(li, effective);
        rows.push({
          li,
          base: readBaseY(li),
          height: effective,
          hidden: Boolean(hiddenCardIn(li))
        });
      }
      if (!rows.length) continue;

      /* X 的 translateY 是每条在模型里的起点，相邻两条的差就是这条原本的高度。
         虚拟列表回收 DOM 后，新挂载就已经被藏掉的条目量不到高度，靠这个差值
         也能算出该扣多少，后面的帖子才不会留在原位空出一大块。 */
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        const next = rows[i + 1];
        const modelH = next ? next.base - row.base : row.height;
        if (modelH > 0) visibleHeights.set(row.li, modelH);
        /* 只有整条都被藏掉才扣；回复页里还留着上下文父帖时不扣 */
        row.cut =
          row.hidden && row.height === 0
            ? modelH > 0
              ? modelH
              : visibleHeights.get(row.li) || 0
            : 0;
      }

      let cutAbove = 0;
      let prevBottom = 0;
      let totalCut = 0;
      for (const row of rows) {
        const target = Math.max(row.base - cutAbove, prevBottom);
        row.offset = Math.abs(target - row.base) < 0.5 ? 0 : target - row.base;
        prevBottom = target + row.height;
        cutAbove += row.cut;
        totalCut += row.cut;
      }

      /* 再写：只动 translate，不动 transform */
      for (const row of rows) {
        if (row.offset) {
          row.li.style.translate = '0 ' + row.offset + 'px';
          row.li.classList.add('xqb-shifted');
        } else {
          if (row.li.style.translate) row.li.style.translate = '';
          row.li.classList.remove('xqb-shifted');
        }
      }

      /* ul 的 height 是 X 按全部帖子算出来的占位高度。条目藏掉后高度变 0，
         但占位不跟着缩就会在页面底部留下大片空白，所以把扣掉的总高度也从
         ul 上减掉。X 滚动时会重写这个 height：当前值不等于我们上次写的值时，
         就把它当成 X 的新基准，再重新扣一次，不跟 X 打架。 */
      const inlineH = parseFloat(ul.style.height || '') || 0;
      let rec = listHeights.get(ul);
      if (!rec) {
        rec = { base: inlineH, adjusted: inlineH };
        listHeights.set(ul, rec);
      } else if (Math.abs(inlineH - rec.adjusted) > 1) {
        rec.base = inlineH;
        rec.adjusted = inlineH;
      }
      const targetH = Math.max(0, Math.round(rec.base - totalCut));
      if (Math.abs(inlineH - targetH) >= 1) {
        ul.style.height = targetH + 'px';
        rec.adjusted = targetH;
        ul.classList.add('xqb-squeezed');
      } else if (!totalCut && ul.classList.contains('xqb-squeezed')) {
        ul.classList.remove('xqb-squeezed');
      }
    }
  }

  function scheduleSqueeze() {
    if (squeezeScheduled) return;
    squeezeScheduled = true;
    const run = () => {
      if (!squeezeScheduled) return;
      squeezeScheduled = false;
      if (squeezeTimer) {
        clearTimeout(squeezeTimer);
        squeezeTimer = 0;
      }
      squeezeLists();
    };
    /* rAF 让「藏起来」和「扣高度」落在同一帧，不会先闪一下空白再跳；
       后台/被遮挡的窗口里 rAF 可能不跑，用定时器兜底 */
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    squeezeTimer = setTimeout(run, 60);
  }

  function startObserving() {
    const target = document.body || document.documentElement;
    if (!target) return;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type !== 'childList') continue;
        for (const node of record.addedNodes) {
          if (node.nodeType === 1) scheduleScan(node);
        }
      }
    });
    observer.observe(target, { childList: true, subtree: true });
  }

  /* ---------------- 点击 → 屏蔽 ---------------- */

  function cardOf(el) {
    return (el && el.closest && (el.closest(SEL_TWEET) || el.closest(SEL_CELL))) || null;
  }

  async function onButtonClick(ev) {
    ev.preventDefault();
    ev.stopPropagation();

    const btn = ev.currentTarget;
    if (btn.dataset.state === 'working' || btn.dataset.state === 'done') return;

    /* 虚拟列表会复用 DOM：点击时重新认一次人，避免按钮指向上一屏的作者 */
    const card = cardOf(btn);
    const author = card ? findAuthor(card) : null;
    const handle = ((author && author.handle) || btn.dataset.handle || '').toLowerCase();
    if (!handle) return;

    if (settings.confirm && btn.dataset.state !== 'armed') {
      ui.setButtonState(btn, 'armed', '确认屏蔽');
      clearTimeout(btn.__xqbArm);
      btn.__xqbArm = setTimeout(() => {
        if (btn.dataset.state === 'armed') ui.setButtonState(btn, 'idle', '屏蔽');
      }, 3000);
      return;
    }
    clearTimeout(btn.__xqbArm);
    await doBlock(handle, btn);
  }

  function cleanHandle(handle) {
    return String(handle || '')
      .replace(/^@/, '')
      .trim()
      .toLowerCase();
  }

  /* 真正执行并更新本地状态 / 历史。按钮和 agent 批量接口共用这一层，不弹提示条。 */
  async function blockUser(handle) {
    const key = cleanHandle(handle);
    const result = await api.block(key);
    if (result.ok) {
      blocked.add(key);
      applyState(key);
      remember({ handle: key, at: Date.now(), action: 'block' });
    }
    return result;
  }

  async function unblockUser(handle) {
    const key = cleanHandle(handle);
    const result = await api.unblock(key);
    if (result.ok) {
      blocked.delete(key);
      applyState(key);
      remember({ handle: key, at: Date.now(), action: 'unblock' });
    }
    return result;
  }

  async function doBlock(handle, btn) {
    ui.setButtonState(btn, 'working', '屏蔽中…');
    const result = await blockUser(handle);

    if (result.ok) {
      const key = cleanHandle(handle);
      ui.toast({
        text: '已屏蔽 @' + key,
        actionLabel: '撤销',
        onAction: () => doUnblock(key)
      });
      if (result.via !== 'rest') console.info('[x-quick-block] 通过备用通道成功：', result.via);
    } else {
      if (btn.isConnected) ui.setButtonState(btn, 'idle', '屏蔽');
      ui.toast({
        text: '屏蔽 @' + cleanHandle(handle) + ' 失败：' + result.message,
        type: 'error',
        timeout: 10000
      });
      console.warn('[x-quick-block] 屏蔽失败', result);
    }
  }

  async function doUnblock(handle) {
    const key = cleanHandle(handle);
    ui.toast({ text: '正在撤销对 @' + key + ' 的屏蔽…', timeout: 1800 });
    const result = await unblockUser(key);
    if (result.ok) {
      ui.toast({ text: '已撤销对 @' + key + ' 的屏蔽' });
    } else {
      ui.toast({ text: '撤销失败：' + result.message, type: 'error', timeout: 8000 });
    }
  }

  /* ---------------- 点击 → 静音 ---------------- */

  async function onMuteClick(ev) {
    ev.preventDefault();
    ev.stopPropagation();

    const btn = ev.currentTarget;
    if (btn.dataset.state === 'working' || btn.dataset.state === 'done') return;

    /* 和屏蔽一样：点击时重新认一次人，避免虚拟列表复用 DOM 指错人 */
    const card = cardOf(btn);
    const author = card ? findAuthor(card) : null;
    const handle = ((author && author.handle) || btn.dataset.handle || '').toLowerCase();
    if (!handle) return;
    await doMute(handle, btn);
  }

  async function muteUser(handle) {
    const key = cleanHandle(handle);
    const result = await api.mute(key);
    if (result.ok) {
      muted.add(key);
      applyState(key);
      remember({ handle: key, at: Date.now(), action: 'mute' });
    }
    return result;
  }

  async function unmuteUser(handle) {
    const key = cleanHandle(handle);
    const result = await api.unmute(key);
    if (result.ok) {
      muted.delete(key);
      applyState(key);
      remember({ handle: key, at: Date.now(), action: 'unmute' });
    }
    return result;
  }

  async function doMute(handle, btn) {
    ui.setMuteButtonState(btn, 'working');
    const result = await muteUser(handle);

    if (result.ok) {
      const key = cleanHandle(handle);
      ui.toast({
        text: '已静音 @' + key,
        actionLabel: '撤销',
        onAction: () => doUnmute(key)
      });
      if (result.via !== 'rest') console.info('[x-quick-block] 通过备用通道成功：', result.via);
    } else {
      if (btn.isConnected) ui.setMuteButtonState(btn, 'idle');
      ui.toast({
        text: '静音 @' + cleanHandle(handle) + ' 失败：' + result.message,
        type: 'error',
        timeout: 10000
      });
      console.warn('[x-quick-block] 静音失败', result);
    }
  }

  async function doUnmute(handle) {
    const key = cleanHandle(handle);
    ui.toast({ text: '正在撤销对 @' + key + ' 的静音…', timeout: 1800 });
    const result = await unmuteUser(key);
    if (result.ok) {
      ui.toast({ text: '已撤销对 @' + key + ' 的静音' });
    } else {
      ui.toast({ text: '撤销静音失败：' + result.message, type: 'error', timeout: 8000 });
    }
  }

  /* 屏蔽 / 静音都只是本地先把这条内容收起来：两种状态任一存在就保持隐藏 */
  function applyState(key) {
    for (const card of document.querySelectorAll('[data-xqb-card="' + key + '"]')) {
      const li = card.closest('li');
      if (li) rememberHeight(li);
      card.classList.toggle('xqb-hidden', blocked.has(key) || muted.has(key));
    }
    for (const btn of document.querySelectorAll('.xqb-btn[data-handle="' + key + '"]')) {
      const on = blocked.has(key);
      ui.setButtonState(btn, on ? 'done' : 'idle', on ? '已屏蔽' : '屏蔽');
    }
    for (const btn of document.querySelectorAll('.xqb-mute[data-handle="' + key + '"]')) {
      ui.setMuteButtonState(btn, muted.has(key) ? 'done' : 'idle');
    }
    scheduleSqueeze();
    /* 多列瀑布流不归 squeezeLists 管，显式触发一次重排，不依赖 ResizeObserver 时机 */
    if (layout) layout.scheduleUpdate();
  }

  /* ---------------- 本地历史（弹窗里能撤销） ---------------- */

  let historyCache = [];

  function remember(entry) {
    historyCache = [entry].concat(historyCache).slice(0, 200);
    try {
      chrome.storage.local.set({ 'xqb.history': historyCache });
    } catch (_) {
      /* ignore */
    }
  }

  /* ---------------- 设置 ---------------- */

  function applySettings(patch) {
    if (patch && typeof patch === 'object') {
      if ('enabled' in patch) settings.enabled = patch.enabled !== false;
      if ('confirm' in patch) settings.confirm = Boolean(patch.confirm);
      if ('langFilter' in patch) settings.langFilter = lang.normalize(patch.langFilter);
      if ('gifDownload' in patch && gif) settings.gifDownload = gif.normalize(patch.gifDownload);
      if ('layout' in patch && layout) settings.layout = layout.normalize(patch.layout);
    }
    document.documentElement.dataset.xqbEnabled = settings.enabled ? '1' : '0';
    if (gif) gif.configure(settings.gifDownload);
    /* 先全量扫描（套好语言隐藏），再算双栏布局，避免已隐藏卡片占位 */
    scanAll();
    if (layout) layout.configure(settings.layout);
  }

  try {
    chrome.storage.local.get(['xqb.settings', 'xqb.history']).then((bag) => {
      applySettings(bag['xqb.settings']);
      if (Array.isArray(bag['xqb.history'])) historyCache = bag['xqb.history'];
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes['xqb.settings']) applySettings(changes['xqb.settings'].newValue);
      if (changes['xqb.history'] && Array.isArray(changes['xqb.history'].newValue)) {
        historyCache = changes['xqb.history'].newValue;
      }
    });
  } catch (_) {
    applySettings({});
  }

  /* ---------------- 弹窗通信 ---------------- */

  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (layout && layout.isPaneFrame()) return undefined;
      if (!msg || typeof msg.type !== 'string') return undefined;
      if (msg.type === 'xqb:state') {
        sendResponse({
          ok: true,
          creds: creds.describe(),
          blocked: blocked.size,
          muted: muted.size,
          lang: lang.summary(),
          gif: gif ? gif.summary() : null,
          layout: layout ? layout.summary() : null
        });
        return undefined;
      }
      if (msg.type === 'xqb:unblock' && msg.handle) {
        doUnblock(msg.handle).then(() => sendResponse({ ok: true }));
        return true; // 异步回复
      }
      if (msg.type === 'xqb:unmute' && msg.handle) {
        doUnmute(msg.handle).then(() => sendResponse({ ok: true }));
        return true;
      }
      return undefined;
    });
  } catch (_) {
    /* ignore */
  }

  /* ---------------- 给 agent 接口用的宿主能力 ---------------- */

  XBLK.host = {
    findAuthor,
    ownText,
    statusIdOf,
    inQuote,
    inQuotedLink,
    isRepostShell,
    isCell,
    cardOf,
    cleanHandle,
    isBlocked: (handle) => blocked.has(cleanHandle(handle)),
    isMuted: (handle) => muted.has(cleanHandle(handle)),
    blockedCount: () => blocked.size,
    mutedCount: () => muted.size,
    blockedHandles: () => Array.from(blocked),
    mutedHandles: () => Array.from(muted),
    block: blockUser,
    unblock: unblockUser,
    mute: muteUser,
    unmute: unmuteUser,
    settings: () => ({
      enabled: settings.enabled,
      confirm: settings.confirm,
      langFilter: lang.normalize(settings.langFilter),
      gifDownload: gif ? gif.normalize(settings.gifDownload) : { enabled: true, format: 'gif' },
      layout: layout ? layout.normalize(settings.layout) : { columns: 1, preview: false, previewWidth: 0 }
    }),
    toast: ui.toast,
    scanAll
  };

  /* ---------------- 启动 ---------------- */

  startObserving();
  scanAll();

  let lastHref = location.href;
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      needsFullScan = true;
      scheduleScan(null);
      if (layout) layout.scheduleUpdate();
    }
  }, 800);

  /* 一些卡片是「懒挂载」的，兜底低频全量扫一遍（语言过滤也依赖这次扫描）。
     后台标签页不扫，回到前台再补一次 */
  setInterval(() => {
    if (document.hidden) return;
    scanAll();
  }, 4000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) scanAll();
  });

  /* X 滚动时会把 translateY 重写回去，但偏移现在写在 translate 上，X 改 transform
     不会覆盖它，所以不用再监听 scroll。只保留 resize：列宽变化会改高度 */
  window.addEventListener('resize', scheduleSqueeze, { passive: true });

  window.addEventListener('pagehide', () => {
    /* 不清理 DOM，X 会自己回收 */
  });
})();


