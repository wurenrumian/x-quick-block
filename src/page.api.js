/*
 * window.XQB —— 页面（MAIN world）里的 agent / 控制台接口。
 *
 * 这不是网络 API，也不申请新权限：它把命令 postMessage 给隔离世界的
 * src/content/agent.js，由那边用你当前的登录态调用 X 自己的接口。
 *
 * 典型用法（浏览器控制台、browse MCP 的 evaluate、任何 CDP 脚本）：
 *   await XQB.exportComments({ depth: 1 })
 *   await XQB.blockUsers(await XQB.exportComments().then((d) => d.handles))
 *   await XQB.blockCommenters({ depth: 1 })
 *   XQB.help()
 */
(() => {
  'use strict';

  const TAG = '__xblk_api';
  const VERSION = '1.6.0';
  if (window.XQB && window.XQB.__xqb) return;

  let seq = 0;
  let readyPromise = null;
  const pending = new Map();

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data[TAG] !== 'res') return;
    const entry = pending.get(event.data.id);
    if (!entry) return;
    pending.delete(event.data.id);
    clearTimeout(entry.timer);
    if (event.data.ok) {
      entry.resolve(event.data.data);
    } else {
      entry.reject(new Error(event.data.error || 'XQB 命令失败'));
    }
  });

  function request(command, args, timeoutMs) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        const err = new Error(
          'XQB 等不到扩展响应（' + command + '）：确认扩展已启用、页面已刷新，并且当前是 x.com'
        );
        err.code = 'timeout';
        reject(err);
      }, timeoutMs);

      pending.set(id, { resolve, reject, timer });
      window.postMessage({ [TAG]: 'req', id, command, args: args || {} }, location.origin);
    });
  }

  /* content script 在 document_idle 注入，刚打开页面时可能还没就绪 */
  function ensureReady() {
    if (!readyPromise) {
      readyPromise = (async () => {
        for (let attempt = 0; attempt < 24; attempt += 1) {
          try {
            await request('ping', {}, 500);
            return true;
          } catch (err) {
            if (err.code !== 'timeout') throw err;
            await sleep(250);
          }
        }
        throw new Error('没连上 Refined X 扩展：确认扩展已启用，然后刷新一次 x.com');
      })();
      /* 失败后允许下次调用重试（比如刚刷新完扩展） */
      readyPromise.catch(() => {
        readyPromise = null;
      });
    }
    return readyPromise;
  }

  function call(command, args, timeoutMs) {
    return ensureReady().then(() => request(command, args, timeoutMs));
  }

  const EXPORT_TIMEOUT = 120000;
  const ACTION_TIMEOUT = 600000;

  function batch(command) {
    return (handles, options) =>
      call(command, { handles, options: options || {} }, ACTION_TIMEOUT);
  }

  /**
   * 批量失败时也返回报告（ok 表示这次调用本身成功，结果看 summary / results）。
   */
  window.XQB = {
    __xqb: true,
    version: VERSION,
    ready: () => ensureReady().then(() => true).catch(() => false),
    ping: () => call('ping', {}, 5000),
    status: () => call('status', {}, 15000),
    help: () => call('help', {}, 15000),
    exportComments: (options) => call('exportComments', options || {}, EXPORT_TIMEOUT),
    blockUsers: batch('blockUsers'),
    unblockUsers: batch('unblockUsers'),
    muteUsers: batch('muteUsers'),
    unmuteUsers: batch('unmuteUsers'),
    blockCommenters: (options) => call('blockCommenters', options || {}, ACTION_TIMEOUT),
    call: (command, args, timeoutMs) => call(command, args || {}, timeoutMs || 30000)
  };
  window.RefinedX = window.XQB;

  /**
   * WebMCP：让支持 document.modelContext 的 agent（Chrome 的 WebMCP、
   * browse MCP 的 webmcp 列表等）自己发现这几个工具，不用先知道 XQB。
   * 浏览器没有这个 API 时静默跳过；工具执行仍然走 XQB 的同一条链路。
   */
  function registerWebMcpTools() {
    if (window.self !== window.top) return;
    try {
      const modelContext = document.modelContext || navigator.modelContext;
      if (!modelContext || typeof modelContext.registerTool !== 'function') return;

      const tools = [
        {
          name: 'xqb_status',
          description:
            'Check whether the X Quick Block extension is connected on this page: credentials, page status, locally blocked/muted count and settings.',
          inputSchema: { type: 'object', properties: {} },
          annotations: { readOnlyHint: true },
          execute: () => window.XQB.status()
        },
        {
          name: 'xqb_export_comments',
          description:
            'Export the post and comments/replies visible on the current X (Twitter) page. Returns { post, comments, handles, stats }; comments[].handle is the @screen_name. Read-only. Use scroll:true on long threads to load more replies.',
          inputSchema: {
            type: 'object',
            properties: {
              depth: { type: 'number', description: 'Maximum reply depth. Default unlimited.' },
              maxPerLevel: { type: 'number', description: 'Maximum comments kept per depth level.' },
              maxComments: { type: 'number', description: 'Maximum comments kept in total.' },
              scroll: { type: 'boolean', description: 'Auto-scroll the thread to load more replies.' },
              maxScrolls: { type: 'number', description: 'Maximum auto-scroll rounds (default 20).' },
              includeHidden: {
                type: 'boolean',
                description: 'Include cards hidden by language/block filters (default true).'
              }
            }
          },
          annotations: { readOnlyHint: true },
          execute: (input = {}) =>
            window.XQB.exportComments({
              depth: input.depth,
              maxPerLevel: input.maxPerLevel,
              maxComments: input.maxComments,
              scroll: input.scroll === true,
              maxScrolls: input.maxScrolls,
              includeHidden: input.includeHidden
            })
        },
        {
          name: 'xqb_block_commenters',
          description:
            'Export the authors of comments under the current X post and block (or mute) them. Requires an X status page (/status/<id>). Defaults to a dry run. To really block, pass dryRun:false AND confirm:true only after the user has seen and explicitly confirmed the handle list. Returns { summary, results, handles }.',
          inputSchema: {
            type: 'object',
            properties: {
              dryRun: { type: 'boolean', default: true, description: 'Default true; false really blocks.' },
              confirm: {
                type: 'boolean',
                description: 'Safety gate: must be true when dryRun is false.'
              },
              action: { type: 'string', enum: ['block', 'mute'], description: 'Default block.' },
              maxPerLevel: { type: 'number', description: 'Maximum comments exported per level.' },
              maxComments: { type: 'number', description: 'Maximum comments exported in total.' },
              includeAuthor: { type: 'boolean', description: 'Also process the post author.' },
              allowPage: {
                type: 'boolean',
                description: 'Allow running outside a status page (processes every author on the page).'
              },
              gapMs: { type: 'number', description: 'Delay between requests, default 800ms.' }
            }
          },
          annotations: { consequentialHint: true },
          execute: (input = {}) => {
            const dryRun = input.dryRun !== false;
            if (!dryRun && input.confirm !== true) {
              return {
                ok: false,
                error:
                  'Refusing to really block without confirm:true. Run once with dryRun:true, show the user the handles, then retry with dryRun:false and confirm:true.'
              };
            }
            const { confirm, ...options } = input;
            return window.XQB.blockCommenters({ ...options, dryRun });
          }
        },
        {
          name: 'xqb_block_users',
          description:
            'Block or mute a supplied list of X handles using the current browser session. Accepts arrays like ["@alice","bob"]. Defaults to a dry run. To really block, pass dryRun:false AND confirm:true only after explicit user confirmation.',
          inputSchema: {
            type: 'object',
            properties: {
              handles: {
                type: 'array',
                items: { type: 'string' },
                description: 'Handles or profile URLs to process.'
              },
              action: { type: 'string', enum: ['block', 'mute'], description: 'Default block.' },
              dryRun: { type: 'boolean', default: true, description: 'Default true; false really blocks.' },
              confirm: {
                type: 'boolean',
                description: 'Safety gate: must be true when dryRun is false.'
              },
              gapMs: { type: 'number', description: 'Delay between requests, default 800ms.' },
              limit: { type: 'number', description: 'Maximum number of handles to process.' }
            },
            required: ['handles']
          },
          annotations: { consequentialHint: true },
          execute: (input = {}) => {
            const dryRun = input.dryRun !== false;
            if (!dryRun && input.confirm !== true) {
              return {
                ok: false,
                error:
                  'Refusing to really block without confirm:true. Run once with dryRun:true, show the user the handles, then retry with dryRun:false and confirm:true.'
              };
            }
            const options = {
              dryRun,
              gapMs: input.gapMs,
              limit: input.limit
            };
            return input.action === 'mute'
              ? window.XQB.muteUsers(input.handles, options)
              : window.XQB.blockUsers(input.handles, options);
          }
        }
      ];

      for (const tool of tools) {
        try {
          const result = modelContext.registerTool(tool);
          if (result && typeof result.catch === 'function') result.catch(() => {});
        } catch (_) {
          /* 单个工具注册失败不影响其它工具 */
        }
      }
    } catch (_) {
      /* 没有 WebMCP 的浏览器直接跳过 */
    }
  }

  registerWebMcpTools();
})();
