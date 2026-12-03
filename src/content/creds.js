/*
 * 凭据仓库：保存 hook 抄来的 authorization / csrf，以及学到的 GraphQL 模板。
 * 只落在 chrome.storage.local，不发往任何第三方。
 */
(() => {
  'use strict';

  const XBLK = (globalThis.XBLK = globalThis.XBLK || {});
  const TAG = '__XBLK_PAGE__';
  const STORE_KEY = 'xqb.creds';

  const state = {
    authorization: '',
    csrf: '',
    templates: {}, // { BlockUser: { queryId, body, transactionId }, UnblockUser: {...} }
    updatedAt: 0
  };

  let saveTimer = 0;

  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        chrome.storage.local.set({ [STORE_KEY]: state });
      } catch (_) {
        /* 扩展被重载后会抛错，忽略即可 */
      }
    }, 200);
  }

  function readCookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
    return m ? m[1] : '';
  }

  const creds = {
    get: () => state,

    setHeaders(payload) {
      if (!payload) return;
      let changed = false;
      if (payload.authorization && payload.authorization !== state.authorization) {
        state.authorization = payload.authorization;
        changed = true;
      }
      if (payload.csrf && payload.csrf !== state.csrf) {
        state.csrf = payload.csrf;
        changed = true;
      }
      if (changed) {
        state.updatedAt = Date.now();
        save();
      }
    },

    setTemplate(op, tpl) {
      if (!op || !tpl || !tpl.queryId) return;
      const prev = state.templates[op];
      if (prev && prev.queryId === tpl.queryId && prev.body === tpl.body) return;
      state.templates[op] = {
        queryId: tpl.queryId,
        body: tpl.body,
        transactionId: (tpl.headers && tpl.headers.transactionId) || ''
      };
      state.updatedAt = Date.now();
      save();
    },

    /** 当前手里的 csrf：优先用抄来的，其次读 cookie */
    csrf: () => state.csrf || readCookie('ct0'),
    hasAuth: () => Boolean(state.authorization || state.csrf || readCookie('ct0')),
    templates: () => state.templates,

    describe() {
      const bearer = Boolean(state.authorization);
      return {
        authorization: bearer,
        csrf: Boolean(state.csrf || readCookie('ct0')),
        templates: Object.keys(state.templates)
      };
    }
  };

  /* 接收 MAIN world 抄来的数据 */
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__xblk !== TAG) return;
    if (e.data.kind === 'headers') creds.setHeaders(e.data.payload);
    else if (e.data.kind === 'template') creds.setTemplate(e.data.payload.op, e.data.payload);
  });

  /* 读回上次保存的值（只补空缺，不覆盖刚刚抄到的新值） */
  try {
    chrome.storage.local.get(STORE_KEY).then((bag) => {
      const saved = bag && bag[STORE_KEY];
      if (!saved) return;
      if (!state.authorization && saved.authorization) state.authorization = saved.authorization;
      if (!state.csrf && saved.csrf) state.csrf = saved.csrf;
      if (saved.templates && typeof saved.templates === 'object') {
        for (const op of Object.keys(saved.templates)) {
          if (!state.templates[op]) state.templates[op] = saved.templates[op];
        }
      }
    });
  } catch (_) {
    /* ignore */
  }

  XBLK.creds = creds;
})();
