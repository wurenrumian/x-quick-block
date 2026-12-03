/*
 * 拉黑 / 取消拉黑的调用层。
 *
 * 策略（从稳到不稳，逐级降级）：
 *   1. 官方网页版在用的 REST 接口 POST /i/api/1.1/blocks/create.json（screen_name 或 user_id）
 *      —— 和你在界面上点「屏蔽」是同一条接口。
 *   2. 如果 1 被 X 关掉/改了：回放 hook 抄到的 BlockUser GraphQL 模板（queryId + body 都是真的）。
 *   3. 都不行：把原因交给 UI 显示，提示用户手动屏蔽一次（手动那次会被 hook 学下来，之后 2 就能用了）。
 */
(() => {
  'use strict';

  const XBLK = (globalThis.XBLK = globalThis.XBLK || {});

  /* 公开的网页版 Bearer，只在 hook 还没抄到真货之前兜底 */
  const FALLBACK_BEARER =
    'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';

  const TX_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const idCache = new Map();

  function fakeTransactionId() {
    let out = '';
    for (let i = 0; i < 80; i += 1) out += TX_CHARS[Math.floor(Math.random() * TX_CHARS.length)];
    return out;
  }

  function readCookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
    return m ? m[1] : '';
  }

  function baseHeaders(extra) {
    /* 注意：creds.get() 返回的是原始状态对象，取 csrf 要走 creds.csrf() */
    const { authorization } = XBLK.creds.get();
    const bearer = authorization || FALLBACK_BEARER;
    const csrf = XBLK.creds.csrf() || readCookie('ct0');
    const headers = {
      accept: '*/*',
      authorization: /^Bearer\s/i.test(bearer) ? bearer : 'Bearer ' + bearer,
      'x-twitter-active-user': 'yes',
      'x-twitter-auth-type': 'OAuth2Session',
      'x-twitter-client-language': 'en'
    };
    if (csrf) headers['x-csrf-token'] = csrf;
    return Object.assign(headers, extra || {});
  }

  async function send(url, { method = 'POST', headers, body } = {}) {
    const res = await fetch(url, {
      method,
      credentials: 'include',
      headers: headers || baseHeaders(),
      body
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch (_) {
      /* 非 JSON 响应（例如空 body），保持 null */
    }
    return { ok: res.ok, status: res.status, json, text: text || '' };
  }

  /** 把响应翻译成 { ok, message, fatal } */
  function classify(res) {
    const errors = res.json && Array.isArray(res.json.errors) ? res.json.errors : [];

    if (res.status === 429) {
      return { ok: false, message: '被 X 限流了（429），过几分钟再试', fatal: true };
    }
    if (res.status === 401 || res.status === 403) {
      if (errors.length) {
        return { ok: false, message: errors.map((e) => e.message).join('；'), fatal: false };
      }
      return { ok: false, message: `X 拒绝了这个请求（${res.status}），可能是登录态失效或需要验证`, fatal: false };
    }
    if (!res.ok) {
      const detail = errors.length ? errors.map((e) => e.message).join('；') : res.text.slice(0, 120);
      return { ok: false, message: `HTTP ${res.status}${detail ? '：' + detail : ''}`, fatal: false };
    }
    if (errors.length) {
      const message = errors.map((e) => e.message || '未知错误').join('；');
      /* 幂等：已经屏蔽/静音，或本来就没屏蔽/静音，当成成功 */
      if (
        /already blocked|not blocking this user|not blocked this user|already muted|not muting this user|not muted this user/i.test(
          message
        )
      ) {
        return { ok: true, message: '' };
      }
      const code = errors[0].code;
      if (code === 34 || code === 50 || code === 63) {
        return { ok: false, message: '找不到该用户（可能已注销或改名）', fatal: true };
      }
      return { ok: false, message, fatal: false };
    }
    return { ok: true, message: '' };
  }

  /* ---------- 第 1 级：REST /i/api/1.1/{blocks,mutes}/* ---------- */

  const REST_PATH = {
    block: '/i/api/1.1/blocks/create.json',
    unblock: '/i/api/1.1/blocks/destroy.json',
    mute: '/i/api/1.1/mutes/users/create.json',
    unmute: '/i/api/1.1/mutes/users/destroy.json'
  };

  async function viaRest(action, handle) {
    const path = REST_PATH[action];
    if (!path) return null;
    const body = new URLSearchParams({ screen_name: handle, skip_status: '1' }).toString();
    const base = { 'content-type': 'application/x-www-form-urlencoded' };

    let res = await send(path, { headers: baseHeaders(base), body });
    let verdict = classify(res);

    /* 有些会话会校验 x-client-transaction-id，带上假值重试一次 */
    if (!verdict.ok && !verdict.fatal && (res.status === 400 || res.status === 403)) {
      const retry = await send(path, {
        headers: baseHeaders(
          Object.assign({}, base, { 'x-client-transaction-id': fakeTransactionId() })
        ),
        body
      });
      const retryVerdict = classify(retry);
      if (retryVerdict.ok) verdict = retryVerdict;
      else if (retryVerdict.fatal) verdict = retryVerdict;
    }

    return { ...verdict, via: 'rest' };
  }

  /* ---------- 第 2 级：回放学到的 GraphQL 模板 ---------- */

  const GQL_OP = {
    block: 'BlockUser',
    unblock: 'UnblockUser',
    mute: 'MuteUser',
    unmute: 'UnmuteUser'
  };

  async function resolveUserId(handle) {
    const key = handle.toLowerCase();
    if (idCache.has(key)) return idCache.get(key);
    const res = await send(
      '/i/api/1.1/users/show.json?include_entities=false&screen_name=' + encodeURIComponent(handle),
      { method: 'GET' }
    );
    const id = res.json && (res.json.id_str || res.json.id);
    if (id) {
      idCache.set(key, String(id));
      return String(id);
    }
    return '';
  }

  async function viaTemplate(action, handle) {
    const op = GQL_OP[action];
    if (!op) return null;
    const tpl = XBLK.creds.templates()[op];
    if (!tpl || !tpl.queryId || !tpl.body) return null;

    const userId = await resolveUserId(handle);
    if (!userId) return { ok: false, message: '拿不到用户 ID，无法走 GraphQL 备用通道', fatal: false };

    let payload;
    try {
      payload = JSON.parse(tpl.body);
    } catch (_) {
      return { ok: false, message: '学到的 GraphQL 模板已损坏', fatal: false };
    }
    payload.variables = payload.variables || {};
    payload.variables.user_id = userId;

    const headers = baseHeaders({ 'content-type': 'application/json' });
    if (tpl.transactionId) headers['x-client-transaction-id'] = tpl.transactionId;

    const url = '/i/api/graphql/' + tpl.queryId + '/' + op;
    const res = await send(url, { headers, body: JSON.stringify(payload) });
    return { ...classify(res), via: 'graphql' };
  }

  /* ---------- 对外 ---------- */

  async function run(action, handle) {
    const clean = String(handle || '').replace(/^@/, '').trim();
    if (!/^[A-Za-z0-9_]{1,15}$/.test(clean)) {
      return { ok: false, message: '没解析出有效的用户名' };
    }
    if (!XBLK.creds.hasAuth()) {
      return { ok: false, message: '还没拿到登录凭据：刷新一下 x.com 页面再试' };
    }

    let first = null;
    for (const step of [viaRest, viaTemplate]) {
      let result;
      try {
        result = await step(action, clean);
      } catch (err) {
        result = { ok: false, message: (err && err.message) || String(err), fatal: false };
      }
      if (!result) continue; // 该级别不可用（例如还没有模板）
      if (result.ok) return result;
      if (!first) first = result;
      if (result.fatal) break;
    }

    return first || { ok: false, message: '屏蔽失败，原因未知' };
  }

  XBLK.api = {
    block: (handle) => run('block', handle),
    unblock: (handle) => run('unblock', handle),
    mute: (handle) => run('mute', handle),
    unmute: (handle) => run('unmute', handle)
  };
})();
