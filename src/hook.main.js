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
  const TWEET_VIDEO_RE = /https?:\/\/video\.twimg\.com\/(?:tweet_video|dm_gif)\/([A-Za-z0-9_-]+)\.mp4(?:\?[^"'\s]*)?/i;
  const TWEET_THUMB_RE = /tweet_video_thumb\/([A-Za-z0-9_-]+)/i;

  const post = (kind, payload) => {
    try {
      window.postMessage({ __xblk: TAG, kind, payload }, location.origin);
    } catch (_) {
      /* 页面已卸载等情况，忽略 */
    }
  };

  /** 从 X 的 /i/api/ JSON 响应里顺手抄下 animated_gif 的真实 mp4 地址 */
  const collectGifMedia = (text) => {
    try {
      if (typeof text !== 'string' || text.indexOf('tweet_video/') === -1) return;
      const data = JSON.parse(text);
      const found = [];
      const seen = new Set();

      const walk = (node, statusId) => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          for (let i = 0; i < node.length; i += 1) walk(node[i], statusId);
          return;
        }
        let sid = statusId;
        if (typeof node.rest_id === 'string' && /^\d+$/.test(node.rest_id) && (node.legacy || node.core)) {
          sid = node.rest_id;
        } else if (typeof node.id_str === 'string' && /^\d+$/.test(node.id_str) && (node.extended_entities || node.entities)) {
          sid = node.id_str;
        }

        if (node.type === 'animated_gif' && node.video_info && Array.isArray(node.video_info.variants)) {
          let bestMp4 = '';
          let bestBitrate = -1;
          for (const v of node.video_info.variants) {
            if (!v || typeof v.url !== 'string') continue;
            if (!TWEET_VIDEO_RE.test(v.url)) continue;
            const br = typeof v.bitrate === 'number' ? v.bitrate : 0;
            if (!bestMp4 || br >= bestBitrate) {
              bestMp4 = v.url;
              bestBitrate = br;
            }
          }
          if (bestMp4 && !seen.has(bestMp4)) {
            seen.add(bestMp4);
            const tm = typeof node.media_url_https === 'string' ? TWEET_THUMB_RE.exec(node.media_url_https) : null;
            const vm = TWEET_VIDEO_RE.exec(bestMp4);
            found.push({
              mp4: bestMp4,
              thumbId: (tm && tm[1]) || (vm && vm[1]) || '',
              statusId: sid || ''
            });
          }
          return;
        }

        for (const key of Object.keys(node)) {
          walk(node[key], sid);
        }
      };

      walk(data, '');
      if (found.length) post('gif-media', found);
    } catch (_) {
      /* 非 JSON 或结构变化，静默跳过 */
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
      let url = '';
      try {
        const isRequest = typeof Request !== 'undefined' && input instanceof Request;
        url = typeof input === 'string' ? input : (input && input.url) || '';
        const method = (init && init.method) || (isRequest ? input.method : 'GET');
        const headers = (init && init.headers) || (isRequest ? input.headers : null);
        const body = init && typeof init.body === 'string' ? init.body : null;
        inspect(url, method, headers, body);
      } catch (_) {
        /* ignore */
      }
      const pending = nativeFetch.apply(this, arguments);
      if (url && url.indexOf('/i/api/') !== -1 && pending && typeof pending.then === 'function') {
        pending.then((res) => {
          try {
            if (!res || !res.ok || typeof res.clone !== 'function') return;
            res.clone().text().then(collectGifMedia, () => {});
          } catch (_) {
            /* ignore */
          }
        }, () => {});
      }
      return pending;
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
        if (this.__xqbUrl && this.__xqbUrl.indexOf('/i/api/') !== -1 && typeof this.addEventListener === 'function') {
          this.addEventListener('load', () => {
            try {
              if (this.status >= 200 && this.status < 300 && (!this.responseType || this.responseType === 'text')) {
                collectGifMedia(this.responseText);
              }
            } catch (_) {
              /* ignore */
            }
          }, { once: true });
        }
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
