/*
 * 右侧预览 iframe 的焦点滚动保护（MAIN world，manifest: run_at document_start, all_frames）。
 *
 * 现象：打开右栏后第一次用滚轮滚动 iframe，页面会抖动并瞬间回到顶部。
 * 原因：X 的时间线条目带 tabindex="-1"（data-navigation-stop），在 iframe 获得焦点/首次
 * 指针交互时 X 会调用它的 focus()。浏览器 focus() 默认把元素滚进视口，而这个条目位于
 * 文档顶部，于是刚滚下去一点就被拉回 scrollY=0。
 *
 * 处理：在预览 iframe 内，只拦截 X 时间线条目（[data-navigation-stop]）在非键盘交互下的
 * focus()，加 preventScroll:true；普通按钮/输入框的聚焦仍交给浏览器处理，用户按键盘
 * （Tab / j / k 等）时也保留原生滚动行为，不影响键盘导航与回复框聚焦。
 */
(() => {
  'use strict';

  let isPane = false;
  try {
    isPane = window.self !== window.top && window.name === '__xqb_split_pane__';
  } catch (_) {
    return;
  }
  if (!isPane) return;
  if (typeof HTMLElement !== 'function' || !HTMLElement.prototype) return;

  const origFocus = HTMLElement.prototype.focus;
  if (typeof origFocus !== 'function' || origFocus.__xqbNoScroll) return;

  let allowFocusScroll = false;

  window.addEventListener(
    'keydown',
    () => {
      allowFocusScroll = true;
    },
    true
  );
  ['wheel', 'pointerdown', 'mousedown', 'touchstart'].forEach((type) => {
    window.addEventListener(
      type,
      () => {
        allowFocusScroll = false;
      },
      { capture: true, passive: true }
    );
  });

  const patchedFocus = function focus(options) {
    const navigationStop = Boolean(this && this.hasAttribute && this.hasAttribute('data-navigation-stop'));
    if (!allowFocusScroll && navigationStop) {
      if (options === undefined || options === null) {
        return origFocus.call(this, { preventScroll: true });
      }
      if (typeof options === 'object' && options.preventScroll === undefined) {
        return origFocus.call(this, { ...options, preventScroll: true });
      }
    }
    return origFocus.apply(this, arguments);
  };
  patchedFocus.__xqbNoScroll = true;

  try {
    HTMLElement.prototype.focus = patchedFocus;
  } catch (_) {
    try {
      Object.defineProperty(HTMLElement.prototype, 'focus', {
        value: patchedFocus,
        configurable: true,
        writable: true
      });
    } catch (_) {
      /* ignore */
    }
  }
})();
