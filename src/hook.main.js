/*
 * X 一键屏蔽 — MAIN world 桥接脚本
 *
 * 它只做「抄作业」这一件事，不发任何网络请求：
 *   1. 从 X 自己的 fetch / XHR 请求里抄下 authorization 与 x-csrf-token，
 *      这样插件不必硬编码一个会过期的 Bearer，也不必申请 cookies 权限。
 *   2. 抄下 BlockUser / UnblockUser / MuteUser / UnmuteUser 的完整请求模板（queryId + body），
 *      一旦官方 v1.1 接口被关掉，插件可以原样回放这条请求。
 *
 * 抄到的数据通过 window.postMessage 交给隔离世界的脚本，本文件不写 DOM、不存数据。
 */
(() => {
  'use strict';

  const TAG = '__XBLK_PAGE__';
  if (window[TAG]) return;
  window[TAG] = true;

  const INTERESTING_OPS = new Set(['BlockUser', 'UnblockUser', 'MuteUser', 'UnmuteUser']);

  const post = (kind, payload) => {
    try {
      window.postMessage({ __xblk: TAG, kind, payload }, location.origin);
    } catch (_) {
      /* 页面已卸载等情况，忽略 */
    }
  };

  /** 把 fetch/XHR 的各种 headers 形态统一成小写 key 的普通对象 */
  const toHeaderMap = (h) => {
    const out = {};
    if (!h) return out;
    try {
      if (typeof h.forEach === 'function' && !Array.isArray(h) && !(h instanceof Object && !h.forEach)) {
        h.forEach((v, k) => { out[String(k).toLowerCase()] = v; });
        return out;
      }
      if (Array.isArray(h)) {
        for (const pair of h) if (pair && pair.length >= 2) out[String(pair[0]).toLowerCase()] = pair[1];
        return out;
      }
      for (const k of Object.keys(h)) out[k.toLowerCase()] = h[k];
    } catch (_) {
      /* ignore */
    }
    return out;
  };

  const inspect = (url, method, headers, body) => {
    try {
      if (typeof url !== 'string' || url.indexOf('/i/api/') === -1) return;
      const h = toHeaderMap(headers);
      const authorization = h.authorization || '';
      const csrf = h['x-csrf-token'] || '';
      if (authorization || csrf) post('headers', { authorization, csrf });

      if (String(method || 'GET').toUpperCase() !== 'POST') return;
      const m = /\/i\/api\/graphql\/([^/?#]+)\/([A-Za-z0-9_]+)/.exec(url);
      if (!m || !INTERESTING_OPS.has(m[2])) return;
      if (typeof body !== 'string' || !body) return;

      post('template', {
        op: m[2],
        queryId: m[1],
        body,
        headers: {
          authorization,
          csrf,
          transactionId: h['x-client-transaction-id'] || ''
        }
      });
    } catch (_) {
      /* 任何解析失败都不能影响页面本身 */
    }
  };

  /* ---------- fetch ---------- */
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (input, init) {
      try {
        const isRequest = typeof Request !== 'undefined' && input instanceof Request;
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const method = (init && init.method) || (isRequest ? input.method : 'GET');
        const headers = (init && init.headers) || (isRequest ? input.headers : null);
        const body = init && typeof init.body === 'string' ? init.body : null;
        inspect(url, method, headers, body);
      } catch (_) {
        /* ignore */
      }
      return nativeFetch.apply(this, arguments);
    };
  }

  /* ---------- XMLHttpRequest ---------- */
  const XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    const nativeOpen = XHR.prototype.open;
    const nativeSend = XHR.prototype.send;
    const nativeSetHeader = XHR.prototype.setRequestHeader;

    XHR.prototype.open = function (method, url) {
      try {
        this.__xqbUrl = typeof url === 'string' ? url : String(url);
        this.__xqbMethod = method;
        this.__xqbHeaders = {};
      } catch (_) {
        /* ignore */
      }
      return nativeOpen.apply(this, arguments);
    };

    XHR.prototype.setRequestHeader = function (key, value) {
      try {
        if (this.__xqbHeaders) this.__xqbHeaders[String(key).toLowerCase()] = value;
      } catch (_) {
        /* ignore */
      }
      return nativeSetHeader.apply(this, arguments);
    };

    XHR.prototype.send = function (body) {
      try {
        inspect(this.__xqbUrl, this.__xqbMethod, this.__xqbHeaders, typeof body === 'string' ? body : null);
      } catch (_) {
        /* ignore */
      }
      return nativeSend.apply(this, arguments);
    };
  }

  /* ---------- 兜底：X 还没发出任何请求时，先把 ct0 交出去 ---------- */
  const ct0 = (document.cookie.match(/(?:^|;\s*)ct0=([^;]+)/) || [])[1];
  if (ct0) post('headers', { csrf: decodeURIComponent(ct0) });
})();
