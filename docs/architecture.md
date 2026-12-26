# 工作原理

扩展由两个 world 的 content script 组成：

```
页面自己的请求 ──► src/hook.main.js（MAIN world，document_start）
                    │ 抄下 authorization / x-csrf-token
                    │ 抄下 Block/Unblock/Mute/Unmute 的 queryId + 请求体
                    ▼ window.postMessage
            src/content/creds.js（隔离世界，存 chrome.storage.local）
                    ▼
            src/content/api.js　按三级策略发请求
```

`hook.main.js` 只做「抄作业」：包一层 `fetch` / `XMLHttpRequest`，从 X 自己发出的 `/i/api/` 请求里复制请求头和 GraphQL 模板，然后通过 `window.postMessage` 交给隔离世界。它不主动发请求，也不写 DOM。

这样做的原因：

- 不硬编码一个会过期的 Bearer；
- 不申请 `cookies` / `webRequest` 权限；
- X 改 GraphQL 接口时，还能回放学到的真实模板。

## 屏蔽 / 静音的三级降级

| 级别 | 手段 | 说明 |
| --- | --- | --- |
| 1 | `POST /i/api/1.1/blocks/create.json` 或 `/mutes/users/create.json`（`screen_name`） | 网页版一直在用的接口，最稳；失败时自动带随机 `x-client-transaction-id` 重试一次 |
| 2 | 回放学到的 `BlockUser` / `MuteUser` GraphQL 模板 | queryId 和 features 都是真的（从你页面的真实请求里抄的），只替换 `user_id` |
| 3 | 报错并提示 | 弹窗里能看到「GraphQL 模板 未学到」；此时手动屏蔽 / 静音一个人，本次请求会被 hook 学下来，之后第 2 级永久可用 |

撤销走对应的 `destroy.json` / `UnblockUser` / `UnmuteUser`，降级顺序相同。

## 从 DOM 里认人

用户名从 `a[href]` 解析，并排除 `/home`、`/explore`、`/i` 这类站点路径。

| 布局 | 帖子 | 用户卡片 |
| --- | --- | --- |
| 旧布局 | `article[data-testid="tweet"]` | `[data-testid="UserCell"]` |
| 2026 新布局 | `<article>`（无 `data-testid`） | `div[role="link"][data-href="/handle"]` |

新布局里引用推文和转帖里面还套着 `<article>`：

- 引用推文在 `[data-slot="embedded-tweet-frame"]` 里；
- 转帖是「外壳 article > 真正的帖子 article」。

插件会跳过这两种情况，只给真正的作者挂按钮。点击瞬间会重新解析一次作者，避免 X 的虚拟列表复用 DOM 导致「点了别人」。

## 语言过滤

语言过滤不依赖任何接口：

- 旧布局读 `[data-testid="tweetText"][lang]`；
- 新布局读正文的 `div[dir="auto"][lang]`。

被自动翻译过的正文没有 `lang`，用 `whitespace-pre-wrap` 认正文。只认这条帖子自己的正文，引用推文里的正文会被跳过。

命中列表后给整条 `article` 加 `display: none`；新布局下还会把外层带内边距的 `role="link"` 单元格一起收起，避免留下空白。

### 自动翻译

X 自动翻译后 `lang` 会变成译文语言。插件先找「显示原文」按钮 / 「翻译自 xx」提示条，用 `Intl.DisplayNames` 把提示条上的语言名反查回代码，再按原文语言过滤。

认不出原文、且 `lang` 正好等于界面语言时，一律不藏 —— 宁可漏一条，也不会把英语帖当成中文帖藏掉。

## 虚拟列表位移与双栏浏览

X 的新布局是 `ul` + 绝对定位的 `li` + `translateY`。藏掉一条后，如果只是 `display: none`，后面的条目会留一个洞。

插件不改 X 的 `transform`，而是用独立的 CSS `translate` 属性叠加偏移：

- 把「上方所有被整条藏掉的条目高度」逐条累加扣掉；
- 再用上一条的实际底边兜底；
- 同步缩小 `ul.style.height` 的占位；
- X 滚动时重写 `translateY` 不会覆盖这个偏移，页面不会跳。

