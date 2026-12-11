// Фоновый скрипт нужен только для языков: он кладёт тексты выбранного языка в хранилище, чтобы плашки на страницах
// (content.js) показывались на нужном языке, даже если окно расширения ещё ни разу не открывали.
importScripts('i18n.js');

async function syncLanguage() {
  try {
    const stored = await chrome.storage.local.get({ langCode: 'auto' });
    await I18N.use(stored.langCode);
    await I18N.syncStorage();
  } catch (e) {
    console.error('Языки:', e);
  }
}

// Установка и обновление (в том числе после правки файлов в папке lang и перезагрузки расширения), запуск браузера
chrome.runtime.onInstalled.addListener(syncLanguage);
chrome.runtime.onStartup.addListener(syncLanguage);

// Язык сменили в окне расширения
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.langCode) syncLanguage();
});
