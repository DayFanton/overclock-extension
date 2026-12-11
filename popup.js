// Важно: siteSpeeds, siteVolumes и siteBaseVolumes сюда не добавляем. Их пишет content.js, а popup
// сохраняет весь этот объект целиком и мог бы затереть их устаревшими значениями.
// По той же причине здесь нет filterOn, filterValues, filterSiteValues и filterTemplates
// (их пишут вкладка «Фильтры» и content.js отдельно).
const defaultSettings = {
  showIndicatorOnLoad: false,
  resumeEnabled: true,
  resumePromptSec: 10,
  speedStep: 0.1,
  resetSpeed: 1.0,
  rewindBackSec: 10,
  rewindForwardSec: 10,
  undoRewindCombo: { ctrl: true, shift: false, alt: false, code: 'KeyZ' },
  undoRewindDelaySec: 5,
  filterToggleCombo: { ctrl: false, shift: true, alt: false, code: 'KeyF' },
  volumeWheelCombo: { ctrl: false, shift: false, alt: false, code: 'Mouse2' },
  volumeWheelUp: 'WheelUp',
  volumeWheelDown: 'WheelDown',
  volumeKeysCombo: { ctrl: false, shift: true, alt: false, code: '' },
  volumeKeysUp: 'ArrowUp',
  volumeKeysDown: 'ArrowDown',
  volumeWheelStep: 5,
  directInputCombo: { ctrl: true, shift: true, alt: false, code: '' },
  codeRewindBack: 'KeyJ',
  codeRewindForward: 'KeyL',
  codeFrameBack: 'Comma',
  codeFrameForward: 'Period',
  codeReverse: 'KeyR',
  codeLoop: 'KeyG',
  digitSeekMode: 'both',
  timecodeModifier: { ctrl: false, shift: false, alt: true, code: '' },
  customSpeedBinds: [],
  customRewindBinds: [],
  textColor: '#ffffff',
  bgColorRgba: 'rgba(0, 0, 0, 0.85)',
  fontSize: 16,
  fontFamily: 'default',
  posNormal: 'top-center',
  posFullscreen: 'top-center',
  blacklist: []
};

// Встроенные шрифты. Список должен совпадать со списком в content.js
const BUILTIN_FONTS = [
  { id: 'default', label: tr('font.default'), stack: '' },
  { id: 'system', label: tr('font.system'), stack: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" },
  { id: 'arial', label: 'Arial', stack: 'Arial, Helvetica, sans-serif' },
  { id: 'verdana', label: 'Verdana', stack: 'Verdana, Geneva, sans-serif' },
  { id: 'tahoma', label: 'Tahoma', stack: 'Tahoma, Geneva, sans-serif' },
  { id: 'trebuchet', label: 'Trebuchet MS', stack: "'Trebuchet MS', Helvetica, sans-serif" },
  { id: 'georgia', label: 'Georgia', stack: "Georgia, 'Times New Roman', serif" },
  { id: 'times', label: 'Times New Roman', stack: "'Times New Roman', Times, serif" },
  { id: 'mono', label: tr('font.mono'), stack: "Consolas, Monaco, 'Courier New', monospace" },
  { id: 'courier', label: 'Courier New', stack: "'Courier New', Courier, monospace" }
];

// Свои шрифты лежат в chrome.storage.local: список в customFontsMeta,
// сами файлы (base64) отдельными ключами customFont_<id>
const FONT_KEY_PREFIX = 'customFont_';
const MAX_FONT_FILE_BYTES = 2 * 1024 * 1024;
const FONT_HINT_DEFAULT = tr('design.font_hint');

let currentSettings = { ...defaultSettings };
let tempCustomBinds = [];
let tempCustomRewindBinds = [];
let tempBlacklist = [];
let activeSection = 'general';

let customFonts = []; // [{ id, name }]
const uiFontFaces = new Map(); // id -> FontFace (шрифты, уже добавленные в это окно)
let uiFontToken = 0;
let fontHintTimer = null;
let pageHost = ''; // сайт активной вкладки (для подписи под ползунком громкости)

// Окно запускается после загрузки языка (см. i18n.js), поэтому DOMContentLoaded к этому моменту может уже пройти
const startPopup = async () => {
  const tabs = document.querySelectorAll('.tab-btn');
  const contents = document.querySelectorAll('.tab-content');

  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const targetSection = tab.dataset.tab;
      if (activeSection === targetSection) return;

      if (hasUnsavedChanges(activeSection)) {
        showUnsavedPrompt(
          () => {
            saveSection(activeSection);
            switchTab(targetSection);
          },
          () => {
            loadSettingsToUI(currentSettings);
            switchTab(targetSection);
          }
        );
      } else {
        switchTab(targetSection);
      }
    });
  });

  function switchTab(section) {
    activeSection = section;
    tabs.forEach(t => t.classList.toggle('active', t.dataset.tab === section));
    contents.forEach(c => c.classList.toggle('active', c.id === `tab-${section}`));
    hideUnsavedPrompt();
    if (section === 'filters') updateFilterHotkeyText();
  }

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    const stored = await chrome.storage.local.get(defaultSettings);
    currentSettings = { ...defaultSettings, ...stored };
    // Раньше окно отмены по умолчанию было 2 сек. Один раз переводим старое значение на 5 сек
    const migration = await chrome.storage.local.get({ undoDelayMigrated: false });
    if (!migration.undoDelayMigrated) {
      if (parseFloat(currentSettings.undoRewindDelaySec) === 2) {
        currentSettings.undoRewindDelaySec = defaultSettings.undoRewindDelaySec;
      }
      chrome.storage.local.set({
        undoDelayMigrated: true,
        undoRewindDelaySec: currentSettings.undoRewindDelaySec
      });
    }
    // Мин. и макс. скорость убраны из настроек: чистим старые значения
    chrome.storage.local.remove(['minSpeed', 'maxSpeed']);
  }

  await initFontControls();
  loadSettingsToUI(currentSettings);

  document.getElementById('infoBtn')?.addEventListener('click', () => {
    document.getElementById('infoModal').style.display = 'flex';
  });

  document.getElementById('closeInfoBtn')?.addEventListener('click', () => {
    document.getElementById('infoModal').style.display = 'none';
  });

  document.getElementById('applyCurrentSpeedBtn')?.addEventListener('click', applyCurrentSpeed);
  document.getElementById('directSetSpeed')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') applyCurrentSpeed();
  });

  const volumeSlider = document.getElementById('volumeBoost');
  volumeSlider?.addEventListener('input', async () => {
    const percent = parseInt(volumeSlider.value, 10) || 100;
    document.getElementById('volumeBoostValue').textContent = `${percent}%`;
    const res = await sendToActiveTab({ action: 'setVolumeBoost', boost: percent / 100 });
    updateVolumeUi(undefined, res ? res.volumeStatus : 'none');
  });

  const reverseBox = document.getElementById('reversePlay');
  reverseBox?.addEventListener('change', async () => {
    const wanted = reverseBox.checked;
    reverseBox.disabled = true;
    const res = await sendToActiveTab({ action: 'setReverse', enabled: wanted });
    updateReverseUi(res ? res.reverse : false, res ? res.reverseStatus : 'none');
  });

  // Панель повтора отрезка открывается на странице, поэтому окно расширения закрываем.
  // Если повтор уже идёт, панель открывается с прежним отрезком
  document.getElementById('loopPanelBtn')?.addEventListener('click', async () => {
    const hint = document.getElementById('loopHint');
    const res = await sendToActiveTab({ action: 'openLoopPanel' });
    if (!res) {
      hint.textContent = tr('common.no_video');
      hint.classList.add('error');
    } else if (res.disabled) {
      hint.textContent = tr('loop.disabled_site');
      hint.classList.add('error');
    } else {
      window.close();
    }
  });

  // Плашку повтора можно скрыть крестиком. Эта кнопка возвращает её на видео (нужно, если у повтора нет клавиши)
  document.getElementById('loopBadgeBtn')?.addEventListener('click', async () => {
    const hint = document.getElementById('loopHint');
    const res = await sendToActiveTab({ action: 'showLoopBadge' });
    if (res && res.ok) {
      window.close();
    } else {
      hint.textContent = tr('loop.badge_fail');
      hint.classList.add('error');
      refreshLoopState();
    }
  });

  // Показываем настоящую скорость, усиление громкости и состояние реверса видео на странице
  refreshPageState();
  refreshLoopState();

  setupKeyInput('directInputCombo', true);
  setupKeyInput('timecodeModifier', true);
  setupKeyInput('codeRewindBack', false);
  setupKeyInput('codeRewindForward', false);
  setupKeyInput('codeFrameBack', false);
  setupKeyInput('codeFrameForward', false);
  setupKeyInput('codeReverse', false);
  setupKeyInput('codeLoop', false);
  setupKeyInput('undoRewindCombo', true, true);
  setupKeyInput('filterToggleCombo', true, true);
  // Блоки громкости: основная кнопка (клавиша, кнопка мыши или одни модификаторы, левый клик отменяет запись)
  // и «громче» / «тише» (колесо вверх / вниз, клавиша или кнопка мыши)
  for (const g of VOLUME_GROUPS) {
    setupKeyInput(g.combo, true, false, { leftClickCancels: true });
    setupKeyInput(g.up, false, false, { leftClickCancels: true, allowWheel: true });
    setupKeyInput(g.down, false, false, { leftClickCancels: true, allowWheel: true });
  }

  try { await initFilterTab(); } catch (e) { console.error('Фильтры:', e); }
  try { initBackup(); } catch (e) { console.error('Резервная копия:', e); }

  const bgOpacityInput = document.getElementById('bgOpacity');
  const bgOpacityValue = document.getElementById('bgOpacityValue');
  bgOpacityInput?.addEventListener('input', () => {
    bgOpacityValue.textContent = `${Math.round(bgOpacityInput.value * 100)}%`;
    checkChangesOnInput();
  });

  document.getElementById('addCustomBindBtn')?.addEventListener('click', () => {
    tempCustomBinds.push({
      combo: { ctrl: false, shift: false, alt: false, code: 'KeyZ' },
      speed: 2.0
    });
    renderCustomBinds();
    checkChangesOnInput();
  });

  document.getElementById('addCustomRewindBindBtn')?.addEventListener('click', () => {
    tempCustomRewindBinds.push({
      combo: { ctrl: false, shift: false, alt: false, code: 'KeyK' },
      seconds: -5
    });
    renderCustomRewindBinds();
    checkChangesOnInput();
  });

  document.getElementById('addDomainBtn')?.addEventListener('click', () => {
    const input = document.getElementById('addDomainInput');
    const rawDomain = input.value.trim().toLowerCase();
    if (rawDomain) {
      const cleanDomain = rawDomain.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      if (!tempBlacklist.some(x => x.domain === cleanDomain)) {
        // Сайт в чёрном списке: все функции на нём сразу выключены, пользователь включает нужные сам
        tempBlacklist.push({
          domain: cleanDomain,
          enabledFeatures: { speed: false, rewind: false, digits: false, timecode: false, volume: false, reverse: false, resume: false, filters: false, loop: false }
        });
        input.value = '';
        renderBlacklist();
        checkChangesOnInput();
        showCustomNotice(tr('blacklist.added', cleanDomain) + '\n\n' + tr('blacklist.added_hint'));
      }
    }
  });

  document.querySelectorAll('input, select, textarea').forEach(el => {
    el.addEventListener('input', checkChangesOnInput);
    el.addEventListener('change', checkChangesOnInput);
  });

  document.querySelectorAll('button[data-save]').forEach(btn => {
    btn.addEventListener('click', (e) => saveSection(e.target.dataset.save, e.target));
  });

  document.querySelectorAll('button[data-reset]').forEach(btn => {
    btn.addEventListener('click', (e) => resetSection(e.target.dataset.reset));
  });

  window.addEventListener('beforeunload', (e) => {
    // При смене языка окно перезагружается: вопрос про несохранённое уже был задан
    if (!window.langReloading && hasUnsavedChanges(activeSection)) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  // Окно готово: lang-ui.js после смены языка возвращает открытую вкладку
  window.popupReady = true;
  document.dispatchEvent(new Event('popupready'));
};

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startPopup);
else startPopup();

function normalizeTimecodeCombo(val) {
  if (typeof val === 'string') {
    if (val === 'Alt') return { ctrl: false, shift: false, alt: true, code: '' };
    if (val === 'Control') return { ctrl: true, shift: false, alt: false, code: '' };
    if (val === 'Shift') return { ctrl: false, shift: true, alt: false, code: '' };
  }
  if (val && typeof val === 'object') return val;
  return { ctrl: false, shift: false, alt: true, code: '' };
}

// Для отмены перемотки обязательна конкретная клавиша (одних модификаторов мало)
function normalizeUndoCombo(val) {
  if (val && typeof val === 'object' && typeof val.code === 'string' && val.code) {
    return { ctrl: !!val.ctrl, shift: !!val.shift, alt: !!val.alt, code: val.code };
  }
  // Явно убранный бинд остаётся убранным, а не заменяется стандартным
  if (isEmptyCombo(val)) return { ctrl: false, shift: false, alt: false, code: '' };
  return { ...defaultSettings.undoRewindCombo };
}

// Для фильтров, как и для отмены перемотки, обязательна конкретная клавиша
function normalizeFilterCombo(val) {
  if (val && typeof val === 'object' && typeof val.code === 'string' && val.code) {
    return { ctrl: !!val.ctrl, shift: !!val.shift, alt: !!val.alt, code: val.code };
  }
  if (isEmptyCombo(val)) return { ctrl: false, shift: false, alt: false, code: '' };
  return { ...defaultSettings.filterToggleCombo };
}

