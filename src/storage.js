const SHEET_COLUMNS = Object.freeze({
  Feedings: ['id', 'fed_at_utc', 'volume_ml', 'created_by', 'created_at_utc',
    'updated_at_utc', 'comment', 'source_update_id', 'deleted_at_utc'],
  Users: ['telegram_user_id', 'chat_id', 'display_name', 'notifications_enabled',
    'partner_updates_enabled', 'created_at_utc'],
  Settings: ['key', 'value'],
  ReminderDeliveries: ['reminder_key', 'feeding_id', 'revision', 'recipient_id',
    'scheduled_at_utc', 'status', 'attempts', 'sent_at_utc', 'last_error_code'],
  ProcessedUpdates: ['update_id', 'processed_at_utc', 'status']
});

function initializeSheets(spreadsheet) {
  // Check every existing sheet before changing any of them.
  for (const [name, columns] of Object.entries(SHEET_COLUMNS)) {
    const sheet = spreadsheet.getSheetByName(name);
    if (!sheet || !sheet.getLastRow()) continue;
    const header = sheet.getRange(1, 1, 1, columns.length).getValues()[0];
    if (header.some((value, index) => value !== columns[index]) ||
        sheet.getLastColumn() !== columns.length) {
      throw new Error('schema_mismatch_' + name);
    }
  }
  for (const [name, columns] of Object.entries(SHEET_COLUMNS)) {
    const sheet = spreadsheet.getSheetByName(name) || spreadsheet.insertSheet(name);
    if (!sheet.getLastRow()) {
      sheet.getRange(1, 1, 1, columns.length).setValues([columns]);
      sheet.setFrozenRows(1);
    }
  }
}

function sheetCell(value) {
  // A leading apostrophe stores strings literally, including a literal leading
  // apostrophe, numeric-looking IDs, timestamps and formula-like comments.
  return typeof value === 'string' && value !== '' ? "'" + value : value;
}

function sheetStore(openSpreadsheet) {
  const loaded = new Map();
  let spreadsheet;

  function table(name) {
    if (loaded.has(name)) return loaded.get(name);
    const columns = SHEET_COLUMNS[name];
    if (!spreadsheet) spreadsheet = openSpreadsheet();
    const sheet = spreadsheet.getSheetByName(name);
    if (!sheet) throw new Error('missing_sheet_' + name);
    const lastRow = sheet.getLastRow();
    const rows = lastRow < 2 ? [] : sheet.getRange(2, 1, lastRow - 1, columns.length).getValues();
    const indexed = new Map();
    for (const [index, values] of rows.entries()) {
      if (values[0] === '') continue;
      const row = Object.fromEntries(columns.map((key, i) => [key, values[i]]));
      indexed.set(values[0], { index: index + 2, row });
    }
    const value = { sheet, columns, indexed, next: Math.max(2, lastRow + 1) };
    loaded.set(name, value);
    return value;
  }

  return {
    list(name) {
      return Array.from(table(name).indexed.values(), item => item.row);
    },
    put(name, row) {
      const current = table(name);
      const key = row[current.columns[0]];
      const previous = current.indexed.get(key);
      const index = previous ? previous.index : current.next;
      if (index > current.sheet.getMaxRows()) {
        current.sheet.insertRowsAfter(current.sheet.getMaxRows(), 100);
      }
      current.sheet.getRange(index, 1, 1, current.columns.length)
        .setValues([current.columns.map(column => sheetCell(row[column] == null ? '' : row[column]))]);
      // Flush before saving state in PropertiesService or making Telegram requests.
      SpreadsheetApp.flush();
      if (!previous) current.next++;
      current.indexed.set(key, { index, row });
    },
    pruneProcessed(cutoff, limit) {
      const name = 'ProcessedUpdates';
      const current = table(name);
      const indexes = Array.from(current.indexed.values())
        .filter(({ row }) => Date.parse(row.processed_at_utc) < cutoff)
        .map(({ index }) => index).slice(0, limit).sort((a, b) => b - a);
      for (let i = 0; i < indexes.length;) {
        const last = indexes[i++];
        let count = 1;
        while (indexes[i] === last - count) { count++; i++; }
        current.sheet.deleteRows(last - count + 1, count);
      }
      if (indexes.length) SpreadsheetApp.flush();
      loaded.delete(name);
      return indexes.length === limit;
    }
  };
}

function stageUpdate(store, properties) {
  const writes = {};
  const dialogs = {};
  return {
    list(name) {
      const key = SHEET_COLUMNS[name][0];
      const result = new Map(store.list(name).map(row => [row[key], row]));
      for (const row of writes[name] || []) result.set(row[key], row);
      return [...result.values()];
    },
    put(name, row) {
      if (!writes[name]) writes[name] = [];
      writes[name].push(row);
    },
    getDialog(userId) {
      if (Object.prototype.hasOwnProperty.call(dialogs, userId)) return dialogs[userId];
      const raw = properties.getProperty('dialog_' + userId);
      return raw ? JSON.parse(raw) : null;
    },
    setDialog(userId, value) {
      dialogs[userId] = value;
    },
    plan() {
      return { writes, dialogs };
    }
  };
}

function applyPlan(store, properties, { writes, dialogs }) {
  for (const [name, rows] of Object.entries(writes)) {
    for (const row of rows) store.put(name, row);
  }
  for (const [userId, dialog] of Object.entries(dialogs)) {
    const key = 'dialog_' + userId;
    if (dialog === null) properties.deleteProperty(key);
    else properties.setProperty(key, JSON.stringify(dialog));
  }
}
