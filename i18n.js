// Языки расширения. Подключается в окне расширения (popup.html) и в фоновом скрипте (background.js).
//
// Языки лежат в папке lang как <код>.json (ru.json, en.json, kk.json, pt-br.json...). Список файлов читается
// из самой папки, поэтому новый язык достаточно положить в lang: скрипты и manifest.json трогать не нужно.
// Формат файла: плоский JSON «ключ: текст». Параметры в тексте: %s (по порядку) или %1$s, %2$s (по номеру).
// Служебные ключи языка: language.name, language.flag, language.codes, language.search, language.dir.
// Чего нет в выбранном языке (или оставлено пустым), берётся из ru.json.
(function () {
  'use strict';

  const BASE = 'ru';           // основной язык: из него берутся тексты, которых нет в выбранном
  const FOLDER = 'lang/';
  const ext = typeof chrome !== 'undefined' ? chrome : null;

  // Языки с письмом справа налево. Нужны, только если в файле языка нет ключа language.dir
  const RTL_BASES = ['ar', 'he', 'iw', 'fa', 'ur', 'ps', 'sd', 'ug', 'yi', 'dv', 'ckb', 'ks', 'azb', 'pnb', 'skr', 'syr', 'nqo', 'rhg'];

  // Запасной список имён файлов, если браузер не умеет читать папку расширения (в Chrome читает)
  const PROBE_CODES = ('aa ab af ak am an ar as av ay az ba be bg bh bi bm bn bo br bs ca ce ch co cr cs cu cv cy da de dv dz ee el en eo es et eu ' +
    'fa ff fi fj fo fr fy ga gd gl gn gu gv ha he hi ho hr ht hu hy hz ia id ie ig ii ik io is it iu ja jv ka kg ki kj kk kl km kn ko kr ks ku kv kw ky ' +
    'la lb lg li ln lo lt lu lv mg mh mi mk ml mn mr ms mt my na nb nd ne ng nl nn no nr nv ny oc oj om or os pa pi pl ps pt qu rm rn ro ru rw sa sc sd ' +
    'se sg si sk sl sm sn so sq sr ss st su sv sw ta te tg th ti tk tl tn to tr ts tt tw ty ug uk ur uz ve vi vo wa wo xh yi yo za zh zu ' +
    'zh-cn zh-tw zh-hk pt-br pt-pt en-us en-gb es-mx es-es fr-ca').split(' ');

  const I18N = {
    base: BASE,
    code: BASE,        // язык, который реально применён
    requested: 'auto', // что выбрано: 'auto' или код
    dir: 'ltr',
    strings: {},       // ru.json, поверх него выбранный язык
    meta: {},          // служебные ключи выбранного языка
    ready: null
  };

  // ---------- файлы ----------

  function fileUrl(code) {
    return ext.runtime.getURL(FOLDER + encodeURIComponent(code) + '.json');
  }

  async function readFile(code) {
    const res = await fetch(fileUrl(code));
    if (!res.ok) throw new Error(code + '.json: ' + res.status);
    const text = (await res.text()).replace(/^﻿/, ''); // редакторы под Windows любят ставить BOM
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(code + '.json: ожидался объект');
    return data;
  }

  async function fileExists(code) {
    try { return (await fetch(fileUrl(code))).ok; } catch (e) { return false; }
  }

  // Имена файлов в папке lang (без .json). null, если браузер не даёт читать папку
  function listCodes() {
    return new Promise((resolve) => {
      try {
        if (!ext || !ext.runtime || !ext.runtime.getPackageDirectoryEntry) return resolve(null);
        ext.runtime.getPackageDirectoryEntry((root) => {
          if (!root) return resolve(null);
          root.getDirectory(FOLDER.replace('/', ''), {}, (dir) => {
            const reader = dir.createReader();
            const names = [];
            const next = () => reader.readEntries((entries) => {
              if (!entries.length) return resolve(names);
              entries.forEach((e) => { if (e.isFile && /\.json$/i.test(e.name)) names.push(e.name.slice(0, -5)); });
              next(); // папка отдаётся порциями, читаем до пустой порции
            }, () => resolve(names));
            next();
          }, () => resolve([]));
        });
      } catch (e) { resolve(null); }
    });
  }

  async function probeCodes() {
    const found = [];
    await Promise.all(PROBE_CODES.map(async (c) => { if (await fileExists(c)) found.push(c); }));
    return found;
  }

  // ---------- описание языка ----------

  function splitCodes(value) {
    return String(value || '').toLowerCase().split(/[,;\s]+/).map((s) => s.replace('_', '-')).filter(Boolean);
  }

  function dirOf(code, data) {
    const d = String((data && data['language.dir']) || '').trim().toLowerCase();
    if (d === 'rtl' || d === 'ltr') return d;
    const base = String(code).toLowerCase().split(/[-_]/)[0];
    return RTL_BASES.indexOf(base) >= 0 ? 'rtl' : 'ltr';
  }

  function metaOf(code, data) {
    const str = (k) => (typeof data[k] === 'string' ? data[k].trim() : '');
    const codes = splitCodes(str('language.codes'));
    if (codes.indexOf(String(code).toLowerCase()) < 0) codes.unshift(String(code).toLowerCase());
    return {
      code,
      name: str('language.name') || String(code).toUpperCase(),
      flag: str('language.flag'),
      codes,
      search: str('language.search'),
      dir: dirOf(code, data)
    };
  }

  let metaCache = null; // все языки с описанием, заполняется по требованию

  async function listLanguages(force) {
    if (metaCache && !force) return metaCache;
    let names = await listCodes();
    if (!names) names = await probeCodes();
    if (names.indexOf(BASE) < 0) names.push(BASE);
    const list = [];
    await Promise.all(names.map(async (code) => {
      try { list.push(metaOf(code, await readFile(code))); }
      catch (e) { console.warn('Язык пропущен:', e.message); }
    }));
    // По имени файла: порядок понятен и не зависит от того, каким письмом написано название
    const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
    list.sort((a, b) => collator.compare(a.code, b.code));
    metaCache = list;
    return list;
  }

  // ---------- выбор языка «Авто» ----------

  function browserTags() {
    const tags = [];
    try { if (ext && ext.i18n && ext.i18n.getUILanguage) tags.push(ext.i18n.getUILanguage()); } catch (e) { /* нет */ }
    try { (navigator.languages || []).forEach((l) => tags.push(l)); } catch (e) { /* нет */ }
    try { if (navigator.language) tags.push(navigator.language); } catch (e) { /* нет */ }
    const seen = [];
    tags.forEach((t) => { const s = String(t).toLowerCase().replace('_', '-'); if (s && seen.indexOf(s) < 0) seen.push(s); });
    return seen;
  }

  // Язык браузера -> файл. Сначала по имени файла (ru-ru, потом ru), потом по language.codes внутри файлов
  async function resolveAuto(names) {
    const lower = names ? names.map((n) => [n.toLowerCase(), n]) : null;
    let metas = null;
    for (const tag of browserTags()) {
      const base = tag.split('-')[0];
      for (const cand of (base === tag ? [tag] : [tag, base])) {
        if (lower) {
          const hit = lower.find((p) => p[0] === cand);
          if (hit) return hit[1];
        } else if (await fileExists(cand)) {
          return cand;
        }
      }
      if (lower) {
        if (!metas) metas = await listLanguages();
        const byCode = metas.find((m) => m.codes.indexOf(tag) >= 0) || metas.find((m) => m.codes.indexOf(base) >= 0);
        if (byCode) return byCode.code;
      }
    }
    return BASE;
  }

  // ---------- загрузка ----------

  async function use(requested) {
    requested = requested || 'auto';
    const names = await listCodes();
    const wanted = requested === 'auto' ? await resolveAuto(names) : requested;

    let base = {};
    try { base = await readFile(BASE); } catch (e) { console.error('Нет основного языка:', e.message); }
    let chosen = null;
    let code = BASE;
    if (wanted !== BASE) {
      try { chosen = await readFile(wanted); code = wanted; }
      catch (e) { console.warn('Язык не загрузился, берём основной:', e.message); }
    }

    const strings = {};
    Object.keys(base).forEach((k) => { if (typeof base[k] === 'string') strings[k] = base[k]; });
    if (chosen) {
      Object.keys(chosen).forEach((k) => {
        if (typeof chosen[k] === 'string' && chosen[k].trim() !== '') strings[k] = chosen[k];
      });
    }
    I18N.requested = requested;
    I18N.code = code;
    I18N.strings = strings;
    I18N.meta = metaOf(code, chosen || base);
    I18N.dir = I18N.meta.dir;
    return I18N;
  }

  // Выбранный язык кладём в хранилище: из него берут тексты плашки на страницах (content.js)
  async function syncStorage() {
    const cur = await ext.storage.local.get({ langCode: 'auto', langStrings: null, langDir: null, langResolved: null });
    // Если язык успели сменить, пока этот загружался, чужие устаревшие тексты в хранилище не пишем
    if ((cur.langCode || 'auto') !== I18N.requested) return false;
    if (cur.langDir === I18N.dir && cur.langResolved === I18N.code &&
        JSON.stringify(cur.langStrings) === JSON.stringify(I18N.strings)) return false;
    await ext.storage.local.set({ langStrings: I18N.strings, langDir: I18N.dir, langResolved: I18N.code });
    return true;
  }

  // ---------- тексты ----------

  function has(key) { return typeof I18N.strings[key] === 'string'; }

  function format(text, args) {
    let i = 0;
    return text.replace(/%(?:(\d+)\$)?s/g, (m, n) => {
      const v = args[n ? Number(n) - 1 : i++];
      return v === undefined || v === null ? '' : String(v);
    });
  }

  function t(key, ...args) {
    const text = I18N.strings[key];
    if (typeof text !== 'string') return key; // сразу видно, что ключа не хватает
    return args.length ? format(text, args) : text;
  }

  function escapeText(s) {
    // &lt; &gt; &amp; в текстах уже записаны как сущности: их не двоим
    return s.replace(/&(?!(?:lt|gt|amp|quot|apos|#\d{1,6}|#x[0-9a-f]{1,5});)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  // Текст с простой разметкой: разрешены только <b>, <i>, <code>, <br>. Всё остальное выводится как обычный текст
  function html(key, ...args) {
    const text = I18N.strings[key];
    if (typeof text !== 'string') return escapeText(key);
    const safe = text.split(/(<\/?(?:b|i|code|br)\s*\/?>)/gi).map((part, i) => {
      if (i % 2 === 0) return escapeText(part);
      const m = /^<(\/?)(b|i|code|br)/i.exec(part);
      return '<' + m[1] + m[2].toLowerCase() + '>';
    }).join('');
    return args.length ? format(safe, args.map((a) => escapeText(String(a)))) : safe;
  }

  // Флаг языка эмодзи: «ru» -> 🇷🇺, «gb-sct» -> флаг Шотландии, готовый эмодзи остаётся как есть, пусто -> 🌐
  function flag(spec) {
    spec = String(spec || '').trim();
    if (!spec) return '\u{1F310}';
    if (/^[a-z]{2}$/i.test(spec)) {
      return Array.from(spec.toUpperCase()).map((c) => String.fromCodePoint(0x1F1E6 + c.charCodeAt(0) - 65)).join('');
    }
    const sub = /^([a-z]{2})-([a-z0-9]{1,3})$/i.exec(spec);
    if (sub) {
      const tags = Array.from((sub[1] + sub[2]).toLowerCase()).map((c) => String.fromCodePoint(0xE0000 + c.charCodeAt(0))).join('');
      return '\u{1F3F4}' + tags + '\u{E007F}';
    }
    return spec;
  }

  // ---------- страница ----------

  function apply(root) {
    root = root || document;
    root.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      if (has(k)) el.textContent = I18N.strings[k];
    });
    root.querySelectorAll('[data-i18n-html]').forEach((el) => {
      const k = el.getAttribute('data-i18n-html');
      if (has(k)) el.innerHTML = html(k);
    });
    root.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const k = el.getAttribute('data-i18n-title');
      if (has(k)) el.title = I18N.strings[k];
    });
    root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const k = el.getAttribute('data-i18n-placeholder');
      if (has(k)) el.placeholder = I18N.strings[k];
    });
  }

  // Язык и направление всего окна: для арабского и других языков справа налево интерфейс зеркалится
  function applyDocument() {
    const root = document.documentElement;
    root.lang = I18N.code;
    root.dir = I18N.dir;
  }

  Object.assign(I18N, { use, syncStorage, listLanguages, listCodes, resolveAuto, has, t, html, format, flag, apply, applyDocument, readFile });

  const scope = typeof globalThis !== 'undefined' ? globalThis : self;
  scope.I18N = I18N;
  scope.tr = t;

  // В окне расширения: загружаем язык, переводим разметку и только потом запускаем остальные скрипты
  // (список в data-then), чтобы к их запуску все тексты уже были на месте
  if (typeof document !== 'undefined' && document.currentScript) {
    const then = (document.currentScript.getAttribute('data-then') || '').split(/\s+/).filter(Boolean);
    const start = async () => {
      try {
        const stored = await ext.storage.local.get({ langCode: 'auto' });
        await use(stored.langCode);
        applyDocument();
        apply();
        syncStorage().catch(() => {});
      } catch (e) {
        console.error('Языки:', e);
      }
      document.documentElement.classList.remove('i18n-loading');
      for (const src of then) {
        await new Promise((resolve) => {
          const s = document.createElement('script');
          s.src = src;
          s.onload = s.onerror = resolve;
          document.body.appendChild(s);
        });
      }
    };
    I18N.ready = start();
  }
})();
