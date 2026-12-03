# Agent API（window.XQB）

扩展在 x.com / twitter.com 页面里暴露 `window.XQB`，给 DevTools 控制台、browse MCP、CDP / Playwright 脚本或任何页面内 agent 使用。

它不新开端口、不新增权限、不引入 native host：仍然用你当前浏览器的登录态，调用 X 自己的 `blocks` / `mutes` 接口。

> 前提：扩展已加载并启用，页面已经刷新过。扩展重载后需要再刷新页面，`XQB` 才会重新注入。

## 快速开始

```js
XQB.help()                                        // 完整说明
XQB.status()                                      // 凭据 / 页面 / 本地数量
await XQB.exportComments({ maxPerLevel: 100 })    // 导出评论区
await XQB.blockCommenters({ dryRun: true })       // 先演练
```

## status

```js
XQB.status()
```

返回登录凭据状态、当前页面、卡片数量、本地已屏蔽 / 静音数量、当前设置。

## exportComments

导出当前页面评论区。

```js
const data = await XQB.exportComments({
  scope: 'auto',
  maxPerLevel: 100,
  scroll: true,
  maxScrolls: 30
});

data.handles   // ['alice', 'bob', ...]
data.comments  // 按页面顺序排列
```

返回 `{ post, comments, handles, stats }`。

### 选项

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `scope` | `'auto'` | `'auto'` / `'thread'` / `'page'` |
| `depth` / `maxDepth` | 不限 | 最多导出几层；X 目前把回复平铺，通常是 1 层 |
| `maxPerLevel` | 不限 | 每一层最多导出多少条 |
| `maxComments` | 不限 | 总共最多导出多少条 |
| `includeRoot` | `true` | 是否带上主帖 |
| `includeHidden` | `true` | 是否包含被语言过滤 / 屏蔽隐藏的卡片 |
| `scroll` | `false` | 自动向下滚动加载更多评论，结束后恢复滚动位置 |
| `maxScrolls` | `20` | 自动滚动的最大轮数 |
| `settleMs` | 见源码 | 每轮滚动后等待 DOM 稳定的时间 |

### 每条评论的字段

`handle`、`name`、`text`、`id`、`url`、`time`、`lang`、`level`、`hidden`、`blocked`、`muted`。

- `level` 目前基本都是 1（X 把回复平铺在同一个列表里）。
- 帖子详情页的回复是虚拟列表，只导出当前挂载的部分；长评论区用 `scroll: true`。
- `comments` 按页面顺序排列，`handles` 是 `@` 后面的用户名去重结果。

## 批量屏蔽 / 静音

```js
await XQB.blockUsers(['@alice', 'bob'])
await XQB.unblockUsers(await XQB.exportComments())
await XQB.muteUsers('alice, bob')
await XQB.unmuteUsers(['https://x.com/alice'])
```

`handles` 可以是：

- 数组；
- 换行 / 逗号分隔的字符串；
- `"@name"`、裸 handle、完整主页链接；
- 直接传 `exportComments()` 的返回值（会自动取 `.handles`）。

### 选项

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `dryRun` | `false` | 只演练，不发请求 |
| `concurrency` | `1` | 并发数 1–4 |
| `gapMs` | `800` | 每次请求之间的间隔 |
| `limit` | 不限 | 最多处理多少个 |
| `skipAlready` | `true` | 跳过本地已知已屏蔽 / 已静音 |

返回 `{ summary, results }`。`summary` 包含成功 / 跳过 / 失败 / 未处理数量。

批量过程默认串行；遇到 429 会自动停止后续请求，避免把账号打到限流。

## blockCommenters

一步完成：导出本帖评论 → 去重 → 批量屏蔽。

```js
await XQB.blockCommenters({ dryRun: true })
await XQB.blockCommenters({ action: 'mute', maxPerLevel: 50 })
```

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `action` | `'block'` | 也可以 `'mute'` |
| `includeAuthor` | `false` | 是否连主帖作者一起处理 |
| `excludeHandles` | `[]` | 额外排除名单 |
| `allowPage` | `false` | 是否允许在非详情页处理当前列表的全部作者 |

它只在帖子详情页（URL 里有 `/status/<id>`）生效。在首页 / 搜索页会拒绝执行，避免把整屏时间线的作者当成「本帖评论」。

其余参数同 `exportComments` / `blockUsers`。

## call 与 help

```js
XQB.call('status')
XQB.call('exportComments', { maxPerLevel: 10 })
XQB.help()
```

`call(command, args?, timeoutMs?)` 直接调用底层命令，主要用于调试。

## 在 browse MCP / Playwright / CDP 里用

browse MCP 默认在自己的隔离世界里执行，看不到页面的 `XQB`，必须指定 `world: 'main'`：

```js
// tools.browse.eval
{
  tab,
  world: 'main',
  expression: 'await XQB.exportComments({ maxPerLevel: 20 })'
}
```

Playwright / CDP 直接在主世界 `evaluate` 即可。

## WebMCP

浏览器启用了 WebMCP（Chrome 的 `document.modelContext`）时，扩展会注册四个工具：

| 工具 | 作用 |
| --- | --- |
| `xqb_status` | 查看连接状态 |
| `xqb_export_comments` | 导出评论（只读） |
| `xqb_block_commenters` | 导出并批量屏蔽 / 静音评论者 |
| `xqb_block_users` | 批量屏蔽 / 静音指定账号 |

两个写操作默认 `dryRun: true`；真正执行还要求 `dryRun: false` + `confirm: true`，避免 agent 误批量拉黑。

浏览器没有 WebMCP 时会静默跳过，不影响 `window.XQB`。

## 安全建议

批量拉黑是不可逆操作（虽然可以撤销，但对方已经收到过一次拉黑状态）。建议流程：

1. `exportComments()` 先看名单；
2. `blockCommenters({ dryRun: true })` 演练，把 handle 列表给用户确认；
3. 用户明确同意后，再用 `dryRun: false` 真正执行；
4. 大批量时保持默认的 `gapMs: 800`，不要提高并发。

用 WebMCP 时同样：先 `dryRun`，展示名单，确认后再 `dryRun: false` + `confirm: true`。
