/*
 * X GIF 下载：
 *
 * X 上的 GIF 实际以无声循环 MP4 存在 video.twimg.com/tweet_video/<id>.mp4，
 * 封面图在 pbs.twimg.com/tweet_video_thumb/<id>.jpg。
 *
 * 识别路径（由稳到兜底）：
 *   1. <video> / <source> 的 src/currentSrc 直接带 video.twimg.com/tweet_video/<id>.mp4；
 *   2. <video poster> 或懒加载 <img src> 带 pbs.twimg.com/tweet_video_thumb/<id> → 映射到 tweet_video/<id>.mp4；
 *   3. hook.main.js 从 X 的 GraphQL 响应里被动抄到的 animated_gif 映射（按 thumbId 或 statusId 查表）。
 *
 * 下载流程：
 *   - 按钮浮在 GIF 画面右上角（不挤作者行，引用推文里的 GIF 也能下）；
 *   - 支持两种格式：默认纯本地转成真 .gif（gif-encoder.js），弹窗里可切换为原始 .mp4；
 *   - 跨域拉取走 background.js 的白名单代拉（仅允许 video/pbs.twimg.com），不经过任何第三方服务器。
 */
(() => {
  'use strict';

  const XBLK = (globalThis.XBLK = globalThis.XBLK || {});

  const TAG = '__XBLK_PAGE__';
  const TWEET_VIDEO_RE = /https?:\/\/video\.twimg\.com\/(?:tweet_video|dm_gif)\/([A-Za-z0-9_-]+)\.mp4(?:\?[^"'\s]*)?/i;
  const TWEET_THUMB_RE = /https?:\/\/pbs\.twimg\.com\/tweet_video_thumb\/([A-Za-z0-9_-]+)(?:\.[a-z0-9]+)?(?:\?[^"'\s]*)?/i;
  const VIDEO_HOST_SEL = '[data-testid="videoPlayer"], [data-testid="videoComponent"], [data-testid="tweetPhoto"]';
  const HANDLE_RE = /^\/([A-Za-z0-9_]{1,15})(?:\/|$)/;
  const DURATION_RE = /^\d{1,2}:\d{2}(?::\d{2})?$/;

  const MAX_DIM = 500;
  const MAX_FRAMES = 140;
  const DEFAULT_FPS = 15;

  const DOWNLOAD_ICON =
    '<svg class="xqb-gif-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path fill="currentColor" d="M12 3a1 1 0 0 1 1 1v9.59l3.3-3.3a1 1 0 1 1 1.4 1.42l-5 5a1 1 0 0 1-1.4 0l-5-5a1 1 0 1 1 1.4-1.42l3.3 3.3V4a1 1 0 0 1 1-1Zm-7 15a1 1 0 0 1 1 1v1h12v-1a1 1 0 1 1 2 0v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1Z"/>' +
    '</svg>';

  /* 从 hook.main.js 被动学到的 GIF 地址表 */
  const byThumbId = new Map(); // thumbId -> mp4Url
  const byStatusId = new Map(); // statusId -> mp4Url[]
  let currentSettings = { enabled: true, format: 'gif' };
  let customSaver = null;

  /* ---------------- 设置归一化 ---------------- */

  function normalize(cfg) {
    if (!cfg || typeof cfg !== 'object') return { enabled: true, format: 'gif' };
    return {
      enabled: cfg.enabled !== false,
      format: cfg.format === 'mp4' ? 'mp4' : 'gif'
    };
  }

  function active(cfg) {
    return normalize(cfg).enabled;
  }

  function formatOf(cfg) {
    return normalize(cfg).format;
  }

  function configure(cfg) {
    currentSettings = normalize(cfg);
    document.documentElement.dataset.xqbGif = currentSettings.enabled ? '1' : '0';
    for (const btn of document.querySelectorAll('.xqb-gif-btn')) {
      if (btn.dataset.state !== 'working') syncButtonIdle(btn);
    }
  }

  /* ---------------- 接收 hook.main.js 抄到的 GIF 媒体 ---------------- */

  function rememberMedia(items) {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item || typeof item.mp4 !== 'string') continue;
      const m = TWEET_VIDEO_RE.exec(item.mp4);
      if (!m) continue;
      const mp4 = m[0];
      const thumbId = String(item.thumbId || m[1] || '').trim();
      if (thumbId) byThumbId.set(thumbId, mp4);
      const statusId = String(item.statusId || '').trim();
      if (statusId) {
        let list = byStatusId.get(statusId);
        if (!list) {
          list = [];
          byStatusId.set(statusId, list);
        }
        if (list.indexOf(mp4) === -1) list.push(mp4);
      }
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.__xblk !== TAG) return;
    if (event.data.kind === 'gif-media') {
      rememberMedia(event.data.payload);
      scan(document);
    }
  });

  /* ---------------- DOM 识别 ---------------- */

  function mp4FromUrl(url) {
    if (!url || typeof url !== 'string') return null;
    const vm = TWEET_VIDEO_RE.exec(url);
    if (vm) return { mp4: vm[0], gifId: vm[1] };
    const tm = TWEET_THUMB_RE.exec(url);
    if (tm) {
      const id = tm[1];
      return {
        mp4: byThumbId.get(id) || 'https://video.twimg.com/tweet_video/' + id + '.mp4',
        gifId: id
      };
    }
    return null;
  }

  function ownStatusId(article) {
    if (!article) return '';
    let fallback = '';
    for (const link of article.querySelectorAll('a[href]')) {
      if (link.closest('article') !== article) continue;
      const m = /\/status\/(\d+)/.exec(link.getAttribute('href') || '');
      if (!m) continue;
      if (link.querySelector('time')) return m[1];
      if (!fallback) fallback = m[1];
    }
    return fallback;
  }

  function ownHandle(article) {
    if (!article) return '';
    for (const link of article.querySelectorAll('a[href]')) {
      if (link.closest('article') !== article) continue;
      const m = HANDLE_RE.exec(link.getAttribute('href') || '');
      if (!m) continue;
      if ((link.textContent || '').trim().charAt(0) === '@') return m[1].toLowerCase();
    }
    return '';
  }

  function hasGifBadge(container) {
    if (!container) return false;
    if (container.querySelector('[aria-label*="GIF" i], [title*="GIF" i]')) return true;
    for (const el of container.querySelectorAll('span, div')) {
      if (el.children.length > 0) continue;
      const txt = (el.textContent || '').trim();
      if (txt === 'GIF') return true;
    }
    return false;
  }

  function hasVideoDuration(container) {
    if (!container) return false;
    for (const el of container.querySelectorAll('span, div, time')) {
      if (el.children.length > 0) continue;
      const txt = (el.textContent || '').trim();
      if (DURATION_RE.test(txt)) return true;
    }
    return false;
  }

  function findMediaHost(mediaEl, article) {
    const known = mediaEl.closest(VIDEO_HOST_SEL);
    if (known && (!article || article.contains(known))) return known;

    let node = mediaEl.parentElement;
    let fallback = node;
    for (let depth = 0; depth < 5 && node && node !== article && node !== document.body; depth += 1) {
      if (node.getAttribute && node.getAttribute('data-slot') === 'embedded-tweet-frame') break;
      const pos = node.style.position || getComputedStyle(node).position;
      if (pos && pos !== 'static') return node;
      node = node.parentElement;
    }
    return fallback || mediaEl.parentElement;
  }

  function resolveVideoGif(video, host, article) {
    /* 1. 直接 src / currentSrc / <source> */
    const urls = [video.getAttribute('src'), video.currentSrc];
    for (const s of video.querySelectorAll('source[src]')) {
      urls.push(s.getAttribute('src'));
    }
    for (const u of urls) {
      const hit = mp4FromUrl(u);
      if (hit) return hit;
    }

    /* 2. poster 里的 tweet_video_thumb */
    const posterHit = mp4FromUrl(video.getAttribute('poster') || video.poster || '');
    if (posterHit) return posterHit;

    /* 3. 同容器内懒加载的 tweet_video_thumb 封面图 */
    if (host) {
      for (const img of host.querySelectorAll('img[src*="tweet_video_thumb/"]')) {
        const imgHit = mp4FromUrl(img.getAttribute('src') || img.src || '');
        if (imgHit) return imgHit;
      }
    }

    /* 4. blob: 视频 + GIF 标记 → 查 GraphQL hook 表 */
    const statusId = ownStatusId(article);
    const cached = statusId ? byStatusId.get(statusId) : null;
    if (cached && cached.length && !hasVideoDuration(host)) {
      if (hasGifBadge(host) || video.loop || cached.length === 1) {
        const hit = mp4FromUrl(cached[0]);
        if (hit) return hit;
      }
    }

    /* 5. 本地/测试环境：带 data-xqb-gif-url 或显式 GIF 标记的同源/blob 视频 */
    const explicit = video.getAttribute('data-xqb-gif-url');
    if (explicit) return { mp4: explicit, gifId: 'local' };

    return null;
  }

  /* ---------------- 浮层按钮 ---------------- */

  function syncButtonIdle(btn) {
    const fmt = currentSettings.format;
    const label = btn.querySelector('.xqb-gif-label');
    if (label) label.textContent = fmt === 'mp4' ? 'MP4' : 'GIF';
    const title =
      fmt === 'mp4'
        ? '下载 GIF（原始 .mp4 视频，可在扩展弹窗切换回 .gif）'
        : '下载为 .gif 动图（纯本地转码，可在扩展弹窗切换为 .mp4）';
    btn.dataset.state = 'idle';
    if (btn.title !== title) btn.title = title;
    btn.setAttribute('aria-label', title);
  }

  function setButtonProgress(btn, text, state) {
    if (!btn || !btn.isConnected) return;
    btn.dataset.state = state || 'working';
    const label = btn.querySelector('.xqb-gif-label');
    if (label) label.textContent = text;
  }

  function stopBubble(ev) {
    ev.preventDefault();
    ev.stopPropagation();
  }

  function createDownloadButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'xqb-gif-btn';
    btn.innerHTML = DOWNLOAD_ICON + '<span class="xqb-gif-label"></span>';
    syncButtonIdle(btn);
    /* 拦截按下与点击事件，防止触发 X 播放/暂停或跳转进帖子详情 */
    btn.addEventListener('pointerdown', stopBubble);
    btn.addEventListener('mousedown', stopBubble);
    btn.addEventListener('click', onDownloadClick);
    return btn;
  }

  function mountHost(host, info, article) {
    if (!host || !host.isConnected) return;
    const pos = host.style.position || getComputedStyle(host).position;
    if (!pos || pos === 'static') host.classList.add('xqb-gif-host');

    let btn = host.querySelector(':scope > .xqb-gif-btn');
    if (!btn) {
      btn = createDownloadButton();
      host.appendChild(btn);
    }
    btn.dataset.mp4 = info.mp4;
    btn.dataset.gifId = info.gifId || '';
    const handle = ownHandle(article);
    const statusId = ownStatusId(article);
    if (handle) btn.dataset.handle = handle;
    else delete btn.dataset.handle;
    if (statusId) btn.dataset.statusId = statusId;
    else delete btn.dataset.statusId;

    if (btn.dataset.state !== 'working' && btn.dataset.state !== 'done') {
      syncButtonIdle(btn);
    }
  }

  /**
   * 扫描指定节点内的所有 GIF（包含主帖和引用推文里的 GIF）。
   */
  function scan(root) {
    const scope = root && root.nodeType === 1 ? root : document;
    const mountedHosts = new Set();

    const videos = scope.matches && scope.matches('video') ? [scope] : Array.from(scope.querySelectorAll('video'));
    for (const video of videos) {
      const article = video.closest('article');
      const host = findMediaHost(video, article);
      if (!host || mountedHosts.has(host)) continue;
      const info = resolveVideoGif(video, host, article);
      if (!info) continue;
      mountedHosts.add(host);
      mountHost(host, info, article);
    }

    const thumbs =
      scope.matches && scope.matches('img[src*="tweet_video_thumb/"]')
        ? [scope]
        : Array.from(scope.querySelectorAll('img[src*="tweet_video_thumb/"]'));
    for (const img of thumbs) {
      const article = img.closest('article');
      const host = findMediaHost(img, article);
      if (!host || mountedHosts.has(host)) continue;
      const info = mp4FromUrl(img.getAttribute('src') || img.src || '');
      if (!info) continue;
      mountedHosts.add(host);
      mountHost(host, info, article);
    }
  }

  /* ---------------- 媒体拉取 ---------------- */

  function base64ToBlob(base64, mime) {
    const bin = atob(base64);
    const len = bin.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime || 'video/mp4' });
  }

  function isLocalOrSameOrigin(url) {
    if (/^(?:blob|data):/i.test(url)) return true;
    try {
      return new URL(url, location.href).origin === location.origin;
    } catch (_) {
      return false;
    }
  }

  async function fetchMediaBlob(url) {
    if (!isLocalOrSameOrigin(url) && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
      try {
        const res = await chrome.runtime.sendMessage({ type: 'xqb:fetch-media', url });
        if (res && res.ok && res.base64) {
          return base64ToBlob(res.base64, res.mime);
        }
        if (res && res.message) {
          throw new Error(res.message);
        }
      } catch (err) {
        /* 后台不可用（例如刚重载扩展未刷新页面）时再试直连 */
        if (!/Receiving end does not exist|Extension context invalidated/i.test((err && err.message) || '')) {
          throw err;
        }
      }
    }

    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.blob();
  }

  /* ---------------- MP4 解帧 → GIF 编码 ---------------- */

  function waitForEvent(el, okEvent, timeoutMs) {
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        cleanup();
        reject(new Error('视频解码超时'));
      }, timeoutMs);

      const onOk = () => {
        if (done) return;
        done = true;
        cleanup();
        resolve();
      };
      const onErr = () => {
        if (done) return;
        done = true;
        cleanup();
        reject(new Error('浏览器无法解码这段 MP4'));
      };
      const cleanup = () => {
        clearTimeout(timer);
        el.removeEventListener(okEvent, onOk);
        el.removeEventListener('error', onErr);
      };

      el.addEventListener(okEvent, onOk, { once: true });
      el.addEventListener('error', onErr, { once: true });
    });
  }

  function seekTo(video, timeSec) {
    return new Promise((resolve) => {
      if (Math.abs(video.currentTime - timeSec) < 0.004 && video.readyState >= 2) {
        resolve();
        return;
      }
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        video.removeEventListener('seeked', finish);
        resolve();
      };
      const timer = setTimeout(finish, 1500);
      video.addEventListener('seeked', finish, { once: true });
      try {
        video.currentTime = timeSec;
      } catch (_) {
        finish();
      }
    });
  }

  async function decodeVideoFrames(mp4Blob, onProgress) {
    const objUrl = URL.createObjectURL(mp4Blob);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.src = objUrl;

    try {
      const ready = waitForEvent(video, 'loadeddata', 15000);
      video.load();
      await ready;

      const vw = video.videoWidth || 320;
      const vh = video.videoHeight || 240;
      const scale = Math.max(vw, vh) > MAX_DIM ? MAX_DIM / Math.max(vw, vh) : 1;
      const width = Math.max(2, Math.round(vw * scale));
      const height = Math.max(2, Math.round(vh * scale));

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('无法创建 Canvas 上下文');

      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
      let fps = DEFAULT_FPS;
      if (duration > 0 && duration * fps > MAX_FRAMES) {
        fps = Math.max(6, Math.floor(MAX_FRAMES / duration));
      }
      const step = 1 / fps;
      const count = duration > 0.06 ? Math.max(1, Math.min(MAX_FRAMES, Math.round(duration * fps))) : 1;
      const delayMs = Math.round(step * 1000);

      const frames = [];
      for (let i = 0; i < count; i += 1) {
        const t = count === 1 ? 0 : Math.min(Math.max(0, duration - 0.015), i * step);
        await seekTo(video, t);
        ctx.drawImage(video, 0, 0, width, height);
        const img = ctx.getImageData(0, 0, width, height);
        frames.push({ rgba: img.data, delayMs });
        if (typeof onProgress === 'function') onProgress((i + 1) / count);
      }
      return { frames, width, height };
    } finally {
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objUrl);
    }
  }

  /* ---------------- 保存与点击处理 ---------------- */

  function sanitizeName(s) {
    return String(s || '').replace(/[^A-Za-z0-9_-]/g, '');
  }

  function buildFilename(btn, ext) {
    const handle = sanitizeName(btn.dataset.handle);
    const id = sanitizeName(btn.dataset.statusId || btn.dataset.gifId) || String(Date.now());
    const prefix = handle ? 'x_' + handle + '_' : 'x_gif_';
    return prefix + id + '.' + ext;
  }

  function saveBlob(blob, filename) {
    if (typeof customSaver === 'function') {
      customSaver(blob, filename);
      return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    (document.body || document.documentElement).appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 30000);
  }

  async function downloadFromButton(btn) {
    const mp4Url = btn.dataset.mp4;
    if (!mp4Url) throw new Error('找不到 GIF 视频地址');

    const format = currentSettings.format;
    setButtonProgress(btn, '…', 'working');

    const mp4Blob = await fetchMediaBlob(mp4Url);

    if (format === 'mp4') {
      const filename = buildFilename(btn, 'mp4');
      saveBlob(mp4Blob, filename);
      return { filename, format: 'mp4', size: mp4Blob.size };
    }

    if (!XBLK.gifEncoder || typeof XBLK.gifEncoder.encode !== 'function') {
      throw new Error('GIF 编码模块未加载');
    }

    const decoded = await decodeVideoFrames(mp4Blob, (ratio) => {
      setButtonProgress(btn, Math.max(1, Math.round(ratio * 45)) + '%', 'working');
    });

    const gifBytes = await XBLK.gifEncoder.encode(decoded.frames, decoded.width, decoded.height, {
      loop: 0,
      onProgress: (ratio) => {
        setButtonProgress(btn, Math.min(99, 45 + Math.round(ratio * 54)) + '%', 'working');
      }
    });

    const gifBlob = new Blob([gifBytes], { type: 'image/gif' });
    const filename = buildFilename(btn, 'gif');
    saveBlob(gifBlob, filename);
    return { filename, format: 'gif', size: gifBlob.size, frames: decoded.frames.length };
  }

  async function onDownloadClick(ev) {
    stopBubble(ev);
    const btn = ev.currentTarget;
    if (btn.dataset.state === 'working') return;

    try {
      const result = await downloadFromButton(btn);
      setButtonProgress(btn, '✓', 'done');
      const kb = Math.max(1, Math.round(result.size / 1024));
      if (XBLK.ui && XBLK.ui.toast) {
        XBLK.ui.toast({
          text: '已保存 ' + result.filename + '（' + kb + ' KB）',
          timeout: 3500
        });
      }
      setTimeout(() => {
        if (btn.isConnected && btn.dataset.state === 'done') syncButtonIdle(btn);
      }, 1800);
    } catch (err) {
      if (btn.isConnected) syncButtonIdle(btn);
      const msg = (err && err.message) || String(err);
      if (XBLK.ui && XBLK.ui.toast) {
        XBLK.ui.toast({
          text: '下载 GIF 失败：' + msg,
          type: 'error',
          timeout: 8000
        });
      }
      console.warn('[x-quick-block] GIF 下载失败', err);
    }
  }

  function summary() {
    return {
      count: document.querySelectorAll('.xqb-gif-btn').length,
      format: currentSettings.format,
      enabled: currentSettings.enabled
    };
  }

  XBLK.gif = {
    normalize,
    active,
    formatOf,
    configure,
    scan,
    summary,
    rememberMedia,
    mp4FromUrl,
    downloadFromButton,
    _setSaver: (fn) => {
      customSaver = typeof fn === 'function' ? fn : null;
    }
  };
})();
