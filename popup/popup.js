/* 弹窗：状态、开关、语言过滤、最近操作（可撤销） */

const L = XBLK.lang;
const GIF = XBLK.gif;
const LAYOUT = XBLK.layout;

const DEFAULT_SETTINGS = {
  enabled: true,
  confirm: false,
  langFilter: { enabled: false, langs: [] },
  gifDownload: { enabled: true, format: 'gif' },
  layout: { columns: 1, preview: false, previewWidth: 0, hideSidebar: false }
};
const LAYOUT_COL_HINTS = {
  1: '保持 X 原版单栏时间线；可叠加右侧预览或隐藏 X 右侧栏，按 / 唤起悬浮搜索。',
  2: '隐藏右侧推荐栏，主时间线排成 2 列瀑布流，按 / 唤起悬浮搜索。',
  3: '宽屏下排成 3 列瀑布流，窄屏自动降为 2 列或单栏，按 / 唤起悬浮搜索。'
};
const SETTINGS_KEY = 'xqb.settings';
const HISTORY_KEY = 'xqb.history';
const LANG_HINT =
  '语言由 X 标注：已翻译的帖子按原文语言判断，认不出原文的不隐藏；图片/视频帖没有正文，不参与过滤。';

/* 最近操作里每条记录怎么显示 / 能不能撤销 */
const HISTORY_TAG = {
  block: '已屏蔽',
  unblock: '已撤销',
  mute: '已静音',
  unmute: '已撤销'
};
const isUndo = (action) => action === 'unblock' || action === 'unmute';

const $ = (id) => document.getElementById(id);

let settings = {
  ...DEFAULT_SETTINGS,
  langFilter: { ...DEFAULT_SETTINGS.langFilter }
};
let history = [];
let langFilter = settings.langFilter;
let langState = null;
let layoutState = null;
let statTimer = 0;

/* ---------------- 工具 ---------------- */

async function activeTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  } catch (_) {
    return null;
  }
}

async function askTab(message) {
  const tab = await activeTab();
  if (!tab || typeof tab.id !== 'number') return null;
  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch (_) {
    return null; // 该标签页没有我们的 content script
  }
}

function relativeTime(ts) {
  const diff = Date.now() - ts;
  if (diff < 60e3) return '刚刚';
  if (diff < 3600e3) return Math.floor(diff / 60e3) + ' 分钟前';
  if (diff < 86400e3) return Math.floor(diff / 3600e3) + ' 小时前';
  return Math.floor(diff / 86400e3) + ' 天前';
}

