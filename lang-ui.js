// Окно выбора языка в шапке: поиск, переключение, скрытие языков. Список языков и тексты берутся из i18n.js (папка lang).
// Выбранный язык хранится в langCode ('auto' или код файла), скрытые языки в langHidden.
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const modal = $('langModal');
  const openBtn = $('langBtn');
  if (!modal || !openBtn || typeof I18N === 'undefined') return;

  const list = $('langList');
  const search = $('langSearch');
  const hint = $('langHint');
  const title = $('langTitle');
  const actions = $('langActions');
  const confirmBox = $('langConfirm');
  const t = (k, ...a) => I18N.t(k, ...a);

  const state = {
    mode: 'list',       // list: общий список, select: галочки, hidden: скрытые языки, confirm: вопрос перед скрытием
    languages: [],
    hidden: new Set(),
    requested: 'auto',
    draft: new Set(),   // отмеченные галочкой (показываемые) языки в режиме select
    autoName: ''
  };

  // ---------- хранилище ----------

  async function loadPrefs() {
    const stored = await chrome.storage.local.get({ langCode: 'auto', langHidden: [] });
    state.requested = typeof stored.langCode === 'string' && stored.langCode ? stored.langCode : 'auto';
    state.hidden = new Set(Array.isArray(stored.langHidden) ? stored.langHidden.filter((c) => typeof c === 'string') : []);
  }

  function saveHidden() {
    return chrome.storage.local.set({ langHidden: Array.from(state.hidden) });
  }

  // ---------- поиск ----------

  function norm(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
  }

  function haystack(meta) {
    return norm([meta.name, meta.code, meta.codes.join(' '), meta.search].join(' '));
  }

  function matches(hay, query) {
    if (!query) return true;
    return query.split(' ').every((part) => hay.indexOf(part) >= 0);
  }

  // ---------- строки списка ----------

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function makeRow(flagText, name, sub, current) {
    const row = el('div', 'lang-item' + (current ? ' current' : ''));
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.appendChild(el('span', 'lang-flag', flagText));
    const text = el('span', 'lang-text');
    text.appendChild(el('span', 'lang-name', name));
    if (sub) text.appendChild(el('span', 'lang-sub', sub));
    row.appendChild(text);
    return row;
  }

  function onActivate(row, fn) {
    row.addEventListener('click', fn);
    row.addEventListener('keydown', (e) => {
      if (e.target !== row) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); }
    });
  }

  function subOf(meta) {
    return meta.code;
  }

  function renderList() {
    const query = norm(search.value);
    list.textContent = '';
    let shown = 0;

    if (state.mode === 'list') {
      const autoHay = norm(t('language.auto') + ' auto');
      if (matches(autoHay, query)) {
        const row = makeRow('\u{1F310}', t('language.auto'), state.autoName ? t('language.auto_now', state.autoName) : '', state.requested === 'auto');
        if (state.requested === 'auto') row.appendChild(el('span', 'lang-check', '✓'));
        onActivate(row, () => choose('auto'));
        list.appendChild(row);
        shown++;
      }
    }

    state.languages.forEach((meta) => {
      const isHidden = state.hidden.has(meta.code);
      if (state.mode === 'list' && isHidden) return;
      if (state.mode === 'hidden' && !isHidden) return;
      if (!matches(haystack(meta), query)) return;

      const current = state.requested === meta.code;
      const row = makeRow(I18N.flag(meta.flag), meta.name, subOf(meta), current && state.mode !== 'select');

      if (state.mode === 'select') {
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = state.draft.has(meta.code);
        // Язык, на котором сейчас работает окно, из общего списка не убрать
        const locked = current && !isHidden;
        if (locked) { box.checked = true; box.disabled = true; }
        box.addEventListener('click', (e) => e.stopPropagation());
        box.addEventListener('change', () => {
          if (box.checked) state.draft.add(meta.code); else state.draft.delete(meta.code);
        });
        row.insertBefore(box, row.firstChild);
        onActivate(row, () => { if (!box.disabled) { box.checked = !box.checked; box.dispatchEvent(new Event('change')); } });
      } else {
        if (current) row.appendChild(el('span', 'lang-check', '✓'));
        if (state.mode === 'hidden') {
          const show = el('button', 'lang-show-btn', t('language.show_in_list'));
          show.type = 'button';
          show.addEventListener('click', async (e) => {
            e.stopPropagation();
            state.hidden.delete(meta.code);
            await saveHidden();
            render();
          });
          row.appendChild(show);
        }
        onActivate(row, () => choose(meta.code));
      }
      list.appendChild(row);
      shown++;
    });

    if (!shown) {
      const noText = state.mode === 'hidden' && !query ? t('language.hidden_empty') : t('language.no_results');
      list.appendChild(el('div', 'lang-empty', noText));
    }
  }

  function button(text, cls, fn) {
    const b = el('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }

  function render() {
    const isConfirm = state.mode === 'confirm';
    search.hidden = isConfirm;
    list.hidden = isConfirm;
    actions.hidden = isConfirm;
    confirmBox.hidden = !isConfirm;
    hint.hidden = state.mode !== 'select';
    hint.textContent = state.mode === 'select' ? t('language.select_hint') : '';

    title.textContent = state.mode === 'hidden' ? t('language.hidden_tab')
      : isConfirm ? t('language.confirm_title')
      : t('language.title');

    actions.textContent = '';
    if (state.mode === 'list') {
      actions.appendChild(button(t('language.hide_btn'), '', startSelect));
      const label = t('language.hidden_tab') + (state.hidden.size ? ' (' + state.hidden.size + ')' : '');
      actions.appendChild(button(label, '', () => setMode('hidden')));
    } else if (state.mode === 'select') {
      actions.appendChild(button(t('language.save'), 'primary', askSave));
      actions.appendChild(button(t('language.cancel'), '', () => setMode('list')));
    } else if (state.mode === 'hidden') {
      actions.appendChild(button(t('language.back'), '', () => setMode('list')));
    }

    if (isConfirm) {
      $('langConfirmText').textContent = t('language.confirm_text');
      $('langConfirmYes').textContent = t('language.confirm_yes');
      $('langConfirmNo').textContent = t('language.cancel');
    } else {
      renderList();
    }
  }

  function setMode(mode) {
    state.mode = mode;
    search.value = '';
    render();
    if (mode !== 'confirm') search.focus();
  }

  // ---------- скрытие языков ----------

  function startSelect() {
    state.draft = new Set(state.languages.filter((m) => !state.hidden.has(m.code)).map((m) => m.code));
    setMode('select');
  }

  function applyDraft() {
    const next = new Set();
    state.languages.forEach((m) => { if (!state.draft.has(m.code)) next.add(m.code); });
    state.hidden = next;
    return saveHidden();
  }

  function askSave() {
    const willHide = state.languages.some((m) => !state.draft.has(m.code));
    if (!willHide) {
      // Скрывать нечего: только возвращаем языки в общий список
      applyDraft().then(() => setMode('list'));
      return;
    }
    state.mode = 'confirm';
    render();
  }

  // ---------- переключение ----------

  async function switchTo(code) {
    try {
      await chrome.storage.local.set({ langCode: code });
      await I18N.use(code);
      await I18N.syncStorage(); // тексты плашек на страницах обновятся, даже если окно сразу закроют
    } catch (e) {
      console.error('Язык не переключился:', e);
    }
    try { sessionStorage.setItem('overclock.langTab', typeof activeSection === 'string' ? activeSection : 'general'); } catch (e) { /* нет */ }
    window.langReloading = true;
    location.reload();
  }

  function choose(code) {
    if (code === state.requested) { close(); return; }
    const dirty = typeof hasUnsavedChanges === 'function' && typeof activeSection === 'string' && hasUnsavedChanges(activeSection);
    if (dirty && typeof showCustomConfirm === 'function') {
      close();
      showCustomConfirm(t('language.unsaved'), () => switchTo(code));
      return;
    }
    switchTo(code);
  }

  // ---------- окно ----------

  async function open() {
    modal.style.display = 'flex';
    // Сразу показываем окно, а список подгружаем: пока читаются файлы, можно уже печатать в поиске
    state.mode = 'list';
    search.value = '';
    render();
    search.focus();
    try {
      await loadPrefs();
      state.languages = await I18N.listLanguages(true);
      state.autoName = '';
      if (state.requested === 'auto') {
        state.autoName = I18N.meta.name;
      } else {
        const code = await I18N.resolveAuto(await I18N.listCodes());
        const found = state.languages.find((m) => m.code === code);
        state.autoName = found ? found.name : '';
      }
    } catch (e) {
      console.error('Список языков:', e);
    }
    if (state.mode === 'list') render();
  }

  function close() {
    modal.style.display = 'none';
  }

  openBtn.addEventListener('click', open);
  $('langCloseBtn').addEventListener('click', close);
  modal.addEventListener('mousedown', (e) => { if (e.target === modal) close(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.style.display === 'flex') { e.preventDefault(); close(); }
  });
  search.addEventListener('input', renderList);
  $('langConfirmYes').addEventListener('click', async () => { await applyDraft(); setMode('list'); });
  $('langConfirmNo').addEventListener('click', () => { state.mode = 'select'; render(); });

  // Кнопка в шапке показывает флаг языка, на котором сейчас окно
  openBtn.textContent = I18N.flag(I18N.meta.flag);

  // После смены языка окно перезагрузилось: возвращаем ту вкладку, на которой были
  const restoreTab = () => {
    try {
      const tab = sessionStorage.getItem('overclock.langTab');
      if (!tab) return;
      sessionStorage.removeItem('overclock.langTab');
      const btn = document.querySelector('.tab-btn[data-tab="' + tab.replace(/[^\w-]/g, '') + '"]');
      if (btn && !btn.classList.contains('active')) btn.click();
    } catch (e) { /* нет */ }
  };
  if (window.popupReady) restoreTab();
  else document.addEventListener('popupready', restoreTab, { once: true });
})();