// Основная кнопка громкости: клавиша, кнопка мыши или одни модификаторы (Shift, Ctrl, Alt).
// Пустое сочетание значит "не задано": весь блок выключен
function normalizeVolumeCombo(val, fallback = defaultSettings.volumeWheelCombo) {
  if (val && typeof val === 'object' && typeof val.code === 'string') {
    return { ctrl: !!val.ctrl, shift: !!val.shift, alt: !!val.alt, code: val.code };
  }
  return { ...fallback };
}

// Два блока громкости: основная кнопка + «громче» + «тише»
const VOLUME_GROUPS = [
  { combo: 'volumeWheelCombo', up: 'volumeWheelUp', down: 'volumeWheelDown' },
  { combo: 'volumeKeysCombo', up: 'volumeKeysUp', down: 'volumeKeysDown' }
];

function readVolumeCombo(id) {
  const str = document.getElementById(id)?.dataset.combo;
  let parsed = null;
  try { parsed = str ? JSON.parse(str) : null; } catch (e) { parsed = null; }
  return normalizeVolumeCombo(parsed || currentSettings[id], defaultSettings[id]);
}

function volumeBindsChanged() {
  return VOLUME_GROUPS.some(g => (
    JSON.stringify(readVolumeCombo(g.combo)) !== JSON.stringify(normalizeVolumeCombo(currentSettings[g.combo], defaultSettings[g.combo])) ||
    readBindCode(g.up, currentSettings[g.up]) !== codeOr(currentSettings[g.up], defaultSettings[g.up]) ||
    readBindCode(g.down, currentSettings[g.down]) !== codeOr(currentSettings[g.down], defaultSettings[g.down])
  ));
}

function saveVolumeBinds() {
  for (const g of VOLUME_GROUPS) {
    currentSettings[g.combo] = readVolumeCombo(g.combo);
    currentSettings[g.up] = readBindCode(g.up, defaultSettings[g.up]);
    currentSettings[g.down] = readBindCode(g.down, defaultSettings[g.down]);
  }
}

function resetVolumeBinds() {
  for (const g of VOLUME_GROUPS) {
    currentSettings[g.combo] = { ...defaultSettings[g.combo] };
    currentSettings[g.up] = defaultSettings[g.up];
    currentSettings[g.down] = defaultSettings[g.down];
  }
}

function loadVolumeBinds(s) {
  for (const g of VOLUME_GROUPS) {
    const comboEl = document.getElementById(g.combo);
    if (comboEl) {
      const combo = normalizeVolumeCombo(s[g.combo], defaultSettings[g.combo]);
      comboEl.dataset.combo = JSON.stringify(combo);
      comboEl.value = comboToString(combo);
      markUnset(comboEl);
    }
    for (const id of [g.up, g.down]) {
      const el = document.getElementById(id);
      if (el) {
        el.dataset.code = codeOr(s[id], defaultSettings[id]);
        el.value = codeText(el.dataset.code);
        markUnset(el);
      }
    }
  }
  updateVolumeClashHint();
}

// «Громче» и «тише» в одном блоке не должны быть одной и той же кнопкой: сработает только «громче»
function updateVolumeClashHint() {
  const hint = document.getElementById('volumeBindsHint');
  if (!hint) return;
  const clash = VOLUME_GROUPS.some(g => {
    const up = readBindCode(g.up, defaultSettings[g.up]);
    return up && up === readBindCode(g.down, defaultSettings[g.down]);
  });
  if (!hint.dataset.text) hint.dataset.text = hint.textContent;
  hint.textContent = clash
    ? tr('hotkeys.volume_clash')
    : hint.dataset.text;
  hint.classList.toggle('error', clash);
}

function parseVolumeStep(raw) {
  const value = parseFloat(raw);
  if (!isFinite(value) || value <= 0) return defaultSettings.volumeWheelStep;
  return Math.min(100, Math.max(1, Math.round(value)));
}

function parseUndoDelay(raw) {
  const value = parseFloat(raw);
  if (!isFinite(value) || value < 0) return defaultSettings.undoRewindDelaySec;
  return Math.min(30, Math.round(value * 10) / 10);
}

function parseResumeSec(raw) {
  const value = parseFloat(raw);
  if (!isFinite(value) || value <= 0) return defaultSettings.resumePromptSec;
  return Math.min(60, Math.max(1, Math.round(value)));
}

function parseResetSpeed(raw) {
  const value = parseFloat(raw);
  if (!isFinite(value) || value <= 0) return defaultSettings.resetSpeed;
  return Math.min(16, Math.max(0.1, Math.round(value * 100) / 100));
}

function normalizeBlacklist(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList.map(item => {
    if (typeof item === 'string') {
      return {
        domain: item,
        enabledFeatures: { speed: false, rewind: false, digits: false, timecode: false, volume: false, reverse: false, resume: false, filters: false, loop: false }
      };
    }
    let enabled = {};
    if (item.enabledFeatures) {
      enabled = {
        speed: item.enabledFeatures.speed !== false,
        rewind: item.enabledFeatures.rewind !== false,
        digits: item.enabledFeatures.digits !== false,
        timecode: item.enabledFeatures.timecode !== false,
        volume: item.enabledFeatures.volume !== false,
        reverse: item.enabledFeatures.reverse !== false,
        // У старых записей этого пункта нет: если на сайте отключено всё, возврат к месту остановки тоже отключён
        resume: item.enabledFeatures.resume === undefined
          ? !['speed', 'rewind', 'digits', 'timecode', 'reverse'].every(k => item.enabledFeatures[k] === false)
          : item.enabledFeatures.resume !== false,
        // То же для фильтров видео
        filters: item.enabledFeatures.filters === undefined
          ? !['speed', 'rewind', 'digits', 'timecode', 'reverse'].every(k => item.enabledFeatures[k] === false)
          : item.enabledFeatures.filters !== false,
        // И для повтора отрезка
        loop: item.enabledFeatures.loop === undefined
          ? !['speed', 'rewind', 'digits', 'timecode', 'reverse'].every(k => item.enabledFeatures[k] === false)
          : item.enabledFeatures.loop !== false
      };
    } else {
      enabled = { speed: true, rewind: true, digits: true, timecode: true, volume: true, reverse: true, resume: true, filters: true, loop: true };
    }
    return {
      domain: item.domain || '',
      enabledFeatures: enabled
    };
  }).filter(item => item.domain.trim() !== '');
}

function checkChangesOnInput() {
  if (hasUnsavedChanges(activeSection)) {
    showUnsavedPrompt(
      () => saveSection(activeSection),
      () => loadSettingsToUI(currentSettings)
    );
  } else {
    hideUnsavedPrompt();
  }
}

function hasUnsavedChanges(section) {
  if (section === 'general') {
    return (
      document.getElementById('showIndicatorOnLoad')?.checked !== currentSettings.showIndicatorOnLoad ||
      document.getElementById('resumeEnabled')?.checked !== (currentSettings.resumeEnabled !== false) ||
      parseResumeSec(document.getElementById('resumePromptSec')?.value) !== parseResumeSec(currentSettings.resumePromptSec) ||
      document.getElementById('digitSeekMode')?.value !== (currentSettings.digitSeekMode || 'both') ||
      parseFloat(document.getElementById('step')?.value) !== currentSettings.speedStep ||
      parseVolumeStep(document.getElementById('volumeStep')?.value) !== parseVolumeStep(currentSettings.volumeWheelStep) ||
      parseResetSpeed(document.getElementById('resetSpeed')?.value) !== parseResetSpeed(currentSettings.resetSpeed) ||
      parseInt(document.getElementById('rewindBackSec')?.value, 10) !== currentSettings.rewindBackSec ||
      parseInt(document.getElementById('rewindForwardSec')?.value, 10) !== currentSettings.rewindForwardSec
    );
  } else if (section === 'hotkeys') {
    const directComboStr = document.getElementById('directInputCombo')?.dataset.combo;
    const currentCombo = directComboStr ? JSON.parse(directComboStr) : currentSettings.directInputCombo;

    const timecodeComboStr = document.getElementById('timecodeModifier')?.dataset.combo;
    const currentTcCombo = timecodeComboStr ? JSON.parse(timecodeComboStr) : normalizeTimecodeCombo(currentSettings.timecodeModifier);

    const backCode = readBindCode('codeRewindBack', currentSettings.codeRewindBack);
    const fwdCode = readBindCode('codeRewindForward', currentSettings.codeRewindForward);
    const frameBackCode = readBindCode('codeFrameBack', currentSettings.codeFrameBack);
    const frameFwdCode = readBindCode('codeFrameForward', currentSettings.codeFrameForward);
    const reverseCode = readBindCode('codeReverse', currentSettings.codeReverse);
    const loopCode = readBindCode('codeLoop', currentSettings.codeLoop);

    const undoComboStr = document.getElementById('undoRewindCombo')?.dataset.combo;
    const currentUndoCombo = normalizeUndoCombo(undoComboStr ? JSON.parse(undoComboStr) : currentSettings.undoRewindCombo);

    const filterComboStr = document.getElementById('filterToggleCombo')?.dataset.combo;
    const currentFilterCombo = normalizeFilterCombo(filterComboStr ? JSON.parse(filterComboStr) : currentSettings.filterToggleCombo);

    return (
      volumeBindsChanged() ||
      JSON.stringify(currentFilterCombo) !== JSON.stringify(normalizeFilterCombo(currentSettings.filterToggleCombo)) ||
      JSON.stringify(currentUndoCombo) !== JSON.stringify(normalizeUndoCombo(currentSettings.undoRewindCombo)) ||
      parseUndoDelay(document.getElementById('undoRewindDelaySec')?.value) !== parseUndoDelay(currentSettings.undoRewindDelaySec) ||
      JSON.stringify(currentCombo) !== JSON.stringify(currentSettings.directInputCombo) ||
      JSON.stringify(currentTcCombo) !== JSON.stringify(normalizeTimecodeCombo(currentSettings.timecodeModifier)) ||
      backCode !== codeOr(currentSettings.codeRewindBack, defaultSettings.codeRewindBack) ||
      fwdCode !== codeOr(currentSettings.codeRewindForward, defaultSettings.codeRewindForward) ||
      frameBackCode !== codeOr(currentSettings.codeFrameBack, defaultSettings.codeFrameBack) ||
      frameFwdCode !== codeOr(currentSettings.codeFrameForward, defaultSettings.codeFrameForward) ||
      reverseCode !== codeOr(currentSettings.codeReverse, defaultSettings.codeReverse) ||
      loopCode !== codeOr(currentSettings.codeLoop, defaultSettings.codeLoop) ||
      JSON.stringify(tempCustomBinds) !== JSON.stringify(currentSettings.customSpeedBinds || []) ||
      JSON.stringify(tempCustomRewindBinds) !== JSON.stringify(currentSettings.customRewindBinds || [])
    );
  } else if (section === 'design') {
    const hexBg = document.getElementById('bgColor')?.value || '#000000';
    const opacity = document.getElementById('bgOpacity')?.value || '0.85';
    const rgb = hexToRgb(hexBg);
    const newRgba = rgb ? `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${opacity})` : currentSettings.bgColorRgba;

    return (
      document.getElementById('textColor')?.value !== currentSettings.textColor ||
      newRgba !== currentSettings.bgColorRgba ||
      parseInt(document.getElementById('fontSize')?.value, 10) !== currentSettings.fontSize ||
      document.getElementById('fontFamily')?.value !== (currentSettings.fontFamily || 'default') ||
      document.getElementById('posNormal')?.value !== currentSettings.posNormal ||
      document.getElementById('posFullscreen')?.value !== currentSettings.posFullscreen
    );
  } else if (section === 'blacklist') {
    return JSON.stringify(tempBlacklist) !== JSON.stringify(normalizeBlacklist(currentSettings.blacklist));
  }
  return false;
}

// Бинд можно убрать: нажать на поле и затем Esc (или Delete / Backspace). В поле будет "Не задано",
// а само действие перестанет срабатывать. Пустая строка и пустое сочетание значат именно "не задано".
const NO_BIND_TEXT = tr('key.unset');
const CLEAR_BIND_CODES = ['Escape', 'Delete', 'Backspace'];

function isEmptyCombo(combo) {
  return !!combo && typeof combo === 'object' && !combo.ctrl && !combo.shift && !combo.alt && !combo.code;
}

// '' — осознанно убранный бинд (его нельзя подменять стандартным). Не строка вообще (нет сохранённого значения) —
// берём стандартное
function codeOr(value, fallback) {
  return typeof value === 'string' ? value : fallback;
}

function codeText(code) {
  return code ? formatCodeString(code) : NO_BIND_TEXT;
}

// Значение поля бинда: '' если бинд убран; запасное, если поле ещё не заполнено
function readBindCode(id, fallback) {
  const el = document.getElementById(id);
  return el && el.dataset.code !== undefined ? el.dataset.code : fallback;
}

// Поле с "Не задано" показываем приглушённым
function markUnset(input) {
  if (input) input.classList.toggle('unset', input.value === NO_BIND_TEXT);
}

function comboToString(combo) {
  if (!combo || isEmptyCombo(combo)) return NO_BIND_TEXT;
  if (typeof combo === 'string') return codeText(combo);

  const parts = [];
  if (combo.ctrl) parts.push('Ctrl');
  if (combo.shift) parts.push('Shift');
  if (combo.alt) parts.push('Alt');
  if (combo.code) parts.push(formatCodeString(combo.code));

  return parts.length > 0 ? parts.join(' + ') : NO_BIND_TEXT;
}

