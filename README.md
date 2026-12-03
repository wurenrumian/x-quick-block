# X 一键屏蔽（Quick Block for X）

在 X（Twitter）的**帖子**、**评论**、**通知/搜索里的用户卡片**上点一下，就把作者拉黑 —— 调的是站点自己的 `blocks` 接口，和你手动点「屏蔽」效果完全一样（对方真的被拉黑，不只是在本地隐藏）。

同一排还有一个铃铛按钮：点一下是**静音**（`mutes` 接口），Ta 的帖子不再出现在你的时间线，但对方仍能看你、仍能回复，也不会收到任何通知。

另外可以按语言**自动收起**不想看的帖子：点选英语、日语…… 时间线里这些语言的帖子、回复会直接消失（这只是本地隐藏，不会拉黑任何人）。

Chrome / Edge 的 Manifest V3 扩展，无需构建，直接加载。

## 安装

1. 打开 `chrome://extensions/`（Edge 是 `edge://extensions/`），右上角打开「开发者模式」。
2. 点「加载已解压的扩展程序」，选择本目录 `x-quick-block`。
3. 打开（或刷新）x.com，登录。刷新后约一秒，扩展就会从 X 自己的网络请求里抄到当前会话的凭据。
4. 每条帖子/评论/用户卡片的用户名右边会直接出现屏蔽、静音按钮和语言标记（不需要悬停）。

## 使用

- **单击**红色圆形屏蔽按钮 → 立即屏蔽，被屏蔽的内容从页面上消失，底部提示条出现 6 秒，可点「撤销」。
- **单击**灰色铃铛按钮 → 立即静音，内容同样从页面消失；静音不套用「二次确认」，误点用提示条撤销。
- 弹窗里有「点击后二次确认」开关：打开后第一次点按钮会变成红色对勾（确认状态），3 秒内再点一次才真正执行（只作用于屏蔽）。
- 弹窗的「最近操作」列表可以直接撤销历史屏蔽 / 静音（需要有一个 x.com 标签页开着）。
- 屏蔽和静音用的都是 X 自己的名单，也可以在 X 的设置里管理；插件不会向对方发送通知。

### 给 agent / 脚本调用（window.XQB）

页面里（x.com 的 DevTools 控制台、browse MCP 的 evaluate、任何 CDP / Playwright 脚本）可以直接调用 `window.XQB`。它不新开端口、不加权限，仍然用你当前浏览器的登录态，调用 X 自己的 `blocks` / `mutes` 接口。

```js
// 1. 导出本帖评论区（只取 DOM 里已挂载的内容）
await XQB.exportComments({ depth: 1, maxPerLevel: 100 })

// 2. 只要用户名
(await XQB.exportComments()).handles   // ['alice', 'bob', ...]

// 3. 把这些用户名批量拉黑（默认每 800ms 一个，429 时自动停）
await XQB.blockUsers(['@alice', 'bob'])

// 4. 一步到位：导出本帖评论 → 去重 → 全部拉黑（默认跳过主帖作者）
await XQB.blockCommenters({ depth: 1, maxPerLevel: 100 })

// 5. 先演练，确认名单再真发请求
await XQB.blockCommenters({ dryRun: true })

XQB.help()  // 完整参数和返回结构
```

- `exportComments` 返回 `{ post, comments, handles, stats }`。每条评论带 `handle`（`@` 后面的用户名）、`name`、`text`、`id`、`url`、`time`、`lang`、`level`、`hidden`、`blocked`、`muted`；`comments` 按页面顺序排列，`handles` 是去重后的用户名。
- 参数：`scope`（`auto` / `thread` / `page`）、`depth` / `maxDepth`、`maxPerLevel`、`maxComments`、`includeRoot`、`includeHidden`、`scroll`、`maxScrolls`（默认 20）、`settleMs`。
- X 目前把回复**平铺**在同一个列表里，`level` 基本都是 1；最常用的是 `maxPerLevel` 和 `maxComments`，`depth` 只在 X 真把子回复嵌进 DOM 时才起作用。
- 帖子详情页的回复是虚拟列表，只导出当前挂载的部分。`exportComments({ scroll: true, maxScrolls: 30 })` 会自动往下滚、边滚边收集，结束后滚回原位——慢一些，但能抓到更多评论。
- 批量接口：`blockUsers` / `unblockUsers` / `muteUsers` / `unmuteUsers`。`handles` 可以直接传 `exportComments()` 的返回值，省掉 `.handles`。参数 `dryRun`、`concurrency`（1–4，默认 1）、`gapMs`（默认 800）、`limit`、`skipAlready`（默认跳过本地已知已屏蔽 / 已静音）。返回 `{ summary, results }`，`summary` 里有成功 / 跳过 / 失败 / 未处理数量。
- `blockCommenters` 默认 `action: 'block'`，也可以 `action: 'mute'`；`includeAuthor: true` 时连主帖作者一起处理，`excludeHandles` 可以额外排除名单。它只在帖子详情页（URL 里有 `/status/<id>`）生效——在首页 / 搜索页会拒绝执行，避免把整屏时间线作者当成“本帖评论”；确实要处理当前列表时传 `allowPage: true`。
- API 只在 x.com / twitter.com 页面里存在；扩展重载后需要刷新页面。所有操作和手点按钮共用同一套凭据、本地状态和「最近操作」记录。
- 用 browse MCP 时记得指定 `world: 'main'`（它默认在自己的隔离世界里执行，看不到页面的 `XQB`）：

  ```js
  // tools.browse.eval
  { tab, world: 'main', expression: 'await XQB.exportComments({ maxPerLevel: 20 })' }
  ```