回复页里一条列表项可能同时装着上下文父帖和主帖。主帖被藏后 X 会把整条当 0 高，插件按实际渲染高度兜底，保证后面的帖子不压到父帖。

### 多栏瀑布流、右侧详情预览与悬浮搜索（`src/content/layout.js`）

「时间线列数（`columns: 1 | 2 | 3`）」与「右侧弹出详情预览（`preview: true | false`, `previewWidth`）」相互正交、可自由叠加（并向下兼容旧 `mode` 字段）：

- **多列瀑布流（`2 列 / 3 列`）**：把右侧推荐栏移出网格流、拓宽 `--x-main-column-width`，将纯 GPU 合成滚动补偿动画（`animation-timeline: scroll(root block)`，2 列补偿 `0.5x`、3 列补偿 `0.667x`）挂在 `ul.xqb-masonry-list` 容器本身（不动画自定义属性、不挂在被回收的 `li` 上），每个 `li` 仅写入静态 `--xqb-dx` / `--xqb-dy`（`inset-inline-start` / `top`）而绝不碰 X 的 `transform`；配合多列视口双向锚点、`MutationObserver`/`ResizeObserver` 同帧同步重排与 `overflow-anchor: none`，消除滚动抖动、离屏横幅弹出跳动与回收重叠。窄视口按 `3→2→1` 自动平滑降列，帖子详情页自动退回单栏。
- **右侧弹出详情预览**：按需滑出的同源 `<iframe>` 抽屉（未点帖子时零占位，单栏完整保留 X 原侧栏）；点击任意单栏或多列卡片正文时从右侧弹出正文与评论（Ctrl/⌘ 点击、作者链接、图片灯箱和按钮不拦截）；左边缘 10px 拖拽热区可实时调宽并记忆到 `chrome.storage.local`（双击恢复默认宽度）；顶部高度动态对齐左侧 `main header`，iframe 内隐藏重复的 `< 发帖` 顶栏与窄屏底栏；`Esc`（含 iframe 内转发）或 `×` 关闭。
- **悬浮搜索（Spotlight）**：多列模式或右侧预览展开时，保留原生 `form[role="search"]` 挂载；按 `/`（含右侧 iframe 内转发）或点击搜索入口即可把 X 原生 `SearchBox_Search_Input` 提升为顶部居中悬浮栏，完整保留 X 原生实时联想下拉，无原生搜索框的页面自动退回内置搜索框。

## 权限与 GIF 下载

X 上的 GIF 实际以无声循环 MP4 存放在 `video.twimg.com/tweet_video/<id>.mp4`，封面图在 `pbs.twimg.com/tweet_video_thumb/<id>`。

- **识别**：优先读 `<video>` / `<source>` 里的 `tweet_video/*.mp4`，其次按 `poster` / 懒加载 `<img>` 里的 `tweet_video_thumb/<id>` 映射到 MP4，最后用 `hook.main.js` 从 `/i/api/` 响应里被动抄到的 `animated_gif` 映射兜底（覆盖 `blob:` 视频）。主帖和引用推文里的 GIF 都会在画面右上角挂 `.xqb-gif-btn`。
- **拉取**：`src/background.js` 仅白名单代拉 `video.twimg.com` / `pbs.twimg.com`（`credentials: 'omit'`），避开内容脚本 CORS 限制，不访问第三方。
- **纯本地转码**：`src/content/gif-encoder.js` 在本地把 MP4 解帧后通过 Median-Cut 255 色量化、4×4 Bayer 有序抖动、帧间脏矩形透明优化和标准 GIF89a LZW 压缩生成真 `.gif`；弹窗里可随时切回原始 `.mp4`。

## 状态与同步

- 设置、最近操作、凭据都存在 `chrome.storage.local`。
- 设置改动通过 `storage.onChanged` 同步到所有打开的 x.com 标签页。
- 屏蔽 / 静音成功后先把本地状态和页面 DOM 更新掉；X 自己刷新时会再移除一次。