function formatCodeString(code) {
  if (!code) return '';
  if (code.startsWith('Mouse')) return tr('key.mouse', code.replace('Mouse', ''));
  if (code === 'WheelUp') return tr('key.wheel_up');
  if (code === 'WheelDown') return tr('key.wheel_down');
  if (code === 'ArrowUp') return tr('key.arrow_up');
  if (code === 'ArrowDown') return tr('key.arrow_down');
  if (code === 'ArrowLeft') return tr('key.arrow_left');
  if (code === 'ArrowRight') return tr('key.arrow_right');
  if (code === 'KeyComma' || code === 'Comma') return '<';
  if (code === 'KeyPeriod' || code === 'Period') return '>';
  return code.replace('Key', '').replace('Digit', '').replace('Numpad', 'Num ');
}

// requireCode: сочетание принимается только вместе с конкретной клавишей или кнопкой мыши
// (одних Ctrl/Shift/Alt мало). Левый клик мимо поля отменяет запись.
// opts.leftClickCancels: левый клик мимо поля отменяет запись и без requireCode
// (по умолчанию так же, как requireCode)
// opts.allowWheel: поле принимает и прокрутку колеса ('WheelUp' / 'WheelDown'), только для полей с одним кодом
function setupKeyInput(elementId, isComboObject, requireCode = false, opts = {}) {
  const input = document.getElementById(elementId);
  if (!input) return;

  const leftClickCancels = opts.leftClickCancels !== undefined ? !!opts.leftClickCancels : requireCode;
  const allowWheel = !!opts.allowWheel && !isComboObject;

  input.title = allowWheel
    ? tr('hotkeys.input_title_wheel')
    : tr('hotkeys.input_title');

  input.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();

    if (input.classList.contains('recording')) return;

    const previousValue = input.value;
    input.value = tr('hotkeys.press');
    input.classList.add('recording');

    let capturedCombo = { ctrl: false, shift: false, alt: false, code: '' };

    const cleanup = () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('auxclick', handleMouseDown, true);
      window.removeEventListener('contextmenu', preventContext, true);
      window.removeEventListener('wheel', handleWheel, true);
      input.classList.remove('recording');
    };

    const preventContext = (ev) => ev.preventDefault();

    const updateUI = () => {
      if (isComboObject) {
        if (!requireCode || capturedCombo.code) {
          input.dataset.combo = JSON.stringify(capturedCombo);
        }
        input.value = comboToString(capturedCombo);
      } else {
        input.dataset.code = capturedCombo.code;
        input.value = codeText(capturedCombo.code);
      }
      markUnset(input);
      updateVolumeClashHint();
    };

    // Esc (или Delete / Backspace) убирает бинд: в поле "Не задано", а действие перестаёт срабатывать
    const clearBind = () => {
      if (isComboObject) {
        input.dataset.combo = JSON.stringify({ ctrl: false, shift: false, alt: false, code: '' });
      } else {
        input.dataset.code = '';
      }
      input.value = NO_BIND_TEXT;
      markUnset(input);
      cleanup();
      updateVolumeClashHint();
      checkChangesOnInput();
    };

    // Прокрутка колеса записывается как 'WheelUp' / 'WheelDown' (только для полей «громче» / «тише»)
    const handleWheel = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (ev.deltaY === 0) return;
      capturedCombo.code = ev.deltaY < 0 ? 'WheelUp' : 'WheelDown';
      updateUI();
      cleanup();
      checkChangesOnInput();
    };

    const handleMouseDown = (ev) => {
      if (ev.target === input && ev.button === 0 && input.value === tr('hotkeys.press')) {
        return;
      }
      if (leftClickCancels && ev.button === 0) {
        // Левый клик мимо поля отменяет запись и возвращает прежнее значение
        input.value = previousValue;
        markUnset(input);
        cleanup();
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();

      capturedCombo.ctrl = ev.ctrlKey;
      capturedCombo.shift = ev.shiftKey;
      capturedCombo.alt = ev.altKey;
      capturedCombo.code = 'Mouse' + ev.button;

      updateUI();
      cleanup();
      checkChangesOnInput();
    };

    const handleKeyDown = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();

      if (CLEAR_BIND_CODES.includes(ev.code) || ev.key === 'Escape') {
        clearBind();
        return;
      }

      const isMod = ['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(ev.code) || ['Control', 'Shift', 'Alt', 'Meta'].includes(ev.key);

      capturedCombo.ctrl = ev.ctrlKey;
      capturedCombo.shift = ev.shiftKey;
      capturedCombo.alt = ev.altKey;

      if (!isMod) {
        capturedCombo.code = ev.code;
        updateUI();
        cleanup();
        checkChangesOnInput();
      } else {
        capturedCombo.code = '';
        updateUI();
      }
    };

    const handleKeyUp = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (isComboObject && !requireCode && (capturedCombo.ctrl || capturedCombo.shift || capturedCombo.alt)) {
        updateUI();
        cleanup();
        checkChangesOnInput();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('mousedown', handleMouseDown, true);
    window.addEventListener('auxclick', handleMouseDown, true);
    window.addEventListener('contextmenu', preventContext, true);
    if (allowWheel) window.addEventListener('wheel', handleWheel, { capture: true, passive: false });
  });
}

function setupCustomBindKeyInput(keyInput, bind) {
  keyInput.addEventListener('click', (e) => {
    e.preventDefault();
    keyInput.value = tr('hotkeys.press');
    keyInput.classList.add('recording');

    let capturedCombo = { ctrl: false, shift: false, alt: false, code: '' };

    const cleanup = () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('mousedown', handleMouseDown, true);
      window.removeEventListener('auxclick', handleMouseDown, true);
      window.removeEventListener('contextmenu', preventContext, true);
      keyInput.classList.remove('recording');
    };

    const preventContext = (ev) => ev.preventDefault();

    const handleMouseDown = (ev) => {
      if (ev.target === keyInput && ev.button === 0 && keyInput.value === tr('hotkeys.press')) return;
      ev.preventDefault();
      ev.stopPropagation();

      capturedCombo.ctrl = ev.ctrlKey;
      capturedCombo.shift = ev.shiftKey;
      capturedCombo.alt = ev.altKey;
      capturedCombo.code = 'Mouse' + ev.button;

      bind.combo = capturedCombo;
      keyInput.value = comboToString(bind.combo);
      cleanup();
      checkChangesOnInput();
    };

    const handleKeyDown = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();

      const isMod = ['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight'].includes(ev.code) || ['Control', 'Shift', 'Alt', 'Meta'].includes(ev.key);

      capturedCombo.ctrl = ev.ctrlKey;
      capturedCombo.shift = ev.shiftKey;
      capturedCombo.alt = ev.altKey;

      if (!isMod) {
        capturedCombo.code = ev.code;
        bind.combo = capturedCombo;
        keyInput.value = comboToString(bind.combo);
        cleanup();
        checkChangesOnInput();
      } else {
        capturedCombo.code = '';
        keyInput.value = comboToString(capturedCombo);
      }
    };

    const handleKeyUp = (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (capturedCombo.ctrl || capturedCombo.shift || capturedCombo.alt) {
        bind.combo = capturedCombo;
        keyInput.value = comboToString(bind.combo);
        cleanup();
        checkChangesOnInput();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('mousedown', handleMouseDown, true);
    window.addEventListener('auxclick', handleMouseDown, true);
    window.addEventListener('contextmenu', preventContext, true);
  });
}

