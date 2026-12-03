/*
 * 页面上的小 UI：按钮 + 底部提示条。
 * 所有元素都带 xqb- 前缀，样式在 block.css 里，避免和 X 自己的样式打架。
 */
(() => {
  'use strict';

  const XBLK = (globalThis.XBLK = globalThis.XBLK || {});

  const ICON =
    '<svg class="xqb-icon xqb-icon-slash" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm0 2c1.85 0 3.55.63 4.9 1.69L5.69 16.9A7.96 7.96 0 0 1 4 12c0-4.42 3.58-8 8-8Zm0 16c-1.85 0-3.55-.63-4.9-1.69L18.31 7.1A7.96 7.96 0 0 1 20 12c0 4.42-3.58 8-8 8Z"/>' +
    '</svg>';

  /* 二次确认时换成对勾：没有文字了，得让人看出「再点一次」 */
  const CHECK =
    '<svg class="xqb-icon xqb-icon-check" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2Z"/>' +
    '</svg>';

  /* 地球：语言过滤按钮 */
  const GLOBE =
    '<svg class="xqb-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm6.93 6h-2.95a15.7 15.7 0 0 0-1.38-3.56A8.03 8.03 0 0 1 18.93 8ZM12 4.04c.83 1.2 1.48 2.53 1.91 3.96h-3.82c.43-1.43 1.08-2.76 1.91-3.96ZM4.26 14A8.1 8.1 0 0 1 4 12c0-.69.09-1.36.26-2h3.38a16.5 16.5 0 0 0 0 4H4.26Zm.82 2h2.95c.32 1.25.78 2.45 1.38 3.56A8 8 0 0 1 5.08 16Zm2.95-8H5.08a8 8 0 0 1 4.33-3.56A15.7 15.7 0 0 0 8.03 8ZM12 19.96a13.6 13.6 0 0 1-1.91-3.96h3.82a13.6 13.6 0 0 1-1.91 3.96ZM14.34 14H9.66a14.7 14.7 0 0 1 0-4h4.68a14.7 14.7 0 0 1 0 4Zm.25 5.56c.6-1.11 1.06-2.31 1.38-3.56h2.95a8 8 0 0 1-4.33 3.56ZM16.36 14a16.5 16.5 0 0 0 0-4h3.38c.17.64.26 1.31.26 2s-.09 1.36-.26 2h-3.38Z"/>' +
    '</svg>';

  /* 铃铛划掉：静音 */
  const BELL_OFF =
    '<svg class="xqb-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
    '<path fill="currentColor" d="M12 2a1.5 1.5 0 0 1 1.5 1.5v.6A6.5 6.5 0 0 1 18.5 10v3.3l1.8 1.8a1 1 0 0 1-.7 1.7H4.4a1 1 0 0 1-.7-1.7l1.8-1.8V10a6.5 6.5 0 0 1 5-6.4v-.6A1.5 1.5 0 0 1 12 2Zm0 20a2.5 2.5 0 0 1-2.45-2h4.9A2.5 2.5 0 0 1 12 22Z"/>' +
    '<path fill="currentColor" d="m3.7 2.3 18 18-1.4 1.4-18-18z"/>' +
    '</svg>';

  const BLOCK_TITLES = {
    idle: '屏蔽这个用户（调用 X 自带的拉黑）',
    armed: '再点一次确认屏蔽',
    working: '屏蔽中…',
    done: '已屏蔽（在弹窗「最近操作」里可以撤销）'
  };

  function createButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'xqb-btn';
    btn.dataset.state = 'idle';
    btn.title = BLOCK_TITLES.idle;
    btn.setAttribute('aria-label', BLOCK_TITLES.idle);
    btn.innerHTML = ICON + CHECK;
    return btn;
  }

  function setButtonState(btn, state, label) {
    if (!btn || !btn.isConnected) return;
    btn.dataset.state = state;
    /* 按钮是纯图标：文字只进 title / aria-label，不显示在按钮里 */
    const title = BLOCK_TITLES[state] || label || '';
    if (title) {
      if (btn.title !== title) btn.title = title;
      btn.setAttribute('aria-label', title);
    }
  }

  /* 静音按钮：图标按钮，比文字胶囊窄，避免作者行被挤得太厉害 */
  function createMuteButton() {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'xqb-mute';
    btn.dataset.state = 'idle';
    btn.title = '静音这个用户（不再看到 Ta 的帖子，Ta 仍能看你）';
    btn.setAttribute('aria-label', '静音这个用户');
    btn.innerHTML = BELL_OFF;
    return btn;
  }

  function setMuteButtonState(btn, state) {
    if (!btn || !btn.isConnected) return;
    btn.dataset.state = state;
    const label =
      state === 'done'
        ? '已静音（在扩展弹窗的「最近操作」里可撤销）'
        : state === 'working'
          ? '静音中…'
          : '静音这个用户（不再看到 Ta 的帖子，Ta 仍能看你）';
    if (btn.title !== label) btn.title = label;
    btn.setAttribute('aria-label', label);
  }

  /* 语言标记：只展示 X 给这条帖子标的语言，不点击、不改设置。
     要隐藏哪种语言只能去扩展弹窗里改，避免在时间线上误点把整片内容收起来。 */
  function createLangButton() {
    const btn = document.createElement('span');
    btn.className = 'xqb-lang';
    btn.dataset.lang = '';
    btn.innerHTML = GLOBE + '<span class="xqb-lang-label"></span>';
    return btn;
  }

  function setLangButtonLabel(btn, label) {
    if (!btn || !btn.isConnected) return;
    const text = btn.querySelector('.xqb-lang-label');
    if (text && text.textContent !== label) text.textContent = label;
    btn.title = '语言：' + label + '（要隐藏该语言请到扩展弹窗里设置）';
    btn.setAttribute('aria-label', btn.title);
  }

  let container = null;

  function getContainer() {
    if (container && container.isConnected) return container;
    container = document.createElement('div');
    container.className = 'xqb-toasts';
    container.setAttribute('role', 'status');
    container.setAttribute('aria-live', 'polite');
    (document.body || document.documentElement).appendChild(container);
    return container;
  }

  /**
   * 底部提示条。
   * @param {{text:string, type?:'info'|'error', actionLabel?:string, onAction?:Function, timeout?:number}} opts
   */
  function toast(opts) {
    const { text, type = 'info', actionLabel = '', onAction = null, timeout = 6000 } = opts || {};
    const host = getContainer();

    const el = document.createElement('div');
    el.className = 'xqb-toast' + (type === 'error' ? ' xqb-toast--error' : '');
    el.innerHTML =
      '<span class="xqb-toast-text"></span>' +
      (actionLabel ? '<button type="button" class="xqb-toast-action"></button>' : '');

    el.querySelector('.xqb-toast-text').textContent = text;

    let timer = 0;
    const close = () => {
      clearTimeout(timer);
      el.classList.remove('xqb-toast--in');
      setTimeout(() => el.remove(), 200);
    };

    if (actionLabel) {
      const action = el.querySelector('.xqb-toast-action');
      action.textContent = actionLabel;
      action.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        close();
        if (typeof onAction === 'function') onAction();
      });
    }

    host.appendChild(el);
    requestAnimationFrame(() => el.classList.add('xqb-toast--in'));

    /* 最多同时留 3 条，老的先走 */
    while (host.children.length > 3) host.firstElementChild.remove();

    if (timeout > 0) timer = setTimeout(close, timeout);
    return { close };
  }

  XBLK.ui = {
    createButton,
    setButtonState,
    createMuteButton,
    setMuteButtonState,
    createLangButton,
    setLangButtonLabel,
    toast
  };
})();