function saveSettings() {
  chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

function saveHistory() {
  chrome.storage.local.set({ [HISTORY_KEY]: history });
}

/* ---------------- 渲染 ---------------- */

function setStatus(kind, text) {
  const el = $('status');
  el.className = 'status status--' + kind;
  el.textContent = text;
}

function renderHistory() {
  const ul = $('history');
  ul.textContent = '';

  if (!history.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '还没有记录';
    ul.appendChild(li);
    return;
  }

  for (const item of history.slice(0, 20)) {
    const li = document.createElement('li');

    const undone = isUndo(item.action);
    const tag = document.createElement('span');
    tag.className = 'tag' + (undone ? ' tag--undo' : '');
    tag.textContent = HISTORY_TAG[item.action] || item.action;
    li.appendChild(tag);

    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = '@' + item.handle;
    li.appendChild(who);

    const when = document.createElement('span');
    when.className = 'when';
    when.textContent = relativeTime(item.at);
    li.appendChild(when);

    if (!undone) {
      const undoType = item.action === 'mute' ? 'xqb:unmute' : 'xqb:unblock';
      const undoAction = item.action === 'mute' ? 'unmute' : 'unblock';
      const undo = document.createElement('button');
      undo.type = 'button';
      undo.className = 'undo';
      undo.textContent = '撤销';
      undo.addEventListener('click', async () => {
        undo.disabled = true;
        undo.textContent = '…';
        const res = await askTab({ type: undoType, handle: item.handle });
        if (res && res.ok) {
          history = [
            { handle: item.handle, at: Date.now(), action: undoAction }
          ].concat(history).slice(0, 200);
          saveHistory();
          renderHistory();
        } else {
          undo.disabled = false;
          undo.textContent = '失败';
          setTimeout(() => (undo.textContent = '撤销'), 1600);
        }
      });
      li.appendChild(undo);
    }

    ul.appendChild(li);
  }
}

function renderLangChips() {
  const wrap = $('langChips');
  wrap.textContent = '';

  const chosen = L.list(langFilter);
  const preset = L.LANGS.map((entry) => entry[0]);
  const extra = chosen.filter((code) => preset.indexOf(code) === -1);

  for (const code of preset.concat(extra)) {
    const on = chosen.indexOf(code) !== -1;
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip' + (on ? ' chip--on' : '');
    chip.dataset.code = code;
    chip.textContent = L.name(code);
    chip.title = code + (on ? '：点击恢复显示' : '：点击隐藏');
    chip.setAttribute('aria-pressed', String(on));
    chip.addEventListener('click', () => toggleLang(code));
    wrap.appendChild(chip);
  }

  renderLangStat();
}

function renderLangStat() {
  const el = $('langStat');
  if (!el) return;

  if (!langState) {
    el.textContent = '';
    return;
  }

  const hidden = langState.hidden || 0;
  if (!hidden) {
    el.textContent = L.active(langFilter) ? '当前页面暂无命中' : '';
    return;
  }

  const counts = langState.counts || {};
  const parts = Object.keys(counts)
    .sort((a, b) => counts[b] - counts[a])
    .slice(0, 3)
    .map((code) => L.name(code) + ' ' + counts[code]);

  el.textContent = '已隐藏 ' + hidden + ' 条 · ' + parts.join(' · ');
  el.title = el.textContent;
}

function renderGifControls() {
  const cfg = GIF.normalize(settings.gifDownload);
  const row = $('gifFormatRow');
  const gifBtn = $('gifFmtGif');
  const mp4Btn = $('gifFmtMp4');
  const hint = $('gifHint');
  if (row) row.classList.toggle('gif-format--off', !cfg.enabled);
  if (gifBtn) {
    const on = cfg.format === 'gif';
    gifBtn.classList.toggle('chip--on', on);
    gifBtn.setAttribute('aria-pressed', String(on));
  }
  if (mp4Btn) {
    const on = cfg.format === 'mp4';
    mp4Btn.classList.toggle('chip--on', on);
    mp4Btn.setAttribute('aria-pressed', String(on));
  }
  if (hint) {
    hint.textContent =
      cfg.format === 'mp4'
        ? '浮在 GIF 画面右上角，点击直接保存 X 原始 .mp4 视频'
        : '浮在 GIF 画面右上角，纯本地转码为真 .gif，不经过第三方服务器';
  }
}

function renderLayoutControls() {
  const cfg = LAYOUT.normalize(settings.layout);
  const colMap = {
    1: $('layoutCol1'),
    2: $('layoutCol2'),
    3: $('layoutCol3')
  };
  for (const key of [1, 2, 3]) {
    const btn = colMap[key];
    if (!btn) continue;
    const on = cfg.columns === key;
    btn.classList.toggle('chip--on', on);
    btn.setAttribute('aria-pressed', String(on));
  }
  const previewToggle = $('layoutPreview');
  if (previewToggle) previewToggle.checked = Boolean(cfg.preview);
  const hideSidebarToggle = $('layoutHideSidebar');
  if (hideSidebarToggle) hideSidebarToggle.checked = Boolean(cfg.hideSidebar);

  const hint = $('layoutHint');
  if (hint) hint.textContent = LAYOUT_COL_HINTS[cfg.columns] || LAYOUT_COL_HINTS[1];

  const stat = $('layoutStat');
  if (!stat) return;
  if (!layoutState || (cfg.columns === 1 && !cfg.preview && !cfg.hideSidebar)) {
    stat.textContent = '';
    return;
  }
  const activeCols = layoutState.activeColumns || 1;
  const parts = [];
  if (cfg.columns >= 2) {
    if (activeCols === cfg.columns) {
      parts.push(activeCols + ' 列生效中');
    } else if (activeCols >= 2) {
      parts.push('窄屏降为 ' + activeCols + ' 列');
    } else {
      parts.push('当前页 / 窄屏单栏');
    }
  }
  if (cfg.preview) {
    parts.push(layoutState.previewActive ? '预览已就绪' : '当前页不拦截');
  }
  if (cfg.hideSidebar) parts.push('X 右侧栏已隐藏');
  stat.textContent = parts.join(' · ');
}

async function refreshLangStat() {
  const state = await askTab({ type: 'xqb:state' });
  langState = state && state.ok ? state.lang : null;
  layoutState = state && state.ok ? state.layout : null;
  renderLangStat();
  renderLayoutControls();
}

function refreshLangStatSoon() {
  clearTimeout(statTimer);
  statTimer = setTimeout(refreshLangStat, 220);
}

function saveLangFilter(next) {
  langFilter = { enabled: Boolean(next.enabled), langs: L.list(next) };
  settings.langFilter = langFilter;
  saveSettings();
  renderLangChips();
  refreshLangStatSoon();
}

function toggleLang(code) {
  const key = L.baseCode(code);
  const chosen = L.list(langFilter);
  const at = chosen.indexOf(key);
  if (at === -1) chosen.push(key);
  else chosen.splice(at, 1);
  saveLangFilter({ enabled: langFilter.enabled, langs: chosen });
}

function addCustomLang(raw) {
  const input = $('langInput');
  const hint = $('langHint');
  const code = L.baseCode(raw);

  if (!/^[a-z]{2,3}$/.test(code)) {
    input.classList.add('lang-input--bad');
    hint.textContent = '语言代码是 2–3 个字母，例如 uk（乌克兰语）、yue（粤语）。';
    return;
  }

  input.classList.remove('lang-input--bad');
  hint.textContent = LANG_HINT;
  input.value = '';

  const chosen = L.list(langFilter);
  if (chosen.indexOf(code) !== -1) {
    renderLangChips();
    return;
  }
  chosen.push(code);
  saveLangFilter({ enabled: true, langs: chosen });
}

function renderCreds(creds) {
  const el = $('creds');
  if (!creds) {
    el.textContent = '';
    return;
  }
  const flags = [
    'Bearer ' + (creds.authorization ? '✓' : '✗'),
    'csrf ' + (creds.csrf ? '✓' : '✗'),
    'GraphQL 模板 ' + (creds.templates && creds.templates.length ? creds.templates.join('/') : '未学到')
  ];
  el.textContent = flags.join(' · ');
}

/* ---------------- 初始化 ---------------- */

async function init() {
  const bag = await chrome.storage.local.get([SETTINGS_KEY, HISTORY_KEY]);
  settings = { ...DEFAULT_SETTINGS, ...(bag[SETTINGS_KEY] || {}) };
  settings.langFilter = L.normalize(settings.langFilter);
  settings.gifDownload = GIF.normalize(settings.gifDownload);
  settings.layout = LAYOUT.normalize(settings.layout);
  langFilter = settings.langFilter;
  history = Array.isArray(bag[HISTORY_KEY]) ? bag[HISTORY_KEY] : [];

  $('enabled').checked = settings.enabled !== false;
  $('confirm').checked = Boolean(settings.confirm);
  $('gifEnabled').checked = settings.gifDownload.enabled;
  $('langEnabled').checked = Boolean(langFilter.enabled);
  $('langHint').textContent = LANG_HINT;
  renderLayoutControls();
  renderGifControls();
  renderLangChips();

  const setLayoutCols = (columns) => {
    settings.layout = { ...LAYOUT.normalize(settings.layout), columns };
    saveSettings();
    renderLayoutControls();
    refreshLangStatSoon();
  };
  $('layoutCol1').addEventListener('click', () => setLayoutCols(1));
  $('layoutCol2').addEventListener('click', () => setLayoutCols(2));
  $('layoutCol3').addEventListener('click', () => setLayoutCols(3));
  $('layoutPreview').addEventListener('change', (e) => {
    settings.layout = { ...LAYOUT.normalize(settings.layout), preview: e.target.checked };
    saveSettings();
    renderLayoutControls();
    refreshLangStatSoon();
  });
  $('layoutHideSidebar').addEventListener('change', (e) => {
    settings.layout = { ...LAYOUT.normalize(settings.layout), hideSidebar: e.target.checked };
    saveSettings();
    renderLayoutControls();
    refreshLangStatSoon();
  });

  $('enabled').addEventListener('change', (e) => {
    settings.enabled = e.target.checked;
    saveSettings();
  });
  $('confirm').addEventListener('change', (e) => {
    settings.confirm = e.target.checked;
    saveSettings();
  });
  $('gifEnabled').addEventListener('change', (e) => {
    settings.gifDownload = { ...GIF.normalize(settings.gifDownload), enabled: e.target.checked };
    saveSettings();
    renderGifControls();
  });
  const setGifFormat = (format) => {
    settings.gifDownload = { ...GIF.normalize(settings.gifDownload), format };
    saveSettings();
    renderGifControls();
  };
  $('gifFmtGif').addEventListener('click', () => setGifFormat('gif'));
  $('gifFmtMp4').addEventListener('click', () => setGifFormat('mp4'));
  $('langEnabled').addEventListener('change', (e) => {
    saveLangFilter({ enabled: e.target.checked, langs: langFilter.langs });
  });
  $('langForm').addEventListener('submit', (e) => {
    e.preventDefault();
    addCustomLang($('langInput').value);
  });
  $('langInput').addEventListener('input', () => {
    $('langInput').classList.remove('lang-input--bad');
    $('langHint').textContent = LANG_HINT;
  });
  $('clear').addEventListener('click', () => {
    history = [];
    saveHistory();
    renderHistory();
  });

  renderHistory();

  const tab = await activeTab();
  const onX = Boolean(tab && tab.url && /^https?:\/\/(x|twitter)\.com\//.test(tab.url));
  if (!onX) {
    setStatus('idle', '不在 X 页面：打开 x.com 才会出现按钮');
    renderCreds(null);
    return;
  }

  const state = await askTab({ type: 'xqb:state' });
  if (!state || !state.ok) {
    setStatus('warn', '没连上页面：刷新一次 x.com');
    renderCreds(null);
    return;
  }

  renderCreds(state.creds);
  langState = state.lang || null;
  layoutState = state.layout || null;
  renderLangStat();
  renderLayoutControls();
  if (state.creds && (state.creds.authorization || state.creds.csrf)) {
    setStatus('ok', '已连接 x.com，可以一键屏蔽 / 静音');
  } else {
    setStatus('warn', '还没抓到登录凭据：刷新一次 x.com');
  }
}

document.addEventListener('DOMContentLoaded', init);
if (document.readyState !== 'loading') init();
