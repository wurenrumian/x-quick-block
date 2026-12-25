# 开发与自检

扩展不需要构建：改完源码，在 `chrome://extensions/` 点扩展卡片上的「重新加载」，再刷新 x.com 即可。

## 本地自检

三个自检页面不联网、不需要登录，只校验 DOM 逻辑和 hook 拦截。

```powershell
cd x-quick-block
node tools/serve.mjs            # 默认 8765，不缓存
```

浏览器打开：

| 页面 | 覆盖内容 | 数量 |
| --- | --- | --- |
| <http://127.0.0.1:8765/test/mock.html> | DOM 注入 / 点击 / 隐藏 / 撤销 / 虚拟列表复用 / 语言过滤（含自动翻译）/ 新旧两套布局 / api.js 真实调用层 / agent 接口 / GIF 编码与下载 | 165 项 |
| <http://127.0.0.1:8765/test/stress.html> | 按钮布局 + 虚拟列表：中间藏一条、X 重写 `translateY` 时页面不跳 | 34 项 |
| <http://127.0.0.1:8765/test/hook.html> | fetch + XHR 凭据、GraphQL 模板与 animated_gif 响应捕获 | 10 项 |

页面底部会显示 `全部通过` 或具体失败项。

用 `python -m http.server 8765 --bind 127.0.0.1` 也可以，但它会缓存脚本，改完要 `Ctrl+Shift+R` 强刷。

## 无头运行

```powershell
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
& $chrome --headless=new --disable-gpu `
  --user-data-dir="$env:TEMP\xqb-test" `
  --virtual-time-budget=30000 `
  --dump-dom "http://127.0.0.1:8765/test/mock.html"
```

`--virtual-time-budget` 给到 30000，否则新增的 `await` 没跑完，结果会停在 `running…`。

## 图标

```powershell
node tools/make-icons.mjs
```

手写 PNG 编码，无依赖。

## 目录

```
x-quick-block/
├── manifest.json
├── src/
│   ├── background.js         Service Worker：白名单代拉 twimg 媒体
│   ├── hook.main.js          MAIN world：抄凭据、GraphQL 模板与 GIF 映射
│   ├── page.api.js           MAIN world：window.XQB + WebMCP
│   └── content/
│       ├── creds.js          凭据仓库
│       ├── api.js            三级降级
│       ├── lang.js           语言识别与本地隐藏
│       ├── gif-encoder.js    纯本地 GIF89a 编码器
│       ├── gif.js            GIF 识别、浮层按钮与下载
│       ├── ui.js             按钮与提示条
│       ├── main.js           扫描 / 点击 / 设置 / DOM 能力
│       ├── agent.js          agent 命令（隔离世界）
│       └── block.css
├── popup/
├── icons/
├── test/
└── tools/
```

## 改动时的注意点

- 新布局没有 `data-testid`，选择器同时兼容新旧两套。
- 引用推文和转帖外壳里还有 `article`，不要给它们挂按钮。
- 隐藏帖子时优先复用 `rememberHeight` / `visibleHeights` 那套虚拟列表高度修补，不然会留下空白或叠压。
- 语言过滤只认帖子自己的正文，不要拿引用块或「Replying to」当正文。
- 改完先跑三个自检页，再去真实 x.com 验证。