- 浏览器启用了 WebMCP（Chrome 的 `document.modelContext`）时，扩展还会注册 `xqb_status`、`xqb_export_comments`、`xqb_block_commenters`、`xqb_block_users` 四个工具，agent 可以直接用 `webmcp list` 发现。两个写操作默认 `dryRun: true`；真正执行还要求 `dryRun: false` + `confirm: true`，避免 agent 误批量拉黑。

### 按语言隐藏

- 弹窗里打开「按语言隐藏帖子」，再点语言胶囊（英语、日语、中文……）即可；也可以填 2–3 字母的代码添加其它语言（如 `uk`、`yue`）。
- 帖子的用户名旁边还有一个灰色语言标记，只显示 X 给这条帖子标的语言，**点击不会隐藏任何内容**；要隐藏哪种语言请到弹窗里改，避免时间线上误点把整片内容收起来。
- 只看不拉黑：被收起的帖子仍在你自己的时间线上，对方也不会收到任何通知。关掉开关，被藏起来的帖子立刻回来。
- 过滤的是**原文语言**：X 的自动翻译会把正文换成译文、`lang` 也跟着变（英语帖译成中文后 `lang="zh"`），插件会读帖子上面的「翻译自 英语 / Translated from English」还原原文语言，再决定藏不藏。
- 原文语言认不出来时按「不隐藏」处理 —— 宁可漏一条，也不会因为译文是中文就把英语帖当成中文帖藏掉。
- 只有 X 标注了语言的帖子才会被过滤：纯图片/视频帖没有正文，不会被过滤；只有引用推文、没有自己正文的帖子也不会拿引用块的语言当依据。

## 它是怎么工作的

```
页面自己的请求 ──► src/hook.main.js（MAIN world，document_start）
                    │ 抄下 authorization / x-csrf-token
                    │ 抄下 Block/Unblock/Mute/Unmute 的 queryId + 请求体
                    ▼ window.postMessage
            src/content/creds.js（隔离世界，存 chrome.storage.local）
                    ▼
            src/content/api.js　按三级策略发请求
```

屏蔽 / 静音调用都是三级降级，尽量不因为 X 改接口就整个失效：

| 级别 | 手段 | 说明 |
| --- | --- | --- |
| 1 | `POST /i/api/1.1/blocks/create.json` 或 `/mutes/users/create.json`（`screen_name`） | 网页版一直在用的接口，最稳；失败时自动带随机 `x-client-transaction-id` 重试一次 |
| 2 | 回放学到的 `BlockUser` / `MuteUser` GraphQL 模板 | queryId 和 features 都是**真**的（从你页面的真实请求里抄的），只替换 `user_id` |
| 3 | 报错并提示 | 在弹窗里能看到「GraphQL 模板 未学到」；此时手动屏蔽/静音一个人，本次请求会被 hook 学下来，之后第 2 级永久可用 |

撤销走对应的 `destroy.json` / `UnblockUser` / `UnmuteUser`，降级顺序相同。

用户名是从 DOM 的 `a[href]` 里解析的，并排除了 `/home`、`/explore`、`/i` 这类站点路径。旧布局的帖子是 `article[data-testid="tweet"]`、用户卡片是 `[data-testid="UserCell"]`；2026 新布局去掉了 `data-testid`，帖子统一是 `<article>`（引用推文和转帖里面还套着 `article`），用户卡片是 `div[role="link"][data-href="/handle"]`。插件会跳过引用块和转帖外壳，只认真正的作者；点击瞬间会重新解析一次，避免 X 的虚拟列表复用 DOM 导致「点了别人」。