function renderCustomBinds() {
  const container = document.getElementById('customBindsList');
  if (!container) return;
  container.innerHTML = '';

  tempCustomBinds.forEach((bind, index) => {
    const item = document.createElement('div');
    item.className = 'custom-bind-item';

    const keyInput = document.createElement('input');
    keyInput.type = 'text';
    keyInput.className = 'key-input';
    keyInput.readOnly = true;
    keyInput.value = comboToString(bind.combo);

    setupCustomBindKeyInput(keyInput, bind);

    const speedInput = document.createElement('input');
    speedInput.type = 'number';
    speedInput.className = 'speed-input';
    speedInput.step = '0.1';
    speedInput.value = bind.speed;
    speedInput.addEventListener('change', (e) => {
      bind.speed = parseFloat(e.target.value) || 1.0;
      checkChangesOnInput();
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'btn-icon';
    delBtn.innerText = '✕';
    delBtn.addEventListener('click', () => {
      tempCustomBinds.splice(index, 1);
      renderCustomBinds();
      checkChangesOnInput();
    });

    item.appendChild(keyInput);
    item.appendChild(speedInput);
    item.appendChild(delBtn);
    container.appendChild(item);
  });
}

function renderCustomRewindBinds() {
  const container = document.getElementById('customRewindBindsList');
  if (!container) return;
  container.innerHTML = '';

  tempCustomRewindBinds.forEach((bind, index) => {
    const item = document.createElement('div');
    item.className = 'custom-bind-item';

    const keyInput = document.createElement('input');
    keyInput.type = 'text';
    keyInput.className = 'key-input';
    keyInput.readOnly = true;
    keyInput.value = comboToString(bind.combo);

    setupCustomBindKeyInput(keyInput, bind);

    const secInput = document.createElement('input');
    secInput.type = 'number';
    secInput.className = 'speed-input';
    secInput.placeholder = tr('hotkeys.sec_placeholder');
    secInput.value = bind.seconds;
    secInput.addEventListener('change', (e) => {
      bind.seconds = parseInt(e.target.value, 10) || 0;
      checkChangesOnInput();
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'btn-icon';
    delBtn.innerText = '✕';
    delBtn.addEventListener('click', () => {
      tempCustomRewindBinds.splice(index, 1);
      renderCustomRewindBinds();
      checkChangesOnInput();
    });

    item.appendChild(keyInput);
    item.appendChild(secInput);
    item.appendChild(delBtn);
    container.appendChild(item);
  });
}

function renderBlacklist() {
  const container = document.getElementById('blacklistContainer');
  if (!container) return;
  container.innerHTML = '';

  if (tempBlacklist.length === 0) {
    container.innerHTML = `<div style="text-align: center; color: var(--text-muted); font-size: 11px; padding: 12px;">${tr('blacklist.empty')}</div>`;
    return;
  }

  tempBlacklist.forEach((item, index) => {
    const card = document.createElement('div');
    card.className = 'domain-card';

    const header = document.createElement('div');
    header.className = 'domain-card-header';
    header.innerHTML = `<span>${item.domain}</span>`;

    const delBtn = document.createElement('button');
    delBtn.className = 'btn-icon';
    delBtn.innerText = '✕';
    delBtn.title = tr('blacklist.delete_domain');
    delBtn.addEventListener('click', () => {
      showCustomConfirm(tr('blacklist.delete_confirm', item.domain), () => {
        tempBlacklist.splice(index, 1);
        renderBlacklist();
        checkChangesOnInput();
      });
    });

    header.appendChild(delBtn);
    card.appendChild(header);

    const featuresDiv = document.createElement('div');
    featuresDiv.className = 'domain-features';

    const features = [
      { key: 'digits', label: tr('blacklist.feature.digits') },
      { key: 'speed', label: tr('blacklist.feature.speed') },
      { key: 'rewind', label: tr('blacklist.feature.rewind') },
      { key: 'timecode', label: tr('blacklist.feature.timecode') },
      { key: 'volume', label: tr('blacklist.feature.volume') },
      { key: 'reverse', label: tr('blacklist.feature.reverse') },
      { key: 'resume', label: tr('blacklist.feature.resume') },
      { key: 'filters', label: tr('blacklist.feature.filters') },
      { key: 'loop', label: tr('blacklist.feature.loop') }
    ];

    features.forEach(f => {
      const lbl = document.createElement('label');
      lbl.className = 'domain-feature-label';

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = item.enabledFeatures[f.key] !== false;
      chk.addEventListener('change', () => {
        item.enabledFeatures[f.key] = chk.checked;
        checkChangesOnInput();
      });

      lbl.appendChild(chk);
      lbl.appendChild(document.createTextNode(f.label));
      featuresDiv.appendChild(lbl);
    });

    card.appendChild(featuresDiv);
    container.appendChild(card);
  });
}

function loadSettingsToUI(s) {
  if (document.getElementById('showIndicatorOnLoad')) {
    document.getElementById('showIndicatorOnLoad').checked = s.showIndicatorOnLoad;
  }
  if (document.getElementById('resumeEnabled')) {
    document.getElementById('resumeEnabled').checked = s.resumeEnabled !== false;
  }
  if (document.getElementById('resumePromptSec')) {
    document.getElementById('resumePromptSec').value = parseResumeSec(s.resumePromptSec);
  }
  if (document.getElementById('digitSeekMode')) {
    document.getElementById('digitSeekMode').value = s.digitSeekMode || 'both';
  }
  if (document.getElementById('step')) document.getElementById('step').value = s.speedStep;
  if (document.getElementById('volumeStep')) {
    document.getElementById('volumeStep').value = parseVolumeStep(s.volumeWheelStep);
  }
  if (document.getElementById('resetSpeed')) {
    document.getElementById('resetSpeed').value = parseResetSpeed(s.resetSpeed);
  }

  if (document.getElementById('rewindBackSec')) {
    document.getElementById('rewindBackSec').value = s.rewindBackSec;
  }
  if (document.getElementById('rewindForwardSec')) {
    document.getElementById('rewindForwardSec').value = s.rewindForwardSec;
  }

  const directInputEl = document.getElementById('directInputCombo');
  if (directInputEl) {
    directInputEl.dataset.combo = JSON.stringify(s.directInputCombo);
    directInputEl.value = comboToString(s.directInputCombo);
    markUnset(directInputEl);
  }

  const tcCombo = normalizeTimecodeCombo(s.timecodeModifier);
  const timecodeEl = document.getElementById('timecodeModifier');
  if (timecodeEl) {
    timecodeEl.dataset.combo = JSON.stringify(tcCombo);
    timecodeEl.value = comboToString(tcCombo);
    markUnset(timecodeEl);
  }

  const backEl = document.getElementById('codeRewindBack');
  if (backEl) {
    backEl.dataset.code = codeOr(s.codeRewindBack, defaultSettings.codeRewindBack);
    backEl.value = codeText(backEl.dataset.code);
    markUnset(backEl);
  }

  const fwdEl = document.getElementById('codeRewindForward');
  if (fwdEl) {
    fwdEl.dataset.code = codeOr(s.codeRewindForward, defaultSettings.codeRewindForward);
    fwdEl.value = codeText(fwdEl.dataset.code);
    markUnset(fwdEl);
  }

  const frameBackEl = document.getElementById('codeFrameBack');
  if (frameBackEl) {
    frameBackEl.dataset.code = codeOr(s.codeFrameBack, defaultSettings.codeFrameBack);
    frameBackEl.value = codeText(frameBackEl.dataset.code);
    markUnset(frameBackEl);
  }

  const frameFwdEl = document.getElementById('codeFrameForward');
  if (frameFwdEl) {
    frameFwdEl.dataset.code = codeOr(s.codeFrameForward, defaultSettings.codeFrameForward);
    frameFwdEl.value = codeText(frameFwdEl.dataset.code);
    markUnset(frameFwdEl);
  }

  const reverseEl = document.getElementById('codeReverse');
  if (reverseEl) {
    reverseEl.dataset.code = codeOr(s.codeReverse, defaultSettings.codeReverse);
    reverseEl.value = codeText(reverseEl.dataset.code);
    markUnset(reverseEl);
  }

  const loopEl = document.getElementById('codeLoop');
  if (loopEl) {
    loopEl.dataset.code = codeOr(s.codeLoop, defaultSettings.codeLoop);
    loopEl.value = codeText(loopEl.dataset.code);
    markUnset(loopEl);
  }

  const undoEl = document.getElementById('undoRewindCombo');
  if (undoEl) {
    const undoCombo = normalizeUndoCombo(s.undoRewindCombo);
    undoEl.dataset.combo = JSON.stringify(undoCombo);
    undoEl.value = comboToString(undoCombo);
    markUnset(undoEl);
  }

  const filterComboEl = document.getElementById('filterToggleCombo');
  if (filterComboEl) {
    const filterCombo = normalizeFilterCombo(s.filterToggleCombo);
    filterComboEl.dataset.combo = JSON.stringify(filterCombo);
    filterComboEl.value = comboToString(filterCombo);
    markUnset(filterComboEl);
  }

  loadVolumeBinds(s);

  const undoDelayEl = document.getElementById('undoRewindDelaySec');
  if (undoDelayEl) {
    undoDelayEl.value = parseUndoDelay(s.undoRewindDelaySec);
  }

  tempCustomBinds = JSON.parse(JSON.stringify(s.customSpeedBinds || []));
  renderCustomBinds();

  tempCustomRewindBinds = JSON.parse(JSON.stringify(s.customRewindBinds || []));
  renderCustomRewindBinds();

  tempBlacklist = normalizeBlacklist(s.blacklist);
  renderBlacklist();

  let opacity = 0.85;
  if (s.bgColorRgba && s.bgColorRgba.startsWith('rgba')) {
    const match = s.bgColorRgba.match(/rgba?\(\d+,\s*\d+,\s*\d+,\s*([\d.]+)\)/);
    if (match) opacity = parseFloat(match[1]);
  }

  if (document.getElementById('textColor')) {
    document.getElementById('textColor').value = s.textColor || '#ffffff';
  }
  if (document.getElementById('bgColor')) {
    document.getElementById('bgColor').value = rgbaToHex(s.bgColorRgba);
  }
  if (document.getElementById('bgOpacity')) {
    document.getElementById('bgOpacity').value = opacity;
  }
  if (document.getElementById('bgOpacityValue')) {
    document.getElementById('bgOpacityValue').textContent = `${Math.round(opacity * 100)}%`;
  }
  if (document.getElementById('fontSize')) {
    document.getElementById('fontSize').value = s.fontSize;
  }
  const fontSelect = document.getElementById('fontFamily');
  if (fontSelect) {
    const wantedFont = s.fontFamily || 'default';
    const fontExists = Array.from(fontSelect.options).some(o => o.value === wantedFont);
    fontSelect.value = fontExists ? wantedFont : 'default';
    applyUiFont(fontSelect.value);
    updateDeleteFontBtn();
  }
  if (document.getElementById('posNormal')) {
    document.getElementById('posNormal').value = s.posNormal;
  }
  if (document.getElementById('posFullscreen')) {
    document.getElementById('posFullscreen').value = s.posFullscreen;
  }

  hideUnsavedPrompt();
}

function hexToRgb(hex) {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result ? {
    r: parseInt(result[1], 16),
    g: parseInt(result[2], 16),
    b: parseInt(result[3], 16)
  } : null;
}

function rgbaToHex(rgba) {
  if (!rgba) return '#000000';
  const match = rgba.match(/^rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!match) return '#000000';
  const r = parseInt(match[1]).toString(16).padStart(2, '0');
  const g = parseInt(match[2]).toString(16).padStart(2, '0');
  const b = parseInt(match[3]).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

function saveSection(section, btnElement) {
  const btn = btnElement || document.querySelector(`#tab-${section} button[data-save]`);

  if (section === 'general') {
    currentSettings.showIndicatorOnLoad = document.getElementById('showIndicatorOnLoad')?.checked ?? false;
    currentSettings.resumeEnabled = document.getElementById('resumeEnabled')?.checked ?? true;
    currentSettings.resumePromptSec = parseResumeSec(document.getElementById('resumePromptSec')?.value);
    currentSettings.digitSeekMode = document.getElementById('digitSeekMode')?.value || 'both';
    currentSettings.speedStep = parseFloat(document.getElementById('step')?.value) || 0.1;
    currentSettings.volumeWheelStep = parseVolumeStep(document.getElementById('volumeStep')?.value);
    currentSettings.resetSpeed = parseResetSpeed(document.getElementById('resetSpeed')?.value);
    currentSettings.rewindBackSec = parseInt(document.getElementById('rewindBackSec')?.value, 10) || 10;
    currentSettings.rewindForwardSec = parseInt(document.getElementById('rewindForwardSec')?.value, 10) || 10;
  } else if (section === 'hotkeys') {
    const directComboStr = document.getElementById('directInputCombo')?.dataset.combo;
    if (directComboStr) currentSettings.directInputCombo = JSON.parse(directComboStr);

    const tcComboStr = document.getElementById('timecodeModifier')?.dataset.combo;
    if (tcComboStr) currentSettings.timecodeModifier = JSON.parse(tcComboStr);

    currentSettings.codeRewindBack = readBindCode('codeRewindBack', defaultSettings.codeRewindBack);
    currentSettings.codeRewindForward = readBindCode('codeRewindForward', defaultSettings.codeRewindForward);
    currentSettings.codeFrameBack = readBindCode('codeFrameBack', defaultSettings.codeFrameBack);
    currentSettings.codeFrameForward = readBindCode('codeFrameForward', defaultSettings.codeFrameForward);
    currentSettings.codeReverse = readBindCode('codeReverse', defaultSettings.codeReverse);
    currentSettings.codeLoop = readBindCode('codeLoop', defaultSettings.codeLoop);

    const undoComboStr = document.getElementById('undoRewindCombo')?.dataset.combo;
    currentSettings.undoRewindCombo = normalizeUndoCombo(undoComboStr ? JSON.parse(undoComboStr) : currentSettings.undoRewindCombo);
    currentSettings.undoRewindDelaySec = parseUndoDelay(document.getElementById('undoRewindDelaySec')?.value);

    const filterComboStr = document.getElementById('filterToggleCombo')?.dataset.combo;
    currentSettings.filterToggleCombo = normalizeFilterCombo(filterComboStr ? JSON.parse(filterComboStr) : currentSettings.filterToggleCombo);

    saveVolumeBinds();

    currentSettings.customSpeedBinds = JSON.parse(JSON.stringify(tempCustomBinds));
    currentSettings.customRewindBinds = JSON.parse(JSON.stringify(tempCustomRewindBinds));
  } else if (section === 'design') {
    currentSettings.textColor = document.getElementById('textColor')?.value || '#ffffff';
    const hexBg = document.getElementById('bgColor')?.value || '#000000';
    const opacity = document.getElementById('bgOpacity')?.value || '0.85';
    const rgb = hexToRgb(hexBg);

    if (rgb) {
      currentSettings.bgColorRgba = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${opacity})`;
    }

    currentSettings.fontSize = parseInt(document.getElementById('fontSize')?.value, 10) || 16;
    currentSettings.fontFamily = document.getElementById('fontFamily')?.value || 'default';
    currentSettings.posNormal = document.getElementById('posNormal')?.value || 'top-center';
    currentSettings.posFullscreen = document.getElementById('posFullscreen')?.value || 'top-center';
  } else if (section === 'blacklist') {
    currentSettings.blacklist = JSON.parse(JSON.stringify(tempBlacklist));
  }

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    chrome.storage.local.set(currentSettings, () => {
      showSaveIndicator(btn);
      hideUnsavedPrompt();
    });
  } else {
    showSaveIndicator(btn);
    hideUnsavedPrompt();
  }
}

function showSaveIndicator(btn) {
  if (!btn) return;
  const originalText = btn.innerText;
  const originalBg = btn.style.background;

  btn.innerText = tr('common.saved');
  btn.style.background = '#10b981';

  setTimeout(() => {
    btn.innerText = originalText;
    btn.style.background = originalBg;
  }, 1200);
}

function showUnsavedPrompt(onSave, onDiscard) {
  let promptBar = document.getElementById('unsavedPromptBar');
  if (!promptBar) {
    promptBar = document.createElement('div');
    promptBar.id = 'unsavedPromptBar';
    promptBar.style.cssText = `
      position: fixed;
      bottom: 10px;
      left: 10px;
      right: 10px;
      background: var(--card-bg, #1c1e24);
      border: 1px solid var(--accent, #3b82f6);
      border-radius: 8px;
      padding: 8px 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      z-index: 9998;
      box-shadow: 0 4px 12px rgba(0,0,0,0.5);
    `;

    promptBar.innerHTML = `
      <span style="font-size: 11px; color: var(--text, #f3f4f6); font-weight: 500;">${tr('unsaved.title')}</span>
      <div style="display: flex; gap: 6px;">
        <button id="unsavedDiscardBtn" style="
          padding: 4px 8px; background: transparent; border: 1px solid var(--border, #2e323b);
          color: var(--text-muted, #9ca3af); border-radius: 4px; cursor: pointer; font-size: 10px; font-weight: 600;
        ">${tr('unsaved.discard')}</button>
        <button id="unsavedSaveBtn" style="
          padding: 4px 8px; background: var(--accent, #3b82f6); border: none;
          color: white; border-radius: 4px; cursor: pointer; font-size: 10px; font-weight: 600;
        ">${tr('common.save')}</button>
      </div>
    `;
    document.body.appendChild(promptBar);
  }

  promptBar.style.display = 'flex';

  const saveBtn = document.getElementById('unsavedSaveBtn');
  const discardBtn = document.getElementById('unsavedDiscardBtn');

  if (saveBtn) saveBtn.onclick = () => onSave();
  if (discardBtn) discardBtn.onclick = () => onDiscard();
}

function hideUnsavedPrompt() {
  const promptBar = document.getElementById('unsavedPromptBar');
  if (promptBar) {
    promptBar.style.display = 'none';
  }
}

function showCustomConfirm(message, onConfirm) {
  let modal = document.getElementById('customConfirmModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'customConfirmModal';
    modal.style.cssText = `
      position: fixed;
      top: 0; left: 0; right: 0; bottom: 0;
      background: rgba(0, 0, 0, 0.7);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 9999;
      padding: 16px;
    `;

    modal.innerHTML = `
      <div style="
        background: var(--card-bg, #1c1e24);
        border: 1px solid var(--border, #2e323b);
        border-radius: 8px;
        padding: 16px;
        width: 100%;
        max-width: 280px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.5);
        text-align: center;
      ">
        <div id="customConfirmText" style="margin-bottom: 14px; font-size: 12px; color: var(--text, #f3f4f6); line-height: 1.4;"></div>
        <div style="display: flex; gap: 8px;">
          <button id="customConfirmCancel" style="
            flex: 1; padding: 7px; background: transparent; border: 1px solid var(--border, #2e323b);
            color: var(--text-muted, #9ca3af); border-radius: 6px; cursor: pointer; font-size: 11px; font-weight: 600;
          ">${tr('common.cancel')}</button>
          <button id="customConfirmOk" style="
            flex: 1; padding: 7px; background: var(--danger, #ef4444); border: none;
            color: white; border-radius: 6px; cursor: pointer; font-size: 11px; font-weight: 600;
          ">${tr('common.confirm')}</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
  }

  document.getElementById('customConfirmText').innerText = message;
  modal.style.display = 'flex';

  const btnOk = document.getElementById('customConfirmOk');
  const btnCancel = document.getElementById('customConfirmCancel');

  const cleanup = () => {
    modal.style.display = 'none';
    if (btnOk) btnOk.onclick = null;
    if (btnCancel) btnCancel.onclick = null;
  };

  if (btnOk) {
    btnOk.onclick = () => {
      cleanup();
      onConfirm();
    };
  }

  if (btnCancel) {
    btnCancel.onclick = () => {
      cleanup();
    };
  }
}

function showCustomNotice(message) {
  let modal = document.getElementById('customNoticeModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'customNoticeModal';
    modal.style.cssText = `
      position: fixed;
      top: 0; left: 0; right: 0; bottom: 0;
      background: rgba(0, 0, 0, 0.7);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 10000;
      padding: 16px;
    `;

    modal.innerHTML = `
      <div style="
        background: var(--card-bg, #1c1e24);
        border: 1px solid var(--border, #2e323b);
        border-radius: 8px;
        padding: 16px;
        width: 100%;
        max-width: 280px;
        box-shadow: 0 4px 12px rgba(0,0,0,0.5);
        text-align: center;
      ">
        <div id="customNoticeText" style="margin-bottom: 14px; font-size: 12px; color: var(--text, #f3f4f6); line-height: 1.4; white-space: pre-line;"></div>
        <button id="customNoticeOk" style="
          width: 100%; padding: 7px; background: var(--accent, #3b82f6); border: none;
          color: white; border-radius: 6px; cursor: pointer; font-size: 11px; font-weight: 600;
        ">${tr('common.got_it')}</button>
      </div>
    `;
    document.body.appendChild(modal);
  }

  document.getElementById('customNoticeText').textContent = message;
  modal.style.display = 'flex';

  const btnOk = document.getElementById('customNoticeOk');
  const close = () => {
    modal.style.display = 'none';
    modal.onclick = null;
    if (btnOk) btnOk.onclick = null;
  };
  if (btnOk) btnOk.onclick = close;
  modal.onclick = (e) => { if (e.target === modal) close(); };
}

function resetSection(section) {
  showCustomConfirm(tr('common.reset_confirm'), () => {
    const btn = document.querySelector(`button[data-reset="${section}"]`);
    let originalText = '';

    if (btn) {
      originalText = btn.innerText;
      btn.disabled = true;
      btn.innerText = tr('common.resetting');
      btn.style.opacity = '0.6';
      btn.style.cursor = 'wait';
    }

    setTimeout(() => {
      if (section === 'general') {
        currentSettings.showIndicatorOnLoad = defaultSettings.showIndicatorOnLoad;
        currentSettings.resumeEnabled = defaultSettings.resumeEnabled;
        currentSettings.resumePromptSec = defaultSettings.resumePromptSec;
        currentSettings.digitSeekMode = defaultSettings.digitSeekMode;
        currentSettings.speedStep = defaultSettings.speedStep;
        currentSettings.volumeWheelStep = defaultSettings.volumeWheelStep;
        currentSettings.resetSpeed = defaultSettings.resetSpeed;
        currentSettings.rewindBackSec = defaultSettings.rewindBackSec;
        currentSettings.rewindForwardSec = defaultSettings.rewindForwardSec;
      } else if (section === 'hotkeys') {
        currentSettings.directInputCombo = defaultSettings.directInputCombo;
        currentSettings.timecodeModifier = defaultSettings.timecodeModifier;
        currentSettings.codeRewindBack = defaultSettings.codeRewindBack;
        currentSettings.codeRewindForward = defaultSettings.codeRewindForward;
        currentSettings.codeFrameBack = defaultSettings.codeFrameBack;
        currentSettings.codeFrameForward = defaultSettings.codeFrameForward;
        currentSettings.codeReverse = defaultSettings.codeReverse;
        currentSettings.codeLoop = defaultSettings.codeLoop;
        currentSettings.undoRewindCombo = { ...defaultSettings.undoRewindCombo };
        currentSettings.undoRewindDelaySec = defaultSettings.undoRewindDelaySec;
        currentSettings.filterToggleCombo = { ...defaultSettings.filterToggleCombo };
        resetVolumeBinds();
        currentSettings.customSpeedBinds = [];
        currentSettings.customRewindBinds = [];
      } else if (section === 'design') {
        currentSettings.textColor = defaultSettings.textColor;
        currentSettings.bgColorRgba = defaultSettings.bgColorRgba;
        currentSettings.fontSize = defaultSettings.fontSize;
        currentSettings.fontFamily = defaultSettings.fontFamily;
        currentSettings.posNormal = defaultSettings.posNormal;
        currentSettings.posFullscreen = defaultSettings.posFullscreen;
      } else if (section === 'blacklist') {
        currentSettings.blacklist = defaultSettings.blacklist;
      }

      const applyReset = () => {
        loadSettingsToUI(currentSettings);
        if (btn) {
          btn.disabled = false;
          btn.innerText = originalText;
          btn.style.opacity = '1';
          btn.style.cursor = 'pointer';
        }
      };

      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set(currentSettings, applyReset);
      } else {
        applyReset();
      }
    }, 1000);
  });
}

// ===== Связь с видео на активной вкладке =====

// Шлём сообщение content.js активной вкладки. Отвечает фрейм, в котором есть видео.
// Если ответа нет (служебная страница, нет видео), возвращаем null.
function sendToActiveTab(message) {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.tabs.query) return resolve(null);

    let finished = false;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      resolve(value);
    };
    setTimeout(() => finish(null), 2000);

    try {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tab = tabs && tabs[0];
        if (!tab || tab.id === undefined) return finish(null);
        chrome.tabs.sendMessage(tab.id, message, (response) => {
          void chrome.runtime.lastError; // читаем, чтобы Chrome не писал ошибку в консоль
          finish(response || null);
        });
      });
    } catch (e) {
      finish(null);
    }
  });
}

// 1 -> "1.0", 1.25 -> "1.25", 1.5 -> "1.5"
function formatSpeed(speed) {
  const rounded = Math.round(speed * 100) / 100;
  return Number.isInteger(rounded) ? rounded.toFixed(1) : String(rounded);
}

async function refreshPageState() {
  const state = await sendToActiveTab({ action: 'getState' });
  if (!state) {
    updateVolumeUi(undefined, 'none');
    updateReverseUi(false, 'none');
    return;
  }

  pageHost = state.host || '';
  const speedInput = document.getElementById('directSetSpeed');
  if (speedInput && typeof state.speed === 'number') {
    speedInput.value = formatSpeed(state.speed);
  }
  updateVolumeUi(state.volumeBoost, state.volumeStatus);
  updateReverseUi(!!state.reverse, state.reverseStatus || 'ok');
}

// Повтор отрезка: кнопка возврата плашки и подсказка про клавишу выключения.
// info: { active, panel, badge } от страницы или null, если повтор не идёт
async function refreshLoopState() {
  const info = await sendToActiveTab({ action: 'getLoopInfo' });
  const badgeBtn = document.getElementById('loopBadgeBtn');
  const hint = document.getElementById('loopHint');

  // Плашка нужна, когда повтор идёт без панели и плашка скрыта
  if (badgeBtn) badgeBtn.style.display = info && info.active && !info.panel && !info.badge ? 'block' : 'none';
  if (!hint) return;

  const key = codeOr(currentSettings.codeLoop, defaultSettings.codeLoop);
  const stopNote = key
    ? tr('loop.stop_note_key', codeText(key))
    : tr('loop.stop_note_nokey');

  hint.classList.remove('error');
  if (info && info.active && !info.panel && !info.badge) {
    hint.textContent = tr('loop.hidden_running', key ? tr('loop.hidden_stop_key', codeText(key)) : tr('loop.hidden_restore_hint'));
  } else if (info && info.active) {
    hint.textContent = tr('loop.running', stopNote);
  } else {
    hint.textContent = tr('loop.hint_select', stopNote);
  }
}

async function applyCurrentSpeed() {
  const input = document.getElementById('directSetSpeed');
  const value = parseFloat(input.value);
  if (isNaN(value) || value <= 0) return;

  const res = await sendToActiveTab({ action: 'setSpeed', speed: value });
  // Показываем скорость, которая реально встала (страница могла её округлить или ограничить)
  if (res && typeof res.speed === 'number') {
    input.value = formatSpeed(res.speed);
  }
}

// boost — множитель (1.0-3.0) или undefined, если ползунок трогать не нужно
function updateVolumeUi(boost, status) {
  const slider = document.getElementById('volumeBoost');
  const valueEl = document.getElementById('volumeBoostValue');
  const hint = document.getElementById('volumeHint');
  if (!slider) return;

  if (typeof boost === 'number') {
    const percent = Math.round(boost * 100);
    slider.value = percent;
    if (valueEl) valueEl.textContent = `${percent}%`;
  }

  slider.disabled = status === 'none' || status === 'disabled';

  const messages = {
    none: tr('volume.no_video'),
    disabled: tr('volume.blacklisted'),
    unsupported: tr('volume.protected'),
    pending: tr('volume.click_page'),
    ok: pageHost ? tr('volume.remembered_host', pageHost) : tr('volume.remembered_site')
  };
  if (hint) hint.textContent = messages[status] || messages.ok;
}

// reversing — реверс сейчас включён; status — ok | none | disabled | unsupported | live | pending | atstart | notready | ...
function updateReverseUi(reversing, status) {
  const box = document.getElementById('reversePlay');
  const hint = document.getElementById('reverseHint');
  if (!box) return;

  box.checked = !!reversing;
  // Включённый реверс всегда можно выключить; включить можно, только если видео подходит
  box.disabled = !reversing && status !== 'ok' && status !== 'atstart' && status !== 'notready' && status !== 'pending' && status !== 'hidden';

  const messages = {
    none: tr('reverse.no_video'),
    disabled: tr('reverse.blacklisted'),
    unsupported: tr('reverse.protected'),
    live: tr('reverse.live'),
    pending: tr('reverse.click_page'),
    atstart: tr('reverse.at_start'),
    notready: tr('reverse.not_loaded'),
    hidden: tr('reverse.tab_inactive'),
    busy: tr('reverse.already_on'),
    error: tr('reverse.failed'),
    ok: reversing
      ? tr('reverse.running')
      : tr('reverse.hint')
  };
  if (hint) hint.textContent = messages[status] || messages.ok;
}

// ===== Шрифт расширения =====

function customFontFamilyName(id) {
  return 'OverclockFont_' + String(id).replace(/[^a-zA-Z0-9_-]/g, '');
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function loadCustomFontsMeta() {
  if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return [];
  const data = await chrome.storage.local.get({ customFontsMeta: [] });
  const list = Array.isArray(data.customFontsMeta) ? data.customFontsMeta : [];
  return list.filter(f => f && typeof f.id === 'string' && f.id && typeof f.name === 'string');
}

function populateFontSelect() {
  const select = document.getElementById('fontFamily');
  if (!select) return;

  const previous = select.value;
  select.innerHTML = '';

  const builtinGroup = document.createElement('optgroup');
  builtinGroup.label = tr('font.group_standard');
  BUILTIN_FONTS.forEach(font => {
    const option = document.createElement('option');
    option.value = font.id;
    option.textContent = font.label;
    builtinGroup.appendChild(option);
  });
  select.appendChild(builtinGroup);

  if (customFonts.length > 0) {
    const customGroup = document.createElement('optgroup');
    customGroup.label = tr('font.group_mine');
    customFonts.forEach(font => {
      const option = document.createElement('option');
      option.value = `custom:${font.id}`;
      option.textContent = font.name;
      customGroup.appendChild(option);
    });
    select.appendChild(customGroup);
  }

  if (Array.from(select.options).some(o => o.value === previous)) {
    select.value = previous;
  }
}

function updateDeleteFontBtn() {
  const select = document.getElementById('fontFamily');
  const btn = document.getElementById('deleteFontBtn');
  if (select && btn) btn.disabled = !select.value.startsWith('custom:');
}

function showFontHint(text, isError) {
  const hint = document.getElementById('fontHint');
  if (!hint) return;
  hint.textContent = text;
  hint.classList.toggle('error', !!isError);

  clearTimeout(fontHintTimer);
  fontHintTimer = setTimeout(() => {
    hint.textContent = FONT_HINT_DEFAULT;
    hint.classList.remove('error');
  }, 5000);
}

// Подключаем свой шрифт к окну через FontFace API. Возвращает имя семейства или null
async function ensureUiCustomFont(id) {
  const family = customFontFamilyName(id);
  if (uiFontFaces.has(id)) return family;

  try {
    const key = FONT_KEY_PREFIX + id;
    const data = await chrome.storage.local.get({ [key]: '' });
    if (!data[key]) return null;

    const face = new FontFace(family, base64ToArrayBuffer(data[key]), { weight: '100 900' });
    await face.load();
    document.fonts.add(face);
    uiFontFaces.set(id, face);
    return family;
  } catch (e) {
    return null;
  }
}

// Применяет шрифт к самому popup. Для "Стандартный" возвращает прежний вид
async function applyUiFont(fontId) {
  const token = ++uiFontToken;
  const root = document.documentElement;
  const id = fontId || 'default';

  let stack = '';
  if (id.startsWith('custom:')) {
    const family = await ensureUiCustomFont(id.slice(7));
    if (family) stack = `"${family}", system-ui, sans-serif`;
  } else {
    const builtin = BUILTIN_FONTS.find(f => f.id === id);
    if (builtin) stack = builtin.stack;
  }

  if (token !== uiFontToken) return; // за это время выбрали другой шрифт

  if (stack) {
    root.style.setProperty('--ui-font', stack);
    root.classList.add('has-ui-font');
  } else {
    root.style.removeProperty('--ui-font');
    root.classList.remove('has-ui-font');
  }
}

async function initFontControls() {
  customFonts = await loadCustomFontsMeta();

  // Сохранённый шрифт мог быть удалён: возвращаем стандартный
  const savedFont = currentSettings.fontFamily || 'default';
  const savedIsKnown = savedFont.startsWith('custom:')
    ? customFonts.some(f => `custom:${f.id}` === savedFont)
    : BUILTIN_FONTS.some(f => f.id === savedFont);
  if (!savedIsKnown) currentSettings.fontFamily = 'default';

  populateFontSelect();

  const select = document.getElementById('fontFamily');
  const uploadBtn = document.getElementById('uploadFontBtn');
  const deleteBtn = document.getElementById('deleteFontBtn');
  const fileInput = document.getElementById('fontFileInput');

  // Шрифт сразу виден в самом меню, ещё до нажатия "Сохранить"
  select?.addEventListener('change', () => {
    applyUiFont(select.value);
    updateDeleteFontBtn();
  });

  uploadBtn?.addEventListener('click', () => fileInput?.click());

  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (file) await handleFontUpload(file);
  });

  deleteBtn?.addEventListener('click', deleteSelectedFont);
}

async function handleFontUpload(file) {
  if (!/\.(ttf|otf|woff2?)$/i.test(file.name)) {
    showFontHint(tr('font.err_type'), true);
    return;
  }
  if (file.size > MAX_FONT_FILE_BYTES) {
    showFontHint(tr('font.err_size'), true);
    return;
  }

  try {
    const buffer = await file.arrayBuffer();
    const base64 = arrayBufferToBase64(buffer);

    // Заодно проверяем, что браузер умеет читать этот файл
    const id = 'f' + Date.now().toString(36);
    const face = new FontFace(customFontFamilyName(id), buffer, { weight: '100 900' });
    await face.load();

    const name = file.name.replace(/\.[^.]+$/, '').trim().slice(0, 40) || tr('font.custom');
    const newList = [...customFonts, { id, name }];
    await chrome.storage.local.set({ [FONT_KEY_PREFIX + id]: base64, customFontsMeta: newList });

    document.fonts.add(face);
    uiFontFaces.set(id, face);
    customFonts = newList;

    populateFontSelect();
    const select = document.getElementById('fontFamily');
    select.value = `custom:${id}`;
    updateDeleteFontBtn();
    await applyUiFont(select.value);

    showFontHint(tr('font.added', name), false);
    checkChangesOnInput();
  } catch (e) {
    const noSpace = e && /quota/i.test(String(e.message || e));
    showFontHint(
      noSpace
        ? tr('font.err_storage')
        : tr('font.err_read'),
      true
    );
  }
}

function deleteSelectedFont() {
  const select = document.getElementById('fontFamily');
  const value = select ? select.value : '';
  if (!value.startsWith('custom:')) return;

  const id = value.slice('custom:'.length);
  const font = customFonts.find(f => f.id === id);

  showCustomConfirm(tr('font.delete_confirm', font ? font.name : id), async () => {
    try {
      const newList = customFonts.filter(f => f.id !== id);
      const update = { customFontsMeta: newList };
      // Если этот шрифт был сохранён как рабочий, страницы должны вернуться к стандартному
      const wasSaved = currentSettings.fontFamily === value;
      if (wasSaved) update.fontFamily = 'default';

      await chrome.storage.local.set(update);
      await chrome.storage.local.remove(FONT_KEY_PREFIX + id);

      const face = uiFontFaces.get(id);
      if (face) {
        try { document.fonts.delete(face); } catch (e) { /* ignore */ }
        uiFontFaces.delete(id);
      }

      customFonts = newList;
      if (wasSaved) currentSettings.fontFamily = 'default';

      populateFontSelect();
      const fallback = currentSettings.fontFamily || 'default';
      select.value = Array.from(select.options).some(o => o.value === fallback) ? fallback : 'default';
      updateDeleteFontBtn();
      await applyUiFont(select.value);

      showFontHint(tr('font.deleted'), false);
      checkChangesOnInput();
    } catch (e) {
      showFontHint(tr('font.err_delete'), true);
    }
  });
}

// ===== Фильтры видео =====
// Эти ключи хранилища пишет и popup (сразу по мере правок), и content.js (filterOn по горячей клавише).
// Поэтому в defaultSettings их нет: иначе обычное «Сохранить» затирало бы их устаревшими значениями.
const FILTER_SCOPE_GLOBAL = '__global__';
// Пределы максимально широкие. У grayscale, invert и sepia браузер выше 100% не идёт
const FILTER_LIMITS = {
  blur: { min: 0, max: 200, def: 0 },
  brightness: { min: 0, max: 500, def: 100 },
  contrast: { min: 0, max: 500, def: 100 },
  grayscale: { min: 0, max: 100, def: 0 },
  invert: { min: 0, max: 100, def: 0 },
  saturate: { min: 0, max: 1000, def: 100 },
  sepia: { min: 0, max: 100, def: 0 }
};
const FILTER_DEFAULTS = {
  blur: 0, brightness: 100, contrast: 100, grayscale: 0, invert: 0, saturate: 100, sepia: 0,
  hueOn: false, hueColor: '#ff0000', flipH: false, flipV: false
};
const FILTER_CONTROLS = [
  { key: 'blur', label: tr('filters.blur'), unit: 'px', step: 0.5 },
  { key: 'brightness', label: tr('filters.brightness'), unit: '%', step: 1 },
  { key: 'contrast', label: tr('filters.contrast'), unit: '%', step: 1 },
  { key: 'grayscale', label: tr('filters.grayscale'), unit: '%', step: 1 },
  { key: 'HUE' },
  { key: 'invert', label: tr('filters.invert'), unit: '%', step: 1 },
  { key: 'saturate', label: tr('filters.saturate'), unit: '%', step: 1 },
  { key: 'sepia', label: tr('filters.sepia'), unit: '%', step: 1 }
];
const FILTER_TEMPLATE_DEFAULT_ICON = '🎨';
const MAX_FILTER_TEMPLATES = 200;
const MAX_TEMPLATE_ICON_CHARS = 60000;
const FILTER_TEMPLATES_HINT = tr('filters.templates_hint');

const filterState = { on: false, global: { ...FILTER_DEFAULTS }, sites: {}, scope: FILTER_SCOPE_GLOBAL, templates: [] };
const filterRefs = {};
let filterSaveTimer = null;
let filterDragId = null;

function clampFilterValue(raw, limit) {
  const n = parseFloat(raw);
  if (!isFinite(n)) return limit.def;
  return Math.min(limit.max, Math.max(limit.min, n));
}

function normalizeFilterValues(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const key of Object.keys(FILTER_LIMITS)) {
    out[key] = clampFilterValue(src[key], FILTER_LIMITS[key]);
  }
  out.hueOn = src.hueOn === true;
  out.hueColor = typeof src.hueColor === 'string' && /^#[0-9a-f]{6}$/i.test(src.hueColor)
    ? src.hueColor.toLowerCase()
    : FILTER_DEFAULTS.hueColor;
  out.flipH = src.flipH === true;
  out.flipV = src.flipV === true;
  return out;
}

// Оттенок выбранного цвета (0-360): на столько градусов поворачиваем цвета картинки
function hexToHue(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return 0;
  const r = parseInt(m[1], 16) / 255;
  const g = parseInt(m[2], 16) / 255;
  const b = parseInt(m[3], 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return 0;
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return Math.round(h) % 360;
}

// Порядок функций такой же, как в content.js
function buildFilterCss(v) {
  const parts = [];
  if (v.brightness !== 100) parts.push(`brightness(${v.brightness}%)`);
  if (v.contrast !== 100) parts.push(`contrast(${v.contrast}%)`);
  if (v.saturate !== 100) parts.push(`saturate(${v.saturate}%)`);
  if (v.grayscale > 0) parts.push(`grayscale(${v.grayscale}%)`);
  if (v.sepia > 0) parts.push(`sepia(${v.sepia}%)`);
  if (v.hueOn) parts.push(`hue-rotate(${hexToHue(v.hueColor)}deg)`);
  if (v.invert > 0) parts.push(`invert(${v.invert}%)`);
  if (v.blur > 0) parts.push(`blur(${v.blur}px)`);
  return parts.join(' ');
}

function normalizeFilterHost(raw) {
  return String(raw || '').trim().toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/^www\./, '');
}

function newTemplateId() {
  return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function sanitizeTemplate(t) {
  if (!t || typeof t !== 'object') return null;
  const id = typeof t.id === 'string' && /^[\w-]{1,40}$/.test(t.id) ? t.id : newTemplateId();
  const name = (typeof t.name === 'string' && t.name.trim() ? t.name.trim() : tr('filters.template_default_name')).slice(0, 40);
  let icon = { type: 'emoji', value: FILTER_TEMPLATE_DEFAULT_ICON };
  if (t.icon && typeof t.icon === 'object' && typeof t.icon.value === 'string') {
    if (
      t.icon.type === 'image' &&
      t.icon.value.length <= MAX_TEMPLATE_ICON_CHARS &&
      /^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(t.icon.value)
    ) {
      icon = { type: 'image', value: t.icon.value };
    } else if (t.icon.type === 'emoji' && t.icon.value.trim()) {
      icon = { type: 'emoji', value: Array.from(t.icon.value.trim()).slice(0, 8).join('') };
    }
  }
  return { id, name, icon, values: normalizeFilterValues(t.values) };
}

function sanitizeSiteValues(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of Object.keys(raw).slice(0, 500)) {
    const host = normalizeFilterHost(key);
    if (host) out[host] = normalizeFilterValues(raw[key]);
  }
  return out;
}

function sanitizeTemplates(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw.slice(0, MAX_FILTER_TEMPLATES)) {
    const t = sanitizeTemplate(item);
    if (!t) continue;
    if (seen.has(t.id)) t.id = newTemplateId();
    seen.add(t.id);
    out.push(t);
  }
  return out;
}

function hasStorage() {
  return typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local;
}

async function loadFilterState() {
  if (!hasStorage()) return;
  const stored = await chrome.storage.local.get({
    filterOn: false,
    filterValues: { ...FILTER_DEFAULTS },
    filterSiteValues: {},
    filterTemplates: []
  });
  filterState.on = stored.filterOn === true;
  filterState.global = normalizeFilterValues(stored.filterValues);
  filterState.sites = sanitizeSiteValues(stored.filterSiteValues);
  filterState.templates = sanitizeTemplates(stored.filterTemplates);
}

// Значения пишем сразу, но не на каждое движение ползунка
function queueFilterSave() {
  clearTimeout(filterSaveTimer);
  filterSaveTimer = setTimeout(() => {
    if (!hasStorage()) return;
    chrome.storage.local.set({
      filterOn: filterState.on,
      filterValues: filterState.global,
      filterSiteValues: filterState.sites
    });
  }, 120);
}

function saveFilterTemplates() {
  if (!hasStorage()) return;
  chrome.storage.local.set({ filterTemplates: filterState.templates }, () => {
    if (chrome.runtime && chrome.runtime.lastError) {
      setFilterTemplatesHint(tr('filters.err_templates_storage'), true);
    }
  });
}

function getScopeValues() {
  if (filterState.scope !== FILTER_SCOPE_GLOBAL && filterState.sites[filterState.scope]) {
    return filterState.sites[filterState.scope];
  }
  filterState.scope = FILTER_SCOPE_GLOBAL;
  return filterState.global;
}

function setScopeValues(values) {
  if (filterState.scope === FILTER_SCOPE_GLOBAL) filterState.global = values;
  else filterState.sites[filterState.scope] = values;
}

function scopeLabel() {
  return filterState.scope === FILTER_SCOPE_GLOBAL ? tr('filters.scope_all_lower') : filterState.scope;
}

function setFilterTemplatesHint(text, isError) {
  const hint = document.getElementById('filterTemplatesHint');
  if (!hint) return;
  hint.textContent = text;
  hint.classList.toggle('error', !!isError);
}

function updateFilterHotkeyText() {
  const el = document.getElementById('filterHint');
  if (!el) return;
  const combo = normalizeFilterCombo(currentSettings.filterToggleCombo);
  el.innerHTML = I18N.html('filters.hotkey_hint', combo.code ? comboToString(combo) : tr('filters.no_hotkey'));
}

function updateFilterPreview() {
  const preview = document.getElementById('filterPreview');
  if (!preview) return;
  const v = getScopeValues();
  preview.style.filter = buildFilterCss(v);
  preview.style.transform = `scale(${v.flipH ? -1 : 1}, ${v.flipV ? -1 : 1})`;
}

function makeFilterButton(text, title) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'filter-reset';
  btn.textContent = text;
  btn.title = title;
  return btn;
}

function setFilterValue(key, raw, rewriteNumber) {
  const values = getScopeValues();
  const value = clampFilterValue(raw, FILTER_LIMITS[key]);
  values[key] = value;
  const ref = filterRefs[key];
  if (ref) {
    ref.range.value = value;
    if (rewriteNumber) ref.num.value = value;
  }
  updateFilterPreview();
  queueFilterSave();
}

function syncHueUi() {
  const values = getScopeValues();
  filterRefs.hueOn.checked = values.hueOn;
  filterRefs.hueColor.value = values.hueColor;
  filterRefs.hueText.textContent = tr('filters.hue_rotation', hexToHue(values.hueColor));
}

function buildFilterControls() {
  const box = document.getElementById('filterControls');
  if (!box) return;
  box.textContent = '';

  for (const def of FILTER_CONTROLS) {
    if (def.key === 'HUE') {
      box.appendChild(buildHueRow());
      continue;
    }

    const limit = FILTER_LIMITS[def.key];
    const row = document.createElement('div');
    row.className = 'filter-row';

    const head = document.createElement('div');
    head.className = 'filter-row-head';
    const label = document.createElement('label');
    label.htmlFor = `filter_${def.key}`;
    label.textContent = `${def.label} (${limit.min}–${limit.max} ${def.unit})`;
    head.appendChild(label);
    row.appendChild(head);

    const body = document.createElement('div');
    body.className = 'filter-row-body';

    const range = document.createElement('input');
    range.type = 'range';
    range.id = `filter_${def.key}`;
    range.min = limit.min;
    range.max = limit.max;
    range.step = def.step;

    const num = document.createElement('input');
    num.type = 'number';
    num.className = 'filter-num';
    num.min = limit.min;
    num.max = limit.max;
    num.step = def.step;

    const reset = makeFilterButton('↺', tr('filters.reset_value', limit.def));

    range.addEventListener('input', () => setFilterValue(def.key, range.value, true));
    // В поле можно печатать: пока вводится, текст не переписываем, а после ухода из поля приводим к пределам
    num.addEventListener('input', () => {
      if (num.value === '' || !isFinite(parseFloat(num.value))) return;
      setFilterValue(def.key, num.value, false);
    });
    num.addEventListener('change', () => setFilterValue(def.key, num.value, true));
    reset.addEventListener('click', () => setFilterValue(def.key, limit.def, true));

    body.append(range, num, reset);
    row.appendChild(body);
    box.appendChild(row);
    filterRefs[def.key] = { range, num };
  }
}

function buildHueRow() {
  const row = document.createElement('div');
  row.className = 'filter-row';

  const head = document.createElement('div');
  head.className = 'filter-row-head';
  const checkLabel = document.createElement('label');
  checkLabel.className = 'checkbox-field';
  checkLabel.style.margin = '0';
  checkLabel.style.flex = '1';
  const check = document.createElement('input');
  check.type = 'checkbox';
  const checkText = document.createElement('span');
  checkText.textContent = tr('filters.hue_label');
  checkLabel.append(check, checkText);
  const reset = makeFilterButton('↺', tr('filters.hue_off'));
  head.append(checkLabel, reset);
  row.appendChild(head);

  const body = document.createElement('div');
  body.className = 'filter-hue-row';
  const color = document.createElement('input');
  color.type = 'color';
  const text = document.createElement('span');
  text.className = 'value-text';
  body.append(color, text);
  row.appendChild(body);

  const hint = document.createElement('div');
  hint.className = 'hint';
  hint.textContent = tr('filters.hue_hint');
  row.appendChild(hint);

  check.addEventListener('change', () => {
    getScopeValues().hueOn = check.checked;
    syncHueUi();
    updateFilterPreview();
    queueFilterSave();
  });
  // Выбор цвета сразу включает изменение оттенка
  color.addEventListener('input', () => {
    const values = getScopeValues();
    values.hueColor = color.value;
    values.hueOn = true;
    syncHueUi();
    updateFilterPreview();
    queueFilterSave();
  });
  reset.addEventListener('click', () => {
    const values = getScopeValues();
    values.hueOn = false;
    values.hueColor = FILTER_DEFAULTS.hueColor;
    syncHueUi();
    updateFilterPreview();
    queueFilterSave();
  });

  filterRefs.hueOn = check;
  filterRefs.hueColor = color;
  filterRefs.hueText = text;
  return row;
}

function renderFilterScope() {
  const select = document.getElementById('filterScope');
  if (!select) return;
  select.textContent = '';
  const addOption = (value, label) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    select.appendChild(option);
  };
  addOption(FILTER_SCOPE_GLOBAL, tr('filters.scope_all'));
  Object.keys(filterState.sites).sort().forEach(host => addOption(host, host));

  getScopeValues(); // вернёт область на «все сайты», если выбранного сайта уже нет
  select.value = filterState.scope;

  const hint = document.getElementById('filterScopeHint');
  const delBtn = document.getElementById('filterDeleteSiteBtn');
  const isGlobal = filterState.scope === FILTER_SCOPE_GLOBAL;
  if (hint) {
    hint.textContent = isGlobal
      ? tr('filters.scope_hint_all')
      : tr('filters.scope_hint_site', filterState.scope);
  }
  if (delBtn) delBtn.style.display = isGlobal ? 'none' : 'block';
}

function refreshFilterUi() {
  const values = getScopeValues();
  for (const def of FILTER_CONTROLS) {
    if (def.key === 'HUE') continue;
    const ref = filterRefs[def.key];
    if (!ref) continue;
    ref.range.value = values[def.key];
    ref.num.value = values[def.key];
  }
  syncHueUi();
  const flipH = document.getElementById('filterFlipH');
  const flipV = document.getElementById('filterFlipV');
  if (flipH) flipH.checked = values.flipH;
  if (flipV) flipV.checked = values.flipV;
  const on = document.getElementById('filterOn');
  if (on) on.checked = filterState.on;
  renderFilterScope();
  updateFilterPreview();
}

// ----- шаблоны -----

function createTemplateIconNode(icon) {
  const box = document.createElement('div');
  box.className = 'tpl-icon';
  if (icon && icon.type === 'image') {
    const img = document.createElement('img');
    img.src = icon.value;
    img.alt = '';
    box.appendChild(img);
  } else {
    box.textContent = (icon && icon.value) || FILTER_TEMPLATE_DEFAULT_ICON;
  }
  return box;
}

function moveTemplate(draggedId, targetId) {
  const list = filterState.templates;
  const from = list.findIndex(t => t.id === draggedId);
  if (from < 0) return;
  const [item] = list.splice(from, 1);
  const to = targetId ? list.findIndex(t => t.id === targetId) : -1;
  if (to < 0) list.push(item);
  else list.splice(from <= to ? to + 1 : to, 0, item);
  saveFilterTemplates();
  renderFilterTemplates();
}

function renderFilterTemplates() {
  const grid = document.getElementById('filterTemplates');
  if (!grid) return;
  grid.textContent = '';

  if (filterState.templates.length === 0) {
    setFilterTemplatesHint(tr('filters.templates_empty'), false);
    return;
  }
  setFilterTemplatesHint(FILTER_TEMPLATES_HINT, false);

  for (const tpl of filterState.templates) {
    const tile = document.createElement('div');
    tile.className = 'tpl-tile';
    tile.draggable = true;
    tile.dataset.id = tpl.id;
    tile.title = tpl.name;

    const name = document.createElement('div');
    name.className = 'tpl-name';
    name.textContent = tpl.name;

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'tpl-edit';
    edit.textContent = '✎';
    edit.title = tr('filters.template_edit_title');
    edit.addEventListener('click', (e) => {
      e.stopPropagation();
      openTemplateEditor(tpl);
    });

    tile.append(createTemplateIconNode(tpl.icon), name, edit);
    tile.addEventListener('click', () => applyFilterTemplate(tpl));

    tile.addEventListener('dragstart', (e) => {
      filterDragId = tpl.id;
      tile.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', tpl.id);
      }
    });
    tile.addEventListener('dragend', () => {
      filterDragId = null;
      grid.querySelectorAll('.dragging, .drag-over').forEach(n => n.classList.remove('dragging', 'drag-over'));
    });
    tile.addEventListener('dragover', (e) => {
      if (!filterDragId) return;
      e.preventDefault();
      if (filterDragId !== tpl.id) tile.classList.add('drag-over');
    });
    tile.addEventListener('dragleave', () => tile.classList.remove('drag-over'));
    tile.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      tile.classList.remove('drag-over');
      if (filterDragId && filterDragId !== tpl.id) moveTemplate(filterDragId, tpl.id);
    });

    grid.appendChild(tile);
  }
}

