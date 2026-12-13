const MINUTE_MS = 60000;
const DAY_MS = 86400000;
const DEFAULT_SETTINGS = Object.freeze({
  zone: 'Europe/Moscow',
  interval: 180,
  volumes: [60, 90, 120, 150],
  snooze: 15,
  repeat: false,
  schedule: { revision: 1, snoozeUntil: null }
});

function iso(time) {
  return new Date(time).toISOString();
}

function positiveInteger(value) {
  const number = /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function readSettings(store) {
  const settings = { ...DEFAULT_SETTINGS };
  for (const row of store.list('Settings')) {
    if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, row.key)) settings[row.key] = JSON.parse(row.value);
  }
  return settings;
}

function writeSetting(store, key, value) {
  store.put('Settings', { key, value: JSON.stringify(value) });
}

function reviseSchedule(store, settings, snoozeUntil = null) {
  writeSetting(store, 'schedule', { revision: settings.schedule.revision + 1, snoozeUntil });
}

function liveFeedings(store) {
  return store.list('Feedings').filter(row => !row.deleted_at_utc).sort((a, b) =>
    b.fed_at_utc.localeCompare(a.fed_at_utc) ||
    b.created_at_utc.localeCompare(a.created_at_utc) ||
    b.source_update_id - a.source_update_id
  );
}

function dueTime(latest, settings) {
  if (!latest) return null;
  return Math.max(Date.parse(latest.fed_at_utc) + settings.interval * MINUTE_MS,
    settings.schedule.snoozeUntil || 0);
}

function saveFeeding(store, context, { volume, time, comment = '' }) {
  const id = 'f' + context.messageDate.toString(36) + '_' + context.updateId.toString(36);
  const existing = store.list('Feedings').find(row => row.id === id && row.source_update_id === context.updateId);
  if (existing) return { row: existing, duplicate: false, alreadySaved: true };
  const rows = liveFeedings(store);
  const latest = rows[0];
  const duplicate = rows.some(row =>
    row.created_by !== context.userId && row.volume_ml === volume &&
    Math.abs(Date.parse(row.fed_at_utc) - time) <= 5 * MINUTE_MS
  );
  const row = {
    id,
    fed_at_utc: iso(time),
    volume_ml: volume,
    created_by: context.userId,
    created_at_utc: iso(context.now),
    updated_at_utc: iso(context.now),
    comment,
    source_update_id: context.updateId,
    deleted_at_utc: ''
  };
  store.put('Feedings', row);
  if (!latest || latest.id !== liveFeedings(store)[0].id) reviseSchedule(store, context.settings);
  return { row, duplicate };
}

function changeFeeding(store, context, original, changes) {
  const before = liveFeedings(store)[0];
  store.put('Feedings', { ...original, ...changes,
    updated_at_utc: iso(Math.max(context.now, Date.parse(original.updated_at_utc) + 1)) });
  const after = liveFeedings(store)[0];
  if (!before || !after || before.id !== after.id || before.id === original.id) {
    reviseSchedule(store, context.settings);
  }
}

function parseLocalTime(input, zone, format) {
  const match = /^(\d{4}-\d{2}-\d{2}) ([0-2]\d:[0-5]\d)$/.exec(input);
  if (!match) return null;
  const wallTime = Date.parse(match[1] + 'T' + match[2] + ':00Z');
  if (!Number.isFinite(wallTime) || iso(wallTime).slice(0, 16).replace('T', ' ') !== input) return null;
  const offsets = new Set([-36, 0, 36].map(hours => format(wallTime + hours * 60 * MINUTE_MS, zone, 'Z')));
  const candidates = [];
  for (const offset of offsets) {
    const parts = /^([+-])(\d{2})(\d{2})$/.exec(offset);
    if (!parts) continue;
    const minutes = (Number(parts[2]) * 60 + Number(parts[3])) * (parts[1] === '-' ? -1 : 1);
    const instant = wallTime - minutes * MINUTE_MS;
    if (format(instant, zone, 'yyyy-MM-dd HH:mm') === input) candidates.push(instant);
  }
  return candidates.length === 1 ? candidates[0] : null;
}

function metrics(rows) {
  const count = rows.length;
  const total = rows.reduce((sum, row) => sum + row.volume_ml, 0);
  const times = rows.map(row => Date.parse(row.fed_at_utc)).sort((a, b) => a - b);
  return {
    count,
    total,
    meanVolume: count ? Math.round(total / count) : null,
    meanInterval: count > 1 ? Math.round((times[count - 1] - times[0]) / (count - 1) / MINUTE_MS) : null
  };
}

function summarize(rows, now, zone, format) {
  const past = rows.filter(row => Date.parse(row.fed_at_utc) <= now);
  const today = format(now, zone, 'yyyy-MM-dd');
  const recent = past.filter(row => Date.parse(row.fed_at_utc) >= now - DAY_MS);
  const days = new Map(Array.from({ length: 30 }, (_, index) =>
    [iso(Date.parse(today + 'T00:00:00Z') - DAY_MS * index).slice(0, 10), []]
  ));
  for (const row of past) {
    const time = Date.parse(row.fed_at_utc);
    if (time < now - 31 * DAY_MS) continue;
    const entries = days.get(format(time, zone, 'yyyy-MM-dd'));
    if (entries) entries.push(row);
  }
  return {
    recent: metrics(recent),
    today: metrics(days.get(today)),
    days: Array.from(days, ([date, dayRows]) => ({ date, count: dayRows.length,
      total: dayRows.reduce((sum, row) => sum + row.volume_ml, 0) }))
  };
}

function safeCsvCell(value) {
  let text = String(value == null ? '' : value);
  if (/^[\p{White_Space}\p{Cf}]*[=+\-@\t\r\n＝＋－＠]/u.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}

function feedingCsv(rows, users, settings, format) {
  const names = new Map(users.map(user => [user.telegram_user_id, user.display_name]));
  const data = [
    ['ID', 'Время UTC', 'Местное время', 'Часовой пояс', 'Мл', 'Автор', 'Комментарий'],
    ...rows.map(row => [row.id, row.fed_at_utc,
      format(Date.parse(row.fed_at_utc), settings.zone, 'yyyy-MM-dd HH:mm'), settings.zone,
      row.volume_ml, names.get(row.created_by) || 'Родитель', row.comment])
  ];
  return '\uFEFF' + data.map(row => row.map(safeCsvCell).join(',')).join('\r\n') + '\r\n';
}
