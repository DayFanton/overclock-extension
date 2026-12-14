(async function init() {
  function isExtensionValid() {
    try {
      return typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;
    } catch (e) {
      return false;
    }
  }

  let currentHost = window.location.hostname;
  try {
    if (!currentHost && window.parent) {
      currentHost = new URL(document.referrer).hostname;
    }
  } catch (e) {
    currentHost = currentHost || 'unknown';
  }

  function getStorageData(keys) {
    return new Promise((resolve) => {
      if (!isExtensionValid()) return resolve({});
      try {
        if (!chrome.storage?.local) return resolve({});
        chrome.storage.local.get(keys, (result) => {
          if (!isExtensionValid() || chrome.runtime?.lastError) return resolve({});
          resolve(result || {});
        });
      } catch (e) {
        resolve({});
      }
    });
  }

  function setStorageData(data) {
    if (!isExtensionValid()) return;
    try {
      if (!chrome.storage?.local) return;
      chrome.storage.local.set(data, () => {
        if (!isExtensionValid() || chrome.runtime?.lastError) { /* ignore */ }
      });
    } catch (e) {
      /* ignore */
    }
  }

  function removeStorageKeys(keys) {
    if (!isExtensionValid() || !keys || keys.length === 0) return;
    try {
      if (!chrome.storage?.local) return;
      chrome.storage.local.remove(keys, () => {
        if (!isExtensionValid() || chrome.runtime?.lastError) { /* ignore */ }
      });
    } catch (e) {
      /* ignore */
    }
  }

  // Пределы скорости больше не настраиваются пользователем
  const MIN_SPEED = 0.1;
  const MAX_SPEED = 16.0;
  // Максимальное усиление громкости (3.0 = 300%)
  const MAX_VOLUME_BOOST = 3.0;

  // Встроенные шрифты. Список должен совпадать со списком в popup.js
  const BUILTIN_FONTS = {
    system: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
    arial: "Arial, Helvetica, sans-serif",
    verdana: "Verdana, Geneva, sans-serif",
    tahoma: "Tahoma, Geneva, sans-serif",
    trebuchet: "'Trebuchet MS', Helvetica, sans-serif",
    georgia: "Georgia, 'Times New Roman', serif",
    times: "'Times New Roman', Times, serif",
    mono: "Consolas, Monaco, 'Courier New', monospace",
    courier: "'Courier New', Courier, monospace"
  };

  // Фильтры видео. Пределы максимально широкие. У grayscale, invert и sepia браузер выше 100% не идёт
  const FILTER_LIMITS = {
    blur: { min: 0, max: 200, def: 0 },          // px
    brightness: { min: 0, max: 500, def: 100 },  // %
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

  const defaultSettings = {
    showIndicatorOnLoad: false,
    speedStep: 0.1,
    resetSpeed: 1.0,
    rewindBackSec: 10,
    rewindForwardSec: 10,
    undoRewindCombo: { ctrl: true, shift: false, alt: false, code: 'KeyZ' },
    undoRewindDelaySec: 5,
    undoDelayMigrated: false,
    resumeEnabled: true,
    resumePromptSec: 10,
    codeReverse: 'KeyR',
    codeLoop: 'KeyG',
    directInputCombo: { ctrl: true, shift: true, alt: false, code: '' },
    codeRewindBack: 'KeyJ',
    codeRewindForward: 'KeyL',
    codeFrameBack: 'Comma',
    codeFrameForward: 'Period',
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
    blacklist: [],
    filterOn: false,
    filterValues: { ...FILTER_DEFAULTS },
    filterSiteValues: {},
    filterToggleCombo: { ctrl: false, shift: true, alt: false, code: 'KeyF' },
    volumeWheelCombo: { ctrl: false, shift: false, alt: false, code: 'Mouse2' },
    volumeWheelUp: 'WheelUp',
    volumeWheelDown: 'WheelDown',
    volumeKeysCombo: { ctrl: false, shift: true, alt: false, code: '' },
    volumeKeysUp: 'ArrowUp',
    volumeKeysDown: 'ArrowDown',
    volumeWheelStep: 5,
    siteSpeeds: {},
    siteVolumes: {},
    siteBaseVolumes: {},
    // Язык интерфейса: тексты и направление письма кладёт в хранилище окно расширения (i18n.js) или фоновый скрипт
    langStrings: {},
    langDir: 'ltr'
  };

  let settings = await getStorageData(defaultSettings);
  settings = { ...defaultSettings, ...settings };

  // Текст на языке интерфейса. Параметры в тексте: %s по порядку или %1$s по номеру
  function tr(key, ...args) {
    const strings = settings.langStrings;
    const text = strings && typeof strings[key] === 'string' ? strings[key] : key;
    if (!args.length) return text;
    let next = 0;
    return text.replace(/%(?:(\d+)\$)?s/g, (m, n) => {
      const value = args[n ? Number(n) - 1 : next++];
      return value === undefined || value === null ? '' : String(value);
    });
  }

  // Для языков с письмом справа налево плашки на странице тоже зеркалятся (положение на экране не меняется)
  const overlayDir = () => (settings.langDir === 'rtl' ? 'rtl' : 'ltr');

  // Раньше окно отмены по умолчанию было 2 сек, и popup записывал его в хранилище вместе с остальными
  // настройками. Один раз переводим старое значение на новое (5 сек), дальше выбор пользователя не трогаем
  if (!settings.undoDelayMigrated) {
    const patch = { undoDelayMigrated: true };
    if (parseFloat(settings.undoRewindDelaySec) === 2) patch.undoRewindDelaySec = defaultSettings.undoRewindDelaySec;
    settings = { ...settings, ...patch };
    setStorageData(patch);
  }

  function getSavedSpeed() {
    const hostEntry = settings.siteSpeeds?.[currentHost];
    if (typeof hostEntry === 'number') {
      return hostEntry;
    }
    if (typeof hostEntry === 'object' && hostEntry !== null) {
      return hostEntry.video !== undefined ? hostEntry.video : (hostEntry.audio !== undefined ? hostEntry.audio : 1.0);
    }
    return 1.0;
  }

  function saveSpeed(speed) {
    const siteSpeeds = settings.siteSpeeds || {};
    siteSpeeds[currentHost] = speed;
    settings.siteSpeeds = siteSpeeds;

    getStorageData({ siteSpeeds: {} }).then((data) => {
      const speeds = data.siteSpeeds || {};
      speeds[currentHost] = speed;
      setStorageData({ siteSpeeds: speeds });
    });
  }

  // До какой скорости сбрасывает Ctrl + ЛКМ (настраивается в popup)
  function getResetSpeed() {
    const value = parseFloat(settings.resetSpeed);
    return isFinite(value) && value > 0 ? value : 1.0;
  }

  // Скорость, которую выбрал пользователь. Во время реверса сам элемент идёт с другой скоростью
  // (идёт запись вперёд), поэтому читать playbackRate в этот момент нельзя
  function getUserSpeed(media) {
    if (reverseSession && !reverseSession.stopped && reverseSession.media === media) {
      return reverseSession.userSpeed();
    }
    return media.playbackRate;
  }

  // Усиление громкости хранится отдельно для каждого сайта: 1.0 = 100%, 3.0 = 300%
  function getSavedVolumeBoost() {
    const value = parseFloat(settings.siteVolumes?.[currentHost]);
    if (!isFinite(value)) return 1.0;
    return Math.min(MAX_VOLUME_BOOST, Math.max(1.0, value));
  }

  let volumeSaveTimer = null;
  let volumeSavePending = false;

  function saveVolumeBoost(boost) {
    const siteVolumes = { ...(settings.siteVolumes || {}) };
    if (boost > 1) siteVolumes[currentHost] = boost;
    else delete siteVolumes[currentHost];
    settings.siteVolumes = siteVolumes;

    // Ползунок шлёт много значений подряд, поэтому в хранилище пишем только последнее
    volumeSavePending = true;
    clearTimeout(volumeSaveTimer);
    volumeSaveTimer = setTimeout(async () => {
      volumeSavePending = false;
      // Несколько фреймов страницы (с разными сайтами) могут записывать один и тот же объект одновременно
      // и затереть друг друга. Поэтому проверяем, что наше значение осталось, и при необходимости повторяем
      for (let attempt = 0; attempt < 4; attempt++) {
        const data = await getStorageData({ siteVolumes: {} });
        const volumes = data.siteVolumes || {};
        if (boost > 1) volumes[currentHost] = boost;
        else delete volumes[currentHost];
        setStorageData({ siteVolumes: volumes });

        await sleep(80 + Math.random() * 160);
        const check = await getStorageData({ siteVolumes: {} });
        const stored = (check.siteVolumes || {})[currentHost];
        if (boost > 1 ? stored === boost : stored === undefined) return;
      }
    }, 300);
  }

  // ===== Уровень громкости для каждого сайта (0..1) =====
  // При загрузке страницы плеер возвращает свою громкость и затирает ту, что выставили колесом. Поэтому уровень,
  // выбранный через расширение, запоминаем по сайту и возвращаем после каждой попытки плеера его сменить.
  // Если громкость поменял сам человек в плеере (ползунок, стрелки), принимаем её как новую и тоже запоминаем,
  // так что расширение и плеер остаются на одном значении. Пока громкость на сайте не выбирали, плеер не трогаем
  const VOLUME_ADOPT_WINDOW_MS = 400;  // сколько после действия человека смена громкости считается его
  const VOLUME_SETTLE_MS = 700;        // после загрузки или старта видео смену громкости считаем делом плеера
  let lastUserInputAt = 0;
  const volumeGuard = new WeakMap();   // media -> { settleUntil, hits, windowStart, pausedUntil }
  let levelSaveGen = 0;
  let levelSaveTimer = null;
  let levelSavePending = false;

  // Отличаем действия человека от скриптов страницы: настоящие события (isTrusted) бывают только от пользователя
  const noteUserInput = (e) => {
    if (!e.isTrusted) return;
    if (e.type === 'pointermove' && e.buttons === 0) return;
    lastUserInputAt = performance.now();
  };
  ['pointerdown', 'pointerup', 'pointermove', 'keydown', 'keyup', 'wheel', 'touchstart', 'touchend', 'input', 'change']
    .forEach((evt) => window.addEventListener(evt, noteUserInput, { capture: true, passive: true }));

  function getSavedBaseVolume() {
    const raw = settings.siteBaseVolumes?.[currentHost];
    const value = typeof raw === 'number' ? raw : parseFloat(raw);
    if (!isFinite(value)) return null;
    return Math.min(1, Math.max(0, value));
  }

  async function persistBaseVolume(level, gen) {
    // Несколько фреймов страницы могут записывать один и тот же объект одновременно и затереть друг друга.
    // Поэтому проверяем, что наше значение осталось, и при необходимости повторяем
    for (let attempt = 0; attempt < 4; attempt++) {
      if (gen !== levelSaveGen) return;
      const data = await getStorageData({ siteBaseVolumes: {} });
      if (gen !== levelSaveGen) return;
      const levels = data.siteBaseVolumes || {};
      levels[currentHost] = level;
      setStorageData({ siteBaseVolumes: levels });

      await sleep(80 + Math.random() * 160);
      if (gen !== levelSaveGen) return;
      const check = await getStorageData({ siteBaseVolumes: {} });
      if ((check.siteBaseVolumes || {})[currentHost] === level) return;
    }
  }

  function saveBaseVolume(rawLevel) {
    const level = Math.round(Math.min(1, Math.max(0, rawLevel)) * 1000) / 1000;
    settings.siteBaseVolumes = { ...(settings.siteBaseVolumes || {}), [currentHost]: level };

    // Колесо шлёт много значений подряд, поэтому в хранилище пишем только последнее
    const gen = ++levelSaveGen;
    levelSavePending = true;
    clearTimeout(levelSaveTimer);
    levelSaveTimer = setTimeout(() => {
      levelSavePending = false;
      persistBaseVolume(level, gen);
    }, 300);
  }

  function getVolumeGuard(media) {
    let guard = volumeGuard.get(media);
    if (!guard) {
      guard = { settleUntil: 0, hits: 0, windowStart: 0, pausedUntil: 0 };
      volumeGuard.set(media, guard);
    }
    return guard;
  }

  function markVolumeSettling(media) {
    getVolumeGuard(media).settleUntil = performance.now() + VOLUME_SETTLE_MS;
  }

  // Возвращает на элементе уровень громкости, выбранный через расширение
  function enforceSavedVolume(media) {
    if (!media || isFeatureDisabled('volume')) return;
    const saved = getSavedBaseVolume();
    if (saved === null) return;
    if (Math.abs(media.volume - saved) <= 0.004) return;

    const guard = getVolumeGuard(media);
    const now = performance.now();
    if (now < guard.pausedUntil) return;
    // Если страница снова и снова возвращает свою громкость, не воюем с ней бесконечно
    if (now - guard.windowStart > 1000) {
      guard.windowStart = now;
      guard.hits = 0;
    }
    if (++guard.hits > 8) {
      guard.pausedUntil = now + 3000;
      return;
    }
    try { media.volume = saved; } catch (e) { /* ignore */ }
  }

  function enforceSavedVolumeToAll() {
    getAllMediaDeep(document).forEach(enforceSavedVolume);
  }

  function onMediaVolumeChange(media) {
    if (isFeatureDisabled('volume')) return;
    const saved = getSavedBaseVolume();
    if (saved === null) return;
    if (Math.abs(media.volume - saved) <= 0.004) return;

    const now = performance.now();
    const byUser = now - lastUserInputAt <= VOLUME_ADOPT_WINDOW_MS && now >= getVolumeGuard(media).settleUntil;
    if (byUser) {
      // Человек сам поменял громкость в плеере: это теперь выбранный уровень
      saveBaseVolume(media.volume);
      enforceSavedVolumeToAll();
    } else {
      // Громкость сменил плеер или скрипт страницы: возвращаем выбранную
      enforceSavedVolume(media);
    }
  }

  let isInternalSettingRate = false;

  function forceSetSpeed(media, speed) {
    try {
      isInternalSettingRate = true;
      media.playbackRate = speed;
    } catch (e) {
      /* ignore */
    } finally {
      isInternalSettingRate = false;
    }
  }

  function isFeatureDisabled(featureName) {
    if (!settings.blacklist || !Array.isArray(settings.blacklist)) return false;
    const item = settings.blacklist.find(entry => {
      if (typeof entry === 'string') return currentHost.includes(entry);
      return entry && entry.domain && currentHost.includes(entry.domain);
    });
    if (!item) return false;
    if (typeof item === 'string') return true;
    if (item.enabledFeatures) {
      const f = item.enabledFeatures;
      if ((featureName === 'resume' || featureName === 'filters' || featureName === 'loop') && f[featureName] === undefined) {
        // Старые записи без этого пункта: если на сайте отключено всё, возврат к месту остановки и фильтры тоже отключены
        return ['speed', 'rewind', 'digits', 'timecode', 'reverse'].every(k => f[k] === false);
      }
      return f[featureName] === false;
    }
    return false;
  }

  function getRewindSecs() {
    return {
      backSec: parseInt(settings.rewindBackSec, 10) || 10,
      fwdSec: parseInt(settings.rewindForwardSec, 10) || 10
    };
  }

  function getMediaDuration(media) {
    if (!media) return 0;
    if (isFinite(media.duration) && media.duration > 0) return media.duration;
    if (media.seekable && media.seekable.length > 0) {
      const end = media.seekable.end(media.seekable.length - 1);
      if (isFinite(end) && end > 0) return end;
    }
    return 0;
  }

  let indicatorTimeout = null;
  let rewindOverlayTimeout = null; // Отдельный таймер для плашки перемотки
  let isDirectInputActive = false;
  let speedInputBuffer = "";
  let speedInputTimer = null;

  let rewindAccumulator = 0;
  let rewindTimeout = null;

  // Отмена перемотки: позиция, с которой началась серия перемоток
  let undoState = null; // { media, time, src }
  let undoTimer = null;

  // Реверс: активная сессия и текст постоянной плашки, пока реверс включён
  let reverseSession = null;
  let reverseBadgeText = '';

  let isTimecodeInputActive = false;
  let timecodeBuffer = "";
  let timecodeTimer = null;

  let lastMouseX = 0;
  let lastMouseY = 0;

  // Защита от случайных срабатываний, пока человек печатает в текстовом поле (чат, комментарий, поиск).
  // Раньше хватало, чтобы курсор лежал над видео или голосовым сообщением, и обычные буквы
  // (J, L, R, G, «о», «д», «к», «п», цифры, запятая, точка) уходили в плеер вместо поля.
  // Теперь простая клавиша (без Ctrl / Alt / Cmd) в текстовом поле управляет плеером, только если сразу всё:
  //   1) курсор над плеером;
  //   2) человек сам обратился к плееру: двигал мышь или кликал в последние HOVER_INTENT_MS,
  //      либо в последние HOVER_INTENT_MS уже сработала горячая клавиша (серия нажатий подряд);
  //   3) в последние TYPING_GUARD_MS в поле ничего не печатали.
  // Сочетания с Ctrl / Alt / Cmd работают как раньше: это не набор текста.
  // Строже или мягче настраивается только этими двумя числами.
  const TYPING_GUARD_MS = 3000;
  const HOVER_INTENT_MS = 6000;
  let lastTypingAt = -Infinity;          // последний ввод символа в текстовое поле
  let lastPointerActivityAt = -Infinity; // последнее заметное движение или клик мыши
  let lastHotkeyAt = -Infinity;          // последний раз, когда расширение забрало клавишу

  window.addEventListener('mousemove', (e) => {
    // Дрожание руки или случайное касание тачпада во время печати за движение не считаем
    if (e.isTrusted && Math.abs(e.clientX - lastMouseX) + Math.abs(e.clientY - lastMouseY) >= 4) {
      lastPointerActivityAt = performance.now();
    }
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
  }, { passive: true, capture: true });

  window.addEventListener('mousedown', (e) => {
    if (e.isTrusted) lastPointerActivityAt = performance.now();
  }, { passive: true, capture: true });

  // Человек печатает: настоящий ввод символа (не скрипт страницы). beforeinput ловит и редакторы,
  // которые сами обрабатывают текст, compositionupdate нужен для ввода через IME
  ['beforeinput', 'input', 'compositionupdate'].forEach((evt) => {
    window.addEventListener(evt, (e) => {
      if (!e.isTrusted) return;
      const target = typeof e.composedPath === 'function' ? e.composedPath()[0] : e.target;
      if (isTextEditingElement(target)) lastTypingAt = performance.now();
    }, { passive: true, capture: true });
  });

  function getAllMediaDeep(root = document) {
    let list = [];
    try {
      const elements = root.querySelectorAll('video, audio');
      list.push(...Array.from(elements));

      const allNodes = root.querySelectorAll('*');
      for (const node of allNodes) {
        if (node.shadowRoot) {
          list.push(...getAllMediaDeep(node.shadowRoot));
        }
      }
    } catch (e) {}
    return list;
  }

  function getElementUnderCursorDeep(x, y) {
    let el = document.elementFromPoint(x, y);
    while (el && el.shadowRoot) {
      const nested = el.shadowRoot.elementFromPoint(x, y);
      if (!nested || nested === el) break;
      el = nested;
    }
    return el;
  }

  function isVisible(el) {
    if (!el) return false;
    if (el.tagName === 'AUDIO') return true;
    return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
  }

  function isHoveringMediaOrPlayer() {
    if (lastMouseX <= 0 && lastMouseY <= 0) return false;
    const el = getElementUnderCursorDeep(lastMouseX, lastMouseY);
    if (!el) return false;

    if (el.id === 'custom-reverse-canvas') return true;
    if (el.closest('video, audio')) return true;
    if (el.closest([
      '.html5-video-player',
      '.round-video-player',
      '.audio-player',
      '.voice-message',
      '.Voice',
      '.VoiceMessage',
      '.bubble-voice',
      '.audio-track',
      '.waveform',
      '[class*="Voice"]',
      '[class*="waveform"]',
      '.is-voice'
    ].join(','))) return true;

    return false;
  }

  function getActiveMedia() {
    // Пока идёт реверс, активным остаётся то видео, которое проигрывается назад
    if (reverseSession && !reverseSession.stopped && reverseSession.media.isConnected) {
      return reverseSession.media;
    }

    const allMedia = getAllMediaDeep(document);
    if (allMedia.length === 0) return null;

    if (lastMouseX > 0 || lastMouseY > 0) {
      const elUnderCursor = getElementUnderCursorDeep(lastMouseX, lastMouseY);
      if (elUnderCursor) {
        const directMedia = elUnderCursor.closest('video, audio') || elUnderCursor.querySelector('video, audio');
        if (directMedia && isVisible(directMedia)) return directMedia;

        const playerContainer = elUnderCursor.closest([
          '.html5-video-player',
          '.round-video-player',
          '.audio-player',
          '.voice-message',
          '.Voice',
          '.VoiceMessage',
          '.bubble-voice',
          '.audio-track',
          '.waveform',
          '[class*="Voice"]',
          '[class*="waveform"]'
        ].join(','));

        if (playerContainer) {
          const m = playerContainer.querySelector('video, audio');
          if (m && isVisible(m)) return m;
        }
      }
    }

    const playingVisible = allMedia.filter(m => !m.paused && m.readyState > 0 && isVisible(m));
    if (playingVisible.length > 0) return playingVisible[0];

    const playing = allMedia.filter(m => !m.paused && m.readyState > 0);
    if (playing.length > 0) return playing[0];

    const visibleList = allMedia.filter(m => isVisible(m));
    if (visibleList.length > 0) return visibleList[0];

    return allMedia[0];
  }

  // ===== Усиление громкости (Web Audio API) =====
  // Штатная громкость <video> ограничена 100%, поэтому звук пропускаем через GainNode.
  // DynamicsCompressor сам добавляет компенсирующее усиление (makeup gain). Считаем его по формуле
  // из спецификации Web Audio и вычитаем из GainNode, чтобы 250% на ползунке давало ровно ×2.5.
  const LIMITER_THRESHOLD_DB = -2;
  const LIMITER_RATIO = 20;
  const LIMITER_MAKEUP = Math.pow(
    1 / Math.pow(10, (LIMITER_THRESHOLD_DB + (0 - LIMITER_THRESHOLD_DB) / LIMITER_RATIO) / 20),
    0.6
  );

  let audioCtx = null;
  const audioGraphs = new WeakMap(); // media -> { source, gain, limiter }
  const unsupportedMedia = new WeakSet(); // элементы, которые не удалось подключить

  function getAudioContext() {
    if (audioCtx && audioCtx.state !== 'closed') return audioCtx;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    try {
      audioCtx = new AudioContextClass();
      // Браузер запускает контекст только после действия пользователя на странице.
      // Пока контекст не запущен, видео мы не трогаем, поэтому звук не пропадает.
      audioCtx.onstatechange = () => {
        if (audioCtx && audioCtx.state === 'running') applyVolumeBoostToAll();
      };
    } catch (e) {
      audioCtx = null;
    }
    return audioCtx;
  }

  function resumeAudioContext() {
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
  }

  ['pointerdown', 'keydown', 'touchend', 'click'].forEach((evt) => {
    window.addEventListener(evt, resumeAudioContext, { capture: true, passive: true });
  });

  // true — усилить можно, false — нельзя, null — пока неизвестно (источник ещё не загружен)
  function getBoostSupport(media) {
    try {
      // Видео с защитой (DRM/EME) после подключения к Web Audio теряет звук
      if (media.mediaKeys) return false;
      if (media.srcObject) return true;
      const src = media.currentSrc;
      if (!src) return null;
      if (/^(blob|data):/i.test(src)) return true;
      // Чужой источник без CORS Web Audio превращает в тишину
      if (media.crossOrigin !== null) return true;
      const url = new URL(src, location.href);
      if (url.protocol === 'file:') return false;
      return url.origin === (window.origin || location.origin);
    } catch (e) {
      return false;
    }
  }

  function createAudioGraph(media, ctx) {
    let source;
    try {
      source = ctx.createMediaElementSource(media);
    } catch (e) {
      // Страница уже подключила этот элемент к своему AudioContext
      unsupportedMedia.add(media);
      return null;
    }

    try {
      const gain = ctx.createGain();
      // Лимитер не даёт звуку хрипеть, когда усиленный сигнал выходит за 0 дБ
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = LIMITER_THRESHOLD_DB;
      limiter.knee.value = 0;
      limiter.ratio.value = 1;
      limiter.attack.value = 0.003;
      limiter.release.value = 0.15;

      source.connect(gain);
      gain.connect(limiter);
      limiter.connect(ctx.destination);

      const graph = { source, gain, limiter };
      audioGraphs.set(media, graph);
      return graph;
    } catch (e) {
      try { source.connect(ctx.destination); } catch (err) { /* ignore */ }
      unsupportedMedia.add(media);
      return null;
    }
  }

  function setGraphBoost(graph, boost) {
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    const gainParam = graph.gain.gain;
    // На 100% лимитер выключен (ratio 1): звук проходит без изменений
    const limiting = boost > 1;
    gainParam.cancelScheduledValues(now);
    gainParam.setValueAtTime(gainParam.value, now);
    gainParam.linearRampToValueAtTime(limiting ? boost / LIMITER_MAKEUP : boost, now + 0.05);
    graph.limiter.ratio.setValueAtTime(limiting ? LIMITER_RATIO : 1, now);
  }

  function applyVolumeBoost(media) {
    if (!media) return;
    const boost = isFeatureDisabled('volume') ? 1.0 : getSavedVolumeBoost();
    let graph = audioGraphs.get(media);

    if (!graph) {
      // Пока усиления нет, к видео вообще не прикасаемся
      if (boost <= 1 || unsupportedMedia.has(media)) return;

      // null — источник ещё не загружен (повторим по событию), false — усилить нельзя
      if (getBoostSupport(media) !== true) return;

      const ctx = getAudioContext();
      if (!ctx) return;
      if (ctx.state !== 'running') {
        ctx.resume().catch(() => {}); // дальше сработает onstatechange
        return;
      }

      graph = createAudioGraph(media, ctx);
      if (!graph) return;
    }

    setGraphBoost(graph, boost);
  }

  function applyVolumeBoostToAll() {
    getAllMediaDeep(document).forEach(applyVolumeBoost);
  }

  // 'ok' | 'pending' (ждём действия на странице) | 'unsupported' | 'disabled'
  function getVolumeStatus(media) {
    if (isFeatureDisabled('volume')) return 'disabled';
    if (!media) return 'ok';
    if (unsupportedMedia.has(media) || getBoostSupport(media) === false) return 'unsupported';
    if (getSavedVolumeBoost() > 1 && !audioGraphs.has(media)) return 'pending';
    return 'ok';
  }

  function setVolumeBoost(rawBoost, media) {
    if (isFeatureDisabled('volume')) return;
    const parsed = parseFloat(rawBoost);
    if (!isFinite(parsed)) return;

    const boost = Math.round(Math.min(MAX_VOLUME_BOOST, Math.max(1, parsed)) * 100) / 100;
    saveVolumeBoost(boost);
    applyVolumeBoostToAll();

    const percent = `${Math.round(boost * 100)}%`;
    const status = boost > 1 ? getVolumeStatus(media) : 'ok';
    if (status === 'unsupported') {
      showIndicator(tr('indicator.boost_unavailable'));
    } else if (status === 'pending') {
      showIndicator(tr('indicator.volume_click', percent));
    } else {
      showIndicator(tr('indicator.volume', percent));
    }
  }

  // ===== Шрифт плашек =====
  const loadedCustomFonts = new Map(); // id -> FontFace | 'loading' | 'failed'

  function customFontFamilyName(id) {
    return 'OverclockFont_' + String(id).replace(/[^a-zA-Z0-9_-]/g, '');
  }

  function base64ToArrayBuffer(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  }

  // Свой шрифт подключаем через FontFace API из бинарных данных: так его не блокирует CSP сайта
  async function loadCustomFont(id) {
    if (!id || loadedCustomFonts.has(id)) return;
    loadedCustomFonts.set(id, 'loading');
    try {
      const key = `customFont_${id}`;
      const data = await getStorageData({ [key]: '' });
      if (!data[key]) throw new Error('font not found');
      // weight 100-900 — чтобы браузер не делал "жирную" копию поверх файла шрифта
      const face = new FontFace(customFontFamilyName(id), base64ToArrayBuffer(data[key]), { weight: '100 900' });
      await face.load();
      document.fonts.add(face);
      loadedCustomFonts.set(id, face);
    } catch (e) {
      loadedCustomFonts.set(id, 'failed');
    }
  }

  function unloadCustomFont(id) {
    const face = loadedCustomFonts.get(id);
    if (face && typeof face === 'object') {
      try { document.fonts.delete(face); } catch (e) { /* ignore */ }
    }
    loadedCustomFonts.delete(id);
  }

  function preloadOverlayFont() {
    const id = typeof settings.fontFamily === 'string' ? settings.fontFamily : '';
    if (id.startsWith('custom:')) loadCustomFont(id.slice(7));
  }

  // defaultStack — шрифт плашки "по умолчанию" (у каждой плашки он свой)
  function getOverlayFontFamily(defaultStack) {
    const id = typeof settings.fontFamily === 'string' ? settings.fontFamily : 'default';
    if (id.startsWith('custom:')) {
      const fontId = id.slice(7);
      loadCustomFont(fontId);
      return `"${customFontFamilyName(fontId)}", ${defaultStack}`;
    }
    if (Object.prototype.hasOwnProperty.call(BUILTIN_FONTS, id)) return BUILTIN_FONTS[id];
    return defaultStack;
  }

  // ===== Обратное воспроизведение (реверс) =====
  // Браузер не умеет играть видео назад: отрицательная скорость запрещена, а перемотка назад кадр за
  // кадром упирается в ключевые кадры и даёт считанные кадры в секунду. Поэтому реверс делается кусками:
  // короткий отрезок записывается при обычном воспроизведении (кадры и звук), затем проигрывается
  // задом наперёд, а пока он играет, записывается следующий.
  const REVERSE_CAPTURE_FACTOR = 2; // запись идёт вдвое быстрее, чем проигрывание назад
  const REVERSE_CHUNK_SECONDS = [1, 1, 1.5, 2]; // длины первых отрезков (на 1×), дальше повторяется последняя
  const REVERSE_MAX_AHEAD_SEC = 4; // сколько секунд держим записанными наперёд (ограничивает память)
  // Запасы записи заданы в РЕАЛЬНЫХ секундах: звук "разгоняется" после play() за десятки миллисекунд
  // реального времени, а чем быстрее идёт запись, тем больше секунд видео проходит за это время
  const REVERSE_PRE_ROLL_REAL = 0.15; // запись начинается чуть раньше отрезка
  const REVERSE_POST_ROLL_REAL = 0.07; // и заканчивается чуть позже
  const REVERSE_TAP_BUFFER = 2048; // размер буфера записи звука (в сэмплах)
  const REVERSE_ALIGN_WINDOW_REAL = 0.05; // по какому кусочку звука у стыка совмещаются соседние записи
  const REVERSE_ALIGN_RANGE_REAL = 0.015; // в каких пределах ищется их взаимный сдвиг
  const REVERSE_MAX_PIXELS = 360000; // потолок размера записанных кадров (около 800x450)
  const REVERSE_MAX_FPS = 30; // чаще 30 кадров в секунду не записываем
  const REVERSE_MIN_SPEED = 0.25;
  const REVERSE_MAX_SPEED = 4;

  // Тексты берутся в момент показа, чтобы после смены языка не остались старые
  const REVERSE_FAIL_TEXT = {
    get disabled() { return tr('reverse.badge_off_site'); },
    get unsupported() { return tr('reverse.badge_unavailable'); },
    get pending() { return tr('reverse.badge_click'); },
    get notready() { return tr('reverse.badge_not_loaded'); },
    get live() { return tr('reverse.badge_live'); },
    get atstart() { return tr('reverse.badge_at_start'); },
    get hidden() { return tr('reverse.badge_tab'); },
    get busy() { return tr('reverse.badge_already'); },
    get error() { return tr('reverse.badge_failed'); }
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const clampNumber = (value, min, max) => Math.min(max, Math.max(min, value));

  function setReverseBadge(text) {
    reverseBadgeText = text;
    if (text) showIndicator(text, true);
  }

  // 'ok' | 'disabled' | 'live' | 'unsupported'
  function getReverseStatus(media) {
    if (isFeatureDisabled('reverse')) return 'disabled';
    if (media.duration === Infinity) return 'live';
    if (unsupportedMedia.has(media) || getBoostSupport(media) === false) return 'unsupported';
    return 'ok';
  }

  function isReverseActive() {
    return !!reverseSession && !reverseSession.stopped;
  }

  function stopReverse(reason) {
    if (reverseSession) reverseSession.stop(reason);
  }

  async function startReverse(media) {
    if (reverseSession) return { ok: false, reason: 'busy' };
    if (isFeatureDisabled('reverse')) return { ok: false, reason: 'disabled' };
    if (document.visibilityState === 'hidden') return { ok: false, reason: 'hidden' };

    if (media.duration === Infinity) return { ok: false, reason: 'live' };
    if (!isFinite(media.duration) || media.duration < 1 || media.readyState < 2) return { ok: false, reason: 'notready' };
    if (media.currentTime < 0.2) return { ok: false, reason: 'atstart' };

    const support = getBoostSupport(media);
    if (support === null) return { ok: false, reason: 'notready' };
    if (support !== true || unsupportedMedia.has(media)) return { ok: false, reason: 'unsupported' };

    const ctx = getAudioContext();
    if (!ctx) return { ok: false, reason: 'unsupported' };
    if (ctx.state !== 'running') {
      // Из обработчика клавиши или клика запуск разрешён, но resume() завершается не мгновенно
      await Promise.race([ctx.resume().catch(() => {}), sleep(400)]);
      if (ctx.state !== 'running') return { ok: false, reason: 'pending' };
    }
    if (reverseSession) return { ok: false, reason: 'busy' };

    // Звук реверса идёт через тот же граф, что и усиление громкости
    let graph = audioGraphs.get(media);
    if (!graph) {
      graph = createAudioGraph(media, ctx);
      if (!graph) return { ok: false, reason: 'unsupported' };
      setGraphBoost(graph, isFeatureDisabled('volume') ? 1 : getSavedVolumeBoost());
    }

    reverseSession = createReverseSession(media, graph, ctx);
    reverseSession.run();
    return { ok: true };
  }

  async function toggleReverse(media) {
    if (reverseSession) {
      if (!reverseSession.stopped) stopReverse('toggle');
      return { ok: true };
    }
    const result = await startReverse(media);
    if (!result.ok) showIndicator(REVERSE_FAIL_TEXT[result.reason] || REVERSE_FAIL_TEXT.error);
    return result;
  }

  function createReverseSession(media, graph, ctx) {
    const duration = media.duration;
    // Не доходим до самого конца, чтобы запись не вызвала "видео закончилось" у плеера сайта
    const startTime = clampNumber(media.currentTime, 0.1, duration - 0.6);
    const wasPlaying = !media.paused && !media.ended;
    const origPitch = media.preservesPitch;
    let userRate = media.playbackRate; // скорость пользователя: её вернём после реверса
    let rPlay = clampNumber(userRate, REVERSE_MIN_SPEED, REVERSE_MAX_SPEED);

    let alive = true;
    let stopped = false;
    let status = 'preparing'; // 'preparing' | 'playing' | 'buffering'
    let statusSince = performance.now();
    const chunks = []; // записанные, но ещё не проигранные отрезки: от ближнего к дальнему
    let producerDone = false;
    let producerFailed = false;
    let timeline = null; // { anchorCtx, anchorMedia }: какое время видео соответствует времени AudioContext
    let lastBoundary = startTime; // место, до которого реверс уже дошёл
    let currentMedia = startTime;
    let audioNodes = [];
    let canvas = null;
    let canvasCtx = null;
    let lastLayout = '';
    let placement = 'inline'; // 'inline' — в самом плеере, сразу за <video>; 'fixed' — поверх страницы (запасной)
    let lastDrawn = null;
    const startSrc = media.currentSrc;
    let engineShouldPlay = false; // видео должно играть только пока мы записываем отрезок
    let rafId = 0;
    let frameSize = null;

    // Запись звука из видео: сам звук страницы на время реверса отключён, слышен только развёрнутый
    const tap = ctx.createScriptProcessor(REVERSE_TAP_BUFFER, 2, 2);
    const tapMute = ctx.createGain();
    tapMute.gain.value = 0;

    const latency = () => ctx.outputLatency || ctx.baseLatency || 0;
    // На быстром реверсе отрезки должны быть длиннее: перемотка и "разгон" записи занимают одно и то же
    // реальное время, а отрезок проигрывается быстрее. Память при этом держим прежней (кадры мельче).
    const lengthScale = () => clampNumber(rPlay, 1, 2);

    // Громкость плеера сайта (ползунок, значок "без звука") влияет на звук видео ещё до записи.
    // Поэтому при записи отслеживаем эту громкость во времени, приводим записанный звук к "100%"
    // (см. getChunkBuffer), а при проигрывании применяем громкость плеера, какая она сейчас:
    // ползунок работает сразу, а не через несколько секунд, когда запишутся новые отрезки.
    const userVolume = () => (media.muted ? 0 : clampNumber(media.volume, 0, 1));
    let lastUserVolume = userVolume();
    function followUserVolume() {
      const volume = userVolume();
      if (Math.abs(volume - lastUserVolume) < 0.001) return;
      lastUserVolume = volume;
      const now = ctx.currentTime;
      for (const item of audioNodes) item.vol.gain.setTargetAtTime(volume, now, 0.02);
    }
    const mediaAt = (ctxTime) => timeline.anchorMedia - rPlay * (ctxTime - timeline.anchorCtx);

    function computeFrameSize() {
      const vw = media.videoWidth;
      const vh = media.videoHeight;
      if (!vw || !vh) return null; // у аудио картинки нет
      const rect = media.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      const budget = Math.sqrt(REVERSE_MAX_PIXELS / (vw * vh));
      // Хранить кадры крупнее, чем они показываются, незачем
      const shown = rect.width > 0 && rect.height > 0 ? Math.min(rect.width / vw, rect.height / vh) * dpr : 1;
      const scale = clampNumber(Math.min(1, budget / Math.sqrt(lengthScale()), Math.max(shown, 0.25)), 0.1, 1);
      return { w: Math.max(2, Math.round(vw * scale)), h: Math.max(2, Math.round(vh * scale)) };
    }

    // ----- картинка -----
    function createCanvas() {
      canvas = document.createElement('canvas');
      canvas.id = 'custom-reverse-canvas';
      applyFilterToOne(canvas);
      canvas.width = frameSize.w;
      canvas.height = frameSize.h;
      canvasCtx = canvas.getContext('2d', { alpha: false });
      canvasCtx.fillStyle = '#000';
      canvasCtx.fillRect(0, 0, canvas.width, canvas.height);
      // Клик по картинке останавливает реверс на текущем месте
      canvas.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        stop('pause');
      });
      lastLayout = '';
    }

    // Картинка лежит внутри плеера, сразу за <video>. Так нижняя панель плеера (шкала, громкость, время)
    // остаётся поверх неё и работает, а движение мыши доходит до плеера и показывает эту панель.
    // Возвращает false, если встроиться ровно поверх видео не удалось.
    function layoutInline() {
      const parent = media.parentNode;
      if (canvas.parentNode !== parent) {
        parent.insertBefore(canvas, media.nextSibling);
        lastLayout = '';
      }
      const cs = getComputedStyle(media);
      const key = [media.offsetLeft, media.offsetTop, media.offsetWidth, media.offsetHeight,
        cs.zIndex, cs.transform, cs.transformOrigin, cs.objectFit, cs.objectPosition].join('|');
      if (key === lastLayout) return true;
      lastLayout = key;

      Object.assign(canvas.style, {
        position: 'absolute',
        left: `${media.offsetLeft}px`,
        top: `${media.offsetTop}px`,
        width: `${media.offsetWidth}px`,
        height: `${media.offsetHeight}px`,
        zIndex: cs.zIndex,
        transform: cs.transform,
        transformOrigin: cs.transformOrigin,
        boxSizing: 'border-box',
        background: '#000',
        objectFit: cs.objectFit || 'contain',
        objectPosition: cs.objectPosition || '50% 50%',
        pointerEvents: 'auto',
        cursor: 'pointer',
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        margin: '0',
        padding: '0',
        border: '0',
        maxWidth: 'none',
        maxHeight: 'none'
      });

      // Проверяем, что картинка легла ровно на видео (у содержащего блока может быть другое начало отсчёта)
      const near = (x, y) => Math.abs(x - y) <= 1.5;
      const m = media.getBoundingClientRect();
      let c = canvas.getBoundingClientRect();
      if (!near(m.left, c.left) || !near(m.top, c.top)) {
        const sx = media.offsetWidth ? m.width / media.offsetWidth : 1;
        const sy = media.offsetHeight ? m.height / media.offsetHeight : 1;
        canvas.style.left = `${media.offsetLeft + (m.left - c.left) / (sx || 1)}px`;
        canvas.style.top = `${media.offsetTop + (m.top - c.top) / (sy || 1)}px`;
        c = canvas.getBoundingClientRect();
      }
      return near(m.left, c.left) && near(m.top, c.top) && near(m.width, c.width) && near(m.height, c.height);
    }

    // Запасной вариант: картинка поверх всей страницы. Панель плеера при этом закрыта картинкой.
    function layoutFixed() {
      const container = document.fullscreenElement || document.body || document.documentElement;
      if (canvas.parentNode !== container) {
        container.appendChild(canvas);
        lastLayout = '';
      }
      const r = media.getBoundingClientRect();
      const key = `${r.left}|${r.top}|${r.width}|${r.height}`;
      if (key === lastLayout) return;
      lastLayout = key;
      const cs = getComputedStyle(media);
      Object.assign(canvas.style, {
        position: 'fixed',
        left: `${r.left}px`,
        top: `${r.top}px`,
        width: `${r.width}px`,
        height: `${r.height}px`,
        zIndex: '2147483640',
        transform: 'none',
        background: '#000',
        objectFit: cs.objectFit || 'contain',
        objectPosition: cs.objectPosition || '50% 50%',
        pointerEvents: 'auto',
        cursor: 'pointer',
        display: 'block',
        margin: '0',
        padding: '0',
        border: '0'
      });
    }

    function ensureCanvas() {
      if (!frameSize) return;
      if (!canvas) createCanvas();
      const parent = media.parentNode;
      const canInline = placement === 'inline' && !!parent && (parent.nodeType === 1 || parent.nodeType === 11) &&
        media.offsetParent !== null;
      if (canInline) {
        if (layoutInline()) return;
        // Не получилось лечь ровно поверх видео: до конца реверса используем запасной вариант
        placement = 'fixed';
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
        lastLayout = '';
      }
      layoutFixed();
    }

    function removeCanvas() {
      if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
      canvas = null;
      canvasCtx = null;
    }

    function draw(bitmap) {
      if (canvasCtx) canvasCtx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    }

    // Кадр, который показывается в момент m: последний из записанных, не позже m
    function findFrame(chunk, m) {
      const frames = chunk.frames;
      if (!frames.length) return null;
      if (frames[0].t > m) return frames[0];
      let lo = 0;
      let hi = frames.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (frames[mid].t <= m) lo = mid;
        else hi = mid - 1;
      }
      return frames[lo];
    }

    function releaseChunk(chunk) {
      for (const frame of chunk.frames) {
        try { frame.bmp.close(); } catch (e) { /* ignore */ }
      }
      chunk.frames = [];
      chunk.L = null;
      chunk.R = null;
      chunk.audioBuffer = false;
    }

    // ----- звук -----
    // Записанный звук разворачиваем и режем ровно по границам отрезка
    function getChunkBuffer(chunk) {
      if (chunk.audioBuffer !== null) return chunk.audioBuffer || null;
      const k = chunk.rCap / chunk.fs; // секунд видео на один сэмпл записи
      const i0 = Math.max(0, Math.round((chunk.a - chunk.t0) / k));
      const i1 = Math.min(chunk.L.length, Math.round((chunk.b - chunk.t0) / k));
      let buffer = null;
      if (i1 > i0) {
        const len = i1 - i0;
        buffer = ctx.createBuffer(2, len, chunk.fs);
        const outL = buffer.getChannelData(0);
        const outR = buffer.getChannelData(1);

        // Приводим звук к громкости 100%: делим на громкость плеера в момент записи этого места.
        // Если громкость не менялась, это один общий множитель (обычно 1)
        const series = chunk.volumeSeries || [];
        const lo = Math.min(...series.map((p) => p.v), 1);
        const hi = Math.max(...series.map((p) => p.v), 0);
        const steady = series.length === 0 || hi - lo < 0.01;
        const unit = (v) => (v < 0.02 ? 0 : 1 / Math.max(v, 0.05));
        const steadyScale = steady ? unit(series.length ? hi : 1) : 1;
        let seg = 0;
        for (let j = 0, src = i1 - 1; j < len; j++, src--) {
          let scale = steadyScale;
          if (!steady) {
            const m = chunk.t0 + src * k;
            // src убывает, поэтому и позиция в ряду громкости только уменьшается
            seg = Math.min(seg, series.length - 1);
            while (seg > 0 && series[seg].t > m) seg--;
            while (seg < series.length - 1 && series[seg + 1].t <= m) seg++;
            scale = unit(series[seg].v);
          }
          outL[j] = chunk.L[src] * scale;
          outR[j] = chunk.R[src] * scale;
        }
      }
      chunk.audioBuffer = buffer || false;
      chunk.L = null;
      chunk.R = null;
      return buffer;
    }

    // Старые узлы гасим за 10 мс, а не обрываем: иначе слышен щелчок
    function stopAudioNodes() {
      const now = ctx.currentTime;
      for (const item of audioNodes) {
        try {
          item.node.onended = null;
          item.vol.disconnect();
          item.fade.gain.cancelScheduledValues(now);
          item.fade.gain.setValueAtTime(item.fade.gain.value, now);
          item.fade.gain.linearRampToValueAtTime(0, now + 0.01);
          item.node.stop(now + 0.012);
          setTimeout(() => {
            try { item.node.disconnect(); item.fade.disconnect(); } catch (e) { /* ignore */ }
          }, 150);
        } catch (e) { /* ignore */ }
      }
      audioNodes = [];
    }

    // Отрезок звучит с момента, когда проигрывание назад доходит до его конца (b). Отрезки стыкуются
    // без пауз, потому что начало каждого вычисляется по одной и той же временной шкале.
    // ramp: звук начинается не на стыке с предыдущим отрезком, а "с нуля" (старт, буферизация, смена
    // скорости), поэтому его нужно плавно включить.
    function scheduleChunkAudio(chunk, ramp = false) {
      const buffer = getChunkBuffer(chunk);
      if (!buffer) return;
      const now = ctx.currentTime;
      const startCtx = timeline.anchorCtx + (timeline.anchorMedia - chunk.b) / rPlay;
      const endCtx = startCtx + (chunk.b - chunk.a) / rPlay;
      if (endCtx <= now + 0.005) return;

      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.playbackRate.value = rPlay / chunk.rCap;
      const vol = ctx.createGain();
      vol.gain.value = userVolume();
      const fade = ctx.createGain();
      node.connect(vol);
      vol.connect(fade);
      fade.connect(graph.gain);

      let when = startCtx;
      let offset = 0;
      const late = startCtx < now;
      if (late) {
        when = now + 0.005;
        const mediaAtStart = timeline.anchorMedia - rPlay * (when - timeline.anchorCtx);
        offset = clampNumber((chunk.b - mediaAtStart) / chunk.rCap, 0, buffer.duration);
      }
      if (ramp || late) {
        fade.gain.setValueAtTime(0, when);
        fade.gain.linearRampToValueAtTime(1, when + 0.004);
      }
      node.start(when, offset);

      const item = { node, vol, fade, chunk };
      audioNodes.push(item);
      node.onended = () => {
        const i = audioNodes.indexOf(item);
        if (i >= 0) audioNodes.splice(i, 1);
        try { node.disconnect(); vol.disconnect(); fade.disconnect(); } catch (e) { /* ignore */ }
      };
    }

    function rescheduleAudioAll() {
      stopAudioNodes();
      chunks.forEach((chunk, i) => scheduleChunkAudio(chunk, i === 0));
    }

    // ----- плашка -----
    // Шкала плеера сайта показывает позицию записи, а не проигрывания назад (они расходятся на пару секунд),
    // поэтому настоящее время реверса показываем на нашей плашке
    function formatClock(totalSeconds) {
      const sec = Math.max(0, Math.floor(totalSeconds));
      const h = Math.floor(sec / 3600);
      const m = Math.floor((sec % 3600) / 60);
      const ss = String(sec % 60).padStart(2, '0');
      return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
    }
    let lastClockSec = -1;

    function updateBadge() {
      const speedText = `${rPlay.toFixed(2)}x`;
      const clock = `${formatClock(currentMedia)} / ${formatClock(duration)}`;
      if (status === 'preparing') setReverseBadge(tr('reverse.preparing'));
      else if (status === 'buffering') setReverseBadge(tr('reverse.buffering', speedText, clock));
      else setReverseBadge(`◀◀ ${speedText} · ${clock}`);
    }

    // ----- проигрывание -----
    function beginTimeline(mediaPos) {
      timeline = { anchorCtx: ctx.currentTime + 0.1, anchorMedia: mediaPos };
      status = 'playing';
      updateBadge();
      rescheduleAudioAll();
    }

    function onChunkReady(chunk) {
      chunks.push(chunk);
      if (!timeline) beginTimeline(lastBoundary);
      else scheduleChunkAudio(chunk, false);
    }

    function tick() {
      if (!alive) return;
      rafId = requestAnimationFrame(tick);
      try {
        if (!media.isConnected) {
          stop('error');
          return;
        }
        // Теперь кнопки плеера сайта доступны, и он может тронуть видео. Другой ролик (следующее видео
        // в том же элементе) завершает реверс, не трогая плеер
        if (media.currentSrc !== startSrc || Math.abs(media.duration - duration) > 0.5) {
          stop('source');
          return;
        }
        // Нажатие паузы или воспроизведения в плеере выводит из реверса (видео ставится на паузу на месте)
        if (!media.ended && media.paused === engineShouldPlay) {
          stop('pause');
          return;
        }
        ensureCanvas();
        followUserVolume();

        if (!timeline) {
          if (performance.now() - statusSince > 20000) stop('error');
          return;
        }

        // Картинку синхронизируем с тем, что слышно сейчас (учитываем задержку вывода звука)
        const heard = ctx.currentTime - latency();
        const m = Math.min(mediaAt(heard), timeline.anchorMedia);

        while (chunks.length && m <= chunks[0].a) {
          lastBoundary = chunks[0].a;
          releaseChunk(chunks.shift());
        }

        if (!chunks.length) {
          if (producerDone) {
            stop(producerFailed ? 'error' : 'start');
            return;
          }
          // Следующий отрезок не успел записаться: ждём его, держа последний кадр
          timeline = null;
          stopAudioNodes();
          currentMedia = lastBoundary;
          status = 'buffering';
          statusSince = performance.now();
          updateBadge();
          return;
        }

        currentMedia = m;
        const clockSec = Math.floor(m);
        if (clockSec !== lastClockSec) {
          lastClockSec = clockSec;
          updateBadge();
        }
        const frame = findFrame(chunks[0], m);
        if (frame && frame !== lastDrawn) {
          draw(frame.bmp);
          lastDrawn = frame;
        }
      } catch (e) {
        stop('error');
      }
    }

    // ----- запись -----
    // Перемотка, которую сделали не мы (клик по шкале плеера сайта, стрелки и т.п.), выводит из реверса:
    // иначе она сломала бы запись текущего отрезка
    let ownSeekTarget = -1;
    let ownSeekAt = 0;
    function onExternalSeek() {
      if (!alive) return;
      const ours = performance.now() - ownSeekAt < 3000 && Math.abs(media.currentTime - ownSeekTarget) < 0.5;
      if (!ours) stop('external');
    }

    function seekMedia(time) {
      ownSeekTarget = time;
      ownSeekAt = performance.now();
      return new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          media.removeEventListener('seeked', finish, true);
          resolve();
        };
        const timer = setTimeout(finish, 4000);
        media.addEventListener('seeked', finish, true);
        try {
          media.currentTime = time;
        } catch (e) {
          finish();
        }
      });
    }

    const aheadSeconds = () => chunks.reduce((sum, c) => sum + (c.b - c.a), 0);

    // Кусочек звука предыдущей записи у стыка: по нему совмещается следующая запись
    let junctionRef = null; // { startMedia, mono, rCap }

    function makeJunctionRef(chunk) {
      const k = chunk.rCap / chunk.fs;
      const len = Math.round(REVERSE_ALIGN_WINDOW_REAL * chunk.fs);
      const i0 = Math.round((chunk.a - chunk.t0) / k);
      if (i0 < 0 || i0 + len > chunk.L.length) return null;
      const mono = new Float32Array(len);
      for (let j = 0; j < len; j++) mono[j] = 0.5 * (chunk.L[i0 + j] + chunk.R[i0 + j]);
      return { startMedia: chunk.a, mono, rCap: chunk.rCap };
    }

    // Время начала записи оценивается по currentTime с разбросом около миллисекунды. Для речи и музыки
    // это почти незаметно, но на чистых тонах и на стыках отрезков слышен щелчок. Поэтому новую запись
    // совмещаем с предыдущей по общему кусочку звука (взаимная корреляция): стык получается точным до сэмпла.
    function alignToPrevious(chunk) {
      const ref = junctionRef;
      if (!ref || ref.rCap !== chunk.rCap) return;
      const k = chunk.rCap / chunk.fs;
      const x = ref.mono;
      const len = x.length;
      const maxLag = Math.round(REVERSE_ALIGN_RANGE_REAL * chunk.fs);
      const base = Math.round((ref.startMedia - chunk.t0) / k); // где этот кусочек по грубой оценке
      const from = Math.max(0, base - maxLag);
      const to = Math.min(chunk.L.length, base + maxLag + len);
      if (to - from < len + 8) return;

      let ex = 0;
      for (let j = 0; j < len; j++) ex += x[j] * x[j];
      if (ex < 1e-4) return; // тишина: совмещать нечего

      const y = new Float32Array(to - from);
      for (let i = 0; i < y.length; i++) y[i] = 0.5 * (chunk.L[from + i] + chunk.R[from + i]);
      const cum = new Float64Array(y.length + 1);
      for (let i = 0; i < y.length; i++) cum[i + 1] = cum[i] + y[i] * y[i];

      let bestScore = -Infinity;
      let bestNcc = 0;
      let bestLag = 0;
      const lagMin = from - base;
      const lagMax = to - len - base;
      for (let lag = lagMin; lag <= lagMax; lag++) {
        const o = base + lag - from;
        let dot = 0;
        for (let j = 0; j < len; j++) dot += x[j] * y[o + j];
        const ey = cum[o + len] - cum[o];
        if (ey < 1e-6) continue;
        const ncc = dot / Math.sqrt(ex * ey);
        // Чуть предпочитаем малые поправки: у чистых тонов пики корреляции повторяются
        const score = ncc - 0.02 * Math.abs(lag) / maxLag;
        if (score > bestScore) {
          bestScore = score;
          bestNcc = ncc;
          bestLag = lag;
        }
      }
      if (bestNcc < 0.5) return;
      chunk.t0 -= bestLag * k;
      chunk.align = { lag: bestLag, ncc: bestNcc };
    }

    // Записывает отрезок [a, b] видео: пускает видео вперёд с ускорением и собирает кадры и звук
    async function captureChunk(a, b) {
      const rCap = clampNumber(rPlay * REVERSE_CAPTURE_FACTOR, 0.5, 8);
      const start = Math.max(0, a - REVERSE_PRE_ROLL_REAL * rCap);
      // ScriptProcessor отдаёт только целые буферы, а последний неполный теряется: без запаса
      // звук на стыке отрезков получил бы провал. Записываем дольше на два буфера.
      const tapSpan = (REVERSE_TAP_BUFFER / ctx.sampleRate) * rCap;
      const stopAt = Math.min(b + REVERSE_POST_ROLL_REAL * rCap + 2 * tapSpan, duration - 0.25);

      await seekMedia(start);
      if (!alive) return null;

      // Без сохранения высоты тона звук записывается пересэмплированным, а при проигрывании
      // с playbackRate = rPlay / rCap возвращается к нужной скорости и высоте
      media.preservesPitch = false;
      media.playbackRate = rCap;

      const fs = ctx.sampleRate;
      const left = [];
      const right = [];
      const pairs = [];
      let samples = 0;
      let recording = false;
      tap.onaudioprocess = (ev) => {
        if (!recording) return;
        const input = ev.inputBuffer;
        const l = input.getChannelData(0);
        left.push(new Float32Array(l));
        right.push(new Float32Array(input.numberOfChannels > 1 ? input.getChannelData(1) : l));
        samples += input.length;
        pairs.push({ n: samples, ct: media.currentTime });
      };

      const frames = [];
      const pending = [];
      let capturing = !!frameSize;
      let lastKept = -Infinity;
      let rvfcId = 0;
      const onFrame = (now, meta) => {
        if (!capturing) return;
        const t = meta.mediaTime;
        if (t >= start - 0.1 && t - lastKept >= 1 / REVERSE_MAX_FPS - 0.004) {
          lastKept = t;
          pending.push(
            createImageBitmap(media, { resizeWidth: frameSize.w, resizeHeight: frameSize.h, resizeQuality: 'low' })
              .then((bmp) => { frames.push({ t, bmp }); })
              .catch(() => {})
          );
        }
        rvfcId = media.requestVideoFrameCallback(onFrame);
      };
      if (capturing) rvfcId = media.requestVideoFrameCallback(onFrame);

      const volumeSeries = [{ t: start, v: userVolume() }]; // громкость плеера во время записи
      recording = true;
      engineShouldPlay = true;
      try {
        await Promise.race([
          media.play(),
          sleep(8000).then(() => { throw new Error('play-timeout'); })
        ]);
      } catch (e) {
        recording = false;
        capturing = false;
        engineShouldPlay = false;
        throw e;
      }

      // Ждём, пока видео дойдёт до конца отрезка (с запасом на случай зависания сети)
      const deadline = performance.now() + ((stopAt - start) / rCap) * 1000 + 8000;
      while (alive && !media.ended && media.currentTime < stopAt && performance.now() < deadline) {
        // Если плеер сайта сменил скорость (меню скорости), возвращаем нашу: иначе запись поедет
        if (Math.abs(media.playbackRate - rCap) > 0.01) media.playbackRate = rCap;
        volumeSeries.push({ t: media.currentTime, v: userVolume() });
        await sleep(20);
      }
      recording = false;
      capturing = false;
      engineShouldPlay = false;
      media.pause();
      try { media.cancelVideoFrameCallback(rvfcId); } catch (e) { /* ignore */ }
      tap.onaudioprocess = null;
      await Promise.all(pending);

      if (!alive) {
        frames.forEach((f) => { try { f.bmp.close(); } catch (e) { /* ignore */ } });
        return null;
      }
      if (media.currentTime < Math.min(b, stopAt) - 0.05) {
        frames.forEach((f) => { try { f.bmp.close(); } catch (e) { /* ignore */ } });
        throw new Error('capture-stalled');
      }

      frames.sort((x, y) => x.t - y.t);

      const L = new Float32Array(samples);
      const R = new Float32Array(samples);
      let offset = 0;
      for (let i = 0; i < left.length; i++) {
        L.set(left[i], offset);
        R.set(right[i], offset);
        offset += left[i].length;
      }

      // Какому времени видео соответствует нулевой сэмпл записи: медиана по всем буферам,
      // кроме первых (пока звук ещё "разгоняется")
      const k = rCap / fs;
      const warm = start + 0.12 * rCap;
      const offsets = [];
      for (const p of pairs) if (p.ct >= warm) offsets.push(p.ct - p.n * k);
      offsets.sort((x, y) => x - y);
      const t0 = offsets.length >= 3 ? offsets[offsets.length >> 1] : start;

      const chunk = { a, b, rCap, frames, L, R, fs, t0, audioBuffer: null, align: null, volumeSeries };
      alignToPrevious(chunk);
      junctionRef = makeJunctionRef(chunk);
      return chunk;
    }

    async function produce() {
      let end = startTime;
      let index = 0;
      try {
        while (alive && end > 0.05) {
          while (alive && aheadSeconds() >= REVERSE_MAX_AHEAD_SEC * lengthScale()) await sleep(100);
          if (!alive) break;
          const len = REVERSE_CHUNK_SECONDS[Math.min(index, REVERSE_CHUNK_SECONDS.length - 1)] * lengthScale();
          const a = Math.max(0, end - len);
          const chunk = await captureChunk(a, end);
          if (!chunk) break;
          onChunkReady(chunk);
          end = a;
          index++;
        }
      } catch (e) {
        producerFailed = true;
      }
      producerDone = true;
    }

    // ----- управление -----
    function setSpeed(newRate) {
      userRate = newRate;
      const next = clampNumber(newRate, REVERSE_MIN_SPEED, REVERSE_MAX_SPEED);
      if (Math.abs(next - rPlay) < 0.001) return;
      if (timeline) {
        // Переносим привязку шкалы в "сейчас", чтобы позиция не прыгнула
        const now = ctx.currentTime;
        timeline = { anchorCtx: now, anchorMedia: mediaAt(now) };
        rPlay = next;
        rescheduleAudioAll();
      } else {
        rPlay = next;
      }
      updateBadge();
    }

    function onVisibility() {
      if (document.visibilityState === 'hidden') stop('hidden');
    }

    async function run() {
      try {
        frameSize = computeFrameSize();
        if (wasPlaying) media.pause();

        // Сразу показываем текущий кадр, чтобы картинка не прыгала, пока готовится первый отрезок
        if (frameSize) {
          const frozen = await createImageBitmap(media, { resizeWidth: frameSize.w, resizeHeight: frameSize.h, resizeQuality: 'low' }).catch(() => null);
          if (!alive) {
            if (frozen) frozen.close();
            return;
          }
          ensureCanvas();
          if (frozen) {
            draw(frozen);
            frozen.close();
          }
        }
        updateBadge();

        try { graph.source.disconnect(graph.gain); } catch (e) { /* уже отключён */ }
        graph.source.connect(tap);
        tap.connect(tapMute);
        tapMute.connect(ctx.destination);

        document.addEventListener('visibilitychange', onVisibility);
        media.addEventListener('seeking', onExternalSeek, true);
        rafId = requestAnimationFrame(tick);
        produce();
      } catch (e) {
        stop('error');
      }
    }

    // reason: 'toggle' | 'seek' (продолжаем играть вперёд, если играло) | 'pause' | 'start' | 'error' | 'hidden'
    async function stop(reason) {
      if (stopped) return;
      stopped = true;
      alive = false;
      cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibility);
      media.removeEventListener('seeking', onExternalSeek, true);
      stopAudioNodes();
      try { tap.onaudioprocess = null; tap.disconnect(); tapMute.disconnect(); } catch (e) { /* ignore */ }
      try { graph.source.disconnect(tap); } catch (e) { /* ignore */ }
      try { graph.source.connect(graph.gain); } catch (e) { /* ignore */ }

      try {
        const external = reason === 'external';
        const otherVideo = reason === 'source'; // в элементе уже другой ролик: его состояние не трогаем
        const resume = wasPlaying && (reason === 'toggle' || reason === 'seek' || external);
        // При внешней перемотке остаётся то место, куда перемотала страница
        const finalTime = external
          ? media.currentTime
          : clampNumber(currentMedia, 0, Math.max(0, duration - 0.3));

        if (!otherVideo) {
          try { media.pause(); } catch (e) { /* ignore */ }
          try { media.preservesPitch = origPitch; } catch (e) { /* ignore */ }
          forceSetSpeed(media, userRate);
        }

        chunks.splice(0).forEach(releaseChunk);
        setReverseBadge('');
        if (reason === 'error') showIndicator(tr('reverse.interrupted'));
        else if (reason === 'start') showIndicator(tr('reverse.reached_start'));
        else if (reason !== 'seek' && !external && !otherVideo) showIndicator(tr('reverse.off'));

        // Ставим видео туда, где остановился реверс, и только потом убираем картинку
        if (!external && !otherVideo) await seekMedia(finalTime);
        removeCanvas();
        if (resume) {
          try { await media.play(); } catch (e) { /* ignore */ }
        }
      } finally {
        removeCanvas();
        reverseSession = null;
      }
    }

    return {
      media,
      get stopped() { return stopped; },
      userSpeed: () => userRate,
      setSpeed,
      run,
      stop
    };
  }

  if (isExtensionValid()) {
    try {
      chrome.storage?.onChanged?.addListener((changes) => {
        if (!isExtensionValid()) return;
        for (const key in changes) {
          // Файлы шрифтов большие: в settings их не копируем
          if (key.startsWith('customFont_')) {
            unloadCustomFont(key.slice('customFont_'.length));
            continue;
          }
          if (key === 'customFontsMeta') continue;
          // Записи с позициями видео в settings не нужны
          if (key.startsWith('resume:')) continue;
          // Пока не записано наше последнее значение громкости, чужое не применяем
          if (key === 'siteVolumes' && volumeSavePending) continue;
          if (key === 'siteBaseVolumes' && levelSavePending) continue;
          settings[key] = changes[key].newValue;
        }

        if ((changes.resumeEnabled || changes.blacklist) && (!settings.resumeEnabled || isFeatureDisabled('resume'))) {
          hideResumePrompt();
        }

        if (changes.filterOn || changes.filterValues || changes.filterSiteValues || changes.blacklist) {
          applyFiltersToAll();
        }

        if (changes.blacklist && (loopPanel || loopState) && isFeatureDisabled('loop')) {
          stopLoopSession();
        }

        // Уровень громкости для этого сайта поменяли в другой вкладке или переключили чёрный список
        if (changes.blacklist || (changes.siteBaseVolumes && !levelSavePending &&
            changes.siteBaseVolumes.oldValue?.[currentHost] !== changes.siteBaseVolumes.newValue?.[currentHost])) {
          enforceSavedVolumeToAll();
        }

        // Усиление для этого сайта поменяли в другой вкладке или переключили чёрный список
        let volumeChanged = !!changes.blacklist;
        if (changes.siteVolumes && !volumeSavePending) {
          const oldBoost = changes.siteVolumes.oldValue?.[currentHost];
          const newBoost = changes.siteVolumes.newValue?.[currentHost];
          if (oldBoost !== newBoost) volumeChanged = true;
        }
        if (volumeChanged) applyVolumeBoostToAll();
      });
    } catch (e) {}

    try {
      chrome.runtime?.onMessage?.addListener((request, sender, sendResponse) => {
        if (!isExtensionValid() || !request) return;

        // Состояние страницы для popup. Отвечает фрейм, в котором есть видео
        if (request.action === 'getState') {
          const media = getActiveMedia();
          if (!media) return;

          const state = {
            host: currentHost,
            speed: getUserSpeed(media),
            volumeBoost: getSavedVolumeBoost(),
            volumeStatus: getVolumeStatus(media),
            reverse: isReverseActive(),
            reverseStatus: getReverseStatus(media)
          };

          if (!media.paused) {
            sendResponse(state);
            return;
          }
          // Фреймы с играющим видео отвечают раньше фреймов с видео на паузе
          setTimeout(() => {
            try { sendResponse(state); } catch (e) { /* ignore */ }
          }, 150);
          return true;
        }

        if (request.action === 'setSpeed') {
          const media = getActiveMedia();
          if (!media) return;
          if (!isFeatureDisabled('speed')) {
            setMediaSpeed(media, request.speed, true);
          }
          sendResponse({ speed: getUserSpeed(media) });
          return;
        }

        if (request.action === 'setReverse') {
          const media = getActiveMedia();
          if (!media) return;
          (async () => {
            let result = { ok: true };
            if (request.enabled && !reverseSession) result = await toggleReverse(media);
            else if (!request.enabled && isReverseActive()) stopReverse('toggle');
            sendResponse({
              reverse: isReverseActive(),
              reverseStatus: result.ok ? getReverseStatus(media) : result.reason
            });
          })();
          return true;
        }

        if (request.action === 'toggleLoopPanel') {
          const media = getActiveMedia();
          if (!media) return;
          toggleLoopPanel(media);
          sendResponse({ open: !!loopPanel, disabled: isFeatureDisabled('loop') });
          return;
        }

        // Открыть панель отрезка. Если повтор уже идёт, панель открывается с прежним отрезком
        if (request.action === 'openLoopPanel') {
          const media = getActiveMedia();
          if (!media) return;
          if (!loopPanel) openLoopPanel(loopState && loopState.media.isConnected ? loopState.media : media);
          sendResponse({ open: !!loopPanel, disabled: isFeatureDisabled('loop') });
          return;
        }

        // Вернуть плашку повтора, если её скрыли. Отвечает только фрейм, где повтор идёт
        if (request.action === 'showLoopBadge') {
          if (!loopState) return;
          sendResponse({ ok: !isFeatureDisabled('loop') && showLoopBadge() });
          return;
        }

        if (request.action === 'getLoopInfo') {
          if (!loopState) return;
          sendResponse({ active: !!loopState.enabled, panel: !!loopPanel, badge: !!loopBadge });
          return;
        }

        if (request.action === 'setVolumeBoost') {
          const media = getActiveMedia();
          if (!media) return;
          setVolumeBoost(request.boost, media);
          sendResponse({ volumeBoost: getSavedVolumeBoost(), volumeStatus: getVolumeStatus(media) });
        }
      });
    } catch (e) {}
  }

  function applyPositionStyles(indicator, pos) {
    indicator.style.top = 'auto';
    indicator.style.bottom = 'auto';
    indicator.style.left = 'auto';
    indicator.style.right = 'auto';
    indicator.style.transform = 'none';

    switch (pos) {
      case 'top-left':
        indicator.style.top = '20px';
        indicator.style.left = '20px';
        break;
      case 'top-right':
        indicator.style.top = '20px';
        indicator.style.right = '20px';
        break;
      case 'bottom-left':
        indicator.style.bottom = '20px';
        indicator.style.left = '20px';
        break;
      case 'bottom-center':
        indicator.style.bottom = '20px';
        indicator.style.left = '50%';
        indicator.style.transform = 'translateX(-50%)';
        break;
      case 'bottom-right':
        indicator.style.bottom = '20px';
        indicator.style.right = '20px';
        break;
      case 'top-center':
      default:
        indicator.style.top = '20px';
        indicator.style.left = '50%';
        indicator.style.transform = 'translateX(-50%)';
        break;
    }
  }

  function showIndicator(text, sticky = false) {
    let indicator = document.getElementById('custom-speed-indicator');

    if (!indicator) {
      indicator = document.createElement('div');
      indicator.id = 'custom-speed-indicator';
      (document.body || document.documentElement).appendChild(indicator);
    }

    const isFullscreen = !!document.fullscreenElement;
    const targetContainer = document.fullscreenElement || document.body || document.documentElement;

    if (targetContainer && indicator.parentElement !== targetContainer) {
      targetContainer.appendChild(indicator);
    }

    Object.assign(indicator.style, {
      position: 'fixed',
      backgroundColor: settings.bgColorRgba,
      color: settings.textColor,
      fontSize: `${settings.fontSize}px`,
      padding: '8px 16px',
      borderRadius: '8px',
      fontWeight: 'bold',
      fontFamily: getOverlayFontFamily('monospace, sans-serif'),
      zIndex: '2147483647',
      pointerEvents: 'none',
      transition: 'opacity 0.2s ease',
      boxShadow: '0 4px 12px rgba(0, 0, 0, 0.4)',
      border: '1px solid rgba(255, 255, 255, 0.2)'
    });

    const pos = isFullscreen ? settings.posFullscreen : settings.posNormal;
    applyPositionStyles(indicator, pos);

    indicator.dir = overlayDir();
    indicator.innerText = text;
    indicator.style.opacity = '1';

    clearTimeout(indicatorTimeout);
    if (sticky) return;
    indicatorTimeout = setTimeout(() => {
      // Пока включён реверс, плашка возвращается к его статусу и не исчезает
      if (reverseBadgeText) {
        indicator.innerText = reverseBadgeText;
        return;
      }
      indicator.style.opacity = '0';
    }, 800);
  }

  function hideIndicator() {
    clearTimeout(indicatorTimeout);
    const indicator = document.getElementById('custom-speed-indicator');
    if (!indicator) return;
    if (reverseBadgeText) {
      indicator.innerText = reverseBadgeText;
      return;
    }
    indicator.style.opacity = '0';
  }

  function showRewindOverlay(direction, totalSec) {
    const targetContainer = document.fullscreenElement || document.body || document.documentElement;
    let overlay = document.getElementById('custom-rewind-overlay');

    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'custom-rewind-overlay';
      targetContainer.appendChild(overlay);
    } else if (overlay.parentElement !== targetContainer) {
      targetContainer.appendChild(overlay);
    }

    const isForward = direction === 'forward';

    overlay.dir = overlayDir();
    Object.assign(overlay.style, {
      position: 'fixed',
      top: '50%',
      left: isForward ? 'auto' : '20px',
      right: isForward ? '20px' : 'auto',
      transform: 'translateY(-50%)',
      backgroundColor: 'rgba(0, 0, 0, 0.85)',
      color: '#ffffff',
      fontSize: '42px',
      fontWeight: '800',
      fontFamily: getOverlayFontFamily('system-ui, sans-serif'),
      padding: '20px 36px',
      borderRadius: '40px',
      zIndex: '2147483647',
      pointerEvents: 'none',
      transition: 'opacity 0.15s ease, transform 0.15s ease',
      boxShadow: '0 8px 32px rgba(0, 0, 0, 0.6)',
      border: '2px solid rgba(255, 255, 255, 0.2)',
      backdropFilter: 'blur(8px)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center'
    });

    const sign = isForward ? '+' : '-';
    overlay.innerText = `${sign}${totalSec}s`;
    overlay.style.opacity = '1';

    clearTimeout(rewindOverlayTimeout);
    rewindOverlayTimeout = setTimeout(() => {
      overlay.style.opacity = '0';
    }, 900);
  }

  // ===== Отмена перемотки =====
  function getUndoWindowMs() {
    const sec = parseFloat(settings.undoRewindDelaySec);
    if (!isFinite(sec) || sec <= 0) return 0;
    return Math.min(sec, 30) * 1000;
  }

  function clearUndoState() {
    undoState = null;
    clearTimeout(undoTimer);
    undoTimer = null;
  }

  // Запоминаем позицию ДО перемотки. Если перемоток несколько подряд (каждая в пределах
  // окна отмены), откат вернёт позицию, с которой началась вся серия.
  function recordUndoPoint(media) {
    const windowMs = getUndoWindowMs();
    if (!windowMs) {
      clearUndoState();
      return;
    }
    if (!undoState || undoState.media !== media) {
      undoState = { media, time: media.currentTime, src: media.currentSrc };
    }
    clearTimeout(undoTimer);
    undoTimer = setTimeout(clearUndoState, windowMs);
  }

  // Любая перемотка расширения (J/L, цифры, кадры, таймкод) идёт через эту функцию
  function seekTo(media, time) {
    // Перемотка во время реверса: сначала выходим из него (позиция остаётся там, где реверс был сейчас)
    if (reverseSession && !reverseSession.stopped) stopReverse('seek');
    recordUndoPoint(media);
    media.currentTime = time;
  }

  function undoLastSeek() {
    const state = undoState;
    clearUndoState();
    if (!state || !state.media || !state.media.isConnected) return false;
    if (state.media.currentSrc !== state.src) return false; // видео уже другое

    try {
      state.media.currentTime = state.time;
    } catch (e) {
      return false;
    }

    rewindAccumulator = 0;
    clearTimeout(rewindTimeout);
    const overlay = document.getElementById('custom-rewind-overlay');
    if (overlay) overlay.style.opacity = '0';

    showIndicator(tr('rewind.undone'));
    return true;
  }

  // Сочетание отмены с клавиатурой (мышиные кнопки обрабатываются в handleMouseHotkey)
  function matchesUndoCombo(e) {
    const combo = settings.undoRewindCombo;
    if (!combo || typeof combo !== 'object' || !combo.code || combo.code.startsWith('Mouse')) return false;
    return matchesCombo(e, combo);
  }

  function handleRewind(media, seconds, direction) {
    if (!media || isFeatureDisabled('rewind')) return;

    const delta = direction === 'forward' ? seconds : -seconds;

    if ((direction === 'forward' && rewindAccumulator < 0) || (direction === 'back' && rewindAccumulator > 0)) {
      rewindAccumulator = 0;
    }

    rewindAccumulator += delta;
    const duration = getMediaDuration(media);

    if (direction === 'forward') {
      seekTo(media, Math.min(duration || Infinity, media.currentTime + seconds));
    } else {
      seekTo(media, Math.max(0, media.currentTime - seconds));
    }

    const displaySec = Math.abs(rewindAccumulator);
    const displayDir = rewindAccumulator >= 0 ? 'forward' : 'back';
    showRewindOverlay(displayDir, displaySec);

    clearTimeout(rewindTimeout);
    rewindTimeout = setTimeout(() => {
      rewindAccumulator = 0;
    }, 1000);
  }

  function parseTimecodeBufferToSeconds(buffer) {
    if (!buffer) return 0;
    const clean = buffer.replace(/^0+/, '') || '0';
    if (clean === '0') return 0;

    const secStr = clean.length > 2 ? clean.slice(-2) : clean;
    const minStr = clean.length > 2 ? (clean.length > 4 ? clean.slice(-4, -2) : clean.slice(0, -2)) : '0';
    const hrsStr = clean.length > 4 ? clean.slice(0, -4) : '0';

    const secs = parseInt(secStr, 10) || 0;
    const mins = parseInt(minStr, 10) || 0;
    const hrs = parseInt(hrsStr, 10) || 0;

    return hrs * 3600 + mins * 60 + secs;
  }

  function renderTimecodeHTML(buffer) {
    const totalSec = parseTimecodeBufferToSeconds(buffer);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;

    const hStr = String(hrs).padStart(2, '0');
    const mStr = String(mins).padStart(2, '0');
    const sStr = String(secs).padStart(2, '0');

    const fullStr = `${hStr}:${mStr}:${sStr}`;
    let firstNonZeroFound = false;
    let html = '[';

    for (let i = 0; i < fullStr.length; i++) {
      const char = fullStr[i];
      if (char === ':') {
        html += `<span style="color: #ffffff; margin: 0 1px;">:</span>`;
      } else {
        if (char !== '0') {
          firstNonZeroFound = true;
        }
        if (firstNonZeroFound || (i === fullStr.length - 1 && totalSec === 0)) {
          html += `<span style="color: #ffffff; font-weight: bold;">${char}</span>`;
        } else {
          html += `<span style="color: #6b7280; font-weight: normal;">${char}</span>`;
        }
      }
    }
    html += ']';
    return html;
  }

  function updateTimecodeOverlay() {
    const targetContainer = document.fullscreenElement || document.body || document.documentElement;
    let overlay = document.getElementById('custom-timecode-overlay');

    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'custom-timecode-overlay';
      targetContainer.appendChild(overlay);
    } else if (overlay.parentElement !== targetContainer) {
      targetContainer.appendChild(overlay);
    }

    Object.assign(overlay.style, {
      position: 'fixed',
      top: '20px',
      left: '50%',
      transform: 'translateX(-50%)',
      backgroundColor: 'rgba(0, 0, 0, 0.9)',
      color: '#ffffff',
      fontSize: '28px',
      fontWeight: 'bold',
      fontFamily: getOverlayFontFamily('Consolas, Monaco, monospace'),
      fontVariantNumeric: 'tabular-nums',
      padding: '10px 24px',
      borderRadius: '12px',
      zIndex: '2147483647',
      pointerEvents: 'none',
      transition: 'opacity 0.15s ease',
      boxShadow: '0 8px 24px rgba(0, 0, 0, 0.6)',
      border: '2px solid rgba(59, 130, 246, 0.8)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      letterSpacing: '2px'
    });

    overlay.innerHTML = renderTimecodeHTML(timecodeBuffer);
    overlay.style.opacity = '1';
  }

  function hideTimecodeOverlay() {
    const overlay = document.getElementById('custom-timecode-overlay');
    if (overlay) {
      overlay.style.opacity = '0';
    }
  }

  function setMediaSpeed(media, newSpeed, showUI = false) {
    if (isFeatureDisabled('speed')) return null;

    const parsedSpeed = parseFloat(newSpeed);
    if (!isFinite(parsedSpeed)) return null;

    let clampedSpeed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, parsedSpeed));
    clampedSpeed = Math.round(clampedSpeed * 100) / 100;

    const reversing = !!reverseSession && !reverseSession.stopped && reverseSession.media === media;
    if (reversing) {
      // Во время реверса меняем скорость проигрывания назад, а сам элемент не трогаем
      reverseSession.setSpeed(clampedSpeed);
    } else {
      forceSetSpeed(media, clampedSpeed);
    }
    saveSpeed(clampedSpeed);

    if (showUI) {
      const pauseLabel = media.paused && !reversing ? ' ' + tr('indicator.paused') : '';
      showIndicator(`${clampedSpeed.toFixed(2)}x${pauseLabel}`);
    }

    return clampedSpeed;
  }

  // ===== Возврат к месту остановки =====
  // Позицию видео сохраняем в хранилище по адресу страницы. Когда то же видео открывают снова,
  // на несколько секунд показываем плашку «Вернуться». Крестик закрывает её раньше.
  const RESUME_PREFIX = 'resume:';
  const RESUME_MIN_DURATION = 60;        // ролики короче минуты не запоминаем
  const RESUME_MIN_POSITION = 10;        // с первых секунд возвращаться незачем
  const RESUME_END_MARGIN = 15;          // досмотренное почти до конца забываем
  const RESUME_SAVE_INTERVAL_MS = 5000;
  const RESUME_MAX_ENTRIES = 500;
  const RESUME_TTL_MS = 90 * 24 * 60 * 60 * 1000;
  // Параметры адреса, которые не определяют само видео
  const RESUME_IGNORED_PARAMS = /^(utm_.*|fbclid|gclid|yclid|mc_cid|mc_eid|_ga|si|t|time_continue|start|feature|pp)$/i;

  const resumeStates = new WeakMap();     // video -> { key, src, lastSave }
  const resumeLastOffer = new WeakMap();  // video -> ключ, по которому плашку уже предлагали
  let resumePrompt = null;                // { el, bar, media, time, totalMs, endsAt, timer }
  let resumeActiveMedia = null;
  let resumePruneScheduled = false;

  function hashString(str) {
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
  }

  function formatResumeTime(totalSec) {
    const s = Math.max(0, Math.floor(totalSec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
    return (h > 0 ? `${h}:` : '') + `${mm}:${String(sec).padStart(2, '0')}`;
  }

  function getResumePromptMs() {
    const sec = parseFloat(settings.resumePromptSec);
    if (!isFinite(sec) || sec <= 0) return 10000;
    return Math.min(sec, 60) * 1000;
  }

  // Ключ видео: адрес страницы без #, без рекламных меток и без параметров времени.
  // Для YouTube один ролик открывается по разным адресам, поэтому берём только его id
  function getResumeKey() {
    try {
      const url = new URL(location.href);
      if (!/^(https?|file):$/.test(url.protocol)) return null;
      const host = url.hostname.replace(/^www\./, '');

      if (/(^|\.)youtube(-nocookie)?\.com$/.test(host) || host === 'youtu.be') {
        let id = '';
        if (host === 'youtu.be') {
          id = url.pathname.split('/')[1] || '';
        } else if (url.pathname === '/watch') {
          id = url.searchParams.get('v') || '';
        } else {
          const m = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/);
          if (m) id = m[1];
        }
        return id ? `yt:${id}` : null;
      }

      const params = [];
      url.searchParams.forEach((value, name) => {
        if (!RESUME_IGNORED_PARAMS.test(name)) params.push(`${name}=${value}`);
      });
      params.sort();
      return host + url.pathname + (params.length ? `?${params.join('&')}` : '');
    } catch (e) {
      return null;
    }
  }

  function resumeStoreKey(key) {
    return RESUME_PREFIX + hashString(key);
  }

  function isResumeCandidate(media) {
    if (!media || media.tagName !== 'VIDEO') return false;
    if (!settings.resumeEnabled || isFeatureDisabled('resume')) return false;
    const duration = media.duration;
    return isFinite(duration) && duration >= RESUME_MIN_DURATION;
  }

  function createResumeState(media) {
    const key = getResumeKey();
    if (!key) return null;
    const state = { key, src: media.currentSrc, lastSave: 0 };
    resumeStates.set(media, state);
    return state;
  }

  function saveResumePosition(media, force) {
    // Пока висит предложение, старую позицию не затираем: человек мог начать с начала и всё ещё хочет вернуться
    if (resumePrompt && resumePrompt.media === media) return;
    if (!isResumeCandidate(media)) return;

    let state = resumeStates.get(media);
    if (!state) state = createResumeState(media);
    if (!state) return;
    // Адрес или источник уже сменились (например, страница перешла к другому видео), но плеер ещё не перезагрузился
    if (state.key !== getResumeKey() || state.src !== media.currentSrc) return;

    const now = Date.now();
    if (!force && now - state.lastSave < RESUME_SAVE_INTERVAL_MS) return;

    const time = media.currentTime;
    const duration = media.duration;
    if (!isFinite(time) || time < 0) return;
    state.lastSave = now;

    const storeKey = resumeStoreKey(state.key);
    if (time >= duration - RESUME_END_MARGIN) {
      removeStorageKeys([storeKey]);
      return;
    }
    if (time < RESUME_MIN_POSITION) return;

    setStorageData({
      [storeKey]: { k: state.key, t: Math.floor(time), d: Math.round(duration), ts: now }
    });
    scheduleResumePrune();
  }

  function forgetResumePosition(media) {
    const state = resumeStates.get(media);
    if (!state) return;
    removeStorageKeys([resumeStoreKey(state.key)]);
  }

  // Старые и лишние записи чистим редко: для этого приходится читать всё хранилище
  function scheduleResumePrune() {
    if (resumePruneScheduled) return;
    resumePruneScheduled = true;
    if (Math.random() > 0.05) return;
    setTimeout(async () => {
      const all = await getStorageData(null);
      const now = Date.now();
      const entries = Object.keys(all)
        .filter(k => k.startsWith(RESUME_PREFIX))
        .map(k => ({ k, ts: (all[k] && all[k].ts) || 0 }));
      const stale = entries.filter(e => now - e.ts > RESUME_TTL_MS);
      const fresh = entries.filter(e => now - e.ts <= RESUME_TTL_MS).sort((a, b) => b.ts - a.ts);
      const toRemove = stale.concat(fresh.slice(RESUME_MAX_ENTRIES)).map(e => e.k);
      removeStorageKeys(toRemove);
    }, 3000);
  }

  function hideResumePrompt(media) {
    if (!resumePrompt) return;
    if (media && resumePrompt.media !== media) return;
    const p = resumePrompt;
    resumePrompt = null;
    clearTimeout(p.timer);
    p.el.style.opacity = '0';
    p.el.style.pointerEvents = 'none';
    setTimeout(() => p.el.remove(), 250);
  }

  function acceptResume() {
    const p = resumePrompt;
    if (!p) return;
    const media = p.media;
    const time = p.time;
    hideResumePrompt();
    if (!media || !media.isConnected) return;
    const duration = getMediaDuration(media);
    const target = duration > 0 ? Math.min(time, Math.max(0, duration - 1)) : time;
    // Через seekTo, поэтому Ctrl + Z вернёт на прежнее место
    seekTo(media, target);
    showIndicator(tr('resume.continued', formatResumeTime(target)));
  }

  // Полоска отсчёта: плавно сужается до конца показа
  function startResumeBar(p) {
    const remaining = Math.max(0, p.endsAt - Date.now());
    p.bar.style.transition = 'none';
    p.bar.style.width = `${(remaining / p.totalMs) * 100}%`;
    void p.bar.offsetWidth;
    p.bar.style.transition = `width ${remaining}ms linear`;
    p.bar.style.width = '0%';
  }

  function showResumePrompt(media, time) {
    hideResumePrompt();

    const totalMs = getResumePromptMs();
    const el = document.createElement('div');
    el.id = 'custom-resume-prompt';
    el.dir = overlayDir();
    Object.assign(el.style, {
      position: 'fixed',
      left: '20px',
      bottom: '80px',
      zIndex: '2147483647',
      display: 'flex',
      alignItems: 'center',
      gap: '12px',
      boxSizing: 'border-box',
      padding: '10px 12px 13px 16px',
      borderRadius: '10px',
      overflow: 'hidden',
      backgroundColor: settings.bgColorRgba,
      color: settings.textColor,
      fontSize: `${settings.fontSize}px`,
      fontWeight: '600',
      lineHeight: '1.2',
      fontFamily: getOverlayFontFamily('system-ui, sans-serif'),
      boxShadow: '0 4px 12px rgba(0, 0, 0, 0.4)',
      border: '1px solid rgba(255, 255, 255, 0.2)',
      pointerEvents: 'auto',
      opacity: '0',
      transition: 'opacity 0.2s ease'
    });

    const label = document.createElement('span');
    label.textContent = tr('resume.stopped_at', formatResumeTime(time));
    label.style.cssText = 'white-space:nowrap;';

    const goBtn = document.createElement('button');
    goBtn.type = 'button';
    goBtn.textContent = tr('resume.return');
    goBtn.style.cssText = 'all:unset;box-sizing:border-box;display:inline-block;cursor:pointer;padding:4px 12px;' +
      'border-radius:6px;border:1px solid rgba(255,255,255,0.35);background:rgba(255,255,255,0.18);' +
      'font:inherit;color:inherit;white-space:nowrap;';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '✕';
    closeBtn.setAttribute('aria-label', tr('common.close'));
    closeBtn.style.cssText = 'all:unset;box-sizing:border-box;display:inline-block;cursor:pointer;padding:2px 6px;' +
      'border-radius:6px;font:inherit;color:inherit;opacity:0.7;';

    goBtn.addEventListener('mouseenter', () => { goBtn.style.background = 'rgba(255,255,255,0.32)'; });
    goBtn.addEventListener('mouseleave', () => { goBtn.style.background = 'rgba(255,255,255,0.18)'; });
    closeBtn.addEventListener('mouseenter', () => { closeBtn.style.opacity = '1'; });
    closeBtn.addEventListener('mouseleave', () => { closeBtn.style.opacity = '0.7'; });

    goBtn.addEventListener('click', (e) => { e.preventDefault(); acceptResume(); });
    closeBtn.addEventListener('click', (e) => { e.preventDefault(); hideResumePrompt(); });
    // Клики по плашке не должны доходить до плеера страницы (иначе он поставит паузу)
    ['mousedown', 'mouseup', 'click', 'dblclick', 'pointerdown', 'pointerup', 'touchstart', 'touchend'].forEach((evt) => {
      el.addEventListener(evt, (e) => e.stopPropagation());
    });

    const bar = document.createElement('div');
    bar.style.cssText = 'position:absolute;left:0;bottom:0;height:3px;width:100%;background:currentColor;opacity:0.5;';

    el.append(label, goBtn, closeBtn, bar);

    const container = document.fullscreenElement || document.body || document.documentElement;
    if (!container) return;
    container.appendChild(el);

    const p = { el, bar, media, time, totalMs, endsAt: Date.now() + totalMs, timer: null };
    p.timer = setTimeout(() => hideResumePrompt(), totalMs);
    resumePrompt = p;

    requestAnimationFrame(() => {
      el.style.opacity = '1';
      startResumeBar(p);
    });
  }

  document.addEventListener('fullscreenchange', () => {
    if (!resumePrompt) return;
    const container = document.fullscreenElement || document.body || document.documentElement;
    if (container && resumePrompt.el.parentElement !== container) {
      container.appendChild(resumePrompt.el);
      startResumeBar(resumePrompt);
    }
  });

  async function offerResume(media, state) {
    if (resumeLastOffer.get(media) === state.key) return;
    resumeLastOffer.set(media, state.key);

    const storeKey = resumeStoreKey(state.key);
    const data = await getStorageData(storeKey);
    const entry = data && data[storeKey];
    if (!entry || entry.k !== state.key) return;
    if (Date.now() - (entry.ts || 0) > RESUME_TTL_MS) {
      removeStorageKeys([storeKey]);
      return;
    }

    // Даём странице время самой встать на нужное место (например, YouTube сам продолжает просмотр)
    await sleep(700);
    if (resumeStates.get(media) !== state || !media.isConnected) return;
    if (!isResumeCandidate(media)) return;

    const duration = media.duration;
    if (Math.abs(duration - entry.d) > 3) return; // под этим адресом уже другое видео
    if (!(entry.t >= RESUME_MIN_POSITION) || entry.t >= duration - RESUME_END_MARGIN) return;
    if (media.currentTime >= entry.t - 5) return; // уже на этом месте или дальше

    showResumePrompt(media, entry.t);
  }

  function startResumeSession(media) {
    hideResumePrompt(media);
    resumeStates.delete(media);
    if (!isResumeCandidate(media)) return;
    const state = createResumeState(media);
    if (state) offerResume(media, state);
  }

  // Плашка закрывается сама, когда видео доходит до сохранённого места
  function checkResumePrompt(media) {
    const p = resumePrompt;
    if (p && p.media === media && media.currentTime >= p.time - 3) hideResumePrompt(media);
  }

  function attachResumeTracking(media) {
    if (media.tagName !== 'VIDEO') return;

    const reset = () => {
      resumeStates.delete(media);
      hideResumePrompt(media);
    };
    media.addEventListener('loadstart', reset, true);
    media.addEventListener('emptied', reset, true);
    media.addEventListener('loadedmetadata', () => startResumeSession(media), true);
    media.addEventListener('timeupdate', () => {
      resumeActiveMedia = media;
      checkResumePrompt(media);
      saveResumePosition(media, false);
    }, true);
    media.addEventListener('pause', () => saveResumePosition(media, true), true);
    media.addEventListener('ended', () => forgetResumePosition(media), true);

    if (media.readyState >= 1) startResumeSession(media);
  }

  const flushResumePosition = () => {
    if (resumeActiveMedia) saveResumePosition(resumeActiveMedia, true);
  };
  window.addEventListener('pagehide', flushResumePosition, true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushResumePosition();
  });

  // ===== Фильтры видео =====
  // Фильтры вешаются на сам <video> через CSS (filter и scale), поэтому действуют сразу на все видео страницы.
  // Свои значения сайта (filterSiteValues) важнее общих (filterValues). Включает и выключает всё filterOn
  const filterOriginals = new WeakMap(); // элемент -> inline-стиль, который был до нас
  const filterObservers = new WeakMap(); // элемент -> наблюдатель за style (сайт мог затереть наши свойства)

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

  // Оттенок выбранного цвета (0-360) = на сколько градусов поворачиваем цвета картинки.
  // Красный даёт 0 (без изменений), зелёный 120, синий 240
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

  function isFilterNeutral(v) {
    return !buildFilterCss(v) && !v.flipH && !v.flipV;
  }

  function normalizeFilterHost(host) {
    return String(host || '').toLowerCase().replace(/^www\./, '');
  }

  // Какие значения действуют на этой странице: отдельные для сайта или общие.
  // Для видео во фрейме учитываем и сайт, на котором оно встроено
  function getActiveFilterValues() {
    const hosts = [normalizeFilterHost(currentHost)];
    try {
      const origins = window.location.ancestorOrigins;
      if (origins && origins.length) hosts.push(normalizeFilterHost(new URL(origins[origins.length - 1]).hostname));
    } catch (e) { /* ignore */ }

    const sites = settings.filterSiteValues;
    if (sites && typeof sites === 'object') {
      let bestKey = null;
      let bestLen = 0;
      for (const key of Object.keys(sites)) {
        const k = normalizeFilterHost(key);
        if (!k || k.length <= bestLen) continue;
        if (hosts.some(h => h === k || h.endsWith('.' + k))) {
          bestKey = key;
          bestLen = k.length;
        }
      }
      if (bestKey) return normalizeFilterValues(sites[bestKey]);
    }
    return normalizeFilterValues(settings.filterValues);
  }

  function setFilterProp(el, prop, value, priority) {
    const current = el.style.getPropertyValue(prop);
    const currentPriority = el.style.getPropertyPriority(prop);
    if (value) {
      if (current !== value || currentPriority !== priority) el.style.setProperty(prop, value, priority);
    } else if (current) {
      el.style.removeProperty(prop);
    }
  }

  function applyFilterToElement(el, active, values) {
    if (!el || !el.style) return;
    const css = active && values ? buildFilterCss(values) : '';
    const sx = active && values && values.flipH ? -1 : 1;
    const sy = active && values && values.flipV ? -1 : 1;
    const scale = (sx !== 1 || sy !== 1) ? `${sx} ${sy}` : '';

    let orig = filterOriginals.get(el);
    if (!css && !scale && !orig) return;

    if (!orig) {
      orig = {
        filter: el.style.getPropertyValue('filter'),
        filterPriority: el.style.getPropertyPriority('filter'),
        scale: el.style.getPropertyValue('scale'),
        scalePriority: el.style.getPropertyPriority('scale')
      };
      filterOriginals.set(el, orig);
    }

    // Отражаем через scale, а не transform: так не трогаем собственные transform плеера
    if (css) setFilterProp(el, 'filter', css, 'important');
    else setFilterProp(el, 'filter', orig.filter, orig.filterPriority);
    if (scale) setFilterProp(el, 'scale', scale, 'important');
    else setFilterProp(el, 'scale', orig.scale, orig.scalePriority);

    if (css || scale) {
      ensureFilterObserver(el);
    } else {
      filterOriginals.delete(el);
      const obs = filterObservers.get(el);
      if (obs) {
        obs.disconnect();
        filterObservers.delete(el);
      }
    }
  }

  function ensureFilterObserver(el) {
    if (filterObservers.has(el) || typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => applyFilterToOne(el));
    obs.observe(el, { attributes: true, attributeFilter: ['style'] });
    filterObservers.set(el, obs);
  }

  function applyFilterToOne(el) {
    const active = !!settings.filterOn && !isFeatureDisabled('filters');
    applyFilterToElement(el, active, active ? getActiveFilterValues() : null);
  }

  function applyFiltersToAll() {
    const active = !!settings.filterOn && !isFeatureDisabled('filters');
    const values = active ? getActiveFilterValues() : null;
    for (const media of getAllMediaDeep(document)) {
      if (media.tagName === 'VIDEO') applyFilterToElement(media, active, values);
    }
    // Картинка реверса лежит поверх видео, фильтр нужен и ей
    const reverseCanvas = document.getElementById('custom-reverse-canvas');
    if (reverseCanvas) applyFilterToElement(reverseCanvas, active, values);
  }

  function toggleFilters() {
    const next = !settings.filterOn;
    settings.filterOn = next;
    setStorageData({ filterOn: next });
    applyFiltersToAll();
    if (!next) showIndicator(tr('filters.badge_off'));
    else if (isFilterNeutral(getActiveFilterValues())) showIndicator(tr('filters.badge_on_empty'));
    else showIndicator(tr('filters.badge_on'));
  }

  function matchesFilterCombo(e) {
    const combo = settings.filterToggleCombo;
    if (!combo || typeof combo !== 'object' || !combo.code || combo.code.startsWith('Mouse')) return false;
    return matchesCombo(e, combo);
  }

  function attachFilterTracking(media) {
    if (media.tagName !== 'VIDEO') return;
    applyFilterToOne(media);
    // Плеер мог пересоздать стиль при смене ролика
    const reapply = () => applyFilterToOne(media);
    media.addEventListener('loadedmetadata', reapply, true);
    media.addEventListener('playing', reapply, true);
  }

  // ===== Повтор отрезка =====
  // Панель слева снизу от видео: таймкоды начала и конца, мини-шкала для выделения мышью и галочка «Повторять».
  // Пока галочка стоит, видео при подходе к концу отрезка прыгает на его начало.
  // Крестик на панели повтор не останавливает: панель сворачивается в маленькую плашку с подсказкой, какой клавишей
  // повтор выключается (по умолчанию G, берётся из настроек). Плашку можно скрыть, а если у повтора нет клавиши,
  // вернуть её кнопкой в окне расширения
  const LOOP_MIN_LENGTH = 0.2;     // сек, короче отрезок делать нельзя
  const LOOP_DEFAULT_LENGTH = 10;  // сек, длина отрезка при открытии панели

  let loopPanel = null;    // { el, media, refs, hintTimer, lastHead, lastPos }
  let loopBadge = null;    // { el, lastPos }
  let loopState = null;    // { media, enabled, start, end, duration }
  let loopRuntime = null;  // { media, raf, interval, onEnded, onDuration }: работает, пока идёт повтор, даже без панели

  function clampLoop(n, min, max) {
    return Math.min(max, Math.max(min, n));
  }

  // 83 -> "1:23", 3725.5 -> "1:02:05.5"
  function formatLoopTime(sec) {
    const total = Math.max(0, Math.round(sec * 10) / 10);
    const whole = Math.floor(total);
    const tenth = Math.round((total - whole) * 10);
    const h = Math.floor(whole / 3600);
    const m = Math.floor((whole % 3600) / 60);
    const s = whole % 60;
    const pad = (n) => String(n).padStart(2, '0');
    const base = h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
    return tenth ? `${base}.${tenth}` : base;
  }

  // Понимает "83", "1:23", "1:02:03", "1:23.5" и запятую вместо точки. Не получилось: NaN
  function parseLoopTime(raw) {
    const text = String(raw == null ? '' : raw).trim().replace(',', '.');
    if (!text) return NaN;
    const parts = text.split(':');
    if (parts.length > 3) return NaN;
    let total = 0;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i].trim();
      const pattern = i === parts.length - 1 ? /^\d+(\.\d+)?$/ : /^\d+$/;
      if (!pattern.test(part)) return NaN;
      total = total * 60 + parseFloat(part);
    }
    return total;
  }

  // Приводит отрезок к допустимому: внутри видео и не короче минимума
  function fitLoopRange(start, end, duration) {
    let s = Math.round(start * 10) / 10;
    let e = Math.round(end * 10) / 10;
    if (duration > 0) {
      s = clampLoop(s, 0, Math.max(0, duration - LOOP_MIN_LENGTH));
      e = clampLoop(e, s + LOOP_MIN_LENGTH, duration);
      if (e - s < LOOP_MIN_LENGTH - 1e-9) s = Math.max(0, e - LOOP_MIN_LENGTH);
    } else {
      s = Math.max(0, s);
      e = Math.max(e, s + LOOP_MIN_LENGTH);
    }
    return { start: s, end: e };
  }

  function applyLoopRange(start, end) {
    if (!loopState) return;
    const fitted = fitLoopRange(start, end, getMediaDuration(loopState.media));
    loopState.start = fitted.start;
    loopState.end = fitted.end;
    updateLoopUi();
  }

  function showLoopHint(text) {
    const p = loopPanel;
    if (!p) return;
    p.refs.hint.textContent = text;
    p.refs.hint.style.display = text ? 'block' : 'none';
    clearTimeout(p.hintTimer);
    if (text) {
      p.hintTimer = setTimeout(() => {
        if (loopPanel === p) {
          p.refs.hint.textContent = '';
          p.refs.hint.style.display = 'none';
        }
      }, 3000);
    }
  }

  function updateLoopUi() {
    const p = loopPanel;
    const st = loopState;
    if (!p || !st) return;
    const r = p.refs;
    if (document.activeElement !== r.startInput) r.startInput.value = formatLoopTime(st.start);
    if (document.activeElement !== r.endInput) r.endInput.value = formatLoopTime(st.end);
    r.lenText.textContent = tr('loop.length', formatLoopTime(st.end - st.start));
    r.enabledBox.checked = st.enabled;
    r.closeBtn.title = st.enabled ? tr('loop.collapse_title') : tr('loop.close_panel');

    const duration = getMediaDuration(st.media);
    r.track.style.display = duration > 0 ? 'block' : 'none';
    if (duration > 0) {
      const a = (st.start / duration) * 100;
      const b = (st.end / duration) * 100;
      r.range.style.left = `${a}%`;
      r.range.style.width = `${Math.max(0, b - a)}%`;
      r.handleStart.style.left = `calc(${a}% - 5px)`;
      r.handleEnd.style.left = `calc(${b}% - 5px)`;
    }
  }

  function updateLoopPlayhead() {
    const p = loopPanel;
    if (!p) return;
    const duration = getMediaDuration(p.media);
    if (!duration) return;
    const pos = `${(clampLoop(p.media.currentTime / duration, 0, 1) * 100).toFixed(2)}%`;
    if (pos !== p.lastHead) {
      p.lastHead = pos;
      p.refs.playhead.style.left = pos;
    }
  }

  // Панель держится у левого нижнего угла видео, над панелью управления плеера
  function positionLoopPanel() {
    const p = loopPanel;
    if (!p) return;
    const rect = p.media.getBoundingClientRect();
    const usable = p.media.tagName === 'VIDEO' && rect.width > 120 && rect.height > 80 &&
      rect.bottom > 0 && rect.top < window.innerHeight;

    let width;
    let left;
    let bottom;
    if (usable) {
      width = clampLoop(rect.width - 24, 250, 440);
      left = rect.left + 12;
      bottom = window.innerHeight - Math.min(rect.bottom, window.innerHeight) + 56;
    } else {
      width = 400;
      left = 20;
      bottom = 80;
    }
    width = Math.min(width, window.innerWidth - 16);
    left = clampLoop(left, 8, Math.max(8, window.innerWidth - width - 8));
    bottom = clampLoop(bottom, 8, Math.max(8, window.innerHeight - p.el.offsetHeight - 8));

    const key = `${Math.round(left)}|${Math.round(bottom)}|${Math.round(width)}`;
    if (key === p.lastPos) return;
    p.lastPos = key;
    p.el.style.left = `${Math.round(left)}px`;
    p.el.style.bottom = `${Math.round(bottom)}px`;
    p.el.style.width = `${Math.round(width)}px`;
  }

  function checkLoopWrap() {
    const st = loopState;
    if (!st || !st.enabled) return;
    const media = st.media;
    if (media.paused || media.seeking || isReverseActive()) return;
    if (media.currentTime >= st.end) media.currentTime = st.start;
  }

  function loopTick() {
    const rt = loopRuntime;
    const st = loopState;
    if (!rt || !st) return;
    if (!st.media.isConnected) {
      stopLoopSession();
      return;
    }
    if (loopPanel) {
      positionLoopPanel();
      updateLoopPlayhead();
    }
    if (loopBadge) positionLoopBadge();
    checkLoopWrap();
    rt.raf = requestAnimationFrame(loopTick);
  }

  function setLoopEnabled(flag) {
    const st = loopState;
    if (!st) return;
    st.enabled = flag;
    if (flag) {
      const media = st.media;
      // Включили повтор, а видео вне отрезка: начинаем с начала отрезка
      if (media.currentTime < st.start || media.currentTime >= st.end) media.currentTime = st.start;
    }
    updateLoopUi();
    showIndicator(flag ? tr('loop.badge_on') : tr('loop.badge_off'));
  }

  function commitLoopInput(which) {
    const p = loopPanel;
    const st = loopState;
    if (!p || !st) return;
    const input = which === 'start' ? p.refs.startInput : p.refs.endInput;
    const value = parseLoopTime(input.value);
    const duration = getMediaDuration(st.media);

    let start = st.start;
    let end = st.end;
    let error = '';
    if (!isFinite(value) || value < 0) error = tr('loop.time_format_hint');
    else if (duration > 0 && value > duration + 0.001) error = tr('loop.video_total', formatLoopTime(duration));
    else {
      if (which === 'start') start = value;
      else end = value;
      if (end - start < LOOP_MIN_LENGTH) error = tr('loop.end_after_start');
    }

    if (error) {
      showLoopHint(error);
      input.style.borderColor = '#ff6b6b';
      setTimeout(() => { input.style.borderColor = 'rgba(255, 255, 255, 0.3)'; }, 1200);
      input.value = formatLoopTime(which === 'start' ? st.start : st.end);
      return;
    }
    showLoopHint('');
    applyLoopRange(start, end);
  }

  function setLoopFromCurrent(which) {
    const st = loopState;
    if (!st) return;
    const now = st.media.currentTime;
    if (which === 'start') {
      let end = st.end;
      // Начало ушло за конец: сохраняем длину отрезка
      if (end - now < LOOP_MIN_LENGTH) end = now + Math.max(LOOP_MIN_LENGTH, st.end - st.start);
      applyLoopRange(now, end);
    } else {
      if (now - st.start < LOOP_MIN_LENGTH) {
        showLoopHint(tr('loop.end_after_start'));
        return;
      }
      applyLoopRange(st.start, now);
    }
  }

  function buildLoopPanel(media) {
    const baseSize = Math.max(12, Math.round((parseFloat(settings.fontSize) || 16) * 0.8));
    const el = document.createElement('div');
    el.id = 'custom-loop-panel';
    el.dir = overlayDir();
    Object.assign(el.style, {
      position: 'fixed',
      zIndex: '2147483647',
      boxSizing: 'border-box',
      display: 'flex',
      flexDirection: 'column',
      gap: '8px',
      padding: '10px 12px',
      borderRadius: '10px',
      backgroundColor: settings.bgColorRgba,
      color: settings.textColor,
      fontSize: `${baseSize}px`,
      fontFamily: getOverlayFontFamily('system-ui, sans-serif'),
      lineHeight: '1.2',
      boxShadow: '0 4px 12px rgba(0, 0, 0, 0.4)',
      border: '1px solid rgba(255, 255, 255, 0.2)',
      pointerEvents: 'auto',
      userSelect: 'none',
      left: '20px',
      bottom: '80px',
      width: '400px'
    });

    const smallBtnCss = 'all:unset;box-sizing:border-box;display:inline-block;cursor:pointer;padding:3px 8px;' +
      'border-radius:5px;border:1px solid rgba(255,255,255,0.3);background:rgba(255,255,255,0.12);' +
      'font:inherit;color:inherit;white-space:nowrap;';
    const inputCss = 'all:unset;box-sizing:border-box;display:inline-block;width:76px;padding:3px 6px;' +
      'border-radius:5px;border:1px solid rgba(255,255,255,0.3);background:rgba(0,0,0,0.35);color:inherit;' +
      'font:inherit;text-align:center;user-select:text;cursor:text;';

    // Шапка: галочка, длина отрезка, крестик
    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;gap:10px;';
    const enabledLabel = document.createElement('label');
    enabledLabel.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:pointer;font-weight:600;white-space:nowrap;';
    const enabledBox = document.createElement('input');
    enabledBox.type = 'checkbox';
    enabledBox.style.cssText = 'margin:0;width:16px;height:16px;cursor:pointer;accent-color:#3b82f6;';
    const enabledText = document.createElement('span');
    enabledText.textContent = tr('loop.repeat_checkbox');
    enabledLabel.append(enabledBox, enabledText);
    const lenText = document.createElement('span');
    lenText.style.cssText = 'opacity:0.7;white-space:nowrap;';
    const spacer = document.createElement('span');
    spacer.style.cssText = 'flex:1;';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '✕';
    closeBtn.title = tr('loop.close_panel');
    closeBtn.style.cssText = 'all:unset;box-sizing:border-box;cursor:pointer;padding:2px 6px;border-radius:5px;font:inherit;color:inherit;opacity:0.7;';
    closeBtn.addEventListener('mouseenter', () => { closeBtn.style.opacity = '1'; });
    closeBtn.addEventListener('mouseleave', () => { closeBtn.style.opacity = '0.7'; });
    header.append(enabledLabel, lenText, spacer, closeBtn);

    // Таймкоды
    const makeTimeGroup = (label, which) => {
      const group = document.createElement('div');
      group.style.cssText = 'display:flex;align-items:center;gap:5px;';
      const text = document.createElement('span');
      text.textContent = label;
      text.style.cssText = 'opacity:0.85;';
      const input = document.createElement('input');
      input.type = 'text';
      input.setAttribute('inputmode', 'decimal');
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('spellcheck', 'false');
      input.style.cssText = inputCss;
      const nowBtn = document.createElement('button');
      nowBtn.type = 'button';
      nowBtn.textContent = tr('loop.now');
      nowBtn.title = tr('loop.now_title');
      nowBtn.style.cssText = smallBtnCss;
      group.append(text, input, nowBtn);

      input.addEventListener('focus', () => input.select());
      input.addEventListener('change', () => commitLoopInput(which));
      input.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          input.blur();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          if (loopState) input.value = formatLoopTime(which === 'start' ? loopState.start : loopState.end);
          input.blur();
        }
      });
      input.addEventListener('keyup', (e) => e.stopPropagation());
      input.addEventListener('keypress', (e) => e.stopPropagation());
      nowBtn.addEventListener('click', () => setLoopFromCurrent(which));
      return { group, input };
    };
    const timeRow = document.createElement('div');
    timeRow.style.cssText = 'display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;';
    const startGroup = makeTimeGroup(tr('loop.start'), 'start');
    const endGroup = makeTimeGroup(tr('loop.end'), 'end');
    timeRow.append(startGroup.group, endGroup.group);

    // Мини-шкала: тянем мышью, чтобы выделить отрезок
    const track = document.createElement('div');
    track.dir = 'ltr'; // шкала времени всегда слева направо
    track.style.cssText = 'position:relative;height:22px;margin:4px 5px 2px;border-radius:4px;background:rgba(255,255,255,0.2);cursor:pointer;touch-action:none;';
    const range = document.createElement('div');
    range.style.cssText = `position:absolute;top:0;bottom:0;background:${'rgba(59,130,246,0.7)'};cursor:grab;`;
    const playhead = document.createElement('div');
    playhead.style.cssText = 'position:absolute;top:0;bottom:0;width:2px;margin-left:-1px;background:#ffd54f;pointer-events:none;';
    const handleCss = 'position:absolute;top:-3px;width:10px;height:28px;border-radius:3px;background:#fff;box-shadow:0 0 3px rgba(0,0,0,0.6);cursor:ew-resize;';
    const handleStart = document.createElement('div');
    handleStart.style.cssText = handleCss;
    const handleEnd = document.createElement('div');
    handleEnd.style.cssText = handleCss;
    track.append(range, playhead, handleStart, handleEnd);

    const hint = document.createElement('div');
    hint.style.cssText = 'display:none;color:#ff8a80;font-size:0.9em;';

    el.append(header, timeRow, track, hint);

    const refs = {
      enabledBox, lenText, closeBtn,
      startInput: startGroup.input, endInput: endGroup.input,
      track, range, playhead, handleStart, handleEnd, hint
    };

    enabledBox.addEventListener('change', () => {
      setLoopEnabled(enabledBox.checked);
      enabledBox.blur(); // иначе фокус на галочке отключит горячие клавиши
    });
    closeBtn.addEventListener('click', () => dismissLoopPanel());

    // Клики по панели не должны доходить до плеера страницы
    ['mousedown', 'mouseup', 'click', 'dblclick', 'touchstart', 'touchend'].forEach((evt) => {
      el.addEventListener(evt, (e) => e.stopPropagation());
    });

    attachLoopTrackDrag(refs);
    return { el, refs };
  }

  function attachLoopTrackDrag(refs) {
    const track = refs.track;
    let drag = null; // { mode, anchor, startX, offset, length, moved }

    const timeAt = (e, duration) => {
      const rect = track.getBoundingClientRect();
      const ratio = rect.width > 0 ? clampLoop((e.clientX - rect.left) / rect.width, 0, 1) : 0;
      return ratio * duration;
    };

    track.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !loopState) return;
      const duration = getMediaDuration(loopState.media);
      if (!duration) return;
      e.preventDefault();
      e.stopPropagation();
      const t = timeAt(e, duration);
      drag = { mode: null, anchor: t, startX: e.clientX, offset: 0, length: loopState.end - loopState.start, moved: false };
      if (e.target === refs.handleStart) drag.mode = 'start';
      else if (e.target === refs.handleEnd) drag.mode = 'end';
      else if (e.target === refs.range) {
        drag.mode = 'move';
        drag.offset = t - loopState.start;
      }
      try { track.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });

    track.addEventListener('pointermove', (e) => {
      if (!drag || !loopState) return;
      const duration = getMediaDuration(loopState.media);
      if (!duration) return;
      if (!drag.mode) {
        if (Math.abs(e.clientX - drag.startX) < 3) return;
        drag.mode = 'new';
      }
      drag.moved = true;
      const t = timeAt(e, duration);
      let start = loopState.start;
      let end = loopState.end;
      if (drag.mode === 'start') {
        start = Math.min(t, end - LOOP_MIN_LENGTH);
      } else if (drag.mode === 'end') {
        end = Math.max(t, start + LOOP_MIN_LENGTH);
      } else if (drag.mode === 'move') {
        start = clampLoop(t - drag.offset, 0, Math.max(0, duration - drag.length));
        end = start + drag.length;
      } else {
        start = Math.min(drag.anchor, t);
        end = Math.max(drag.anchor, t);
      }
      applyLoopRange(start, end);
    });

    const finish = (e) => {
      if (!drag) return;
      // Простой клик без перетаскивания: ближайший край отрезка встаёт в эту точку
      if (!drag.mode && !drag.moved && loopState) {
        const duration = getMediaDuration(loopState.media);
        if (duration) {
          const t = drag.anchor;
          if (Math.abs(t - loopState.start) <= Math.abs(t - loopState.end)) applyLoopRange(Math.min(t, loopState.end - LOOP_MIN_LENGTH), loopState.end);
          else applyLoopRange(loopState.start, Math.max(t, loopState.start + LOOP_MIN_LENGTH));
        }
      }
      drag = null;
      try { track.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    };
    track.addEventListener('pointerup', finish);
    track.addEventListener('pointercancel', finish);
  }

  function startLoopRuntime(media) {
    const rt = { media, raf: 0, interval: 0, onEnded: null, onDuration: null };
    // Дошло до самого конца файла: плеер остановится, поэтому возвращаем на начало отрезка сами
    rt.onEnded = () => {
      if (!loopState || !loopState.enabled || loopState.media !== media) return;
      media.currentTime = loopState.start;
      const playing = media.play();
      if (playing && playing.catch) playing.catch(() => {});
    };
    // В том же плеере загрузилось другое видео: отрезок от прежнего уже не подходит
    rt.onDuration = () => {
      if (!loopState || !loopState.duration || !isFinite(media.duration)) return;
      if (Math.abs(media.duration - loopState.duration) > 1) stopLoopSession();
    };
    media.addEventListener('ended', rt.onEnded, true);
    media.addEventListener('durationchange', rt.onDuration, true);
    media.addEventListener('emptied', rt.onDuration, true);
    rt.raf = requestAnimationFrame(loopTick);
    // Когда вкладка скрыта, requestAnimationFrame не работает: подстраховываемся таймером
    rt.interval = setInterval(checkLoopWrap, 200);
    loopRuntime = rt;
  }

  // Клавиша, которой выключается повтор (пустая строка, если бинд убран) и её название для плашки
  function formatLoopKey(code) {
    if (code.startsWith('Mouse')) return tr('key.mouse', code.slice(5));
    if (code === 'KeyComma' || code === 'Comma') return '<';
    if (code === 'KeyPeriod' || code === 'Period') return '>';
    return code.replace('Key', '').replace('Digit', '').replace('Numpad', 'Num ');
  }

  function getLoopKeyLabel() {
    const code = settings.codeLoop;
    return code && typeof code === 'string' ? formatLoopKey(code) : '';
  }

  function buildLoopBadge() {
    const st = loopState;
    const baseSize = Math.max(12, Math.round((parseFloat(settings.fontSize) || 16) * 0.75));
    const el = document.createElement('div');
    el.id = 'custom-loop-badge';
    el.dir = overlayDir();
    Object.assign(el.style, {
      position: 'fixed',
      zIndex: '2147483647',
      boxSizing: 'border-box',
      display: 'flex',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: '4px 10px',
      padding: '6px 10px',
      borderRadius: '8px',
      backgroundColor: settings.bgColorRgba,
      color: settings.textColor,
      fontSize: `${baseSize}px`,
      fontFamily: getOverlayFontFamily('system-ui, sans-serif'),
      lineHeight: '1.2',
      boxShadow: '0 4px 12px rgba(0, 0, 0, 0.4)',
      border: '1px solid rgba(255, 255, 255, 0.2)',
      pointerEvents: 'auto',
      userSelect: 'none',
      left: '20px',
      bottom: '80px',
      width: 'max-content'
    });

    const btnCss = 'all:unset;box-sizing:border-box;display:inline-block;cursor:pointer;padding:2px 8px;' +
      'border-radius:5px;border:1px solid rgba(255,255,255,0.3);background:rgba(255,255,255,0.12);' +
      'font:inherit;color:inherit;white-space:nowrap;';
    const makeBtn = (text, title, onClick) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = text;
      btn.title = title;
      btn.style.cssText = btnCss;
      btn.addEventListener('click', onClick);
      return btn;
    };

    const label = document.createElement('span');
    label.style.cssText = 'font-weight:600;white-space:nowrap;';
    label.textContent = tr('loop.range', formatLoopTime(st.start), formatLoopTime(st.end));
    el.append(label);

    const keyLabel = getLoopKeyLabel();
    if (keyLabel) {
      const hint = document.createElement('span');
      hint.style.cssText = 'opacity:0.9;white-space:nowrap;';
      const key = document.createElement('span');
      key.textContent = keyLabel;
      key.style.cssText = 'padding:1px 6px;border-radius:4px;border:1px solid rgba(255,255,255,0.4);background:rgba(255,255,255,0.15);font-weight:600;';
      hint.append(key, document.createTextNode(' ' + tr('loop.turn_off_suffix')));
      el.append(hint);
    }

    el.append(makeBtn(tr('loop.panel_short'), tr('loop.panel_open_title'), () => {
      if (loopState) openLoopPanel(loopState.media);
    }));
    // Без клавиши выключить повтор можно только отсюда
    if (!keyLabel) {
      el.append(makeBtn(tr('loop.stop_short'), tr('loop.stop_title'), () => {
        stopLoopSession();
        showIndicator(tr('loop.badge_off'));
      }));
    }
    el.append(makeBtn('✕', tr('loop.hide_badge_title'), () => hideLoopBadge()));

    // Клики по плашке не должны доходить до плеера страницы
    ['mousedown', 'mouseup', 'click', 'dblclick', 'touchstart', 'touchend'].forEach((evt) => {
      el.addEventListener(evt, (e) => e.stopPropagation());
    });
    return el;
  }

  // Плашка стоит там же, где панель: у левого нижнего угла видео, над панелью управления плеера
  function positionLoopBadge() {
    const b = loopBadge;
    const st = loopState;
    if (!b || !st) return;
    const rect = st.media.getBoundingClientRect();
    const usable = st.media.tagName === 'VIDEO' && rect.width > 120 && rect.height > 80 &&
      rect.bottom > 0 && rect.top < window.innerHeight;

    let left;
    let bottom;
    let maxWidth;
    if (usable) {
      left = rect.left + 12;
      bottom = window.innerHeight - Math.min(rect.bottom, window.innerHeight) + 56;
      maxWidth = rect.width - 24;
    } else {
      left = 20;
      bottom = 80;
      maxWidth = 400;
    }
    maxWidth = Math.max(160, Math.min(maxWidth, window.innerWidth - 16));
    left = clampLoop(left, 8, Math.max(8, window.innerWidth - Math.min(b.el.offsetWidth, maxWidth) - 8));
    bottom = clampLoop(bottom, 8, Math.max(8, window.innerHeight - b.el.offsetHeight - 8));

    const key = `${Math.round(left)}|${Math.round(bottom)}|${Math.round(maxWidth)}`;
    if (key === b.lastPos) return;
    b.lastPos = key;
    b.el.style.left = `${Math.round(left)}px`;
    b.el.style.bottom = `${Math.round(bottom)}px`;
    b.el.style.maxWidth = `${Math.round(maxWidth)}px`;
  }

  // true — плашка на экране
  function showLoopBadge() {
    const st = loopState;
    if (!st || !st.enabled || loopPanel) return false;
    if (loopBadge) return true;
    const container = document.fullscreenElement || document.body || document.documentElement;
    if (!container) return false;

    const el = buildLoopBadge();
    loopBadge = { el, lastPos: '' };
    container.appendChild(el);
    positionLoopBadge();
    return true;
  }

  function hideLoopBadge() {
    const b = loopBadge;
    if (!b) return;
    loopBadge = null;
    b.el.remove();
  }

  function removeLoopPanel() {
    const p = loopPanel;
    if (!p) return;
    loopPanel = null;
    clearTimeout(p.hintTimer);
    p.el.remove();
  }

  // Полная остановка: убирает панель, плашку и сам повтор
  function stopLoopSession() {
    removeLoopPanel();
    hideLoopBadge();
    const rt = loopRuntime;
    loopRuntime = null;
    loopState = null;
    if (!rt) return;
    cancelAnimationFrame(rt.raf);
    clearInterval(rt.interval);
    rt.media.removeEventListener('ended', rt.onEnded, true);
    rt.media.removeEventListener('durationchange', rt.onDuration, true);
    rt.media.removeEventListener('emptied', rt.onDuration, true);
  }

  function openLoopPanel(media) {
    if (!media || isFeatureDisabled('loop')) return false;
    const container = document.fullscreenElement || document.body || document.documentElement;
    if (!container) return false;

    // Повтор уже идёт на этом видео (панель была свёрнута в плашку): открываем панель с прежним отрезком
    const resume = !!loopState && loopState.media === media && media.isConnected;
    const duration = getMediaDuration(media);
    if (!resume) {
      stopLoopSession();
      let start = Math.round(media.currentTime * 10) / 10;
      let end = start + LOOP_DEFAULT_LENGTH;
      if (duration > 0 && end > duration) {
        end = duration;
        start = Math.max(0, duration - LOOP_DEFAULT_LENGTH);
      }
      const fitted = fitLoopRange(start, end, duration);
      loopState = {
        media,
        enabled: false,
        start: fitted.start,
        end: fitted.end,
        duration: isFinite(media.duration) ? media.duration : 0
      };
      startLoopRuntime(media);
    }

    removeLoopPanel();
    hideLoopBadge();
    const { el, refs } = buildLoopPanel(media);
    loopPanel = { el, media, refs, hintTimer: null, lastHead: '', lastPos: '' };
    container.appendChild(el);

    if (!resume && duration === 0) showLoopHint(tr('loop.duration_unknown'));
    updateLoopUi();
    positionLoopPanel();
    updateLoopPlayhead();
    return true;
  }

  // Крестик на панели: если повтор идёт, он продолжается, а вместо панели остаётся плашка. Иначе закрываем всё
  function dismissLoopPanel() {
    if (!loopPanel) return;
    if (loopState && loopState.enabled) {
      removeLoopPanel();
      showLoopBadge();
    } else {
      stopLoopSession();
    }
  }

  // Горячая клавиша: пока панель открыта или повтор идёт, выключает всё, иначе открывает панель
  function toggleLoopPanel(media) {
    if (loopPanel || (loopState && loopState.enabled)) {
      const wasRunning = !!(loopState && loopState.enabled);
      stopLoopSession();
      if (wasRunning) showIndicator(tr('loop.badge_off'));
      return false;
    }
    return openLoopPanel(media);
  }

  document.addEventListener('fullscreenchange', () => {
    const container = document.fullscreenElement || document.body || document.documentElement;
    if (!container) return;
    if (loopPanel && loopPanel.el.parentElement !== container) container.appendChild(loopPanel.el);
    if (loopBadge && loopBadge.el.parentElement !== container) container.appendChild(loopBadge.el);
  });
  window.addEventListener('pagehide', () => stopLoopSession(), true);

  function attachMediaListeners(media) {
    if (media.dataset.speedControlAttached) return;
    media.dataset.speedControlAttached = "true";

    preloadOverlayFont();

    // Усиление громкости работает независимо от того, отключена ли на сайте скорость
    const syncVolume = () => {
      applyVolumeBoost(media);
      enforceSavedVolume(media);
    };
    ['loadstart', 'loadedmetadata', 'canplay', 'play', 'playing'].forEach(evt => {
      media.addEventListener(evt, syncVolume, true);
    });
    // Сразу после загрузки и старта плеер сам выставляет свою громкость: такие смены не считаем выбором человека
    ['loadstart', 'emptied', 'loadedmetadata', 'canplay', 'play'].forEach(evt => {
      media.addEventListener(evt, () => markVolumeSettling(media), true);
    });
    media.addEventListener('volumechange', () => onMediaVolumeChange(media), true);
    markVolumeSettling(media);
    syncVolume();

    attachResumeTracking(media);
    attachFilterTracking(media);

    if (isFeatureDisabled('speed')) return;

    const syncSpeed = () => {
      if (isInternalSettingRate || reverseSession || isFeatureDisabled('speed')) return;
      const expectedSpeed = getSavedSpeed();
      if (Math.abs(media.playbackRate - expectedSpeed) > 0.01) {
        forceSetSpeed(media, expectedSpeed);
      }
    };

    const targetSpeed = getSavedSpeed();
    forceSetSpeed(media, targetSpeed);

    if (settings.showIndicatorOnLoad) {
      showIndicator(`${targetSpeed.toFixed(2)}x`);
    }

    const eventsToListen = [
      'ratechange', 'play', 'playing', 'loadedmetadata', 
      'canplay', 'timeupdate', 'loadstart', 'durationchange', 'seeking'
    ];
    eventsToListen.forEach(evt => media.addEventListener(evt, syncSpeed, true));
  }

  let observerTimeout = null;
  const scanAndAttach = () => {
    const mediaElements = getAllMediaDeep(document);
    mediaElements.forEach(attachMediaListeners);
  };

  const observer = new MutationObserver(() => {
    if (observerTimeout) return;
    observerTimeout = setTimeout(() => {
      observerTimeout = null;
      scanAndAttach();
    }, 200);
  });

  const setupObserver = () => {
    const target = document.documentElement || document.body;
    if (target) {
      observer.observe(target, { childList: true, subtree: true });
      scanAndAttach();
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', setupObserver);
  } else {
    setupObserver();
  }

  // ===== Громкость колесом и клавишами =====
  // Есть два одинаковых блока настроек: «основная кнопка» (её нужно держать) и две кнопки «громче» / «тише».
  // По умолчанию: правая кнопка мыши + колесо вверх / вниз и Shift (левый или правый) + стрелка вверх / вниз.
  // Основной может быть кнопка мыши, клавиша или одни модификаторы (Shift, Ctrl, Alt). На «громче» и «тише»
  // можно назначить колесо вверх / вниз, клавишу или кнопку мыши, в любом порядке (например, поменять
  // направление колеса). Громкость идёт от 0 до 300%. До 100% меняется обычная громкость видео, выше 100%
  // включается усиление (Web Audio), как у ползунка в окне расширения. Работает и в полноэкранном режиме
  const DEFAULT_VOLUME_GROUPS = [
    { hold: { ctrl: false, shift: false, alt: false, code: 'Mouse2' }, up: 'WheelUp', down: 'WheelDown' },
    { hold: { ctrl: false, shift: true, alt: false, code: '' }, up: 'ArrowUp', down: 'ArrowDown' }
  ];
  const heldInputs = new Set();  // удерживаемые сейчас кнопки мыши ('Mouse2') и клавиши ('KeyV')
  let volumeWheelUsed = false;   // в текущем удержании колесо уже меняло громкость
  let volumeWheelAcc = 0;        // накопленная прокрутка тачпада
  let volumeWheelLastAt = 0;
  let suppressContextUntil = 0;  // до какого момента гасим контекстное меню после отпускания кнопки

  // Основная кнопка. Пустое сочетание значит "не задано" (бинд убран клавишей Esc в настройках):
  // весь блок выключен. Не сохранено ничего или мусор: берём стандартное
  function normalizeVolumeHold(value, fallback) {
    if (value && typeof value === 'object' && typeof value.code === 'string') {
      const hold = { ctrl: !!value.ctrl, shift: !!value.shift, alt: !!value.alt, code: value.code };
      return (hold.ctrl || hold.shift || hold.alt || hold.code) ? hold : null;
    }
    return fallback;
  }

  // Кнопка «громче» / «тише»: строка-код ('WheelUp', 'ArrowUp', 'Mouse3', 'KeyK'). Пустая строка значит "не задано"
  function normalizeVolumeTrigger(value, fallback) {
    return typeof value === 'string' ? value : fallback;
  }

  // Рабочие блоки (выключенные и пустые отбрасываем)
  function getVolumeGroups() {
    const defaults = DEFAULT_VOLUME_GROUPS;
    return [
      {
        hold: normalizeVolumeHold(settings.volumeWheelCombo, defaults[0].hold),
        up: normalizeVolumeTrigger(settings.volumeWheelUp, defaults[0].up),
        down: normalizeVolumeTrigger(settings.volumeWheelDown, defaults[0].down)
      },
      {
        hold: normalizeVolumeHold(settings.volumeKeysCombo, defaults[1].hold),
        up: normalizeVolumeTrigger(settings.volumeKeysUp, defaults[1].up),
        down: normalizeVolumeTrigger(settings.volumeKeysDown, defaults[1].down)
      }
    ].filter(group => group.hold && (group.up || group.down));
  }

  function isWheelTrigger(code) {
    return code === 'WheelUp' || code === 'WheelDown';
  }

  function getVolumeWheelStep() {
    const value = parseFloat(settings.volumeWheelStep);
    if (!isFinite(value) || value <= 0) return 5;
    return Math.min(100, Math.max(1, Math.round(value)));
  }

  function matchesComboModifiers(e, combo) {
    return !!combo.ctrl === e.ctrlKey && !!combo.shift === e.shiftKey && !!combo.alt === e.altKey;
  }

  // Основная кнопка сейчас зажата: модификаторы совпадают точно, а клавиша или кнопка мыши (если назначена) удерживается
  function isVolumeHoldActive(e, hold) {
    if (!matchesComboModifiers(e, hold)) return false;
    return !hold.code || heldInputs.has(hold.code);
  }

  // Что делает нажатая клавиша или кнопка мыши: { direction: +1 (громче) | -1 (тише), group } или null
  function getVolumeTriggerAction(e, triggerCode) {
    if (!triggerCode || isFeatureDisabled('volume')) return null;
    for (const group of getVolumeGroups()) {
      if (group.hold.code === triggerCode) continue;
      const direction = group.up === triggerCode ? 1 : (group.down === triggerCode ? -1 : 0);
      if (direction && isVolumeHoldActive(e, group.hold)) return { direction, group };
    }
    return null;
  }

  // Блок, у которого колесо назначено на громкость и основная кнопка сейчас зажата
  function getVolumeWheelGroup(e) {
    if (isFeatureDisabled('volume')) return null;
    for (const group of getVolumeGroups()) {
      if (!isWheelTrigger(group.up) && !isWheelTrigger(group.down)) continue;
      if (isVolumeHoldActive(e, group.hold)) return group;
    }
    return null;
  }

  // Плеер под курсором. В полноэкранном режиме курсор может быть над панелью плеера, которую мы не узнаём,
  // поэтому там подходит любое видео внутри полноэкранного элемента
  function getVolumeWheelMedia() {
    const media = getActiveMedia();
    if (!media) return null;
    if (isHoveringMediaOrPlayer()) return media;
    const fullscreenEl = document.fullscreenElement;
    if (fullscreenEl && (fullscreenEl === media || fullscreenEl.contains(media))) return media;
    return null;
  }

  // Нажатая кнопка мыши назначена на громкость (основной или как «громче» / «тише»), и курсор над плеером
  function isVolumeButtonOverPlayer(e) {
    if (e.button === 0 || isFeatureDisabled('volume')) return false;
    const code = 'Mouse' + e.button;
    const used = getVolumeGroups().some(group => {
      if (group.hold.code === code) return matchesComboModifiers(e, group.hold);
      return (group.up === code || group.down === code) && isVolumeHoldActive(e, group.hold);
    });
    return used && !!getVolumeWheelMedia();
  }

  function adjustVolumeBySteps(media, steps) {
    const canBoost = !unsupportedMedia.has(media) && getBoostSupport(media) !== false;
    const savedBoost = canBoost ? getSavedVolumeBoost() : 1;
    const base = media.muted ? 0 : clampNumber(media.volume, 0, 1);
    // Общая громкость = громкость плеера × усиление (в процентах)
    const current = Math.round(base * savedBoost * 100);
    const maxPercent = canBoost ? Math.round(MAX_VOLUME_BOOST * 100) : 100;
    let target = clampNumber(current + steps * getVolumeWheelStep(), 0, maxPercent);

    if (target <= 100) {
      if (savedBoost > 1) saveVolumeBoost(1);
      media.volume = target / 100;
    } else {
      media.volume = 1;
      saveVolumeBoost(target / 100);
    }
    // Запоминаем уровень для сайта, иначе плеер вернёт свою громкость при следующей загрузке страницы
    saveBaseVolume(media.volume);
    if (target > 0 && media.muted) media.muted = false;
    applyVolumeBoostToAll();
    enforceSavedVolumeToAll();

    let note = '';
    if (target > 100 && unsupportedMedia.has(media)) {
      // Страница уже подключила это видео к своему AudioContext: усилить звук не получилось
      saveVolumeBoost(1);
      target = 100;
      note = ' ' + tr('volume.suffix_unavailable');
    } else if (!canBoost && steps > 0 && current >= 100) {
      note = ' ' + tr('volume.suffix_unavailable');
    } else if (target > 100 && getVolumeStatus(media) === 'pending') {
      note = ' ' + tr('volume.suffix_click');
    }
    showIndicator(tr('indicator.volume', `${target}%${note}`));
  }

  function endVolumeHold(code) {
    heldInputs.delete(code);
    if (volumeWheelUsed && getVolumeGroups().some(group => group.hold.code === code)) {
      volumeWheelUsed = false;
      // На Windows контекстное меню открывается при отпускании правой кнопки. Раз колесо уже
      // меняло громкость, меню не нужно
      if (code.startsWith('Mouse')) suppressContextUntil = Date.now() + 500;
    }
  }

  function releaseAllHeld() {
    heldInputs.clear();
    volumeWheelUsed = false;
  }

  window.addEventListener('mousedown', (e) => {
    heldInputs.add('Mouse' + e.button);
    // Средняя кнопка включила бы автопрокрутку страницы
    if (e.button === 1 && isVolumeButtonOverPlayer(e)) e.preventDefault();
  }, true);

  window.addEventListener('mouseup', (e) => {
    // Кнопки мыши «Назад» и «Вперёд» не должны уводить со страницы
    if ((e.button === 3 || e.button === 4) && isVolumeButtonOverPlayer(e)) e.preventDefault();
    endVolumeHold('Mouse' + e.button);
  }, true);

  window.addEventListener('auxclick', (e) => {
    if ((e.button === 3 || e.button === 4) && isVolumeButtonOverPlayer(e)) e.preventDefault();
  }, true);

  window.addEventListener('keydown', (e) => {
    if (e.code) heldInputs.add(e.code);
  }, true);

  window.addEventListener('keyup', (e) => {
    if (e.code) endVolumeHold(e.code);
  }, true);

  // Если окно потеряло фокус, отпускание кнопки мы уже не увидим
  window.addEventListener('blur', releaseAllHeld);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') releaseAllHeld();
  });

  window.addEventListener('contextmenu', (e) => {
    // Если меню открылось, оно заберёт отпускание кнопки
    heldInputs.delete('Mouse2');
    if (volumeWheelUsed || Date.now() < suppressContextUntil) {
      suppressContextUntil = 0;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  }, true);

  window.addEventListener('wheel', (e) => {
    const group = getVolumeWheelGroup(e);
    if (!group) return;
    const media = getVolumeWheelMedia();
    if (!media) return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    volumeWheelUsed = true;

    if (e.deltaY === 0) return;
    const direction = e.deltaY < 0 ? 1 : -1; // физическое направление колеса: вверх = 1
    const now = performance.now();
    if (now - volumeWheelLastAt > 400) volumeWheelAcc = 0;
    volumeWheelLastAt = now;

    let steps;
    if (e.deltaMode !== 0 || Math.abs(e.deltaY) >= 50) {
      // Колесо мыши: один щелчок — один шаг
      volumeWheelAcc = 0;
      steps = direction;
    } else {
      // Тачпад и плавная прокрутка дают много мелких событий: копим до целого щелчка
      volumeWheelAcc += -e.deltaY;
      steps = Math.trunc(volumeWheelAcc / 100);
      volumeWheelAcc -= steps * 100;
    }
    if (steps === 0) return;
    // Что назначено на это направление колеса: «громче» (+1), «тише» (-1) или ничего
    const wheelCode = steps > 0 ? 'WheelUp' : 'WheelDown';
    const sign = group.up === wheelCode ? 1 : (group.down === wheelCode ? -1 : 0);
    if (sign) adjustVolumeBySteps(media, Math.abs(steps) * sign);
  }, { passive: false, capture: true });

  window.addEventListener('wheel', (e) => {
    if (e.ctrlKey && !isFeatureDisabled('speed')) {
      const media = getActiveMedia();
      if (!media) return;

      e.preventDefault();
      e.stopPropagation();

      let currentRate = getUserSpeed(media);
      const step = parseFloat(settings.speedStep) || 0.1;

      if (e.deltaY < 0) {
        currentRate += step;
      } else {
        currentRate -= step;
      }

      setMediaSpeed(media, currentRate, true);
    }
  }, { passive: false, capture: true });

  window.addEventListener('click', (e) => {
    if (e.ctrlKey && e.button === 0 && !isFeatureDisabled('speed')) {
      const media = getActiveMedia();
      if (!media) return;

      e.preventDefault();
      e.stopPropagation();

      setMediaSpeed(media, getResetSpeed(), true);
    }
  }, true);

  function matchesCombo(e, combo) {
    if (!combo) return false;
    if (typeof combo === 'string') {
      return !!combo && e.code === combo;
    }
    // Пустое сочетание значит "не задано" (бинд убран клавишей Esc в настройках): оно не срабатывает никогда
    if (!combo.ctrl && !combo.shift && !combo.alt && !combo.code) return false;
    const ctrlMatch = combo.ctrl === e.ctrlKey;
    const shiftMatch = combo.shift === e.shiftKey;
    const altMatch = combo.alt === e.altKey;
    const codeMatch = combo.code ? combo.code === e.code : true;
    return ctrlMatch && shiftMatch && altMatch && codeMatch;
  }

  // Символ для ввода скорости. Смотрим на физическую клавишу (e.code), а не на букву: так работает
  // на любой раскладке. Разделителем считаются клавиши «,» «.» «/» и точка на нумпаде.
  // Slash нужен, потому что на русской раскладке точка стоит именно на нём.
  // NumpadDivide (деление на нумпаде) разделителем не считается
  function convertCodeToChar(e) {
    const code = e.code || '';
    const digit = /^(?:Digit|Numpad)(\d)$/.exec(code);
    if (digit) return digit[1];
    if (code === 'Period' || code === 'Comma' || code === 'Slash' || code === 'NumpadDecimal') return '.';
    // Запасной вариант для виртуальных клавиатур, где code пустой
    if (!code && (e.key === '.' || e.key === ',')) return '.';
    return '';
  }

  function extractDigitFromKey(e) {
    const mode = settings.digitSeekMode || 'both';
    if (mode === 'disabled') return null;

    if ((mode === 'digits' || mode === 'both') && e.code.startsWith('Digit')) {
      const num = parseInt(e.code.replace('Digit', ''), 10);
      return !isNaN(num) ? num : null;
    }
    if ((mode === 'numpad' || mode === 'both') && e.code.startsWith('Numpad') && e.code.length === 7) {
      const num = parseInt(e.code.replace('Numpad', ''), 10);
      return !isNaN(num) ? num : null;
    }
    return null;
  }

  function isTimecodeModifierActive(e) {
    const mod = settings.timecodeModifier;
    if (!mod) return e.altKey;
    if (typeof mod === 'string') {
      if (mod === 'Alt') return e.altKey;
      if (mod === 'Control') return e.ctrlKey;
      if (mod === 'Shift') return e.shiftKey;
      return e.altKey;
    }
    return matchesCombo(e, mod);
  }

  // Элемент в фокусе с учётом теневого DOM: поле ввода может быть спрятано внутри веб-компонента
  function getDeepActiveElement() {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    return el;
  }

  // Эти виды input текст не принимают (кнопки, флажки, ползунки)
  const NON_TEXT_INPUT_TYPES = new Set(['button', 'checkbox', 'radio', 'range', 'submit', 'reset', 'image', 'file', 'color', 'hidden']);

  // В элемент можно печатать текст
  function isTextEditingElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') return !NON_TEXT_INPUT_TYPES.has((el.getAttribute('type') || 'text').toLowerCase());
    if (el.isContentEditable) return true;
    const role = el.getAttribute('role');
    return role === 'textbox' || role === 'searchbox';
  }

  function isInputFocused() {
    const activeEl = getDeepActiveElement();
    if (!activeEl) return false;
    return activeEl.tagName === 'INPUT' ||
           isTextEditingElement(activeEl) ||
           activeEl.getAttribute('contenteditable') === 'true';
  }

  // true — клавишу оставляем странице: человек печатает, а не управляет плеером.
  // Вызывается, только когда в фокусе поле ввода
  function shouldIgnoreKeyWhileTyping(e) {
    // Ввод через IME (китайский, японский, корейский): это всегда набор текста
    if (e.isComposing || e.keyCode === 229) return true;

    // Ctrl, Alt, Cmd дают сочетания, а не текст. Исключение AltGr: на многих раскладках он сообщает
    // Ctrl + Alt сразу, но им именно печатают символы
    const altGraph = typeof e.getModifierState === 'function' && e.getModifierState('AltGraph');
    if ((e.ctrlKey || e.altKey || e.metaKey) && !altGraph) return false;

    // Курсор должен быть над плеером
    if (!isHoveringMediaOrPlayer()) return true;

    // Ползунок или флажок: печатать туда нельзя, достаточно того, что курсор над плеером
    if (!isTextEditingElement(getDeepActiveElement())) return false;

    // Только что печатали: курсор над плеером тут случайность
    const now = performance.now();
    if (now - lastTypingAt < TYPING_GUARD_MS) return true;

    // Человек недавно сам обратился к плееру (мышь или предыдущая горячая клавиша)?
    return now - Math.max(lastPointerActivityAt, lastHotkeyAt) > HOVER_INTENT_MS;
  }

  // Конец набора скорости. Сначала снимаем режим, чтобы клавиши сразу вернулись к обычным действиям,
  // потом убираем плашку ввода и (если нужно) применяем набранную скорость
  function endDirectInput(media, apply) {
    clearTimeout(speedInputTimer);
    speedInputTimer = null;
    if (!isDirectInputActive) return;
    const buffer = speedInputBuffer;
    speedInputBuffer = "";
    isDirectInputActive = false;
    hideIndicator();
    if (apply && media) {
      const parsedSpeed = parseFloat(buffer);
      if (!isNaN(parsedSpeed)) setMediaSpeed(media, parsedSpeed, true);
    }
  }

  function resetSpeedInputTimer(media) {
    clearTimeout(speedInputTimer);
    speedInputTimer = setTimeout(() => endDirectInput(media, true), 1200);
  }

  // Страница закрывается или вкладка скрылась: набор скорости сбрасываем, ничего не применяя
  window.addEventListener('pagehide', () => endDirectInput(null, false), true);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') endDirectInput(null, false);
  });

  function resetTimecodeTimer(media) {
    clearTimeout(timecodeTimer);
    timecodeTimer = setTimeout(() => {
      const totalSec = parseTimecodeBufferToSeconds(timecodeBuffer);
      if (media) {
        const duration = getMediaDuration(media);
        const targetTime = duration > 0 ? Math.min(duration, totalSec) : totalSec;
        seekTo(media, targetTime);

        const hrs = Math.floor(targetTime / 3600);
        const mins = Math.floor((targetTime % 3600) / 60);
        const secs = Math.floor(targetTime % 60);
        const formatted = hrs > 0 
          ? `${hrs}:${String(mins).padStart(2,'0')}:${String(secs).padStart(2,'0')}`
          : `${mins}:${String(secs).padStart(2,'0')}`;

        showIndicator(tr('indicator.seek_to', formatted));
      }
      timecodeBuffer = "";
      isTimecodeInputActive = false;
      hideTimecodeOverlay();
    }, 2000);
  }

  function handleMouseHotkey(e) {
    if (isInputFocused() && !isHoveringMediaOrPlayer()) return;

    const media = getActiveMedia();
    if (!media) return;

    const mouseCode = 'Mouse' + e.button;
    const { backSec, fwdSec } = getRewindSecs();

    // Громкость кнопкой мыши («громче» / «тише» назначены на кнопку мыши): только на нажатие, иначе
    // событие auxclick после отпускания сработало бы второй раз
    if (e.type === 'mousedown') {
      const volumeAction = getVolumeTriggerAction(e, mouseCode);
      if (volumeAction) {
        e.preventDefault();
        e.stopPropagation();
        if (volumeAction.group.hold.code) volumeWheelUsed = true;
        adjustVolumeBySteps(media, volumeAction.direction);
        return;
      }
    }

    // Отмена перемотки кнопкой мыши (перехватываем только пока отмена доступна)
    const undoCombo = settings.undoRewindCombo;
    if (
      undoState && undoCombo && undoCombo.code === mouseCode && !isFeatureDisabled('rewind') &&
      !!undoCombo.ctrl === e.ctrlKey && !!undoCombo.shift === e.shiftKey && !!undoCombo.alt === e.altKey
    ) {
      e.preventDefault();
      e.stopPropagation();
      undoLastSeek();
      return;
    }

    if (settings.codeReverse === mouseCode && !isFeatureDisabled('reverse')) {
      e.preventDefault();
      e.stopPropagation();
      toggleReverse(media);
      return;
    }

    if (settings.codeLoop === mouseCode && !isFeatureDisabled('loop')) {
      e.preventDefault();
      e.stopPropagation();
      toggleLoopPanel(media);
      return;
    }

    const filterCombo = settings.filterToggleCombo;
    if (
      filterCombo && filterCombo.code === mouseCode && !isFeatureDisabled('filters') &&
      !!filterCombo.ctrl === e.ctrlKey && !!filterCombo.shift === e.shiftKey && !!filterCombo.alt === e.altKey
    ) {
      e.preventDefault();
      e.stopPropagation();
      toggleFilters();
      return;
    }

    if (settings.codeRewindBack === mouseCode && !isFeatureDisabled('rewind')) {
      e.preventDefault();
      e.stopPropagation();
      handleRewind(media, backSec, 'back');
      return;
    }

    if (settings.codeRewindForward === mouseCode && !isFeatureDisabled('rewind')) {
      e.preventDefault();
      e.stopPropagation();
      handleRewind(media, fwdSec, 'forward');
      return;
    }

    if (settings.customRewindBinds && Array.isArray(settings.customRewindBinds) && !isFeatureDisabled('rewind')) {
      for (const bind of settings.customRewindBinds) {
        if (bind.combo && bind.combo.code === mouseCode) {
          if (
            bind.combo.ctrl === e.ctrlKey &&
            bind.combo.shift === e.shiftKey &&
            bind.combo.alt === e.altKey
          ) {
            e.preventDefault();
            e.stopPropagation();
            const secs = bind.seconds || 0;
            if (secs < 0) {
              handleRewind(media, Math.abs(secs), 'back');
            } else if (secs > 0) {
              handleRewind(media, secs, 'forward');
            }
            return;
          }
        }
      }
    }

    if (settings.customSpeedBinds && Array.isArray(settings.customSpeedBinds) && !isFeatureDisabled('speed')) {
      for (const bind of settings.customSpeedBinds) {
        if (bind.combo && bind.combo.code === mouseCode) {
          if (
            bind.combo.ctrl === e.ctrlKey &&
            bind.combo.shift === e.shiftKey &&
            bind.combo.alt === e.altKey
          ) {
            e.preventDefault();
            e.stopPropagation();
            setMediaSpeed(media, bind.speed, true);
            return;
          }
        }
      }
    }
  }

  window.addEventListener('auxclick', handleMouseHotkey, true);
  window.addEventListener('mousedown', (e) => {
    if (e.button !== 0) {
      handleMouseHotkey(e);
    }
  }, true);

  function onHotkeyKeydown(e) {
    const media = getActiveMedia();
    if (!media) return;

    // Печатаем в панели повтора (таймкоды): горячие клавиши расширения не трогаем
    if (loopPanel && loopPanel.el.contains(document.activeElement)) return;

    // Идёт набор скорости или таймкода (его начали сочетанием с Ctrl / Alt): следующие цифры принадлежат ему
    const inputSessionActive = isDirectInputActive || isTimecodeInputActive;
    if (!inputSessionActive && isInputFocused() && shouldIgnoreKeyWhileTyping(e)) {
      return;
    }

    // Идёт набор скорости (на экране плашка «Ввод: …x»). Пока он идёт, цифры и точка принадлежат вводу
    // и перекрывают любые другие действия этих клавиш: покадровую перемотку (Б, Ю, запятая, точка),
    // строку поиска на сайте (слэш) и так далее. Точку забираем только пока её ещё нет в числе:
    // после первой точки эти клавиши снова работают как обычно. Остальное возвращается, когда ввод закончился
    // (пауза 1.2 сек, уход со страницы)
    if (isDirectInputActive && !isFeatureDisabled('speed')) {
      // Backspace или Delete стирают последний набранный символ (если ошиблись при вводе).
      // Когда стёрт последний, ввод отменяется и ничего не применяется. Каждое нажатие стирает один символ,
      // автоповтор при удержании игнорируем. Смотрим на физическую клавишу (code), чтобы не перехватить
      // точку на нумпаде: при выключенном NumLock у неё key равен 'Delete'
      if (e.code === 'Backspace' || e.code === 'Delete') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (e.repeat) return;
        speedInputBuffer = speedInputBuffer.slice(0, -1);
        if (speedInputBuffer === '') {
          endDirectInput(media, false);
        } else {
          showIndicator(tr('indicator.speed_input', speedInputBuffer), true);
          resetSpeedInputTimer(media);
        }
        return;
      }

      const char = convertCodeToChar(e);
      const dotTaken = char === '.' && speedInputBuffer.includes('.');
      if (char !== '' && !dotTaken) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (e.repeat) return;
        speedInputBuffer += char;
        showIndicator(tr('indicator.speed_input', speedInputBuffer), true);
        resetSpeedInputTimer(media);
        return;
      }
    }

    // Отмена перемотки: перехватываем сочетание, только если есть что отменять.
    // Иначе Ctrl+Z остаётся страничным (например, отмена ввода в текстовом поле).
    if (undoState && !isFeatureDisabled('rewind') && matchesUndoCombo(e)) {
      if (!isInputFocused() || isHoveringMediaOrPlayer()) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        undoLastSeek();
        return;
      }
    }

    // Реверс: пока он включён, пауза, Esc и клавиши перемотки плеера останавливают его,
    // а клавиша реверса переключает
    if (isReverseActive() && ['Space', 'KeyK', 'Escape', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.code)) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      stopReverse('pause');
      return;
    }
    if (
      settings.codeReverse && e.code === settings.codeReverse &&
      !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !e.repeat &&
      !isFeatureDisabled('reverse')
    ) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      toggleReverse(media);
      return;
    }

    // Панель повтора отрезка (по умолчанию G)
    if (
      settings.codeLoop && e.code === settings.codeLoop && !e.repeat &&
      !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && !isFeatureDisabled('loop')
    ) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      toggleLoopPanel(media);
      return;
    }

    // Фильтры видео: вкл/выкл (по умолчанию Shift + F)
    if (!e.repeat && !isFeatureDisabled('filters') && matchesFilterCombo(e)) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      toggleFilters();
      return;
    }

    if (isTimecodeInputActive) {
      if (e.key === 'Backspace') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        timecodeBuffer = timecodeBuffer.slice(0, -1);
        if (timecodeBuffer === "") {
          clearTimeout(timecodeTimer);
          isTimecodeInputActive = false;
          hideTimecodeOverlay();
        } else {
          updateTimecodeOverlay();
          resetTimecodeTimer(media);
        }
        return;
      }

      if (e.key === 'Delete' || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        clearTimeout(timecodeTimer);
        timecodeBuffer = "";
        isTimecodeInputActive = false;
        hideTimecodeOverlay();
        return;
      }

      const digit = extractDigitFromKey(e);
      if (digit !== null) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        timecodeBuffer += String(digit);
        updateTimecodeOverlay();
        resetTimecodeTimer(media);
        return;
      }
    }

    const isModPressed = isTimecodeModifierActive(e);
    const digit = extractDigitFromKey(e);

    if (isModPressed && digit !== null && !isFeatureDisabled('timecode')) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      isTimecodeInputActive = true;
      timecodeBuffer = String(digit);
      updateTimecodeOverlay();
      resetTimecodeTimer(media);
      return;
    }

    // Пустая строка значит "не задано" (бинд убран): тогда эта клавиша ничего не делает
    const frameBackCode = typeof settings.codeFrameBack === 'string' ? settings.codeFrameBack : 'Comma';
    const isFrameBack = !!frameBackCode && ((e.code === frameBackCode) || 
                       (frameBackCode.includes('Comma') && (e.code === 'Comma' || e.code === 'KeyComma' || e.key === 'б' || e.key === 'Б' || e.key === '<')));

    const frameForwardCode = typeof settings.codeFrameForward === 'string' ? settings.codeFrameForward : 'Period';
    const isFrameForward = !!frameForwardCode && ((e.code === frameForwardCode) || 
                          (frameForwardCode.includes('Period') && (e.code === 'Period' || e.code === 'KeyPeriod' || e.key === 'ю' || e.key === 'Ю' || e.key === '>')));

    if ((isFrameBack || isFrameForward) && !isFeatureDisabled('rewind')) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const frameStep = 1 / 30;
      if (isFrameBack) {
        seekTo(media, Math.max(0, media.currentTime - frameStep));
        showIndicator(tr('indicator.frame_back'));
      } else {
        const duration = getMediaDuration(media);
        seekTo(media, Math.min(duration || Infinity, media.currentTime + frameStep));
        showIndicator(tr('indicator.frame_forward'));
      }
      return;
    }

    if (settings.customRewindBinds && Array.isArray(settings.customRewindBinds) && !isFeatureDisabled('rewind')) {
      for (const bind of settings.customRewindBinds) {
        if (matchesCombo(e, bind.combo)) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          const secs = bind.seconds || 0;
          if (secs < 0) {
            handleRewind(media, Math.abs(secs), 'back');
          } else if (secs > 0) {
            handleRewind(media, secs, 'forward');
          }
          return;
        }
      }
    }

    if (settings.customSpeedBinds && Array.isArray(settings.customSpeedBinds) && !isFeatureDisabled('speed')) {
      for (const bind of settings.customSpeedBinds) {
        if (matchesCombo(e, bind.combo)) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation();
          setMediaSpeed(media, bind.speed, true);
          return;
        }
      }
    }

    // Громкость с клавиатуры: основная кнопка + «громче» / «тише» (по умолчанию Shift, левый или правый,
    // + стрелка вверх / вниз; меняется на вкладке «Клавиши»). Шаг тот же, что у колеса. Стоит после
    // пользовательских биндов, чтобы они могли занять это сочетание. В текстовых полях не трогаем: там
    // Shift + стрелки выделяют текст. Удержание клавиши меняет громкость непрерывно
    if (!e.metaKey && !isInputFocused()) {
      const action = getVolumeTriggerAction(e, e.code);
      if (action) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        // Если основная кнопка — кнопка мыши, после отпускания не открываем контекстное меню
        if (action.group.hold.code) volumeWheelUsed = true;
        adjustVolumeBySteps(media, action.direction);
        return;
      }
    }

    const mainCombo = settings.directInputCombo || { ctrl: true, shift: true, alt: false, code: '' };

    if (!isDirectInputActive && matchesCombo(e, mainCombo) && !isFeatureDisabled('speed')) {
      const char = convertCodeToChar(e);
      if (char !== '' && char !== '.') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        isDirectInputActive = true;
        speedInputBuffer = char;
        showIndicator(tr('indicator.speed_input', speedInputBuffer), true);
        resetSpeedInputTimer(media);
        return;
      }
    }

    const { backSec, fwdSec } = getRewindSecs();

    if (settings.codeRewindBack && e.code === settings.codeRewindBack && !isFeatureDisabled('rewind')) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      handleRewind(media, backSec, 'back');
      return;
    } else if (settings.codeRewindForward && e.code === settings.codeRewindForward && !isFeatureDisabled('rewind')) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      handleRewind(media, fwdSec, 'forward');
      return;
    }

    if (!isModPressed && digit !== null && !isFeatureDisabled('digits')) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const percent = digit * 10;
      const duration = getMediaDuration(media);
      if (duration > 0) {
        seekTo(media, (duration * percent) / 100);
        showIndicator(tr('indicator.seek_percent', percent));
      } else if (media.duration && isFinite(media.duration)) {
        seekTo(media, (media.duration * percent) / 100);
        showIndicator(tr('indicator.seek_percent', percent));
      }
      return;
    }
  }

  window.addEventListener('keydown', (e) => {
    const wasPrevented = e.defaultPrevented;
    onHotkeyKeydown(e);
    // Расширение забрало клавишу: человек сейчас управляет плеером, и серии нажатий подряд
    // (скорость, перемотка) не нужно каждый раз сопровождать движением мыши
    if (!wasPrevented && e.defaultPrevented) lastHotkeyAt = performance.now();
  }, true);
})();