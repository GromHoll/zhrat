function tick() {
  return withScriptLock(() => {
    const properties = PropertiesService.getScriptProperties();
    const started = Date.now();
    const monitoring = JSON.parse(properties.getProperty('monitoring') ?? 'null');
    let requests = 0;
    let result = 'error';
    try {
      const spreadsheetId = properties.getProperty('SPREADSHEET_ID');
      if (!spreadsheetId) throw new Error('run_setup_first');
      const dependencies = {
        allowed: allowedUsers(properties),
        api: gasApi(properties, () => { requests++; }),
        botName: properties.getProperty('BOT_USERNAME'),
        format: (time, zone, pattern) => Utilities.formatDate(new Date(time), zone, pattern),
        now: Date.now,
        log: message => console.warn(message)
      };
      result = pollingTick(sheetStore(() => SpreadsheetApp.openById(spreadsheetId)), properties, dependencies);
      return result;
    } catch (error) {
      console.error('tick_' + telegramErrorCode(error));
      // Keep Executions useful without returning Google/Telegram request details.
      throw new Error('tick_failed_' + telegramErrorCode(error));
    } finally {
      if (monitoring && started < monitoring.from + DAY_MS) {
        const elapsed = Date.now() - started;
        monitoring.runs++;
        monitoring.runtimeMs += elapsed;
        monitoring.maxMs = Math.max(elapsed, monitoring.maxMs);
        monitoring.requests += requests;
        if (result === 'error') monitoring.errors++;
        if (result === 'backlog') monitoring.backlog++;
        if (result === 'backoff') monitoring.backoff++;
        properties.setProperty('monitoring', JSON.stringify(monitoring));
      }
    }
  });
}

function initializeMonitoring(properties) {
  properties.setProperty('monitoring', JSON.stringify({
    from: Date.now(), runs: 0, runtimeMs: 0, maxMs: 0, requests: 0, errors: 0, backlog: 0, backoff: 0
  }));
}

function startMonitoring() {
  console.log(withScriptLock(() => {
    const properties = PropertiesService.getScriptProperties();
    if (!properties.getProperty('SPREADSHEET_ID')) throw new Error('run_setup_first');
    const existing = JSON.parse(properties.getProperty('monitoring') ?? 'null');
    if (existing && existing.from + DAY_MS > Date.now()) return 'monitoring_already_active';
    initializeMonitoring(properties);
    return 'monitoring_started';
  }));
}

function showMonitoring() {
  const properties = PropertiesService.getScriptProperties();
  const sample = JSON.parse(properties.getProperty('monitoring') ?? 'null');
  if (!sample) return console.log('monitoring_not_started');
  console.log(JSON.stringify({ ...sample, from: iso(sample.from), ends: iso(sample.from + DAY_MS),
    meanMs: sample.runs ? Math.round(sample.runtimeMs / sample.runs) : null,
    complete: Date.now() >= sample.from + DAY_MS }));
}