function applyFilterTemplate(tpl) {
  setScopeValues(normalizeFilterValues(tpl.values));
  // Применённый шаблон должен быть виден сразу, поэтому фильтры включаем
  filterState.on = true;
  refreshFilterUi();
  queueFilterSave();
  setFilterTemplatesHint(tr('filters.template_applied', tpl.name, scopeLabel()), false);
}

function saveCurrentAsTemplate() {
  if (filterState.templates.length >= MAX_FILTER_TEMPLATES) {
    setFilterTemplatesHint(tr('filters.template_limit', MAX_FILTER_TEMPLATES), true);
    return;
  }
  const tpl = {
    id: newTemplateId(),
    name: tr('filters.template_name_n', filterState.templates.length + 1),
    icon: { type: 'emoji', value: FILTER_TEMPLATE_DEFAULT_ICON },
    values: normalizeFilterValues(getScopeValues())
  };
  filterState.templates.push(tpl);
  saveFilterTemplates();
  renderFilterTemplates();
  // Сразу даём назвать шаблон и выбрать значок
  openTemplateEditor(tpl);
}

// Картинка значка: квадрат 64×64 по центру, чтобы шаблоны занимали мало места
function imageFileToIconDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) return reject(new Error(tr('filters.icon_pick_file')));
    if (file.size > 8 * 1024 * 1024) return reject(new Error(tr('filters.icon_too_big')));
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        if (!side) throw new Error('empty');
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 64;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 64, 64);
        const dataUrl = canvas.toDataURL('image/png');
        if (dataUrl.length > MAX_TEMPLATE_ICON_CHARS) throw new Error('big');
        resolve(dataUrl);
      } catch (e) {
        reject(new Error(tr('filters.icon_err_process')));
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(tr('filters.icon_err_open')));
    };
    img.src = url;
  });
}

