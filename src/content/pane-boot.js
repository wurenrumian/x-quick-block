/*
 * 右侧详情预览 iframe 的首帧引导（manifest: run_at document_start, all_frames）。
 *
 * iframe 会加载完整 X 页面；清理左侧导航 / 右侧栏 / 重复顶栏的样式全部依赖
 * html[data-xqb-pane="1"]。之前这个属性要等 layout.js（document_idle）才设置，
 * 导致新页面在 iframe 里先画出 X 原生布局再被隐藏，出现「右侧栏标签闪一下」。
 * 这里在 document_start 就打好标记，配合同为 document_start 注入的 pane-boot.css
 * 让 X 原生布局在首帧前就不参与绘制；layout.js 里仍保留一次同样的标记作为兜底。
 */
(() => {
  'use strict';

  const PANE_FRAME_NAME = '__xqb_split_pane__';

  let isPane = false;
  try {
    isPane = window.self !== window.top && window.name === PANE_FRAME_NAME;
  } catch (_) {
    return;
  }
  if (!isPane) return;

  const mark = () => {
    const root = document.documentElement;
    if (!root) return false;
    if (root.dataset.xqbPane !== '1') root.dataset.xqbPane = '1';
    return true;
  };

  if (!mark()) {
    /* 极少数文档起始时刻 documentElement 还没建好：等它一出现立刻打标记。 */
    if (document.readyState === 'loading') {
      const observer = new MutationObserver(() => {
        if (mark()) observer.disconnect();
      });
      observer.observe(document, { childList: true, subtree: true });
    } else {
      document.addEventListener('DOMContentLoaded', mark, { once: true });
    }
  }

  /*
   * 打开帖子后立刻往下滚，X 在评论/父级串加载完成时会替换主贴 DOM，浏览器会把
   * iframe 的 scrollY 瞬间归零（实测 300 -> 0，且不经过 scrollTo/scrollTop）。
   * 这里在页面初始稳定窗口内盯住这种「没有用户向上滚动意图的 300 -> 0 跳变」，
   * 一旦发生就恢复原滚动位置；用户自己滚回顶部（滚轮/键盘/滚动条/触摸）不拦截。
   */
  const GUARD_MS = 10000;
  const POLL_MS = 40;
  let savedY = 0;
  let lastY = 0;
  let restoring = false;
  let userMovedUp = false;
  let upIntentUntil = 0;
  let guardDeadline = performance.now() + GUARD_MS;
  let lastUrl = location.href;
  let timer = 0;

  const isEditable = (el) => {
    if (!el || !el.tagName) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  };
  const markUpIntent = () => {
    upIntentUntil = performance.now() + 700;
  };

  window.addEventListener('wheel', (ev) => {
    if (ev.deltaY < 0) markUpIntent();
  }, { capture: true, passive: true });

  window.addEventListener('keydown', (ev) => {
    if (isEditable(ev.target)) return;
    if (ev.key === 'ArrowUp' || ev.key === 'PageUp' || ev.key === 'Home' || (ev.key === ' ' && ev.shiftKey)) {
      markUpIntent();
    }
  }, true);

  window.addEventListener('pointerdown', () => {
    /* 点击（含拖滚动条、点 X 自带的回到顶部）都算用户主动操作，交给原生行为 */
    markUpIntent();
  }, true);

  let touchY = 0;
  window.addEventListener('touchstart', (ev) => {
    if (ev.touches && ev.touches[0]) touchY = ev.touches[0].clientY;
  }, { capture: true, passive: true });
  window.addEventListener('touchmove', (ev) => {
    const t = ev.touches && ev.touches[0];
    if (!t) return;
    if (t.clientY > touchY) markUpIntent(); /* 手指下滑 = 内容向上滚动 */
    touchY = t.clientY;
  }, { capture: true, passive: true });

  const resetForUrl = () => {
    lastUrl = location.href;
    savedY = 0;
    lastY = 0;
    restoring = false;
    userMovedUp = false;
    upIntentUntil = 0;
    guardDeadline = performance.now() + GUARD_MS;
  };

  const stopTimer = () => {
    if (timer) {
      clearInterval(timer);
      timer = 0;
    }
  };

  const tick = () => {
    if (location.href !== lastUrl) resetForUrl();
    const now = performance.now();
    if (now > guardDeadline) {
      savedY = 0;
      lastY = 0;
      restoring = false;
      userMovedUp = false;
      stopTimer();
      return;
    }
    const y = Math.max(0, Math.round(window.scrollY || 0));
    if (restoring) {
      if (now <= upIntentUntil) {
        restoring = false;
        savedY = 0;
        lastY = y;
        return;
      }
      if (y >= savedY) {
        restoring = false;
        lastY = y;
        userMovedUp = false;
        return;
      }
      try { window.scrollTo(0, savedY); } catch (_) {}
      return;
    }
    if (y === 0) {
      if (savedY > 0 && lastY > 0 && !userMovedUp && now > upIntentUntil) {
        restoring = true;
        try { window.scrollTo(0, savedY); } catch (_) {}
        return;
      }
      savedY = 0;
      lastY = 0;
      userMovedUp = false;
      return;
    }
    if (y < lastY) {
      userMovedUp = true;
    } else if (y > lastY) {
      userMovedUp = false;
    }
    savedY = y;
    lastY = y;
  };

  const arm = () => {
    if (location.href !== lastUrl) resetForUrl();
    if (!timer) timer = setInterval(tick, POLL_MS);
  };

  window.addEventListener('scroll', () => {
    if (location.href !== lastUrl) resetForUrl();
    if (performance.now() <= guardDeadline) arm();
    tick();
  }, { passive: true });

  arm();
})();
