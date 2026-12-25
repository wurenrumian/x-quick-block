/*
 * X 一键屏蔽 — 后台 Service Worker
 *
 * 仅用于代拉 X 官方媒体 CDN（video.twimg.com / pbs.twimg.com）的 GIF 视频字节，
 * 绕开页面内容脚本的跨域 CORS 限制；不读取 Cookie，不访问任何第三方域名。
 */
(() => {
  'use strict';

  const ALLOWED_URL_RE = /^https:\/\/(?:video|pbs)\.twimg\.com\//i;

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunk = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += chunk) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
    }
    return btoa(parts.join(''));
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'xqb:fetch-media') return undefined;
    const url = typeof msg.url === 'string' ? msg.url.trim() : '';
    if (!ALLOWED_URL_RE.test(url)) {
      sendResponse({ ok: false, message: '不支持的媒体地址' });
      return undefined;
    }

    fetch(url, { credentials: 'omit' })
      .then(async (res) => {
        if (!res.ok) {
          sendResponse({ ok: false, status: res.status, message: 'HTTP ' + res.status });
          return;
        }
        const buf = await res.arrayBuffer();
        sendResponse({
          ok: true,
          mime: res.headers.get('content-type') || 'video/mp4',
          base64: arrayBufferToBase64(buf)
        });
      })
      .catch((err) => {
        sendResponse({ ok: false, message: (err && err.message) || String(err) });
      });

    return true; // 异步回复
  });
})();
