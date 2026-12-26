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

  if (mark()) return;

  /* 极少数文档起始时刻 documentElement 还没建好：等它一出现立刻打标记。 */
  if (document.readyState === 'loading') {
    const observer = new MutationObserver(() => {
      if (mark()) observer.disconnect();
    });
    observer.observe(document, { childList: true, subtree: true });
  } else {
    document.addEventListener('DOMContentLoaded', mark, { once: true });
  }
})();
