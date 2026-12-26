# Refined X

> 原名「X 一键屏蔽（Quick Block for X）」，现已整合多列瀑布流、右侧弹出详情预览、悬浮搜索、一键屏蔽 / 静音、按语言隐藏、本地 GIF 下载与 Agent 接口。

克制顺手的 X（Twitter）网页版增强扩展：

- **多列瀑布流 + 右侧弹出详情预览**：弹窗可独立选择时间线列数（`单栏 / 双列 / 三列`，窄屏自动平滑降列），并可叠加「右侧弹出帖子详情」与「隐藏 X 右侧栏」——未点帖子时零占位，点任意帖子从右侧滑出详情与评论抽屉（不丢滚动位置，左边缘可拖拽调宽、双击恢复默认、`Esc` 关闭）；隐藏 X 原生右栏（搜索、趋势、推荐）后改由右上角悬浮入口或 `/` 唤起搜索（保留 X 原生联想下拉）。
- **一键屏蔽 / 静音**：在**帖子**、**评论**、**通知 / 搜索里的用户卡片**上点一下，直接调用站点自己的 `blocks` / `mutes` 接口（对方真的被拉黑或静音，不只是本地隐藏）。
- **按语言自动收起 & GIF 本地下载**：支持按原文语言本地隐藏帖子、以及纯本地转码导出真 `.gif` / 原始 `.mp4`。

Chrome / Edge 的 Manifest V3 扩展，无需构建，直接加载。

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](LICENSE)

## 功能

| 能力 | 说明 |
| --- | --- |
| 多栏与预览 | 时间线支持「单栏 / 双列 / 三列」瀑布流，并可独立叠加「右侧弹出帖子详情」抽屉（左边缘可拖拽调宽，`/` 悬浮搜索保留原生联想）；可单独开启「隐藏 X 右侧栏」收起 X 原生右栏 |
| 一键屏蔽 | 调 `/i/api/1.1/blocks/create.json`，和网页版「屏蔽」同一条接口 |
| 一键静音 | 调 `/i/api/1.1/mutes/users/create.json`，不进对方通知 |
| 撤销 | 底部提示条 / 弹窗「最近操作」都能撤销，走对应的 `destroy.json` |
| 二次确认 | 可选：第一次点变红色对勾，3 秒内再点才真正屏蔽 |
| 按语言隐藏 | 读 X 标的原文语言，本地收起；自动翻译的帖子也能按原文判断 |
| GIF 下载 | 浮在 GIF 画面右上角，默认纯本地转码保存真 `.gif`，弹窗可切换原始 `.mp4` |
| Agent 接口 | 页面里 `window.XQB`（别名 `window.RefinedX`）可导出评论、批量屏蔽 / 静音，也可被 WebMCP 发现 |

## 安装

```powershell
git clone https://github.com/wurenrumian/x-quick-block.git
```

1. 打开 `chrome://extensions/`（Edge 是 `edge://extensions/`），右上角打开「开发者模式」。
2. 点「加载已解压的扩展程序」，选择刚 clone 下来的 `x-quick-block` 目录。
3. 打开（或刷新）x.com 并登录。刷新后约一秒，扩展会从 X 自己的网络请求里拿到当前会话的凭据。
4. 每条帖子 / 评论 / 用户卡片的用户名右边会出现屏蔽、静音按钮和语言标记，不需要悬停。

## 使用

- **单击**红色圆形屏蔽按钮 → 立即屏蔽，内容从页面上消失，底部提示条出现 6 秒，可点「撤销」。
- **单击**灰色铃铛按钮 → 立即静音，内容同样消失；静音不套用「二次确认」，误点用提示条或弹窗撤销。
- 弹窗里可以打开「点击后二次确认」：第一次点按钮会变成红色对勾，3 秒内再点一次才真正执行（只作用于屏蔽）。
- 弹窗的「最近操作」列表可以直接撤销历史屏蔽 / 静音（需要有一个 x.com 标签页开着）。
- 屏蔽和静音用的都是 X 自己的名单，也可以在 X 的设置里管理；插件不会向对方发送通知。

### 按语言隐藏

