function botToken(properties) {
  const token = (properties.getProperty('BOT_TOKEN') || '').trim();
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error('missing_or_invalid_BOT_TOKEN');
  return token;
}

function allowedUsers(properties) {
  const ids = (properties.getProperty('ALLOWED_USER_IDS') || '').trim().split(/\s*,\s*/);
  if (ids.length !== 2 || new Set(ids).size !== 2 ||
      ids.some(id => !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))) {
    throw new Error('set_two_numeric_ALLOWED_USER_IDS');
  }
  return new Set(ids);
}

function gasApi(properties, onRequest = () => {}) {
  return telegramApi(botToken(properties), (url, options) => {
    onRequest();
    return UrlFetchApp.fetch(url, options);
  }, content => Utilities.newBlob(content, 'text/csv', 'zhrat-feedings.csv'));
}

function withScriptLock(work) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(100)) return 'lock_busy';
  try {
    return work();
  } finally {
    lock.releaseLock();
  }
}

function setup() {
  const result = withScriptLock(() => {
    const properties = PropertiesService.getScriptProperties();
    allowedUsers(properties);
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    if (!spreadsheet) throw new Error('open_bound_spreadsheet');
    const spreadsheetId = spreadsheet.getId();
    const previous = properties.getProperty('SPREADSHEET_ID');
    if (previous && previous !== spreadsheetId) throw new Error('unexpected_spreadsheet');

    const triggers = ScriptApp.getProjectTriggers().filter(trigger => trigger.getHandlerFunction() === 'tick');
    if (triggers.length > 1 || triggers.some(trigger => trigger.getEventType() !== ScriptApp.EventType.CLOCK)) {
      throw new Error('check_tick_triggers_manually');
    }
    const api = gasApi(properties);
    const name = checkPollingBot(api, (properties.getProperty('BOT_USERNAME') || '').trim().replace(/^@/, ''));
    initializeSheets(spreadsheet);
    const store = sheetStore(() => spreadsheet);
    const present = new Set(store.list('Settings').map(row => row.key));
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
      if (!present.has(key)) writeSetting(store, key, value);
    }
    api.setCommands();
    properties.setProperties({ SPREADSHEET_ID: spreadsheetId, BOT_USERNAME: name });
    properties.deleteProperty('nextReminderCheck');
    if (!properties.getProperty('nextProcessedPrune')) {
      properties.setProperty('nextProcessedPrune', String(Date.now() + DAY_MS));
    }
    properties.deleteProperty('identification');

    if (!triggers.length) ScriptApp.newTrigger('tick').timeBased().everyMinutes(1).create();
    if (!properties.getProperty('monitoring')) initializeMonitoring(properties);
    return 'setup_ok';
  });
  if (result === 'lock_busy') throw new Error('run_setup_again_tick_is_active');
  console.log(result);
}

function stopPolling() {
  const result = withScriptLock(() => {
    for (const trigger of ScriptApp.getProjectTriggers()) {
      if (trigger.getHandlerFunction() === 'tick' && trigger.getEventType() === ScriptApp.EventType.CLOCK) {
        ScriptApp.deleteTrigger(trigger);
      }
    }
    return 'polling_stopped';
  });
  console.log(result);
}

function beginIdentification() {
  const result = withScriptLock(() => {
    const properties = PropertiesService.getScriptProperties();
    if (properties.getProperty('SPREADSHEET_ID') ||
        ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === 'tick')) {
      throw new Error('identification_only_before_setup');
    }
    checkPollingBot(gasApi(properties), (properties.getProperty('BOT_USERNAME') || '').trim().replace(/^@/, ''));
    const code = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
    properties.setProperty('identification', JSON.stringify({ code, expires: Date.now() + 15 * MINUTE_MS }));
    // This short-lived challenge is intended for the owner's execution log.
    return 'Отправьте боту из личного чата: /identify ' + code;
  });
  console.log(result);
}

function showIdentification() {
  const result = withScriptLock(() => {
    const properties = PropertiesService.getScriptProperties();
    if (properties.getProperty('SPREADSHEET_ID') ||
        ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === 'tick')) {
      throw new Error('identification_only_before_setup');
    }
    const challenge = JSON.parse(properties.getProperty('identification') || 'null');
    if (!challenge || challenge.expires <= Date.now()) throw new Error('start_identification_again');
    const updates = gasApi(properties).getUpdates(0, 100);
    if (!Array.isArray(updates)) throw new Error('invalid_updates_response');
    const ids = new Set(updates.filter(update => update.message && update.message.text === '/identify ' + challenge.code)
      .map(update => privateIdentity(update.message)).filter(Boolean));
    return ids.size ? 'Подтверждённые сообщениями Telegram ID: ' + [...ids].join(', ') : 'Подходящих сообщений пока нет.';
  });
  console.log(result);
}