语言过滤不依赖任何接口：旧布局读 `[data-testid="tweetText"][lang]`，新布局读正文的 `div[dir="auto"][lang]`（被自动翻译过的正文没有 `lang`，用 `whitespace-pre-wrap` 认正文）。只认这条帖子自己的正文，引用推文里的正文会被跳过；命中列表就给整条 `article` 加 `display:none`，新布局下还会把外层带内边距的 `role="link"` 单元格一起收起。X 的列表项是绝对定位 + `translateY`：插件**不改 X 的 `transform`**，而是用独立的 CSS `translate` 属性叠加偏移，把「上方所有被整条藏掉的条目高度」逐条累加扣掉，再用上一条的实际底边兜底。这样中间藏一条不会只提一条、留一个洞；X 滚动时重写 `translateY` 也不会覆盖偏移，页面不会跳。回复页里一条列表项可能同时装着上下文父帖和主帖，主帖被藏后 X 会把整条当 0 高，插件按实际渲染高度兜底，保证后面的帖子不压到父帖。遇到 X 的自动翻译时，`lang` 会变成译文语言，所以先找「显示原文」按钮 / 「翻译自 xx」提示条，用 `Intl.DisplayNames` 把提示条上的语言名反查回代码，按原文语言过滤；认不出原文、且 `lang` 正好等于界面语言的，一律不藏。语言设置存在 `chrome.storage.local` 里，改完以后打开着的其他 x.com 标签页会立刻跟着变。

## 权限

| 权限 | 用途 |
| --- | --- |
| `storage` | 存设置（含语言过滤）、最近操作、抄到的凭据；全部在本机 |
| `host_permissions: x.com / twitter.com` | 在页面上插按钮、用你的登录态发同源请求 |

不需要 `cookies`、`webRequest`、`tabs` 等权限，也不向任何第三方服务器发送数据。

## 排查

| 现象 | 处理 |
| --- | --- |
| 按钮不出现 | 刷新 x.com；确认扩展已启用、弹窗状态显示「已连接」 |
| 点屏蔽报「还没拿到登录凭据」 | 刷新页面。X 启动时一定会发若干 `/i/api/` 请求，hook 就是靠这些请求学的 |
| 报 `HTTP 403` / 被限流 | 短时间内屏蔽太多会触发限流，隔几分钟再试 |
| 报「找不到该用户」 | 账号已注销、改名或本来就不可见 |
| 语言过滤没生效 | 该帖没有正文（纯图片/视频）或 X 没标 `lang`，这类帖子不会被过滤；也确认弹窗里开关和语言都选上了 |
| 开了自动翻译后个别帖子没被过滤 | 插件读「翻译自 xx」来还原原文语言；界面语言下认不出的语言名会按不隐藏处理。可以先点「显示原文」让正文恢复原语言再刷新 |
| X 改了内部接口 | 手动屏蔽一个人 → hook 学到新模板 → 第 2 级通道继续可用；若仍失败，接口路径需要更新 `src/content/api.js` 里的 `viaRest` |

## 本地验证

三个自检页面不联网、不需要登录，只校验 DOM 逻辑和 hook 拦截：

```powershell
cd x-quick-block
node tools/serve.mjs            # 不缓存，改完刷新就是新代码

# 浏览器打开：
#   http://127.0.0.1:8765/test/mock.html   DOM 注入 / 点击 / 隐藏 / 撤销 / 虚拟列表复用 / 语言过滤（含自动翻译）/ 新旧两套布局 / api.js 真实调用层
#   http://127.0.0.1:8765/test/stress.html 按钮布局 + 虚拟列表：中间藏一条、X 重写 translateY 时页面不跳（34 项）
#   http://127.0.0.1:8765/test/hook.html   fetch + XHR 凭据与模板捕获（9 项）
```

用 `python -m http.server 8765 --bind 127.0.0.1` 也可以，但它会缓存脚本，改完要 `Ctrl+Shift+R` 强刷。

图标由 `node tools/make-icons.mjs` 生成（手写 PNG 编码，无依赖）。

## 结构

```
x-quick-block/
├── manifest.json
├── src/
│   ├── hook.main.js          MAIN world：抄凭据与 GraphQL 模板，不发请求
│   ├── page.api.js           MAIN world：window.XQB（给 agent / 控制台用）
│   └── content/
│       ├── creds.js          凭据仓库（storage.local）
│       ├── api.js            三级降级的屏蔽/取消屏蔽
│       ├── lang.js           语言识别与本地隐藏（读正文的 lang）
│       ├── ui.js             按钮、语言标记与底部提示条
│       ├── main.js           扫描注入、点击交互、设置、导出用的 DOM 能力
│       ├── agent.js          agent 接口：评论导出 / 批量屏蔽（隔离世界）
│       └── block.css
├── popup/                    状态 / 开关 / 语言过滤 / 最近操作
├── icons/                    16/32/48/128
├── test/                     离线自检页面
└── tools/
    ├── make-icons.mjs        生成图标
    └── serve.mjs             本地自检服务器（不缓存）
```

## 声明

用的是 X 网页版未公开的内部接口，X 随时可能改动；本扩展只替你做你本来就能在界面上做的操作，风险自负。





