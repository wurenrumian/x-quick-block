/*
 * 语言过滤：X 会给每条帖子的正文标上语言。
 * 旧布局是 <div data-testid="tweetText" lang="en">，
 * 2026 新布局去掉了 testid，正文变成 <div dir="auto" lang="en" class="... whitespace-pre-wrap ...">。
 * 这个模块只做三件事：读出语言、判断该不该藏、藏起来 / 放出来。
 * 不发任何请求，也不碰 X 的拉黑名单 —— 纯本地收起。
 *
 * 自动翻译的坑：X 把正文换成译文后，正文的 lang 会跟着变成译文语言
 * （英语帖译成中文后 lang="zh"）。所以已翻译的帖子要回到原文语言：
 *   1. 优先读「翻译自 英语 / Translated from English」这一行里的语言名；
 *   2. 读不到时，如果 lang 恰好是界面语言，就当它是译文语言、宁可不隐藏。
 */
(() => {
  'use strict';

  const XBLK = (globalThis.XBLK = globalThis.XBLK || {});

  const SEL_TWEET = 'article';
  /* 新布局正文是 div[dir="auto"] + whitespace-pre-wrap，语言写在 lang 上；
     被自动翻译过的正文没有 lang，但仍是同一个正文容器。旧布局的 tweetText 继续保留 */
  const SEL_TEXT =
    '[data-testid="tweetText"], article div[dir="auto"][lang], ' +
    'article div[dir="auto"][class*="whitespace-pre-wrap"]';
  const HIDDEN = 'xqb-lang-hidden';

  /* X 用这些值表示「没识别出来」，按没有语言处理 */
  const NO_LANG = new Set(['', 'und', 'zxx', 'qme', 'qam', 'qct', 'qht', 'qst', 'mis', 'mul']);

  /* 「显示原文」按钮：只有被翻译的帖子才有 */
  const SHOW_ORIGINAL_RE = new RegExp(
    '^(?:显示原文|顯示原文|原文を表示|オリジナルを表示|원문 보기|Mostrar original|Ver original|' +
      "Afficher l'original|Voir l'original|Original anzeigen|Originaltext anzeigen|Показать оригинал|" +
      'Mostra originale|Orijinali göster|Oorspronkelijke weergeven|Pokaż oryginał|Visa original|' +
      'Hiển thị bản gốc|Tampilkan asli|عرض الأصل|הצג מקור|मूल दिखाएँ|(?:Show|View) original(?: post)?)$',
    'i'
  );

  /* 「翻译自 xx」：捕获原文语言名（界面语言是哪种，名字就是哪种） */
  const FROM_RE = new RegExp(
    "(?:翻译自|翻譯自|Translated from|翻訳[:：]?|번역[:：]?|Traducido (?:de|del)|" +
      "Traduit (?:de|du|des|d')|Übersetzt aus(?: dem| der)?|Переведено с(?:о)?|Tłumaczenie z|" +
      "Vertaald uit(?: het)?|Traduzido (?:de|do|da)|Tradotto da(?:l|ll'| dall')?|Çeviri[:：]?|" +
      'ترجمه از|תורגם מ|Diterjemahkan dari|Dịch từ|Terjemahan dari)\\s*[:：]?\\s*([^\\s·•\\n]{1,40})',
    'i'
  );

  /* 弹窗里做成可点的语言；顺序大致按常见程度，代码用 ISO 639-1 */
  const LANGS = [
    ['en', '英语'],
    ['zh', '中文'],
    ['ja', '日语'],
    ['ko', '韩语'],
    ['ru', '俄语'],
    ['ar', '阿拉伯语'],
    ['es', '西班牙语'],
    ['fr', '法语'],
    ['de', '德语'],
    ['pt', '葡萄牙语'],
    ['vi', '越南语'],
    ['th', '泰语'],
    ['hi', '印地语'],
    ['tr', '土耳其语'],
    ['id', '印尼语'],
    ['fa', '波斯语']
  ];
  const NAMES = new Map(LANGS);

  /* Intl.DisplayNames 之外的小名/简称（X 的中文文案偶尔用简称） */
  const NAME_ALIASES = new Map([
    ['印尼语', 'id'], ['印度尼西亚语', 'id'],
    ['英文', 'en'], ['日文', 'ja'], ['韩文', 'ko'], ['法文', 'fr'], ['德文', 'de'],
    ['俄文', 'ru'], ['西班牙文', 'es'], ['葡萄牙文', 'pt'], ['阿拉伯文', 'ar'],
    ['泰文', 'th'], ['越南文', 'vi'], ['土耳其文', 'tr'], ['波斯文', 'fa'], ['印地文', 'hi'],
    ['意大利文', 'it'], ['義大利文', 'it'], ['荷兰文', 'nl'], ['荷蘭文', 'nl']
  ]);

  /* 用来把「翻译自 xx」里的名字反向查回代码；表由 Intl.DisplayNames 生成 */
  const NAME_CODES = [
    'en', 'zh', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'ru', 'ar', 'es', 'fr', 'de', 'pt', 'it', 'nl',
    'pl', 'tr', 'vi', 'th', 'hi', 'id', 'fa', 'uk', 'he', 'ms', 'sv', 'da', 'fi', 'no', 'nb', 'nn',
    'cs', 'el', 'ro', 'hu', 'bg', 'sr', 'hr', 'sk', 'sl', 'lt', 'lv', 'et', 'bn', 'ur', 'ta', 'te',
    'ml', 'mr', 'gu', 'pa', 'ne', 'si', 'km', 'lo', 'my', 'ka', 'hy', 'az', 'kk', 'ky', 'uz', 'mn',
    'sw', 'am', 'af', 'fil', 'is', 'ga', 'cy', 'eu', 'ca', 'gl', 'sq', 'bs', 'mk', 'mt', 'be', 'yi',
    'ug', 'bo', 'ps', 'ku', 'sd', 'so', 'ha', 'ig', 'yo', 'zu', 'xh', 'st', 'tn', 'sn', 'rw', 'mg',
    'eo', 'la', 'co', 'haw', 'mi', 'sm', 'to', 'fj', 'ty', 'kl', 'se',
    'pt-BR', 'pt-PT', 'es-419', 'fr-CA', 'en-GB', 'sr-Latn'
  ];

  /* X 有时给 "zh-Hans" / "pt_BR" 这种，统一取主语言 */
  function baseCode(value) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .split(/[-_]/)[0];
  }

  function name(code) {
    const key = baseCode(code);
    if (!key) return '';
    return NAMES.get(key) || key.toUpperCase();
  }

  function uiLang() {
    const raw = (document.documentElement && document.documentElement.lang) || '';
    return raw || (typeof navigator !== 'undefined' && navigator.language) || 'en';
  }

  /**
   * 引用推文里的正文也带 tweetText，但它不代表整条帖子：
   * X 把引用块包在 role="link" 的容器里，正文嵌在里面的都跳过。
   */
  function insideQuote(el, card) {
    let node = el.parentElement;
    while (node && node !== card) {
      if (node.getAttribute && node.getAttribute('role') === 'link') return true;
      node = node.parentElement;
    }
    return false;
  }

  /* ---------------- 把「翻译自 xx」里的语言名换成代码 ---------------- */

  let nameMaps = null;
  let nameMapsUi = '';

  function normalizeName(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/[（(].*$/, '')
      .replace(/[\s·•.,，。、:：;；'"“”‘’「」『』()（）[\]{}<>\-–—_/\\]/g, '')
      .trim();
  }

  function buildNameMaps() {
    const ui = uiLang();
    if (nameMaps && nameMapsUi === ui) return nameMaps;
    nameMaps = new Map();
    nameMapsUi = ui;

    /* 先按界面语言，再按英文兜底（X 的文案偶尔混用） */
    for (const tag of [ui, 'en']) {
      let dn = null;
      try {
        dn = new Intl.DisplayNames([tag], { type: 'language' });
      } catch (_) {
        continue;
      }
      for (const code of NAME_CODES) {
        let label = '';
        try {
          label = dn.of(code) || '';
        } catch (_) {
          /* 该语言下没有这个名字 */
        }
        const key = normalizeName(label);
        if (key && !nameMaps.has(key)) nameMaps.set(key, baseCode(code));
      }
    }
    return nameMaps;
  }

  function codeFromName(value) {
    const key = normalizeName(value);
    if (!key) return '';
    if (NAME_ALIASES.has(key)) return NAME_ALIASES.get(key);
    const maps = buildNameMaps();
    if (maps.has(key)) return maps.get(key);

    /* 「日语 / 日文 / 日語」这类写法差异：去掉语言后缀再试一次 */
    const bare = key.replace(/(?:语|語|文)$/, '');
    if (bare && NAME_ALIASES.has(bare)) return NAME_ALIASES.get(bare);
    if (bare && maps.has(bare)) return maps.get(bare);

    /* 真实 DOM 里「翻译自日语显示原文」可能是连在一起的：
       从长到短试前缀，让粘在后面的按钮文案不影响语言名 */
    for (let len = key.length - 1; len >= 2; len--) {
      const part = key.slice(0, len);
      if (NAME_ALIASES.has(part)) return NAME_ALIASES.get(part);
      if (maps.has(part)) return maps.get(part);
      const trimmed = part.replace(/(?:语|語|文)$/, '');
      if (trimmed !== part) {
        if (NAME_ALIASES.has(trimmed)) return NAME_ALIASES.get(trimmed);
        if (maps.has(trimmed)) return maps.get(trimmed);
      }
    }
    return '';
  }

  function parseSourceName(text) {
    const m = FROM_RE.exec(String(text || ''));
    return m && m[1] ? m[1].replace(/[，,。.、]+$/, '') : '';
  }

  /* ---------------- 判断这条帖子是不是被翻译了 ---------------- */

  function findSourceBar(card) {
    for (const bar of card.querySelectorAll('div[dir]')) {
      if (bar.matches(SEL_TEXT)) continue;       // 正文本身不是提示条
      if (bar.querySelector(SEL_TEXT)) continue; // 包着正文的容器也不算
      if (insideQuote(bar, card)) continue;      // 引用推文的提示条
      if (!bar.querySelector('svg')) continue;   // 提示条上有 Grok 图标
      const text = (bar.textContent || '').trim();
      if (!text || text.length > 80) continue;
      if (FROM_RE.test(text)) return bar;
    }
    return null;
  }

  function sourceNameAround(el, card) {
    let node = el;
    for (let depth = 0; depth < 4 && node && node !== card; depth++) {
      const text = (node.textContent || '').trim();
      if (text && text.length <= 100) {
        const source = parseSourceName(text);
        if (source) return source;
      }
      node = node.parentElement;
    }
    return '';
  }

  /**
   * @returns {{translated: boolean, source: string}} source 是原文语言代码，识别不出时为 ''
   */
  function translation(card) {
    if (!card || !card.matches || !card.matches(SEL_TWEET)) return { translated: false, source: '' };

    for (const el of card.querySelectorAll('button, [role="button"]')) {
      if (el.closest(SEL_TWEET) !== card || insideQuote(el, card)) continue;
      const label = (el.textContent || '').trim();
      if (!label || label.length > 40 || !SHOW_ORIGINAL_RE.test(label)) continue;

      const source = codeFromName(sourceNameAround(el, card));
      if (source) return { translated: true, source };

      const bar = findSourceBar(card);
      return {
        translated: true,
        source: bar ? codeFromName(parseSourceName(bar.textContent)) : ''
      };
    }

    /* 没有「显示原文」按钮时，也可能只有一条静态的「翻译自 xx」 */
    const bar = findSourceBar(card);
    if (bar) {
      return { translated: true, source: codeFromName(parseSourceName(bar.textContent)) };
    }

    return { translated: false, source: '' };
  }

  /* 页面上实际显示的语言（自动翻译后可能是译文语言） */
  function shownLang(card) {
    for (const el of card.querySelectorAll(SEL_TEXT)) {
      if (el.closest(SEL_TWEET) !== card || insideQuote(el, card)) continue;
      /* 「显示更多」按钮也带 lang（界面语言），不能拿它当正文语言 */
      const inner = el.querySelector('[lang]:not(button):not([role="button"])');
      const code = baseCode(el.getAttribute('lang') || (inner && inner.getAttribute('lang')) || '');
      return NO_LANG.has(code) ? '' : code;
    }
    return '';
  }

  /**
   * 这条帖子该按哪种语言过滤。
   * 未翻译：就是正文的 lang。
   * 已翻译：优先用「翻译自 xx」的原文语言；识别不出时，如果 lang 等于界面语言
   * （说明它就是译文语言）就返回 ''，绝不按译文语言误伤。
   * 纯图片/视频帖没有 tweetText，返回 ''（不过滤）。
   */
  function detect(card) {
    if (!card || card.nodeType !== 1 || !card.matches(SEL_TWEET)) return '';

    const info = translation(card);
    const shown = shownLang(card);
    if (!info.translated) return shown;
    if (info.source) return info.source;

    const ui = baseCode(uiLang());
    return shown && shown !== ui ? shown : '';
  }

  /* settings.langFilter = { enabled: boolean, langs: ['en', 'ja', ...] } */

  function list(filter) {
    const out = [];
    const src = filter && Array.isArray(filter.langs) ? filter.langs : [];
    for (const raw of src) {
      const code = baseCode(raw);
      if (code && out.indexOf(code) === -1) out.push(code);
    }
    return out;
  }

  function normalize(filter) {
    return {
      enabled: Boolean(filter && filter.enabled),
      langs: list(filter)
    };
  }

  function active(filter) {
    return Boolean(filter && filter.enabled) && list(filter).length > 0;
  }

  function has(filter, code) {
    const key = baseCode(code);
    return Boolean(key) && list(filter).indexOf(key) !== -1;
  }

  function shouldHide(filter, code) {
    return active(filter) && has(filter, code);
  }

  /**
   * 把过滤结果套到一条帖子上，返回是否被藏起来。
   * data-xqb-lang 不论开关都写上，弹窗统计和快捷按钮都要用它。
   */
  function apply(card, code, filter) {
    if (!card || card.nodeType !== 1 || !card.matches(SEL_TWEET)) return false;
    const langCode = code === undefined ? detect(card) : baseCode(code);
    if (langCode) card.dataset.xqbLang = langCode;
    else delete card.dataset.xqbLang;
    const hide = Boolean(langCode) && shouldHide(filter, langCode);
    card.classList.toggle(HIDDEN, hide);
    return hide;
  }

  /** 当前页面上被语言过滤藏起来的帖子数，按语言分组 */
  function summary() {
    const counts = {};
    let hidden = 0;
    for (const card of document.querySelectorAll(SEL_TWEET)) {
      const code = card.dataset.xqbLang;
      if (!code || !card.classList.contains(HIDDEN)) continue;
      hidden += 1;
      counts[code] = (counts[code] || 0) + 1;
    }
    return { hidden, counts };
  }

  XBLK.lang = {
    LANGS,
    HIDDEN,
    baseCode,
    name,
    detect,
    translation,
    list,
    normalize,
    active,
    has,
    shouldHide,
    apply,
    summary
  };
})();