- 弹窗里打开「按语言隐藏帖子」，再点语言胶囊（英语、日语、中文……）即可；也可以填 2–3 字母的代码添加其它语言（如 `uk`、`yue`）。
- 帖子的用户名旁边还有一个灰色语言标记，只显示 X 给这条帖子标的语言，**点击不会隐藏任何内容**；要隐藏哪种语言请到弹窗里改，避免时间线上误点把整片内容收起来。
- 只看不拉黑：被收起的帖子仍在你自己的时间线上，对方也不会收到任何通知。关掉开关，被藏起来的帖子立刻回来。
- 过滤的是**原文语言**：X 的自动翻译会把正文换成译文、`lang` 也跟着变，插件会读帖子上面的「翻译自 英语 / Translated from English」还原原文语言，再决定藏不藏。
- 原文语言认不出来时按「不隐藏」处理 —— 宁可漏一条，也不会因为译文是中文就把英语帖当成中文帖藏掉。
- 只有 X 标注了语言的帖子才会被过滤：纯图片 / 视频帖没有正文，不会被过滤；只有引用推文、没有自己正文的帖子也不会拿引用块的语言当依据。

### 给 agent / 脚本调用

页面里（DevTools 控制台、browse MCP、CDP / Playwright）可以直接调用 `window.XQB`：

```js
await XQB.exportComments({ depth: 1, maxPerLevel: 100 })   // 导出本帖评论
await XQB.blockUsers(['@alice', 'bob'])                    // 批量拉黑
await XQB.blockCommenters({ dryRun: true })                // 先演练
XQB.help()                                                 // 完整参数
```

它不新开端口、不加权限，仍然用你当前浏览器的登录态调用 X 自己的接口。完整参数、返回结构和 WebMCP 用法见 **[docs/agent-api.md](docs/agent-api.md)**。

## 权限与隐私

| 权限 | 用途 |
| --- | --- |
| `storage` | 存设置、最近操作、抄到的凭据；全部在本机 |
| `host_permissions: x.com / twitter.com` | 在页面上插按钮、用你的登录态发同源请求 |
| `host_permissions: video.twimg.com / pbs.twimg.com` | 下载 GIF 时由后台白名单代拉 X 官方媒体 CDN，避免页面 CORS 限制 |

- 不需要 `cookies`、`webRequest`、`tabs` 等权限。
- 抄到的 `authorization` / `x-csrf-token` 只写进 `chrome.storage.local`，不发送到任何第三方服务器。
- 屏蔽 / 静音请求在 x.com 页面内发出，和你手动操作走同一条通道。

## 文档

- [工作原理与实现细节](docs/architecture.md) —— hook、三级降级、DOM 解析、虚拟列表位移
- [Agent API（window.XQB）](docs/agent-api.md) —— 评论导出、批量屏蔽、browse MCP、WebMCP
- [排查](docs/troubleshooting.md) —— 按钮不出现、凭据没拿到、语言过滤没生效
- [开发与自检](docs/development.md) —— 本地服务器、离线测试、目录结构

## 目录

```
x-quick-block/
├── manifest.json
├── src/
│   ├── background.js         Service Worker：白名单代拉 twimg 媒体（GIF 下载用）
│   ├── hook.main.js          MAIN world：抄凭据、GraphQL 模板与 GIF 媒体映射，不发请求
│   ├── page.api.js           MAIN world：window.XQB（给 agent / 控制台用）
│   ├── pane.focus.main.js    MAIN world：右侧预览 iframe 首帧焦点不滚回顶部
│   └── content/
│       ├── creds.js          凭据仓库（storage.local）
│       ├── api.js            三级降级的屏蔽 / 取消屏蔽
│       ├── lang.js           语言识别与本地隐藏
│       ├── gif-encoder.js    纯本地 GIF89a 编码器（Median-Cut + Bayer + LZW）
│       ├── gif.js            GIF 识别、浮层按钮与下载流程
│       ├── layout.js         双栏浏览（详情分栏 + 双列瀑布流）
│       ├── ui.js             按钮、语言标记与底部提示条
│       ├── main.js           扫描注入、点击交互、设置、导出用的 DOM 能力
│       ├── agent.js          agent 接口：评论导出 / 批量屏蔽（隔离世界）
│       ├── pane-boot.js      右侧预览 iframe 首帧前打 data-xqb-pane（避免闪烁）
│       ├── pane-boot.css     右侧预览 iframe 首帧清理样式
│       └── block.css
├── popup/                    状态 / 开关 / 语言过滤 / 最近操作
├── icons/                    16/32/48/128
├── test/                     离线自检页面
├── docs/                     架构 / Agent API / 排查 / 开发
└── tools/
    ├── make-icons.mjs        生成图标
    └── serve.mjs             本地自检服务器（不缓存）
```

## 声明

- 用的是 X 网页版未公开的内部接口，X 随时可能改动。
- 本扩展只替你做你本来就能在界面上做的操作，风险自负。
- 与 X Corp. 没有关联，也未获其背书。

## License

[MITNC-1.0 (MIT + NO CLAUDE)](LICENSE)