function closeTemplateEditor() {
  document.getElementById('tplEditorModal')?.remove();
}

function openTemplateEditor(tpl) {
  closeTemplateEditor();
  const draft = { name: tpl.name, icon: { ...tpl.icon } };

  const overlay = document.createElement('div');
  overlay.id = 'tplEditorModal';
  overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.7);display:flex;align-items:center;justify-content:center;z-index:9990;padding:16px;';

  const card = document.createElement('div');
  card.style.cssText = 'background:var(--card-bg,#1c1e24);border:1px solid var(--border,#2e323b);border-radius:8px;padding:14px;width:100%;max-width:300px;box-shadow:0 4px 12px rgba(0,0,0,0.5);';

  const title = document.createElement('div');
  title.textContent = tr('filters.template_dialog_title');
  title.style.cssText = 'font-weight:600;font-size:13px;margin-bottom:10px;color:#fff;';

  const nameLabel = document.createElement('label');
  nameLabel.textContent = tr('filters.template_name_label');
  const nameInput = document.createElement('input');
  nameInput.type = 'text';
  nameInput.maxLength = 40;
  nameInput.value = draft.name;
  nameInput.addEventListener('input', () => { draft.name = nameInput.value; });

  const iconLabel = document.createElement('label');
  iconLabel.textContent = tr('filters.template_icon_label');
  iconLabel.style.marginTop = '10px';

  const iconRow = document.createElement('div');
  iconRow.style.cssText = 'display:flex;align-items:center;gap:8px;';
  const previewHolder = document.createElement('div');
  previewHolder.style.cssText = 'flex:0 0 auto;';
  const emojiInput = document.createElement('input');
  emojiInput.type = 'text';
  emojiInput.maxLength = 16;
  emojiInput.placeholder = tr('filters.template_emoji');
  emojiInput.style.cssText = 'flex:1;text-align:center;font-size:16px;';
  emojiInput.value = draft.icon.type === 'emoji' ? draft.icon.value : '';

  const renderPreview = () => {
    previewHolder.textContent = '';
    previewHolder.appendChild(createTemplateIconNode(draft.icon));
  };
  renderPreview();

  emojiInput.addEventListener('input', () => {
    const value = Array.from(emojiInput.value.trim()).slice(0, 8).join('');
    draft.icon = { type: 'emoji', value: value || FILTER_TEMPLATE_DEFAULT_ICON };
    renderPreview();
  });
  iconRow.append(previewHolder, emojiInput);

  const imageRow = document.createElement('div');
  imageRow.style.cssText = 'display:flex;gap:6px;margin-top:6px;';
  const pickBtn = document.createElement('button');
  pickBtn.type = 'button';
  pickBtn.className = 'mini-btn';
  pickBtn.textContent = tr('filters.template_choose_image');
  const clearImgBtn = document.createElement('button');
  clearImgBtn.type = 'button';
  clearImgBtn.className = 'mini-btn';
  clearImgBtn.textContent = tr('filters.template_remove_image');
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/*';
  fileInput.style.display = 'none';
  imageRow.append(pickBtn, clearImgBtn, fileInput);

  const errorHint = document.createElement('div');
  errorHint.className = 'hint error';

  pickBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    try {
      draft.icon = { type: 'image', value: await imageFileToIconDataUrl(file) };
      emojiInput.value = '';
      errorHint.textContent = '';
      renderPreview();
    } catch (e) {
      errorHint.textContent = e.message || tr('filters.icon_err_choose');
    }
  });
  clearImgBtn.addEventListener('click', () => {
    const value = Array.from(emojiInput.value.trim()).slice(0, 8).join('');
    draft.icon = { type: 'emoji', value: value || FILTER_TEMPLATE_DEFAULT_ICON };
    errorHint.textContent = '';
    renderPreview();
  });

  const overwriteBtn = document.createElement('button');
  overwriteBtn.type = 'button';
  overwriteBtn.className = 'mini-btn';
  overwriteBtn.style.cssText = 'width:100%;margin-top:10px;';
  overwriteBtn.textContent = tr('filters.template_overwrite');
  let overwriteValues = null;
  overwriteBtn.addEventListener('click', () => {
    overwriteValues = normalizeFilterValues(getScopeValues());
    overwriteBtn.textContent = tr('filters.template_overwritten');
  });

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;gap:6px;margin-top:12px;';
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.textContent = tr('common.save');
  saveBtn.style.cssText = 'flex:2;padding:8px;background:var(--accent,#3b82f6);border:none;color:#fff;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600;';
  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.textContent = tr('common.delete');
  deleteBtn.style.cssText = 'flex:1;padding:8px;background:transparent;border:1px solid var(--danger,#ef4444);color:var(--danger,#ef4444);border-radius:6px;cursor:pointer;font-size:12px;font-weight:600;';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.textContent = tr('common.cancel');
  cancelBtn.style.cssText = 'flex:1;padding:8px;background:transparent;border:1px solid var(--border,#2e323b);color:var(--text-muted,#9ca3af);border-radius:6px;cursor:pointer;font-size:12px;';
  actions.append(saveBtn, deleteBtn, cancelBtn);

  saveBtn.addEventListener('click', () => {
    tpl.name = (draft.name || '').trim().slice(0, 40) || tpl.name;
    tpl.icon = draft.icon;
    if (overwriteValues) tpl.values = overwriteValues;
    saveFilterTemplates();
    renderFilterTemplates();
    closeTemplateEditor();
  });
  deleteBtn.addEventListener('click', () => {
    showCustomConfirm(tr('filters.template_delete_confirm', tpl.name), () => {
      filterState.templates = filterState.templates.filter(t => t.id !== tpl.id);
      saveFilterTemplates();
      renderFilterTemplates();
      closeTemplateEditor();
    });
  });
  cancelBtn.addEventListener('click', closeTemplateEditor);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeTemplateEditor(); });

  card.append(title, nameLabel, nameInput, iconLabel, iconRow, imageRow, errorHint, overwriteBtn, actions);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
  nameInput.focus();
  nameInput.select();
}

async function initFilterTab() {
  await loadFilterState();
  buildFilterControls();
  updateFilterHotkeyText();

  document.getElementById('filterOn')?.addEventListener('change', (e) => {
    filterState.on = e.target.checked;
    queueFilterSave();
  });

  const flipH = document.getElementById('filterFlipH');
  const flipV = document.getElementById('filterFlipV');
  flipH?.addEventListener('change', () => {
    getScopeValues().flipH = flipH.checked;
    updateFilterPreview();
    queueFilterSave();
  });
  flipV?.addEventListener('change', () => {
    getScopeValues().flipV = flipV.checked;
    updateFilterPreview();
    queueFilterSave();
  });

  document.getElementById('filterScope')?.addEventListener('change', (e) => {
    filterState.scope = e.target.value;
    refreshFilterUi();
  });

  const addRow = document.getElementById('filterAddSiteRow');
  const addInput = document.getElementById('filterAddSiteInput');
  document.getElementById('filterAddSiteBtn')?.addEventListener('click', () => {
    const show = addRow.style.display === 'none';
    addRow.style.display = show ? 'flex' : 'none';
    if (show) addInput.focus();
  });
  document.getElementById('filterAddSiteCurrent')?.addEventListener('click', async () => {
    if (!pageHost) {
      const state = await sendToActiveTab({ action: 'getState' });
      pageHost = (state && state.host) || '';
    }
    if (pageHost) addInput.value = normalizeFilterHost(pageHost);
    else {
      const hint = document.getElementById('filterScopeHint');
      if (hint) hint.textContent = tr('filters.err_no_site');
    }
  });
  const addSite = () => {
    const host = normalizeFilterHost(addInput.value);
    if (!host) return;
    if (!filterState.sites[host]) filterState.sites[host] = { ...FILTER_DEFAULTS };
    filterState.scope = host;
    addInput.value = '';
    addRow.style.display = 'none';
    refreshFilterUi();
    queueFilterSave();
  };
  document.getElementById('filterAddSiteOk')?.addEventListener('click', addSite);
  addInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') addSite(); });

  document.getElementById('filterDeleteSiteBtn')?.addEventListener('click', () => {
    const host = filterState.scope;
    if (host === FILTER_SCOPE_GLOBAL) return;
    showCustomConfirm(tr('filters.site_delete_confirm', host), () => {
      delete filterState.sites[host];
      filterState.scope = FILTER_SCOPE_GLOBAL;
      refreshFilterUi();
      queueFilterSave();
    });
  });

  document.getElementById('filterResetAllBtn')?.addEventListener('click', () => {
    showCustomConfirm(tr('filters.reset_all_confirm', scopeLabel()), () => {
      setScopeValues({ ...FILTER_DEFAULTS });
      refreshFilterUi();
      queueFilterSave();
    });
  });

  document.getElementById('filterSaveTemplateBtn')?.addEventListener('click', saveCurrentAsTemplate);

  // Перетаскивание в пустое место сетки ставит шаблон в конец
  const grid = document.getElementById('filterTemplates');
  grid?.addEventListener('dragover', (e) => { if (filterDragId) e.preventDefault(); });
  grid?.addEventListener('drop', (e) => {
    if (!filterDragId) return;
    e.preventDefault();
    moveTemplate(filterDragId, null);
  });

  refreshFilterUi();
  renderFilterTemplates();
}

// ===== Резервная копия всех настроек =====
const BACKUP_APP = 'Overclock';
const BACKUP_EXTRA_KEYS = [
  'siteSpeeds', 'siteVolumes', 'siteBaseVolumes', 'customFontsMeta',
  'filterOn', 'filterValues', 'filterSiteValues', 'filterTemplates',
  'langCode', 'langHidden'
];
const MAX_BACKUP_FONT_CHARS = 3.5 * 1024 * 1024;

function isBackupKeyAllowed(key) {
  if (Object.prototype.hasOwnProperty.call(defaultSettings, key)) return true;
  if (BACKUP_EXTRA_KEYS.includes(key)) return true;
  return key.startsWith(FONT_KEY_PREFIX) && key.length <= FONT_KEY_PREFIX.length + 64;
}

function showBackupHint(text, isError) {
  const hint = document.getElementById('backupHint');
  if (!hint) return;
  hint.textContent = text;
  hint.classList.toggle('error', !!isError);
}

async function buildBackup() {
  const all = await chrome.storage.local.get(null);
  const data = {};
  for (const key of Object.keys(all)) {
    if (isBackupKeyAllowed(key)) data[key] = all[key];
  }
  return {
    app: BACKUP_APP,
    format: 1,
    version: chrome.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
    data
  };
}

function sameType(sample, value) {
  if (Array.isArray(sample)) return Array.isArray(value);
  if (sample !== null && typeof sample === 'object') return !!value && typeof value === 'object' && !Array.isArray(value);
  return typeof value === typeof sample;
}

// Файл — чужие данные: берём только известные ключи и проверяем тип и вид каждого значения
function sanitizeBackupData(raw) {
  const data = {};
  let skipped = 0;
  const fonts = {};

  for (const key of Object.keys(raw)) {
    const value = raw[key];
    if (!isBackupKeyAllowed(key)) { skipped++; continue; }

    if (key.startsWith(FONT_KEY_PREFIX)) {
      if (typeof value === 'string' && value.length <= MAX_BACKUP_FONT_CHARS && /^[a-z0-9+/=]*$/i.test(value)) fonts[key] = value;
      else skipped++;
      continue;
    }

    if (key === 'langCode') {
      // Язык: «auto» или код файла из папки lang
      if (typeof value === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(value)) data.langCode = value;
      else skipped++;
    } else if (key === 'langHidden') {
      if (Array.isArray(value)) {
        data.langHidden = value.filter(c => typeof c === 'string' && /^[A-Za-z0-9-]{1,40}$/.test(c)).slice(0, 500);
      } else skipped++;
    } else if (key === 'filterOn') {
      data.filterOn = value === true;
    } else if (key === 'filterValues') {
      data.filterValues = normalizeFilterValues(value);
    } else if (key === 'filterSiteValues') {
      data.filterSiteValues = sanitizeSiteValues(value);
    } else if (key === 'filterTemplates') {
      data.filterTemplates = sanitizeTemplates(value);
    } else if (key === 'siteBaseVolumes') {
      // Уровень громкости сайта: число от 0 до 1
      if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length <= 5000) {
        const levels = {};
        for (const host of Object.keys(value)) {
          const level = value[host];
          if (typeof level === 'number' && isFinite(level) && level >= 0 && level <= 1) levels[host] = level;
        }
        data[key] = levels;
      } else skipped++;
    } else if (key === 'siteSpeeds' || key === 'siteVolumes') {
      if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length <= 5000) data[key] = value;
      else skipped++;
    } else if (key === 'customFontsMeta') {
      if (Array.isArray(value)) {
        data.customFontsMeta = value
          .filter(f => f && typeof f.id === 'string' && /^[\w-]{1,64}$/.test(f.id) && typeof f.name === 'string')
          .map(f => ({ ...f, id: f.id, name: f.name.slice(0, 100) }));
      } else skipped++;
    } else if (sameType(defaultSettings[key], value)) {
      data[key] = value;
    } else {
      skipped++;
    }
  }

  // Шрифты без файла в копии (или файлы без записи в списке) не нужны
  if (data.customFontsMeta) {
    data.customFontsMeta = data.customFontsMeta.filter(f => fonts[FONT_KEY_PREFIX + f.id] !== undefined);
    for (const f of data.customFontsMeta) data[FONT_KEY_PREFIX + f.id] = fonts[FONT_KEY_PREFIX + f.id];
  }
  return { data, skipped };
}

function parseBackupText(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    return { error: tr('backup.err_not_json') };
  }
  if (!obj || typeof obj !== 'object' || obj.app !== BACKUP_APP || !obj.data || typeof obj.data !== 'object' || Array.isArray(obj.data)) {
    return { error: tr('backup.err_not_overclock') };
  }
  const clean = sanitizeBackupData(obj.data);
  if (Object.keys(clean.data).length === 0) return { error: tr('backup.err_empty') };
  return { ...clean, version: typeof obj.version === 'string' ? obj.version.slice(0, 20) : '', exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt.slice(0, 10) : '' };
}

function importBackupFromText(text) {
  const parsed = parseBackupText(text);
  if (parsed.error) {
    showBackupHint(parsed.error, true);
    return;
  }
  const info = [parsed.version && tr('backup.version', parsed.version), parsed.exportedAt].filter(Boolean).join(', ');
  showCustomConfirm(
    info ? tr('backup.confirm_replace_info', info) : tr('backup.confirm_replace'),
    async () => {
      try {
        const data = { ...parsed.data, undoDelayMigrated: true };
        // Сначала записываем новое: если не хватит места, старые настройки останутся целыми
        await chrome.storage.local.set(data);
        const all = await chrome.storage.local.get(null);
        // Язык и скрытые языки остаются, если в старой копии их не было
        const keep = ['langCode', 'langHidden'];
        const stale = Object.keys(all).filter(k => !k.startsWith('resume:') && !keep.includes(k) && !(k in data));
        if (stale.length) await chrome.storage.local.remove(stale);
        location.reload();
      } catch (e) {
        showBackupHint(tr('backup.err_storage'), true);
      }
    }
  );
}

function downloadTextFile(filename, text) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function initBackup() {
  if (!hasStorage()) return;

  document.getElementById('exportSettingsBtn')?.addEventListener('click', async () => {
    try {
      const backup = await buildBackup();
      const day = new Date().toISOString().slice(0, 10);
      downloadTextFile(`overclock-settings-${day}.json`, JSON.stringify(backup, null, 2));
      showBackupHint(tr('backup.saved_file'), false);
    } catch (e) {
      showBackupHint(tr('backup.err_create'), true);
    }
  });

  document.getElementById('copySettingsBtn')?.addEventListener('click', async () => {
    try {
      const text = JSON.stringify(await buildBackup());
      await navigator.clipboard.writeText(text);
      showBackupHint(tr('backup.copied'), false);
    } catch (e) {
      showBackupHint(tr('backup.err_copy'), true);
    }
  });

  const fileInput = document.getElementById('importFileInput');
  document.getElementById('importFileBtn')?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    if (file.size > 30 * 1024 * 1024) {
      showBackupHint(tr('backup.err_too_big'), true);
      return;
    }
    try {
      importBackupFromText(await file.text());
    } catch (e) {
      showBackupHint(tr('backup.err_read'), true);
    }
  });

  const pasteBox = document.getElementById('importPasteBox');
  document.getElementById('importPasteBtn')?.addEventListener('click', () => {
    if (pasteBox) pasteBox.style.display = pasteBox.style.display === 'none' ? 'block' : 'none';
  });
  document.getElementById('importPasteApplyBtn')?.addEventListener('click', () => {
    const text = document.getElementById('importPasteText')?.value.trim();
    if (!text) {
      showBackupHint(tr('backup.paste_first'), true);
      return;
    }
    importBackupFromText(text);
  });
}
