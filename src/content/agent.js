/*
 * Agent 接口（隔离世界）。
 *
 * 把「导出当前页面评论区」和「批量屏蔽 / 静音」做成稳定的命令，供
 * src/page.api.js（MAIN world）通过 window.postMessage 调用，最终暴露成
 * 页面里的 window.XQB：
 *
 *   await XQB.exportComments({ depth: 1, maxPerLevel: 100 })
 *   await XQB.blockUsers(['@alice', 'bob'])
 *   await XQB.blockCommenters({ depth: 1 })
 *
 * 所有请求仍然用浏览器自己的登录态（creds.js 抄到的 authorization + ct0），
 * 和手动点「屏蔽」走同一条 X 接口；不新增任何权限，也不向第三方发送数据。
 */
(() => {
  'use strict';

  const XBLK = (globalThis.XBLK = globalThis.XBLK || {});
  const host = XBLK.host;
  if (!host) return;

  const TAG = '__xblk_api';
  const VERSION = '1.4.0';
  const ACTION_LABEL = { block: '屏蔽', unblock: '撤销屏蔽', mute: '静音', unmute: '撤销静音' };
  /* 完整链接里的这些路径不是用户名（裸 handle 不受影响，用户明确写了就照用） */
  const URL_RESERVED = new Set([
    'i', 'home', 'explore', 'notifications', 'messages', 'search', 'settings', 'compose',
    'hashtag', 'share', 'intent', 'login', 'logout', 'signup', 'tos', 'privacy', 'about'
  ]);

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function clampInt(value, fallback, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.floor(n)));
  }

  function limitOf(value, fallback) {
    if (value === undefined || value === null || value === '') return fallback;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
  }

  /* ---------------- 输入归一化 ---------------- */

  /**
   * 接受数组 / 字符串（换行、逗号、空格分隔）/ 对象数组。
   * 每一项可以是 '@Alice'、'Alice'、'https://x.com/Alice/status/1'、{ handle }。
   */
  function handlesFrom(input) {
    const out = [];
    const seen = new Set();

    const push = (raw) => {
      let value = String(raw == null ? '' : raw).trim();
      if (!value) return;
      const mention = value.match(/@([A-Za-z0-9_]{1,15})/);
      if (mention) {
        value = mention[1];
      } else {
        const url = /(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})(?:\/|$)/i.exec(value);
        if (url) {
          value = url[1];
          if (URL_RESERVED.has(value.toLowerCase())) return;
        }
      }
      value = value.replace(/^@/, '').trim();
      if (!/^[A-Za-z0-9_]{1,15}$/.test(value)) return;
      const key = value.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(key);
    };

    if (Array.isArray(input)) {
      for (const item of input) {
        if (item && typeof item === 'object') push(item.handle || item.screen_name || item.username);
        else push(item);
      }
    } else if (input && typeof input === 'object') {
      /* 允许直接喂 exportComments() 的结果 */
      if (Array.isArray(input.handles)) {
        input.handles.forEach(push);
      } else if (Array.isArray(input.comments)) {
        input.comments.forEach((item) => push(item && (item.handle || item.screen_name || item.username)));
      } else {
        push(input.handle || input.screen_name || input.username);
      }
    } else {
      String(input || '')
        .split(/[\s,，;；]+/)
        .forEach(push);
    }
    return out;
  }

  /* ---------------- 从 DOM 提取一条帖子 / 评论 ---------------- */

  function statusIdFromLocation() {
    const m = /\/(?:[^/]+)\/status\/(\d+)/.exec(location.pathname);
    return m ? m[1] : '';
  }

  /* 引用框、转帖外壳都跳过，只留真正的内容卡片 */
  function collectCards() {
    const out = [];
    for (const card of document.querySelectorAll('article')) {
      if (host.inQuote(card)) continue;
      if (host.isRepostShell(card)) continue;
      out.push(card);
    }
    return out;
  }

  /* 树深度：X 目前把回复平铺在同一个列表里，所以通常都是 1；
     万一以后把子回复嵌进 article，这里会跟着变深。转帖外壳不算一层。 */
  function levelOf(card) {
    let level = 1;
    let node = card.parentElement;
    while (node && node !== document.body) {
      if (node.tagName === 'ARTICLE' && !host.inQuote(node) && !host.isRepostShell(node)) {
        level += 1;
      }
      node = node.parentElement;
    }
    return level;
  }

  function timeOf(card) {
    for (const el of card.querySelectorAll('time[datetime]')) {
      if (el.closest('article') !== card || host.inQuote(el) || host.inQuotedLink(el, card)) continue;
      return el.getAttribute('datetime') || '';
    }
    return '';
  }

  function urlOf(card, handle, id) {
    let fallback = '';
    for (const link of card.querySelectorAll('a[href*="/status/"]')) {
      if (link.closest('article') !== card || host.inQuote(link) || host.inQuotedLink(link, card)) continue;
      const m = /\/([^/?#]+)\/status\/(\d+)/.exec(link.getAttribute('href') || '');
      if (!m) continue;
      const url = new URL('/' + m[1] + '/status/' + m[2], location.origin).href;
      if (link.querySelector('time')) return url;
      if (!fallback) fallback = url;
    }
    if (fallback) return fallback;
    if (id) return location.origin + '/' + (handle || 'i') + '/status/' + id;
    return '';
  }

  function hiddenByOf(card) {
    const out = [];
    if (card.classList.contains('xqb-hidden')) out.push('block');
    if (card.classList.contains('xqb-lang-hidden')) out.push('lang');
    return out;
  }

  function buildItem(card, options) {
    const author = host.findAuthor(card) || {};
    const handle = (author.handle || '').toLowerCase();
    const id = host.statusIdOf(card) || '';
    const lang = XBLK.lang ? XBLK.lang.detect(card) : '';
    const translated = XBLK.lang ? Boolean(XBLK.lang.translation(card).translated) : false;
    return {
      id,
      url: urlOf(card, handle, id),
      handle,
      name: (author.nameText || '').replace(/\s+/g, ' ').trim(),
      text: options && options.includeText === false ? '' : host.ownText(card),
      time: timeOf(card),
      lang,
      translated,
      level: levelOf(card),
      hidden: hiddenByOf(card),
      blocked: host.isBlocked(handle),
      muted: host.isMuted(handle)
    };
  }

  function itemKey(item) {
    if (item.id) return 'id:' + item.id;
    return 'x:' + item.handle + '|' + item.time + '|' + item.text.slice(0, 80);
  }

  function normalizeOptions(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const depth = opts.maxDepth !== undefined ? opts.maxDepth : opts.depth;
    const perLevel = opts.maxPerLevel !== undefined ? opts.maxPerLevel : opts.perLevel;
    return {
      scope: opts.scope === 'page' || opts.scope === 'thread' ? opts.scope : 'auto',
      includeRoot: opts.includeRoot !== false,
      includeHidden: opts.includeHidden !== false,
      includeText: opts.includeText !== false,
      maxDepth: limitOf(depth, Infinity),
      maxPerLevel: limitOf(perLevel, Infinity),
      maxComments: limitOf(opts.maxComments, Infinity),
      scroll: opts.scroll === true || opts.scroll === 'auto',
      maxScrolls: clampInt(opts.maxScrolls, 20, 1, 200),
      settleMs: clampInt(opts.settleMs, 900, 150, 5000)
    };
  }

  function resolveMode(opts) {
    const rootId = statusIdFromLocation();
    if (opts.scope === 'page') return { mode: 'page', rootId: '' };
    if (rootId) return { mode: 'thread', rootId };
    return opts.scope === 'thread' ? { mode: 'thread', rootId: '' } : { mode: 'page', rootId: '' };
  }

  function snapshot(mode, rootId) {
    const cards = collectCards();
    let rootCard = null;
    if (mode === 'thread') {
      rootCard = rootId ? cards.find((card) => host.statusIdOf(card) === rootId) || null : cards[0] || null;
    }
    return {
      rootCard,
      cards: rootCard ? cards.filter((card) => card !== rootCard) : cards
    };
  }

  function applyLimits(items, opts) {
    const out = [];
    const perLevel = new Map();
    let byDepth = 0;
    let byLevel = 0;
    let byTotal = 0;

    for (const item of items) {
      if (item.level > opts.maxDepth) {
        byDepth += 1;
        continue;
      }
      if (out.length >= opts.maxComments) {
        byTotal += 1;
        continue;
      }
      const count = perLevel.get(item.level) || 0;
      if (count >= opts.maxPerLevel) {
        byLevel += 1;
        continue;
      }
      perLevel.set(item.level, count + 1);
      out.push(item);
    }

    return { items: out, truncated: { depth: byDepth, perLevel: byLevel, total: byTotal } };
  }

  /**
   * 导出当前页面。在帖子详情页导出「主帖 + 本帖下的评论」；
   * 在时间线等其他页面则把当前 DOM 里的帖子当作平铺列表导出。
   */
  async function exportComments(options) {
    const opts = normalizeOptions(options);
    const { mode, rootId } = resolveMode(opts);
    const collected = new Map();
    let rootItem = null;
    let scrollRounds = 0;
    const startY = window.scrollY;

    const absorb = (snap) => {
      for (const card of snap.cards) {
        const item = buildItem(card, opts);
        const key = itemKey(item);
        if (!collected.has(key)) collected.set(key, item);
      }
    };

    const first = snapshot(mode, rootId);
    if (first.rootCard) rootItem = buildItem(first.rootCard, opts);
    absorb(first);

    if (opts.scroll && mode === 'thread' && first.rootCard) {
      let stable = 0;
      for (let round = 0; round < opts.maxScrolls; round += 1) {
        const before = collected.size;
        window.scrollTo(0, document.documentElement.scrollHeight || document.body.scrollHeight);
        await sleep(opts.settleMs);
        absorb(snapshot(mode, rootId));
        scrollRounds += 1;
        if (collected.size === before) stable += 1;
        else stable = 0;
        if (stable >= 2) break;
      }
      window.scrollTo(0, startY);
      await sleep(120);
    }

    const all = Array.from(collected.values());
    const hiddenSkipped = opts.includeHidden ? 0 : all.filter((item) => item.hidden.length > 0).length;
    const visible = opts.includeHidden ? all : all.filter((item) => item.hidden.length === 0);
    const limited = applyLimits(visible, opts);
    const comments = limited.items;

    const handles = [];
    const seenHandles = new Set();
    const levels = {};
    for (const item of comments) {
      levels[item.level] = (levels[item.level] || 0) + 1;
      if (!item.handle || seenHandles.has(item.handle)) continue;
      seenHandles.add(item.handle);
      handles.push(item.handle);
    }

    return {
      ok: true,
      version: VERSION,
      page: {
        url: location.href,
        title: document.title,
        mode,
        statusId: rootId || null
      },
      post: rootItem && opts.includeRoot ? rootItem : null,
      comments,
      handles,
      stats: {
        scanned: all.length + (rootItem ? 1 : 0),
        exported: comments.length,
        uniqueHandles: handles.length,
        levels,
        truncated: limited.truncated,
        hiddenSkipped,
        scrollRounds
      }
    };
  }

  /* ---------------- 批量屏蔽 / 静音 ---------------- */

  function normalizeBatchOptions(options) {
    const opts = options && typeof options === 'object' ? options : {};
    return {
      dryRun: opts.dryRun === true,
      concurrency: clampInt(opts.concurrency, 1, 1, 4),
      gapMs: clampInt(opts.gapMs, 800, 0, 60000),
      limit: limitOf(opts.limit, Infinity),
      skipAlready: opts.skipAlready !== false,
      stopOnRateLimit: opts.stopOnRateLimit !== false,
      toast: opts.toast !== false
    };
  }

  async function runBatch(input, options, action) {
    const handles = handlesFrom(input);
    const opts = normalizeBatchOptions(options);
    const report = {
      ok: true,
      action,
      dryRun: opts.dryRun,
      handles,
      summary: {
        requested: handles.length,
        queued: 0,
        processed: 0,
        succeeded: 0,
        skipped: 0,
        failed: 0,
        notProcessed: 0,
        stopped: ''
      },
      results: []
    };

    const queue = [];
    for (const handle of handles) {
      if (queue.length >= opts.limit) break;
      if (opts.skipAlready && action === 'block' && host.isBlocked(handle)) {
        report.results.push({ handle, ok: true, skipped: true, message: '之前已经屏蔽过' });
        report.summary.skipped += 1;
        continue;
      }
      if (opts.skipAlready && action === 'mute' && host.isMuted(handle)) {
        report.results.push({ handle, ok: true, skipped: true, message: '之前已经静音过' });
        report.summary.skipped += 1;
        continue;
      }
      queue.push(handle);
    }
    report.summary.queued = queue.length;

    if (opts.dryRun) {
      for (const handle of queue) report.results.push({ handle, ok: true, dryRun: true });
      report.summary.processed = queue.length;
      report.summary.succeeded = queue.length;
      return report;
    }

    let cursor = 0;
    let stopped = false;

    const worker = async () => {
      while (!stopped && cursor < queue.length) {
        const handle = queue[cursor];
        cursor += 1;
        report.summary.processed += 1;

        let result;
        try {
          result = await host[action](handle);
        } catch (err) {
          result = { ok: false, message: (err && err.message) || String(err) };
        }

        if (result && result.ok) {
          report.summary.succeeded += 1;
          report.results.push({ handle, ok: true, via: result.via || '', message: result.message || '' });
          console.info(
            '[x-quick-block] ' + ACTION_LABEL[action] + ' ' + report.summary.processed + '/' + queue.length + ' @' + handle + ' ✓'
          );
        } else {
          report.summary.failed += 1;
          const message = (result && result.message) || '未知错误';
          report.results.push({ handle, ok: false, message });
          console.warn(
            '[x-quick-block] ' + ACTION_LABEL[action] + ' ' + report.summary.processed + '/' + queue.length + ' @' + handle + ' ✗ ' + message
          );
          if (opts.stopOnRateLimit && /429|限流|rate.?limit/i.test(message)) {
            stopped = true;
            report.summary.stopped = 'rate-limit';
          }
        }

        if (opts.gapMs && !stopped) {
          await sleep(opts.gapMs + Math.floor(Math.random() * 200));
        }
      }
    };

    const workers = [];
    const count = Math.min(opts.concurrency, queue.length);
    for (let i = 0; i < count; i += 1) workers.push(worker());
    await Promise.all(workers);

    report.summary.notProcessed = Math.max(0, queue.length - report.summary.processed);

    if (opts.toast) {
      const s = report.summary;
      const prefix = opts.dryRun ? '试运行' : ACTION_LABEL[action];
      const parts = ['成功 ' + s.succeeded];
      if (s.skipped) parts.push('跳过 ' + s.skipped);
      if (s.failed) parts.push('失败 ' + s.failed);
      if (s.notProcessed) parts.push('未处理 ' + s.notProcessed);
      host.toast({
        text: prefix + '完成：' + parts.join('，'),
        type: s.failed && !s.succeeded ? 'error' : 'info',
        timeout: 8000
      });
    }

    return report;
  }

  /**
   * 一步到位：导出本帖评论 → 去重用户 → 批量屏蔽（默认跳过主帖作者）。
   */
  async function blockCommenters(options) {
    const opts = options && typeof options === 'object' ? options : {};
    const action = opts.action === 'mute' ? 'mute' : 'block';
    const data = await exportComments(opts);

    /* 防误操作：在首页 / 搜索页调用时，导出的是整屏时间线作者，不是“本帖评论” */
    if (data.page.mode !== 'thread' && opts.allowPage !== true) {
      throw new Error(
        'blockCommenters 需要帖子详情页（URL 里有 /status/<id>）：当前页面不是。' +
          '如果确实要处理当前列表里的所有作者，请传 allowPage: true。'
      );
    }

    const exclude = new Set(handlesFrom(opts.excludeHandles));
    if (opts.includeAuthor !== true && data.post && data.post.handle) exclude.add(data.post.handle);

    const handles = data.handles.filter((handle) => !exclude.has(handle));
    const report = await runBatch(handles, opts, action);
    return { ...report, export: data.stats, handles };
  }

  /* ---------------- 命令表 ---------------- */

  async function status() {
    return {
      ok: true,
      version: VERSION,
      page: {
        url: location.href,
        statusId: statusIdFromLocation() || null,
        cards: collectCards().length
      },
      creds: XBLK.creds ? XBLK.creds.describe() : null,
      blocked: host.blockedCount(),
      muted: host.mutedCount(),
      settings: host.settings()
    };
  }

  const HELP = [
    'window.XQB —— X 一键屏蔽的 agent / 控制台接口',
    '',
    'XQB.status()',
    '  查看登录凭据、当前页面和本地已屏蔽 / 静音数量。',
    '',
    'XQB.exportComments(options?)',
    '  导出当前页面评论区，返回 { post, comments, handles, stats }。',
    '  options.scope        "auto" | "thread" | "page"，默认 auto',
    '  options.depth        最多导出几层，默认不限（X 回复列表通常是平铺的 1 层）',
    '  options.maxPerLevel  每一层最多导出多少条，默认不限',
    '  options.maxComments  总共最多导出多少条，默认不限',
    '  options.includeRoot  是否带上主帖，默认 true',
    '  options.includeHidden 是否包含被语言过滤 / 屏蔽隐藏的卡片，默认 true',
    '  options.scroll       true 时自动向下滚动加载更多评论，结束后恢复滚动位置',
    '  options.maxScrolls   自动滚动的最大轮数，默认 20',
    '',
    'XQB.blockUsers(handles, options?)',
    'XQB.unblockUsers(handles, options?)',
    'XQB.muteUsers(handles, options?)',
    'XQB.unmuteUsers(handles, options?)',
    '  handles 可以是数组或换行 / 逗号分隔的字符串，支持 "@name"、完整主页链接，',
    '  也可以直接传 exportComments() 的返回值。',
    '  options.dryRun       只演练，不发请求，默认 false',
    '  options.concurrency  并发数 1–4，默认 1',
    '  options.gapMs        每次请求之间的间隔，默认 800ms',
    '  options.limit        最多处理多少个，默认不限',
    '  options.skipAlready  已经屏蔽 / 静音过的跳过，默认 true',
    '',
    'XQB.blockCommenters(options?)',
    '  一步完成：导出本帖评论 → 去重 → 批量屏蔽（默认跳过主帖作者）。',
    '  只在帖子详情页（URL 里有 /status/<id>）生效；在时间线 / 搜索页会拒绝。',
    '  options.action       "block"（默认）或 "mute"',
    '  options.includeAuthor true 时连主帖作者一起处理',
    '  options.allowPage    true 时允许在非详情页处理当前列表的全部作者',
    '  其余参数同 exportComments / blockUsers。',
    '',
    'XQB.call(command, args?, timeoutMs?)',
    '  直接调用底层命令；XQB.help() 再次显示这份说明。'
  ].join('\n');

  const COMMANDS = {
    ping: async () => ({ pong: true, version: VERSION, url: location.href }),
    help: async () => HELP,
    status: () => status(),
    exportComments: (args) => exportComments(args),
    blockUsers: (args) => runBatch(args.handles, args.options, 'block'),
    unblockUsers: (args) => runBatch(args.handles, args.options, 'unblock'),
    muteUsers: (args) => runBatch(args.handles, args.options, 'mute'),
    unmuteUsers: (args) => runBatch(args.handles, args.options, 'unmute'),
    blockCommenters: (args) => blockCommenters(args)
  };

  /* ---------------- 给 MAIN world 的 postMessage 桥 ---------------- */

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data[TAG] !== 'req') return;
    const { id, command } = event.data;
    const args = event.data.args || {};
    const handler = COMMANDS[command];

    const reply = (payload) => {
      try {
        window.postMessage({ [TAG]: 'res', id, ...payload }, location.origin);
      } catch (_) {
        /* 页面已卸载，忽略 */
      }
    };

    if (!handler) {
      reply({ ok: false, error: '未知命令：' + command });
      return;
    }

    Promise.resolve()
      .then(() => handler(args))
      .then((data) => reply({ ok: true, data }))
      .catch((err) => reply({ ok: false, error: (err && err.message) || String(err) }));
  });

  XBLK.agent = {
    version: VERSION,
    exportComments,
    blockUsers: (handles, options) => runBatch(handles, options, 'block'),
    unblockUsers: (handles, options) => runBatch(handles, options, 'unblock'),
    muteUsers: (handles, options) => runBatch(handles, options, 'mute'),
    unmuteUsers: (handles, options) => runBatch(handles, options, 'unmute'),
    blockCommenters,
    status,
    help: () => HELP
  };
})();
